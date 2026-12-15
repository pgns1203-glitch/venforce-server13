// Simulação de preços em massa (E5). NUNCA altera preço real: só projeta.
//
// Base: os produtos de uma VERSÃO SALVA (mesmo motor, extração e base
// congeladas). Por produto/variação, o REALIZADO vem da versão; o
// PROJETADO troca só o preço, com premissas explícitas:
//   • mesmo volume (sem elasticidade);
//   • cupom do vendedor por unidade constante em R$;
//   • tudo o que a Shopee desconta do repasse (comissão, taxa de serviço,
//     frete, subsídios…) escala com a receita após cupons, na TAXA EFETIVA
//     observada do próprio produto na versão — não é regra universal; a
//     validação nos meses salvos mostra quanto ela variou;
//   • imposto = alíquota do produto na versão × receita bruta;
//   • CMV = custo unitário da versão × quantidade.
//
// Regras (aplicadas em ordem; a última que pega o produto vence):
//   percentual (±%), valor (±R$ por unidade), preco (R$ por unidade),
//   margem (MC alvo em %, resolve o preço).
const crypto = require("crypto");
const { stableStringify } = require("./fechamentoShopeeApiRepository");
const { parseMoneyValue } = require("../../../utils/numberUtils");

const VERSAO_SIMULADOR_PRECOS = "shopee-simulador-precos/1";
const TIPOS = new Set(["percentual", "valor", "preco", "margem"]);
const MAX_REGRAS = 50;
const MAX_ITENS = 3000;

function erro(status, mensagem, code) {
  const e = new Error(mensagem);
  e.statusCode = status;
  e.code = code;
  return e;
}
const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const r4 = (v) => Math.round((Number(v) + Number.EPSILON) * 10000) / 10000;
function idTexto(v) {
  const s = v === null || v === undefined ? "" : String(v).trim();
  return s === "0" ? "" : s;
}
const chave = (item, model) => `${idTexto(item)}|${idTexto(model)}`;

function numero(v, campo, { min = -Infinity, max = Infinity } = {}) {
  let n = typeof v === "number" ? v : NaN;
  if (typeof v === "string") {
    const t = v.trim();
    const neg = t.startsWith("-");
    const p = parseMoneyValue(neg ? t.slice(1) : t);
    n = p.valid ? (neg ? -p.value : p.value) : NaN;
  }
  if (!Number.isFinite(n) || n < min || n > max) throw erro(400, `${campo}: valor inválido ou ambíguo.`, "PARAMETRO_INVALIDO");
  return r2(n);
}

function normalizarParametrosPrecos(raw) {
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  // Sem regras = só o realizado (a tela abre assim); salvar exige ao menos uma.
  if (p.regras !== undefined && !Array.isArray(p.regras)) throw erro(400, "regras: lista inválida.", "PARAMETRO_INVALIDO");
  if (!p.regras) return { regras: [] };
  if (p.regras.length > MAX_REGRAS) throw erro(400, `No máximo ${MAX_REGRAS} alterações por cenário.`, "PARAMETRO_INVALIDO");
  const regras = p.regras.map((r, i) => {
    const tipo = String(r && r.tipo);
    if (!TIPOS.has(tipo)) throw erro(400, `Alteração ${i + 1}: tipo inválido.`, "PARAMETRO_INVALIDO");
    const lim = { percentual: { min: -90, max: 500 }, valor: { min: -100000, max: 100000 }, preco: { min: 0.01, max: 10000000 }, margem: { min: -50, max: 90 } }[tipo];
    const valor = numero(r.valor, `Alteração ${i + 1}`, lim);
    if (!Array.isArray(r.itens) || !r.itens.length) throw erro(400, `Alteração ${i + 1}: selecione ao menos um produto.`, "PARAMETRO_INVALIDO");
    if (r.itens.length > MAX_ITENS) throw erro(400, `Alteração ${i + 1}: produtos demais.`, "PARAMETRO_INVALIDO");
    const itens = [...new Set(r.itens.map((k) => {
      const [item, model = ""] = String(k).split("|");
      if (!/^\d{1,20}$/.test(item) || (model && !/^\d{1,20}$/.test(model))) throw erro(400, `Alteração ${i + 1}: produto inválido.`, "PARAMETRO_INVALIDO");
      return chave(item, model);
    }))].sort();
    return { tipo, valor, itens };
  });
  return { regras };
}

