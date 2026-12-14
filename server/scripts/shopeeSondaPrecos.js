#!/usr/bin/env node
// SONDA SOMENTE LEITURA — preços Shopee nos 3 grants (ERP, Product, Marketing).
// Investigação (Etapa 2): NÃO faz parte do fechamento e não grava nada.
//
// Uso (Shell do serviço no Render, dentro de server/):
//   node scripts/shopeeSondaPrecos.js --conta 138 [--competencia 2026-11] [--pedidos 5] [--modo tudo|precos|escrow]
//
// --modo escrow: mesmos ≤100 pedidos pelo get_escrow_detail_batch com lotes de
// 50 (2 chamadas) e de 20 (5 chamadas); compara cobertura, latência, tamanho
// da resposta, falhas e se o escrow de cada pedido é idêntico nos dois.
//
// Por conta, ~14 chamadas GET (o batch de escrow é POST de leitura):
//   ERP       order.get_order_list (1 página), order.get_order_detail,
//             payment.get_escrow_detail_batch  → preço realizado, descontos, cupons, taxas
//   Product   product.get_item_base_info, product.get_model_list (≤5 itens),
//             product.get_item_promotion         → preço atual/original e promoções vigentes
//   Marketing shop_flash_sale.get_shop_flash_sale_list (+ items de 1 campanha)
//             discount.get_discount_list / voucher.get_voucher_list só para registrar se o
//             gateway libera (fora da política de módulos ⇒ recusado no gateway, sem ir à Shopee).
// Saída: resumo no stdout + JSON completo em /tmp/sonda-precos-<conta>-<competencia>.json.
// Dados pessoais do comprador são removidos antes de imprimir/gravar.
const fs = require("fs");
const path = require("path");
const pool = require("../config/database");
const { readLiveConfig } = require("../services/shopee/shopeeLiveConfig");
const { createShopeeShopApi } = require("../services/shopee/fechamento/shopeeShopApi");
const { criarTokenProvider } = require("../services/shopee/fechamento/shopeeShopToken");
const { intervaloDaCompetencia } = require("../services/shopee/fechamento/extracaoFinanceiraShopee");

