// Fechamento Shopee via API — persistência contra PostgreSQL REAL. Fora do
// `npm test`: precisa de um PostgreSQL local descartável.
//
//   SHOPEE_FECHAMENTO_TEST_DATABASE_URL=postgres://vf@127.0.0.1:57690/vf_shopee_fechamento_test_1 \
//   node tests/shopeeFechamentoApiPersistencia.postgres.cjs
//
// Cria e apaga o próprio database. Só aceita host local e nome
// vf_shopee_fechamento_test_*. Shopee FALSA (snapshot sintético). Usa o serviço
// de entregas REAL (entregas_cliente) para provar salvar → reabrir → substituir.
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
// O pool global do backend (config/database) aponta para o database de teste.
process.env.DATABASE_URL = url;
delete process.env.PGSSLMODE;

let checks = 0;
function eq(label, a, b) {
  assert.deepStrictEqual(a, b, `${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
function ok(label, cond) {
  assert.ok(cond, label);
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

function oi(escrow, itens) {
  const preco = itens.reduce((s, i) => s + i.discounted_price, 0);
  return { escrow_amount: escrow, escrow_amount_after_adjustment: escrow, order_discounted_price: preco, commission_fee: 1, service_fee: 1, items: itens };
}
function it(itemId, preco) {
  return { item_id: itemId, model_id: 0, item_sku: "", model_sku: "", item_name: `P${itemId}`, discounted_price: preco, quantity_purchased: 1, discount_from_voucher_seller: 0 };
}
function snapshotDe(contaId, competencia = "2026-11") {
  const ped = (sn, status, escrow) => ({ orderSn: sn, statusLista: status, detalhe: { order_sn: sn, order_status: status, currency: "BRL", create_time: 1793600000, pay_time: 1793600100 }, escrow, escrowOrigem: "batch" });
  return {
    versao: 1, competencia, app: "erp", extraidoEm: "2026-12-01T12:00:00.000Z", conta: { id: contaId },
    liberacoes: { disponivel: true, liberacoes: { A: { payoutAmount: 80 } } },
    cobertura: { pedidosListados: 3, pedidosNoSnapshot: 3, comDetalhe: 3, comEscrow: 3, pedidosComErro: [] },
    erros: [], avisos: [],
    pedidos: [
      ped("A", "COMPLETED", { order_income: oi(80, [it(1, 100)]) }),
      ped("B", "COMPLETED", { order_income: oi(40, [it(2, 50)]) }),
      ped("C", "SHIPPED", { order_income: oi(16, [it(2, 20)]) }),
    ],
  };
}

async function main() {
  const admin = new Pool({ connectionString: adminUrl.toString() });
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  // config/database força SSL (produção); o PG local descartável não tem.
  // O MESMO módulo é trocado no cache, então o serviço de entregas real usa
  // este pool — e nenhum caminho alcança outro banco.
  const pool = new Pool({ connectionString: url });
  const dbPath = require.resolve("../config/database");
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool };
  try {
    await pool.query(`
      CREATE TABLE users (id SERIAL PRIMARY KEY, nome TEXT, role TEXT, ativo BOOLEAN DEFAULT true);
      INSERT INTO users (id, nome, role) VALUES (1, 'Admin', 'admin');
      CREATE TABLE clientes (id SERIAL PRIMARY KEY, slug TEXT UNIQUE, nome TEXT, ativo BOOLEAN DEFAULT true);
      CREATE TABLE cliente_contas (id SERIAL PRIMARY KEY, cliente_id INTEGER REFERENCES clientes(id), nome TEXT, marketplace TEXT, ativo BOOLEAN DEFAULT true, external_account_id TEXT);
      INSERT INTO clientes (id, slug, nome) VALUES (1, 'cli', 'Cliente'), (2, 'outro', 'Outro');
      INSERT INTO cliente_contas (id, cliente_id, nome, marketplace, external_account_id) VALUES (7, 1, 'Shopee 1', 'shopee', '55'), (8, 2, 'Shopee 2', 'shopee', '56'), (9, 1, 'Shopee 3', 'shopee', '57');
    `);
    const repo = require("../services/shopee/fechamento/fechamentoShopeeApiRepository");
    const { ensureShopeeFechamentoApiSchema, ensureEntregasClienteSchema } = require("../services/schema/schemaEnsure");

    // Leitura antes do primeiro uso: sem tabela, sem DDL.
    eq("leitura sem tabela devolve null", await repo.ultimaExtracao(pool, { clienteContaId: 7, competencia: "2026-11" }), null);
    const antes = await pool.query("SELECT to_regclass('public.shopee_fechamento_extracoes') AS t");
    eq("leitura não cria tabela (sem DDL em GET)", antes.rows[0].t, null);

    await ensureShopeeFechamentoApiSchema(pool);
    await ensureShopeeFechamentoApiSchema(pool);
    const mig = require("fs").readFileSync(require("path").join(__dirname, "..", "sql", "migrations", "20261211_shopee_fechamento_api_persistencia.sql"), "utf8");
    await pool.query(mig); // idempotente mesmo aplicada crua de novo
    ok("migration idempotente (3 aplicações)", true);
    const fks = await pool.query("SELECT conname FROM pg_constraint WHERE conname IN ('sfe_cliente_conta_fk','sfc_cliente_conta_fk') ORDER BY 1");
    eq("FKs para cliente_contas criadas", fks.rows.map((r) => r.conname), ["sfc_cliente_conta_fk", "sfe_cliente_conta_fk"]);

    // Extrações
    const e1 = await repo.gravarExtracao(pool, { clienteContaId: 7, competencia: "2026-11", app: "erp", shopId: "55", snapshot: snapshotDe(7), criadoPor: 1 });
    const e2 = await repo.gravarExtracao(pool, { clienteContaId: 7, competencia: "2026-11", app: "erp", shopId: "55", snapshot: { ...snapshotDe(7), extraidoEm: "2026-12-02T12:00:00.000Z" } });
    await repo.gravarExtracao(pool, { clienteContaId: 7, competencia: "2026-10", app: "erp", shopId: "55", snapshot: snapshotDe(7, "2026-10") });
    eq("contagens e integral gravados", [e1.pedidosTotal, e1.pedidosComFinanceiro, e1.integral], [3, 3, true]);
    const ult = await repo.ultimaExtracao(pool, { clienteContaId: 7, competencia: "2026-11" });
    eq("última extração = a mais recente da competência", ult.id, e2.id);
    const lida = await repo.lerExtracao(pool, { id: e1.id, clienteContaId: 7, competencia: "2026-11" });
    eq("snapshot volta idêntico (gzip + sha256)", lida.snapshot, snapshotDe(7));
    eq("extração de outra Conta não é servida", await repo.lerExtracao(pool, { id: e1.id, clienteContaId: 8, competencia: "2026-11" }), null);
    eq("extração de outra competência não é servida", await repo.lerExtracao(pool, { id: e1.id, clienteContaId: 7, competencia: "2026-10" }), null);
    const bytes = await pool.query("SELECT octet_length(snapshot_gz) AS gz, snapshot_bytes AS cru FROM shopee_fechamento_extracoes WHERE id = $1", [e1.id]);
    ok("snapshot gravado comprimido", Number(bytes.rows[0].gz) < Number(bytes.rows[0].cru));
    await rejeita("UPDATE em extração recusado (imutável)", () => pool.query("UPDATE shopee_fechamento_extracoes SET integral = false WHERE id = $1", [e1.id]), (e) => /imutavel/.test(e.message));
    await rejeita("app diferente de erp recusado", () => repo.gravarExtracao(pool, { clienteContaId: 7, competencia: "2026-11", app: "marketing", snapshot: snapshotDe(7) }), (e) => e.code === "23514");
    await rejeita("competência inválida recusada", () => repo.gravarExtracao(pool, { clienteContaId: 7, competencia: "2026-13", app: "erp", snapshot: snapshotDe(7) }), (e) => e.code === "23514");
    await rejeita("Conta inexistente recusada (FK)", () => repo.gravarExtracao(pool, { clienteContaId: 999, competencia: "2026-11", app: "erp", snapshot: snapshotDe(999) }), (e) => e.code === "23503");

    // Serviço inteiro sobre o banco real + entregas reais
    await ensureEntregasClienteSchema(pool);
    const svc = require("../services/shopee/fechamento/fechamentoShopeeApiService");
    const { resolverClientePorIdOuSlug, obterConta } = require("../services/clienteContas/clienteContaService");
    let custo1 = 40;
    let chamadasShopee = 0;
    const deps = {
      db: pool,
      now: () => Date.parse("2026-12-11T15:00:00Z"),
      resolverClientePorIdOuSlug,
      obterConta,
      contaLiberada: (id) => [7, 8].includes(Number(id)),
      readLiveConfig: () => ({ configured: true, faltando: [] }),
      lerGrantLive: async () => ({ status: "active", shop_id: 55, access_token_expires_at: new Date(Date.parse("2026-12-11T18:00:00Z")) }),
      buildCostRowsFromBase: async () => ({ base: { id: 3, slug: "b", nome: "Base" }, costRows: [
        { "id do item": "1", "id model": "", sku: "", custo: custo1, imposto: 10 },
        { "id do item": "2", "id model": "", sku: "", custo: 10, imposto: 10 },
      ] }),
      criarTokenProvider: () => ({}),
      createShopeeShopApi: () => ({}),
      extrair: async ({ conta }) => { chamadasShopee += 1; return snapshotDe(conta.id); },
    };
    const P = { clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11" };
    const nova = await svc.gerarFechamentoShopeeApi({ ...P, origem: "shopee", userId: 1 }, deps);
    ok("nova extração gravada no banco", nova.extracao && nova.extracao.id > e2.id && chamadasShopee === 1);
    const ajustes = { ads: "12,50", venforce: "0", fullCost: "0" };
    const proc = await svc.gerarFechamentoShopeeApi({ ...P, origem: "salva", ajustesRaw: ajustes }, deps);
    eq("processar com extração salva não chama a Shopee", chamadasShopee, 1);
    const s1 = await svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: proc.extracao.id, ajustesRaw: ajustes, resultadoSha256Raw: proc.resultadoSha256, userId: 1 }, deps);
    const ent = await pool.query("SELECT id, cliente_id, cliente_conta_id, periodo, status, payload_json FROM entregas_cliente WHERE id = $1", [s1.entrega.id]);
    const linha = ent.rows[0];
    eq("entrega real gravada (cliente, conta, competência, rascunho)", [linha.cliente_id, linha.cliente_conta_id, linha.periodo, linha.status], [1, 7, "2026-11", "rascunho"]);
    eq("entrega aponta o cálculo gravado", linha.payload_json.metadados.shopeeApi.calculoId, s1.calculo.id);
    eq("entrega grava o resultado final visto", linha.payload_json.summary.finalResult, proc.summary.finalResult);
    ok("payload_json sem snapshot cru nem base", !/order_income|escrow_amount|"costRows"/.test(JSON.stringify(linha.payload_json)));
    const calc = await pool.query("SELECT extracao_id, base_id, octet_length(custos_gz) > 0 AS tem_custos, ajustes_json, resumo_json FROM shopee_fechamento_calculos WHERE id = $1", [s1.calculo.id]);
    eq("cálculo: extração, base e custos congelados", [Number(calc.rows[0].extracao_id), calc.rows[0].base_id, calc.rows[0].tem_custos], [proc.extracao.id, 3, true]);
    eq("cálculo: ajustes gravados (taxa Venforce não é mais gravada)", calc.rows[0].ajustes_json, { ads: 12.5, affiliates: null, fullCost: 0 });

    await rejeita("salvar de novo → 409 ENTREGA_JA_EXISTE com entregaId", () => svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: proc.extracao.id, ajustesRaw: ajustes, resultadoSha256Raw: proc.resultadoSha256 }, deps),
      (e) => e.statusCode === 409 && e.code === "ENTREGA_JA_EXISTE" && e.payload.entregaId === s1.entrega.id);
    const s2 = await svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: proc.extracao.id, ajustesRaw: ajustes, resultadoSha256Raw: proc.resultadoSha256, substituir: true }, deps);
    eq("substituir rascunho atualiza a MESMA entrega e o MESMO cálculo", [s2.entrega.id, s2.calculo.id], [s1.entrega.id, s1.calculo.id]);
    const nCalc = await pool.query("SELECT count(*)::int AS n FROM shopee_fechamento_calculos");
    eq("nenhum cálculo órfão", nCalc.rows[0].n, 1);

    custo1 = 70; // a base muda depois do salvamento
    const reaberto = await svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: s1.calculo.id, incluirExcel: true }, deps);
    eq("reabrir: mesmo resultado salvo apesar da base nova", [reaberto.resultadoSha256, reaberto.summary.contributionProfitTotal], [proc.resultadoSha256, proc.summary.contributionProfitTotal]);
    ok("reabrir: Excel do salvo gerado", reaberto.excelBase64.length > 100);
    const novoCalc = await svc.gerarFechamentoShopeeApi({ ...P, origem: "salva", ajustesRaw: ajustes }, deps);
    ok("recalcular com a base nova (sem Shopee) muda o LC", novoCalc.summary.contributionProfitTotal < proc.summary.contributionProfitTotal && chamadasShopee === 1);
    await rejeita("cálculo lido por outra Conta → 404", () => svc.obterCalculoShopeeApi({ clienteSlugRaw: "outro", clienteContaIdRaw: 8, periodoRaw: "2026-11", calculoIdRaw: s1.calculo.id }, deps), (e) => e.code === "CALCULO_NAO_ENCONTRADO");
    // E2 — versões sobre o banco real
    const s3 = await svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: novoCalc.extracao.id, ajustesRaw: ajustes, resultadoSha256Raw: novoCalc.resultadoSha256, substituir: true, userId: 1 }, deps);
    ok("nova versão com a base nova: cálculo novo, mesma entrega", s3.calculo.id !== s1.calculo.id && s3.entrega.id === s1.entrega.id);
    const vers = await svc.listarVersoesShopeeApi(P, deps);
    eq("versões no banco: 2, mais nova primeiro, vigente marcada", vers.versoes.map((v) => [v.numero, v.id, v.vigente]), [[2, s3.calculo.id, true], [1, s1.calculo.id, false]]);
    eq("versão traz quem salvou (users) e a extração", [vers.versoes[0].criadoPor, vers.versoes[0].extracao.pedidosTotal], [{ id: 1, nome: "Admin" }, 3]);
    eq("v2 mudou só custos", vers.versoes[0].mudancas, { vendas: false, custos: true, ajustes: false, motor: false });
    eq("entrega atual: API, não legado", [vers.entregaAtual.id, vers.entregaAtual.calculoId, vers.entregaAtual.legado, vers.entregaAtual.criadoPor.nome], [s1.entrega.id, s3.calculo.id, false, "Admin"]);
    const cmp = await svc.compararVersoesShopeeApi({ ...P, deRaw: s1.calculo.id, paraRaw: s3.calculo.id }, deps);
    eq("comparar: custo do item 1 de 40 para 70", cmp.custos.itens.map((i) => [i.item, i.custoAntes, i.custoDepois]), [["1", 40, 70]]);
    const ab = await svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: s1.calculo.id }, deps);
    const rest = await svc.salvarFechamentoShopeeApi({ ...P, restaurarCalculoIdRaw: s1.calculo.id, resultadoSha256Raw: ab.resultadoSha256, substituir: true, userId: 1 }, deps);
    const entR = await pool.query("SELECT payload_json FROM entregas_cliente WHERE id = $1", [s1.entrega.id]);
    eq("restaurar a v1: entrega volta ao cálculo e aos números da v1", [rest.calculo.id, entR.rows[0].payload_json.metadados.shopeeApi.calculoId, entR.rows[0].payload_json.summary.contributionProfitTotal], [s1.calculo.id, s1.calculo.id, proc.summary.contributionProfitTotal]);
    eq("restaurar não grava cálculo novo", (await pool.query("SELECT count(*)::int AS n FROM shopee_fechamento_calculos")).rows[0].n, 2);

    // Rascunho legado (planilha) na Conta 8: substituir só com confirmação
    const leg = await pool.query(
      `INSERT INTO entregas_cliente (tipo, titulo, cliente_id, cliente_conta_id, periodo, status, publicado, payload_json, created_by)
       VALUES ('fechamento_mensal', 'Fechamento Financeiro', 2, 8, '2026-11', 'rascunho', false, $1, 1) RETURNING id`,
      [JSON.stringify({ metadados: { fonteVendas: "planilha" }, summary: { finalResult: 123 } })]
    );
    const P8 = { clienteSlugRaw: "outro", clienteContaIdRaw: 8, periodoRaw: "2026-11" };
    const p8 = await svc.gerarFechamentoShopeeApi({ ...P8, origem: "shopee", ajustesRaw: ajustes, userId: 1 }, deps);
    const corpo8 = { ...P8, extracaoIdRaw: p8.extracao.id, ajustesRaw: ajustes, resultadoSha256Raw: p8.resultadoSha256, userId: 1 };
    eq("legado no banco é reconhecido", (await svc.listarVersoesShopeeApi(P8, deps)).entregaAtual.legado, true);
    await rejeita("substituir legado sem confirmação → 409", () => svc.salvarFechamentoShopeeApi({ ...corpo8, substituir: true }, deps), (e) => e.code === "SUBSTITUICAO_LEGADO_SEM_CONFIRMACAO" && e.payload.entregaId === leg.rows[0].id);
    eq("legado intacto após a recusa", (await pool.query("SELECT payload_json->'summary'->>'finalResult' AS f FROM entregas_cliente WHERE id = $1", [leg.rows[0].id])).rows[0].f, "123");
    await svc.salvarFechamentoShopeeApi({ ...corpo8, substituir: true, confirmarSubstituicaoLegado: true }, deps);
    const leg2 = await pool.query("SELECT payload_json->'metadados'->>'fonteVendas' AS f, payload_json->'metadados'->'shopeeApi'->'substituiu'->>'legado' AS l FROM entregas_cliente WHERE id = $1", [leg.rows[0].id]);
    eq("com confirmação: substitui e registra que era legado", [leg2.rows[0].f, leg2.rows[0].l], ["api-shopee", "true"]);

    await rejeita("Conta 9 (fora do piloto) não processa", () => svc.gerarFechamentoShopeeApi({ ...P, clienteContaIdRaw: 9, origem: "salva" }, deps), (e) => e.code === "FECHAMENTO_API_FORA_DO_PILOTO");

    // Publicação ao cliente: bloqueada no servidor até homologar o relatório público
    const { publicarEntrega } = require("../services/entregasClienteService");
    delete process.env.SHOPEE_FECHAMENTO_API_PUBLICACAO;
    await rejeita("publicar entrega Shopee API → 409 não homologada", () => publicarEntrega({ idRaw: s1.entrega.id }), (e) => e.statusCode === 409 && e.code === "PUBLICACAO_SHOPEE_API_NAO_HOMOLOGADA");
    const tok = await pool.query("SELECT publicado, token_publico FROM entregas_cliente WHERE id = $1", [s1.entrega.id]);
    eq("recusa não gera link nem publica", [tok.rows[0].publicado, tok.rows[0].token_publico], [false, null]);
    process.env.SHOPEE_FECHAMENTO_API_PUBLICACAO = "true";
    const pub = await publicarEntrega({ idRaw: s1.entrega.id });
    ok("com a flag de homologação, publica normalmente", pub.entrega.publicado === true && !!pub.entrega.token_publico);
    delete process.env.SHOPEE_FECHAMENTO_API_PUBLICACAO;

    // A Conta some → extrações e cálculos vão junto (cascata NO ACTION resolvida no statement)
    await pool.query("DELETE FROM entregas_cliente");
    await pool.query("DELETE FROM cliente_contas WHERE id = 7");
    const resto = await pool.query("SELECT (SELECT count(*) FROM shopee_fechamento_extracoes WHERE cliente_conta_id = 7)::int AS e, (SELECT count(*) FROM shopee_fechamento_calculos WHERE cliente_conta_id = 7)::int AS c");
    eq("excluir a Conta apaga extrações e cálculos dela", [resto.rows[0].e, resto.rows[0].c], [0, 0]);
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
