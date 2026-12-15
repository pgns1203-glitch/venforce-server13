#!/usr/bin/env node
// SONDA SOMENTE LEITURA — Shopee Ads (investimento em anúncios). Investigação:
// NÃO grava nada e não faz parte do fechamento. Nenhuma chamada altera a loja.
//
// Uso (Shell do serviço no Render, dentro de server/):
//   node scripts/shopeeSondaAds.js --conta 138 [--meses 13] [--competencia 2026-11]
//
// Mede, por conta:
//   1. Permissão: ads.get_total_balance com o grant Marketing (e com o ERP,
//      só para saber qual app alcança o módulo Ads).
//   2. Limite histórico: ads.get_all_cpc_ads_daily_performance mês a mês, do
//      mais recente para trás, até --meses ou até a Shopee recusar 2 seguidos.
//   3. Investimento por dia e cobertura: dias devolvidos × dias do mês.
//   4. Confiabilidade: a competência inteira × em duas metades (a soma dos
//      dias tem de bater) e uma 2ª leitura idêntica.
//   5. Recargas × repasse: payment.get_wallet_transaction_list na competência
//      (janelas de 15 dias), agrupado por tipo — mostra se a recarga de Ads
//      sai da carteira (fora do escrow dos pedidos) e evita contar duas vezes.
//   6. Repasse salvo (só PG, sem Shopee): nas últimas versões salvas da conta,
//      quanto do repasse das concluídas já é recarga de Ads, afiliados AMS,
//      proteção de frete e cada componente de frete (pedidos com valor ≠ 0).
//   Use --so-salvo para rodar só o item 6.
// Datas da Ads API no formato DD-MM-YYYY. Ausência de dado ≠ zero: cada mês
// registra se veio lista vazia, erro ou dias faltando.
const pool = require("../config/database");
const { readLiveConfig } = require("../services/shopee/shopeeLiveConfig");
const { createShopeeShopApi } = require("../services/shopee/fechamento/shopeeShopApi");
const { criarTokenProvider } = require("../services/shopee/fechamento/shopeeShopToken");
const repo = require("../services/shopee/fechamento/fechamentoShopeeApiRepository");
const { reproduzirCalculoSalvo } = require("../services/shopee/fechamento/fechamentoShopeeApiService");

