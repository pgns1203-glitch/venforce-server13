// frontend-react/src/utils/financeiro/resultadoUnificado.js
//
// Camada de ADAPTAÇÃO: o mesmo modelo de apresentação para qualquer origem
// de fechamento — API Shopee (metodologia 2.0/2.1), planilha (motor
// anterior) ou documento que só gravou a composição. Só LÊ o que cada
// documento gravou: nada é recalculado, nenhum valor histórico é trocado
// pela metodologia atual. Indicador que a origem não registrou fica null
// (a tela mostra "—" com o motivo), nunca zero.

import { visaoDoResumoShopee, ehMetodologia20 } from "./composicaoShopee.js";

const vazio = (v) => v === null || v === undefined || v === "" || !Number.isFinite(Number(v));
const n = (v) => (vazio(v) ? null : Number(v));
const abs = (v) => (vazio(v) ? null : Math.abs(Number(v)));
const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

export const ORIGENS = {
  api: "api",
  planilha: "planilha",
  composicao: "composicao",
};

// Faixa da cobertura de custos (mesmos cortes do motor Shopee: ≥95 / 80–95 / <80).
export function faixaDaCobertura(pontos, rotuloMotor = null) {
  if (rotuloMotor === "utilizavel") return { rotulo: "Utilizável", tom: "success" };
  if (rotuloMotor === "parcial") return { rotulo: "Parcial", tom: "warning" };
  if (rotuloMotor === "nao_representativa") return { rotulo: "NÃO representativa", tom: "danger" };
  if (rotuloMotor === "sem_receita") return { rotulo: "Sem receita", tom: "warning" };
  if (vazio(pontos)) return null;
  const p = Number(pontos);
  if (p >= 95) return { rotulo: "Utilizável", tom: "success" };
  if (p >= 80) return { rotulo: "Parcial", tom: "warning" };
  return { rotulo: "NÃO representativa", tom: "danger" };
}

function juntar(nomes) {
  if (nomes.length <= 1) return nomes.join("");
  return `${nomes.slice(0, -1).join(", ")} e ${nomes[nomes.length - 1]}`;
}

// "Resultado após Ads, FULL e afiliados" — só os componentes que de fato
// entraram neste fechamento.
export function rotuloDoResultado(despesas, { projetado = false } = {}) {
  const base = projetado ? "Resultado projetado" : "Resultado";
  if (!despesas.length) return `${base} · sem despesas complementares`;
  return `${base} após ${juntar(despesas.map((d) => d.rotuloCurto))}`;
}

function despesasAplicaveis(s, { comVenforce }) {
  const lista = [
    { chave: "ads", rotulo: "Ads", rotuloCurto: "Ads", valor: abs(s.adsTotal) },
    ...(comVenforce ? [{ chave: "venforce", rotulo: "Taxa Venforce (metodologia do documento)", rotuloCurto: "Venforce", valor: abs(s.venforceTotal) }] : []),
    { chave: "full", rotulo: "FULL", rotuloCurto: "FULL", valor: abs(s.fullCostTotal) },
    { chave: "afiliados", rotulo: "Afiliados", rotuloCurto: "afiliados", valor: abs(s.affiliatesTotal) },
    { chave: "adicionais", rotulo: "Custos adicionais", rotuloCurto: "custos adicionais", valor: abs(s.additionalCostsTotal) },
  ];
  return lista.filter((d) => d.valor !== null && d.valor >= 0.005);
}

function origemDoResumo(s, origemTexto) {
  const ehApi =
    s?.calculationMode === "real_financial_api" ||
    s?.engine === "shopee_api_escrow" ||
    /^shopee-api-calculo\//.test(String(s?.versaoCalculo || "")) ||
    !!(s?.shopee && s.shopee.faturamentoBrutoComercial);
  if (ehApi) {
    const v20 = ehMetodologia20(s);
    return {
      tipo: ORIGENS.api,
      rotulo: "API Shopee",
      metodologia: v20 ? "metodologia 2.0 · com taxa Venforce" : `metodologia ${String(s.versaoCalculo || "").replace(/^shopee-api-calculo\//, "") || "vigente"}`,
      detalhe: origemTexto || null,
    };
  }
  return {
    tipo: ORIGENS.planilha,
    rotulo: "Planilha",
    metodologia: "motor anterior · valores como gravados",
    detalhe: origemTexto || null,
  };
}

/**
 * Modelo de apresentação a partir do `summary` gravado (API ou planilha).
 * @param {object} summary
 * @param {{ origemTexto?: string }} [opcoes]
 */
