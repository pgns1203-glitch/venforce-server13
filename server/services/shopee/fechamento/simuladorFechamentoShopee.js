// Simulador de cenários do fechamento Shopee (E3). NÃO é um segundo motor:
// roda o MESMO calcularFechamentoShopeeApi sobre a extração e a base
// CONGELADAS de uma versão salva, só trocando o que o gestor simulou:
//
//   • ads / fullCost           → ajustes do motor (vazio = mantém o da versão)
//   • aliquotaImposto (%)      → alíquota única em todas as linhas com custo
//   • custoEmMassaPercent (%)  → custo da base × (1 + %) em todas as linhas
//   • custos[] (item + model)  → custo unitário (e imposto opcional) daquele
//                                 produto/variação; vale também para produto
//                                 SEM custo na base (entra no LC do cenário)
//   • despesasAdicionais (R$)  → descontada do resultado final do motor
//
// Sempre na metodologia VIGENTE (sem taxa Venforce). Nada é gravado aqui:
// não muda a versão, a base oficial (correções = E4) nem a Shopee.
const crypto = require("crypto");
const { calcularFechamentoShopeeApi, VERSAO_CALCULO } = require("./calculoFinanceiroShopee");
const { buildShopeeCostMap } = require("../../fechamentoFinanceiro/shopeePerformanceService");
const { stableStringify, impressaoResultado } = require("./fechamentoShopeeApiRepository");
const { parseMoneyValue } = require("../../../utils/numberUtils");

const VERSAO_SIMULADOR = "shopee-simulador/1";
const MAX_CUSTOS = 3000;

function erro(status, mensagem, code) {
  const e = new Error(mensagem);
  e.statusCode = status;
  e.code = code;
  return e;
}

function round2(v) {
  return Math.round((Number(v) + Number.EPSILON) * 100) / 100;
}

// "" / null / undefined = não simulado (mantém o da versão). Nunca vira zero.
function numeroOpcional(v, campo, { min = -Infinity, max = Infinity } = {}) {
  if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) return null;
  let n = typeof v === "number" ? v : null;
  if (n === null) {
    // parseMoneyValue não aceita sinal: o "-" do ajuste geral (ex.: -5%) é tratado aqui.
    const txt = String(v).trim();
    const negativo = txt.startsWith("-");
    const parsed = parseMoneyValue(negativo ? txt.slice(1) : txt);
    n = parsed.valid ? (negativo ? -parsed.value : parsed.value) : NaN;
  }
  if (!Number.isFinite(n) || n < min || n > max) throw erro(400, `${campo}: valor inválido ou ambíguo.`, "PARAMETRO_INVALIDO");
  return round2(n);
}

function idTexto(v) {
  const s = v === null || v === undefined ? "" : String(v).trim();
  return s === "0" ? "" : s;
}

function chaveProduto(itemId, modelId) {
  return `${idTexto(itemId)}|${idTexto(modelId)}`;
}

// Parâmetros esparsos e canônicos (o que é gravado no cenário).
function normalizarParametros(raw) {
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = {};
  const ads = numeroOpcional(p.ads, "Ads", { min: 0 });
  if (ads !== null) out.ads = ads;
  const full = numeroOpcional(p.fullCost, "FULL", { min: 0 });
  if (full !== null) out.fullCost = full;
  const adicionais = numeroOpcional(p.despesasAdicionais, "Despesas adicionais", { min: 0 });
  if (adicionais !== null) out.despesasAdicionais = adicionais;
  const aliq = numeroOpcional(p.aliquotaImposto, "Alíquota de imposto", { min: 0, max: 100 });
  if (aliq !== null) out.aliquotaImposto = aliq;
  const massa = numeroOpcional(p.custoEmMassaPercent, "Ajuste geral de custos", { min: -95, max: 1000 });
  if (massa !== null && massa !== 0) out.custoEmMassaPercent = massa;
  if (p.custos !== undefined && p.custos !== null) {
    if (!Array.isArray(p.custos)) throw erro(400, "custos: lista inválida.", "PARAMETRO_INVALIDO");
    if (p.custos.length > MAX_CUSTOS) throw erro(400, `custos: no máximo ${MAX_CUSTOS} produtos por cenário.`, "PARAMETRO_INVALIDO");
    const mapa = new Map();
    for (const c of p.custos) {
      const item = idTexto(c && (c.itemId ?? c.item));
      if (!/^\d{1,20}$/.test(item)) throw erro(400, "custos: ID do item inválido.", "PARAMETRO_INVALIDO");
      const model = idTexto(c.modelId ?? c.model);
      if (model && !/^\d{1,20}$/.test(model)) throw erro(400, "custos: ID do model inválido.", "PARAMETRO_INVALIDO");
      const custo = numeroOpcional(c.custo, `Custo do item ${item}`, { min: 0.01, max: 10000000 });
      if (custo === null) throw erro(400, `Custo do item ${item}: informe um valor (vazio não vira zero).`, "PARAMETRO_INVALIDO");
      const imposto = numeroOpcional(c.imposto, `Imposto do item ${item}`, { min: 0, max: 100 });
      mapa.set(chaveProduto(item, model), { itemId: item, modelId: model, custo, ...(imposto !== null ? { imposto } : {}) });
    }
    if (mapa.size) out.custos = [...mapa.values()].sort((a, b) => chaveProduto(a.itemId, a.modelId).localeCompare(chaveProduto(b.itemId, b.modelId)));
  }
  return out;
}

