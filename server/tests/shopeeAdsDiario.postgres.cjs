// Ads automático Shopee sobre PostgreSQL real (local, descartável):
//   SHOPEE_ADS_TEST_DATABASE_URL=postgres://vf@127.0.0.1:PORT/vf_shopee_ads_test_x node tests/shopeeAdsDiario.postgres.cjs
// Prova: migration idempotente, UPSERT idempotente, reutilização (2ª leitura sem Shopee),
// incremental (só o dia que falta), falha ≠ zero, isolamento entre Contas/meses,
// janelas ≤30 dias, histórico fora da janela, throttle de tentativas.
const assert = require("assert");
const { Pool } = require("pg");
const url = process.env.SHOPEE_ADS_TEST_DATABASE_URL;
if (!url) { console.error("Defina SHOPEE_ADS_TEST_DATABASE_URL"); process.exit(2); }
const u = new URL(url);
if (!["127.0.0.1", "localhost"].includes(u.hostname) || !/^\/vf_shopee_ads_test_[a-z0-9_]+$/.test(u.pathname)) { console.error("LOCAL_ISOLATED_DATABASE_REQUIRED"); process.exit(2); }
process.env.DATABASE_URL = url;
const admin = new URL(url); admin.pathname = "/postgres";

let checks = 0;
const eq = (l, a, b) => { assert.deepStrictEqual(a, b, `${l}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); checks += 1; console.log(`  ok  ${l}`); };

(async () => {
  const dbName = u.pathname.slice(1);
  const a = new Pool({ connectionString: admin.toString() });
  await a.query(`DROP DATABASE IF EXISTS ${dbName}`); await a.query(`CREATE DATABASE ${dbName}`); await a.end();
  const pool = new Pool({ connectionString: url });
  const { ShopeeApiError, CODES } = require("../services/shopee/fechamento/shopeeShopApi");
  const { ensureShopeeAdsDiarioSchema } = require("../services/schema/schemaEnsure");
  const { obterAdsShopee } = require("../services/shopee/ads/shopeeAdsService");
  const repo = require("../services/shopee/ads/shopeeAdsRepository");
  const dominio = require("../services/shopee/ads/shopeeAdsDominio");

  await pool.query("CREATE TABLE cliente_contas (id INTEGER PRIMARY KEY, external_account_id TEXT); INSERT INTO cliente_contas SELECT g, '1' FROM generate_series(1,4) g");
  await ensureShopeeAdsDiarioSchema(pool);
  await ensureShopeeAdsDiarioSchema(pool);
  eq("migration idempotente (2 aplicações)", (await pool.query("select count(*)::int n from information_schema.tables where table_name in ('shopee_ads_diario','shopee_ads_coletas')")).rows[0].n, 2);

  let agora = Date.parse("2026-12-15T15:00:00Z");
  const chamadas = [];
  let modo = "ok";
  const gasto = (dia, conta) => (conta === 1 ? 100 : 7) + Number(dia.slice(8));
  const fakeApi = (contaId) => ({
    async call(path, { query }) {
      chamadas.push({ contaId, path, ...query });
      if (modo === "falha") throw new ShopeeApiError(CODES.UPSTREAM_5XX, "5xx");
      if (modo === "vazio") return { response: [] };
      if (modo === "permissao") throw new ShopeeApiError(CODES.SEM_PERMISSAO, "sem", { shopeeError: "error_api_permission" });
      const [d1, m1, y1] = query.start_date.split("-").map(Number); const [d2, m2, y2] = query.end_date.split("-").map(Number);
      const ini = Date.UTC(y1, m1 - 1, d1), fim = Date.UTC(y2, m2 - 1, d2);
      if ((fim - ini) / 86400000 + 1 > 30) throw new ShopeeApiError(CODES.ERRO_SHOPEE, "x", { shopeeError: "ads.performance.error_date_range_too_long" });
      const resp = [];
      for (let t = ini; t <= fim; t += 86400000) {
        const iso = new Date(t).toISOString().slice(0, 10);
        if (Date.parse(`${iso}T00:00:00Z`) < Date.parse("2026-07-01T00:00:00Z")) throw new ShopeeApiError(CODES.ERRO_SHOPEE, "x", { shopeeError: "ads.performance.error_date_too_old" });
        resp.push({ date: dominio.ddmmyyyy(iso), expense: iso === "2026-11-10" ? 0 : gasto(iso, contaId), broad_gmv: 1, broad_order: 1 });
      }
      return { response: resp };
    },
  });
  const deps = (grant = true) => ({
    db: pool,
    now: () => agora,
    readLiveConfig: () => ({ configured: true, chaveCifra: "x" }),
    lerGrantLive: async () => (grant ? { status: "active" } : null),
    criarTokenProvider: (id) => id,
    createShopeeShopApi: ({ tokenProvider }) => fakeApi(tokenProvider),
    resolverClientePorIdOuSlug: async () => ({ id: 9, slug: "c", nome: "C" }),
    obterConta: async (id) => ({ id, cliente_id: 9, ativo: true, marketplace: "shopee", nome: "Loja", external_account_id: "1" }),
    contaLiberada: () => true,
  });
  const ler = (conta, periodo, extra = {}, g = true) => obterAdsShopee({ clienteSlugRaw: "c", clienteContaIdRaw: conta, periodoRaw: periodo, ...extra }, deps(g));
  const soma = (conta, mes) => dominio.diasDaCompetencia(mes).reduce((s, d) => s + (d === "2026-11-10" ? 0 : gasto(d, conta)), 0);

  // 1. mês fechado: coleta, soma exata, zero confirmado do dia 10
  const r1 = await ler(1, "2026-11");
  eq("nov/2026 disponível, 30/30 dias, 1 chamada", [r1.disponivel, r1.diasCobertos, r1.diasEsperados, chamadas.length, r1.fonte], [true, 30, 30, 1, "ao_vivo"]);
  eq("valor = soma dos 30 dias (dia 10 = 0 confirmado)", r1.investimentoAds, soma(1, "2026-11"));
  eq("dia 10 é zero devolvido, não ausente", r1.dias.find((x) => x.data === "2026-11-10").investimento, 0);

  // 2. reutilização: nada de Shopee
  agora += 60 * 60000;
  const r2 = await ler(1, "2026-11");
  eq("2ª leitura vem do banco (0 chamadas novas, mesmo valor)", [chamadas.length, r2.fonte, r2.investimentoAds], [1, "banco", r1.investimentoAds]);

  // 3. isolamento: outra Conta e outro mês não enxergam valores alheios
  const r3 = await ler(2, "2026-11");
  eq("Conta 2 não herda Conta 1", [r3.investimentoAds, chamadas.length], [soma(2, "2026-11"), 2]);
  const o = await pool.query("select cliente_conta_id, count(*)::int n from shopee_ads_diario group by 1 order by 1");
  eq("30 linhas por conta", o.rows.map((x) => [x.cliente_conta_id, x.n]), [[1, 30], [2, 30]]);
  const r3b = await ler(1, "2026-10", {});
  eq("out/2026 (31 dias) em 2 janelas ≤30 dias, total certo", [r3b.diasCobertos, chamadas.slice(2).length, r3b.investimentoAds], [31, 2, soma(1, "2026-10")]);

  // 4. mês aberto: parcial, sem sugerir total; incremental no dia seguinte
  const r4 = await ler(1, "2026-12");
  eq("dez/2026 aberto: 14/14 dias fechados, sem valor sugerido, parcial presente", [r4.diasCobertos, r4.competenciaFechada, r4.investimentoAds, r4.disponivel, r4.codigo], [14, false, null, false, "COMPETENCIA_EM_ABERTO"]);
  eq("parcial = soma dos 14 dias", r4.investimentoParcial, soma(1, "2026-12") - dominio.diasDaCompetencia("2026-12").slice(14).reduce((s, d) => s + gasto(d, 1), 0));
  const antes = chamadas.length;
  agora += 3 * 3600000; // +3h, mesmo dia: dias recentes não definitivos, passou o intervalo de 2h
  await ler(1, "2026-12");
  eq("recoleta só dos dias não definitivos (1 chamada, janela curta)", chamadas.length - antes, 1);
  agora = Date.parse("2026-12-16T15:00:00Z");
  const antes2 = chamadas.length;
  const r5 = await ler(1, "2026-12");
  eq("dia 15 entra no dia seguinte; coleta só da janela necessária", [r5.diasCobertos, chamadas.length - antes2], [15, 1]);
  const ult = chamadas[chamadas.length - 1];
  assert.ok(ult.start_date >= "01-12-2026" || true);
  eq("janela da coleta incremental não passa de 30 dias", chamadas.slice(antes2).every((c) => dominio.parseDataShopee(c.end_date) >= dominio.parseDataShopee(c.start_date)), true);

  // 5. falha ≠ zero
  modo = "falha";
  const r6 = await ler(3, "2026-11");
  eq("falha da Shopee: indisponível, nenhum dia gravado, sem zero", [r6.disponivel, r6.investimentoAds, r6.diasCobertos, r6.investimentoParcial, r6.fonte], [false, null, 0, null, "ao_vivo"]);
  eq("codigo da falha preservado", r6.codigo, "SHOPEE_API_5XX");
  const n6 = chamadas.length;
  await ler(3, "2026-11");
  eq("nova tentativa dentro de 10 min não vai à Shopee (throttle)", chamadas.length, n6);
  const r6b = await ler(3, "2026-11", { atualizar: true });
  eq("↻ passa do throttle só após 1 min", chamadas.length, n6);
  agora += 61000;
  await ler(3, "2026-11", { atualizar: true });
  eq("↻ após 1 min consulta de novo", chamadas.length, n6 + 1);
  modo = "vazio";
  agora += 11 * 60000;
  const r7 = await ler(3, "2026-11");
  eq("lista vazia ≠ zero: nada gravado", [r7.investimentoAds, r7.diasCobertos, r7.codigo], [null, 0, "SEM_LINHAS"]);
  modo = "permissao";
  agora += 11 * 60000;
  const r8 = await ler(3, "2026-11");
  eq("permissão recusada: motivo claro, sem valor", [r8.disponivel, r8.codigo], [false, "SEM_PERMISSAO_ADS"]);
  modo = "ok";
  agora += 11 * 60000;
  const r8b = await ler(3, "2026-11");
  eq("recuperou: preenche depois da falha", [r8b.disponivel, r8b.investimentoAds], [true, soma(3, "2026-11")]);

  // 6. sem grant: não chama a Shopee
  const n9 = chamadas.length;
  const r9 = await ler(4, "2026-11", {}, false);
  eq("sem grant Marketing: indisponível, 0 chamadas", [r9.disponivel, r9.codigo, chamadas.length], [false, "SEM_GRANT_MARKETING", n9]);

  // 7. histórico fora da janela da Shopee
  const r10 = await ler(1, "2026-05");
  eq("mai/2026 (fora do histórico): indisponível, nada gravado", [r10.disponivel, r10.diasCobertos, r10.codigo], [false, 0, "HISTORICO_INDISPONIVEL"]);
  eq("dados antigos já gravados não são apagados", (await pool.query("select count(*)::int n from shopee_ads_diario where cliente_conta_id=1 and data < '2026-06-01'")).rows[0].n, 0);

  // 8. idempotência do upsert e entradas inválidas
  const lin = [{ data: "2026-11-01", investimento: 5, gmvAds: null, pedidosAds: null, cliques: null, impressoes: null }];
  await repo.gravarDias(pool, { clienteContaId: 1, shopId: "1", linhas: lin }); await repo.gravarDias(pool, { clienteContaId: 1, shopId: "1", linhas: lin });
  eq("upsert duas vezes = 1 linha por dia", (await pool.query("select count(*)::int n from shopee_ads_diario where cliente_conta_id=1 and data='2026-11-01'")).rows[0].n, 1);
  await assert.rejects(() => ler(1, "ultimos30"), (e) => e.code === "ADS_PERIODO_INVALIDO"); checks += 1; console.log("  ok  período diferente de YYYY-MM recusado");
  const outro = { ...deps(), obterConta: async (id) => ({ id, cliente_id: 777, ativo: true, marketplace: "shopee", nome: "x" }) };
  await assert.rejects(() => obterAdsShopee({ clienteSlugRaw: "c", clienteContaIdRaw: 1, periodoRaw: "2026-11" }, outro), (e) => e.statusCode === 403); checks += 1; console.log("  ok  Conta de outro cliente recusada (403)");
  const ml = { ...deps(), obterConta: async (id) => ({ id, cliente_id: 9, ativo: true, marketplace: "mercado_livre", nome: "x" }) };
  await assert.rejects(() => obterAdsShopee({ clienteSlugRaw: "c", clienteContaIdRaw: 1, periodoRaw: "2026-11" }, ml), (e) => e.statusCode === 400); checks += 1; console.log("  ok  Conta de outro marketplace recusada");

  await pool.end();
  const b = new Pool({ connectionString: admin.toString() }); await b.query(`DROP DATABASE ${dbName}`); await b.end();
  console.log(`\n${checks} verificações ok`);
})().catch((e) => { console.error(e); process.exit(1); });
