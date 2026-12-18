// CÁLCULO do fechamento Shopee via API. Função PURA sobre o snapshot da
// extração: sem rede, sem banco. Mesmo snapshot + mesma base = mesmo resultado.
//
// Metodologia shopee-api-calculo/2.0 (a das planilhas de homologação da
// Tenda Medieval, out/2025–nov/2026):
//   • Competência comercial = data de criação do pedido (o recorte é da extração).
//   • Classe pelo STATUS REAL do pedido, nunca pela liberação do repasse:
//       COMPLETED com preço > 0 e sem devolução efetiva  → concluída (LC/MC)
//       COMPLETED com preço zerado ou escrow zerado por devolução → devolução integral
//       TO_RETURN                                         → devolução em andamento
//       CANCELLED / IN_CANCEL                             → cancelada paga | não paga (pay_time)
//       UNPAID / PENDING                                  → não paga
//       demais (SHIPPED, TO_CONFIRM_RECEIVE, READY_TO_SHIP…) → em andamento (previsto, à parte)
//   • Bruto comercial = Σ items[].discounted_price de TODOS os pedidos.
//     "Após cupons" = menos items[].discount_from_voucher_seller (o cupom da
//     linha; voucher_from_seller é zerado em cancelados e devolvidos).
//   • Bruto pago = o mesmo, só pedidos com pay_time.
//   • Repasse do pedido: payout_amount liberado (LIQUIDADO); senão
//     escrow_amount_after_adjustment ?? escrow_amount (PREVISTO). Nunca somados.
//     O escrow JÁ desconta comissão, serviço, transação, cupom do vendedor,
//     frete, frete reverso, afiliados (AMS), recarga de Ads e ajustes:
//     nenhuma dessas taxas é deduzida de novo (só evidência).
//   • Rateio do repasse entre linhas: proporção de discounted_price.
//   • CMV = custo da base vinculada × quantity_purchased (resolveShopeeLineCost).
//   • Imposto = % da base × discounted_price da linha (antes do cupom).
//   • LC = repasse da linha − CMV − imposto, só linhas com custo.
//   • MC = LC ÷ receita APÓS CUPONS das mesmas linhas com custo.
//   • Cobertura de custos = receita com custo ÷ receita concluída (após
//     cupons): ≥95% utilizável; 80–95% parcial; <80% não representativa.
//   • Valor ausente NUNCA vira zero: sem custo/escrow a linha fica fora do LC.
//   • Resultado final = LC das concluídas − Ads − Venforce − FULL (−
//     afiliados manuais quando não há AMS no escrow). Só com Ads, Venforce e
//     FULL informados; despesa não informada = pendente, não zero.
const { round2 } = require("../../../utils/numberUtils");
const { allocateByRevenue, computeTacos, computeTacox, legacyRatio, safeRatio } = require("../../../utils/fechamento/financeiroShared");
const { resolveShopeeLineCost, describeShopeeCostGap } = require("../../fechamentoFinanceiro/shopeeOrderAllService");

const TOLERANCIA = 0.011;
const VERSAO_CALCULO = "shopee-api-calculo/2.1";
// Metodologias que o motor reproduz. Fechamento novo usa a vigente; versão
// salva é reaberta com a metodologia em que foi calculada (a impressão
// sha256 só bate assim). 2.0 → 2.1 (hotfix dez/2026): taxa Venforce
// retirada; Ads/FULL opcionais; resultado final sem pendência de despesas.
const METODOLOGIA_2_0 = "shopee-api-calculo/2.0";
const METODOLOGIAS_SUPORTADAS = Object.freeze([METODOLOGIA_2_0, VERSAO_CALCULO]);

const VISAO_VALIDAS = "vendas_validas";
const STATUS_VALIDOS_EM_ANDAMENTO = new Set([
  "READY_TO_SHIP", "PROCESSED", "RETRY_SHIP", "INVOICE_PENDING", "SHIPPED", "TO_CONFIRM_RECEIVE",
]);

const CLASSES = Object.freeze({
  CONCLUIDA: "concluida",
  EM_ANDAMENTO: "emAndamento",
  CANCELADA_PAGA: "canceladaPaga",
  CANCELADA_NAO_PAGA: "canceladaNaoPaga",
  NAO_PAGA: "naoPaga",
  DEVOLUCAO_INTEGRAL: "devolucaoIntegral",
  DEVOLUCAO_EM_ANDAMENTO: "devolucaoEmAndamento",
});
const ROTULO_CLASSE = Object.freeze({
  concluida: "Concluída",
  emAndamento: "Em andamento",
  canceladaPaga: "Cancelada após pagamento",
  canceladaNaoPaga: "Cancelada sem pagamento",
  naoPaga: "Não paga",
  devolucaoIntegral: "Devolução integral",
  devolucaoEmAndamento: "Devolução em andamento",
});
const CRITERIO_CLASSE = Object.freeze({
  concluida: "Incluída no LC/MC: COMPLETED com preço > 0, sem devolução efetiva",
  emAndamento: "Fora do LC principal: ainda não concluída; resultado previsto à parte",
  canceladaPaga: "Fora: paga e depois cancelada; conta no bruto comercial e no bruto pago",
  canceladaNaoPaga: "Fora: cancelada sem pagamento; conta só no bruto comercial",
  naoPaga: "Fora: ainda não paga; conta só no bruto comercial",
  devolucaoIntegral: "Fora: devolvida integralmente (preço ou escrow zerado pela Shopee)",
  devolucaoEmAndamento: "Fora até a Shopee concluir a devolução",
});
const ORDEM_CLASSES = ["concluida", "emAndamento", "canceladaPaga", "canceladaNaoPaga", "naoPaga", "devolucaoIntegral", "devolucaoEmAndamento"];

const FAIXA_COBERTURA = Object.freeze({ UTILIZAVEL: "utilizavel", PARCIAL: "parcial", NAO_REPRESENTATIVA: "nao_representativa", SEM_RECEITA: "sem_receita" });

function faixaCobertura(pct) {
  if (pct === null) return FAIXA_COBERTURA.SEM_RECEITA;
  if (pct >= 95) return FAIXA_COBERTURA.UTILIZAVEL;
  if (pct >= 80) return FAIXA_COBERTURA.PARCIAL;
  return FAIXA_COBERTURA.NAO_REPRESENTATIVA;
}

// Ajuste manual: "não informado" (null/vazio) é diferente de zero confirmado.
function ajusteInformado(v) {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? round2(n) : null;
}

