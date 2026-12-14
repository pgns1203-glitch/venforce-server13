// E4 — custos do Financeiro Shopee gravados na base OFICIAL, sobre PostgreSQL
// real (local, descartável):
//   SHOPEE_FECHAMENTO_TEST_DATABASE_URL=postgres://vf@127.0.0.1:PORT/vf_shopee_fechamento_test_x \
//     node tests/custosFechamentoShopee.postgres.cjs
// Prova: identidade Item + Model, lote transacional (tudo ou nada), auditoria
// com valor anterior na mesma transação, conflito de custo alterado, contas
// que compartilham a base, base fora da carteira recusada, cálculo salvo intacto.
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

let checks = 0;
function eq(label, a, b) {
  assert.deepStrictEqual(a, b, `${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
async function rejeita(label, fn, pred) {
  await assert.rejects(fn, (e) => {
    assert.ok(pred(e), `${label}: ${e.code} ${e.message}`);
    return true;
  });
  checks += 1;
  console.log(`  ok  ${label}`);
}

async function main() {
  const admin = new Pool({ connectionString: adminUrl.toString() });
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  const pool = new Pool({ connectionString: url });
  const dbPath = require.resolve("../config/database");
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool };
  try {
    await pool.query(`
      CREATE TABLE users (id SERIAL PRIMARY KEY, nome TEXT, role TEXT, ativo BOOLEAN DEFAULT true);
      INSERT INTO users (id, nome, role) VALUES (1, 'Admin', 'admin');
      CREATE TABLE clientes (id SERIAL PRIMARY KEY, slug TEXT UNIQUE, nome TEXT, ativo BOOLEAN DEFAULT true);
      CREATE TABLE cliente_contas (id SERIAL PRIMARY KEY, cliente_id INTEGER REFERENCES clientes(id), nome TEXT, marketplace TEXT, ativo BOOLEAN DEFAULT true,
        external_account_id TEXT, is_primary BOOLEAN DEFAULT false, created_at TIMESTAMP DEFAULT now());
      CREATE TABLE bases (id SERIAL PRIMARY KEY, slug TEXT UNIQUE, nome TEXT, marketplace TEXT, ativo BOOLEAN DEFAULT true, updated_at TIMESTAMP DEFAULT now());
      CREATE TABLE base_cliente_vinculos (id SERIAL PRIMARY KEY, base_id INTEGER, cliente_id INTEGER, marketplace TEXT, origem TEXT, ativo BOOLEAN DEFAULT true,
        confirmado_por INTEGER, created_at TIMESTAMP DEFAULT now(), updated_at TIMESTAMP DEFAULT now(), cliente_conta_id INTEGER);
      CREATE TABLE custos (id SERIAL PRIMARY KEY, base_id INTEGER NOT NULL, produto_id TEXT NOT NULL, custo_produto NUMERIC NOT NULL DEFAULT 0,
        imposto_percentual NUMERIC NOT NULL DEFAULT 0, taxa_fixa NUMERIC DEFAULT 0, id_model TEXT, produto_nome TEXT, variacao_nome TEXT,
        updated_at TIMESTAMP DEFAULT now(), sku TEXT NOT NULL DEFAULT '', sku_id TEXT NOT NULL DEFAULT '');
      CREATE UNIQUE INDEX uq_custos_base_produto_sku_model ON custos (base_id, produto_id, sku, (COALESCE(id_model, ''))) WHERE sku_id = '';
      CREATE TABLE activity_logs (id SERIAL PRIMARY KEY, user_id INTEGER, user_email TEXT, user_nome TEXT, acao TEXT, detalhes JSONB, ip TEXT, status TEXT,
        created_at TIMESTAMP DEFAULT now());

      INSERT INTO clientes (id, slug, nome) VALUES (1, 'tenda', 'Tenda'), (2, 'irma', 'Loja Irmã');
      INSERT INTO cliente_contas (id, cliente_id, nome, marketplace, external_account_id) VALUES
        (7, 1, 'Shopee Tenda', 'shopee', '55'), (8, 2, 'Shopee Irmã', 'shopee', '56'), (9, 1, 'ML Tenda', 'meli', 'x');
      INSERT INTO bases (id, slug, nome, marketplace) VALUES (115, 'base-tenda', 'Tenda Shopee', 'shopee'), (200, 'base-ml', 'Tenda ML', 'meli');
      INSERT INTO base_cliente_vinculos (base_id, cliente_id, marketplace, cliente_conta_id) VALUES (115, 1, 'shopee', 7), (115, 2, 'shopee', 8), (200, 1, 'meli', 9);
      INSERT INTO custos (base_id, produto_id, custo_produto, imposto_percentual, taxa_fixa, id_model) VALUES
        (115, '100', 40, 12, 0, NULL),      -- item sem variação (linha pai)
        (115, '200', 30, 12, 0, '2001'),    -- item com variações
        (115, '200', 31, 12, 0, '2002'),
        (115, '400', 18, 12, 0, '4001'),    -- item com UMA variação na base
        (200, 'MLB1', 99, 10, 0, NULL);     -- base do ML: nunca tocada
    `);

    const svc = require("../services/shopee/fechamento/custosFechamentoShopeeService");
    const P = { clienteSlugRaw: "tenda", clienteContaIdRaw: 7, periodoRaw: "2026-11", user: { id: 1, role: "admin" } };
    const deps = { contaLiberada: () => true };
    const custosML = async () => (await pool.query("SELECT custo_produto::float AS c FROM custos WHERE base_id = 200")).rows.map((r) => r.c);

    // Consultar
    const c = await svc.consultarCustosShopee({ ...P, itens: [{ item: "100", model: "" }, { item: "200", model: "2001" }, { item: "200", model: "" }, { item: "300", model: "0" }, { item: "400", model: "" }] }, deps);
    eq("base da conta = a vinculada (mesmo caminho do fechamento)", c.base, { id: 115, slug: "base-tenda", nome: "Tenda Shopee" });
    eq("contas que usam a mesma base", c.contas.map((x) => [x.cliente, x.contaId]), [["Loja Irmã", 8], ["Tenda", 7]]);
    eq("custos atuais por Item + Model", c.custos.map((x) => [x.item, x.model, x.atual && x.atual.custo]), [["100", "", 40], ["200", "2001", 30], ["200", "", null], ["300", "", null], ["400", "", 18]]);
    eq("item com várias variações, sem Model → conflito", c.custos.map((x) => x.conflito), [null, null, "SHOPEE_MODEL_OBRIGATORIO", null, null]);
    eq("venda sem Model e UMA variação na base → alvo é a linha que o motor usa", c.custos.map((x) => x.alvo.model), ["", "2001", "", "", "4001"]);
    await rejeita("produto repetido recusado", () => svc.consultarCustosShopee({ ...P, itens: [{ item: "100" }, { item: "100", model: "0" }] }, deps), (e) => e.code === "ITEM_DUPLICADO");
    await rejeita("identidade inválida recusada", () => svc.consultarCustosShopee({ ...P, itens: [{ item: "MLB1" }] }, deps), (e) => e.code === "IDENTIDADE_INVALIDA");
    await rejeita("conta ML recusada (só Shopee)", () => svc.consultarCustosShopee({ ...P, clienteContaIdRaw: 9, itens: [{ item: "100" }] }, deps), (e) => e.code === "FECHAMENTO_API_SO_SHOPEE");
    await rejeita("conta de outro cliente recusada", () => svc.consultarCustosShopee({ ...P, clienteContaIdRaw: 8, itens: [{ item: "100" }] }, deps), (e) => e.statusCode === 403);

    // Venda sem Model, UMA variação na base: grava na linha alvo (Item + Model dela)
    const alvo400 = c.custos.find((x) => x.item === "400").alvo;
    const r400 = await svc.aplicarCustosShopee({ ...P, itens: [{ ...alvo400, custo: 19, custoAnterior: 18 }] }, deps);
    eq("alvo da variação única gravado (sem criar linha pai)", [r400.aplicados[0].acao, (await pool.query("SELECT count(*)::int n FROM custos WHERE base_id = 115 AND produto_id = '400'")).rows[0].n,
      (await pool.query("SELECT custo_produto::float c FROM custos WHERE base_id = 115 AND produto_id = '400' AND id_model = '4001'")).rows[0].c], ["atualizado", 1, 19]);
    await pool.query("UPDATE custos SET custo_produto = 18 WHERE base_id = 115 AND produto_id = '400'");
    await pool.query("DELETE FROM activity_logs");

    // Aplicar: atualiza 100, atualiza 200/2001, cria 300 (pai) — em uma transação
    const r = await svc.aplicarCustosShopee({
      ...P,
      itens: [
        { item: "100", model: "", custo: 45.5, custoAnterior: 40 },
        { item: "200", model: "2001", custo: "33.333", custoAnterior: 30 },
        { item: "300", model: "", custo: 12, custoAnterior: null, produtoNome: "Produto novo" },
      ],
      usuario: { userId: 1, userEmail: "admin@local", userNome: "Admin" },
      ip: "127.0.0.1",
    }, deps);
    eq("aplicados com anterior → novo", r.aplicados.map((a) => [a.item, a.model, a.acao, a.custoAnterior, a.custoNovo]), [["100", "", "atualizado", 40, 45.5], ["200", "2001", "atualizado", 30, 33.33], ["300", "", "criado", null, 12]]);
    const linhas = (await pool.query("SELECT produto_id, COALESCE(id_model,'') AS m, custo_produto::float AS c, imposto_percentual::float AS i FROM custos WHERE base_id = 115 ORDER BY produto_id, m")).rows;
    eq("base oficial atualizada; Model 2002 intocado; imposto preservado/padrão", linhas.map((l) => [l.produto_id, l.m, l.c, l.i]), [["100", "", 45.5, 12], ["200", "2001", 33.33, 12], ["200", "2002", 31, 12], ["300", "", 12, 12], ["400", "4001", 18, 12]]);
    const logs = (await pool.query("SELECT user_id, user_nome, acao, detalhes, ip, created_at FROM activity_logs ORDER BY id")).rows;
    eq("auditoria: uma linha por produto, mesma ação do upsert de Bases", logs.map((l) => [l.acao, l.user_id, l.detalhes.produto_id, l.detalhes.custo_anterior, l.detalhes.custo_produto]), [["base.custo.upsert", 1, "100", 40, 45.5], ["base.custo.upsert", 1, "200", 30, 33.33], ["base.custo.upsert", 1, "300", null, 12]]);
    eq("auditoria: lote, origem, base, conta, horário", [new Set(logs.map((l) => l.detalhes.lote)).size, logs[0].detalhes.origem, logs[0].detalhes.base_id, logs[0].detalhes.cliente_conta_id, !!logs[0].created_at], [1, "financeiro-shopee", 115, 7, true]);

    // Tudo ou nada: o 2º item falha (Model obrigatório) → o 1º não fica gravado, nem a auditoria
    await rejeita("lote com item inválido → nada gravado", () => svc.aplicarCustosShopee({ ...P, itens: [{ item: "100", custo: 50, custoAnterior: 45.5 }, { item: "200", custo: 10, custoAnterior: null }] }, deps), (e) => e.code === "SHOPEE_MODEL_OBRIGATORIO" && /Nenhum custo do lote foi gravado/.test(e.message));
    eq("rollback: custo do 1º item continua o anterior", (await pool.query("SELECT custo_produto::float AS c FROM custos WHERE base_id = 115 AND produto_id = '100'")).rows[0].c, 45.5);
    eq("rollback: nenhuma auditoria nova", Number((await pool.query("SELECT count(*) FROM activity_logs")).rows[0].count), 3);

    // Conflito: o custo mudou desde a tela → 409, nada gravado
    await pool.query("UPDATE custos SET custo_produto = 47 WHERE base_id = 115 AND produto_id = '100'");
    await rejeita("custo alterado por outra pessoa → 409 CUSTO_MUDOU", () => svc.aplicarCustosShopee({ ...P, itens: [{ item: "100", custo: 50, custoAnterior: 45.5 }, { item: "300", custo: 13, custoAnterior: 12 }] }, deps), (e) => e.code === "CUSTO_MUDOU" && e.payload.itens[0].custoAtual === 47);
    eq("conflito: nada gravado", (await pool.query("SELECT custo_produto::float AS c FROM custos WHERE base_id = 115 AND produto_id = '300'")).rows[0].c, 12);

    await rejeita("custo zero/negativo recusado", () => svc.aplicarCustosShopee({ ...P, itens: [{ item: "100", custo: 0 }] }, deps), (e) => e.code === "CUSTO_INVALIDO");
    await rejeita("lote acima do limite recusado", () => svc.aplicarCustosShopee({ ...P, itens: Array.from({ length: svc.MAX_ITENS_LOTE + 1 }, (_, i) => ({ item: String(1000 + i), custo: 1 })) }, deps), (e) => e.code === "LIMITE_ITENS");

    // Carteira: gestor sem a base na carteira não lê nem grava
    const fora = { ...deps, assertBaseNaCarteira: async () => { const e = new Error("Base fora da sua carteira."); e.statusCode = 403; e.code = "BASE_FORA_DA_CARTEIRA"; throw e; } };
    await rejeita("base fora da carteira: consultar recusado", () => svc.consultarCustosShopee({ ...P, user: { id: 2, role: "user" }, itens: [{ item: "100" }] }, fora), (e) => e.code === "BASE_FORA_DA_CARTEIRA");
    await rejeita("base fora da carteira: aplicar recusado", () => svc.aplicarCustosShopee({ ...P, user: { id: 2, role: "user" }, itens: [{ item: "100", custo: 1 }] }, fora), (e) => e.code === "BASE_FORA_DA_CARTEIRA");

    eq("base do ML nunca tocada", await custosML(), [99]);
    const livres = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND state = 'idle in transaction'", [dbName]);
    eq("nenhuma conexão presa em transação", livres.rows[0].n, 0);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
  console.log(`\n${checks} verificações ok (PostgreSQL real)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
