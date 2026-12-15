// frontend-react/src/utils/financeiro/composicaoShopee.js
//
// Composição de cada degrau da cascata do fechamento Shopee via API — só
// ORGANIZA o que o motor já devolveu (orderRows, ruleRows, detailedRows,
// summary, pendencias). Nada aqui recalcula o fechamento nem chama a API:
// cada número sai de uma linha do resultado gravado.
//
// Estados do valor (vale para o painel inteiro):
//   comprovado — o repasse do pedido já foi liberado (payout) / custo achado na base
//   calculado  — estimativa do fechamento (imposto = receita × alíquota da base;
//                LC, que carrega esse imposto). Nunca aparece como comprovado.
//   previsto   — escrow ainda não liberado / custo parcial
//   ausente    — sem escrow, sem custo ou despesa não informada (vazio não é zero)

export function linhaNaVisaoShopee(linha) {
  return linha["Incluído na visão"] === undefined
    ? linha["Classificação"] === "Concluída"
    : linha["Incluído na visão"] === "Sim";
}

export function visaoDoResumoShopee(summary) {
  const x = summary?.shopee || {};
  const projetado = summary?.visaoFinanceira === "vendas_validas";
  return {
    projetado,
    vendas: projetado ? "vendas válidas" : "vendas concluídas",
    receita: projetado ? "Receita das vendas válidas" : "Receita concluída",
    resultado: (projetado ? x.vendasValidas : x.concluidas) || {},
    composicao: (projetado ? x.composicaoVendasValidas : x.composicaoConcluidas) || {},
  };
}

const vazio = (v) => v === null || v === undefined || v === "" || !Number.isFinite(Number(v));
const num = (v) => (vazio(v) ? 0 : Number(v));
const abs = (v) => Math.abs(num(v));
export const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