// Realizado por produto a partir das productRows do motor. Só produtos com
// todas as linhas concluídas calculadas (custo) entram na projeção.
function realizadoDe(productRows) {
  return (productRows || []).map((r) => {
    const q = Number(r.Quantidade) || 0;
    const bruta = Number(r["Receita bruta"]) || 0;
    const apos = Number(r["Receita após cupons"]) || 0;
    const liquida = Number(r["Receita líquida"]) || 0;
    const projetavel = q > 0 && apos > 0 && !(r["Linhas sem LC"] > 0);
    return {
      chave: chave(r["ID do item"], r["ID do model"]),
      itemId: idTexto(r["ID do item"]),
      modelId: idTexto(r["ID do model"]),
      produto: r.Produto || null,
      variacao: r.Variação || null,
      sku: r.SKU || null,
      quantidade: q,
      receitaBruta: bruta,
      receitaAposCupons: apos,
      receitaLiquida: liquida,
      cmv: Number(r.CMV) || 0,
      imposto: Number(r.Imposto) || 0,
      lc: projetavel ? Number(r.LC) : null,
      projetavel,
      motivo: projetavel ? null : q <= 0 ? "sem quantidade" : apos <= 0 ? "sem receita" : "sem custo em alguma venda",
      precoUnitario: q > 0 ? r2(bruta / q) : null,
      cupomUnitario: q > 0 ? (bruta - apos) / q : null,
      taxaEfetiva: apos > 0 ? 1 - liquida / apos : null, // o que a Shopee desconta do repasse / receita após cupons
      aliquota: bruta > 0 ? Number(r.Imposto) / bruta : null, // sem arredondar: preço igual reproduz o realizado
      custoUnitario: q > 0 && projetavel ? Number(r.CMV) / q : null,
    };
  });
}

function projetar(p, preco) {
  const q = p.quantidade;
  const bruta = r2(preco * q);
  const apos = r2(bruta - p.cupomUnitario * q);
  const liquida = r2(apos * (1 - p.taxaEfetiva));
  const imposto = r2(bruta * p.aliquota);
  const lc = r2(liquida - p.cmv - imposto);
  return { preco: r2(preco), receitaBruta: bruta, receitaAposCupons: apos, receitaLiquida: liquida, imposto, lc, mc: apos > 0 ? r4(lc / apos) : null };
}

// MC alvo m: (r·apos − cmv − a·(apos + cup)) / apos = m → apos = (cmv + a·cup) / (r − a − m)
function precoParaMargem(p, m) {
  const r = 1 - p.taxaEfetiva;
  const cup = p.cupomUnitario * p.quantidade;
  const den = r - p.aliquota - m;
  if (den <= 0) return null;
  const apos = (p.cmv + p.aliquota * cup) / den;
  const preco = (apos + cup) / p.quantidade;
  return preco > 0 ? preco : null;
}

