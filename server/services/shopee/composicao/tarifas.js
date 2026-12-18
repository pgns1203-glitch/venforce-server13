// Tarifas OBSERVADAS na extração: para recalcular cobranças quando o preço
// muda, usa só o que a Shopee cobrou de fato nos pedidos da própria extração.
// Nenhuma tabela de tarifa fixa no código: sem regra observada para a nova
// faixa, o resultado é "indeterminada" e a cobrança original é mantida.
const { money } = require("../fechamento/calculoFinanceiroShopee");

const MINIMO = 5; // pedidos mínimos para aceitar uma faixa como observada
const cent = (v) => Math.round(Number(v) * 100);

function regrasDoPedido(oi) {
  const out = [];
  for (const [tipo, lista] of [["c", oi.net_commission_fee_info_list], ["s", oi.net_service_fee_info_list]]) {
    for (const r of Array.isArray(lista) ? lista : []) {
      const valor = money(r.fee_amount);
      if (Number(r.rule_id) > 0 && valor) out.push({ chave: `${tipo}${r.rule_id}`, tipo, valor: cent(valor), nome: r.rule_display_name || r.rule_name || null });
    }
  }
  return out;
}

function modo(mapa) {
  let melhor = null, n = 0, total = 0;
  for (const [k, q] of mapa) { total += q; if (q > n) { n = q; melhor = k; } }
  return { valor: melhor, n, parcela: total ? n / total : 0 };
}

// Só pedidos "limpos" ensinam: um item, sem devolução, sem incentivo (líquido =
// bruto) e sem taxa zerada.
function aprenderTarifas(pedidos) {
  const assinaturas = new Map();
  const recarga = new Map();
  for (const p of pedidos || []) {
    const esc = p && p.escrow;
    const oi = esc && esc.order_income;
    if (!oi || !Array.isArray(oi.items) || oi.items.length !== 1) continue;
    if (Array.isArray(esc.return_order_sn_list) && esc.return_order_sn_list.filter(Boolean).length) continue;
    const q = Number(oi.items[0].quantity_purchased);
    const base = cent(money(oi.order_discounted_price) || 0) - cent(money(oi.voucher_from_seller) || 0);
    if (!(q > 0) || !(base > 0)) continue;
    const top = cent(money(oi.ads_escrow_top_up_fee_or_technical_support_fee) || 0);
    if (top > 0) { const k = Math.round((top / base) * 1000); recarga.set(k, (recarga.get(k) || 0) + 1); }
    const rebate = oi.seller_product_rebate || {};
    if (cent(money(rebate.commission_fee_offset) || 0) || cent(money(rebate.service_fee_offset) || 0)) continue;
    const regras = regrasDoPedido(oi);
    if (!regras.length) continue;
    const chave = regras.map((r) => r.chave).sort().join("+");
    const unit = base / q;
    const a = assinaturas.get(chave) || { chave, regras: [...new Set(regras.map((r) => r.chave))].sort(), pontos: [] };
    a.pontos.push({ unit, q, base, valores: Object.fromEntries(regras.map((r) => [r.chave, r.valor])) });
    assinaturas.set(chave, a);
  }
  for (const a of assinaturas.values()) {
    a.min = Math.min(...a.pontos.slice(0, 1).map((x) => x.unit));
    a.max = a.min;
    for (const x of a.pontos) { if (x.unit < a.min) a.min = x.unit; if (x.unit > a.max) a.max = x.unit; }
    a.n = a.pontos.length;
  }
  const r = modo(recarga);
  return { assinaturas, recargaPct: r.valor !== null && r.n >= MINIMO && r.parcela >= 0.9 ? r.valor / 1000 : null };
}