export function modeloDoResumo(summary, { origemTexto = null } = {}) {
  const s = summary || {};
  const origem = origemDoResumo(s, origemTexto);
  const api = origem.tipo === ORIGENS.api;

  if (api) {
    const { resultado: c, projetado, receita, vendas } = visaoDoResumoShopee(s);
    const x = s.shopee || {};
    const bc = x.faturamentoBrutoComercial || {};
    const despesas = despesasAplicaveis(s, { comVenforce: ehMetodologia20(s) });
    return {
      origem,
      projetado,
      rotulos: { receita, vendas },
      despesas,
      rotuloResultado: rotuloDoResultado(despesas, { projetado }),
      ind: {
        bruto: n(bc.antesCupons),
        brutoPedidos: n(bc.pedidos),
        brutoAposCupons: n(bc.aposCupons),
        pagos: n(x.faturamentoPago?.antesCupons),
        pagosPedidos: n(x.faturamentoPago?.pedidos),
        receita: n(c.receitaAposCupons),
        receitaAntesCupons: n(c.receitaAntesCupons),
        receitaPedidos: n(c.pedidos),
        receitaLiquida: n(c.repasse ?? s.paidRevenueTotal),
        receitaComCusto: n(c.receitaComCusto ?? s.revenueWithCost),
        receitaSemCusto: n(c.receitaSemCusto ?? s.revenueWithoutCost),
        lc: n(c.lc ?? s.contributionProfitTotal),
        mc: n(c.mc ?? s.contributionMarginCalculated),
        cmv: abs(c.cmv ?? s.cmvTotal),
        impostos: abs(c.imposto ?? s.taxValueTotal),
        ads: n(s.adsTotal),
        tacos: n(s.tacos),
        tacox: n(s.tacox),
        cobertura: n(c.coberturaCustosPercent ?? s.calculatedCoveragePercent),
        resultado: n(s.finalResult),
        margemFinal: n(s.finalMarginCalculated),
      },
      faixaCobertura: faixaDaCobertura(c.coberturaCustosPercent ?? s.calculatedCoveragePercent, s.coberturaCustos),
      motivoAusente: "não apurado neste fechamento",
      despesasPendentes: x.despesasPendentes || [],
    };
  }

  // Planilha (motor anterior): exatamente os campos que o documento gravou.
  const despesas = despesasAplicaveis(s, { comVenforce: true });
  // MC: a calculada quando o documento gravou; senão a média do motor anterior
  // (mesma razão LC ÷ receita com custo). O motor antigo gravava 0 quando não
  // havia receita com custo (legacyRatio) — esse 0 não é margem: vira ausente.
  const temMcCalculada = Object.prototype.hasOwnProperty.call(s, "contributionMarginCalculated");
  const semReceitaComCusto = !(Number(s.revenueWithCost) > 0) && !(Number(s.contributionProfitTotal) !== 0 && Number.isFinite(Number(s.contributionProfitTotal)));
  const mc = temMcCalculada ? s.contributionMarginCalculated : Number(s.averageContributionMargin) === 0 && semReceitaComCusto ? null : s.averageContributionMargin;
  return {
    origem,
    projetado: false,
    rotulos: { receita: "Receita após cupons", vendas: "vendas" },
    despesas,
    rotuloResultado: rotuloDoResultado(despesas),
    ind: {
      bruto: n(s.grossRevenueTotal),
      brutoPedidos: n(s.ordersTotalCount),
      brutoAposCupons: null,
      pagos: null,
      pagosPedidos: null,
      receita: null,
      receitaAntesCupons: null,
      receitaPedidos: n(s.completedCount),
      receitaLiquida: n(s.paidRevenueTotal),
      receitaComCusto: n(s.revenueWithCost),
      receitaSemCusto: n(s.revenueWithoutCost),
      lc: n(s.contributionProfitTotal),
      mc: n(mc),
      cmv: abs(s.cmvTotal),
      impostos: abs(s.taxValueTotal),
      ads: n(s.adsTotal),
      tacos: n(s.tacos),
      tacox: n(s.tacox),
      cobertura: n(s.calculatedCoveragePercent),
      resultado: n(s.finalResult),
      margemFinal: n(s.finalMarginCalculated),
    },
    faixaCobertura: faixaDaCobertura(s.calculatedCoveragePercent),
    motivoAusente: "não registrado neste documento (motor anterior)",
    despesasPendentes: [],
  };
}