// Família: diz de onde vem o estado (repasse do pedido, custo da base ou ajuste).
export const COMPONENTES_SHOPEE = {
  receitaAntes: { titulo: "Receita concluída", familia: "repasse", campo: "Faturamento bruto",
    origem: "Preço de venda dos itens das vendas concluídas no mês (detalhe do pedido e escrow da Shopee), antes dos cupons do vendedor." },
  cupons: { titulo: "Cupons do vendedor", familia: "repasse", campo: "Cupom do vendedor (itens)",
    origem: "Cupom do vendedor rateado nos itens de cada pedido (escrow: voucher_from_seller)." },
  receitaApos: { titulo: "Receita após cupons", familia: "repasse", campo: "Faturamento após cupons",
    origem: "Receita concluída menos os cupons do vendedor. É a base da margem de contribuição." },
  comissao: { titulo: "Comissão", familia: "repasse", campo: "Comissão bruta", tipoRegra: "comissao",
    origem: "escrow.order_income.commission_fee (bruta) e net_commission_fee_info_list (por regra, líquida de incentivos). Já está descontada dentro do repasse." },
  servico: { titulo: "Taxa de serviço", familia: "repasse", campo: "Serviço bruto", tipoRegra: "servico",
    origem: "escrow.order_income.service_fee (bruta) e net_service_fee_info_list (por regra). Já está descontada dentro do repasse." },
  transacao: { titulo: "Taxa de transação", familia: "repasse", campo: "Taxa de transação", tipoRegra: "transacao", absoluto: true,
    origem: "escrow.order_income.seller_transaction_fee. Já está descontada dentro do repasse." },
  processamento: { titulo: "Taxa de processamento", familia: "repasse", campo: "Taxa de processamento", absoluto: true,
    origem: "escrow.order_income.seller_order_processing_fee. Já está descontada dentro do repasse." },
  freteComprador: { titulo: "Frete pago pelo comprador", familia: "repasse", campo: "Frete pago pelo comprador",
    origem: "escrow.order_income.buyer_paid_shipping_fee — entra no repasse." },
  freteRebate: { titulo: "Subsídio de frete Shopee", familia: "repasse", campo: "Subsídio de frete Shopee",
    origem: "escrow.order_income.shopee_shipping_rebate — entra no repasse." },
  freteReal: { titulo: "Frete real", familia: "repasse", campo: "Frete real", absoluto: true,
    origem: "escrow.order_income.actual_shipping_fee — o que a transportadora cobrou; sai do repasse." },
  freteReverso: { titulo: "Frete reverso", familia: "repasse", campo: "Frete reverso", absoluto: true,
    origem: "escrow.order_income.reverse_shipping_fee — frete de devolução cobrado do vendedor. Já está descontado no repasse." },
  protecaoFrete: { titulo: "Proteção de frete", familia: "repasse", campo: "Proteção de frete", absoluto: true,
    origem: "escrow.order_income.shipping_seller_protection_fee_amount — taxa da proteção (seguro) do envio. Não é custo de transporte: é cobrada à parte e já está descontada no repasse." },
  afiliadosAms: { titulo: "Afiliados AMS (automático)", familia: "repasse", campo: "Afiliados (AMS)", absoluto: true,
    origem: "escrow.order_income.order_ams_commission_fee — comissão do programa de afiliados da Shopee, cobrada automaticamente no pedido. Já está descontada no repasse: não lance de novo em Afiliados complementares." },
  recargaAds: { titulo: "Recarga de Ads no repasse", familia: "repasse", campo: "Recarga de Ads no repasse", absoluto: true,
    origem: "escrow.order_income.ads_escrow_top_up_fee_or_technical_support_fee — recarga de Ads (ou taxa de suporte) descontada do repasse do pedido. Já está no LC." },
  residuo: { titulo: "Outros valores do repasse", familia: "repasse", calculado: true,
    origem: "Repasse menos todos os componentes mostrados na cascata, pedido a pedido. Nunca é redistribuído: o que sobra aparece aqui, com os pedidos que o geram." },
  repasse: { titulo: "Repasse Shopee", familia: "repasse", campo: "Repasse usado",
    origem: "escrow_amount (após ajustes) de cada venda concluída. Comprovado quando o payout aparece nas liberações da Shopee (get_escrow_list); previsto enquanto não liberado." },
  cmv: { titulo: "CMV", familia: "custo", campo: "CMV", absoluto: true,
    origem: "Quantidade × custo unitário da base de custos vinculada (Item + Model; SKU só quando inequívoco). Custo ausente não vira zero." },
  imposto: { titulo: "Impostos (estimados)", familia: "custo", campo: "Imposto", absoluto: true,
    origem: "Estimativa: receita bruta da linha × alíquota cadastrada na base de custos para o SKU. Não é o imposto apurado nem pago." },
  lc: { titulo: "Lucro de contribuição", familia: "lc", campo: "LC",
    origem: "Repasse − CMV − impostos estimados, linha a linha, só das vendas concluídas com custo." },
  ads: { titulo: "Ads", familia: "despesa", resumo: "adsTotal", origem: "Valor informado pelo gestor em Ajustes do período (não vem da Shopee)." },
  // Só em versões salvas na metodologia 2.0 (antes de dez/2026), que descontavam a taxa.
  venforce: { titulo: "Taxa Venforce (metodologia 2.0)", familia: "despesa", resumo: "venforceTotal",
    origem: "Valor informado pelo gestor quando esta versão foi salva. A taxa Venforce foi retirada dos fechamentos novos." },
  afiliados: { titulo: "Afiliados complementares (manual)", familia: "despesa", resumo: "affiliatesTotal", origem: "Despesa complementar informada pelo gestor em Ajustes do período (ex.: afiliados pagos por fora da Shopee). Os afiliados automáticos (AMS) já estão descontados no repasse e aparecem em degrau próprio." },
  full: { titulo: "FULL", familia: "despesa", resumo: "fullCostTotal", origem: "Valor informado pelo gestor em Ajustes do período." },
  final: { titulo: "Resultado final", familia: "final", resumo: "finalResult",
    origem: "Lucro de contribuição − Ads − afiliados − FULL. Despesas são opcionais: vazio ou zero não desconta." },
};

