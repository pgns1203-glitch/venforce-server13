// Ficha, consultas, comparação e conferência (Financeiro V3). Dados sintéticos.
const assert = require("assert");
const { calcularFechamentoShopeeApi } = require("../services/shopee/fechamento/calculoFinanceiroShopee");
const { buildShopeeCostMap } = require("../services/fechamentoFinanceiro/shopeePerformanceService");
const { prepararBase, aplicarOperacoes } = require("../services/shopee/composicao/ajustes");
const { normalizarOperacoes } = require("../services/shopee/composicao/operacoes");
const { fichaDoPedido } = require("../services/shopee/composicao/ficha");
const C = require("../services/shopee/composicao/consultas");
const { conferir, compararComponentes, alertasDeComparacao, operacoesDaConferencia } = require("../services/shopee/composicao/comparacao");
const F = require("./helpers/shopeeComposicaoFixture");

let checks = 0;
const eq = (label, a, b) => { assert.deepStrictEqual(a, b, `${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); checks += 1; };
const ok = (label, c) => { assert.ok(c, label); checks += 1; };
function base(snapshot, custos, ajustes = {}) {
  const costMap = buildShopeeCostMap(custos);
  const resultado = calcularFechamentoShopeeApi({ snapshot, costMap, ajustes });
  return prepararBase({ snapshot, costMap, ajustes, metodologia: resultado.summary.versaoCalculo, resultado });
}
const META = { id: 1, competencia: "2026-09", extraidoEm: "2026-10-02T12:00:00.000Z", integral: true, sha256: "ab".repeat(32) };
const ctx = { meta: META, custos: { nome: "Base teste" } };
const A = F.COM_AFILIADO, B = F.SEM_AFILIADO;

// ── Ficha ────────────────────────────────────────────────────────────────────
const b = base(F.snapshotShopee([F.bermudaComAfiliado(), F.bermudaSemAfiliado()]), F.CUSTOS_BERMUDA);
const fa = fichaDoPedido(b, null, A, ctx), fb = fichaDoPedido(b, null, B, ctx);
const val = (f, id) => f.componentes.find((c) => c.id === id);
eq("todas as equações fecham", fa.equacoes.map((e) => [e.id, e.confere, e.formato === "percentual" ? Math.round(e.resultado * 10000) / 100 : e.resultado]), [["receita", true, 89.55], ["repasse", true, 49.79], ["lc", true, -2.02], ["mc", true, -2.26]]);
eq("equação do repasse usa os valores reais", fa.equacoes[1].termos.map((t) => t.efeito), [89.55, -10.75, -17.79, -8.27, -1.16, -1.79]);
eq("comissão está dentro do repasse; CMV é dedução", [val(fa, "comissao").papel, val(fa, "cmv").papel, val(fa, "repasse").papel], ["repasse", "deducao", "subtotal"]);
eq("maturidades", [val(fa, "comissao").maturidade, val(fa, "imposto").maturidade, val(fa, "cmv").maturidade], ["confirmado", "estimado", "calculado"]);
eq("zero confirmado ≠ não identificado", [val(fa, "protecao_frete").disponibilidade, val(fa, "devolucao_facil").disponibilidade, val(fa, "desconto_transportadora").disponibilidade], ["zero_confirmado", "nao_identificado", "indisponivel"]);
ok("evidência sem dado pessoal", !/buyer_user|address|phone|token/i.test(JSON.stringify(fa.evidencias)));
eq("verificações", fa.verificacoes.map((v) => v.ok), [true, true, true, true]);
eq("participa nas duas visões", [fa.participacao.concluidas.participa, fa.participacao.validas.participa], [true, true]);
ok("envio sem data não é inventado", fa.linhaDoTempo.find((e) => e.id === "envio").data === null);

// ── Comparação pedido × pedido (caso da bermuda) ─────────────────────────────
{
  const c = compararComponentes(fb.componentes, fa.componentes);
  eq("8,94 = 8,27 + 1,16 − 0,49", [c.explicacaoRepasse.diferenca, c.explicacaoRepasse.causas.map((x) => x.efeito), c.explicacaoRepasse.residual], [8.94, [8.27, 1.16, -0.49], 0]);
  eq("LC: 8,94 de diferença, sem resíduo", [c.explicacaoLc.diferenca, c.explicacaoLc.residual], [8.94, 0]);
  const al = alertasDeComparacao({ competencia: "2026-09", sku: "X-42", variacao: "42", quantidade: 1, itens: 1, afiliado: true }, { competencia: "2026-08", sku: "X-38", variacao: "38", quantidade: 1, itens: 1, afiliado: false });
  eq("avisa competência, variação, SKU e canal", al.map((x) => x.campo), ["competencia", "variacao", "sku", "afiliado"]);
}

// ── Conferir cálculo: caso real da diferença de 10,88 ────────────────────────
{
  const alvo = { componentes: fa.componentes, pedido: A, repasseSituacao: "liquidado" };
  const linhas = { receita: { valor: 89.55 }, taxas: { valor: 16 }, comissao: { valor: 12.53 }, imposto: { valor: 7.16 }, cmv: { valor: 45 } };
  const parcial = conferir(alvo, { linhas, resultado: 8.86 });
  eq("campo em branco é desconhecido: parcialmente explicada", [parcial.diferenca, parcial.estado, parcial.desconhecidos], [10.88, "parcialmente_explicada", ["afiliados", "outros"]]);
  eq("a pista é aritmética", [parcial.pista.linhas, parcial.pista.valor], [["afiliados", "outros"], 11.22]);
  const total = conferir(alvo, { linhas: { ...linhas, afiliados: { naoConsiderado: true }, outros: { naoConsiderado: true } }, resultado: 8.86 });
  eq("omissões explícitas: 10,88 totalmente explicado", [total.estado, total.diferenca, total.explicada, total.residual, total.omitidos], ["explicada", 10.88, 10.88, 0, ["afiliados", "outros"]]);
  eq("contribuições somam 10,88", F.r2(total.linhas.reduce((s, l) => s + (l.contribuicao || 0), 0)), 10.88);
  eq("só o resultado: dados insuficientes", conferir(alvo, { resultado: 8.86 }).estado, "dados_insuficientes");
  eq("outro pedido: registros diferentes", conferir(alvo, { linhas, resultado: 8.86, pedidoInformado: B }).estado, "registros_diferentes");
  eq("percentual com base de incidência", conferir(alvo, { linhas: { imposto: { percentual: 8, base: "receita" } }, resultado: 1 }).linhas.find((l) => l.id === "imposto").informado, 7.16);
  eq("conta completa que não soma o próprio resultado", conferir(alvo, { linhas: { ...linhas, afiliados: { naoConsiderado: true }, outros: { naoConsiderado: true } }, resultado: 20 }).estado, "diferenca_identificada");
  const ops = normalizarOperacoes(operacoesDaConferencia(total, { tipo: "pedidos", chaves: [A] }, "conf1"));
  const sim = aplicarOperacoes({ base: b, operacoes: ops });
  eq("aplicar como simulação chega ao resultado do gestor", sim.resultado.orderRows.find((x) => x["ID do pedido"] === A).LC, 8.86);
  eq("e o original fica intacto", b.porPedido.get(A).LC, -2.02);
  const fs = fichaDoPedido(b, sim, A, ctx);
  ok("ficha ajustada: equações fecham e marcam o que mudou", fs.alterado && fs.equacoes.every((e) => e.confere) && val(fs, "afiliados_comissao").maturidade === "manual" && val(fs, "afiliados_comissao").original === 8.27);
}

// ── Consultas sobre volume ───────────────────────────────────────────────────
{
  const { snapshot, custos } = F.extracaoSintetica(2000);
  const v = base(snapshot, custos, { ads: 900, fullCost: 50 });
  const idx = C.indicePedidos(v);
  const p = C.populacoes(v, idx);
  ok("populações particionam pedidos e bruto", p.confere);
  eq("bruto das populações = motor (cancelados continuam no bruto)", p.total.bruto, v.resultado.summary.shopee.faturamentoBrutoComercial.antesCupons);
  ok("cancelados têm valor no bruto e LC vazio", p.exclusivas.find((x) => x.classe === "canceladaPaga").bruto > 0 && p.exclusivas.find((x) => x.classe === "canceladaPaga").lc === null);
  eq("verificações de integridade", C.verificacoes(v, META).filter((x) => !x.ok).map((x) => x.id), []);
  const s = v.resultado.summary;
  let lc = 0, rep = 0, fecham = true;
  for (const pr of v.resultado.productRows) {
    const c = C.composicaoDoProduto(v, null, { itemId: pr["ID do item"], modelId: pr["ID do model"] });
    lc += Math.round((c.resumo.lc || 0) * 100); rep += Math.round(c.resumo.repasse * 100);
    if (!c.equacoes.every((e) => e.id === "lc" || e.confere)) fecham = false;
    if (pr.LC !== c.resumo.lc && !(pr["Linhas sem LC"])) fecham = false;
  }
  ok("composição de todo produto fecha", fecham);
  eq("soma dos produtos = LC do fechamento", lc / 100, s.contributionProfitTotal);
  const dv = C.diferencaEntreVisoes(v);
  const proj = calcularFechamentoShopeeApi({ snapshot, costMap: v.costMap, ajustes: { ads: 900, fullCost: 50, visaoFinanceira: "vendas_validas" } });
  eq("diferença entre visões: pedidos e valores explicam o total", F.r2(dv.reduce((t, x) => t + (x.lc || 0), 0)), F.r2(proj.summary.contributionProfitTotal - s.contributionProfitTotal));
  const f = C.filtrarPedidos(v, idx, { busca: "0000042" });
  eq("busca por sufixo", f.lista.map((x) => x.id), ["SINTETICO0000042"]);
  const alvo = idx.find((x) => x.repasse);
  ok("busca por valor devolve todos os que batem", C.filtrarPedidos(v, idx, { busca: String(alvo.repasse.toFixed(2)).replace(".", ",") }).lista.some((x) => x.id === alvo.id));
  ok("intervalo de repasse", C.filtrarPedidos(v, idx, { campoValor: "repasse", valorMin: 50, valorMax: 60 }).lista.every((x) => x.repasse >= 50 && x.repasse <= 60));
  eq("grupos de margem particionam os pedidos com LC", ["margem_negativa", "margem_baixa", "margem_intermediaria", "margem_alta", "margem_excepcional"].reduce((t, g) => t + C.filtrarPedidos(v, idx, { grupo: g }).lista.length, 0), idx.filter((x) => x.mc !== null).length);
  const { abrirPedido } = require("../services/shopee/composicao/ajustes");
  const m = C.medianaDaVariacao(v, abrirPedido(v, idx.find((x) => x.participa && x.itens === 1).id));
  ok("mediana informa amostra e excluídos", Number.isInteger(m.amostra) && Number.isInteger(m.excluidos));
}
console.log(`${checks} verificações ok`);
