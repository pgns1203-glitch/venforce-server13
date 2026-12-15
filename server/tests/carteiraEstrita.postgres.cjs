// Carteira ESTRITA (ferramentas financeiras dos gestores) sobre PostgreSQL
// real (local, descartável):
//   SHOPEE_FECHAMENTO_TEST_DATABASE_URL=postgres://vf@127.0.0.1:PORT/vf_shopee_fechamento_test_x \
//     node tests/carteiraEstrita.postgres.cjs
// Prova: com o enforcement global desligado (ou o rollout gate bloqueado) o
// modo comum deixa um interno ver qualquer cliente/base; o modo ESTRITO
// restringe aos clientes dos Squads ativos do usuário. Admin passa sempre;
// Squad inativo, membership inativa e vínculo encerrado não dão acesso.
const assert = require("assert");
const { Pool } = require("pg");

const url = process.env.SHOPEE_FECHAMENTO_TEST_DATABASE_URL;
if (!url) {
  console.error("Defina SHOPEE_FECHAMENTO_TEST_DATABASE_URL (PostgreSQL local descartável).");
  process.exit(2);
}
const parsed = new URL(url);
if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) || !/^\/vf_shopee_fechamento_test_[a-z0-9_]+$/.test(parsed.pathname)) {
  console.error("LOCAL_ISOLATED_DATABASE_REQUIRED");
  process.exit(2);
}
const dbName = parsed.pathname.slice(1);
const adminUrl = new URL(url);
adminUrl.pathname = "/postgres";
process.env.DATABASE_URL = url;
delete process.env.PGSSLMODE;
delete process.env.SQUADS_ENFORCEMENT; // enforcement global DESLIGADO

