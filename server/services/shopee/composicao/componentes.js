// Catálogo tipado dos componentes financeiros de um pedido Shopee.
//
// `papel` é ESTRUTURAL (o motor de ajustes decide por ele, não por texto):
//   "repasse"     já está DENTRO do repasse da Shopee: explica o repasse e
//                 nunca é deduzido de novo; alterá-lo move o repasse;
//   "deducao"     sai DEPOIS do repasse (CMV, imposto, despesas adicionais);
//   "periodo"     sai do resultado do mês (Ads, FULL, afiliados complementares);
//   "informativo" só explica — não soma nem move nada;
//   "subtotal"    soma de outros componentes: nunca é somado junto com eles.
// `sinal`: efeito do valor (guardado como magnitude) sobre o subtotal.
// Provado em 18/12/2026 sobre todas as extrações gravadas: preço − cupom −
// tarifas brutas − afiliados − recarga − proteção − cashback + saldo do frete −
// frete reverso = escrow_amount, ao centavo, em 100% dos pedidos.

const GRUPOS = Object.freeze([
  { id: "comercial", rotulo: "Comercial" },
  { id: "tarifas", rotulo: "Comissões e taxas" },
  { id: "afiliados", rotulo: "Afiliados" },
  { id: "logistica", rotulo: "Logística" },
  { id: "financeiro", rotulo: "Financeiro" },
  { id: "interno", rotulo: "Custos e impostos" },
]);

function def(id, grupo, rotulo, papel, natureza, sinal, campo, quem, descricao, extra = {}) {
  return Object.freeze({
    id, grupo, rotulo, papel, natureza, sinal, campo, quem, descricao,
    origem: extra.origem || "marketplace",
    editavel: extra.editavel === true,
    essencial: extra.essencial === true,
    rateio: extra.rateio || "receita",
    dependeDe: extra.dependeDe || [],
    nota: extra.nota || null,
  });
}