// Número só se a API mandou um número (ou string numérica). Ausente = null.
function money(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

function classificarPedido({ status, pago, precoPedido, escrowLiquido, devolucoes }) {
  const st = String(status || "").toUpperCase();
  if (st === "CANCELLED" || st === "IN_CANCEL") return pago ? CLASSES.CANCELADA_PAGA : CLASSES.CANCELADA_NAO_PAGA;
  if (st === "UNPAID" || st === "PENDING") return CLASSES.NAO_PAGA;
  if (st === "TO_RETURN") return CLASSES.DEVOLUCAO_EM_ANDAMENTO;
  if (st === "COMPLETED") {
    if (precoPedido !== null && precoPedido <= TOLERANCIA) return CLASSES.DEVOLUCAO_INTEGRAL;
    if (devolucoes > 0 && escrowLiquido !== null && Math.abs(escrowLiquido) <= TOLERANCIA) return CLASSES.DEVOLUCAO_INTEGRAL;
    return CLASSES.CONCLUIDA;
  }
  return CLASSES.EM_ANDAMENTO;
}

// Compatibilidade (CLI/testes antigos): classe "kind" do motor 1.x.
function classificarStatus(status) {
  const st = String(status || "").toUpperCase();
  if (st === "UNPAID" || st === "PENDING") return "unpaid";
  if (st === "CANCELLED" || st === "IN_CANCEL") return "cancelledConfirmed";
  if (st === "TO_RETURN") return "returnOrRefund";
  if (st === "COMPLETED") return "completed";
  if (st === "TO_CONFIRM_RECEIVE") return "delivered";
  if (st === "SHIPPED") return "shipped";
  if (["READY_TO_SHIP", "PROCESSED", "RETRY_SHIP", "INVOICE_PENDING"].includes(st)) return "intermediate";
  return "other";
}

// Componentes do escrow exibidos como evidência (NÃO deduzidos de novo).
function componentesDoEscrow(oi) {
  const commissionGross = money(oi.commission_fee);
  const serviceGross = money(oi.service_fee);
  const commissionNet = money(oi.net_commission_fee);
  const serviceNet = money(oi.net_service_fee);
  return {
    comissao: commissionNet ?? commissionGross,
    comissaoBruta: commissionGross,
    servico: serviceNet ?? serviceGross,
    servicoBruto: serviceGross,
    transacao: money(oi.seller_transaction_fee),
    processamento: money(oi.seller_order_processing_fee),
    cupomVendedor: money(oi.voucher_from_seller),
    cupomShopee: money(oi.voucher_from_shopee),
    moedas: money(oi.coins),
    cashbackMoedasVendedor: money(oi.seller_coin_cash_back),
    pix: money(oi.pix_discount),
    promocaoCartao: money(oi.credit_card_promotion),
    freteComprador: money(oi.buyer_paid_shipping_fee),
    freteReal: money(oi.actual_shipping_fee),
    freteFinal: money(oi.final_shipping_fee),
    freteRebateShopee: money(oi.shopee_shipping_rebate),
    freteReverso: money(oi.reverse_shipping_fee),
    protecaoFrete: money(oi.shipping_seller_protection_fee_amount),
    afiliados: money(oi.order_ams_commission_fee),
    recargaAds: money(oi.ads_escrow_top_up_fee_or_technical_support_fee),
    devolucaoVendedor: money(oi.seller_return_refund ?? oi.refund_amount_to_buyer),
    compensacaoExtravio: money(oi.seller_lost_compensation),
    impostoEscrow: money(oi.escrow_tax),
    ajustes: money(oi.total_adjustment_amount),
    escrow: money(oi.escrow_amount),
    escrowAposAjustes: money(oi.escrow_amount_after_adjustment),
    custoProdutosComprador: money(oi.cost_of_goods_sold),
    precoDescontadoPedido: money(oi.order_discounted_price),
  };
}

// Regras de cobrança (taxas por regra) que a Shopee aplicou no pedido.
function regrasDeCobranca(oi) {
  const out = [];
  for (const [tipo, lista] of [["comissao", oi.net_commission_fee_info_list], ["servico", oi.net_service_fee_info_list]]) {
    for (const r of Array.isArray(lista) ? lista : []) {
      out.push({ tipo, regra: r.rule_id ?? null, nome: r.rule_name || r.fee_name || null, valor: money(r.fee_amount) });
    }
  }
  return out;
}

function linhasDoEscrow(orderSn, oi) {
  const itens = Array.isArray(oi.items) ? oi.items : [];
  return itens.map((it) => {
    const modelId = it.model_id !== undefined && it.model_id !== null && Number(it.model_id) > 0 ? String(it.model_id) : "";
    const quantidade = Number(it.quantity_purchased);
    return {
      // Formato que resolveShopeeLineCost entende (mesmas chaves do Order.all).
      id: orderSn,
      itemId: it.item_id !== undefined && it.item_id !== null ? String(it.item_id) : "",
      modelId,
      variationId: "",
      productId: "",
      skuVariation: String(it.model_sku || "").trim(),
      skuPrinciple: String(it.item_sku || "").trim(),
      skuPrincipleRaw: String(it.item_sku || "").trim(),
      skuMainRef: "",
      skuMainRefRaw: "",
      skuRefNumber: "",
      sku: String(it.model_sku || it.item_sku || "").trim(),
      product: String(it.item_name || "—"),
      variationName: String(it.model_name || ""),
      quantity: Number.isFinite(quantidade) && quantidade > 0 ? quantidade : null,
      grossRevenue: money(it.discounted_price),
      cupomVendedor: money(it.discount_from_voucher_seller) || 0,
      precoOriginal: money(it.original_price),
      afiliadosItem: money(it.ams_commission_fee),
    };
  });
}

function pendencia(lista, codigo, severidade, mensagem, extra = {}) {
  lista.push({ codigo, severidade, mensagem, ...extra });
}

function novoAcumulado() {
  return { pedidos: 0, antesCupons: 0, cupons: 0, aposCupons: 0 };
}
function acumular(a, antes, cupom) {
  a.pedidos += 1;
  a.antesCupons = round2(a.antesCupons + antes);
  a.cupons = round2(a.cupons + cupom);
  a.aposCupons = round2(a.antesCupons - a.cupons);
}
function novoResultado() {
  return {
    pedidos: 0, receitaAntesCupons: 0, cupons: 0, receitaAposCupons: 0,
    receitaComCustoAntesCupons: 0, receitaComCusto: 0, receitaSemCusto: 0,
    repasse: 0, repasseComCusto: 0, repasseLiquidado: 0, repassePrevisto: 0,
    cmv: 0, imposto: 0, lc: 0, pedidosLiquidados: 0, pedidosPrevistos: 0, pedidosSemRepasse: 0,
  };
}
function fecharResultado(r) {
  const cobertura = r.receitaAposCupons > 0 ? round2((r.receitaComCusto / r.receitaAposCupons) * 100) : null;
  return { ...r, mc: safeRatio(r.lc, r.receitaComCusto), coberturaCustosPercent: cobertura, coberturaCustos: faixaCobertura(cobertura) };
}

// `custoDaLinha` (opcional, só o simulador de cenários): recebe a linha e a
// linha de custo que a base resolveu e devolve a linha de custo a usar
// ({ cost, taxPercent }) ou null. Ausente, o cálculo é exatamente o oficial.
//
// `ganchos` (opcional, só versões ajustadas/simulações — services/shopee/
// composicao/ajustes.js): pontos de entrada tipados para o que o snapshot não
// representa. Ausente, nenhum campo novo aparece e o resultado é o oficial:
//   classeOriginal(orderSn)           → classe do cálculo original (ou null)
//   participa(orderSn)                → false tira o pedido do resultado
//   repasseDasLinhas(orderSn, nets)   → repasse por linha (a soma é o do pedido)
//   despesaDaLinha(orderSn, i)        → despesa (+) ou crédito (−) da linha no LC
//   despesasDoPeriodo                 → despesa (+) ou crédito (−) no resultado
function calcularFechamentoShopeeApi({ snapshot, costMap, ajustes = {}, metodologia = VERSAO_CALCULO, custoDaLinha = null, ganchos = null }) {
  if (!snapshot || !Array.isArray(snapshot.pedidos)) throw new TypeError("snapshot inválido");
  if (!METODOLOGIAS_SUPORTADAS.includes(metodologia)) {
    const e = new Error(`Metodologia de cálculo não suportada: ${metodologia}.`);
    e.code = "METODOLOGIA_NAO_SUPORTADA";
    throw e;
  }
  const projetado = ajustes.visaoFinanceira === VISAO_VALIDAS;
  const v20 = !projetado && metodologia === METODOLOGIA_2_0;
  // 2.0 (só para reabrir versões salvas nela): taxa Venforce descontada.
  const venforceInformado = v20 ? ajusteInformado(ajustes.venforce) : null;
  const adsInformado = ajusteInformado(ajustes.ads);
  const fullInformado = ajusteInformado(ajustes.fullCost);
  const affiliatesInformado = ajusteInformado(ajustes.affiliates) ?? 0;

  const pendencias = [];
  const executiveNotes = [];
  const detailedRows = [];
  const orderRows = [];
  const auditRows = [];
  const ruleRows = [];
  const unmatchedCostsMap = new Map();
  const unmatchedIds = new Set();

  const brutoComercial = novoAcumulado();
  const brutoPago = novoAcumulado();
  const porClasse = Object.fromEntries(ORDEM_CLASSES.map((k) => [k, novoAcumulado()]));
  const concluidas = novoResultado();
  const andamento = novoResultado();
  const evid = { comissao: 0, servico: 0, transacao: 0, frete: 0, afiliados: 0, recargaAds: 0 };
  if (projetado) {
    for (const k of Object.keys(evid)) evid[k] = null;
    evid.processamento = null;
  }
  const composicao = {};
  let pedidosSemReceita = 0;
  let linhasComFinanceiroCompleto = 0;
  let devolucoesParciais = 0;
  let amsNoPeriodo = 0; // AMS de concluídas + em andamento (guarda de afiliados).

  const liberacoesInfo = snapshot.liberacoes || { disponivel: false, liberacoes: {} };
  const liberacoes = liberacoesInfo.liberacoes || {};
  if (!liberacoesInfo.disponivel) {
    pendencia(pendencias, "LIBERACOES_INDISPONIVEIS", "atencao",
      "get_escrow_list não respondeu: nenhum pedido pode ser marcado como liquidado; todo repasse é PREVISTO (escrow).",
      { erro: liberacoesInfo.erro || null });
  }
  if (snapshot.amostra) {
    pendencia(pendencias, "SNAPSHOT_AMOSTRA", "bloqueante",
      `Snapshot de AMOSTRA (${snapshot.amostra.usados} de ${snapshot.amostra.listados} pedidos): serve só para validar contrato, não como fechamento.`);
  }
  for (const a of snapshot.avisos || []) {
    pendencia(pendencias, `AVISO_${String(a.etapa || "").toUpperCase()}`, "info", `${a.etapa}: ${a.code || ""} — ${a.acao || ""}`.trim());
  }
  for (const e of snapshot.erros || []) {
    pendencia(pendencias, `EXTRACAO_${String(e.etapa || "").toUpperCase()}`, "bloqueante",
      `Falha na extração (${e.etapa}) do pedido ${e.orderSn || "—"}: ${e.code || ""}.`, { pedido: e.orderSn || null, code: e.code || null });
  }
  const cob = snapshot.cobertura || null;
  if (cob && Number.isFinite(cob.pedidosListados) && Number.isFinite(cob.pedidosNoSnapshot) && cob.pedidosNoSnapshot < cob.pedidosListados) {
    pendencia(pendencias, "EXTRACAO_INCOMPLETA", "bloqueante",
      `A extração trouxe ${cob.pedidosNoSnapshot} de ${cob.pedidosListados} pedidos listados: o fechamento não é definitivo.`);
  }

  const pedidosOrdenados = [...snapshot.pedidos].sort(
    (a, b) => Number((a.detalhe && a.detalhe.create_time) || 0) - Number((b.detalhe && b.detalhe.create_time) || 0)
  );

  for (const p of pedidosOrdenados) {
    const orderSn = p.orderSn;
    const det = p.detalhe || null;
    const statusRaw = (det && det.order_status) || p.statusLista || null;
    const esc = p.escrow || null;
    const oi = esc && esc.order_income ? esc.order_income : null;
    const devolucoes = esc && Array.isArray(esc.return_order_sn_list) ? esc.return_order_sn_list.filter(Boolean) : [];
    const pago = !!(det && Number(det.pay_time) > 0);

    if (det && det.currency && det.currency !== "BRL") {
      pendencia(pendencias, "MOEDA_NAO_BRL", "bloqueante", `Pedido ${orderSn} em ${det.currency}; o fechamento só soma BRL.`, { pedido: orderSn });
      continue;
    }

    const linhas = oi ? linhasDoEscrow(orderSn, oi) : [];
    const comp = oi ? componentesDoEscrow(oi) : null;
    const escrowLiquido = comp ? (comp.escrowAposAjustes ?? comp.escrow) : null;
    const grossConhecido = linhas.length > 0 && linhas.every((l) => l.grossRevenue !== null);
    const orderGross = grossConhecido ? round2(linhas.reduce((s, l) => s + l.grossRevenue, 0)) : null;
    const orderCupom = round2(linhas.reduce((s, l) => s + (l.cupomVendedor || 0), 0));
    let classe = classificarPedido({
      status: statusRaw,
      pago,
      precoPedido: comp ? comp.precoDescontadoPedido : null,
      escrowLiquido,
      devolucoes: devolucoes.length,
    });
    const precoDescontado = comp?.precoDescontadoPedido ?? orderGross;
    const reembolso = Math.abs(comp?.devolucaoVendedor ?? 0);
    const integral = (devolucoes.length > 0 || reembolso > TOLERANCIA) && (
      (precoDescontado !== null && precoDescontado <= TOLERANCIA) ||
      (precoDescontado > TOLERANCIA && reembolso >= precoDescontado - TOLERANCIA) ||
      (devolucoes.length > 0 && escrowLiquido !== null && Math.abs(escrowLiquido) <= TOLERANCIA)
    );
    if (projetado && integral && [CLASSES.CONCLUIDA, CLASSES.EM_ANDAMENTO].includes(classe)) classe = CLASSES.DEVOLUCAO_INTEGRAL;
    // Um ajuste de valor nunca muda a classe do pedido (evento do marketplace).
    if (ganchos) classe = ganchos.classeOriginal(orderSn) || classe;
    const emAndamentoElegivel = classe === CLASSES.EM_ANDAMENTO && (!projetado || (
      pago && STATUS_VALIDOS_EM_ANDAMENTO.has(String(statusRaw || "").toUpperCase())
    ));
    const ignorado = !!ganchos && (classe === CLASSES.CONCLUIDA || emAndamentoElegivel) && !ganchos.participa(orderSn);
    const noResultado = (classe === CLASSES.CONCLUIDA || emAndamentoElegivel) && !ignorado;
    const alvo = ignorado ? null : classe === CLASSES.CONCLUIDA ? concluidas : emAndamentoElegivel ? andamento : null;
    const devolucao = classe === CLASSES.DEVOLUCAO_EM_ANDAMENTO ? "Em andamento"
      : classe === CLASSES.DEVOLUCAO_INTEGRAL ? "Integral"
      : reembolso > TOLERANCIA ? "Parcial" : devolucoes.length ? "Sinalizada pela Shopee" : null;
    if (projetado && noResultado && devolucao === "Parcial") devolucoesParciais += 1;
    const criterio = ignorado ? "Ignorado nesta versão ajustada (conta no bruto, fora do resultado)" : projetado && classe === CLASSES.EM_ANDAMENTO
      ? emAndamentoElegivel ? "Incluída na projeção: pedido pago em preparação, envio ou confirmação"
        : "Fora da projeção: falta pagamento confirmado ou status elegível"
      : CRITERIO_CLASSE[classe];
    const escopo = projetado ? { "Incluído na visão": noResultado ? "Sim" : "Não" } : {};

    if (orderGross === null) {
      pendencia(pendencias, oi ? "RECEITA_BRUTA_AUSENTE" : "ESCROW_AUSENTE", noResultado ? "bloqueante" : "atencao",
        `Pedido ${orderSn} (${statusRaw}) sem ${oi ? "discounted_price em algum item" : "escrow detail"}: ${projetado ? "receita, CMV e LC não apurados" : "faturamento, repasse, CMV e LC não calculados (não viram zero)"}.`,
        { pedido: orderSn });
      // O pedido conta; o valor fica desconhecido (pendência acima), nunca zero.
      brutoComercial.pedidos += 1;
      if (pago) brutoPago.pedidos += 1;
      porClasse[classe].pedidos += 1;
    } else {
      acumular(brutoComercial, orderGross, orderCupom);
      if (pago) acumular(brutoPago, orderGross, orderCupom);
      acumular(porClasse[classe], orderGross, orderCupom);
    }

    const regras = oi ? regrasDeCobranca(oi) : [];
    for (const r of regras) ruleRows.push({ "ID do pedido": orderSn, Classificação: ROTULO_CLASSE[classe], ...escopo, Tipo: r.tipo, Regra: r.regra, Nome: r.nome, Valor: r.valor });

    const lib = liberacoes[orderSn] || null;
    const linhaPedido = {
      "ID do pedido": orderSn,
      Classificação: ROTULO_CLASSE[classe],
      Critério: criterio,
      ...escopo,
      ...(projetado ? { "Situação da devolução": devolucao } : {}),
      "Status Shopee": statusRaw,
      "Criado em": det && det.create_time ? new Date(Number(det.create_time) * 1000).toISOString() : null,
      "Pago em": pago ? new Date(Number(det.pay_time) * 1000).toISOString() : null,
      Pago: pago ? "Sim" : "Não",
      "Cancelado por": det ? det.cancel_by || null : null,
      "Motivo do cancelamento": det ? det.cancel_reason || null : null,
      Devoluções: devolucoes.join(", "),
      "Faturamento bruto": orderGross,
      "Cupom do vendedor (itens)": orderCupom,
      "Faturamento após cupons": orderGross === null ? null : round2(orderGross - orderCupom),
      "Situação do repasse": null,
      "Repasse usado": null,
      Escrow: comp ? comp.escrow : null,
      "Escrow após ajustes": comp ? comp.escrowAposAjustes : null,
      "Payout liberado": lib ? money(lib.payoutAmount) : null,
      "Liberado em": lib && lib.escrowReleaseTime ? new Date(Number(lib.escrowReleaseTime) * 1000).toISOString() : null,
      CMV: null,
      Imposto: null,
      LC: null,
      "MC (%)": null,
      "Cobertura de custo": null,
      "Comissão bruta": comp ? comp.comissaoBruta : null,
      "Comissão líquida": comp ? comp.comissao : null,
      "Serviço bruto": comp ? comp.servicoBruto : null,
      "Serviço líquido": comp ? comp.servico : null,
      "Taxa de transação": comp ? comp.transacao : null,
      "Taxa de processamento": comp ? comp.processamento : null,
      "Cupom do vendedor (escrow)": comp ? comp.cupomVendedor : null,
      "Cupom Shopee": comp ? comp.cupomShopee : null,
      Moedas: comp ? comp.moedas : null,
      "Moedas pagas pelo vendedor": comp ? comp.cashbackMoedasVendedor : null,
      PIX: comp ? comp.pix : null,
      "Promoção de cartão": comp ? comp.promocaoCartao : null,
      "Frete pago pelo comprador": comp ? comp.freteComprador : null,
      "Subsídio de frete Shopee": comp ? comp.freteRebateShopee : null,
      "Frete real": comp ? comp.freteReal : null,
      "Frete reverso": comp ? comp.freteReverso : null,
      "Proteção de frete": comp ? comp.protecaoFrete : null,
      "Afiliados (AMS)": comp ? comp.afiliados : null,
      "Recarga de Ads no repasse": comp ? comp.recargaAds : null,
      "Reembolso ao comprador": comp ? comp.devolucaoVendedor : null,
      "Compensação por extravio": comp ? comp.compensacaoExtravio : null,
      "Ajustes do pedido": comp ? comp.ajustes : null,
      "Regras de cobrança": regras.map((r) => `${r.tipo}:${r.regra}=${r.valor}`).join("; "),
      "Origem do escrow": p.escrowOrigem || null,
    };
    orderRows.push(linhaPedido);

    if (!noResultado) {
      auditRows.push({
        "ID do pedido": orderSn,
        "Status Shopee": statusRaw,
        Classificação: ROTULO_CLASSE[classe],
        Critério: criterio,
        ...escopo,
        ...(projetado ? { "Situação da devolução": devolucao } : {}),
        "Faturamento bruto": orderGross,
        "Escrow (após ajustes)": escrowLiquido,
        Devoluções: devolucoes.join(", "),
      });
      if (classe === CLASSES.DEVOLUCAO_EM_ANDAMENTO && escrowLiquido !== null && Math.abs(escrowLiquido) > TOLERANCIA) {
        pendencia(pendencias, "DEVOLUCAO_COM_ESCROW", "atencao",
          `Pedido ${orderSn} em devolução (${statusRaw}) ainda com escrow ${escrowLiquido.toFixed(2)}: fora do resultado até a Shopee concluir.`, { pedido: orderSn, valor: escrowLiquido });
      }
      continue;
    }
    if (!projetado && (orderGross === null || !comp)) {
      // Venda sem financeiro: conta como repasse AUSENTE (nunca zero).
      alvo.pedidosSemRepasse += 1;
      continue;
    }

    if (orderGross !== null) {
      alvo.pedidos += 1;
      alvo.receitaAntesCupons = round2(alvo.receitaAntesCupons + orderGross);
      alvo.cupons = round2(alvo.cupons + orderCupom);
      alvo.receitaAposCupons = round2(alvo.receitaAntesCupons - alvo.cupons);
    } else pedidosSemReceita += 1;

    if (comp && orderGross !== null && comp.precoDescontadoPedido !== null && Math.abs(comp.precoDescontadoPedido - orderGross) > TOLERANCIA) {
      pendencia(pendencias, "RECEITA_BRUTA_DIVERGENTE", "atencao",
        `Pedido ${orderSn}: soma dos itens (${orderGross.toFixed(2)}) ≠ order_discounted_price (${comp.precoDescontadoPedido.toFixed(2)}).`,
        { pedido: orderSn, valor: round2(comp.precoDescontadoPedido - orderGross) });
    }
    if (comp && comp.escrow !== null && comp.escrowAposAjustes !== null && comp.ajustes !== null &&
        Math.abs(round2(comp.escrow + comp.ajustes) - comp.escrowAposAjustes) > TOLERANCIA) {
      pendencia(pendencias, "AJUSTES_INCONSISTENTES", "atencao", `Pedido ${orderSn}: escrow + ajustes ≠ escrow_amount_after_adjustment.`, { pedido: orderSn });
    }
    if (projetado ? devolucao === "Parcial" : devolucoes.length > 0) {
      pendencia(pendencias, "DEVOLUCAO_PARCIAL", "atencao",
        projetado
          ? `Pedido ${orderSn} com reembolso parcial informado: o CMV considera todas as unidades (conferir retorno ao estoque).`
          : `Pedido ${orderSn} tem devolução (${devolucoes.join(", ")}) com repasse positivo: o repasse já desconta o reembolso; o CMV considera todas as unidades (conferir retorno ao estoque).`,
        { pedido: orderSn });
    }

    // Repasse: liquidado (payout) × previsto (escrow). Nunca os dois somados.
    let orderNet = null;
    let netEvidence;
    if (lib && money(lib.payoutAmount) !== null) {
      const payout = money(lib.payoutAmount);
      if (escrowLiquido !== null && Math.abs(payout - escrowLiquido) > TOLERANCIA) {
        const unidadeSuspeita = Math.abs(payout / 100 - escrowLiquido) <= TOLERANCIA;
        pendencia(pendencias, unidadeSuspeita ? "REPASSE_UNIDADE_SUSPEITA" : "REPASSE_DIVERGENTE", "atencao",
          unidadeSuspeita
            ? `Pedido ${orderSn}: payout_amount (${payout}) parece estar em centavos; usado o escrow (${escrowLiquido.toFixed(2)}) como PREVISTO.`
            : `Pedido ${orderSn}: repasse liberado (${payout.toFixed(2)}) ≠ escrow (${escrowLiquido.toFixed(2)}); usado o repasse.`,
          { pedido: orderSn, valor: round2(payout - escrowLiquido) });
        orderNet = unidadeSuspeita ? escrowLiquido : round2(payout);
        netEvidence = unidadeSuspeita ? "previsto" : "liquidado";
      } else {
        orderNet = round2(payout);
        netEvidence = "liquidado";
      }
    } else if (escrowLiquido !== null) {
      orderNet = round2(escrowLiquido);
      netEvidence = "previsto";
    } else {
      netEvidence = "ausente";
      if (comp || !projetado) pendencia(pendencias, "ESCROW_SEM_VALOR", "bloqueante", `Pedido ${orderSn}: escrow sem escrow_amount.`, { pedido: orderSn });
    }
    linhaPedido["Situação do repasse"] = netEvidence;
    linhaPedido["Repasse usado"] = orderNet;
    if (orderNet !== null) {
      alvo.repasse = round2(alvo.repasse + orderNet);
      if (netEvidence === "liquidado") {
        alvo.repasseLiquidado = round2(alvo.repasseLiquidado + orderNet);
        alvo.pedidosLiquidados += 1;
      } else {
        alvo.repassePrevisto = round2(alvo.repassePrevisto + orderNet);
        alvo.pedidosPrevistos += 1;
      }
    } else alvo.pedidosSemRepasse += 1;

    if (comp && (projetado || classe === CLASSES.CONCLUIDA)) {
      for (const k of Object.keys(evid)) {
        const v = k === "frete" ? comp.freteReal : comp[k];
        if (v !== null) evid[k] = round2((evid[k] ?? 0) + (k === "frete" ? v : Math.abs(v)));
      }
      for (const [campo, v] of Object.entries(comp)) if (typeof v === "number") composicao[campo] = round2((composicao[campo] || 0) + v);
    }

    if (comp && comp.afiliados !== null) amsNoPeriodo = round2(amsNoPeriodo + Math.abs(comp.afiliados));

    if (orderGross === null) continue;

    let netByLine = orderNet === null
      ? linhas.map(() => null)
      : allocateByRevenue(orderNet, linhas.map((l) => ({ units: l.quantity || 0, productRevenue: l.grossRevenue })));
    if (ganchos && orderNet !== null) netByLine = ganchos.repasseDasLinhas(orderSn, netByLine);
    let pedExtra = 0;
    let pedCmv = 0;
    let pedTax = 0;
    let pedLc = 0;
    let pedRecCusto = 0;
    let linhasComCusto = 0;

    linhas.forEach((line, i) => {
      const lineGross = round2(line.grossRevenue);
      const lineCupom = round2(line.cupomVendedor || 0);
      const lineApos = round2(lineGross - lineCupom);
      const lineNet = netByLine[i];
      const costMatch = resolveShopeeLineCost(costMap, line, null, null);
      const costRow = typeof custoDaLinha === "function" ? custoDaLinha(line, costMatch.costRow) : costMatch.costRow;
      let cmv = null;
      if (costRow && costRow.cost > 0 && line.quantity) cmv = round2(costRow.cost * line.quantity);
      if (costRow && costRow.cost > 0 && !line.quantity) {
        pendencia(pendencias, "QUANTIDADE_AUSENTE", "bloqueante", `Pedido ${orderSn}, item ${line.itemId}: sem quantity_purchased; CMV não calculado.`, { pedido: orderSn });
      }
      const impostoAusente = projetado && cmv !== null && (
        !Number.isFinite(costRow.taxPercent) || costRow.taxPercent < 0 || costRow.taxPercentKnown === false
      );
      if (impostoAusente) {
        pendencia(pendencias, "ALIQUOTA_AUSENTE", "bloqueante", `Pedido ${orderSn}, item ${line.itemId}: sem alíquota na base de custos.`, { pedido: orderSn });
      }
      const aliquota = projetado && (cmv === null || impostoAusente) ? null : costRow && costRow.taxPercent > 0 ? costRow.taxPercent : 0;
      const tax = aliquota === null ? null : round2(lineGross * (aliquota / 100));
      const calculavel = cmv !== null && lineNet !== null && tax !== null;
      const extra = ganchos ? round2(ganchos.despesaDaLinha(orderSn, i)) : 0;
      const lc = calculavel ? round2(lineNet - cmv - tax - extra) : null;
      const mc = lc === null ? null : safeRatio(lc, lineApos);

      if (calculavel) {
        linhasComFinanceiroCompleto += 1;
        alvo.receitaComCusto = round2(alvo.receitaComCusto + lineApos);
        alvo.receitaComCustoAntesCupons = round2(alvo.receitaComCustoAntesCupons + lineGross);
        alvo.repasseComCusto = round2(alvo.repasseComCusto + lineNet);
        alvo.lc = round2(alvo.lc + lc);
        alvo.cmv = round2(alvo.cmv + cmv);
        alvo.imposto = round2(alvo.imposto + tax);
        if (ganchos) { alvo.despesasAdicionais = round2((alvo.despesasAdicionais || 0) + extra); pedExtra = round2(pedExtra + extra); }
        pedCmv += cmv;
        pedTax += tax;
        pedLc += lc;
        pedRecCusto += lineApos;
        linhasComCusto += 1;
      } else {
        alvo.receitaSemCusto = round2(alvo.receitaSemCusto + lineApos);
        if (cmv === null) {
          unmatchedIds.add(line.modelId || line.itemId || line.sku || orderSn);
          const gap = describeShopeeCostGap(line, costMatch, orderSn);
          const key = `${gap.type}|${gap.value}|${gap.sku || ""}|${gap.reason}`;
          if (!unmatchedCostsMap.has(key)) unmatchedCostsMap.set(key, { ...gap, receita: 0, linhas: 0 });
          const g = unmatchedCostsMap.get(key);
          g.receita = round2(g.receita + lineApos);
          g.linhas += 1;
        }
      }

      detailedRows.push({
        Marketplace: "Shopee",
        "ID do pedido": orderSn,
        Classificação: ROTULO_CLASSE[classe],
        ...escopo,
        ...(projetado ? { "Situação da devolução": devolucao } : {}),
        Produto: line.product,
        Variação: line.variationName,
        "ID do item": line.itemId,
        "ID do model": line.modelId,
        SKU: line.sku,
        Quantidade: line.quantity,
        "Receita bruta": lineGross,
        "Cupom do vendedor": lineCupom,
        "Receita após cupons": lineApos,
        "Receita líquida": lineNet,
        "Evidência do líquido": netEvidence,
        "Custo unitário": costRow && costRow.cost > 0 ? costRow.cost : null,
        CMV: cmv,
        "Alíquota (%)": aliquota,
        Imposto: calculavel ? tax : null,
        ...(ganchos ? { "Despesas adicionais": calculavel ? extra : null } : {}),
        "Match de custo": costRow !== costMatch.costRow ? "simulado" : costMatch.source,
        LC: lc,
        MC: mc === null ? null : round2(mc * 100),
        "Cobertura de custo": projetado && impostoAusente ? "sem alíquota" : cmv !== null ? "com custo" : "sem custo",
        "Status Shopee": statusRaw,
      });
    });

    if (linhasComCusto > 0) {
      linhaPedido.CMV = round2(pedCmv);
      linhaPedido.Imposto = round2(pedTax);
      linhaPedido.LC = round2(pedLc);
      if (ganchos) linhaPedido["Despesas adicionais"] = pedExtra;
      linhaPedido["MC (%)"] = pedRecCusto > 0 ? round2((pedLc / pedRecCusto) * 100) : null;
    }
    linhaPedido["Cobertura de custo"] = linhasComCusto === linhas.length ? "completa" : linhasComCusto > 0 ? "parcial" : "sem custo";
  }

  const rConcluidas = fecharResultado(concluidas);
  const rAndamento = fecharResultado(andamento);
  const r = projetado ? fecharResultado(Object.fromEntries(
    [...new Set([...Object.keys(concluidas), ...(ganchos ? Object.keys(andamento) : [])])].map((k) => [k, round2((concluidas[k] || 0) + (andamento[k] || 0))])
  )) : rConcluidas;
  if (projetado) {
    if (r.pedidos === 0 && pedidosSemReceita > 0) {
      for (const k of ["receitaAntesCupons", "cupons", "receitaAposCupons", "receitaSemCusto"]) r[k] = null;
    }
    r.pedidos += pedidosSemReceita;
    r.pedidosSemReceita = pedidosSemReceita;
    r.devolucoesParciais = devolucoesParciais;
    if (r.pedidosSemRepasse > 0 && r.pedidosLiquidados + r.pedidosPrevistos === 0) r.repasse = null;
    if (r.pedidos > 0 && linhasComFinanceiroCompleto === 0) {
      for (const k of ["repasseComCusto", "cmv", "imposto", "lc"]) r[k] = null;
    }
  }

  // Afiliados: a comissão AMS já está no escrow. Somar o campo manual seria
  // contagem dupla quando há AMS no período.
  let affiliates = affiliatesInformado;
  if (affiliatesInformado > 0 && amsNoPeriodo > 0) {
    affiliates = 0;
    pendencia(pendencias, "AFILIADOS_JA_NO_ESCROW", "atencao",
      `Afiliados informados (${affiliatesInformado.toFixed(2)}) NÃO foram abatidos: o repasse já desconta ${amsNoPeriodo.toFixed(2)} de comissão AMS.`);
  }
  if (adsInformado !== null && adsInformado > 0 && evid.recargaAds > 0) {
    pendencia(pendencias, "ADS_RECARGA_NO_REPASSE", "atencao",
      `O repasse das ${projetado ? "vendas válidas" : "concluídas"} já desconta ${evid.recargaAds.toFixed(2)} de recarga de Ads. Confirme que o Ads informado (${adsInformado.toFixed(2)}) não inclui essa recarga.`);
  }

  if (unmatchedCostsMap.size > 0) {
    pendencia(pendencias, "CUSTO_AUSENTE", "atencao",
      `${unmatchedIds.size} produto(s) sem custo na base: receita preservada; LC e MC cobrem só a receita com custo (${r.coberturaCustosPercent ?? 0}% ${projetado ? "das vendas válidas" : "das concluídas"}).`,
      { itens: Array.from(unmatchedCostsMap.values()).slice(0, 200) });
  }
  if (r.coberturaCustos === FAIXA_COBERTURA.NAO_REPRESENTATIVA) {
    pendencia(pendencias, "COBERTURA_NAO_REPRESENTATIVA", "bloqueante",
      `Só ${r.coberturaCustosPercent}% da receita ${projetado ? "das vendas válidas" : "concluída"} tem custo: o LC/MC não representa a operação do mês.`);
  } else if (r.coberturaCustos === FAIXA_COBERTURA.PARCIAL) {
    pendencia(pendencias, "COBERTURA_PARCIAL", "atencao", `${r.coberturaCustosPercent}% da receita ${projetado ? "das vendas válidas" : "concluída"} tem custo: LC/MC parcial.`);
  }

  // Despesas complementares (Ads, FULL, afiliados) são opcionais: vazio ou
  // zero não desconta e não deixa o resultado final pendente. A taxa
  // Venforce foi retirada dos fechamentos: nunca é descontada.
  const despesasPendentes = [];
  if (v20) {
    // Regras da metodologia 2.0, idênticas às da época (versões salvas).
    if (adsInformado === null) despesasPendentes.push("Ads");
    if (venforceInformado === null) despesasPendentes.push("taxa Venforce");
    if (fullInformado === null) despesasPendentes.push("FULL");
    if (despesasPendentes.length > 0) {
      pendencia(pendencias, "DESPESAS_NAO_INFORMADAS", "atencao",
        `${despesasPendentes.join(", ")} não informado(s): o resultado final fica pendente (não informado não é zero). LC e MC não dependem dessas despesas.`);
    }
    if (adsInformado === null) {
      pendencia(pendencias, "ADS_NAO_INFORMADO", "atencao", "ADS não informado: ausência de ADS não é gasto zero confirmado.");
    }
  }
  const ads = adsInformado ?? 0;
  const venforce = v20 ? venforceInformado ?? 0 : 0;
  const fullCost = fullInformado ?? 0;
  const outrasDespesas = ganchos ? round2(ganchos.despesasDoPeriodo || 0) : 0;
  const finalResult = despesasPendentes.length > 0 || r.lc === null ? null : round2(r.lc - ads - venforce - affiliates - fullCost - outrasDespesas);

  const evidLiquido = {
    liquidado: { count: concluidas.pedidosLiquidados + andamento.pedidosLiquidados, valor: round2(concluidas.repasseLiquidado + andamento.repasseLiquidado) },
    previsto: { count: concluidas.pedidosPrevistos + andamento.pedidosPrevistos, valor: round2(concluidas.repassePrevisto + andamento.repassePrevisto) },
    ausente: { count: concluidas.pedidosSemRepasse + andamento.pedidosSemRepasse, valor: projetado ? null : 0 },
  };
  let netRevenueConfidence = null;
  if (evidLiquido.ausente.count > 0) netRevenueConfidence = "nao_conciliada";
  else if (evidLiquido.previsto.count > 0) netRevenueConfidence = "prevista";
  else if (evidLiquido.liquidado.count > 0) netRevenueConfidence = "comprovada";

  if (projetado && pedidosSemReceita > 0) executiveNotes.push(`${pedidosSemReceita} pedido(s) elegível(is) sem receita apurada. A cobertura usa a receita conhecida.`);
  if (projetado && r.pedidosPrevistos > 0) executiveNotes.push(`${r.pedidosPrevistos} venda(s) com repasse previsto.`);
  if (!projetado && concluidas.pedidosPrevistos > 0) {
    executiveNotes.push(`${concluidas.pedidosPrevistos} venda(s) concluída(s) com repasse ainda PREVISTO (escrow calculado pela Shopee, não liberado).`);
  }
  if (!projetado && andamento.pedidos > 0) {
    executiveNotes.push(`${andamento.pedidos} venda(s) em andamento (R$ ${andamento.receitaAposCupons.toFixed(2)}): resultado previsto à parte, fora do LC principal.`);
  }
  executiveNotes.push("Taxas, cupons, rebates, frete, afiliados (AMS) e recarga de Ads já estão dentro do repasse da Shopee; aparecem só como evidência e não são deduzidos de novo.");
  if (r.coberturaCustos !== FAIXA_COBERTURA.UTILIZAVEL) {
    executiveNotes.push(
      `Fechamento ${r.coberturaCustos === FAIXA_COBERTURA.PARCIAL ? "parcial" : "NÃO representativo"}: LC e MC cobrem só ${r.coberturaCustosPercent ?? 0}% da receita ${projetado ? "das vendas válidas" : "concluída"}.`
    );
  }

  // Produtos e variações (só concluídas; LC das linhas com custo).
  const produtosMap = new Map();
  for (const r of detailedRows) {
    if (!projetado && r.Classificação !== ROTULO_CLASSE.concluida) continue;
    const k = `${r["ID do item"]}|${r["ID do model"]}`;
    const a = produtosMap.get(k) || {
      "ID do item": r["ID do item"], "ID do model": r["ID do model"], Produto: r.Produto, Variação: r.Variação, SKU: r.SKU,
      Quantidade: 0, "Receita bruta": 0, "Receita após cupons": 0, "Receita líquida": 0, CMV: 0, Imposto: 0, LC: 0, "Receita com custo": 0, "Linhas sem LC": 0,
    };
    if (projetado && !produtosMap.has(k)) {
      for (const campo of ["Quantidade", "Receita líquida", "CMV", "Imposto", "LC"]) a[campo] = null;
    }
    if (r.Quantidade !== null) a.Quantidade = (a.Quantidade ?? 0) + (r.Quantidade || 0);
    a["Receita bruta"] = round2(a["Receita bruta"] + r["Receita bruta"]);
    a["Receita após cupons"] = round2(a["Receita após cupons"] + r["Receita após cupons"]);
    if (r["Receita líquida"] !== null) a["Receita líquida"] = round2(a["Receita líquida"] + r["Receita líquida"]);
    if (r.LC === null) a["Linhas sem LC"] += 1;
    else {
      a.CMV = round2(a.CMV + r.CMV);
      a.Imposto = round2(a.Imposto + r.Imposto);
      a.LC = round2(a.LC + r.LC);
      if (ganchos) a["Despesas adicionais"] = round2((a["Despesas adicionais"] || 0) + r["Despesas adicionais"]);
      a["Receita com custo"] = round2(a["Receita com custo"] + r["Receita após cupons"]);
    }
    produtosMap.set(k, a);
  }
  const productRows = [...produtosMap.values()]
    .map((a) => ({ ...a, "MC (%)": a["Receita com custo"] > 0 ? round2((a.LC / a["Receita com custo"]) * 100) : null }))
    .sort((x, y) => y["Receita após cupons"] - x["Receita após cupons"]);
  const bloqueantes = pendencias.filter((x) => x.severidade === "bloqueante").length;
  const cont = (k) => porClasse[k].pedidos;
  const taxas = [evid.comissao, evid.servico, evid.transacao];
  if (projetado) taxas.push(evid.processamento);

  return {
    summary: {
      calculationMode: "real_financial_api",
      versaoCalculo: metodologia,
      ...(projetado ? { visaoFinanceira: VISAO_VALIDAS } : {}),
      versaoSnapshot: snapshot.versao || null,
      app: snapshot.app || null,
      periodo: snapshot.periodo || null,
      cobertura: snapshot.cobertura || null,
      // "provisorio" enquanto houver pendência bloqueante; "calculado" ≠ conciliado.
      statusResultado: bloqueantes > 0 ? "provisorio" : "calculado",
      conciliacaoRendaOficial: "pendente",
      adsStatus: adsInformado === null ? "nao_informado" : "informado",
      engine: "shopee_api_escrow",
      fonteVendas: "api",
      competencia: snapshot.competencia,
      extraidoEm: snapshot.extraidoEm,

      shopee: {
        faturamentoBrutoComercial: brutoComercial,
        faturamentoPago: brutoPago,
        porClasse,
        concluidas: rConcluidas,
        emAndamento: rAndamento,
        despesasPendentes,
        evidenciasNoRepasse: { ...evid },
        ...(projetado ? { vendasValidas: r, composicaoVendasValidas: composicao } : { composicaoConcluidas: composicao }),
        rotulosClasse: ROTULO_CLASSE,
      },

      // Campos compartilhados com o fechamento por planilha. Receita = concluídas
      // após cupons; MC sobre a receita com custo (após cupons).
      grossRevenueTotal: r.receitaAposCupons,
      paidRevenueTotal: r.repasse,
      repassePrevistoTotal: r.repassePrevisto,
      repasseLiquidadoTotal: r.repasseLiquidado,
      revenueWithCost: r.receitaComCusto,
      revenueWithoutCost: r.receitaSemCusto,
      calculatedCoveragePercent: r.coberturaCustosPercent,
      coberturaCustos: r.coberturaCustos,
      financialConfidence:
        r.receitaComCusto <= 0 ? "insuficiente" : r.receitaSemCusto > 0 ? "parcial" : "confiavel",
      costConfidence: r.coberturaCustos,
      netRevenueConfidence,
      netRevenueEvidence: evidLiquido,
      contributionProfitTotal: r.lc,
      averageContributionMargin: projetado ? r.mc : legacyRatio(r.lc, r.receitaComCusto),
      contributionMarginCalculated: r.mc,
      finalResult,
      finalMarginCalculated: finalResult === null ? null : safeRatio(finalResult, r.receitaComCusto),
      tacos: adsInformado === null ? null : computeTacos(ads, r.receitaAposCupons),
      tacox: adsInformado === null ? null : computeTacox(ads, venforce, affiliates, r.receitaAposCupons),
      cmvTotal: r.cmv === null ? null : round2(-r.cmv),
      taxValueTotal: r.imposto === null ? null : round2(-r.imposto),
      marketplaceFeesTotal: projetado && taxas.every((v) => v === null) ? null : round2(-taxas.reduce((total, v) => total + v, 0)),
      shippingActualTotal: evid.frete === null ? null : round2(-evid.frete),
      amsCommissionTotal: evid.afiliados === null ? null : round2(-evid.afiliados),
      adsTotal: adsInformado,
      ...(v20 ? { venforceTotal: venforceInformado } : {}),
      affiliatesTotal: affiliates,
      affiliatesInformado,
      fullCostTotal: fullInformado,
      ...(ganchos ? { despesasAdicionaisTotal: round2(r.despesasAdicionais || 0), outrasDespesasTotal: outrasDespesas } : {}),
      ordersTotalCount: snapshot.pedidos.length,
      paidOrdersCount: brutoPago.pedidos,
      completedCount: cont("concluida"),
      inProgressCount: cont("emAndamento"),
      cancelledCount: cont("canceladaPaga") + cont("canceladaNaoPaga"),
      cancelledLostRevenue: round2(porClasse.canceladaPaga.aposCupons + porClasse.canceladaNaoPaga.aposCupons),
      returnRefundCount: cont("devolucaoIntegral") + cont("devolucaoEmAndamento"),
      returnRefundRevenue: round2(porClasse.devolucaoIntegral.aposCupons + porClasse.devolucaoEmAndamento.aposCupons),
      unpaidCount: cont("naoPaga"),
      pendenciasBloqueantes: bloqueantes,
      pendenciasTotal: pendencias.length,
      executiveNotes,
    },
    detailedRows,
    orderRows,
    productRows,
    auditRows,
    ruleRows,
    pendencias,
    unmatchedIds: Array.from(unmatchedIds),
    unmatchedCosts: Array.from(unmatchedCostsMap.values()),
    ignoredRevenue: r.receitaSemCusto,
  };
}

module.exports = {
  VERSAO_CALCULO,
  VISAO_VALIDAS,
  METODOLOGIAS_SUPORTADAS,
  CLASSES,
  ROTULO_CLASSE,
  CRITERIO_CLASSE,
  FAIXA_COBERTURA,
  calcularFechamentoShopeeApi,
  classificarPedido,
  classificarStatus,
  componentesDoEscrow,
  linhasDoEscrow,
  faixaCobertura,
  money,
};
