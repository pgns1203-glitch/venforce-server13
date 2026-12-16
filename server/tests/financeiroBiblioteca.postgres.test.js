// server/tests/financeiroBiblioteca.postgres.test.js
//
// Biblioteca Financeira contra PostgreSQL REAL e LOCAL:
//
//   FINANCEIRO_BIBLIOTECA_PG_TEST_DATABASE_URL=postgres://vf@127.0.0.1:57690/postgres \
//     node tests/financeiroBiblioteca.postgres.test.js
//
// Sem a variável o teste PULA. Host fora de localhost ⇒ recusa.
//   · a migration real é aplicada pelo ensure (Pool, caminho de produção) e é idempotente;
//   · lista fechamentos de TODOS os marketplaces do cliente + cenários, com os números gravados;
//   · isolamento: item/pasta de outro cliente nunca entra; pasta-pai de outro cliente recusada;
//   · mover sem ciclo; renomear/arquivar pasta; arquivar/mover item;
//   · nada disso altera entregas_cliente nem os cenários (impressão antes = depois).
const assert = require("assert");
const { Client, Pool } = require("pg");

const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

const FIXTURES = `
CREATE TABLE users (id integer PRIMARY KEY, nome text);
CREATE TABLE clientes (id integer PRIMARY KEY, nome text, slug text UNIQUE);
CREATE TABLE cliente_contas (id integer PRIMARY KEY, cliente_id integer NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  marketplace text NOT NULL, nome text NOT NULL, ativo boolean NOT NULL DEFAULT true);
CREATE TABLE entregas_cliente (id serial PRIMARY KEY, tipo varchar(50) NOT NULL, cliente_id integer REFERENCES clientes(id) ON DELETE SET NULL,
  cliente_conta_id integer, titulo varchar(255) NOT NULL, periodo varchar(100), status varchar(30) DEFAULT 'rascunho',
  publicado boolean DEFAULT false, payload_json jsonb NOT NULL DEFAULT '{}'::jsonb, created_by integer,
  created_at timestamp DEFAULT now(), updated_at timestamp DEFAULT now(), published_at timestamp, token_publico varchar(120) UNIQUE);
CREATE TABLE shopee_fechamento_cenarios (id bigserial PRIMARY KEY, calculo_id bigint NOT NULL, cliente_conta_id integer NOT NULL,
  competencia text NOT NULL, tipo text NOT NULL DEFAULT 'fechamento', nome text NOT NULL, resumo_json jsonb NOT NULL,
  criado_por integer, criado_em timestamptz NOT NULL DEFAULT now(), atualizado_em timestamptz, arquivado_em timestamptz);
INSERT INTO users VALUES (1, 'Gestor Um'), (2, 'Gestor Dois');
INSERT INTO clientes VALUES (1, 'Loja Um', 'loja-um'), (2, 'Loja Dois', 'loja-dois');
INSERT INTO cliente_contas VALUES (10, 1, 'shopee', 'Shopee Um', true), (11, 1, 'meli', 'ML Um', true), (20, 2, 'shopee', 'Shopee Dois', true);
INSERT INTO entregas_cliente (id, tipo, cliente_id, cliente_conta_id, titulo, periodo, publicado, payload_json, created_by) VALUES
  (100, 'fechamento_mensal', 1, 10, 'Fechamento Shopee nov', '2026-11', false,
   '{"summary":{"finalResult":4600.6,"contributionProfitTotal":6220.6,"contributionMarginCalculated":0.1361,"calculatedCoveragePercent":98.11},"metadados":{"fonteVendas":"api-shopee","shopeeApi":{"calculoId":9}}}', 1),
  (101, 'fechamento_mensal', 1, 11, 'Fechamento ML nov', '2026-11', true,
   '{"summary":{"finalResult":null,"contributionProfitTotal":1500.25,"contributionMarginCalculated":0.12},"marketplace":"meli"}', 2),
  (102, 'diagnostico', 1, 10, 'Outro tipo', '2026-11', false, '{}', 1),
  (103, 'fechamento_mensal', 1, NULL, 'Legado texto livre', 'Maio 2026', false, '{"summary":{"finalResult":10},"marketplace":"meli"}', 1),
  (104, 'fechamento_mensal', 1, NULL, 'Legado irreconhecível', 'Fechamento especial', false, '{"summary":{}}', 1),
  (200, 'fechamento_mensal', 2, 20, 'Fechamento cliente dois', '2026-11', false, '{"summary":{"finalResult":99}}', 1);
-- Link: o publicado expõe o token; o despublicado (token mantido, link revogado) não.
UPDATE entregas_cliente SET token_publico = 'tok-ml-101' WHERE id = 101;
UPDATE entregas_cliente SET token_publico = 'tok-revogado-100' WHERE id = 100;
INSERT INTO shopee_fechamento_cenarios (id, calculo_id, cliente_conta_id, competencia, nome, resumo_json, criado_por) VALUES
  (300, 9, 10, '2026-11', 'Ads 1000', '{"resultadoFinal":5100.6,"lc":6220.6,"mc":0.1361}', 1),
  (301, 50, 20, '2026-11', 'Cenário do outro cliente', '{"resultadoFinal":1}', 1);
`;

