// Pedidos SINTÉTICOS com a mesma estrutura financeira do escrow da Shopee.
// Nenhum identificador real: contas, pedidos, itens e SKUs são inventados.
const r2 = (v) => Math.round(v * 100) / 100;

const AFILIADOS = "Taxa de Serviço Afiliados do Vendedor";

// itens: [{ item, model, sku, nome, variacao, preco, qtd, cupom, original, ams }]
function pedidoShopee(sn, campos) {
  const c = { status: "COMPLETED", cupom: null, comissao: 0, servico: 0, afiliados: 0, servicoAfiliados: 0, recarga: 0, protecao: 0, freteComprador: 0, freteSubsidio: 0, freteReal: 0, freteReverso: 0, ajuste: 0, criado: 1790000000, pago: 1790000100, regras: null, devolucoes: [], extra: {}, ...campos };
  const itens = c.itens.map((i) => ({
    item_id: i.item, model_id: i.model || 0, item_sku: i.sku || "", model_sku: i.sku || "", item_name: i.nome || `Produto ${i.item}`, model_name: i.variacao || "",
    quantity_purchased: i.qtd || 1, original_price: i.original ?? i.preco, selling_price: i.original ?? i.preco, discounted_price: i.preco,
    discount_from_voucher_seller: i.cupom || 0, ams_commission_fee: i.ams || 0, seller_discount: 0,
  }));
  const bruto = r2(itens.reduce((s, i) => s + i.discounted_price, 0));
  const cupom = c.cupom ?? r2(itens.reduce((s, i) => s + i.discount_from_voucher_seller, 0));
  const escrow = r2(bruto - cupom - c.comissao - c.servico - c.afiliados - c.servicoAfiliados - c.recarga - c.protecao + c.freteComprador + c.freteSubsidio - c.freteReal - c.freteReverso + (c.residuo || 0));
  const regras = c.regras || { comissao: [], servico: [] };
  return {
    orderSn: sn,
    statusLista: c.status,
    detalhe: { order_sn: sn, order_status: c.status, currency: "BRL", create_time: c.criado, pay_time: c.pago, update_time: c.criado + 900000, cancel_by: c.canceladoPor || "", cancel_reason: c.motivo || "", payment_method: "Pix", shipping_carrier: "Transportadora Teste" },
    escrowOrigem: "batch",
    escrow: c.semEscrow ? null : {
      order_sn: sn,
      return_order_sn_list: c.devolucoes,
      buyer_payment_info: { buyer_payment_method: "Pix" },
      order_income: {
        items: itens,
        order_original_price: r2(itens.reduce((s, i) => s + i.original_price, 0)),
        order_discounted_price: bruto, voucher_from_seller: cupom, voucher_from_shopee: 0, coins: 0, pix_discount: 0,
        buyer_total_amount: r2(bruto - cupom + c.freteComprador),
        commission_fee: c.comissao, net_commission_fee: c.comissao, service_fee: r2(c.servico + c.servicoAfiliados), net_service_fee: r2(c.servico + c.servicoAfiliados),
        net_commission_fee_info_list: regras.comissao.map(([id, v]) => ({ rule_id: id, fee_amount: v, rule_display_name: "Comissão" })),
        net_service_fee_info_list: [...regras.servico.map(([id, v]) => ({ rule_id: id, fee_amount: v, rule_display_name: "Serviço" })), ...(c.servicoAfiliados ? [{ rule_id: 0, fee_amount: c.servicoAfiliados, rule_display_name: AFILIADOS }] : [])],
        seller_product_rebate: { amount: 0, commission_fee_offset: 0, service_fee_offset: 0 },
        seller_transaction_fee: 0, seller_order_processing_fee: 0, seller_coin_cash_back: 0,
        order_ams_commission_fee: c.afiliados, ads_escrow_top_up_fee_or_technical_support_fee: c.recarga,
        shipping_seller_protection_fee_amount: c.protecao, buyer_paid_shipping_fee: c.freteComprador, shopee_shipping_rebate: c.freteSubsidio,
        actual_shipping_fee: c.freteReal, reverse_shipping_fee: c.freteReverso, seller_return_refund: 0, seller_lost_compensation: 0,
        escrow_amount: escrow, escrow_amount_after_adjustment: r2(escrow + c.ajuste), total_adjustment_amount: c.ajuste,
        ...c.extra,
      },
    },
  };
}

function snapshotShopee(pedidos, { competencia = "2026-09", liberados = "concluidos", conta = 7 } = {}) {
  const liberacoes = {};
  for (const p of pedidos) {
    const oi = p.escrow && p.escrow.order_income;
    if (oi && (liberados === "todos" || (liberados === "concluidos" && p.detalhe.order_status === "COMPLETED"))) {
      liberacoes[p.orderSn] = { payoutAmount: oi.escrow_amount_after_adjustment, escrowReleaseTime: p.detalhe.create_time + 800000 };
    }
  }
  return {
    versao: "teste/1", app: "erp", competencia, conta: { id: conta }, extraidoEm: "2026-10-02T12:00:00.000Z",
    cobertura: { pedidosListados: pedidos.length, pedidosNoSnapshot: pedidos.length, comDetalhe: pedidos.length, comEscrow: pedidos.filter((p) => p.escrow).length },
    liberacoes: { disponivel: true, liberacoes }, erros: [], avisos: [], pedidos,
  };
}

