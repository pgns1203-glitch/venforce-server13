// Tela Shopee LIVE (Portal/shopee-admin) com loja esperada, ponta a ponta:
// navegador real → Portal → rotas e autenticação reais → PostgreSQL local.
//   SHOPEE_ADMIN_E2E_DATABASE_URL=postgres://vf@127.0.0.1:PORTA/vf_shopee_admin_e2e_1 \
//   NODE_PATH=<node_modules com playwright-core> node tests/shopeeAdminLojaEsperada.e2e.cjs [dir de capturas]
// Fora do `npm test`. O host de produção é interceptado; nada sai da máquina.
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { Pool } = require("pg");
const url = process.env.SHOPEE_ADMIN_E2E_DATABASE_URL;
if (!url) { console.error("Defina SHOPEE_ADMIN_E2E_DATABASE_URL"); process.exit(2); }
const u = new URL(url);
if (!["127.0.0.1", "localhost"].includes(u.hostname) || !/^\/vf_shopee_admin_e2e_[a-z0-9_]+$/.test(u.pathname)) { console.error("LOCAL_ISOLATED_DATABASE_REQUIRED"); process.exit(2); }
const { chromium } = require("playwright-core");
Object.assign(process.env, { DATABASE_URL: "postgres://127.0.0.1:1/nunca", JWT_SECRET: crypto.randomBytes(32).toString("hex"),
  SHOPEE_LIVE_REDIRECT_URL: "https://api.example.com/shopee/callback", SHOPEE_LIVE_API_ORIGIN: "https://partner.shopeemobile.com",
  SHOPEE_TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString("hex"), SHOPEE_LIVE_TRANSPORT: "gateway", SHOPEE_GATEWAY_URL: "https://gw.example.com",
  SHOPEE_GATEWAY_SECRET: "segredo-de-gateway-falso-e2e-0123456789abcdef", SHOPEE_JORNADA_ENABLED: "true" });
["MARKETING", "ERP", "PRODUTO"].forEach((a, i) => { process.env[`SHOPEE_LIVE_${a}_PARTNER_ID`] = String(2000001 + i); process.env[`SHOPEE_LIVE_${a}_PARTNER_KEY`] = `fake-${a}`; });
const PORTAL = path.join(__dirname, "..", "..", "Portal");
const capturas = process.argv[2] || null;