async function impressao(db) {
  const r = await db.query(
    `SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS h FROM (
       SELECT row_to_json(e)::text AS t FROM entregas_cliente e
       UNION ALL SELECT row_to_json(c)::text FROM shopee_fechamento_cenarios c) x`
  );
  return r.rows[0].h;
}

async function espera(promessa, codigo) {
  try {
    await promessa;
  } catch (err) {
    return err.codigo === codigo ? err : Promise.reject(err);
  }
  throw new Error(`esperava erro ${codigo}`);
}

async function main() {
  const baseUrl = process.env.FINANCEIRO_BIBLIOTECA_PG_TEST_DATABASE_URL;
  if (!baseUrl) { console.log("financeiroBiblioteca.postgres.test.js: PULADO (defina FINANCEIRO_BIBLIOTECA_PG_TEST_DATABASE_URL)"); return; }
  if (!LOCAL.has(new URL(baseUrl).hostname)) throw new Error("LOCAL_DATABASE_REQUIRED");
  const nome = `vf_fin_biblioteca_${process.pid}`;
  const adm = new Client({ connectionString: baseUrl });
  await adm.connect();
  await adm.query(`DROP DATABASE IF EXISTS ${nome}`);
  await adm.query(`CREATE DATABASE ${nome}`);
  const url = new URL(baseUrl); url.pathname = `/${nome}`;
  const db = new Pool({ connectionString: url.toString(), max: 3 });
  let checks = 0;
  const ok = (label, cond) => { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ✓ ${label}`); };
  try {
    await db.query(FIXTURES);
    const { ensureFinanceiroBibliotecaSchema } = require("../services/schema/schemaEnsure");
    const svc = require("../services/financeiro/bibliotecaFinanceiraService");
    const deps = { db };
    const antes = await impressao(db);

    await ensureFinanceiroBibliotecaSchema(db);
    await ensureFinanceiroBibliotecaSchema(db);
    const t = await db.query(`SELECT to_regclass('financeiro_biblioteca_pastas') IS NOT NULL AS p, to_regclass('financeiro_biblioteca_itens') IS NOT NULL AS i`);
    ok("migration aplicada pelo ensure (Pool) e idempotente", t.rows[0].p && t.rows[0].i);

    const lista = await svc.listarBiblioteca({ clienteId: 1 }, deps);
    const ids = lista.documentos.map((d) => `${d.tipo}:${d.id}`).sort();
    ok("lista só os fechamentos e cenários do cliente (Shopee + ML), nunca de outro cliente nem outro tipo",
      JSON.stringify(ids) === JSON.stringify(["cenario:300", "entrega:100", "entrega:101", "entrega:103", "entrega:104"]));
    ok("contas do cliente com marketplace", lista.contas.map((c) => `${c.id}:${c.marketplace}`).join(",") === "11:meli,10:shopee");
    const shopee = lista.documentos.find((d) => d.tipo === "entrega" && d.id === 100);
    const ml = lista.documentos.find((d) => d.tipo === "entrega" && d.id === 101);
    ok("números GRAVADOS do resumo, sem recálculo", shopee.resumo.resultadoFinal === 4600.6 && shopee.resumo.lc === 6220.6 && shopee.resumo.mc === 0.1361 && shopee.resumo.cobertura === 98.11);
    ok("resultado ausente fica null (nunca zero)", ml.resumo.resultadoFinal === null && ml.resumo.lc === 1500.25 && ml.resumo.cobertura === null);
    const leg = lista.documentos.find((d) => d.tipo === "entrega" && d.id === 103);
    const irr = lista.documentos.find((d) => d.tipo === "entrega" && d.id === 104);
    ok("competência pelo mesmo critério do Histórico (texto livre normalizado; irreconhecível = null)",
      leg.competencia === "2026-05" && leg.periodoOriginal === "Maio 2026" && leg.marketplace === "meli" && leg.contaId === null && irr.competencia === null && irr.periodoOriginal === "Fechamento especial");
    ok("link do cliente só para o publicado", ml.tokenPublico === "tok-ml-101" && shopee.tokenPublico === null && leg.tokenPublico === null);
    ok("marketplace e origem de cada fechamento", shopee.marketplace === "shopee" && shopee.fonteVendas === "api-shopee" && shopee.calculoId === 9 && ml.marketplace === "meli" && ml.publicado === true);

    const raiz = (await svc.criarPasta({ clienteId: 1, nome: "  Reunião   trimestral ", userId: 1 }, deps)).pasta;
    ok("cria pasta com nome normalizado", raiz.nome === "Reunião trimestral" && raiz.paiId === null);
    const sub = (await svc.criarPasta({ clienteId: 1, nome: "Q4", paiId: raiz.id, userId: 1 }, deps)).pasta;
    const subsub = (await svc.criarPasta({ clienteId: 1, nome: "Detalhe", paiId: sub.id, userId: 1 }, deps)).pasta;
    ok("cria subpastas", sub.paiId === raiz.id && subsub.paiId === sub.id);
    const outra = (await svc.criarPasta({ clienteId: 2, nome: "Do cliente dois", userId: 1 }, deps)).pasta;

    await espera(svc.criarPasta({ clienteId: 1, nome: "x", paiId: outra.id }, deps), "PASTA_NAO_ENCONTRADA");
    ok("pasta-pai de outro cliente é recusada", true);
    await espera(svc.criarPasta({ clienteId: 1, nome: "   " }, deps), "NOME_OBRIGATORIO");
    ok("nome vazio recusado", true);
    await espera(svc.atualizarPasta({ clienteId: 1, pastaId: raiz.id, paiId: subsub.id }, deps), "PASTA_CICLO");
    ok("mover pasta para dentro do próprio descendente é recusado (sem ciclo)", true);
    await espera(svc.atualizarPasta({ clienteId: 2, pastaId: raiz.id, nome: "invadir" }, deps), "PASTA_NAO_ENCONTRADA");
    ok("outro cliente não altera a pasta", true);
    let falhouNoBanco = false;
    try { await db.query(`INSERT INTO financeiro_biblioteca_pastas (cliente_id, pai_id, nome) VALUES (2, $1, 'burlar')`, [raiz.id]); } catch (_) { falhouNoBanco = true; }
    ok("o banco também recusa pasta-pai de outro cliente (FK composta)", falhouNoBanco);

    const ren = (await svc.atualizarPasta({ clienteId: 1, pastaId: sub.id, nome: "Q4 2026", paiId: null, userId: 2 }, deps)).pasta;
    ok("renomeia e move para a raiz", ren.nome === "Q4 2026" && ren.paiId === null);
    const arq = (await svc.atualizarPasta({ clienteId: 1, pastaId: raiz.id, arquivada: true, userId: 2 }, deps)).pasta;
    ok("arquiva pasta (não apaga)", arq.arquivada === true);

    await svc.organizarItem({ clienteId: 1, tipo: "entrega", itemId: 101, pastaId: sub.id, userId: 1 }, deps);
    await svc.organizarItem({ clienteId: 1, tipo: "cenario", itemId: 300, pastaId: sub.id, userId: 1 }, deps);
    await svc.organizarItem({ clienteId: 1, tipo: "entrega", itemId: 100, arquivado: true, userId: 1 }, deps);
    const it = await svc.organizarItem({ clienteId: 1, tipo: "entrega", itemId: 101, arquivado: true, userId: 1 }, deps);
    ok("arquivar mantém a pasta do item", it.item.pastaId === sub.id && it.item.arquivado === true);
    const volta = await svc.organizarItem({ clienteId: 1, tipo: "entrega", itemId: 101, pastaId: null, arquivado: false, userId: 1 }, deps);
    ok("tirar da pasta e recuperar", volta.item.pastaId === null && volta.item.arquivado === false);

    await espera(svc.organizarItem({ clienteId: 1, tipo: "entrega", itemId: 200, pastaId: sub.id }, deps), "ITEM_NAO_ENCONTRADO");
    ok("fechamento de outro cliente não entra na Biblioteca deste", true);
    await espera(svc.organizarItem({ clienteId: 1, tipo: "cenario", itemId: 301, arquivado: true }, deps), "ITEM_NAO_ENCONTRADO");
    ok("cenário de outro cliente não entra", true);
    await espera(svc.organizarItem({ clienteId: 1, tipo: "entrega", itemId: 102, arquivado: true }, deps), "ITEM_NAO_ENCONTRADO");
    ok("documento que não é fechamento não entra", true);
    await espera(svc.organizarItem({ clienteId: 1, tipo: "entrega", itemId: 100, pastaId: outra.id }, deps), "PASTA_NAO_ENCONTRADA");
    ok("item não vai para pasta de outro cliente", true);

    const depois = await svc.listarBiblioteca({ clienteId: 1 }, deps);
    ok("a listagem devolve pastas e organização só deste cliente",
      depois.pastas.length === 3 && !depois.pastas.some((p) => p.nome === "Do cliente dois") && depois.itens.length === 3);
    const dois = await svc.listarBiblioteca({ clienteId: 2 }, deps);
    ok("o outro cliente não vê as pastas nem a organização deste", dois.pastas.length === 1 && dois.itens.length === 0);

    ok("nenhum fechamento ou cenário foi alterado (impressão antes = depois)", (await impressao(db)) === antes);

    // Exclusão permanente do cliente: a organização vai junto, sem bloquear.
    await db.query("DELETE FROM clientes WHERE id = 1");
    const resto = await db.query("SELECT (SELECT count(*) FROM financeiro_biblioteca_pastas WHERE cliente_id = 1)::int AS p, (SELECT count(*) FROM financeiro_biblioteca_itens WHERE cliente_id = 1)::int AS i");
    ok("excluir o cliente apaga a organização dele em cascata (purge não bloqueia)", resto.rows[0].p === 0 && resto.rows[0].i === 0);
  } finally {
    await db.end();
    await adm.query(`DROP DATABASE IF EXISTS ${nome}`);
    await adm.end();
  }
  console.log(`financeiroBiblioteca.postgres.test.js: ${checks} verificações OK`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
