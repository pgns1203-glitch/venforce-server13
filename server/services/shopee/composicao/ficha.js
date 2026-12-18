// Ficha individual do pedido: componentes, memória de cálculo, linha do tempo,
// evidências sanitizadas e verificações. Tudo da extração gravada.
const { abrirPedido, motorDoPedido, aliquotaEfetiva } = require("./ajustes");
const { zero, cent, servicoDeAfiliados } = require("./pedido");
const { somarLinhas, internos, listarComponentes, equacoes, regrasParaTela, resumirPedido, detalhePorPedido } = require("./consultas");
const { COMPONENTES } = require("./componentes");
const { VISAO_VALIDAS } = require("../fechamento/calculoFinanceiroShopee");

const r = (c) => (c === null || c === undefined ? null : c / 100);
const iso = (t) => (Number(t) > 0 ? new Date(Number(t) * 1000).toISOString() : null);

// Campos do escrow que a ficha mapeia; o resto, se for número diferente de
// zero, aparece em "campos não mapeados" (só nome e valor, nunca texto livre).
const MAPEADOS = new Set([
  "order_original_price", "original_price", "order_seller_discount", "seller_discount", "shopee_discount", "original_shopee_discount", "order_discounted_price", "voucher_from_seller", "voucher_from_shopee",
  "coins", "pix_discount", "credit_card_promotion", "buyer_total_amount", "commission_fee", "net_commission_fee", "service_fee", "net_service_fee", "seller_transaction_fee", "seller_order_processing_fee",
  "order_ams_commission_fee", "buyer_paid_shipping_fee", "shopee_shipping_rebate", "actual_shipping_fee", "reverse_shipping_fee", "shipping_seller_protection_fee_amount", "shipping_fee_discount_from_3pl",
  "ads_escrow_top_up_fee_or_technical_support_fee", "seller_coin_cash_back", "seller_return_refund", "seller_lost_compensation", "escrow_amount", "escrow_amount_after_adjustment", "total_adjustment_amount",
]);
// Derivados/somatórios da própria Shopee: não são cobrança nova.
const DERIVADOS = new Set(["order_selling_price", "cost_of_goods_sold", "original_cost_of_goods_sold", "final_shipping_fee", "estimated_shipping_fee", "order_chargeable_weight", "payment_promotion"]);
const SENSIVEL = /name|user|address|phone|email|cpf|cnpj|document|token|secret|key/i;

function linhaDoTempo(pedido, row, lib) {
  const d = pedido.detalhe || {};
  const esc = pedido.escrow || {};
  const devolucoes = Array.isArray(esc.return_order_sn_list) ? esc.return_order_sn_list.filter(Boolean) : [];
  const st = String(d.order_status || pedido.statusLista || "").toUpperCase();
  const ev = (id, rotulo, data, estado, detalhe = null) => ({ id, rotulo, data, estado, detalhe });
  const SEM_DATA = "a Shopee não informa a data na extração";
  const cancelado = /CANCEL/.test(st);
  const enviado = ["SHIPPED", "TO_CONFIRM_RECEIVE", "COMPLETED", "TO_RETURN"].includes(st);
  const ajuste = Number(esc.order_income && esc.order_income.total_adjustment_amount) || 0;
  return [
    ev("criacao", "Criação do pedido", iso(d.create_time), "ocorreu", "define a competência"),
    ev("pagamento", "Pagamento", iso(d.pay_time), Number(d.pay_time) > 0 ? "ocorreu" : "nao_ocorreu", Number(d.pay_time) > 0 ? null : "sem pagamento registrado"),
    cancelado ? null : ev("prazo_envio", "Prazo de envio", iso(d.ship_by_date), Number(d.ship_by_date) > 0 ? "previsto" : "nao_informado"),
    cancelado ? null : ev("envio", "Envio", null, enviado ? "ocorreu" : "nao_ocorreu", enviado ? SEM_DATA : null),
    ["TO_CONFIRM_RECEIVE", "COMPLETED", "TO_RETURN"].includes(st) ? ev("entrega", "Entrega", null, "ocorreu", SEM_DATA) : null,
    cancelado ? ev("cancelamento", "Cancelamento", null, "ocorreu", [d.cancel_by ? `por ${d.cancel_by}` : null, d.cancel_reason || null, SEM_DATA].filter(Boolean).join(" · ")) : null,
    st === "COMPLETED" ? ev("conclusao", "Conclusão", null, "ocorreu", SEM_DATA) : null,
    devolucoes.length ? ev("devolucao", "Devolução", null, "ocorreu", `${devolucoes.length} devolução(ões) · ${SEM_DATA}`) : null,
    row["Reembolso ao comprador"] ? ev("reembolso", "Reembolso ao comprador", null, "ocorreu", `R$ ${Math.abs(row["Reembolso ao comprador"]).toFixed(2)}`) : null,
    lib && lib.escrowReleaseTime ? ev("liberacao", "Liberação financeira", iso(lib.escrowReleaseTime), "ocorreu", `R$ ${Number(lib.payoutAmount).toFixed(2)} liberados`) : ev("liberacao", "Liberação financeira", null, cancelado ? "nao_se_aplica" : "nao_ocorreu", cancelado ? null : "repasse previsto pelo escrow"),
    ajuste ? ev("ajuste", "Ajuste posterior da Shopee", null, "ocorreu", `R$ ${ajuste.toFixed(2)}`) : null,
    ev("atualizacao", "Última atualização na Shopee", iso(d.update_time), Number(d.update_time) > 0 ? "ocorreu" : "nao_informado"),
  ].filter(Boolean);
}