// Pendências do motor que dizem respeito a cada componente.
const PEND_REPASSE = ["REPASSE_DIVERGENTE", "REPASSE_UNIDADE_SUSPEITA", "ESCROW_SEM_VALOR", "ESCROW_AUSENTE", "LIBERACOES_INDISPONIVEIS"];
const PEND_RECEITA = ["RECEITA_BRUTA_AUSENTE", "RECEITA_BRUTA_DIVERGENTE", "QUANTIDADE_AUSENTE", "MOEDA_NAO_BRL"];
const PEND_CUSTO = ["CUSTO_AUSENTE", "COBERTURA_PARCIAL", "COBERTURA_NAO_REPRESENTATIVA", "BASE_NAO_RESOLVIDA"];
const PEND_DESPESA = ["DESPESAS_NAO_INFORMADAS", "ADS_NAO_INFORMADO", "AJUSTES_INCONSISTENTES"];
const PEND_GLOBAL = /^(EXTRACAO_|AVISO_|SNAPSHOT_AMOSTRA$)/;
const PENDENCIAS_POR_COMPONENTE = {
  receitaAntes: PEND_RECEITA, cupons: PEND_RECEITA, receitaApos: PEND_RECEITA,
  repasse: [...PEND_REPASSE, "DEVOLUCAO_PARCIAL", "DEVOLUCAO_COM_ESCROW"],
  afiliadosAms: ["AFILIADOS_JA_NO_ESCROW"], recargaAds: ["ADS_RECARGA_NO_REPASSE"], freteReverso: PEND_REPASSE, protecaoFrete: PEND_REPASSE,
  residuo: [...PEND_REPASSE, "DEVOLUCAO_PARCIAL", "DEVOLUCAO_COM_ESCROW", "AFILIADOS_JA_NO_ESCROW", "ADS_RECARGA_NO_REPASSE"],
  cmv: PEND_CUSTO, imposto: PEND_CUSTO, lc: [...PEND_CUSTO, ...PEND_REPASSE],
  ads: [...PEND_DESPESA, "ADS_RECARGA_NO_REPASSE"], venforce: PEND_DESPESA, full: PEND_DESPESA,
  afiliados: [...PEND_DESPESA, "AFILIADOS_JA_NO_ESCROW"], final: PEND_DESPESA,
};

export function pendenciasDoComponente(chave, pendencias) {
  const codigos = PENDENCIAS_POR_COMPONENTE[chave] || [];
  const proprias = [];
  const gerais = [];
  for (const p of pendencias || []) {
    if (codigos.includes(p.codigo)) proprias.push(p);
    else if (PEND_GLOBAL.test(String(p.codigo || ""))) gerais.push(p);
  }
  return { proprias, gerais };
}

export function pedidosConcluidos(orderRows) {
  return (orderRows || []).filter((p) => linhaNaVisaoShopee(p));
}

// Resíduo do pedido: repasse − (receita após cupons − comissão − serviço −
// transação − processamento + frete comprador + subsídio − frete real −
// frete reverso − proteção de frete − afiliados AMS − recarga de Ads). É a
// mesma conta do degrau "(±) Outros no repasse", feita pedido a pedido.
export function residuoDoPedido(p) {
  if (vazio(p["Repasse usado"])) return null;
  const explicado = num(p["Faturamento após cupons"]) - abs(p["Comissão bruta"]) - abs(p["Serviço bruto"])
    - abs(p["Taxa de transação"]) - abs(p["Taxa de processamento"])
    + num(p["Frete pago pelo comprador"]) + num(p["Subsídio de frete Shopee"]) - abs(p["Frete real"])
    - abs(p["Frete reverso"]) - abs(p["Proteção de frete"]) - abs(p["Afiliados (AMS)"]) - abs(p["Recarga de Ads no repasse"]);
  return r2(num(p["Repasse usado"]) - explicado);
}

export function valorDoPedido(chave, p) {
  const def = COMPONENTES_SHOPEE[chave];
  if (!def) return null;
  if (chave === "residuo") return residuoDoPedido(p);
  const v = p[def.campo];
  if (vazio(v)) return null;
  return def.absoluto ? Math.abs(Number(v)) : Number(v);
}