// Caso de regressão A/B (bermuda): mesmo preço, um com afiliado, outro sem.
const COM_AFILIADO = "TESTEAFILIADO01";
const SEM_AFILIADO = "TESTESEMAFIL002";
const bermudaComAfiliado = () => pedidoShopee(COM_AFILIADO, {
  itens: [{ item: 900001, model: 9042, sku: "BERMUDA-42", nome: "Bermuda sintética", variacao: "42", preco: 90.55, original: 90.55, cupom: 1, ams: 8.27 }],
  comissao: 10.75, servico: 17.79, afiliados: 8.27, servicoAfiliados: 1.16, recarga: 1.79,
  regras: { comissao: [[11, 10.75]], servico: [[21, 1.79], [22, 16]] },
});
const bermudaSemAfiliado = () => pedidoShopee(SEM_AFILIADO, {
  itens: [{ item: 900001, model: 9038, sku: "BERMUDA-38", nome: "Bermuda sintética", variacao: "38", preco: 90.55, original: 90.55, cupom: 1 }],
  comissao: 10.75, servico: 17.79, recarga: 1.79, protecao: 0.49,
  regras: { comissao: [[11, 10.75]], servico: [[21, 1.79], [22, 16]] },
});
const CUSTOS_BERMUDA = [
  { "id do item": "900001", "id model": "9042", sku: "", custo: 45, imposto: 7.52 },
  { "id do item": "900001", "id model": "9038", sku: "", custo: 45, imposto: 7.52 },
];

// Um pedido por preço de uma família de tarifa (14%/18% + fixa por faixa),
// para o aprendizado de tarifas observadas. Valores sintéticos.
function pedidosDeTarifa(prefixo, { precos, comissao, servicoPct, fixa, regras, item = 900100 }) {
  return precos.map((preco, i) => {
    const com = r2(preco * comissao), pct = r2(preco * servicoPct);
    return pedidoShopee(`${prefixo}${String(i).padStart(3, "0")}`, {
      itens: [{ item: item + i, model: 0, sku: `TAR-${prefixo}-${i}`, preco }],
      comissao: com, servico: r2(pct + fixa), regras: { comissao: [[regras[0], com]], servico: [[regras[1], pct], [regras[2], fixa]] },
    });
  });
}

// Extração grande e determinística (volume), sem aleatoriedade externa.
function extracaoSintetica(n, { multi = 0.1 } = {}) {
  let s = 12345;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pedidos = [];
  for (let k = 0; k < n; k++) {
    const itens = [];
    const q = rnd() < multi ? 2 + Math.floor(rnd() * 2) : 1;
    for (let j = 0; j < q; j++) {
      const item = 700000 + Math.floor(rnd() * 180);
      itens.push({ item, model: item * 10 + j, sku: `SKU-${item}-${j}`, nome: `Produto sintético ${item}`, variacao: `V${j}`, preco: r2(20 + rnd() * 180), qtd: 1 + Math.floor(rnd() * 2), cupom: rnd() < 0.2 ? 1 : 0 });
    }
    const base = itens.reduce((a, i) => a + i.preco - i.cupom, 0);
    const x = rnd();
    const status = x < 0.75 ? "COMPLETED" : x < 0.9 ? "CANCELLED" : x < 0.96 ? "SHIPPED" : x < 0.98 ? "TO_RETURN" : "UNPAID";
    const af = rnd() < 0.15;
    pedidos.push(pedidoShopee(`SINTETICO${String(k).padStart(7, "0")}`, {
      status, itens, comissao: r2(base * 0.12), servico: r2(base * 0.02 + 4 * itens.length), afiliados: af ? r2(base * 0.08) : 0, servicoAfiliados: af ? r2(base * 0.01) : 0,
      protecao: rnd() < 0.3 ? 0.49 : 0, freteReal: 12.5, freteComprador: rnd() < 0.3 ? 5 : 0, freteSubsidio: 0, criado: 1790000000 + k * 60, pago: status === "UNPAID" || (status === "CANCELLED" && rnd() < 0.6) ? 0 : 1790000100 + k * 60,
    }));
    const oi = pedidos[k].escrow.order_income;
    oi.shopee_shipping_rebate = r2(12.5 - oi.buyer_paid_shipping_fee);
    oi.escrow_amount = r2(oi.escrow_amount + oi.shopee_shipping_rebate); oi.escrow_amount_after_adjustment = oi.escrow_amount;
  }
  const custos = [];
  for (let item = 700000; item < 700180; item++) for (let j = 0; j < 3; j++) custos.push({ "id do item": String(item), "id model": String(item * 10 + j), sku: "", custo: 10 + (item % 40), imposto: 8 });
  return { snapshot: snapshotShopee(pedidos), custos };
}

module.exports = { pedidoShopee, snapshotShopee, bermudaComAfiliado, bermudaSemAfiliado, CUSTOS_BERMUDA, COM_AFILIADO, SEM_AFILIADO, pedidosDeTarifa, extracaoSintetica, r2 };
