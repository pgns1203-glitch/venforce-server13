// Isolamento por LOJA dos dados Shopee gravados, contra PostgreSQL real local:
//   SHOPEE_ISOLAMENTO_TEST_DATABASE_URL=postgres://vf@127.0.0.1:PORTA/vf_shopee_isolamento_test_1 \
//   node tests/shopeeIsolamentoLoja.postgres.cjs
// Prova: extração, cálculo, cenário e Ads só são servidos se a loja em que
// foram lidos for a loja ATUAL da Conta; token de outra loja não faz chamada;
// Ads antigo só ganha loja quando a procedência é comprovada.
// Cria e apaga o próprio database. Nenhuma chamada externa.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");
const url = process.env.SHOPEE_ISOLAMENTO_TEST_DATABASE_URL;
if (!url) { console.error("Defina SHOPEE_ISOLAMENTO_TEST_DATABASE_URL"); process.exit(2); }
const u = new URL(url);
if (!["127.0.0.1", "localhost"].includes(u.hostname) || !/^\/vf_shopee_isolamento_test_[a-z0-9_]+$/.test(u.pathname)) { console.error("LOCAL_ISOLATED_DATABASE_REQUIRED"); process.exit(2); }
process.env.DATABASE_URL = "postgres://127.0.0.1:1/nunca";
process.env.VF_SCHEMA_QUIET = "1";

const { cifrar } = require("../services/shopee/shopeeTokenCrypto");
const { criarTokenProvider, lerGrantLive } = require("../services/shopee/fechamento/shopeeShopToken");
const svc = require("../services/shopee/fechamento/fechamentoShopeeApiService");
const repo = require("../services/shopee/fechamento/fechamentoShopeeApiRepository");
const cenarios = require("../services/shopee/fechamento/cenariosShopeeRepository");
const { obterAdsShopee } = require("../services/shopee/ads/shopeeAdsService");
const adsRepo = require("../services/shopee/ads/shopeeAdsRepository");
const dominio = require("../services/shopee/ads/shopeeAdsDominio");
const schema = require("../services/schema/schemaEnsure");

const CHAVE = crypto.randomBytes(32);
const LOJA_A = 900000001, LOJA_B = 900000002, CTRL = 900000003;
const testes = [];
const t = (n, f) => testes.push([n, f]);
const sql = (f) => fs.readFileSync(path.join(__dirname, "..", "sql", "migrations", f), "utf8");

