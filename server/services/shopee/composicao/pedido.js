// Decomposição de UM pedido da extração nos componentes do catálogo, em
// CENTAVOS inteiros, no pedido e em cada linha. Função pura: sem rede nem banco.
//
// O rateio entre linhas usa a MESMA regra do motor (allocateByRevenue sobre o
// preço praticado): a soma das linhas fecha com o pedido e o repasse da linha é
// o do motor. Não existe uma segunda metodologia aqui.
const { allocateByRevenue } = require("../../../utils/fechamento/financeiroShared");
const { linhasDoEscrow, money } = require("../fechamento/calculoFinanceiroShopee");
const { DO_REPASSE, componente } = require("./componentes");

const cent = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * 100));
const reais = (c) => (c === null || c === undefined ? null : c / 100);
const zero = (c) => (c === null || c === undefined ? 0 : c);

// A taxa de serviço de afiliados vem só na lista de regras (rule_id 0).
function servicoDeAfiliados(oi) {
  let total = 0;
  for (const r of Array.isArray(oi.net_service_fee_info_list) ? oi.net_service_fee_info_list : []) {
    if (/afiliad|affiliate/i.test(String(r.rule_display_name || r.rule_name || r.fee_name || ""))) total += cent(money(r.fee_amount)) || 0;
  }
  return total;
}

// Rateio por receita em centavos. Receita toda zerada (devolução): partes iguais
// resolvidas pela própria função do motor.
function ratear(totalCent, linhas) {
  if (totalCent === null || totalCent === undefined) return linhas.map(() => null);
  if (!totalCent) return linhas.map(() => 0);
  return allocateByRevenue(totalCent / 100, linhas.map((l) => ({ units: l.quantidade || 0, productRevenue: reais(l.bruto) }))).map(cent);
}

// Magnitudes do pedido lidas do escrow (o sinal está no catálogo).
function valoresDoEscrow(oi, brutoCent, cupomItensCent) {
  const campo = (k) => cent(money(oi[k]));
  const afServ = servicoDeAfiliados(oi);
  const servicoBruto = campo("service_fee");
  const rebate = oi.seller_product_rebate || {};
  const v = {
    preco_original: campo("order_original_price"),
    desconto_vendedor: campo("order_seller_discount") ?? campo("seller_discount"),
    desconto_shopee: campo("shopee_discount"),
    receita_bruta: brutoCent,
    cupom_vendedor: cupomItensCent,
    estorno_venda: campo("order_discounted_price") === null || brutoCent === null ? 0 : campo("order_discounted_price") - brutoCent,
    ajuste_cupom: campo("voucher_from_seller") === null ? 0 : cupomItensCent - campo("voucher_from_seller"),
    cupom_shopee: campo("voucher_from_shopee"),
    moedas: campo("coins"),
    pix: campo("pix_discount"),
    promocao_cartao: campo("credit_card_promotion"),
    pago_comprador: campo("buyer_total_amount"),
    comissao: campo("commission_fee"),
    servico: servicoBruto === null ? null : servicoBruto - afServ,
    transacao: campo("seller_transaction_fee"),
    processamento: campo("seller_order_processing_fee"),
    incentivo_comissao: cent(money(rebate.commission_fee_offset)),
    incentivo_servico: cent(money(rebate.service_fee_offset)),
    comissao_liquida: campo("net_commission_fee"),
    servico_liquido: campo("net_service_fee"),
    afiliados_comissao: campo("order_ams_commission_fee"),
    afiliados_servico: afServ,
    frete_comprador: campo("buyer_paid_shipping_fee"),
    frete_subsidio: campo("shopee_shipping_rebate"),
    frete_real: campo("actual_shipping_fee"),
    frete_reverso: campo("reverse_shipping_fee"),
    protecao_frete: campo("shipping_seller_protection_fee_amount"),
    desconto_transportadora: campo("shipping_fee_discount_from_3pl"),
    recarga_ads: campo("ads_escrow_top_up_fee_or_technical_support_fee"),
    cashback_vendedor: campo("seller_coin_cash_back"),
    reembolso: cent(money(oi.seller_return_refund ?? oi.refund_amount_to_buyer)),
    compensacao_extravio: campo("seller_lost_compensation"),
  };
  const escrow = campo("escrow_amount");
  const escrowFinal = campo("escrow_amount_after_adjustment");
  // Soma dos componentes conhecidos (os que entram no escrow).
  let soma = 0;
  for (const c of DO_REPASSE) if (v[c.id] !== undefined && v[c.id] !== null) soma += c.sinal * v[c.id];
  v.nao_identificado = escrow === null || brutoCent === null ? null : escrow - soma;
  v.ajustes_pedido = escrow === null || escrowFinal === null ? 0 : escrowFinal - escrow;
  return { v, escrow, escrowFinal: escrowFinal ?? escrow };
}