function arg(nome, padrao) {
  const i = process.argv.indexOf(`--${nome}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : padrao;
}
const contaId = Number(arg("conta"));
const meses = Math.min(24, Math.max(1, Number(arg("meses", 13))));
const competenciaArg = arg("competencia", null);
const soSalvo = process.argv.includes("--so-salvo");
if (!Number.isInteger(contaId) || contaId <= 0) {
  console.error("Use --conta <id>");
  process.exit(2);
}

const dd = (d) => `${String(d.getUTCDate()).padStart(2, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${d.getUTCFullYear()}`;
const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const PESSOAIS = new Set(["buyer_name", "buyer_user_name", "buyer_username", "buyer_user_id"]);

function apiDo(app) {
  const cfg = readLiveConfig(app);
  if (!cfg.configured) return { erro: `app ${app} não configurado (${(cfg.faltando || []).join(",")})` };
  return { api: createShopeeShopApi({ config: cfg, tokenProvider: criarTokenProvider(contaId, { app, chaveCifra: cfg.chaveCifra, db: pool }) }) };
}

async function chamar(api, path, query) {
  const t0 = Date.now();
  try {
    const d = await api.call(path, { query });
    return { ok: true, ms: Date.now() - t0, resposta: d.response ?? d };
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, code: err.code || null, shopeeError: err.shopeeError || null, mensagem: String(err.message || "").slice(0, 200) };
  }
}

function diasDe(resposta) {
  if (Array.isArray(resposta)) return resposta;
  if (resposta && Array.isArray(resposta.list)) return resposta.list;
  if (resposta && Array.isArray(resposta.result_list)) return resposta.result_list;
  return [];
}

async function desempenho(api, ini, fim) {
  const r = await chamar(api, "/api/v2/ads/get_all_cpc_ads_daily_performance", { start_date: dd(ini), end_date: dd(fim) });
  if (!r.ok) return r;
  const brutos = diasDe(r.resposta);
  const dias = brutos.map((d) => ({ data: d.date, investimento: r2(Number(d.expense) || 0), gmv: r2(Number(d.broad_gmv) || 0), pedidos: Number(d.broad_order) || 0 }));
  return { ok: true, ms: r.ms, dias, campos: brutos[0] ? Object.keys(brutos[0]) : [], formato: Array.isArray(r.resposta) ? "array" : Object.keys(r.resposta || {}) };
}

const CAMPOS_REPASSE = ["Recarga de Ads no repasse", "Afiliados (AMS)", "Proteção de frete", "Frete real", "Frete pago pelo comprador", "Subsídio de frete Shopee", "Frete reverso", "Repasse usado"];

async function repasseSalvo() {
  const versoes = await repo.ultimaVersaoPorCompetencia(pool, { clienteContaId: contaId, limite: 13 });
  const out = [];
  for (const v of versoes) {
    const c = await repo.lerCalculo(pool, { id: v.id, clienteContaId: contaId });
    const lida = c && (await repo.lerExtracao(pool, { id: c.extracaoId, clienteContaId: contaId, competencia: c.competencia }));
    if (!lida) { out.push({ competencia: v.competencia, calculoId: v.id, erro: "extração não encontrada" }); continue; }
    const { resultado } = reproduzirCalculoSalvo(c, lida.snapshot);
    const conc = (resultado.orderRows || []).filter((p) => p["Classificação"] === "Concluída");
    const campos = {};
    for (const k of CAMPOS_REPASSE) {
      const vals = conc.map((p) => p[k]).filter((x) => x !== null && x !== undefined && Number.isFinite(Number(x)));
      campos[k] = { pedidosComCampo: vals.length, pedidosNaoZero: vals.filter((x) => Number(x) !== 0).length, soma: r2(vals.reduce((a, x) => a + Number(x), 0)) };
    }
    out.push({ competencia: v.competencia, calculoId: v.id, metodologia: c.versaoCalculo, concluidas: conc.length, campos });
  }
  return out;
}

async function main() {
  if (soSalvo) {
    console.log(JSON.stringify({ conta: contaId, repasseSalvo: await repasseSalvo() }, null, 2));
    return;
  }
  const saida = { conta: contaId, executadoEm: new Date().toISOString(), permissao: {}, meses: [], confiabilidade: null, carteira: null };
  saida.repasseSalvo = await repasseSalvo();
  const apis = { marketing: apiDo("marketing"), erp: apiDo("erp") };

  for (const app of ["marketing", "erp"]) {
    const a = apis[app];
    if (a.erro) { saida.permissao[app] = { ok: false, erro: a.erro }; continue; }
    const s = await chamar(a.api, "/api/v2/ads/get_total_balance", {});
    saida.permissao[app] = s.ok ? { ok: true, ms: s.ms, campos: Object.keys(s.resposta || {}) } : s;
  }
  const appAds = saida.permissao.marketing?.ok ? "marketing" : saida.permissao.erp?.ok ? "erp" : null;
  if (!appAds) {
    const m = saida.permissao.marketing || {};
    saida.conclusao = m.code === "PATH_NOT_ALLOWED"
      ? "módulo ads recusado no gateway: nada chegou à Shopee"
      : "nenhum grant alcança o módulo Ads (ver permissao.*.shopeeError)";
    console.log(JSON.stringify(saida, null, 2));
    return;
  }
  saida.appAds = appAds;
  const api = apis[appAds].api;

  // 2 + 3. Limite histórico e cobertura, mês a mês.
  const hoje = new Date();
  let recusasSeguidas = 0;
  for (let i = 0; i < meses && recusasSeguidas < 2; i += 1) {
    const ini = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - i, 1));
    const fimMes = new Date(Date.UTC(ini.getUTCFullYear(), ini.getUTCMonth() + 1, 0));
    const fim = fimMes > hoje ? new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate() - 1)) : fimMes;
    const mes = `${ini.getUTCFullYear()}-${String(ini.getUTCMonth() + 1).padStart(2, "0")}`;
    if (fim < ini) { saida.meses.push({ mes, ok: false, motivo: "mês corrente sem dia fechado" }); continue; }
    const r = await desempenho(api, ini, fim);
    if (!r.ok) {
      recusasSeguidas += 1;
      saida.meses.push({ mes, ok: false, ms: r.ms, code: r.code, shopeeError: r.shopeeError, mensagem: r.mensagem });
      continue;
    }
    recusasSeguidas = 0;
    saida.meses.push({
      mes, ok: true, ms: r.ms, diasEsperados: fim.getUTCDate(), diasDevolvidos: r.dias.length,
      diasComInvestimento: r.dias.filter((d) => d.investimento > 0).length,
      investimento: r2(r.dias.reduce((a, d) => a + d.investimento, 0)),
      gmvAds: r2(r.dias.reduce((a, d) => a + d.gmv, 0)),
      primeiroDia: r.dias[0]?.data || null, ultimoDia: r.dias[r.dias.length - 1]?.data || null,
      campos: r.campos, formato: r.formato,
      exemploDias: r.dias.slice(0, 3),
    });
  }

  // 4. Confiabilidade na competência (padrão: o mês completo mais recente).
  const alvo = competenciaArg || saida.meses.find((m) => m.ok && m.diasEsperados >= 28)?.mes;
  if (alvo) {
    const [y, mo] = alvo.split("-").map(Number);
    const ini = new Date(Date.UTC(y, mo - 1, 1));
    const fim = new Date(Date.UTC(y, mo, 0));
    const inteira = await desempenho(api, ini, fim);
    const a = await desempenho(api, ini, new Date(Date.UTC(y, mo - 1, 15)));
    const b = await desempenho(api, new Date(Date.UTC(y, mo - 1, 16)), fim);
    const repetida = await desempenho(api, ini, fim);
    const soma = (x) => (x.ok ? r2(x.dias.reduce((s, d) => s + d.investimento, 0)) : null);
    saida.confiabilidade = {
      competencia: alvo,
      inteira: soma(inteira), metade1: soma(a), metade2: soma(b), segundaLeitura: soma(repetida),
      somaMetadesConfere: inteira.ok && a.ok && b.ok ? Math.abs(soma(inteira) - soma(a) - soma(b)) < 0.01 : null,
      leiturasIguais: inteira.ok && repetida.ok ? JSON.stringify(inteira.dias) === JSON.stringify(repetida.dias) : null,
      diasDuplicados: inteira.ok ? inteira.dias.length - new Set(inteira.dias.map((d) => d.data)).size : null,
    };

    // 5. Carteira na competência (grant ERP; módulo payment já liberado).
    if (!apis.erp.erro) {
      const porTipo = {};
      let chamadas = 0;
      let erroCarteira = null;
      const t0 = Math.floor(ini.getTime() / 1000);
      const tFim = Math.floor(fim.getTime() / 1000) + 86399;
      for (let t = t0; t <= tFim && !erroCarteira; t += 15 * 86400) {
        const ate = Math.min(t + 15 * 86400 - 1, tFim);
        for (let page = 1; page <= 20; page += 1) {
          chamadas += 1;
          const w = await chamar(apis.erp.api, "/api/v2/payment/get_wallet_transaction_list", { page_no: page, page_size: 100, create_time_from: t, create_time_to: ate });
          if (!w.ok) { erroCarteira = { code: w.code, shopeeError: w.shopeeError, mensagem: w.mensagem }; break; }
          const lista = (w.resposta && w.resposta.transaction_list) || [];
          for (const tr of lista) {
            const k = `${tr.transaction_type || "?"}${tr.money_flow ? `/${tr.money_flow}` : ""}`;
            const g = (porTipo[k] ||= { n: 0, valor: 0, comPedido: 0, exemplos: [] });
            g.n += 1;
            g.valor = r2(g.valor + (Number(tr.amount) || 0));
            if (tr.order_sn) g.comPedido += 1;
            if (g.exemplos.length < 2) g.exemplos.push(Object.fromEntries(Object.entries(tr).filter(([c]) => !PESSOAIS.has(c) && c !== "order_sn" && c !== "refund_sn")));
          }
          if (!w.resposta || !w.resposta.more) break;
        }
      }
      saida.carteira = { competencia: alvo, chamadas, erro: erroCarteira, porTipo };
    }
  }

  const ok = saida.meses.filter((m) => m.ok && m.diasDevolvidos > 0);
  saida.conclusao = ok.length
    ? `investimento diário de ${ok[ok.length - 1].mes} a ${ok[0].mes} (${ok.length} mês(es) com dias devolvidos)`
    : "nenhum mês com dias devolvidos: ver erros por mês";
  console.log(JSON.stringify(saida, null, 2));
}

main()
  .catch((err) => {
    console.error("falha:", err.code || "", err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