(async () => {
  const adminUrl = new URL(url); adminUrl.pathname = "/postgres";
  const admin = new Pool({ connectionString: adminUrl.toString(), max: 1 });
  const db = u.pathname.slice(1);
  await admin.query(`DROP DATABASE IF EXISTS "${db}"`); await admin.query(`CREATE DATABASE "${db}"`);
  const pool = new Pool({ connectionString: url, max: 6 });
  const q = async (s, p) => (await pool.query(s, p)).rows;
  await pool.query(`CREATE TABLE users (id SERIAL PRIMARY KEY, nome TEXT);
    CREATE TABLE clientes (id INTEGER PRIMARY KEY, slug TEXT, nome TEXT, ativo BOOLEAN DEFAULT true);
    CREATE TABLE cliente_contas (id INTEGER PRIMARY KEY, cliente_id INTEGER REFERENCES clientes(id), nome TEXT, marketplace TEXT, ativo BOOLEAN DEFAULT true, external_account_id TEXT);`);
  await pool.query(sql("20261029_shopee_grants.sql")); await pool.query(sql("20261106_shopee_grants_refresh.sql"));
  // Ads como está em produção hoje: tabela sem loja, linhas já gravadas.
  await pool.query(sql("20261216_shopee_ads_diario.sql"));
  await schema.ensureShopeeFechamentoApiSchema(pool); await schema.ensureEntregasClienteSchema(pool); await schema.ensureFinanceiroCenariosRevisoesSchema(pool);

  async function grant(conta, app, loja, autorizado = "NOW() - INTERVAL '4 days'") {
    const c = (tipo) => cifrar(`${tipo}-ficticio`, { ambiente: "live", app, shopId: loja, tipo }, CHAVE);
    await pool.query(`INSERT INTO shopee_grants (cliente_conta_id, ambiente, app, shop_id, access_token_enc, refresh_token_enc, access_token_expires_at, authorized_at)
      VALUES ($1,'live',$2,$3,$4,$5,'2027-06-01',${autorizado})`, [conta, app, loja, c("access"), c("refresh")]);
  }
  const mudarLoja = (conta, loja) => pool.query("UPDATE cliente_contas SET external_account_id=$2 WHERE id=$1", [conta, loja === null ? null : String(loja)]);
  async function semear() {
    await pool.query("TRUNCATE clientes, users, shopee_grants, shopee_ads_diario, shopee_ads_coletas, shopee_fechamento_extracoes RESTART IDENTITY CASCADE");
    await pool.query(`INSERT INTO clientes (id,slug,nome) VALUES (8101,'cliente-a','Cliente A'),(8102,'cliente-b','Cliente B'),(8103,'ctrl','Controle')`);
    await pool.query(`INSERT INTO cliente_contas (id,cliente_id,nome,marketplace,external_account_id) VALUES
      (9101,8101,'S','shopee','${LOJA_A}'),(9102,8102,'S','shopee',NULL),(9100,8103,'S','shopee','${CTRL}')`);
    for (const [c, l] of [[9101, LOJA_A], [9100, CTRL]]) for (const a of ["erp", "marketing"]) await grant(c, a, l);
  }
  const snap = (conta) => ({ versao: 1, competencia: "2026-11", app: "erp", extraidoEm: "2026-12-01T12:00:00.000Z", conta: { id: conta }, liberacoes: null,
    cobertura: { pedidosListados: 0, pedidosNoSnapshot: 0, comDetalhe: 0, comEscrow: 0, pedidosComErro: [] }, erros: [], avisos: [], pedidos: [] });
  const extracaoDe = (conta, loja) => repo.gravarExtracao(pool, { clienteContaId: conta, competencia: "2026-11", app: "erp", shopId: String(loja), snapshot: snap(conta) });
  const calculoDe = (conta, extracaoId) => repo.gravarCalculo(pool, { extracaoId, clienteContaId: conta, competencia: "2026-11", versaoCalculo: "x", base: null, costRows: null, ajustes: {}, resumo: {}, resultadoSha256: "a".repeat(64) });
  const cenarioDe = (conta, calculoId) => cenarios.gravarCenario(pool, { calculoId, clienteContaId: conta, competencia: "2026-11", nome: "c", parametros: {}, versaoSimulador: "1", metodologia: "x", resumo: {}, resultadoSha256: "b".repeat(64) });
  const chamadas = [];
  let modoAds = null;
  const deps = () => ({
    db: pool, now: () => Date.parse("2026-12-21T15:00:00Z"),
    resolverClientePorIdOuSlug: async ({ clienteSlug }) => (await q("SELECT * FROM clientes WHERE slug=$1", [clienteSlug]))[0],
    obterConta: async (id) => (await q("SELECT * FROM cliente_contas WHERE id=$1", [id]))[0],
    contaLiberada: () => true, readLiveConfig: () => ({ configured: true, faltando: [], chaveCifra: CHAVE }),
    lerGrantLive, criarTokenProvider,
    buildCostRowsFromBase: async () => { throw Object.assign(new Error("sem base"), { code: "BASE_NAO_RESOLVIDA" }); },
    createShopeeShopApi: ({ tokenProvider }) => ({ async call(p, { query }) {
      const tk = await tokenProvider(); chamadas.push({ p, loja: tk.shopId });
      if (modoAds) await modoAds();
      const [d1, m1, y1] = query.start_date.split("-"), [d2, m2, y2] = query.end_date.split("-");
      const out = [];
      for (let x = Date.UTC(y1, m1 - 1, d1); x <= Date.UTC(y2, m2 - 1, d2); x += 86400000) out.push({ date: dominio.ddmmyyyy(new Date(x).toISOString().slice(0, 10)), expense: 1 });
      return { response: out };
    } }),
    extrair: async ({ api, conta }) => { await api.call("/x", { query: { start_date: "01-11-2026", end_date: "01-11-2026" } }); return snap(conta.id); },
  });
  const P = (slug, conta) => ({ clienteSlugRaw: slug, clienteContaIdRaw: conta, periodoRaw: "2026-11" });
  const falha = async (p, code) => { const e = await p.then(() => null, (x) => x); assert.ok(e, `esperava ${code}`); assert.strictEqual(e.code, code, e.message); return e; };
  const ads = (slug, conta, mes = "2026-11") => obterAdsShopee({ clienteSlugRaw: slug, clienteContaIdRaw: conta, periodoRaw: mes }, deps());

  t("extração de outra loja não é servida: status, reprocessar, por id, cálculo, versões e cenários", async () => {
    const x = await extracaoDe(9101, LOJA_A), c = await calculoDe(9101, x.id), z = await cenarioDe(9101, c.id);
    assert.strictEqual((await repo.ultimaExtracao(pool, { clienteContaId: 9101, competencia: "2026-11" })).id, x.id, "antes: servida");
    for (const loja of [null, LOJA_B]) {
      await mudarLoja(9101, loja);
      assert.strictEqual((await svc.obterStatusFechamentoShopeeApi(P("cliente-a", 9101), deps())).ultimaExtracao, null);
      await falha(svc.gerarFechamentoShopeeApi({ ...P("cliente-a", 9101), origem: "salva" }, deps()), "SEM_EXTRACAO_SALVA");
      await falha(svc.gerarFechamentoShopeeApi({ ...P("cliente-a", 9101), origem: "salva", extracaoIdRaw: x.id }, deps()), "SEM_EXTRACAO_SALVA");
      await falha(svc.salvarFechamentoShopeeApi({ ...P("cliente-a", 9101), extracaoIdRaw: x.id, resultadoSha256Raw: "a".repeat(64) }, deps()), "SEM_EXTRACAO_SALVA");
      await falha(svc.obterCalculoShopeeApi({ ...P("cliente-a", 9101), calculoIdRaw: c.id, incluirExcel: true }, deps()), "CALCULO_NAO_ENCONTRADO");
      assert.deepStrictEqual((await svc.listarVersoesShopeeApi(P("cliente-a", 9101), deps())).versoes, []);
      assert.deepStrictEqual(await repo.ultimaVersaoPorCompetencia(pool, { clienteContaId: 9101 }), []);
      assert.strictEqual(await cenarios.lerCenario(pool, { id: z.id, clienteContaId: 9101 }), null);
      assert.deepStrictEqual(await cenarios.listarCenarios(pool, { clienteContaId: 9101, competencia: "2026-11" }), []);
    }
    await falha(svc.gerarFechamentoShopeeApi({ ...P("cliente-b", 9102), origem: "salva", extracaoIdRaw: x.id }, deps()), "SEM_EXTRACAO_SALVA");
    assert.strictEqual((await q("SELECT 1 FROM shopee_fechamento_extracoes")).length, 1, "a evidência continua gravada");
  });

  t("extração antiga de outra loja não esconde a mais recente da loja certa; conta legítima continua igual", async () => {
    await mudarLoja(9101, LOJA_B);
    const certa = await extracaoDe(9101, LOJA_B); await extracaoDe(9101, LOJA_A);
    assert.strictEqual((await repo.ultimaExtracao(pool, { clienteContaId: 9101, competencia: "2026-11" })).id, certa.id);
    const x = await extracaoDe(9100, CTRL), c = await calculoDe(9100, x.id), z = await cenarioDe(9100, c.id);
    assert.strictEqual((await repo.lerExtracao(pool, { id: x.id, clienteContaId: 9100, competencia: "2026-11" })).meta.id, x.id);
    assert.strictEqual((await repo.lerCalculo(pool, { id: c.id, clienteContaId: 9100 })).id, c.id);
    assert.strictEqual((await repo.listarCalculos(pool, { clienteContaId: 9100, competencia: "2026-11" })).length, 1);
    assert.strictEqual((await cenarios.lerCenario(pool, { id: z.id, clienteContaId: 9100 })).id, z.id);
    assert.strictEqual((await svc.gerarFechamentoShopeeApi({ ...P("ctrl", 9100), origem: "salva" }, deps())).extracao.id, x.id);
  });

  t("token de loja diferente da loja da conta: nenhuma chamada à Shopee e nada gravado (extração e Ads)", async () => {
    await schema.ensureShopeeAdsDiarioSchema(pool);
    for (const loja of [null, LOJA_B]) {
      await mudarLoja(9101, loja); chamadas.length = 0;
      await falha(svc.gerarFechamentoShopeeApi({ ...P("cliente-a", 9101), origem: "shopee" }, deps()), "SHOPEE_API_TOKEN_INVALIDO");
      const r = await ads("cliente-a", 9101);
      assert.strictEqual(r.disponivel, false); assert.strictEqual(r.codigo, "GRANT_MARKETING_INVALIDO");
      assert.strictEqual(chamadas.length, 0);
      await pool.query("DELETE FROM shopee_ads_coletas");
    }
    assert.strictEqual((await q("SELECT 1 FROM shopee_fechamento_extracoes UNION ALL SELECT 1 FROM shopee_ads_diario")).length, 0);
    const ok = await svc.gerarFechamentoShopeeApi({ ...P("ctrl", 9100), origem: "shopee" }, deps());
    assert.strictEqual(ok.extracao.shopId, String(CTRL)); assert.deepStrictEqual(chamadas.map((c) => c.loja), [CTRL]);
  });

  t("migration do Ads: só rotula linha com procedência comprovada; é idempotente e não muda valores", async () => {
    await pool.query("ALTER TABLE shopee_ads_diario DROP COLUMN IF EXISTS shop_id");
    const ins = (c, d, em) => pool.query(`INSERT INTO shopee_ads_diario (cliente_conta_id,data,investimento,coletado_em) VALUES ($1,$2,7.77,${em})`, [c, d]);
    await ins(9101, "2026-11-01", "NOW()"); await ins(9100, "2026-11-01", "NOW()");
    await ins(9100, "2026-11-02", "NOW() - INTERVAL '9 days'"); // antes do grant atual: loja desconhecida
    await ins(9102, "2026-11-01", "NOW()"); // sem grant
    const m = sql("20261221_shopee_ads_diario_loja.sql");
    await pool.query(m);
    const ler = () => q("SELECT cliente_conta_id c, data::text d, shop_id s, investimento::text i FROM shopee_ads_diario ORDER BY 1,2");
    const r = await ler();
    assert.deepStrictEqual(r.map((x) => [x.c, x.d, x.s]), [[9100, "2026-11-01", String(CTRL)], [9100, "2026-11-02", null], [9101, "2026-11-01", String(LOJA_A)], [9102, "2026-11-01", null]]);
    assert.ok(r.every((x) => x.i === "7.77"));
    // Depois da troca de loja, reaplicar não rotula o antigo com a loja nova.
    await pool.query("DELETE FROM shopee_grants WHERE cliente_conta_id=9101"); await mudarLoja(9101, LOJA_B); await grant(9101, "marketing", LOJA_B, "NOW()");
    await pool.query("UPDATE shopee_ads_diario SET shop_id=NULL WHERE cliente_conta_id=9101"); await pool.query("UPDATE shopee_ads_diario SET coletado_em=NOW()-INTERVAL '1 hour' WHERE cliente_conta_id=9101");
    await pool.query(m);
    assert.strictEqual((await ler()).find((x) => x.c === 9101).s, null);
  });

  t("Ads da loja errada não entra em fechamento novo: conta corrigida recoleta da loja certa", async () => {
    await schema.ensureShopeeAdsDiarioSchema(pool);
    const linhas = dominio.diasDaCompetencia("2026-11").map((d) => ({ data: d, investimento: 100 }));
    await adsRepo.gravarDias(pool, { clienteContaId: 9101, shopId: LOJA_A, linhas, em: "2026-12-17T14:16:35Z" });
    await adsRepo.gravarDias(pool, { clienteContaId: 9100, shopId: CTRL, linhas, em: "2026-12-17T14:16:35Z" });
    chamadas.length = 0;
    assert.strictEqual((await ads("ctrl", 9100)).investimentoAds, 3000); assert.strictEqual(chamadas.length, 0, "conta legítima não recoleta");
    await pool.query("DELETE FROM shopee_grants WHERE cliente_conta_id=9101"); await mudarLoja(9101, null);
    const sem = await ads("cliente-a", 9101);
    assert.strictEqual(sem.investimentoAds, null); assert.strictEqual(sem.diasCobertos, 0); assert.strictEqual(sem.codigo, "SEM_GRANT_MARKETING");
    await pool.query("DELETE FROM shopee_ads_coletas");
    await mudarLoja(9101, LOJA_B); await grant(9101, "marketing", LOJA_B, "NOW()");
    const r = await ads("cliente-a", 9101);
    assert.strictEqual(r.investimentoAds, 30); assert.deepStrictEqual([...new Set(chamadas.map((c) => c.loja))], [LOJA_B]);
  });

  t("coleta em voo que termina depois da troca de loja grava a loja de onde leu e não é servida", async () => {
    await schema.ensureShopeeAdsDiarioSchema(pool);
    modoAds = () => mudarLoja(9101, null);
    try {
      const r = await ads("cliente-a", 9101);
      assert.strictEqual(r.investimentoAds, null); assert.strictEqual(r.diasCobertos, 0);
      assert.deepStrictEqual((await q("SELECT DISTINCT shop_id s FROM shopee_ads_diario WHERE cliente_conta_id=9101")).map((x) => x.s), [String(LOJA_A)]);
      await mudarLoja(9101, LOJA_A); await pool.query("TRUNCATE shopee_ads_diario, shopee_ads_coletas");
      const e = svc.gerarFechamentoShopeeApi({ ...P("cliente-a", 9101), origem: "shopee" }, deps()); await e;
      assert.strictEqual((await q("SELECT shop_id s FROM shopee_fechamento_extracoes WHERE cliente_conta_id=9101"))[0].s, String(LOJA_A));
      await falha(svc.gerarFechamentoShopeeApi({ ...P("cliente-a", 9101), origem: "salva" }, deps()), "SEM_EXTRACAO_SALVA");
    } finally { modoAds = null; }
  });

  let falhas = 0;
  try {
    for (const [n, f] of testes) {
      try { await semear(); await f(); console.log(`  ✓ ${n}`); } catch (e) { falhas += 1; console.log(`  ✗ ${n}\n    ${e.stack.split("\n").slice(0, 6).join("\n    ")}`); }
    }
  } finally { await pool.end(); await admin.query(`DROP DATABASE IF EXISTS "${db}"`); await admin.end(); }
  console.log(`${testes.length - falhas}/${testes.length} testes passaram`);
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