function participacao(base, sn) {
  const c = motorDoPedido(base, sn, "concluidas"), v = motorDoPedido(base, sn, VISAO_VALIDAS);
  const concluida = !!(c && c.row["Classificação"] === "Concluída");
  return {
    concluidas: { participa: concluida, motivo: c ? c.row["Critério"] : null },
    validas: { participa: !!(v && v.participa), motivo: v ? v.row["Critério"] : null },
    bruto: { participa: true, motivo: "Todo pedido criado no mês entra no faturamento bruto comercial, inclusive cancelado." },
  };
}

function evidencias(w, pedido, lib, meta) {
  const oi = w.decomposto.oi || {};
  const v = w.decomposto.valores;
  const campos = COMPONENTES.filter((c) => c.origem === "marketplace" && c.campo).map((c) => {
    const cru = /^[a-z_.]+$/.test(c.campo) ? c.campo.split(".").slice(1).reduce((o, k) => (o ? o[k] : undefined), { [c.campo.split(".")[1]]: (c.campo.startsWith("order_income.") ? oi : oi.seller_product_rebate || {})[c.campo.split(".")[1]] }) : undefined;
    return { id: c.id, rotulo: c.rotulo, campo: c.campo, original: typeof cru === "number" ? cru : null, processado: r(v[c.id]) };
  }).filter((x) => x.processado !== null || x.original !== null);
  const naoMapeados = [], derivados = [];
  for (const [k, x] of Object.entries(oi)) {
    if (typeof x !== "number" || !x || MAPEADOS.has(k) || SENSIVEL.test(k)) continue;
    (DERIVADOS.has(k) ? derivados : naoMapeados).push({ campo: k, valor: x });
  }
  return {
    fonte: "API da Shopee (get_escrow_detail, get_order_detail, get_escrow_list), gravada na extração",
    extracao: { id: meta.id, extraidoEm: meta.extraidoEm, integral: meta.integral, sha256: meta.sha256 ? String(meta.sha256).slice(0, 12) : null },
    origemEscrow: pedido.escrowOrigem || null,
    payout: lib ? { valor: Number(lib.payoutAmount), liberadoEm: iso(lib.escrowReleaseTime) } : null,
    campos, naoMapeados, derivados,
    transformacoes: [
      "Valores convertidos para centavos inteiros; o sinal vem do papel do componente, não do campo.",
      `Taxa de serviço separada da de afiliados pela lista de regras (${(servicoDeAfiliados(oi) / 100).toFixed(2)} de afiliados).`,
      w.linhas.length > 1 ? "Componentes do pedido rateados entre os itens pela receita de cada um (regra do motor)." : "Um item: sem rateio.",
    ],
  };
}

function verificar(w, itens, comps, situacao) {
  const d = w.decomposto;
  const ok = (id, rotulo, x, detalhe) => ({ id, rotulo, ok: x, detalhe });
  const residuo = comps.find((c) => c.id === "nao_identificado").valor;
  const rep = comps.find((c) => c.id === "repasse").valor;
  return [
    ok("consistencia", "Consistência matemática", !residuo, residuo ? `Componente ainda não identificado: R$ ${residuo.toFixed(2)}` : "os componentes somam o repasse ao centavo"),
    ok("repasse", "Confirmação do repasse", situacao === "liquidado", situacao === "liquidado" ? `R$ ${zero(d.payout) / 100} liberado pela Shopee${d.payout === d.escrowFinal ? ", igual ao escrow" : ", diferente do escrow"}` : "repasse ainda previsto: a Shopee não liberou o valor"),
    ok("premissas", "Premissas internas", itens.every((i) => i.custo !== null && i.aliquota !== null), itens.every((i) => i.custo !== null) ? "custo e alíquota vêm da base da conta; a Shopee não os confirma" : "há item sem custo na base"),
    ok("rateio", "Soma dos itens", itens.reduce((t, i) => t + zero(cent(i.repasse)), 0) === cent(rep), itens.length > 1 ? "parcelas dos itens somam o pedido" : "um item"),
  ];
}