function simularPrecos({ productRows, parametros: raw }) {
  const parametros = normalizarParametrosPrecos(raw);
  const realizado = realizadoDe(productRows);
  const porChave = new Map(realizado.map((p) => [p.chave, p]));
  const alvo = new Map(); // chave → { preco, regra }
  const avisos = [];
  const naoEncontrados = new Set();
  const inviaveis = [];
  parametros.regras.forEach((regra, idx) => {
    for (const k of regra.itens) {
      const p = porChave.get(k);
      if (!p) { naoEncontrados.add(k); continue; }
      if (!p.projetavel) continue;
      const base = alvo.has(k) ? alvo.get(k).preco : p.precoUnitario;
      let preco;
      if (regra.tipo === "percentual") preco = base * (1 + regra.valor / 100);
      else if (regra.tipo === "valor") preco = base + regra.valor;
      else if (regra.tipo === "preco") preco = regra.valor;
      else {
        preco = precoParaMargem(p, regra.valor / 100);
        if (preco === null) { inviaveis.push(k); continue; }
      }
      if (!(preco > 0)) { inviaveis.push(k); continue; }
      alvo.set(k, { preco: r2(preco), regra: idx + 1 });
    }
  });

  const produtos = realizado.map((p) => {
    const realizadoP = { preco: p.precoUnitario, receitaAposCupons: p.receitaAposCupons, receitaLiquida: p.receitaLiquida, imposto: p.imposto, lc: p.lc, mc: p.lc === null || !p.receitaAposCupons ? null : r4(p.lc / p.receitaAposCupons) };
    const a = alvo.get(p.chave);
    const projetado = a ? projetar(p, a.preco) : null;
    return {
      ...p,
      realizado: realizadoP,
      projetado,
      regra: a ? a.regra : null,
      impactoLc: projetado && p.lc !== null ? r2(projetado.lc - p.lc) : null,
    };
  });

  const alterados = produtos.filter((p) => p.projetado);
  const soma = (l, f) => r2(l.reduce((s, x) => s + (f(x) || 0), 0));
  const projetaveis = produtos.filter((p) => p.projetavel);
  const lcReal = soma(projetaveis, (p) => p.lc);
  const recReal = soma(projetaveis, (p) => p.receitaAposCupons);
  const lcProj = soma(projetaveis, (p) => (p.projetado ? p.projetado.lc : p.lc));
  const recProj = soma(projetaveis, (p) => (p.projetado ? p.projetado.receitaAposCupons : p.receitaAposCupons));
  const totais = {
    produtosAlterados: alterados.length,
    produtosProjetaveis: projetaveis.length,
    produtosSemCusto: produtos.length - projetaveis.length,
    realizado: { receitaAposCupons: recReal, lc: lcReal, mc: recReal ? r4(lcReal / recReal) : null },
    projetado: { receitaAposCupons: recProj, lc: lcProj, mc: recProj ? r4(lcProj / recProj) : null },
    impactoLc: r2(lcProj - lcReal),
    impactoReceita: r2(recProj - recReal),
  };

  if (naoEncontrados.size) avisos.push(`${naoEncontrados.size} produto(s) selecionado(s) não tiveram venda concluída na versão: fora da projeção.`);
  if (inviaveis.length) avisos.push(`${new Set(inviaveis).size} produto(s) sem preço possível para a margem pedida (taxas + imposto + margem ≥ 100%) ou com preço resultante ≤ 0: mantidos no realizado.`);
  const semCustoSel = parametros.regras.flatMap((r) => r.itens).filter((k) => porChave.get(k) && !porChave.get(k).projetavel);
  if (semCustoSel.length) avisos.push(`${new Set(semCustoSel).size} produto(s) selecionado(s) sem custo em alguma venda: não projetados (sem LC não há margem).`);

  const premissas = [
    "Mesmo volume vendido na versão (sem elasticidade de demanda).",
    "Cupom do vendedor por unidade constante em R$.",
    "Descontos da Shopee no repasse (comissão, taxa de serviço, frete e subsídios) na taxa efetiva observada de cada produto na versão — proporcional ao preço. Parte das taxas pode ser fixa por item ou ter teto: use a validação nos meses salvos para ver quanto essa taxa variou.",
    "Imposto pela alíquota do produto na versão sobre a receita bruta; CMV pelo custo unitário congelado da versão.",
    "Simulação apenas: nenhum preço é alterado na Shopee.",
  ];

  const resultadoSha256 = crypto.createHash("sha256").update(stableStringify({ parametros, produtos: alterados.map((p) => [p.chave, p.projetado]), totais, v: VERSAO_SIMULADOR_PRECOS })).digest("hex");
  return { versaoSimulador: VERSAO_SIMULADOR_PRECOS, parametros, premissas, avisos, totais, produtos, resultadoSha256 };
}

// Validação: taxa efetiva (e preço médio) de cada produto em outras versões
// salvas da conta (a mais recente de cada competência).
function taxasPorMes(productRowsPorMes) {
  const porProduto = new Map();
  for (const { competencia, productRows } of productRowsPorMes) {
    for (const p of realizadoDe(productRows)) {
      if (p.taxaEfetiva === null) continue;
      if (!porProduto.has(p.chave)) porProduto.set(p.chave, []);
      porProduto.get(p.chave).push({ competencia, taxaEfetiva: r4(p.taxaEfetiva), preco: p.precoUnitario, quantidade: p.quantidade });
    }
  }
  const out = {};
  for (const [k, l] of porProduto) {
    const taxas = l.map((x) => x.taxaEfetiva);
    const amplitude = r4(Math.max(...taxas) - Math.min(...taxas));
    out[k] = {
      meses: l.sort((a, b) => a.competencia.localeCompare(b.competencia)),
      amplitude,
      confianca: l.length < 2 ? "um mês" : amplitude <= 0.02 ? "alta" : amplitude <= 0.05 ? "média" : "baixa",
    };
  }
  return out;
}

module.exports = { VERSAO_SIMULADOR_PRECOS, normalizarParametrosPrecos, simularPrecos, realizadoDe, precoParaMargem, projetar, taxasPorMes, chave };