(async () => {
  const adminUrl = new URL(url); adminUrl.pathname = "/postgres";
  const admin = new Pool({ connectionString: adminUrl.toString(), max: 1 });
  const dbn = u.pathname.slice(1);
  await admin.query(`DROP DATABASE IF EXISTS "${dbn}"`); await admin.query(`CREATE DATABASE "${dbn}"`);
  const pool = new Pool({ connectionString: url, max: 6 });
  const dbPath = require.resolve("../config/database");
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool };
  const q = async (s, p) => (await pool.query(s, p)).rows;
  await pool.query(`CREATE TABLE users (id INTEGER PRIMARY KEY, nome TEXT, role TEXT, ativo BOOLEAN DEFAULT true);
    CREATE TABLE clientes (id INTEGER PRIMARY KEY, nome TEXT, ativo BOOLEAN DEFAULT true);
    CREATE TABLE cliente_contas (id INTEGER PRIMARY KEY, cliente_id INTEGER REFERENCES clientes(id), marketplace TEXT, nome TEXT, external_account_id TEXT, ativo BOOLEAN DEFAULT true, updated_at TIMESTAMP);
    CREATE TABLE activity_logs (id SERIAL PRIMARY KEY, acao TEXT, detalhes JSONB, status TEXT, created_at TIMESTAMP DEFAULT NOW());
    INSERT INTO users VALUES (1,'Admin','admin',true),(2,'Gestor','user',true);
    INSERT INTO clientes VALUES (1,'Cliente A'),(2,'Cliente B');
    INSERT INTO cliente_contas (id,cliente_id,marketplace,nome,external_account_id) VALUES (1,1,'shopee','Vinculada','5001'),(2,1,'shopee','Nova',NULL),(3,2,'shopee','Outra','5003'),(4,1,'shopee','Corrigida',NULL);
    INSERT INTO activity_logs (acao,detalhes,status) VALUES
      ('shopee.vinculo.corrigir','{"operacao":"apply","conta_origem":4,"loja_esperada_na_origem":"5004"}','sucesso'),
      ('shopee.autorizacao.conflito','{"tipo":"LOJA_DIVERGENTE","fluxo":"jornada","app":"erp","jornada":1,"conta_destino":4,"conta_conflitante":3,"shop_id_esperado":"5004","shop_id_recebido":"5003"}','falha')`);
  const { ensureShopeeGrantsSchema, ensureShopeeAutorizacaoJornadasSchema } = require("../services/schema/schemaEnsure");
  await ensureShopeeGrantsSchema(pool); await ensureShopeeAutorizacaoJornadasSchema(pool);

  const express = require("express"), jwt = require("jsonwebtoken");
  const app = express();
  app.use(express.json()); app.use("/shopee", require("../routes/shopeeRoutes")); app.use(express.static(PORTAL));
  const srv = http.createServer(app); await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/google-chrome" });
  const enviados = [], errosJs = [];
  let ok = 0;
  const passo = (n) => { ok += 1; console.log(`  ✓ ${n}`); };
  async function abrir(userId, viewport = { width: 1280, height: 900 }) {
    const ctx = await browser.newContext({ viewport });
    await ctx.addInitScript((t) => localStorage.setItem("vf-token", t), jwt.sign({ id: userId }, process.env.JWT_SECRET));
    await ctx.route("**/*", async (rota) => {
      const req = rota.request(), alvo = new URL(req.url());
      if (alvo.origin === base) return rota.continue();
      if (alvo.host !== "venforce-server.onrender.com") return rota.abort();
      if (req.method() === "OPTIONS") return rota.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
      if (req.method() === "POST") enviados.push({ p: alvo.pathname, b: req.postDataJSON() });
      const r = await fetch(base + alvo.pathname + alvo.search, { method: req.method(), headers: { authorization: req.headers().authorization, "content-type": "application/json" }, body: req.postData() || undefined });
      return rota.fulfill({ status: r.status, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: await r.text() });
    });
    const page = await ctx.newPage(); page.on("pageerror", (e) => errosJs.push(e.message));
    await page.goto(`${base}/shopee-admin.html`);
    return page;
  }
  const foto = async (page, nome) => { if (capturas) { fs.mkdirSync(capturas, { recursive: true }); await page.screenshot({ path: path.join(capturas, `${nome}.png`), fullPage: true }); } };
  try {
    const page = await abrir(1);
    const linha = (nome) => page.locator("tbody tr").filter({ hasText: nome }).first();
    const abrirPainel = async (id, nome) => { await linha(`#${id} ${nome}`).getByRole("button", { name: "Link unificado" }).click(); await page.locator(`#lojaEsperada-${id}`).waitFor(); };
    const painel = (id) => page.locator(".uni").filter({ has: page.locator(`#lojaEsperada-${id}`) });
    const campo = (id) => page.locator(`#lojaEsperada-${id}`);
    const gerar = (id) => painel(id).getByRole("button", { name: /Gerar/ });
    const jornadaDe = async (id) => (await q("SELECT shop_id_esperado::text s FROM shopee_autorizacao_jornadas WHERE cliente_conta_id=$1 AND status='ativa'", [id]))[0];

    await abrirPainel(1, "Vinculada");
    assert.strictEqual(await campo(1).inputValue(), "5001"); assert.ok(await campo(1).isDisabled());
    assert.ok((await painel(1).innerText()).includes("Cliente A / #1 Vinculada"));
    await gerar(1).click(); await painel(1).getByText("Link gerado.").waitFor();
    assert.strictEqual((await jornadaDe(1)).s, "5001"); assert.ok(!("shopIdEsperado" in enviados.at(-1).b));
    passo("conta vinculada: loja atual visível e sem edição; link preso a ela");

    await abrirPainel(2, "Nova");
    assert.strictEqual(await campo(2).inputValue(), ""); assert.ok(await campo(2).isEnabled());
    const antes = enviados.length;
    await campo(2).fill("50x2"); await gerar(2).click();
    await painel(2).getByText("só números").waitFor(); assert.strictEqual(enviados.length, antes, "valor inválido não é enviado");
    await campo(2).fill("5003"); await gerar(2).click();
    await painel(2).getByText("SHOP_EM_OUTRA_CONTA").waitFor(); assert.strictEqual(await campo(2).inputValue(), "5003", "o digitado continua no campo");
    await foto(page, "1-conta-nova-loja-de-outra-conta");
    await campo(2).fill("5002"); await gerar(2).click(); await painel(2).getByText("Link gerado.").waitFor();
    assert.strictEqual((await jornadaDe(2)).s, "5002"); assert.ok((await painel(2).innerText()).includes("loja esperada 5002"));
    assert.strictEqual(await campo(2).inputValue(), "5002", "o campo mostra a loja do link ativo");
    passo("conta nova: valida formato, recusa loja de outra conta e fixa a loja informada");

    await abrirPainel(4, "Corrigida");
    assert.strictEqual(await campo(4).inputValue(), "5004"); assert.ok(await campo(4).isEnabled());
    const texto = await painel(4).innerText();
    assert.ok(texto.includes("obrigatória") && texto.includes("recebida: 5003") && texto.includes("conta #3"));
    await foto(page, "2-conta-corrigida");
    await campo(4).fill(""); const n = enviados.length; await gerar(4).click();
    await painel(4).getByText("Informe o Shop ID da loja esperada").waitFor(); assert.strictEqual(enviados.length, n);
    await campo(4).fill("5004"); await gerar(4).click(); await painel(4).getByText("Link gerado.").waitFor();
    assert.strictEqual((await jornadaDe(4)).s, "5004");
    passo("conta corrigida: sugere a loja, exige preenchimento e mostra o conflito anterior");

    await linha("#4 Corrigida").getByRole("button", { name: "Gerar link Marketing" }).click();
    await page.getByText("LOJA_ESPERADA_OBRIGATORIA").waitFor();
    passo("conta corrigida: link individual recusado com orientação");
    await foto(page, "3-geral");

    const gestor = await abrir(2);
    await gestor.getByText("exige perfil ADMIN").first().waitFor();
    passo("quem não é admin não acessa a tela nem o diagnóstico");

    const cel = await abrir(1, { width: 390, height: 800 });
    await cel.locator("tbody tr").filter({ hasText: "#4 Corrigida" }).getByRole("button", { name: "Link unificado" }).click();
    await cel.locator("#lojaEsperada-4").waitFor(); await foto(cel, "4-celular");
    assert.ok(await cel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "sem rolagem lateral na página");
    passo("celular: só a tabela rola, a página não");
    assert.deepStrictEqual(errosJs, []);
  } finally {
    await browser.close(); srv.close(); srv.closeAllConnections(); await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS "${dbn}"`); await admin.end();
  }
  console.log(`${ok} verificações ok`);
})().catch((e) => { console.error(e); process.exit(1); });