// Alíquota mais frequente da base congelada: só para produto SEM linha na
// base que ganhou custo no cenário sem imposto próprio nem alíquota única.
function aliquotaMaisFrequente(costRows) {
  const freq = new Map();
  for (const r of Array.isArray(costRows) ? costRows : []) {
    const n = Number(String(r && r.imposto != null ? r.imposto : "").replace(",", "."));
    if (!Number.isFinite(n) || n < 0) continue;
    const v = n > 0 && n <= 1 ? round2(n * 100) : round2(n);
    freq.set(v, (freq.get(v) || 0) + 1);
  }
  let melhor = null;
  for (const [v, q] of freq) if (melhor === null || q > melhor.q || (q === melhor.q && v < melhor.v)) melhor = { v, q };
  return melhor ? melhor.v : null;
}

function ajustesDoCenario(ajustesVersao, parametros) {
  const base = { ...(ajustesVersao || {}) };
  delete base.venforce; // metodologia vigente: sem taxa Venforce
  if (parametros.ads !== undefined) base.ads = parametros.ads;
  if (parametros.fullCost !== undefined) base.fullCost = parametros.fullCost;
  return base;
}

function resumoDe(resultado, parametros) {
  const s = resultado.summary;
  const adicionais = parametros.despesasAdicionais || 0;
  const resultadoFinal = s.finalResult === null || s.finalResult === undefined ? null : round2(s.finalResult - adicionais);
  return {
    ...(s.visaoFinanceira ? { visaoFinanceira: s.visaoFinanceira } : {}),
    receita: s.grossRevenueTotal,
    receitaComCusto: s.revenueWithCost,
    receitaSemCusto: s.revenueWithoutCost,
    repasse: s.paidRevenueTotal,
    cmv: s.cmvTotal,
    impostos: s.taxValueTotal,
    lc: s.contributionProfitTotal,
    mc: s.contributionMarginCalculated,
    ads: s.adsTotal,
    fullCost: s.fullCostTotal,
    afiliados: s.affiliatesTotal,
    despesasAdicionais: parametros.despesasAdicionais ?? null,
    despesasPendentes: (s.shopee && s.shopee.despesasPendentes) || [],
    resultadoFinal,
    margemFinal: resultadoFinal === null || !s.revenueWithCost ? null : round2((resultadoFinal / s.revenueWithCost) * 10000) / 10000,
    cobertura: s.calculatedCoveragePercent,
    statusResultado: s.statusResultado,
    pedidos: s.shopee?.vendasValidas?.pedidos ?? s.ordersTotalCount,
  };
}

function produtosDe(resultado) {
  return (resultado.productRows || []).map((r) => ({
    itemId: idTexto(r["ID do item"]),
    modelId: idTexto(r["ID do model"]),
    produto: r.Produto || null,
    variacao: r.Variação || null,
    sku: r.SKU || null,
    quantidade: r.Quantidade,
    receita: r["Receita após cupons"],
    cmv: r.CMV,
    imposto: r.Imposto,
    lc: r.LC,
    semLc: r["Linhas sem LC"] > 0,
  }));
}