function arg(nome, padrao) {
  const i = process.argv.indexOf(`--${nome}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : padrao;
}
const contaId = Number(arg("conta"));
const competencia = arg("competencia", "2026-11");
const nPedidos = Math.min(10, Math.max(1, Number(arg("pedidos", 5))));
const modo = arg("modo", "tudo");
if (!Number.isInteger(contaId) || contaId <= 0) {
  console.error("Use --conta <id>");
  process.exit(2);
}

const PESSOAIS = new Set(["buyer_user_id", "buyer_username", "buyer_user_name", "recipient_address", "buyer_cpf_id", "message_to_seller", "note", "invoice_data", "dropshipper", "dropshipper_phone", "image_info"]);
function limpo(v) {
  if (Array.isArray(v)) return v.map(limpo);
  if (!v || typeof v !== "object") return v;
  const o = {};
  for (const [k, x] of Object.entries(v)) if (!PESSOAIS.has(k)) o[k] = limpo(x);
  return o;
}

function apiDo(app) {
  const cfg = readLiveConfig(app);
  if (!cfg.configured) return { erro: `app ${app} não configurado (${(cfg.faltando || []).join(",")})` };
  return { api: createShopeeShopApi({ config: cfg, tokenProvider: criarTokenProvider(contaId, { app, chaveCifra: cfg.chaveCifra, db: pool }) }) };
}

const registro = { conta: contaId, competencia, chamadas: [], erp: {}, produto: {}, marketing: {} };
async function chamar(rotulo, api, p, opcoes = {}) {
  const t0 = Date.now();
  try {
    const d = await api.call(p, opcoes);
    registro.chamadas.push({ rotulo, path: p, ok: true, ms: Date.now() - t0, bytes: JSON.stringify(d).length });
    return { ok: true, resposta: limpo(d.response ?? d) };
  } catch (err) {
    registro.chamadas.push({ rotulo, path: p, ok: false, ms: Date.now() - t0, code: err.code, shopeeError: err.shopeeError || null });
    return { ok: false, code: err.code, shopeeError: err.shopeeError || null, message: String(err.message).slice(0, 200) };
  }
}

function ordenado(v) {
  if (Array.isArray(v)) return v.map(ordenado);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordenado(v[k])]));
}

// Batch de escrow: lotes de 50 × lotes de 20 sobre os MESMOS pedidos.
async function compararEscrowBatch(api, inicio) {
  const sns = [];
  let cursor = "";
  for (let pagina = 0; pagina < 2 && sns.length < 100; pagina += 1) {
    const l = await chamar("escrow.order_list", api, "/api/v2/order/get_order_list", {
      query: { time_range_field: "create_time", time_from: inicio, time_to: inicio + 15 * 86400 - 1, page_size: 100, cursor, response_optional_fields: "order_status" },
    });
    for (const o of (l.resposta && l.resposta.order_list) || []) if (sns.length < 100) sns.push(o.order_sn);
    if (!l.resposta || !l.resposta.more) break;
    cursor = l.resposta.next_cursor;
  }
  const rodar = async (tam) => {
    const porSn = new Map();
    const chamadas = [];
    const falhasPedido = [];
    for (let i = 0; i < sns.length; i += tam) {
      const lote = sns.slice(i, i + tam);
      const n0 = registro.chamadas.length;
      const r = await chamar(`escrow.batch${tam}`, api, "/api/v2/payment/get_escrow_detail_batch", { method: "POST", body: { order_sn_list: lote } });
      chamadas.push(registro.chamadas[n0]);
      for (const item of (r.ok && Array.isArray(r.resposta) ? r.resposta : [])) {
        const ed = item && (item.escrow_detail || (item.order_sn && item.order_income ? item : null));
        if (ed && ed.order_sn) porSn.set(ed.order_sn, ed);
        else falhasPedido.push({ fail_error: item && item.fail_error, fail_message: item && item.fail_message });
      }
    }
    const ms = chamadas.map((c) => c.ms);
    return {
      lote: tam,
      chamadas: chamadas.length,
      chamadasComErro: chamadas.filter((c) => !c.ok).length,
      pedidosCobertos: porSn.size,
      falhasPorPedido: falhasPedido.length,
      msTotal: ms.reduce((a, b) => a + b, 0),
      msPorChamada: { min: Math.min(...ms), max: Math.max(...ms), media: Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) },
      bytesTotal: chamadas.reduce((a, c) => a + (c.bytes || 0), 0),
      bytesMaxChamada: Math.max(...chamadas.map((c) => c.bytes || 0)),
      porSn,
    };
  };
  const b50 = await rodar(50);
  const b20 = await rodar(20);
  let iguais = 0;
  const diferentes = [];
  for (const sn of sns) {
    const a = b50.porSn.get(sn);
    const b = b20.porSn.get(sn);
    if (a && b && JSON.stringify(ordenado(a)) === JSON.stringify(ordenado(b))) iguais += 1;
    else diferentes.push({ sn, em50: !!a, em20: !!b });
  }
  delete b50.porSn;
  delete b20.porSn;
  return { pedidos: sns.length, lote50: b50, lote20: b20, escrowIdenticoPorPedido: iguais, diferentes: diferentes.slice(0, 10) };
}

(async () => {
  const { inicio } = intervaloDaCompetencia(competencia);
  if (modo === "escrow" || modo === "tudo") {
    const erpE = apiDo("erp");
    if (!erpE.api) throw new Error(erpE.erro);
    registro.escrowBatch = await compararEscrowBatch(erpE.api, inicio);
    console.log(JSON.stringify({ escrowBatch: registro.escrowBatch }, null, 1));
    if (modo === "escrow") {
      const arq = path.join("/tmp", `sonda-escrow-${contaId}-${competencia}.json`);
      fs.writeFileSync(arq, JSON.stringify(registro, null, 1));
      return;
    }
  }

  // ── ERP: pedidos concluídos da 1ª página da 1ª quinzena ──
  const erp = apiDo("erp");
  if (!erp.api) throw new Error(erp.erro);
  const lista = await chamar("erp.order_list", erp.api, "/api/v2/order/get_order_list", {
    query: { time_range_field: "create_time", time_from: inicio, time_to: inicio + 15 * 86400 - 1, page_size: 100, cursor: "", response_optional_fields: "order_status" },
  });
  const sns = ((lista.resposta && lista.resposta.order_list) || []).filter((o) => o.order_status === "COMPLETED").slice(0, nPedidos).map((o) => o.order_sn);
  registro.erp.pedidos = sns;
  const det = await chamar("erp.order_detail", erp.api, "/api/v2/order/get_order_detail", {
    query: { order_sn_list: sns.join(","), response_optional_fields: "item_list,pay_time,total_amount,actual_shipping_fee,estimated_shipping_fee" },
  });
  const esc = await chamar("erp.escrow_batch", erp.api, "/api/v2/payment/get_escrow_detail_batch", { method: "POST", body: { order_sn_list: sns } });
  registro.erp.order_detail = det;
  registro.erp.escrow = esc;

  const itens = new Map();
  for (const o of (det.resposta && det.resposta.order_list) || []) for (const it of o.item_list || []) itens.set(String(it.item_id), true);
  const itemIds = [...itens.keys()].slice(0, 5);
  registro.itens = itemIds;

  // ── Product: preço atual/original por item e variação, promoções vigentes ──
  const prod = apiDo("produto");
  if (!prod.api) registro.produto.erro = prod.erro;
  else if (itemIds.length) {
    registro.produto.base_info = await chamar("produto.item_base_info", prod.api, "/api/v2/product/get_item_base_info", { query: { item_id_list: itemIds.join(",") } });
    registro.produto.model_list = {};
    for (const id of itemIds) registro.produto.model_list[id] = await chamar("produto.model_list", prod.api, "/api/v2/product/get_model_list", { query: { item_id: id } });
    registro.produto.item_promotion = await chamar("produto.item_promotion", prod.api, "/api/v2/product/get_item_promotion", { query: { item_id_list: itemIds.join(",") } });
  }

  // ── Marketing: campanhas relâmpago (+ bloqueio de discount/voucher no gateway) ──
  const mkt = apiDo("marketing");
  if (!mkt.api) registro.marketing.erro = mkt.erro;
  else {
    const fl = await chamar("marketing.flash_sale_list", mkt.api, "/api/v2/shop_flash_sale/get_shop_flash_sale_list", { query: { type: 3, offset: 0, limit: 50 } });
    registro.marketing.flash_sale_list = fl;
    const lista = (fl.resposta && (fl.resposta.flash_sale_list || fl.resposta.list)) || [];
    const cobre = lista.find((f) => Number(f.start_time) <= inicio + 15 * 86400 && Number(f.end_time) >= inicio) || lista[0];
    if (cobre) registro.marketing.flash_sale_items = await chamar("marketing.flash_sale_items", mkt.api, "/api/v2/shop_flash_sale/get_shop_flash_sale_items", { query: { flash_sale_id: cobre.flash_sale_id, offset: 0, limit: 50 } });
    registro.marketing.discount_list = await chamar("marketing.discount_list", mkt.api, "/api/v2/discount/get_discount_list", { query: { discount_status: "expired", page_no: 1, page_size: 5 } });
    registro.marketing.voucher_list = await chamar("marketing.voucher_list", mkt.api, "/api/v2/voucher/get_voucher_list", { query: { status: "expired", page_no: 1, page_size: 5 } });
  }

  const arquivo = path.join("/tmp", `sonda-precos-${contaId}-${competencia}.json`);
  fs.writeFileSync(arquivo, JSON.stringify(registro, null, 1));
  console.log(JSON.stringify({ conta: contaId, competencia, pedidos: sns.length, itens: itemIds.length, chamadas: registro.chamadas.map((c) => `${c.rotulo}:${c.ok ? "ok" : c.code}${c.shopeeError ? "/" + c.shopeeError : ""} ${c.ms}ms`), arquivo }, null, 1));
})()
  .catch((e) => { console.error("ERRO", e && e.code, e && e.message); process.exitCode = 1; })
  .finally(() => pool.end().catch(() => {}));
