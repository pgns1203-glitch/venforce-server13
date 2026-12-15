// E6 (migration 20261215) + E3 (simulador) contra PostgreSQL REAL. Fora do
// `npm test`: precisa de um PostgreSQL local descartável.
//
//   SHOPEE_FECHAMENTO_TEST_DATABASE_URL=postgres://vf@127.0.0.1:57690/vf_shopee_fechamento_test_e6 \
//   node tests/financeiroCenariosRevisoes.postgres.cjs
//
// Cria e apaga o próprio database. Só aceita host local e nome
// vf_shopee_fechamento_test_*. Shopee FALSA (snapshot sintético).
const assert = require("assert");
const fs = require("fs");
const path = require("path");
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
    cobertura: { pedidosListados: 4, pedidosNoSnapshot: 4, comDetalhe: 4, comEscrow: 4, pedidosComErro: [] },
    erros: [], avisos: [],
    pedidos: [
      ped("A", "COMPLETED", { order_income: oi(80, [it(1, 100)]) }),
      ped("B", "COMPLETED", { order_income: oi(40, [it(2, 50)]) }),
      ped("C", "SHIPPED", { order_income: oi(16, [it(2, 20)]) }),
      ped("D", "COMPLETED", { order_income: oi(25, [it(3, 30)]) }), // item 3 sem custo na base
    ],
  };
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
      INSERT INTO users (id, nome, role) VALUES (1, 'Admin', 'admin'), (2, 'Gestora', 'user');
      CREATE TABLE clientes (id SERIAL PRIMARY KEY, slug TEXT UNIQUE, nome TEXT, ativo BOOLEAN DEFAULT true);
      CREATE TABLE cliente_contas (id SERIAL PRIMARY KEY, cliente_id INTEGER REFERENCES clientes(id), nome TEXT, marketplace TEXT, ativo BOOLEAN DEFAULT true, external_account_id TEXT);
      INSERT INTO clientes (id, slug, nome) VALUES (1, 'cli', 'Cliente'), (2, 'outro', 'Outro');
      INSERT INTO cliente_contas (id, cliente_id, nome, marketplace, external_account_id) VALUES (7, 1, 'Shopee 1', 'shopee', '55'), (8, 2, 'Shopee 2', 'shopee', '56');
    `);
    const schema = require("../services/schema/schemaEnsure");
    await schema.ensureEntregasClienteSchema(pool);

    // ── Migration ──────────────────────────────────────────────────────────
    eq("antes: shopee_fechamento_calculos ausente", (await pool.query("SELECT to_regclass('public.shopee_fechamento_calculos') AS t")).rows[0].t, null);
    await schema.ensureFinanceiroCenariosRevisoesSchema(pool);
    await schema.ensureFinanceiroCenariosRevisoesSchema(pool);
    await pool.query(fs.readFileSync(path.join(__dirname, "..", "sql", "migrations", "20261215_financeiro_cenarios_revisoes.sql"), "utf8"));
    ok("migration idempotente (3 aplicações) e garante a 20261211 antes (FK dos cálculos)", true);
    const fks = await pool.query(
      `SELECT conname, confrelid::regclass::text AS alvo, confdeltype FROM pg_constraint
        WHERE conrelid IN ('entregas_cliente_revisoes'::regclass, 'shopee_fechamento_cenarios'::regclass) AND contype = 'f' ORDER BY 1`
    );
    eq("FKs com cascata: entrega, cálculo e Conta", fks.rows.map((r) => [r.alvo, r.confdeltype]), [["entregas_cliente", "c"], ["cliente_contas", "c"], ["shopee_fechamento_calculos", "c"]]);
    const idx = await pool.query("SELECT indexname FROM pg_indexes WHERE tablename IN ('entregas_cliente_revisoes','shopee_fechamento_cenarios') ORDER BY 1");
    eq("índices", idx.rows.map((r) => r.indexname), ["ecr_entrega_revisao_uniq", "entregas_cliente_revisoes_pkey", "idx_ecr_entrega", "idx_sfcen_calculo", "idx_sfcen_conta_competencia", "shopee_fechamento_cenarios_pkey"]);
    const inv = schema.MIGRATIONS_INVENTARIO.find((m) => m.arquivo === "20261215_financeiro_cenarios_revisoes.sql");
    ok("inventário: aditiva, automática, com rollback", inv && inv.auto === true && /DROP TABLE/.test(inv.rollback));

    // ── Revisões das entregas ──────────────────────────────────────────────
    const ent = require("../services/entregasClienteService");
    const corpo = (marca, extra = {}) => ({
      tipo: "fechamento_mensal", titulo: "Fechamento Financeiro", periodo: "2026-10", cliente_id: 1, cliente_conta_id: 7,
      payload_json: { versao: 1, cliente: { slug: "cli" }, metadados: { fonteVendas: "planilha" }, summary: { finalResult: marca } }, ...extra,
    });
    const r1 = await ent.criarEntrega({ userId: 1, body: corpo(100) });
    await ent.criarEntrega({ userId: 2, body: corpo(200, { substituir: true }) });
    const revs = await pool.query("SELECT revisao, substituida_por, payload_json->'summary'->>'finalResult' AS f, periodo, cliente_conta_id FROM entregas_cliente_revisoes WHERE entrega_id = $1", [r1.entrega.id]);
    eq("substituir rascunho guarda a versão anterior inteira (revisão 1, quem substituiu)", revs.rows.map((r) => [r.revisao, r.substituida_por, r.f, r.periodo, r.cliente_conta_id]), [[1, 2, "100", "2026-10", 7]]);
    eq("a entrega tem o conteúdo novo", (await pool.query("SELECT payload_json->'summary'->>'finalResult' AS f FROM entregas_cliente WHERE id = $1", [r1.entrega.id])).rows[0].f, "200");
    await ent.atualizarEntrega({ idRaw: r1.entrega.id, body: { status: "rascunho" }, userId: 1 });
    await ent.atualizarEntrega({ idRaw: r1.entrega.id, body: { payload_json: corpo(200).payload_json }, userId: 1 });
    eq("PATCH sem mudar o conteúdo não cria revisão", (await pool.query("SELECT count(*)::int AS n FROM entregas_cliente_revisoes")).rows[0].n, 1);
    await ent.atualizarEntrega({ idRaw: r1.entrega.id, body: { payload_json: corpo(300).payload_json }, userId: 1 });
    const lista = await ent.listarRevisoesEntrega({ idRaw: r1.entrega.id });
    eq("listar revisões: mais nova primeiro, com quem substituiu", lista.revisoes.map((r) => [r.revisao, r.substituidaPor && r.substituidaPor.nome, r.fonteVendas]), [[2, "Admin", "planilha"], [1, "Gestora", "planilha"]]);
    eq("ler revisão 1 devolve o conteúdo original", (await ent.lerRevisaoEntrega({ idRaw: r1.entrega.id, revisaoRaw: 1 })).revisao.payload_json.summary.finalResult, 100);
    await rejeita("revisão inexistente → 404", () => ent.lerRevisaoEntrega({ idRaw: r1.entrega.id, revisaoRaw: 9 }), (e) => e.statusCode === 404);
    await rejeita("revisão é imutável (UPDATE recusado)", () => pool.query("UPDATE entregas_cliente_revisoes SET motivo = 'x'"), (e) => /imutavel/.test(e.message));
    // Entrega que já teve link: não é reescrita (nova linha), logo não gera revisão
    await pool.query("UPDATE entregas_cliente SET token_publico = 'tok-e6', publicado = true WHERE id = $1", [r1.entrega.id]);
    const nova = await ent.criarEntrega({ userId: 1, body: corpo(400, { substituir: true }) });
    ok("com link: substituir cria entrega nova e não mexe na antiga", nova.entrega.id !== r1.entrega.id);
    eq("com link: nenhuma revisão nova", (await pool.query("SELECT count(*)::int AS n FROM entregas_cliente_revisoes")).rows[0].n, 2);
    await pool.query("DELETE FROM entregas_cliente WHERE id = $1", [r1.entrega.id]);
    eq("excluir a entrega leva as revisões (sem órfãs)", (await pool.query("SELECT count(*)::int AS n FROM entregas_cliente_revisoes")).rows[0].n, 0);

    // ── Cenários ──────────────────────────────────────────────────────────
    const svc = require("../services/shopee/fechamento/fechamentoShopeeApiService");
    const cen = require("../services/shopee/fechamento/cenariosShopeeService");
    const { resolverClientePorIdOuSlug, obterConta } = require("../services/clienteContas/clienteContaService");
    let chamadasBase = 0;
    const deps = {
      db: pool,
      now: () => Date.parse("2026-12-15T15:00:00Z"),
      resolverClientePorIdOuSlug,
      obterConta,
      contaLiberada: (id) => [7, 8].includes(Number(id)),
      readLiveConfig: () => ({ configured: true, faltando: [] }),
      lerGrantLive: async () => ({ status: "active", shop_id: 55, access_token_expires_at: new Date(Date.parse("2026-12-15T18:00:00Z")) }),
      buildCostRowsFromBase: async () => {
        chamadasBase += 1;
        return { base: { id: 3, slug: "b", nome: "Base" }, costRows: [
          { "id do item": "1", "id model": "", sku: "", custo: 40, imposto: 10 },
          { "id do item": "2", "id model": "", sku: "", custo: 10, imposto: 10 },
        ] };
      },
      criarTokenProvider: () => ({}),
      createShopeeShopApi: () => ({}),
      extrair: async ({ conta }) => snapshotDe(conta.id),
    };
    const P = { clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11" };
    const ajustes = { ads: "12,50", fullCost: "0" };
    const proc = await svc.gerarFechamentoShopeeApi({ ...P, origem: "shopee", ajustesRaw: ajustes, userId: 1 }, deps);
    const s1 = await svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: proc.extracao.id, ajustesRaw: ajustes, resultadoSha256Raw: proc.resultadoSha256, userId: 1 }, deps);
    const calcAntes = (await pool.query("SELECT count(*)::int AS n FROM shopee_fechamento_calculos")).rows[0].n;
    const entregaAntes = (await pool.query("SELECT payload_json FROM entregas_cliente WHERE id = $1", [s1.entrega.id])).rows[0].payload_json;
    const basesAntes = chamadasBase;
    const C = { ...P, calculoIdRaw: s1.calculo.id };

    const ref = await cen.simularCenarioShopee({ ...C, parametros: {} }, deps);
    eq("sem parâmetros: cenário = versão (LC, final)", [ref.cenario.resumo.lc, ref.cenario.resumo.resultadoFinal], [proc.summary.contributionProfitTotal, proc.summary.finalResult]);
    eq("referência: LC 55 (só itens com custo), final 42,50", [ref.referencia.resumo.lc, ref.referencia.resumo.resultadoFinal], [55, 42.5]);
    const massa = await cen.simularCenarioShopee({ ...C, parametros: { custoEmMassaPercent: "10" } }, deps);
    eq("custos +10%: CMV 55, LC 50", [massa.cenario.resumo.cmv, massa.cenario.resumo.lc], [-55, 50]);
    const aliq = await cen.simularCenarioShopee({ ...C, parametros: { aliquotaImposto: "20" } }, deps);
    eq("alíquota única 20%: impostos 30, LC 40", [aliq.cenario.resumo.impostos, aliq.cenario.resumo.lc], [-30, 40]);
    const ind = await cen.simularCenarioShopee({ ...C, parametros: { custoEmMassaPercent: "10", custos: [{ itemId: "2", modelId: "", custo: "20" }] } }, deps);
    eq("custo individual vence o ajuste geral: CMV 44+20, LC (80−44−10)+(40−20−5) = 41", [ind.cenario.resumo.cmv, ind.cenario.resumo.lc], [-64, 41]);
    const novoProduto = await cen.simularCenarioShopee({ ...C, parametros: { custos: [{ itemId: "3", custo: "10" }] } }, deps);
    eq("produto sem custo na base entra no LC do cenário (imposto da alíquota mais frequente: 10%)", [novoProduto.cenario.resumo.lc, novoProduto.cenario.resumo.receitaSemCusto], [55 + (25 - 10 - 3), 0]);
    ok("premissa explícita para a alíquota usada", novoProduto.premissas.some((p) => /alíquota mais frequente da base \(10%\)/.test(p)));
    const desp = await cen.simularCenarioShopee({ ...C, parametros: { ads: "20", fullCost: "5", despesasAdicionais: "3" } }, deps);
    eq("Ads, FULL e despesas adicionais: final = 55 − 20 − 5 − 3", [desp.cenario.resumo.lc, desp.cenario.resumo.resultadoFinal], [55, 27]);
    await rejeita("custo individual vazio não vira zero", () => cen.simularCenarioShopee({ ...C, parametros: { custos: [{ itemId: "2", custo: "" }] } }, deps), (e) => e.code === "PARAMETRO_INVALIDO");
    await rejeita("alíquota acima de 100% recusada", () => cen.simularCenarioShopee({ ...C, parametros: { aliquotaImposto: "120" } }, deps), (e) => e.code === "PARAMETRO_INVALIDO");
    ok("simular não chamou a base de custos atual (usa a congelada)", chamadasBase === basesAntes);

    await rejeita("salvar com impressão diferente → 409", () => cen.salvarCenarioShopee({ ...C, parametros: { custoEmMassaPercent: "10" }, nomeRaw: "Custos +10%", resultadoSha256Raw: aliq.resultadoSha256, userId: 2 }, deps), (e) => e.code === "RESULTADO_DIVERGENTE");
    await rejeita("salvar sem nada simulado → 400", () => cen.salvarCenarioShopee({ ...C, parametros: {}, nomeRaw: "Igual", resultadoSha256Raw: ref.resultadoSha256 }, deps), (e) => e.code === "CENARIO_VAZIO");
    await rejeita("salvar sem nome → 400", () => cen.salvarCenarioShopee({ ...C, parametros: { custoEmMassaPercent: "10" }, nomeRaw: "  ", resultadoSha256Raw: massa.resultadoSha256 }, deps), (e) => e.code === "NOME_OBRIGATORIO");
    const g1 = await cen.salvarCenarioShopee({ ...C, parametros: { custoEmMassaPercent: "10" }, nomeRaw: "Custos +10%", resultadoSha256Raw: massa.resultadoSha256, userId: 2 }, deps);
    const g2 = await cen.salvarCenarioShopee({ ...C, parametros: { ads: "20", fullCost: "5", despesasAdicionais: "3" }, nomeRaw: "Despesas", resultadoSha256Raw: desp.resultadoSha256, userId: 1 }, deps);
    eq("cenário gravado: versão, parâmetros esparsos, resumo, autor", [g1.cenario.calculoId, g1.cenario.parametros, g1.cenario.resumo.lc, g1.cenario.criadoPor.nome], [s1.calculo.id, { custoEmMassaPercent: 10 }, 50, "Gestora"]);
    eq("salvar cenário não grava cálculo nem mexe na entrega", [(await pool.query("SELECT count(*)::int AS n FROM shopee_fechamento_calculos")).rows[0].n, (await pool.query("SELECT payload_json FROM entregas_cliente WHERE id = $1", [s1.entrega.id])).rows[0].payload_json], [calcAntes, entregaAntes]);
    const tam = await pool.query("SELECT octet_length(parametros_json::text) + octet_length(resumo_json::text) AS b FROM shopee_fechamento_cenarios WHERE id = $1", [g1.cenario.id]);
    ok("cenário não duplica pedidos/extração (registro pequeno)", Number(tam.rows[0].b) < 4000);

    const ab = await cen.abrirCenarioShopee({ ...P, cenarioIdRaw: g1.cenario.id }, deps);
    eq("reabrir: recalcula da versão e confere a impressão", [ab.integro, ab.salvo.nome, ab.cenario.resumo.lc], [true, "Custos +10%", 50]);
    await rejeita("cenário lido por outra Conta → 404", () => cen.abrirCenarioShopee({ clienteSlugRaw: "outro", clienteContaIdRaw: 8, periodoRaw: "2026-11", cenarioIdRaw: g1.cenario.id }, deps), (e) => e.code === "CENARIO_NAO_ENCONTRADO");
    await rejeita("cenário de outra competência → 404", () => cen.abrirCenarioShopee({ ...P, periodoRaw: "2026-10", cenarioIdRaw: g1.cenario.id }, deps), (e) => e.code === "CENARIO_NAO_ENCONTRADO");
    await rejeita("simular versão de outra Conta → 404", () => cen.simularCenarioShopee({ clienteSlugRaw: "outro", clienteContaIdRaw: 8, periodoRaw: "2026-11", calculoIdRaw: s1.calculo.id, parametros: {} }, deps), (e) => e.code === "CALCULO_NAO_ENCONTRADO");

    const ren = await cen.atualizarCenarioShopee({ ...P, cenarioIdRaw: g1.cenario.id, nomeRaw: "Fornecedor +10%", userId: 1 }, deps);
    eq("renomear: nome e quem alterou", [ren.cenario.nome, ren.cenario.atualizadoPor.nome, ren.cenario.parametros], ["Fornecedor +10%", "Admin", { custoEmMassaPercent: 10 }]);
    await cen.atualizarCenarioShopee({ ...P, cenarioIdRaw: g2.cenario.id, arquivado: true, userId: 1 }, deps);
    eq("arquivado some da lista padrão", (await cen.listarCenariosShopee(P, deps)).cenarios.map((c) => c.nome), ["Fornecedor +10%"]);
    eq("com arquivados: os dois, mais novo primeiro", (await cen.listarCenariosShopee({ ...P, incluirArquivados: true }, deps)).cenarios.map((c) => [c.nome, c.arquivado]), [["Despesas", true], ["Fornecedor +10%", false]]);
    await cen.atualizarCenarioShopee({ ...P, cenarioIdRaw: g2.cenario.id, arquivado: false, userId: 1 }, deps);
    eq("recuperar: volta para a lista", (await cen.listarCenariosShopee(P, deps)).cenarios.length, 2);
    await rejeita("parâmetros gravados não mudam (trigger)", () => pool.query("UPDATE shopee_fechamento_cenarios SET parametros_json = '{\"ads\":1}' WHERE id = $1", [g1.cenario.id]), (e) => /só nome e arquivamento/.test(e.message));
    await rejeita("nome vazio recusado também no banco", () => pool.query("UPDATE shopee_fechamento_cenarios SET nome = '  ' WHERE id = $1", [g1.cenario.id]), (e) => e.code === "23514");

    // ── E5: simulação de preços (tipo precos) ───────────────────────────
    const pr = await cen.simularPrecosShopee({ ...C, parametros: { regras: [{ tipo: "percentual", valor: "10", itens: ["1|"] }] } }, deps);
    const p1 = pr.produtos.find((x) => x.chave === "1|");
    eq("preço +10%: realizado 100 → 110; líquido 80 → 88 (taxa efetiva 20%); LC 30 → 37", [p1.realizado.preco, p1.projetado.preco, p1.projetado.receitaLiquida, p1.realizado.lc, p1.projetado.lc], [100, 110, 88, 30, 37]);
    eq("impacto total estimado no LC: +7", [pr.totais.impactoLc, pr.totais.produtosAlterados], [7, 1]);
    const pm = await cen.simularPrecosShopee({ ...C, parametros: { regras: [{ tipo: "margem", valor: "50", itens: ["1|", "3|"] }] } }, deps);
    eq("MC alvo 50%: preço 200, MC projetada 50%", [pm.produtos.find((x) => x.chave === "1|").projetado.preco, pm.produtos.find((x) => x.chave === "1|").projetado.mc], [200, 0.5]);
    ok("produto sem custo selecionado: avisado e não projetado", pm.avisos.some((a) => /sem custo/.test(a)) && !pm.produtos.find((x) => x.chave === "3|").projetado);
    ok("premissas explícitas (volume, taxa efetiva, nunca altera preço real)", pm.premissas.some((x) => /Mesmo volume/.test(x)) && pm.premissas.some((x) => /taxa efetiva/.test(x)) && pm.premissas.some((x) => /nenhum preço é alterado/.test(x)));
    const so = await cen.simularPrecosShopee({ ...C, parametros: {} }, deps);
    eq("sem regras: só o realizado, nada projetado", [so.totais.produtosAlterados, so.totais.impactoLc, so.produtos.find((x) => x.chave === "1|").realizado.lc], [0, 0, 30]);
    await rejeita("salvar cenário de preços sem alteração → 400", () => cen.salvarCenarioShopee({ ...C, tipoRaw: "precos", parametros: {}, nomeRaw: "Nada", resultadoSha256Raw: so.resultadoSha256 }, deps), (e) => e.code === "CENARIO_VAZIO");
    const gp = await cen.salvarCenarioShopee({ ...C, tipoRaw: "precos", parametros: { regras: [{ tipo: "percentual", valor: "10", itens: ["1|"] }] }, nomeRaw: "Item 1 +10%", resultadoSha256Raw: pr.resultadoSha256, userId: 2 }, deps);
    eq("cenário de preços gravado com tipo e totais", [gp.cenario.tipo, gp.cenario.resumo.impactoLc], ["precos", 7]);
    eq("lista por tipo separa preços de fechamento", [(await cen.listarCenariosShopee({ ...P, tipoRaw: "precos" }, deps)).cenarios.map((c) => c.nome), (await cen.listarCenariosShopee({ ...P, tipoRaw: "fechamento" }, deps)).cenarios.length], [["Item 1 +10%"], 2]);
    const abp = await cen.abrirCenarioShopee({ ...P, cenarioIdRaw: gp.cenario.id }, deps);
    eq("reabrir cenário de preços: recalcula e confere", [abp.integro, abp.tipo, abp.totais.impactoLc], [true, "precos", 7]);
    const val = await cen.validarTaxasPrecosShopee(P, deps);
    eq("validação nos meses salvos: 1 competência, taxa do item 1 = 20%", [val.competencias.map((c) => c.competencia), val.produtos["1|"].meses[0].taxaEfetiva, val.produtos["1|"].confianca], [["2026-11"], 0.2, "um mês"]);

    // A Conta some → cenários vão junto
    await pool.query("DELETE FROM entregas_cliente");
    await pool.query("DELETE FROM cliente_contas WHERE id = 7");
    eq("excluir a Conta apaga os cenários dela", (await pool.query("SELECT count(*)::int AS n FROM shopee_fechamento_cenarios")).rows[0].n, 0);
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