const ESTADO_REPASSE = { liquidado: "comprovado", previsto: "previsto", ausente: "ausente" };

export function estadoDoPedido(chave, p) {
  const def = COMPONENTES_SHOPEE[chave];
  const repasse = ESTADO_REPASSE[p["Situação do repasse"]] || "ausente";
  if (!def) return "ausente";
  if (def.familia === "repasse") return repasse;
  const cobertura = String(p["Cobertura de custo"] || "");
  const custo = cobertura === "completa" ? "comprovado" : cobertura === "parcial" ? "previsto" : "ausente";
  // Imposto é estimado (alíquota da base): nunca "comprovado".
  if (chave === "imposto") return custo === "ausente" ? "ausente" : custo === "previsto" ? "previsto" : "calculado";
  if (def.familia === "custo") return custo;
  // LC: precisa do custo e do repasse — vale o pior dos dois. Carrega o
  // imposto estimado, então o melhor estado é "calculado".
  if (custo === "ausente" || repasse === "ausente") return "ausente";
  if (custo === "previsto" || repasse === "previsto") return "previsto";
  return "calculado";
}

export const ROTULO_ESTADO = {
  comprovado: { rotulo: "Comprovado", tom: "is-success" },
  calculado: { rotulo: "Calculado", tom: "is-info" },
  previsto: { rotulo: "Previsto", tom: "is-warning" },
  ausente: { rotulo: "Ausente", tom: "is-danger" },
};
export const DESCRICAO_ESTADO = {
  repasse: { comprovado: "repasse liberado (payout)", previsto: "escrow ainda não liberado", ausente: "sem escrow" },
  custo: { comprovado: "custo na base", previsto: "custo em parte dos itens", ausente: "sem custo — não vira zero" },
  imposto: { calculado: "receita × alíquota da base (estimativa, não é imposto apurado)", previsto: "alíquota em parte dos itens", ausente: "sem custo/alíquota na base" },
  lc: { calculado: "repasse liberado e custo na base; imposto estimado pela alíquota", previsto: "repasse previsto ou custo parcial", ausente: "sem repasse ou sem custo" },
};

export function resumoEstados(chave, pedidos) {
  const out = { comprovado: { pedidos: 0, valor: 0 }, calculado: { pedidos: 0, valor: 0 }, previsto: { pedidos: 0, valor: 0 }, ausente: { pedidos: 0, valor: 0 } };
  for (const p of pedidos) {
    const e = estadoDoPedido(chave, p);
    const v = valorDoPedido(chave, p);
    out[e].pedidos += 1;
    out[e].valor = r2(out[e].valor + num(v));
  }
  return out;
}

// Quantidade e produtos de cada pedido (detailedRows), para faixa de preço e busca.
export function indexarLinhas(detailedRows) {
  const porPedido = new Map();
  for (const l of detailedRows || []) {
    const id = l["ID do pedido"];
    if (!porPedido.has(id)) porPedido.set(id, { quantidade: 0, produtos: [], busca: "" });
    const x = porPedido.get(id);
    x.quantidade += num(l.Quantidade);
    x.produtos.push(l.Produto || "");
    x.busca += ` ${l.Produto || ""} ${l.SKU || ""} ${l["ID do item"] || ""} ${l["ID do model"] || ""}`;
  }
  for (const x of porPedido.values()) x.busca = x.busca.toUpperCase();
  return porPedido;
}

const FAIXAS = [
  { id: "ate80", rotulo: "até R$ 79,99", ate: 80 },
  { id: "80a100", rotulo: "R$ 80 a 99,99", ate: 100 },
  { id: "100a200", rotulo: "R$ 100 a 199,99", ate: 200 },
  { id: "200a500", rotulo: "R$ 200 a 499,99", ate: 500 },
  { id: "500mais", rotulo: "R$ 500 ou mais", ate: Infinity },
];

