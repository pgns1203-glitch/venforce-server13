// Conflitos de loja na autorização Shopee, contra PostgreSQL real local:
//   SHOPEE_CONFLITOS_TEST_DATABASE_URL=postgres://vf@127.0.0.1:PORTA/vf_shopee_conflitos_test_1 \
//   node tests/shopeeAutorizacaoConflitos.postgres.cjs
// Prova: diagnóstico interno estruturado (sem segredo), nada de outro cliente
// na página do lojista, travas de identidade intactas e loja esperada
// obrigatória nas contas que passaram por correção de vínculo.
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const url = process.env.SHOPEE_CONFLITOS_TEST_DATABASE_URL;
if (!url) { console.error("Defina SHOPEE_CONFLITOS_TEST_DATABASE_URL"); process.exit(2); }
const u = new URL(url);
if (!["127.0.0.1", "localhost"].includes(u.hostname) || !/^\/vf_shopee_conflitos_test_[a-z0-9_]+$/.test(u.pathname)) { console.error("LOCAL_ISOLATED_DATABASE_REQUIRED"); process.exit(2); }
process.env.DATABASE_URL = "postgres://127.0.0.1:1/nunca";

const G = require("../services/shopee/shopeeGrantService");
const J = require("../services/shopee/shopeeAutorizacaoJornada");
const { readLiveConfig } = require("../services/shopee/shopeeLiveConfig");
const { createShopeeJornadaController } = require("../controllers/shopeeJornadaController");
const { createShopeeController } = require("../controllers/shopeeController");
const { createStateStore } = require("../services/shopee/shopeeOAuthState");

const ENV = { SHOPEE_LIVE_REDIRECT_URL: "https://api.example.com/shopee/callback", SHOPEE_LIVE_API_ORIGIN: "https://partner.shopeemobile.com",
  SHOPEE_TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString("hex"), SHOPEE_LIVE_TRANSPORT: "gateway", SHOPEE_GATEWAY_URL: "https://gw.example.com",
  SHOPEE_GATEWAY_SECRET: "segredo-de-gateway-falso-conflitos-0123456789abcdef", SHOPEE_JORNADA_ENABLED: "true" };
["MARKETING", "ERP", "PRODUTO"].forEach((a, i) => { ENV[`SHOPEE_LIVE_${a}_PARTNER_ID`] = String(2000001 + i); ENV[`SHOPEE_LIVE_${a}_PARTNER_KEY`] = `fake-key-${a}-conflitos`; });
const readLive = (a) => readLiveConfig(a, ENV);
const mudo = { log() {}, warn() {}, error() {} };
const noop = async () => {};
const ACAO = "shopee.autorizacao.conflito";
const testes = [];
const t = (n, f) => testes.push([n, f]);

