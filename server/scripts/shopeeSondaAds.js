#!/usr/bin/env node
// SONDA SOMENTE LEITURA — Shopee Ads (investimento em anúncios) pelo grant
// Marketing. Investigação P2: NÃO grava nada e não faz parte do fechamento.
//
// Uso (Shell do serviço no Render, dentro de server/):
//   node scripts/shopeeSondaAds.js --conta 138 [--meses 13]
//
// Chamadas (todas GET, app "marketing"):
//   ads.get_total_balance                     → o grant/app alcança o módulo Ads?
//   ads.get_all_cpc_ads_daily_performance     → um mês por vez, do mais recente
//                                               para trás, até --meses ou até a
//                                               Shopee recusar (limite histórico)
// Datas no formato da Ads API (DD-MM-YYYY). Cada mês: soma de `expense`
// (investimento) e de `broad_gmv`, dias com dado e o erro devolvido, sem
// interpretar ausência como zero.
//
// Hoje o gateway libera só shop, order, payment, logistics, product,
// returns e shop_flash_sale: o módulo `ads` deve ser recusado NO GATEWAY
// (sem ir à Shopee). A sonda registra isso explicitamente.
const pool = require("../config/database");
const { readLiveConfig } = require("../services/shopee/shopeeLiveConfig");
const { createShopeeShopApi } = require("../services/shopee/fechamento/shopeeShopApi");
const { criarTokenProvider } = require("../services/shopee/fechamento/shopeeShopToken");

function arg(nome, padrao) {
  const i = process.argv.indexOf(`--${nome}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : padrao;
}
const contaId = Number(arg("conta"));
const meses = Math.min(24, Math.max(1, Number(arg("meses", 13))));
if (!Number.isInteger(contaId) || contaId <= 0) {
  console.error("Use --conta <id>");
  process.exit(2);
}

const dd = (d) => `${String(d.getUTCDate()).padStart(2, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${d.getUTCFullYear()}`;

async function chamar(api, path, query) {
  const t0 = Date.now();
  try {
    const d = await api.call(path, { query });
    return { ok: true, ms: Date.now() - t0, resposta: d.response ?? d };
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, code: err.code || null, shopeeError: err.shopeeError || null, mensagem: String(err.message || "").slice(0, 200) };
  }
}

async function main() {
  const cfg = readLiveConfig("marketing");
  if (!cfg.configured) {
    console.log(JSON.stringify({ conta: contaId, erro: `app marketing não configurado (${(cfg.faltando || []).join(",")})` }, null, 2));
    return;
  }
  const api = createShopeeShopApi({ config: cfg, tokenProvider: criarTokenProvider(contaId, { app: "marketing", chaveCifra: cfg.chaveCifra, db: pool }) });
  const saida = { conta: contaId, executadoEm: new Date().toISOString(), saldo: null, meses: [] };

  const saldo = await chamar(api, "/api/v2/ads/get_total_balance", {});
  saida.saldo = saldo.ok ? { ok: true, ms: saldo.ms, campos: Object.keys(saldo.resposta || {}) } : saldo;
  if (!saldo.ok) {
    saida.conclusao = /GATEWAY|PATH|NAO_PERMITIDO|403/i.test(`${saldo.code} ${saldo.mensagem}`)
      ? "módulo ads recusado no gateway (política de módulos): nada chegou à Shopee"
      : "módulo ads recusado pela Shopee ou pelo grant (ver shopeeError)";
    console.log(JSON.stringify(saida, null, 2));
    return;
  }

  const hoje = new Date();
  for (let i = 0; i < meses; i += 1) {
    const ini = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - i, 1));
    const fimMes = new Date(Date.UTC(ini.getUTCFullYear(), ini.getUTCMonth() + 1, 0));
    const fim = fimMes > hoje ? hoje : fimMes;
    const r = await chamar(api, "/api/v2/ads/get_all_cpc_ads_daily_performance", { start_date: dd(ini), end_date: dd(fim) });
    const mes = `${ini.getUTCFullYear()}-${String(ini.getUTCMonth() + 1).padStart(2, "0")}`;
    if (!r.ok) {
      saida.meses.push({ mes, ok: false, ms: r.ms, code: r.code, shopeeError: r.shopeeError, mensagem: r.mensagem });
      continue;
    }
    const dias = Array.isArray(r.resposta) ? r.resposta : Array.isArray(r.resposta?.list) ? r.resposta.list : [];
    const soma = (k) => Math.round(dias.reduce((a, d) => a + (Number(d[k]) || 0), 0) * 100) / 100;
    saida.meses.push({ mes, ok: true, ms: r.ms, diasComDado: dias.length, investimento: soma("expense"), gmv: soma("broad_gmv"), campos: dias[0] ? Object.keys(dias[0]) : [] });
  }
  const okMeses = saida.meses.filter((m) => m.ok);
  saida.conclusao = okMeses.length
    ? `dados de ${okMeses[okMeses.length - 1].mes} a ${okMeses[0].mes} (${okMeses.length} mês(es) aceitos de ${saida.meses.length} pedidos)`
    : "nenhum mês aceito: ver os erros por mês";
  console.log(JSON.stringify(saida, null, 2));
}

main()
  .catch((err) => {
    console.error("falha:", err.code || "", err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