// Como a regra se comportou nos pedidos observados com preço perto do novo.
// Percentual (a mesma fração da base) ou fixa por unidade (o mesmo valor).
function comportamento(assinatura, regra, unit) {
  const pontos = assinatura.pontos.map((x) => ({ x, d: Math.abs(x.unit - unit) })).sort((a, b) => a.d - b.d);
  // Dos dois lados do preço: a faixa tem de CONTER o preço, não só encostar.
  const abaixo = pontos.filter((p) => p.x.unit <= unit + 0.5).slice(0, 12);
  const acima = pontos.filter((p) => p.x.unit >= unit - 0.5).slice(0, 12);
  const julgar = (lista) => {
    const pct = new Map(), fixo = new Map();
    for (const { x } of lista) {
      const v = x.valores[regra];
      const kp = Math.round((v / x.base) * 1000), kf = Math.round(v / x.q);
      pct.set(kp, (pct.get(kp) || 0) + 1);
      fixo.set(kf, (fixo.get(kf) || 0) + 1);
    }
    return { pct: modo(pct), fixo: modo(fixo) };
  };
  if (!abaixo.length || !acima.length) return null;
  const a = julgar(abaixo), b = julgar(acima);
  const precos = new Set(assinatura.pontos.map((x) => Math.round(x.unit)));
  if (a.pct.valor === b.pct.valor && a.pct.parcela >= 0.8 && b.pct.parcela >= 0.8 && (precos.size > 1 || regra[0] === "c")) return { tipo: "percentual", valor: a.pct.valor / 1000 };
  if (a.fixo.valor === b.fixo.valor && a.fixo.parcela >= 0.8 && b.fixo.parcela >= 0.8) return { tipo: "fixo", valor: a.fixo.valor };
  return null;
}

function cobrancasNoPreco(tarifas, assinatura, unit, quantidade) {
  if (!assinatura || assinatura.n < MINIMO || unit < assinatura.min - 0.5 || unit > assinatura.max + 0.5) return null;
  const base = unit * quantidade;
  let comissao = 0, servico = 0;
  const regras = [];
  for (const chave of assinatura.regras) {
    const c = comportamento(assinatura, chave, unit);
    if (!c) return null;
    const valor = c.tipo === "percentual" ? Math.round(base * c.valor) : c.valor * quantidade;
    if (chave[0] === "c") comissao += valor; else servico += valor;
    regras.push({ regra: chave, ...c, cobrado: valor });
  }
  return { comissao, servico, regras, assinatura: assinatura.chave, amostra: assinatura.n };
}

// Assinatura do pedido; se o novo preço sai da faixa observada dela, a única
// assinatura da mesma família (troca de mesma quantidade de regras, ao menos
// uma em comum) cuja faixa observada contém o preço.
function recalcularTarifas(tarifas, oi, unitNovoCent, quantidade) {
  const regras = regrasDoPedido(oi);
  if (!regras.length) return { estado: "sem_regra", motivo: "a Shopee não detalhou regras de cobrança neste pedido" };
  const chave = regras.map((r) => r.chave).sort().join("+");
  const atual = tarifas.assinaturas.get(chave);
  const direto = cobrancasNoPreco(tarifas, atual, unitNovoCent, quantidade);
  if (direto) return { estado: "observada", mudouFaixa: false, ...direto };
  const minhas = new Set(regras.map((r) => r.chave));
  const candidatas = [];
  for (const a of tarifas.assinaturas.values()) {
    if (a.chave === chave || a.regras.length !== minhas.size) continue;
    const comuns = a.regras.filter((r) => minhas.has(r)).length;
    const comissoes = (l) => l.filter((r) => r[0] === "c").length;
    if (!comuns || comissoes(a.regras) !== comissoes([...minhas])) continue;
    const c = cobrancasNoPreco(tarifas, a, unitNovoCent, quantidade);
    if (c) candidatas.push({ ...c, comuns });
  }
  const maxComuns = Math.max(0, ...candidatas.map((c) => c.comuns));
  const melhores = candidatas.filter((c) => c.comuns === maxComuns);
  if (melhores.length === 1) return { estado: "observada", mudouFaixa: true, ...melhores[0] };
  return {
    estado: "indeterminada",
    motivo: melhores.length > 1 ? "mais de uma regra observada serviria para este preço" : "nenhum pedido desta extração mostra a tarifa nesta faixa de preço",
  };
}

module.exports = { aprenderTarifas, recalcularTarifas, regrasDoPedido, MINIMO };
