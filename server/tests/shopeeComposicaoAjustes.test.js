// Composição financeira e motor de ajustes do fechamento Shopee (Financeiro V3).
// Dados SINTÉTICOS; sem rede e sem banco.
const assert = require("assert");
const { calcularFechamentoShopeeApi } = require("../services/shopee/fechamento/calculoFinanceiroShopee");
const { buildShopeeCostMap } = require("../services/fechamentoFinanceiro/shopeePerformanceService");
const { impressaoResultado } = require("../services/shopee/fechamento/fechamentoShopeeApiRepository");
const { decompor, zero } = require("../services/shopee/composicao/pedido");
const { DO_REPASSE, COMPONENTES } = require("../services/shopee/composicao/componentes");
const { prepararBase, aplicarOperacoes, impactoPorOperacao } = require("../services/shopee/composicao/ajustes");
const { normalizarOperacoes } = require("../services/shopee/composicao/operacoes");
const { aprenderTarifas, recalcularTarifas } = require("../services/shopee/composicao/tarifas");
const F = require("./helpers/shopeeComposicaoFixture");

let checks = 0;
const eq = (label, a, b) => { assert.deepStrictEqual(a, b, `${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); checks += 1; };
const ok = (label, c) => { assert.ok(c, label); checks += 1; };
const falha = (label, f, code) => { let e = null; try { f(); } catch (x) { e = x; } ok(`${label} (${e && e.code})`, e && (!code || e.code === code)); };

function base(snapshot, custos, ajustes = {}) {
  const costMap = buildShopeeCostMap(custos);
  const resultado = calcularFechamentoShopeeApi({ snapshot, costMap, ajustes });
  return prepararBase({ snapshot, costMap, ajustes, metodologia: resultado.summary.versaoCalculo, resultado });
}
let seq = 0;
const op = (o) => ({ id: `op${++seq}`, escopo: { tipo: "fechamento" }, ...o });
const rodar = (b, ...ops) => aplicarOperacoes({ base: b, operacoes: normalizarOperacoes(ops) });
const pedido = (r, sn) => r.resultado.orderRows.find((x) => x["ID do pedido"] === sn);
const A = F.COM_AFILIADO, B = F.SEM_AFILIADO;
const bermudas = () => base(F.snapshotShopee([F.bermudaComAfiliado(), F.bermudaSemAfiliado()]), F.CUSTOS_BERMUDA, { ads: 100 });

// ── 1. Composição ────────────────────────────────────────────────────────────
{
  const b = bermudas();
  const a = b.porPedido.get(A);
  eq("A: repasse/CMV/imposto/LC/MC", [a["Repasse usado"], a.CMV, a.Imposto, a.LC, a["MC (%)"]], [49.79, 45, 6.81, -2.02, -2.26]);
  eq("B: repasse/LC", [b.porPedido.get(B)["Repasse usado"], b.porPedido.get(B).LC], [58.73, 6.92]);
  const d = decompor(b.pedidos.get(A), { repasseMotor: 49.79, linhasMotor: [49.79] });
  eq("A: componentes em centavos", ["receita", "comissao", "servico", "afiliados_comissao", "afiliados_servico", "recarga_ads", "nao_identificado"].map((k) => d.valores[k]), [8955, 1075, 1779, 827, 116, 179, 0]);
  eq("A: componentes fecham com o repasse", DO_REPASSE.reduce((s, c) => s + c.sinal * zero(d.valores[c.id]), 0), 4979);
  const e = decompor(b.pedidos.get(B), {});
  eq("A × B: 8,27 + 1,16 − 0,49 = 8,94", e.repasse - d.repasse, 894);
}
// Resíduo, ajuste posterior, devolução com cupom estornado e sem financeiro.
{
  const p = F.pedidoShopee("TESTERESIDUO01", { itens: [{ item: 1, preco: 50 }], comissao: 5, residuo: -1.5, ajuste: 2 });
  const d = decompor(p, {});
  eq("resíduo não vira taxa inventada", [d.valores.nao_identificado, d.valores.ajustes_pedido, d.repasse], [-150, 200, 4550]);
  const r = decompor(F.pedidoShopee("TESTEDEVOL0001", { itens: [{ item: 1, preco: 50, cupom: 3 }], cupom: 0, comissao: 5 }), {});
  eq("cupom estornado na devolução aparece como componente", [r.valores.ajuste_cupom, r.valores.receita, r.repasse, r.valores.nao_identificado], [300, 4700, 4500, 0]);
  // Cancelada/devolvida: a Shopee zera o preço do pedido e mantém o do item.
  const estornada = F.pedidoShopee("TESTEESTORNO01", { itens: [{ item: 1, sku: "E", preco: 50 }, { item: 2, sku: "F", preco: 30 }], status: "CANCELLED", extra: { order_discounted_price: 0, escrow_amount: -1.69, escrow_amount_after_adjustment: -1.69, reverse_shipping_fee: 1.69 } });
  const de = decompor(estornada);
  eq("venda estornada: componente com nome, sem resíduo", [de.valores.estorno_venda, de.valores.nao_identificado, de.repasse, de.linhas.map((l) => l.valores.estorno_venda)], [-8000, 0, -169, [-5000, -3000]]);
  eq("sem escrow: nada vira zero", decompor(F.pedidoShopee("TESTESEMESCROW", { itens: [{ item: 1, preco: 50 }], semEscrow: true }), {}), { semFinanceiro: true, valores: {}, linhas: [], repasse: null, situacao: "ausente" });
}
// Volume: toda linha e todo pedido fecham ao centavo com o motor.
{
  const { snapshot, custos } = F.extracaoSintetica(1500);
  const b = base(snapshot, custos);
  let erros = 0, multi = 0;
  for (const p of snapshot.pedidos) {
    const det = b.detalhe.get(p.orderSn);
    const d = decompor(p, { liberacao: b.liberacoes[p.orderSn], repasseMotor: b.porPedido.get(p.orderSn)["Repasse usado"], linhasMotor: det && det.map((r) => r["Receita líquida"]) });
    const fecha = (v) => DO_REPASSE.reduce((s, c) => s + c.sinal * zero(v[c.id]), 0) === v.repasse;
    if (!fecha(d.valores) || !d.linhas.every((l) => fecha(l.valores))) erros += 1;
    for (const c of COMPONENTES) if (d.linhas.length > 1 && d.valores[c.id] != null && c.rateio === "receita" && c.papel !== "deducao" && d.linhas.reduce((s, l) => s + zero(l.valores[c.id]), 0) !== d.valores[c.id]) erros += 1;
    if (det && det.length > 1) multi += 1;
  }
  eq("linhas e pedidos fecham ao centavo (inclusive multi-item)", erros, 0);
  ok("havia pedidos multi-item", multi > 50);
}

// ── 2. Dependências: componente já dentro do repasse ─────────────────────────
{
  const b = bermudas();
  const sem = rodar(b);
  eq("sem alterações: o motor com ganchos dá o mesmo LC e resultado", [sem.resultado.summary.contributionProfitTotal, sem.resultado.summary.finalResult], [b.resultado.summary.contributionProfitTotal, b.resultado.summary.finalResult]);
  const alvo = { tipo: "pedidos", chaves: [A] };
  const zerar = [op({ componente: "afiliados_comissao", operacao: "zerar", escopo: alvo }), op({ componente: "afiliados_servico", operacao: "zerar", escopo: alvo })];
  const z = rodar(b, ...zerar);
  eq("zerar afiliados: repasse 59,22 e LC 7,41", [pedido(z, A)["Repasse usado"], pedido(z, A).LC], [59.22, 7.41]);
  eq("o outro pedido não muda", pedido(z, B).LC, 6.92);
  const volta = rodar(b, ...zerar, op({ componente: "afiliados_comissao", operacao: "restaurar", escopo: alvo }), op({ componente: "afiliados_servico", operacao: "restaurar", escopo: alvo }));
  eq("restaurar volta exatamente a −2,02", [pedido(volta, A)["Repasse usado"], pedido(volta, A).LC], [49.79, -2.02]);
  eq("ignorar duas vezes não desconta duas vezes", pedido(rodar(b, ...zerar, op({ componente: "afiliados_comissao", operacao: "ignorar", escopo: alvo })), A).LC, 7.41);
  eq("o snapshot original não foi tocado", impressaoResultado(calcularFechamentoShopeeApi({ snapshot: b.snapshot, costMap: b.costMap, ajustes: b.ajustes })), impressaoResultado(b.resultado));

  const r = rodar(b, zerar[0], op({ componente: "repasse", operacao: "definir", valor: 60, escopo: alvo }));
  eq("repasse informado prevalece sobre os componentes", [pedido(r, A)["Repasse usado"], pedido(r, A).LC], [60, 8.19]);
  const st = [...r.porOperacao.values()].find((x) => x.componente === "Repasse da Shopee");
  eq("e o conflito é explícito", st.conflitos[0].codigo, "REPASSE_SUBSTITUI_COMPONENTES");
  eq("composição ajustada continua fechando", DO_REPASSE.reduce((s, c) => s + c.sinal * zero(r.tocados.get(A).linhas[0].a.v[c.id]), 0), 6000);
}

// ── 3. Custos, imposto, preço, despesas e componentes próprios ───────────────
{
  const b = bermudas();
  const alvo = { tipo: "skus", chaves: ["BERMUDA-42"] };
  eq("CMV +5%", pedido(rodar(b, op({ componente: "custo_unitario", operacao: "aumentar_pct", valor: 5, escopo: alvo })), A).CMV, 47.25);
  eq("alíquota de 8% sobre a receita após cupom = 7,16", pedido(rodar(b, op({ componente: "aliquota", operacao: "definir", valor: 8, escopo: alvo }), op({ componente: "base_imposto", valor: "receita", escopo: alvo })), A).Imposto, 7.16);
  eq("imposto em valor", pedido(rodar(b, op({ componente: "imposto", operacao: "definir", valor: 7.16, escopo: alvo })), A).Imposto, 7.16);
  const emb = op({ tipo: "personalizado", nome: "Embalagem adicional", natureza: "despesa", base: "unidade", valor: 1.5, escopo: { tipo: "fechamento" } });
  const e = rodar(b, emb);
  eq("embalagem 1,50 por unidade sai do LC", [pedido(e, A).LC, pedido(e, B).LC, e.resultado.summary.despesasAdicionaisTotal], [-3.52, 5.42, 3]);
  const tot = rodar(b, op({ tipo: "personalizado", nome: "Rateio", natureza: "despesa", base: "total", valor: 0.01, escopo: { tipo: "fechamento" } }));
  eq("total fixo de 0,01 é rateado sem perder centavo", tot.resultado.summary.despesasAdicionaisTotal, 0.01);
  const cred = rodar(b, op({ tipo: "personalizado", nome: "Bônus", natureza: "credito", base: "periodo", valor: 10 }));
  eq("crédito do período melhora o resultado e não o LC", [cred.resultado.summary.finalResult, cred.resultado.summary.contributionProfitTotal], [F.r2(b.resultado.summary.finalResult + 10), b.resultado.summary.contributionProfitTotal]);
  eq("Ads 250", rodar(b, op({ tipo: "periodo", componente: "ads", operacao: "definir", valor: 250 })).resultado.summary.finalResult, F.r2(4.9 - 250));
  const dir = rodar(b, op({ tipo: "resultado", valor: 0, justificativa: "fechar em zero" }));
  eq("ajuste direto vira componente explícito", [dir.resultado.summary.finalResult, dir.extrasPeriodo[0].ajusteDireto, dir.extrasPeriodo[0].valor], [0, true, -9510]);
  const ig = rodar(b, op({ tipo: "participacao", escopo: { tipo: "pedidos", chaves: [A] } }));
  eq("ignorar pedido: sai do LC, fica no bruto", [ig.resultado.summary.contributionProfitTotal, ig.resultado.summary.shopee.faturamentoBrutoComercial.pedidos], [6.92, 2]);

  const preco = rodar(b, op({ componente: "preco", operacao: "definir", valor: 100.55, modoPreco: "manter", escopo: alvo }));
  eq("preço +10 mantendo cobranças: repasse +10", [pedido(preco, A)["Repasse usado"], pedido(preco, A)["Faturamento após cupons"]], [59.79, 99.55]);
  eq("o imposto acompanha o preço (alíquota da base)", pedido(preco, A).Imposto, F.r2(100.55 * 0.0752));
  const rec = rodar(b, op({ componente: "preco", operacao: "definir", valor: 100.55, modoPreco: "recalcular", escopo: alvo }));
  eq("sem regra observada: tarifa mantida e avisada; afiliados seguem o % do pedido", [rec.avisos[0].codigo, zero(rec.tocados.get(A).linhas[0].a.v.comissao), rec.tocados.get(A).linhas[0].a.v.afiliados_comissao], ["TARIFA_MANTIDA", 1075, Math.round(827 * (9955 / 8955))]);
  const qtd = rodar(b, op({ componente: "quantidade", operacao: "definir", valor: 2, escopo: alvo }));
  eq("quantidade 2 dobra receita e CMV", [pedido(qtd, A)["Faturamento bruto"], pedido(qtd, A).CMV], [181.1, 90]);
}

// ── 4. Tarifas observadas por faixa ──────────────────────────────────────────
{
  const baixa = F.pedidosDeTarifa("FAIXABAIXA", { precos: [20, 35, 48, 60, 70, 75, 79], comissao: 0.18, servicoPct: 0.02, fixa: 4, regras: [101, 102, 103] });
  const alta = F.pedidosDeTarifa("FAIXAALTA0", { precos: [80, 84, 88, 92, 96, 99], comissao: 0.12, servicoPct: 0.02, fixa: 16, regras: [111, 102, 113], item: 900200 });
  const snap = F.snapshotShopee([...baixa, ...alta]);
  const t = aprenderTarifas(snap.pedidos);
  const oi = baixa[3].escrow.order_income;
  const dentro = recalcularTarifas(t, oi, 5000, 1);
  eq("mesma faixa: 18% + 2% + 4,00", [dentro.estado, dentro.mudouFaixa, dentro.comissao, dentro.servico], ["observada", false, 900, 500]);
  const troca = recalcularTarifas(t, oi, 9000, 1);
  eq("faixa vizinha observada: 12% + 2% + 16,00", [troca.estado, troca.mudouFaixa, troca.comissao, troca.servico], ["observada", true, 1080, 1780]);
  eq("faixa sem pedidos observados: não inventa", recalcularTarifas(t, oi, 25000, 1).estado, "indeterminada");
  const b = base(snap, [...baixa, ...alta].map((p) => ({ "id do item": String(p.escrow.order_income.items[0].item_id), "id model": "", sku: "", custo: 10, imposto: 0 })));
  const sn = baixa[3].orderSn;
  const r = rodar(b, op({ componente: "preco", operacao: "definir", valor: 90, modoPreco: "recalcular", escopo: { tipo: "pedidos", chaves: [sn] } }));
  eq("preço 60 → 90 recalculado: 90 − 10,80 − 17,80", pedido(r, sn)["Repasse usado"], 61.4);
}

// ── 5. Multi-item, lote, conflitos, registros não alteráveis ─────────────────
{
  const multi = F.pedidoShopee("TESTEMULTI0001", { itens: [{ item: 10, sku: "M-A", preco: 33.33 }, { item: 20, sku: "M-B", preco: 66.67, qtd: 2 }, { item: 30, sku: "M-C", preco: 10 }], comissao: 13.2, servico: 8.01, afiliados: 5.55, servicoAfiliados: 0.77 });
  const cancelado = F.pedidoShopee("TESTECANCEL001", { status: "CANCELLED", itens: [{ item: 10, sku: "M-A", preco: 33.33 }], pago: 0 });
  const semCusto = F.pedidoShopee("TESTESEMCUST01", { itens: [{ item: 99, sku: "SEM", preco: 40 }], comissao: 4 });
  const custos = [10, 20, 30].map((i) => ({ "id do item": String(i), "id model": "", sku: "", custo: 5, imposto: 10 }));
  const b = base(F.snapshotShopee([multi, cancelado, semCusto]), custos, { visaoFinanceira: "vendas_validas" });
  const so = rodar(b, op({ componente: "afiliados_comissao", operacao: "zerar", escopo: { tipo: "produtos", chaves: ["20|"] } }));
  const linhasO = b.detalhe.get("TESTEMULTI0001").map((x) => x["Receita líquida"]);
  const linhasA = so.resultado.detailedRows.filter((x) => x["ID do pedido"] === "TESTEMULTI0001").map((x) => x["Receita líquida"]);
  eq("zerar no produto B só muda a parcela dele", [linhasA[0], linhasA[2]], [linhasO[0], linhasO[2]]);
  ok("e a parcela dele sobe", linhasA[1] > linhasO[1]);
  eq("pedido = soma das linhas", F.r2(linhasA.reduce((s, x) => s + x, 0)), pedido(so, "TESTEMULTI0001")["Repasse usado"]);
  const frete = rodar(b, op({ componente: "frete_real", operacao: "definir", valor: 10.01 }));
  const st = [...frete.porOperacao.values()][0];
  eq("lote: alcança pedidos do resultado e conta os de fora", [st.pedidos, st.produtos, st.unidades, st.foraDoResultado], [2, 4, 5, 1]);
  eq("frete dentro do repasse com rateio exato", [pedido(frete, "TESTEMULTI0001")["Repasse usado"], st.depois], [F.r2(pedido({ resultado: b.resultado }, "TESTEMULTI0001")["Repasse usado"] - 10.01), 2002]);
  const c = rodar(b, op({ componente: "custo_unitario", operacao: "aumentar_pct", valor: 10, escopo: { tipo: "produtos", chaves: ["99|"] } }));
  ok("sem custo na base: percentual não é aplicado, com motivo", /sem custo/.test([...c.porOperacao.values()][0].naoAlteraveis[0].motivo));
  const d = rodar(b, op({ componente: "custo_unitario", operacao: "definir", valor: 12, escopo: { tipo: "produtos", chaves: ["99|"] } }));
  eq("definir custo sem alíquota na visão projetada: segue pendente de alíquota", d.resultado.pendencias.some((x) => x.codigo === "ALIQUOTA_AUSENTE"), true);
  const dd = rodar(b, op({ componente: "custo_unitario", operacao: "definir", valor: 12, escopo: { tipo: "produtos", chaves: ["99|"] } }), op({ componente: "aliquota", operacao: "definir", valor: 10, escopo: { tipo: "produtos", chaves: ["99|"] } }));
  eq("custo + alíquota: o LC passa a existir", pedido(dd, "TESTESEMCUST01").LC, 20);
  const s2 = rodar(b, op({ componente: "comissao", operacao: "definir_pct", valor: 10 }), op({ componente: "comissao", operacao: "somar", valor: 1 }));
  ok("sobreposição é sinalizada", [...s2.porOperacao.values()][1].conflitos.some((x) => x.codigo === "SOBREPOE_ALTERACAO"));
  eq("cancelado não vira venda", pedido(s2, "TESTECANCEL001").LC, null);
}

// ── 6. Impacto por alteração soma o total ────────────────────────────────────
{
  const { snapshot, custos } = F.extracaoSintetica(600);
  const b = base(snapshot, custos, { ads: 500, visaoFinanceira: "vendas_validas" });
  const ops = normalizarOperacoes([
    op({ componente: "afiliados_comissao", operacao: "zerar" }), op({ componente: "custo_unitario", operacao: "aumentar_pct", valor: 5 }),
    op({ componente: "preco", operacao: "aumentar_pct", valor: 7, modoPreco: "manter" }), op({ tipo: "personalizado", nome: "Embalagem", base: "unidade", valor: 0.37 }),
    op({ tipo: "periodo", componente: "ads", operacao: "aumentar_pct", valor: 50 }), op({ tipo: "personalizado", nome: "Escritório", base: "periodo", valor: 300 }),
    op({ tipo: "resultado", valor: 1234.56, justificativa: "teste" }),
  ]);
  const r = aplicarOperacoes({ base: b, operacoes: ops });
  const imp = impactoPorOperacao({ base: b, operacoes: ops });
  eq("Σ impacto no LC = diferença do LC", F.r2(imp.reduce((s, x) => s + x.impactoLc, 0)), F.r2(r.resultado.summary.contributionProfitTotal - b.resultado.summary.contributionProfitTotal));
  eq("Σ impacto no resultado = diferença do resultado", F.r2(imp.reduce((s, x) => s + x.impactoResultado, 0)), F.r2(r.resultado.summary.finalResult - b.resultado.summary.finalResult));
  eq("determinístico", impressaoResultado(aplicarOperacoes({ base: b, operacoes: ops }).resultado), impressaoResultado(r.resultado));
}

// ── 7. Validação das operações ───────────────────────────────────────────────
falha("campo vazio não vira zero", () => normalizarOperacoes([op({ componente: "comissao", operacao: "definir", valor: "" })]), "VALOR_AUSENTE");
falha("percentual > 100", () => normalizarOperacoes([op({ componente: "comissao", operacao: "definir_pct", valor: 150 })]), "VALOR_FORA_DO_INTERVALO");
falha("componente informativo não é editável", () => normalizarOperacoes([op({ componente: "cupom_shopee", operacao: "zerar" })]), "COMPONENTE_INVALIDO");
falha("preço zero é recusado", () => normalizarOperacoes([op({ componente: "preco", operacao: "zerar" })]), "ZERAR_NAO_PERMITIDO");
falha("ajuste direto exige justificativa", () => normalizarOperacoes([op({ tipo: "resultado", valor: 10 })]), "JUSTIFICATIVA_OBRIGATORIA");
falha("escopo vazio", () => normalizarOperacoes([op({ componente: "comissao", operacao: "zerar", escopo: { tipo: "pedidos", chaves: [] } })]), "ESCOPO_VAZIO");
falha("id repetido", () => normalizarOperacoes([{ ...op({ componente: "comissao", operacao: "zerar" }), id: "x" }, { ...op({ componente: "servico", operacao: "zerar" }), id: "x" }]), "ALTERACAO_DUPLICADA");
falha("infinito", () => normalizarOperacoes([op({ componente: "comissao", operacao: "somar", valor: Infinity })]), "VALOR_INVALIDO");

console.log(`${checks} verificações ok`);