(async () => {
  const adminUrl = new URL(url); adminUrl.pathname = "/postgres";
  const admin = new Pool({ connectionString: adminUrl.toString(), max: 1 });
  const dbn = u.pathname.slice(1);
  await admin.query(`DROP DATABASE IF EXISTS "${dbn}"`); await admin.query(`CREATE DATABASE "${dbn}"`);
  const pool = new Pool({ connectionString: url, max: 6 });
  const q = async (s, p) => (await pool.query(s, p)).rows;
  await pool.query(`CREATE TABLE clientes (id INTEGER PRIMARY KEY, nome TEXT, ativo BOOLEAN DEFAULT true);
    CREATE TABLE cliente_contas (id INTEGER PRIMARY KEY, cliente_id INTEGER REFERENCES clientes(id), marketplace TEXT, nome TEXT, external_account_id TEXT, ativo BOOLEAN DEFAULT true, updated_at TIMESTAMP);`);
  for (const f of ["20261029_shopee_grants.sql", "20261106_shopee_grants_refresh.sql", "20261210_shopee_autorizacao_jornadas.sql"]) await pool.query(fs.readFileSync(path.join(__dirname, "..", "sql", "migrations", f), "utf8"));
  const LOG = `CREATE TABLE IF NOT EXISTS activity_logs (id SERIAL PRIMARY KEY, user_id INTEGER, user_email TEXT, user_nome TEXT, acao TEXT, detalhes JSONB, ip TEXT, status TEXT, created_at TIMESTAMP DEFAULT NOW())`;

  const trocas = [];
  const exchange = async (c, a) => { trocas.push([c.app, a.shopId]); return { accessToken: "AT-secreto", refreshToken: "RT-secreto", expireIn: 14400 }; };
  const opts = { db: pool, ensureSchema: noop };
  const grants = { ...G, validarContaShopee: (id) => G.validarContaShopee(id, pool), statusGrantsLive: (a) => G.statusGrantsLive(a, opts), salvarGrantLive: (a) => G.salvarGrantLive(a, opts) };
  const repo = J.createJornadaRepository({ db: pool, ensureSchema: noop });
  const jctl = createShopeeJornadaController({ repo, grants, readLive, env: ENV, logger: mudo, exchange });
  const store = createStateStore();
  const ictl = createShopeeController({ stateStore: store, readLive, grants, exchange, logger: mudo, identidade: repo });
  const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, set() { return this; }, setHeader() {}, type() { return this; }, send(b) { this.body = b; return this; }, json(b) { this.body = b; return this; } });
  const chama = async (c, fn, { body = {}, query = {} } = {}) => { const r = res(); await c[fn]({ body, query, user: { id: 7 }, headers: {}, socket: {} }, r); return r; };
  const gerar = (conta, extra = {}) => chama(jctl, "gerarAdminController", { body: { clienteContaId: conta, ...extra } });
  let ultimoState = null, ultimoToken = null;
  async function etapa(link, loja, code = "code-secreto") {
    ultimoToken = link.split("#t=")[1];
    const c = await chama(jctl, "continuarPublicoController", { body: { token: ultimoToken, confirmarLoja: true } });
    assert.strictEqual(c.statusCode, 200, JSON.stringify(c.body));
    ultimoState = new URL(new URL(c.body.url).searchParams.get("redirect")).searchParams.get("state");
    const r = res(); await jctl.callbackJornada({ headers: {}, socket: {} }, r, { state: ultimoState, code, shopIdRaw: String(loja) }); return r;
  }
  async function individual(conta, loja) {
    const g = await chama(ictl, "iniciarAutorizacaoLiveController", { body: { clienteContaId: conta, app: "erp" } });
    if (g.statusCode !== 200) return g;
    const state = new URL(new URL(g.body.url).searchParams.get("redirect")).searchParams.get("state");
    return chama(ictl, "callbackShopeeController", { query: { state, code: "code-secreto", shop_id: String(loja) } });
  }
  const conflitos = () => q("SELECT detalhes d, status s, user_id FROM activity_logs WHERE acao=$1 ORDER BY id", [ACAO]);
  const semSegredo = (txt) => { for (const s of ["AT-secreto", "RT-secreto", "code-secreto", ultimoState, ultimoToken, "fake-key"]) if (s) assert.ok(!txt.includes(s), `vazou ${s}`); };
  // Texto visível + valores do link do botão (timestamp e assinatura são ruído).
  const paginaLimpa = (r) => {
    const texto = r.body.replace(/<(style|script)[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " ");
    const links = [...r.body.matchAll(/href="([^"]+)"/g)].flatMap((m) => [...new URL(m[1].replace(/&amp;/g, "&")).searchParams].filter(([k]) => !["timestamp", "sign"].includes(k)).map(([, v]) => v.replace(/state=[^&]+/, "")));
    for (const s of ["Cliente Secreto", "Loja Secreta", "5001", "5003", "#3", "conta 3"]) assert.ok(![texto, ...links].some((x) => x.includes(s)), `página do lojista revela ${s}`);
  };
  async function semear() {
    await pool.query(LOG); await pool.query("TRUNCATE clientes, shopee_grants, shopee_autorizacao_jornadas, shopee_autorizacao_jornada_states, activity_logs RESTART IDENTITY CASCADE");
    await pool.query("INSERT INTO clientes (id,nome) VALUES (1,'Cliente A'),(2,'Cliente Secreto')");
    await pool.query(`INSERT INTO cliente_contas (id,cliente_id,marketplace,nome,external_account_id) VALUES
      (1,1,'shopee','Loja 1','5001'),(2,1,'shopee','Loja 2',NULL),(3,2,'shopee','Loja Secreta','5003'),(4,1,'shopee','Loja 4',NULL)`);
    await pool.query(`INSERT INTO activity_logs (acao,detalhes,status) VALUES ('shopee.vinculo.corrigir','{"caso":"x","operacao":"apply","conta_origem":4,"conta_destino":3,"loja_esperada_na_origem":"5004"}','sucesso')`);
    trocas.length = 0;
  }

  t("loja divergente: resultado no formato atual, diagnóstico estruturado e página sem dado de outro cliente", async () => {
    const g = await gerar(1);
    const r = await etapa(g.body.link, 5003);
    assert.strictEqual(r.statusCode, 409); assert.strictEqual(trocas.length, 0);
    assert.strictEqual((await q("SELECT resultado r FROM shopee_autorizacao_jornada_states"))[0].r, "LOJA_DIVERGENTE");
    const [c] = await conflitos();
    assert.deepStrictEqual(c.d, { tipo: "LOJA_DIVERGENTE", fluxo: "jornada", app: "erp", jornada: g.body.jornada.id, conta_destino: 1, conta_conflitante: 3, shop_id_esperado: "5001", shop_id_recebido: "5003" });
    assert.strictEqual(c.s, "falha"); semSegredo(JSON.stringify(c)); paginaLimpa(r);
    assert.ok(r.body.includes("não é a desta integração"));
    assert.ok(/loja está aberta/i.test(r.body) && /janela an[ôo]nima/i.test(r.body), "orienta conferir loja e sessão");
  });

  t("loja ligada a outra conta: trava mantida, conta conflitante só no diagnóstico interno", async () => {
    const g = await gerar(2);
    const r = await etapa(g.body.link, 5003);
    assert.strictEqual(r.statusCode, 409); assert.strictEqual(trocas.length, 0);
    assert.strictEqual((await q("SELECT resultado r FROM shopee_autorizacao_jornada_states"))[0].r, "LOJA_EM_OUTRA_CONTA");
    const [c] = await conflitos();
    assert.deepStrictEqual([c.d.tipo, c.d.conta_destino, c.d.conta_conflitante, c.d.shop_id_esperado, c.d.shop_id_recebido], ["LOJA_EM_OUTRA_CONTA", 2, 3, null, "5003"]);
    paginaLimpa(r); assert.ok(/loja está aberta/i.test(r.body));
  });

  t("status admin mostra os conflitos da conta; o estado público não", async () => {
    const g = await gerar(1); await etapa(g.body.link, 5003);
    const s = await chama(jctl, "statusAdminController", { query: { clienteContaId: "1" } });
    assert.strictEqual(s.body.conflitos.length, 1);
    assert.deepStrictEqual([s.body.conflitos[0].tipo, s.body.conflitos[0].shopIdRecebido, s.body.conflitos[0].contaConflitante], ["LOJA_DIVERGENTE", "5003", 3]);
    assert.ok(!Number.isNaN(Date.parse(s.body.conflitos[0].em)));
    assert.deepStrictEqual((await chama(jctl, "statusAdminController", { query: { clienteContaId: "2" } })).body.conflitos, []);
    const p = await chama(jctl, "estadoPublicoController", { body: { token: ultimoToken } });
    assert.ok(!JSON.stringify(p.body).match(/conflit|5003/));
  });

  t("falha ao gravar o diagnóstico não muda a recusa", async () => {
    const g = await gerar(1); await pool.query("DROP TABLE activity_logs");
    const r = await etapa(g.body.link, 5003);
    assert.strictEqual(r.statusCode, 409); assert.strictEqual(trocas.length, 0);
    assert.strictEqual((await q("SELECT resultado r FROM shopee_autorizacao_jornada_states"))[0].r, "LOJA_DIVERGENTE");
  });

  t("conta corrigida: link sem loja esperada é recusado (unificado e individual); com a loja, só ela entra", async () => {
    const s = await chama(jctl, "statusAdminController", { query: { clienteContaId: "4" } });
    assert.deepStrictEqual(s.body.recuperacao, { exigeLojaEsperada: true, lojaSugerida: "5004" });
    const g0 = await gerar(4);
    assert.deepStrictEqual([g0.statusCode, g0.body.code], [409, "LOJA_ESPERADA_OBRIGATORIA"]);
    const i0 = await individual(4, 5999);
    assert.deepStrictEqual([i0.statusCode, i0.body.code], [409, "LOJA_ESPERADA_OBRIGATORIA"]);
    const lote = await chama(ictl, "gerarLinksLiveController", { body: { clienteContaIds: [4, 1], app: "erp" } });
    assert.deepStrictEqual(lote.body.links.map((l) => [l.ok, l.code]), [[false, "LOJA_ESPERADA_OBRIGATORIA"], [true, undefined]]);
    const g = await gerar(4, { shopIdEsperado: "5004" });
    assert.strictEqual(g.body.jornada.shopIdEsperado, "5004");
    assert.strictEqual((await etapa(g.body.link, 5999)).statusCode, 409); assert.strictEqual(trocas.length, 0);
    for (let i = 0; i < 3; i++) assert.strictEqual((await etapa(g.body.link, 5004)).statusCode, 200);
    assert.strictEqual((await q("SELECT external_account_id e FROM cliente_contas WHERE id=4"))[0].e, "5004");
    const depois = await chama(jctl, "statusAdminController", { query: { clienteContaId: "4" } });
    assert.deepStrictEqual(depois.body.recuperacao, { exigeLojaEsperada: false, lojaSugerida: null });
  });

  t("link individual emitido ANTES da correção não vincula loja depois dela", async () => {
    await pool.query("DELETE FROM activity_logs");
    const g = await chama(ictl, "iniciarAutorizacaoLiveController", { body: { clienteContaId: 4, app: "erp" } });
    await semear();
    const state = new URL(new URL(g.body.url).searchParams.get("redirect")).searchParams.get("state");
    const r = await chama(ictl, "callbackShopeeController", { query: { state, code: "c", shop_id: "5999" } });
    assert.strictEqual(r.statusCode, 409); assert.strictEqual(trocas.length, 0);
    assert.strictEqual((await q("SELECT 1 FROM shopee_grants")).length, 0);
  });

  t("fluxos legítimos seguem iguais: conta nova sem loja informada, conta vinculada e link individual", async () => {
    const nova = await gerar(2); assert.strictEqual(nova.statusCode, 200);
    assert.strictEqual((await etapa(nova.body.link, 5002)).statusCode, 200);
    const vinc = await gerar(1); assert.strictEqual(vinc.body.jornada.shopIdEsperado, "5001");
    assert.strictEqual((await etapa(vinc.body.link, 5001)).statusCode, 200);
    assert.strictEqual((await individual(3, 5003)).statusCode, 200);
    assert.strictEqual((await conflitos()).length, 0);
  });

  t("link individual com loja errada também gera diagnóstico", async () => {
    assert.strictEqual((await individual(1, 5003)).statusCode, 409);
    const [c] = await conflitos();
    assert.deepStrictEqual(c.d, { tipo: "SHOPEE_ACCOUNT_MISMATCH", fluxo: "individual", app: "erp", jornada: null, conta_destino: 1, conta_conflitante: 3, shop_id_esperado: "5001", shop_id_recebido: "5003" });
    semSegredo(JSON.stringify(c));
  });

  let falhas = 0;
  try {
    for (const [n, f] of testes) { try { await semear(); await f(); console.log(`  ✓ ${n}`); } catch (e) { falhas += 1; console.log(`  ✗ ${n}\n    ${e.stack.split("\n").slice(0, 7).join("\n    ")}`); } }
  } finally { await pool.end(); await admin.query(`DROP DATABASE IF EXISTS "${dbn}"`); await admin.end(); }
  console.log(`${testes.length - falhas}/${testes.length} testes passaram`);
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