// Documento que só gravou a composição (cards do payload): o painel mostra o
// que for reconhecível pela chave; o resto fica na lista gravada.
const CHAVES_COMPOSICAO = {
  grossRevenueTotal: "bruto",
  faturamentoBruto: "bruto",
  paidRevenueTotal: "receitaLiquida",
  receitaLiquida: "receitaLiquida",
  contributionProfitTotal: "lc",
  lucroContribuicao: "lc",
  finalResult: "resultado",
  resultadoFinal: "resultado",
  adsTotal: "ads",
};
export function modeloDaComposicao(composicao = [], { origemTexto = null } = {}) {
  const ind = {};
  for (const item of composicao || []) {
    const alvo = CHAVES_COMPOSICAO[item?.chave];
    if (alvo && item.disponivel && typeof item.valor === "number") ind[alvo] = item.valor;
  }
  return {
    origem: { tipo: ORIGENS.composicao, rotulo: "Documento legado", metodologia: "composição gravada", detalhe: origemTexto || null },
    projetado: false,
    rotulos: { receita: "Receita após cupons", vendas: "vendas" },
    despesas: [],
    rotuloResultado: "Resultado",
    ind: {
      bruto: ind.bruto ?? null, brutoPedidos: null, brutoAposCupons: null, pagos: null, pagosPedidos: null,
      receita: null, receitaAntesCupons: null, receitaPedidos: null,
      receitaLiquida: ind.receitaLiquida ?? null, receitaComCusto: null, receitaSemCusto: null,
      lc: ind.lc ?? null, mc: null, cmv: null, impostos: null,
      ads: ind.ads ?? null, tacos: null, tacox: null, cobertura: null,
      resultado: ind.resultado ?? null, margemFinal: null,
    },
    faixaCobertura: null,
    motivoAusente: "não registrado neste documento",
    despesasPendentes: [],
    composicao,
  };
}

// Simulador (resumo da referência/cenário do servidor) → o mesmo modelo, para
// o painel mostrar original × simulado lado a lado. Sem conta nova: só renomeia.
export function modeloDoResumoSimulado(resumo, base) {
  if (!resumo) return null;
  const desp = [
    { chave: "ads", rotulo: "Ads", rotuloCurto: "Ads", valor: abs(resumo.ads) },
    { chave: "full", rotulo: "FULL", rotuloCurto: "FULL", valor: abs(resumo.fullCost) },
    { chave: "afiliados", rotulo: "Afiliados", rotuloCurto: "afiliados", valor: abs(resumo.afiliados) },
    { chave: "adicionais", rotulo: "Despesas adicionais", rotuloCurto: "despesas adicionais", valor: abs(resumo.despesasAdicionais) },
  ].filter((d) => d.valor !== null && d.valor >= 0.005);
  const receita = n(resumo.receita);
  const ads = n(resumo.ads);
  return {
    ...(base || {}),
    despesas: desp,
    rotuloResultado: rotuloDoResultado(desp, { projetado: resumo.visaoFinanceira === "vendas_validas" }),
    ind: {
      ...(base?.ind || {}),
      receita,
      receitaLiquida: n(resumo.repasse),
      receitaComCusto: n(resumo.receitaComCusto),
      receitaSemCusto: n(resumo.receitaSemCusto),
      lc: n(resumo.lc),
      mc: n(resumo.mc),
      cmv: abs(resumo.cmv),
      impostos: abs(resumo.impostos),
      ads,
      // TACOS/TACOX do cenário: mesma razão do motor (Ads ÷ receita), só com o Ads simulado.
      tacos: ads === null || !receita ? null : r2((Math.abs(ads) / receita) * 10000) / 10000,
      tacox: ads === null || !receita ? null : r2(((Math.abs(ads) + (abs(resumo.afiliados) || 0)) / receita) * 10000) / 10000,
      cobertura: n(resumo.cobertura),
      resultado: n(resumo.resultadoFinal),
      margemFinal: n(resumo.margemFinal),
    },
  };
}

// Diferença exibida entre dois modelos (simulado − original), por indicador.
// Moeda em R$; frações em pontos percentuais.
export function diferencas(atual, original) {
  if (!atual || !original) return {};
  const out = {};
  for (const k of Object.keys(atual.ind || {})) {
    const a = atual.ind[k];
    const o = original.ind?.[k];
    if (vazio(a) || vazio(o)) continue;
    const d = Number(a) - Number(o);
    if (Math.abs(d) < 0.00005) continue;
    out[k] = d;
  }
  return out;
}