// `liberacao` = { payoutAmount, escrowReleaseTime } | null; `repasseMotor` = o
// repasse que o motor usou (em reais) ou null quando o pedido ficou fora.
// `linhasMotor` = repasse por linha do motor (detailedRows), na ordem dos itens.
function decompor(pedido, { liberacao = null, repasseMotor = null, linhasMotor = null } = {}) {
  const esc = pedido && pedido.escrow;
  const oi = esc && esc.order_income ? esc.order_income : null;
  if (!oi) return { semFinanceiro: true, valores: {}, linhas: [], repasse: null, situacao: "ausente" };
  const itens = linhasDoEscrow(pedido.orderSn, oi);
  const cru = Array.isArray(oi.items) ? oi.items : [];
  const linhas = itens.map((l, i) => ({
    indice: i,
    itemId: l.itemId, modelId: l.modelId, sku: l.sku, produto: l.product, variacao: l.variationName,
    quantidade: l.quantity,
    bruto: cent(l.grossRevenue),
    cupom: cent(l.cupomVendedor) || 0,
    precoOriginal: cent(l.precoOriginal),
    descontoVendedor: cent(money(cru[i] && cru[i].seller_discount)),
    afiliadosItem: cent(l.afiliadosItem),
    valores: {},
  }));
  const brutoConhecido = linhas.length > 0 && linhas.every((l) => l.bruto !== null);
  const bruto = brutoConhecido ? linhas.reduce((s, l) => s + l.bruto, 0) : null;
  const cupom = linhas.reduce((s, l) => s + l.cupom, 0);
  const { v, escrow, escrowFinal } = valoresDoEscrow(oi, bruto, cupom);

  const payout = liberacao ? cent(money(liberacao.payoutAmount)) : null;
  const usadoMotor = cent(repasseMotor);
  const referencia = usadoMotor ?? (payout ?? escrowFinal);
  v.diferenca_liberacao = referencia === null || escrowFinal === null ? 0 : referencia - escrowFinal;
  v.repasse = referencia;
  v.receita = bruto === null ? null : bruto - cupom;

  // Linhas: preço, cupom e preço original são do item; o resto é rateado.
  for (const l of linhas) {
    l.valores.preco_original = l.precoOriginal;
    l.valores.desconto_vendedor = l.descontoVendedor;
    l.valores.receita_bruta = l.bruto;
    l.valores.cupom_vendedor = l.cupom;
    l.valores.receita = l.bruto === null ? null : l.bruto - l.cupom;
  }
  if (brutoConhecido) {
    const proprios = new Set(["preco_original", "desconto_vendedor", "receita_bruta", "cupom_vendedor", "receita", "repasse", "ajuste_cupom"]);
    for (const [id, total] of Object.entries(v)) {
      if (proprios.has(id)) continue;
      const partes = ratear(total, linhas);
      linhas.forEach((l, i) => { l.valores[id] = partes[i]; });
    }
    // Cupom no repasse: o do escrow, rateado por receita como o motor rateia o líquido.
    const partesCupom = ratear(cupom - zero(v.ajuste_cupom), linhas);
    linhas.forEach((l, i) => { l.valores.ajuste_cupom = l.cupom - zero(partesCupom[i]); });
    const nets = linhasMotor && linhasMotor.length === linhas.length && linhasMotor.every((x) => x !== null && x !== undefined)
      ? linhasMotor.map(cent)
      : ratear(referencia, linhas);
    linhas.forEach((l, i) => {
      l.valores.repasse = nets[i];
      let soma = 0;
      for (const c of DO_REPASSE) soma += c.sinal * zero(l.valores[c.id]);
      l.valores.arredondamento = nets[i] === null ? 0 : nets[i] - soma;
    });
    v.arredondamento = linhas.reduce((s, l) => s + zero(l.valores.arredondamento), 0);
  }
  return {
    semFinanceiro: false, valores: v, linhas, bruto, cupom, escrow, escrowFinal, payout,
    repasse: referencia, usadoNoResultado: usadoMotor !== null,
    situacao: payout !== null ? "liquidado" : escrowFinal !== null ? "previsto" : "ausente",
    oi,
  };
}

// Valor COM sinal (efeito sobre o subtotal).
function efeito(id, magnitude) {
  const c = componente(id);
  return magnitude === null || magnitude === undefined || !c ? null : c.sinal * magnitude;
}

module.exports = { decompor, ratear, efeito, cent, reais, zero, servicoDeAfiliados };