// Faixa pelo preço UNITÁRIO (receita após cupons ÷ quantidade). Pedido sem
// quantidade conhecida fica fora (não se inventa unidade).
export function faixasDePreco(chave, pedidos, linhasPorPedido) {
  const g = new Map(FAIXAS.map((f) => [f.id, { ...f, pedidos: 0, receita: 0, valor: 0 }]));
  let foraDaFaixa = 0;
  for (const p of pedidos) {
    const q = linhasPorPedido.get(p["ID do pedido"])?.quantidade || 0;
    const receita = num(p["Faturamento após cupons"]);
    if (q <= 0 || receita <= 0) { foraDaFaixa += 1; continue; }
    const pu = receita / q;
    const f = FAIXAS.find((x) => pu < x.ate);
    const a = g.get(f.id);
    a.pedidos += 1;
    a.receita = r2(a.receita + receita);
    a.valor = r2(a.valor + num(valorDoPedido(chave, p)));
  }
  return { faixas: [...g.values()].filter((f) => f.pedidos > 0).map((f) => ({ ...f, percentual: f.receita > 0 ? f.valor / f.receita : null })), foraDaFaixa };
}

// Regras de cobrança das vendas concluídas. "Proporcional" só quando ≥ 98% dos
// pedidos batem o mesmo percentual da receita após cupons (±1,5 centavo de
// arredondamento); senão "varia por pedido" — nunca se impõe um % genérico.
export function analisarRegras(tipoRegra, ruleRows, pedidos) {
  const base = new Map(pedidos.map((p) => [p["ID do pedido"], num(p["Faturamento após cupons"])]));
  const ag = new Map();
  for (const r of ruleRows || []) {
    if (!linhaNaVisaoShopee(r) || r.Tipo !== tipoRegra) continue;
    const k = String(r.Regra);
    if (!ag.has(k)) ag.set(k, { regra: r.Regra, nome: r.Nome || "", pedidos: 0, valor: 0, pontos: [] });
    const a = ag.get(k);
    a.pedidos += 1;
    a.valor = r2(a.valor + num(r.Valor));
    const b = base.get(r["ID do pedido"]);
    if (b > 0) a.pontos.push([num(r.Valor), b]);
  }
  return [...ag.values()].map(({ pontos, ...a }) => {
    if (!pontos.length) return { ...a, comportamento: { tipo: "sem_base" } };
    const taxas = pontos.map(([v, b]) => v / b).sort((x, y) => x - y);
    // Percentual = soma dos valores ÷ soma das bases; arredondado a 0,01 p.p.
    // quando isso explica os pedidos (as taxas da Shopee são percentuais "redondos").
    const bruto = pontos.reduce((t, [v]) => t + v, 0) / pontos.reduce((t, [, b]) => t + b, 0);
    const redondo = Math.round(bruto * 10000) / 10000;
    const exatosCom = (taxa) => pontos.filter(([v, b]) => Math.abs(v - taxa * b) <= 0.015).length;
    const [percentual, exatos] = exatosCom(redondo) >= exatosCom(bruto) ? [redondo, exatosCom(redondo)] : [bruto, exatosCom(bruto)];
    // Proporcional: ≥ 98% dos pedidos batem o percentual (sobra = arredondamento
    // da Shopee em pedidos com vários itens); senão a regra varia por pedido.
    return {
      ...a,
      comportamento: exatos >= Math.ceil(pontos.length * 0.98)
        ? { tipo: "proporcional", percentual, pedidos: pontos.length, exatos }
        : { tipo: "variavel", minimo: taxas[0], maximo: taxas[taxas.length - 1], pedidos: pontos.length, exatos },
    };
  }).sort((x, y) => String(x.regra).localeCompare(String(y.regra)));
}