// ── Da venda à receita (ponte por classe de pedido) ─────────────────────
// Bruto comercial (todos os pedidos, antes dos cupons) → o que fica fora da
// visão, classe a classe → a receita da visão. São diferenças de POPULAÇÃO
// (pedidos), não despesas. "Vendas pagas" é um marco de referência do motor
// (pedidos com pagamento confirmado), não um passo da soma. Toda sobra entre
// a soma das classes e a receita aparece como "diferença a conciliar".
export function ponteDoBrutoShopee(summary) {
  const s = summary || {};
  const x = s.shopee;
  if (!x || !x.porClasse || !x.faturamentoBrutoComercial) return null;
  const { resultado: c, projetado } = visaoDoResumoShopee(s);
  const pc = x.porClasse;
  const rot = x.rotulosClasse || {};
  const v = (k) => Number(pc[k]?.antesCupons || 0);
  const q = (k) => Number(pc[k]?.pedidos || 0);
  const bc = x.faturamentoBrutoComercial;
  const bp = x.faturamentoPago || null;

  // Em andamento fora da visão: tudo (concluídas) ou só o não elegível (projeção).
  const andamentoNaVisao = projetado ? x.emAndamento || { pedidos: 0, receitaAntesCupons: 0 } : { pedidos: 0, receitaAntesCupons: 0 };
  const andamentoForaValor = r2(v("emAndamento") - Number(andamentoNaVisao.receitaAntesCupons || 0));
  const andamentoForaPedidos = q("emAndamento") - Number(andamentoNaVisao.pedidos || 0);

  const passos = [];
  passos.push({ chave: "bruto", tipo: "total", rotulo: "Faturamento bruto comercial", valor: r2(Number(bc.antesCupons || 0)), pedidos: Number(bc.pedidos || 0), nota: "todos os pedidos do mês, pela data do pedido" });
  const fora = (chave, classe, valor, pedidos, nota) => {
    if (!pedidos && Math.abs(valor) < 0.005) return;
    passos.push({ chave, tipo: "fora", rotulo: rot[classe] || classe, valor: -r2(valor), pedidos, nota });
  };
  fora("naoPaga", "naoPaga", v("naoPaga"), q("naoPaga"), "sem pagamento: fica fora");
  fora("canceladaNaoPaga", "canceladaNaoPaga", v("canceladaNaoPaga"), q("canceladaNaoPaga"), "cancelada antes do pagamento");
  if (bp) passos.push({ chave: "pagos", tipo: "marco", rotulo: "Vendas pagas", valor: r2(Number(bp.antesCupons || 0)), pedidos: Number(bp.pedidos || 0), nota: "referência: pedidos com pagamento confirmado" });
  fora("canceladaPaga", "canceladaPaga", v("canceladaPaga"), q("canceladaPaga"), "paga e depois cancelada");
  fora("devolucaoIntegral", "devolucaoIntegral", v("devolucaoIntegral"), q("devolucaoIntegral"), "devolvida integralmente");
  fora("devolucaoEmAndamento", "devolucaoEmAndamento", v("devolucaoEmAndamento"), q("devolucaoEmAndamento"), "fora até a Shopee concluir a devolução");
  fora("emAndamento", "emAndamento", andamentoForaValor, andamentoForaPedidos, projetado ? "sem pagamento confirmado ou status elegível" : "ainda não concluída: resultado previsto à parte");

  const somaFora = passos.filter((p) => p.tipo === "fora").reduce((t, p) => t + p.valor, 0);
  const receita = r2(Number(c.receitaAntesCupons || 0));
  const residuo = r2(Number(bc.antesCupons || 0) + somaFora - receita);
  const pedidosFora = passos.filter((p) => p.tipo === "fora").reduce((t, p) => t + p.pedidos, 0);
  const residuoPedidos = Number(bc.pedidos || 0) - pedidosFora - Number(c.pedidos || 0);
  if (Math.abs(residuo) >= 0.005 || residuoPedidos !== 0) {
    passos.push({ chave: "aConciliar", tipo: "conciliar", rotulo: "Diferença a conciliar", valor: -residuo, pedidos: residuoPedidos, nota: "pedidos sem valor apurado ou fora das classes — ver Pendências" });
  }
  passos.push({ chave: "receitaVisao", tipo: "total", soma: true, rotulo: projetado ? "Receita das vendas válidas" : "Receita das vendas concluídas", valor: receita, pedidos: Number(c.pedidos || 0), nota: "antes dos cupons do vendedor" });
  return { passos, residuo, residuoPedidos, projetado };
}