// `ajuste`: resultado de aplicarOperacoes, ou null (visão original).
function fichaDoPedido(base, ajuste, sn, { meta, custos }) {
  const pedido = base.pedidos.get(sn);
  const row = base.porPedido.get(sn);
  if (!pedido || !row) return null;
  const tocado = ajuste ? ajuste.tocados.get(sn) : null;
  const w = tocado || abrirPedido(base, sn);
  const det = ajuste ? (ajuste.detalhe ||= detalhePorPedido(ajuste.resultado)) : base.detalhe;
  const motorO = base.detalhe.get(sn) || null;
  const motorA = det.get(sn) || null;
  const io = internos(motorO), ia = internos(motorA);
  const lib = base.liberacoes[sn] || null;
  const situacao = w.decomposto.situacao;
  const vo = w.decomposto.semFinanceiro ? {} : { ...w.decomposto.valores };
  const va = tocado ? { ...vo, ...somarLinhas(w.linhas, "a") } : vo;
  if (tocado && !tocado.linhas.some((l) => l.a.v.ajuste_repasse)) va.ajuste_repasse = vo.ajuste_repasse ?? null;
  const comps = listarComponentes({ vo, va, io, ia, situacao, ajustado: !!tocado, semFinanceiro: w.decomposto.semFinanceiro });
  const oi = w.decomposto.oi || null;
  const unidades = w.linhas.reduce((s, l) => s + (l.a.quantidade || 0), 0);
  const itens = w.linhas.map((l, i) => {
    const m = motorA ? motorA[i] : null;
    const aliq = m && m["Alíquota (%)"] !== null ? m["Alíquota (%)"] : null;
    return {
      chave: `${sn}#${i}`, itemId: l.itemId, modelId: l.modelId, sku: l.sku, produto: l.produto, variacao: l.variacao,
      quantidade: l.a.quantidade, quantidadeOriginal: l.o.quantidade, preco: l.a.quantidade ? zero(l.a.v.receita_bruta) / l.a.quantidade / 100 : null,
      bruto: r(l.a.v.receita_bruta), cupom: r(l.a.v.cupom_vendedor), receita: r(l.a.v.receita), repasse: r(l.a.v.repasse), repasseOriginal: r(l.o.v.repasse),
      custo: m ? m["Custo unitário"] : null, custoOriginal: l.o.custo, cmv: m ? m.CMV : null, aliquota: aliq, baseImposto: l.a.baseImposto, aliquotaNominal: l.a.aliquota, aliquotaEquivalente: aliquotaEfetiva(l),
      incidencia: r(l.a.v.receita_bruta), imposto: m ? m.Imposto : null, despesas: r(l.a.extra), personalizados: l.personalizados.map((x) => ({ nome: x.nome, valor: x.valor / 100, op: x.op })),
      lc: m ? m.LC : null, mc: m && m.MC !== null ? m.MC / 100 : null, matchCusto: m ? m["Match de custo"] : null, afiliadosDoItem: r(l.afiliadosItem),
      participacao: zero(l.a.v.receita_bruta) && w.decomposto.bruto ? l.o.v.receita_bruta / w.decomposto.bruto : null, tarifa: l.tarifa || null,
    };
  });
  return {
    pedido: sn,
    resumo: resumirPedido(w, w.linhas, motorA, ajuste ? (ajuste.porPedido ||= new Map(ajuste.resultado.orderRows.map((x) => [x["ID do pedido"], x]))).get(sn) : row, tocado ? "a" : "o"),
    resumoOriginal: resumirPedido(w, w.linhas, motorO, row, "o"),
    alterado: !!tocado,
    classe: row["Classificação"], criterio: (ajuste ? ajuste.porPedido.get(sn) : row)["Critério"], status: row["Status Shopee"], situacaoRepasse: situacao,
    criado: row["Criado em"], pagoEm: row["Pago em"],
    itens, componentes: comps, equacoes: equacoes(comps, ia), regras: regrasParaTela(oi, va.receita, unidades),
    base: custos, denominador: r(ia.receitaComCusto),
    participacao: participacao(base, sn), linhaDoTempo: linhaDoTempo(pedido, row, lib), evidencias: evidencias(w, pedido, lib, meta),
    verificacoes: verificar(w, itens, comps, situacao),
  };
}

module.exports = { fichaDoPedido, linhaDoTempo };