let checks = 0;
function eq(label, a, b) {
  assert.deepStrictEqual(a, b, `${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
async function codigo(fn) {
  try { await fn(); return "ok"; } catch (e) { return e.code || e.message; }
}

async function main() {
  const admin = new Pool({ connectionString: adminUrl.toString() });
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const pool = new Pool({ connectionString: url });
  const dbPath = require.resolve("../config/database");
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool };
  try {
    await pool.query(`
      CREATE TABLE clientes (id SERIAL PRIMARY KEY, slug TEXT UNIQUE, nome TEXT, ativo BOOLEAN DEFAULT true);
      CREATE TABLE squads (id SERIAL PRIMARY KEY, nome TEXT, ativo BOOLEAN DEFAULT true);
      CREATE TABLE squad_members (id SERIAL PRIMARY KEY, squad_id INTEGER, user_id INTEGER, ativo BOOLEAN DEFAULT true);
      CREATE TABLE cliente_squad_history (id SERIAL PRIMARY KEY, cliente_id INTEGER, squad_id INTEGER, inicio_em TIMESTAMP DEFAULT now(), fim_em TIMESTAMP);
      CREATE TABLE bases (id SERIAL PRIMARY KEY, slug TEXT UNIQUE, nome TEXT);
      CREATE TABLE base_cliente_vinculos (id SERIAL PRIMARY KEY, base_id INTEGER, cliente_id INTEGER, ativo BOOLEAN DEFAULT true);
      INSERT INTO clientes (id, slug, nome) VALUES (1, 'tenda', 'Tenda'), (2, 'alma', 'Alma'), (3, 'antiga', 'Antiga');
      INSERT INTO squads (id, nome, ativo) VALUES (10, 'Squad 1', true), (20, 'Squad 2', true), (30, 'Squad inativo', false);
      INSERT INTO squad_members (squad_id, user_id, ativo) VALUES (10, 5, true), (20, 6, true), (30, 7, true), (20, 8, false);
      INSERT INTO cliente_squad_history (cliente_id, squad_id, fim_em) VALUES (1, 10, NULL), (2, 20, NULL), (3, 10, now()), (3, 30, NULL);
      INSERT INTO bases (id, slug, nome) VALUES (115, 'base-tenda', 'Tenda'), (116, 'base-alma', 'Alma');
      INSERT INTO base_cliente_vinculos (base_id, cliente_id) VALUES (115, 1), (116, 2);
    `);
    const authz = require("../services/squads/authorizationService");
    const { isEnforcementEnabled } = require("../config/squadsEnforcement");
    eq("pré-condição: enforcement global desligado", isEnforcementEnabled(), false);
    const gestor1 = { id: 5, role: "user" };      // Squad 1 → Tenda
    const gestor2 = { id: 6, role: "membro" };    // Squad 2 → Alma
    const semSquad = { id: 9, role: "user" };      // interno sem membership
    const squadInativo = { id: 7, role: "user" };  // só no Squad inativo
    const membroInativo = { id: 8, role: "user" }; // membership inativa no Squad 2
    const adm = { id: 1, role: "admin" };
    const E = { estrita: true };

    eq("modo comum (gate bloqueado): gestor 1 vê a Alma — o vazamento que o estrito evita",
      await codigo(() => authz.assertClienteNaCarteira(gestor1, "alma")), "ok");
    eq("estrito: gestor 1 acessa a Tenda (seu Squad)", await codigo(() => authz.assertClienteNaCarteira(gestor1, "tenda", undefined, E)), "ok");
    eq("estrito: gestor 1 NÃO acessa a Alma", await codigo(() => authz.assertClienteNaCarteira(gestor1, "alma", undefined, E)), "CLIENTE_FORA_DA_CARTEIRA");
    eq("estrito: gestor 2 (membro) acessa a Alma e não a Tenda",
      [await codigo(() => authz.assertClienteNaCarteira(gestor2, "alma", undefined, E)), await codigo(() => authz.assertClienteNaCarteira(gestor2, "tenda", undefined, E))],
      ["ok", "CLIENTE_FORA_DA_CARTEIRA"]);
    eq("estrito: interno sem Squad não acessa nada", await codigo(() => authz.assertClienteNaCarteira(semSquad, "tenda", undefined, E)), "CLIENTE_FORA_DA_CARTEIRA");
    eq("estrito: Squad inativo não dá acesso", await codigo(() => authz.assertClienteNaCarteira(squadInativo, "antiga", undefined, E)), "CLIENTE_FORA_DA_CARTEIRA");
    eq("estrito: membership inativa não dá acesso", await codigo(() => authz.assertClienteNaCarteira(membroInativo, "alma", undefined, E)), "CLIENTE_FORA_DA_CARTEIRA");
    eq("estrito: vínculo de Squad encerrado não dá acesso", await codigo(() => authz.assertClienteNaCarteira(gestor1, "antiga", undefined, E)), "CLIENTE_FORA_DA_CARTEIRA");
    eq("estrito: admin acessa tudo", await codigo(() => authz.assertClienteNaCarteira(adm, "alma", undefined, E)), "ok");
    eq("estrito: cliente inexistente → 404", await codigo(() => authz.assertClienteNaCarteira(gestor1, "nao-existe", undefined, E)), "CLIENTE_NAO_ENCONTRADO");

    eq("base, modo comum: gestor 1 mexeria na base da Alma", await codigo(() => authz.assertBaseNaCarteira(gestor1, "116", { bySlug: false })), "ok");
    eq("base, estrito: gestor 1 só na base da Tenda",
      [await codigo(() => authz.assertBaseNaCarteira(gestor1, "115", { bySlug: false, estrita: true })), await codigo(() => authz.assertBaseNaCarteira(gestor1, "116", { bySlug: false, estrita: true }))],
      ["ok", "CLIENTE_FORA_DA_CARTEIRA"]);
    eq("carteira estrita listada = só os clientes dos Squads ativos", (await authz.resolvePortfolioClientes(gestor1, undefined, E)).map((c) => c.slug), ["tenda"]);
    eq("carteira comum (gate bloqueado) continua igual para o resto do sistema", (await authz.resolvePortfolioClientes(gestor1)).map((c) => c.slug), ["alma", "antiga", "tenda"]);
  } finally {
    await pool.end();
  }
  console.log(`\n${checks} verificações ok (PostgreSQL real)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