// Produtos/variações das vendas concluídas (Item + Model), a partir das linhas
// do motor. Custo ausente fica null (não vira zero).
export function produtosConcluidos(detailedRows) {
  const m = new Map();
  for (const l of detailedRows || []) {
    if (!linhaNaVisaoShopee(l)) continue;
    const k = `${l["ID do item"] || ""}|${l["ID do model"] || ""}|${l.SKU || ""}`;
    if (!m.has(k)) m.set(k, {
      chave: k, item: l["ID do item"] || "", model: l["ID do model"] || "", sku: l.SKU || "", produto: l.Produto || "", variacao: l["Variação"] || "",
      quantidade: 0, receitaBruta: 0, receitaAposCupons: 0, repasse: 0, cmv: 0, imposto: 0, lc: 0, linhas: 0, linhasSemCusto: 0,
      custoUnitario: null, aliquotas: new Set(), match: new Set(),
    });
    const a = m.get(k);
    a.linhas += 1;
    a.quantidade += num(l.Quantidade);
    a.receitaBruta = r2(a.receitaBruta + num(l["Receita bruta"]));
    a.receitaAposCupons = r2(a.receitaAposCupons + num(l["Receita após cupons"]));
    a.repasse = r2(a.repasse + num(l["Receita líquida"]));
    if (vazio(l.CMV)) a.linhasSemCusto += 1;
    else {
      a.cmv = r2(a.cmv + Math.abs(num(l.CMV)));
      a.imposto = r2(a.imposto + Math.abs(num(l.Imposto)));
      a.lc = r2(a.lc + num(l.LC));
      if (!vazio(l["Custo unitário"])) a.custoUnitario = Number(l["Custo unitário"]);
      if (!vazio(l["Alíquota (%)"])) a.aliquotas.add(Number(l["Alíquota (%)"]));
    }
    if (l["Match de custo"]) a.match.add(l["Match de custo"]);
  }
  return [...m.values()].map((a) => ({
    ...a,
    semCusto: a.linhasSemCusto === a.linhas,
    custoParcial: a.linhasSemCusto > 0 && a.linhasSemCusto < a.linhas,
    aliquotas: [...a.aliquotas].sort((x, y) => x - y),
    match: [...a.match],
    mc: a.linhasSemCusto === 0 && a.receitaAposCupons > 0 ? a.lc / a.receitaAposCupons : null,
  }));
}

// Imposto por alíquota (linhas com custo).
export function impostoPorAliquota(detailedRows) {
  const g = new Map();
  for (const l of detailedRows || []) {
    if (!linhaNaVisaoShopee(l) || vazio(l.Imposto)) continue;
    const a = vazio(l["Alíquota (%)"]) ? null : Number(l["Alíquota (%)"]);
    const k = a === null ? "—" : String(a);
    if (!g.has(k)) g.set(k, { aliquota: a, linhas: 0, base: 0, imposto: 0 });
    const x = g.get(k);
    x.linhas += 1;
    x.base = r2(x.base + num(l["Receita bruta"]));
    x.imposto = r2(x.imposto + Math.abs(num(l.Imposto)));
  }
  return [...g.values()].sort((x, y) => num(x.aliquota) - num(y.aliquota));
}

// Pedidos do painel: concluídos com valor no componente (ou com resíduo ≠ 0),
// filtrados por estado e busca, do maior para o menor valor.
export function pedidosDoComponente(chave, pedidos, linhasPorPedido, { estado = "todos", busca = "" } = {}) {
  const q = busca.trim().toUpperCase();
  const lista = [];
  for (const p of pedidos) {
    const v = valorDoPedido(chave, p);
    const temValor = chave === "residuo" ? v !== null && Math.abs(v) >= 0.01 : v !== null && Math.abs(v) >= 0.005;
    const e = estadoDoPedido(chave, p);
    if (!temValor && e !== "ausente") continue;
    if (estado !== "todos" && e !== estado) continue;
    if (q) {
      const id = String(p["ID do pedido"] || "").toUpperCase();
      if (!id.includes(q) && !(linhasPorPedido.get(p["ID do pedido"])?.busca || "").includes(q)) continue;
    }
    lista.push({ pedido: p, valor: v, estado: e });
  }
  return lista.sort((a, b) => Math.abs(num(b.valor)) - Math.abs(num(a.valor)));
}

// Versão salva na metodologia 2.0: taxa Venforce descontada e despesa vazia
// deixava o resultado final pendente. Reaberta como foi calculada.
export const METODOLOGIA_SHOPEE_2_0 = "shopee-api-calculo/2.0";
export const ehMetodologia20 = (summary) => (summary && summary.versaoCalculo) === METODOLOGIA_SHOPEE_2_0;