// Roda a versão (sem parâmetros: a referência, na metodologia vigente) e o
// cenário. `calculo`: { costRows, ajustes, versaoCalculo }; `snapshot`: a
// extração gravada.
function simularCenario({ snapshot, calculo, parametros: parametrosRaw }) {
  const parametros = normalizarParametros(parametrosRaw);
  if (!calculo.costRows) throw erro(409, "Esta versão não tem base de custos congelada: não há LC para simular.", "SEM_BASE_CONGELADA");
  const costMap = buildShopeeCostMap(calculo.costRows);
  const premissas = [];

  const referencia = calcularFechamentoShopeeApi({ snapshot, costMap, ajustes: ajustesDoCenario(calculo.ajustes, {}) });

  const individuais = new Map((parametros.custos || []).map((c) => [chaveProduto(c.itemId, c.modelId), c]));
  const usados = new Set();
  const aliqPadrao = parametros.aliquotaImposto ?? aliquotaMaisFrequente(calculo.costRows);
  let semBaseComPadrao = 0;
  const fator = parametros.custoEmMassaPercent !== undefined ? 1 + parametros.custoEmMassaPercent / 100 : null;

  const custoDaLinha = (line, row) => {
    const k = chaveProduto(line.itemId, line.modelId);
    const ind = individuais.get(k);
    if (ind) {
      usados.add(k);
      let taxPercent;
      if (ind.imposto !== undefined) taxPercent = ind.imposto;
      else if (parametros.aliquotaImposto !== undefined) taxPercent = parametros.aliquotaImposto;
      else if (row) taxPercent = row.taxPercent;
      else {
        taxPercent = aliqPadrao ?? 0;
        semBaseComPadrao += 1;
      }
      return {
        ...(row || {}), cost: ind.custo, taxPercent,
        taxPercentKnown: ind.imposto !== undefined || parametros.aliquotaImposto !== undefined || (row ? row.taxPercentKnown : aliqPadrao !== null),
      };
    }
    if (!row) return row;
    if (fator === null && parametros.aliquotaImposto === undefined) return row;
    return {
      ...row,
      cost: fator !== null && row.cost > 0 ? round2(row.cost * fator) : row.cost,
      taxPercent: parametros.aliquotaImposto !== undefined ? parametros.aliquotaImposto : row.taxPercent,
      taxPercentKnown: parametros.aliquotaImposto !== undefined || row.taxPercentKnown,
    };
  };

  const resultado = calcularFechamentoShopeeApi({ snapshot, costMap, ajustes: ajustesDoCenario(calculo.ajustes, parametros), custoDaLinha });

  if (calculo.versaoCalculo && calculo.versaoCalculo !== VERSAO_CALCULO) {
    premissas.push(`A versão foi calculada na metodologia ${calculo.versaoCalculo}; referência e cenário usam a vigente (${VERSAO_CALCULO}, sem taxa Venforce).`);
  }
  if (parametros.custoEmMassaPercent !== undefined) premissas.push(`Custos da base × ${round2(fator * 100)}% (ajuste geral de ${parametros.custoEmMassaPercent}%), exceto produtos com custo individual.`);
  if (parametros.aliquotaImposto !== undefined) premissas.push(`Alíquota única de ${parametros.aliquotaImposto}% sobre a receita bruta de todas as linhas com custo.`);
  if (semBaseComPadrao > 0) {
    premissas.push(aliqPadrao === null
      ? "Produtos sem custo na base ganharam custo no cenário sem imposto informado: imposto 0% (a base não tem alíquota)."
      : `Produtos sem custo na base ganharam custo no cenário sem imposto informado: usada a alíquota mais frequente da base (${aliqPadrao}%).`);
  }
  const naoVendidos = [...individuais.keys()].filter((k) => !usados.has(k));
  if (naoVendidos.length) premissas.push(`${naoVendidos.length} custo(s) simulado(s) sem venda concluída ou em andamento nesta competência: não alteram o resultado.`);
  if (parametros.despesasAdicionais !== undefined) premissas.push("Despesas adicionais descontadas do resultado final (não entram no LC).");

  const resumo = resumoDe(resultado, parametros);
  const resultadoSha256 = crypto
    .createHash("sha256")
    .update(stableStringify({ motor: impressaoResultado(resultado), parametros, versaoSimulador: VERSAO_SIMULADOR }))
    .digest("hex");
  return {
    versaoSimulador: VERSAO_SIMULADOR,
    metodologia: VERSAO_CALCULO,
    ...(resultado.summary.visaoFinanceira ? { visaoFinanceira: resultado.summary.visaoFinanceira } : {}),
    parametros,
    premissas,
    referencia: { resumo: resumoDe(referencia, {}), produtos: produtosDe(referencia) },
    cenario: { resumo, produtos: produtosDe(resultado) },
    resultadoSha256,
  };
}

module.exports = { VERSAO_SIMULADOR, normalizarParametros, simularCenario, aliquotaMaisFrequente, chaveProduto };