const COMPONENTES = Object.freeze([
  // ── Comercial ──
  def("preco_original", "comercial", "Preço original", "informativo", "informativa", 0, "items[].original_price", "Vendedor", "Preço de tabela, antes de qualquer desconto.", { essencial: true, rateio: "item" }),
  def("desconto_vendedor", "comercial", "Desconto do vendedor", "informativo", "informativa", 0, "items[].seller_discount", "Vendedor", "Diferença entre o preço de tabela e o preço praticado.", { rateio: "item" }),
  def("desconto_shopee", "comercial", "Desconto da Shopee", "informativo", "informativa", 0, "order_income.shopee_discount", "Shopee", "Parte do desconto financiada pela Shopee."),
  def("receita_bruta", "comercial", "Preço praticado", "repasse", "receita", 1, "items[].discounted_price", "Comprador", "Preço de venda com o desconto do vendedor, antes do cupom. Ponto de partida do repasse.", { essencial: true, editavel: true, rateio: "item" }),
  def("cupom_vendedor", "comercial", "Cupom da loja", "repasse", "despesa", -1, "items[].discount_from_voucher_seller", "Vendedor", "Cupom pago pelo vendedor. Reduz a receita.", { editavel: true, rateio: "item" }),
  def("receita", "comercial", "Receita comercial reconhecida", "subtotal", "subtotal", 1, "preço praticado − cupom da loja", "—", "Receita após cupons: denominador da margem.", { essencial: true, origem: "motor", dependeDe: ["receita_bruta", "cupom_vendedor"] }),
  def("estorno_venda", "comercial", "Preço estornado ou ajustado pela Shopee", "repasse", "ajuste", 1, "order_discounted_price − soma dos itens", "Shopee", "A Shopee zera o preço do pedido quando a venda é cancelada ou devolvida, mas mantém o preço nos itens; também aparece quando ela considera um preço diferente do item.", { origem: "motor" }),
  def("ajuste_cupom", "comercial", "Cupom: diferença entre item e repasse", "repasse", "ajuste", 1, "discount_from_voucher_seller − voucher_from_seller", "Shopee", "O cupom do item não é o mesmo que a Shopee aplicou no repasse (zerado na devolução, ou rateado por receita entre os itens).", { origem: "motor" }),
  def("cupom_shopee", "comercial", "Cupom da Shopee", "informativo", "informativa", 0, "order_income.voucher_from_shopee", "Shopee", "Pago pela Shopee: o vendedor recebe sobre o preço cheio."),
  def("moedas", "comercial", "Moedas Shopee", "informativo", "informativa", 0, "order_income.coins", "Shopee", "Moedas usadas pelo comprador, pagas pela Shopee."),
  def("pix", "comercial", "Desconto PIX", "informativo", "informativa", 0, "order_income.pix_discount", "Shopee", "Desconto de PIX bancado pela Shopee."),
  def("promocao_cartao", "comercial", "Promoção de cartão", "informativo", "informativa", 0, "order_income.credit_card_promotion", "Shopee / emissor", "Promoção do meio de pagamento."),
  def("pago_comprador", "comercial", "Pago pelo comprador", "informativo", "informativa", 0, "order_income.buyer_total_amount", "Comprador", "Total desembolsado pelo comprador, com frete e já sem os descontos dele."),
  // ── Comissões e taxas ──
  def("comissao", "tarifas", "Comissão (bruta)", "repasse", "despesa", -1, "order_income.commission_fee", "Vendedor", "Comissão cobrada sobre o preço após o cupom da loja, antes dos incentivos. É a que entra no repasse.", { essencial: true, editavel: true }),
  def("servico", "tarifas", "Taxas de serviço (sem afiliados)", "repasse", "despesa", -1, "order_income.service_fee − serviço de afiliados", "Vendedor", "Taxa fixa por item e percentuais de programas, sem a taxa de serviço de afiliados.", { essencial: true, editavel: true }),
  def("transacao", "tarifas", "Taxa de transação", "repasse", "despesa", -1, "order_income.seller_transaction_fee", "Vendedor", "Taxa do meio de pagamento cobrada do vendedor.", { editavel: true }),
  def("processamento", "tarifas", "Taxa de processamento", "repasse", "despesa", -1, "order_income.seller_order_processing_fee", "Vendedor", "Taxa de processamento do pedido.", { editavel: true }),
  def("incentivo_comissao", "tarifas", "Incentivo sobre a comissão", "informativo", "compensacao", 0, "seller_product_rebate.commission_fee_offset", "Shopee", "Diferença entre comissão bruta e líquida. O repasse usa a bruta e recebe o subsídio pelo preço cheio: somar de novo duplicaria.", { origem: "marketplace" }),
  def("incentivo_servico", "tarifas", "Incentivo sobre o serviço", "informativo", "compensacao", 0, "seller_product_rebate.service_fee_offset", "Shopee", "Diferença entre taxa de serviço bruta e líquida. Não é crédito adicional."),
  def("comissao_liquida", "tarifas", "Comissão líquida", "informativo", "informativa", 0, "order_income.net_commission_fee", "Vendedor", "Comissão como aparece no extrato, calculada sobre o que o comprador pagou."),
  def("servico_liquido", "tarifas", "Serviço líquido (com afiliados)", "informativo", "informativa", 0, "order_income.net_service_fee", "Vendedor", "Taxa de serviço líquida de incentivos."),
  // ── Afiliados ──
  def("afiliados_comissao", "afiliados", "Comissão de afiliados (AMS)", "repasse", "despesa", -1, "order_income.order_ams_commission_fee", "Vendedor", "Comissão do afiliado que gerou a venda. Já descontada no repasse.", { essencial: true, editavel: true }),
  def("afiliados_servico", "afiliados", "Taxa de serviço de afiliados", "repasse", "despesa", -1, "net_service_fee_info_list (Afiliados do Vendedor)", "Vendedor", "Taxa da Shopee sobre a venda por afiliado. Já descontada no repasse.", { essencial: true, editavel: true }),
  // ── Logística ──
  def("frete_comprador", "logistica", "Frete pago pelo comprador", "repasse", "credito", 1, "order_income.buyer_paid_shipping_fee", "Comprador", "Entra no repasse e abate o frete real.", { editavel: true }),
  def("frete_subsidio", "logistica", "Subsídio de frete da Shopee", "repasse", "credito", 1, "order_income.shopee_shipping_rebate", "Shopee", "Parte do frete paga pela Shopee.", { editavel: true }),
  def("frete_real", "logistica", "Frete real", "repasse", "despesa", -1, "order_income.actual_shipping_fee", "Vendedor", "Frete cobrado pela transportadora. Comprador + subsídio − frete real = saldo do vendedor.", { editavel: true }),
  def("frete_reverso", "logistica", "Frete reverso", "repasse", "despesa", -1, "order_income.reverse_shipping_fee", "Vendedor", "Frete de devolução cobrado do vendedor.", { editavel: true }),
  def("protecao_frete", "logistica", "Proteção de frete", "repasse", "despesa", -1, "order_income.shipping_seller_protection_fee_amount", "Vendedor", "Seguro do envio.", { editavel: true }),
  def("desconto_transportadora", "logistica", "Desconto da transportadora", "informativo", "informativa", 0, "order_income.shipping_fee_discount_from_3pl", "Transportadora", "Desconto já refletido no frete real."),
  def("devolucao_facil", "logistica", "Devolução Fácil", "informativo", "informativa", 0, null, "Vendedor", "A API de pagamentos não traz este valor em campo próprio. Se houver cobrança, ela está em outro componente ou em \"não identificado\"."),
  // ── Financeiro ──
  def("recarga_ads", "financeiro", "Recarga de Ads ou serviço técnico", "repasse", "despesa", -1, "order_income.ads_escrow_top_up_fee_or_technical_support_fee", "Vendedor", "A Shopee usa o mesmo campo para recarga de Ads e suporte técnico: a API não distingue qual dos dois foi cobrado.", { editavel: true }),
  def("cashback_vendedor", "financeiro", "Cashback em moedas do vendedor", "repasse", "despesa", -1, "order_income.seller_coin_cash_back", "Vendedor", "Moedas devolvidas ao comprador por conta do vendedor.", { editavel: true }),
  def("reembolso", "financeiro", "Reembolso ao comprador", "informativo", "informativa", 0, "order_income.seller_return_refund", "Vendedor", "Já refletido no preço praticado do pedido: não é descontado outra vez."),
  def("compensacao_extravio", "financeiro", "Compensação por extravio", "informativo", "compensacao", 0, "order_income.seller_lost_compensation", "Shopee", "Informada pela Shopee fora do escrow deste pedido."),
  def("nao_identificado", "financeiro", "Componente ainda não identificado", "repasse", "ajuste", 1, "escrow_amount − componentes", "—", "Diferença entre o repasse informado pela Shopee e a soma dos componentes conhecidos.", { origem: "motor" }),
  def("ajustes_pedido", "financeiro", "Ajustes posteriores da Shopee", "repasse", "ajuste", 1, "escrow_amount_after_adjustment − escrow_amount", "Shopee", "Ajuste lançado depois do cálculo do escrow."),
  def("diferenca_liberacao", "financeiro", "Diferença na liberação", "repasse", "ajuste", 1, "payout_amount − escrow", "Shopee", "Valor liberado diferente do escrow informado."),
  def("ajuste_repasse", "financeiro", "Ajuste manual do repasse", "repasse", "ajuste", 1, "gestor", "Gestor", "Diferença criada ao informar o repasse manualmente.", { origem: "gestor", editavel: true }),
  def("arredondamento", "financeiro", "Arredondamento do rateio", "repasse", "ajuste", 1, "motor", "—", "Centavos do rateio por receita entre os itens do pedido. Soma zero no pedido.", { origem: "motor" }),
  def("repasse", "financeiro", "Repasse da Shopee", "subtotal", "subtotal", 1, "payout_amount ?? escrow_amount_after_adjustment ?? escrow_amount", "Shopee → vendedor", "Valor que a Shopee paga ao vendedor. Todas as cobranças acima já estão dentro dele.", { essencial: true, editavel: true, dependeDe: ["receita", "comissao", "servico", "afiliados_comissao", "afiliados_servico", "frete_real", "recarga_ads"] }),
  // ── Custos e impostos ──
  def("custo_unitario", "interno", "Custo unitário", "informativo", "informativa", 0, "base de custos", "Base de custos", "Custo do produto na base vinculada à conta.", { origem: "base", editavel: true, rateio: "item" }),
  def("cmv", "interno", "CMV", "deducao", "despesa", -1, "custo unitário × quantidade", "Vendedor", "Custo da mercadoria vendida.", { essencial: true, origem: "base", editavel: true, rateio: "item", dependeDe: ["custo_unitario"] }),
  def("aliquota", "interno", "Alíquota de imposto", "informativo", "informativa", 0, "base de custos", "Base de custos", "Percentual de imposto da base.", { origem: "base", editavel: true, rateio: "item" }),
  def("imposto", "interno", "Imposto", "deducao", "despesa", -1, "alíquota × preço praticado", "Vendedor", "Estimativa: alíquota da base sobre o preço praticado, antes do cupom.", { essencial: true, origem: "motor", editavel: true, rateio: "item", dependeDe: ["aliquota", "receita_bruta"] }),
  def("despesas_adicionais", "interno", "Despesas adicionais", "deducao", "despesa", -1, "gestor", "Gestor", "Componentes criados na simulação (embalagem, operação…). Crédito aparece negativo.", { origem: "gestor" }),
  def("lc", "interno", "Lucro de contribuição", "subtotal", "subtotal", 1, "repasse − CMV − imposto", "—", "O que sobra da venda depois do custo e do imposto.", { essencial: true, origem: "motor", dependeDe: ["repasse", "cmv", "imposto"] }),
]);

const POR_ID = new Map(COMPONENTES.map((c) => [c.id, c]));
// Os que explicam a passagem receita → repasse, na ordem de exibição.
const DO_REPASSE = COMPONENTES.filter((c) => c.papel === "repasse");
// Tarifas cobradas do vendedor (agregados "taxas", "frete", "afiliados" das tabelas).
const AGREGADOS = Object.freeze({
  taxas: ["comissao", "servico", "transacao", "processamento"],
  afiliados: ["afiliados_comissao", "afiliados_servico"],
  frete: ["frete_comprador", "frete_subsidio", "frete_real", "frete_reverso", "protecao_frete"],
  outros: ["recarga_ads", "cashback_vendedor", "estorno_venda", "ajuste_cupom", "nao_identificado", "ajustes_pedido", "diferenca_liberacao", "ajuste_repasse", "arredondamento"],
});

function componente(id) {
  return POR_ID.get(id) || null;
}

const reais = (v) => `R$ ${Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

module.exports = { reais, GRUPOS, COMPONENTES, DO_REPASSE, AGREGADOS, componente };
