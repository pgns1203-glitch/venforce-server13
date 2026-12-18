// tests/financeiroVinculoIdentidade.test.js
//
// Identidade dos fechamentos salvos (auditoria de 17/12/2026). Casos reais,
// com nomes genéricos (repositório público):
//   A. cliente com conta MELI + conta Shopee e um legado (sem conta) de cada
//      marketplace no mesmo mês — a conta MELI exibia o legado Shopee (mais
//      recente/publicado) e vice-versa;
//   B. cliente com DUAS contas Shopee e dois legados Shopee no mesmo mês — as
//      duas contas exibiam o mesmo documento;
//   C. fechamento Shopee GRAVADO na conta MELI (e publicado) — exibido como
//      sendo da conta MELI;
//   D. só existe legado de OUTRO marketplace no mês — era exibido.
//   E. escrita: o servidor aceitava documento de outro marketplace, conta sem
//      competência e competência do documento diferente da entrega.

const assert = require("assert");
const pool = require("../config/database");
const servico = require("../services/entregasClienteService");
const { obterFinanceiro } = require("../services/financeiroVisaoService");
const { classificarVinculos, marketplaceDoPayload } = require("../utils/vinculoFechamento");

let checks = 0;
function ok(label, cond) {
  assert.ok(cond, `FALHOU: ${label}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
async function rejeitaCom(label, promise, codigo) {
  let erro = null;
  try { await promise; } catch (e) { erro = e; }
  assert.ok(erro, `FALHOU (nao rejeitou): ${label}`);
  assert.ok(erro.code === codigo, `FALHOU (erro inesperado): ${label} — ${erro.statusCode} ${erro.code} ${erro.message}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}

const doc = (mk, valor, extra = {}) => ({ marketplace: mk, cards: [{ chave: "resultado", label: "Resultado", valor }], ...extra });

// ── cenário de leitura: um cliente, várias contas, entregas em memória ──
function depsDe({ contas, entregas }) {
  return {
    resolverClientePorIdOuSlug: async () => ({ id: 1, slug: "cliente", nome: "Cliente", ativo: true }),
    obterConta: async (id) => {
      const c = contas.find((x) => x.id === Number(id));
      if (!c) throw Object.assign(new Error("Conta não encontrada."), { statusCode: 404 });
      return { ...c, cliente_id: 1, ativo: c.ativo !== false, nome: c.nome || `Conta ${c.id}` };
    },
    sanitizarConta: (r) => r,
    getMercadoPagoReconciliationForRange: async () => ({ ok: true }),
    // Mesmo filtro do servidor: desta conta + sem conta.
    listarEntregas: async ({ query }) => ({
      ok: true,
      entregas: entregas.filter((e) => e.cliente_conta_id == null || Number(e.cliente_conta_id) === Number(query.cliente_conta_id)),
    }),
    listarMarketplacesDasContas: async () => contas.map((c) => ({ id: c.id, marketplace: c.marketplace })),
  };
}
const ler = (cen, conta, periodo) =>
  obterFinanceiro({ clienteSlugRaw: "cliente", clienteContaIdRaw: String(conta), periodoRaw: periodo }, depsDe(cen));
const valor = (r) => r.resultado.dados?.composicao?.[0]?.valor ?? null;

async function leitura() {
  // A — MELI + Shopee, um legado de cada no mesmo mês.
  {
    const cen = {
      contas: [{ id: 21, marketplace: "meli" }, { id: 133, marketplace: "shopee" }],
      entregas: [
        { id: 501, cliente_conta_id: null, periodo: "Julho 2026", status: "publicado", publicado: true, created_at: "2026-08-04T10:00:00Z", payload_json: doc("meli", 1000.1) },
        { id: 502, cliente_conta_id: null, periodo: "Julho 2026", status: "publicado", publicado: true, created_at: "2026-08-04T11:00:00Z", payload_json: doc("shopee", 2000.2) },
      ],
    };
    const meli = await ler(cen, 21, "2026-07");
    ok("A: conta MELI exibe o legado MELI (antes exibia o Shopee, mais recente)", meli.resultado.entregaId === 501 && valor(meli) === 1000.1);
    ok("A: legado associado é declarado (origemClientLevel), não vira 'desta conta'", meli.resultado.escopoConta === false && !!meli.resultado.origemClientLevel);
    ok("A: sem 'ambiguidade' entre documentos de marketplaces diferentes", meli.resultado.ambiguidade === undefined);
    const shopee = await ler(cen, 133, "2026-07");
    ok("A: conta Shopee exibe o legado Shopee", shopee.resultado.entregaId === 502 && valor(shopee) === 2000.2);
    ok("A: relatórios da conta MELI não listam o documento Shopee", !meli.relatorios.dados.some((x) => x.id === 502));
    ok("A: relatórios marcam o vínculo do documento", meli.relatorios.dados.find((x) => x.id === 501).vinculo === "legado_associado");
  }

  // B — duas contas Shopee, dois legados Shopee no mesmo mês.
  {
    const cen = {
      contas: [{ id: 31, marketplace: "shopee" }, { id: 32, marketplace: "shopee" }],
      entregas: [
        { id: 503, cliente_conta_id: null, periodo: "Julho 2026", status: "publicado", publicado: true, created_at: "2026-08-04T10:00:00Z", payload_json: doc("shopee", 3000.3) },
        { id: 504, cliente_conta_id: null, periodo: "Julho 2026", status: "publicado", publicado: true, created_at: "2026-08-04T11:00:00Z", payload_json: doc("shopee", 4000.4) },
      ],
    };
    for (const conta of [31, 32]) {
      const r = await ler(cen, conta, "2026-07");
      ok(`B: conta ${conta} não recebe nenhum dos dois legados (publicação/data/id não decidem identidade)`, r.resultado.disponivel === false && r.resultado.entregaId === null);
      ok(`B: conta ${conta} declara os dois como sem vínculo`, (r.resultado.legadosSemVinculo || []).map((x) => x.id).sort().join(",") === "503,504");
    }
    // Um único legado, mas duas contas do marketplace: continua ambíguo.
    const um = { contas: cen.contas, entregas: [cen.entregas[0]] };
    const r = await ler(um, 31, "2026-07");
    ok("B: legado único com 2 contas Shopee continua sem vínculo", r.resultado.disponivel === false && /2 contas shopee/.test(r.resultado.legadosSemVinculo[0].motivo));
  }

  // C — fechamento Shopee gravado na conta MELI.
  {
    const cen = {
      contas: [{ id: 33, marketplace: "meli" }, { id: 34, marketplace: "shopee" }],
      entregas: [
        { id: 505, cliente_conta_id: 34, periodo: "2026-09", status: "rascunho", publicado: true, payload_json: doc("shopee", 500.5) },
        { id: 506, cliente_conta_id: 33, periodo: "2026-09", status: "publicado", publicado: true, payload_json: doc("shopee", 500.5) },
      ],
    };
    const meli = await ler(cen, 33, "2026-09");
    ok("C: conta MELI NÃO exibe o documento Shopee gravado nela", meli.resultado.disponivel === false);
    ok("C: o documento incompatível é declarado", meli.resultado.incompativeis?.[0]?.id === 506 && meli.resultado.incompativeis[0].marketplace === "shopee");
    ok("C: relatórios da conta MELI não listam o incompatível", !meli.relatorios.dados.some((x) => x.id === 506));
    const shopee = await ler(cen, 34, "2026-09");
    ok("C: conta Shopee continua com o seu documento (505)", shopee.resultado.entregaId === 505 && shopee.resultado.escopoConta === true);
  }

  // D — só legado de outro marketplace.
  {
    const cen = {
      contas: [{ id: 1, marketplace: "meli" }, { id: 130, marketplace: "shopee" }],
      entregas: [{ id: 507, cliente_conta_id: null, periodo: "Julho 2026", status: "publicado", publicado: true, payload_json: doc("meli", 800.8) }],
    };
    const r = await ler(cen, 130, "2026-07");
    ok("D: conta Shopee não exibe legado MELI", r.resultado.disponivel === false);
    ok("D: legado de outro marketplace nem aparece como 'sem vínculo' desta conta", r.resultado.legadosSemVinculo === undefined);
    const meli = await ler(cen, 1, "2026-07");
    ok("D: a conta MELI (única) recebe o legado MELI", meli.resultado.entregaId === 507);
  }

  // Entregas DA conta continuam íntegras (versões da mesma identidade).
  {
    const cen = {
      contas: [{ id: 10, marketplace: "meli" }],
      entregas: [
        { id: 1, cliente_conta_id: 10, periodo: "2026-08", status: "rascunho", publicado: false, created_at: "2026-09-01T00:00:00Z", payload_json: doc("meli", 1) },
        { id: 2, cliente_conta_id: 10, periodo: "2026-08", status: "publicado", publicado: true, created_at: "2026-09-02T00:00:00Z", payload_json: doc("meli", 2) },
        { id: 3, cliente_conta_id: null, periodo: "2026-08", status: "publicado", publicado: true, created_at: "2026-09-03T00:00:00Z", payload_json: doc("meli", 3) },
      ],
    };
    const r = await ler(cen, 10, "2026-08");
    ok("própria conta vence o legado e as versões dela seguem a ordem de sempre", r.resultado.entregaId === 2 && r.resultado.escopoConta === true);
    ok("duplicata da própria conta continua declarada", r.resultado.ambiguidade?.total === 2);
  }

  // Falha ao listar contas = nenhum legado associado (fail-closed).
  {
    const cen = { contas: [{ id: 21, marketplace: "meli" }], entregas: [{ id: 501, cliente_conta_id: null, periodo: "2026-07", payload_json: doc("meli", 1) }] };
    const deps = { ...depsDe(cen), listarMarketplacesDasContas: async () => { throw new Error("fora"); } };
    const r = await obterFinanceiro({ clienteSlugRaw: "cliente", clienteContaIdRaw: "21", periodoRaw: "2026-07" }, deps);
    ok("falha ao listar contas: legado não é associado", r.resultado.disponivel === false);
  }
}

function classificacao() {
  const contas = [{ id: 1, marketplace: "meli" }, { id: 2, marketplace: "shopee" }, { id: 3, marketplace: "shopee", ativo: false }];
  const v = classificarVinculos({
    contas,
    entregas: [
      { id: 10, cliente_conta_id: 1, periodo: "2026-08", payload_json: { marketplace: "meli" } },
      { id: 11, cliente_conta_id: 1, periodo: "2026-08", payload_json: { metadados: { marketplace: "shopee" } } },
      { id: 12, cliente_conta_id: 1, periodo: "2026-08", payload_json: {} },
      { id: 13, cliente_conta_id: null, periodo: "Agosto 2026", payload_json: { marketplace: "meli" } },
      { id: 14, cliente_conta_id: null, periodo: "2026-08", payload_json: { marketplace: "shopee" } },
      { id: 15, cliente_conta_id: null, periodo: "2026-08", payload_json: {} },
      { id: 16, cliente_conta_id: null, periodo: "Julho", payload_json: { marketplace: "meli" } },
    ],
  });
  ok("conta + documento do mesmo marketplace → conta", v.get(10).tipo === "conta");
  ok("conta MELI + documento Shopee → incompatível", v.get(11).tipo === "incompativel");
  ok("documento sem marketplace numa conta → da conta (vínculo explícito)", v.get(12).tipo === "conta");
  ok("legado MELI, cliente com 1 conta MELI → associado à conta 1", v.get(13).tipo === "legado_associado" && v.get(13).contaId === 1);
  ok("legado Shopee com 2 contas Shopee (uma inativa) → sem vínculo", v.get(14).tipo === "sem_vinculo");
  ok("legado sem marketplace → sem vínculo", v.get(15).tipo === "sem_vinculo");
  ok("legado sem ano ('Julho') → sem vínculo", v.get(16).tipo === "sem_vinculo");
  ok("marketplace do payload aceita alias", marketplaceDoPayload({ marketplace: "Mercado_Livre" }) === "meli");
}

// ── escrita: mock mínimo do pool ──
async function escrita() {
  const CONTAS = [
    { id: 33, cliente_id: 1, nome: "ML", ativo: true, marketplace: "meli" },
    { id: 34, cliente_id: 1, nome: "Shopee", ativo: true, marketplace: "shopee" },
  ];
  const linhas = [
    { id: 900, tipo: "fechamento_mensal", cliente_id: 1, cliente_slug: "cliente", cliente_conta_id: 33, periodo: "2026-09", token_publico: null, publicado: false, status: "rascunho", payload_json: { marketplace: "shopee" } },
    { id: 902, tipo: "fechamento_mensal", cliente_id: 1, cliente_slug: "cliente", cliente_conta_id: 33, periodo: "2026-08", token_publico: "tk", publicado: true, status: "publicado", payload_json: { marketplace: "meli" } },
    { id: 901, tipo: "fechamento_mensal", cliente_id: 1, cliente_slug: "cliente", cliente_conta_id: 33, periodo: "2026-10", token_publico: null, publicado: false, status: "rascunho", payload_json: { marketplace: "meli" } },
  ];
  const inserts = [], updates = [];
  let contasDoCliente = CONTAS;
  const original = pool.query;
  pool.query = async (sql, params = []) => {
    const q = String(sql).replace(/\s+/g, " ").trim();
    if (q.startsWith("SELECT id, cliente_id, nome, ativo, marketplace FROM cliente_contas WHERE id = $1")) return { rows: CONTAS.filter((c) => c.id === Number(params[0])) };
    if (q.startsWith("SELECT id, marketplace FROM cliente_contas WHERE id = $1")) return { rows: CONTAS.filter((c) => c.id === Number(params[0])) };
    if (q.startsWith("SELECT marketplace FROM cliente_contas WHERE cliente_id = $1 AND ativo = true")) return { rows: contasDoCliente };
    if (q.includes("FROM clientes")) return { rows: [{ id: 1, slug: "cliente", nome: "Cliente" }] };
    if (q.startsWith("SELECT id, status, publicado, token_publico, created_at FROM entregas_cliente")) return { rows: [] };
    if (q.startsWith("INSERT INTO entregas_cliente")) { inserts.push(params); return { rows: [{ id: 999 }] }; }
    if (q.startsWith("SELECT * FROM entregas_cliente WHERE id = $1")) return { rows: linhas.filter((e) => e.id === Number(params[0])) };
    if (q.startsWith("SELECT e.id, e.token_publico, e.tipo, e.cliente_conta_id")) {
      return {
        rows: linhas.filter((e) => e.id === Number(params[0])).map((e) => ({
          ...e,
          fonte_vendas: null,
          marketplace_payload: e.payload_json.marketplace,
          marketplace_conta: CONTAS.find((c) => c.id === e.cliente_conta_id)?.marketplace ?? null,
        })),
      };
    }
    if (q.startsWith("UPDATE entregas_cliente")) updates.push([q, params]);
    if (q.startsWith("UPDATE entregas_cliente")) return { rows: [{ id: params[params.length - 1] }] };
    throw new Error(`mock sem tratamento para: ${q.slice(0, 120)}`);
  };
  try {
    const corpo = (extra) => ({ tipo: "fechamento_mensal", titulo: "F", cliente_id: 1, cliente_conta_id: 33, periodo: "2026-09", ...extra });
    await rejeitaCom("E: gravar documento Shopee na conta MELI → 409 MARKETPLACE_INCOMPATIVEL",
      servico.criarEntrega({ userId: 1, body: corpo({ payload_json: { marketplace: "shopee", cliente: { slug: "cliente" } } }) }), "MARKETPLACE_INCOMPATIVEL");
    await rejeitaCom("E: marketplace declarado só em metadados também é conferido",
      servico.criarEntrega({ userId: 1, body: corpo({ payload_json: { metadados: { marketplace: "shopee" } } }) }), "MARKETPLACE_INCOMPATIVEL");
    await rejeitaCom("E: fechamento de conta sem competência → 422",
      servico.criarEntrega({ userId: 1, body: corpo({ periodo: "", payload_json: { marketplace: "meli" } }) }), "COMPETENCIA_OBRIGATORIA");
    await rejeitaCom("E: competência do documento diferente da entrega → 409",
      servico.criarEntrega({ userId: 1, body: corpo({ payload_json: { marketplace: "meli", competencia: { periodoSolicitado: "2026-08" } } }) }), "COMPETENCIA_DIVERGENTE");
    await servico.criarEntrega({ userId: 1, body: corpo({ payload_json: { marketplace: "meli", periodo: "2026-09", competencia: { periodoSolicitado: "2026-09" } } }) });
    ok("E: documento MELI coerente na conta MELI é gravado", inserts.length === 1);
    const semConta = (extra) => ({ tipo: "fechamento_mensal", titulo: "F", cliente_id: 1, periodo: "Julho 2026", payload_json: { marketplace: "shopee" }, ...extra });
    await servico.criarEntrega({ userId: 1, body: semConta() });
    ok("F: sem conta, com mês e UMA conta Shopee no cliente → gravado (não é ambíguo)", inserts.length === 2);
    await rejeitaCom("F: sem conta e mês sem ano → 422", servico.criarEntrega({ userId: 1, body: semConta({ periodo: "Julho" }) }), "COMPETENCIA_OBRIGATORIA");
    contasDoCliente = [...CONTAS, { id: 79, marketplace: "shopee" }, { id: 39, marketplace: "meli" }];
    await rejeitaCom("F: sem conta e DUAS contas Shopee → 422 CONTA_OBRIGATORIA", servico.criarEntrega({ userId: 1, body: semConta() }), "CONTA_OBRIGATORIA");
    await rejeitaCom("F: PATCH que tira a conta de um fechamento → 422", servico.atualizarEntrega({ idRaw: 901, body: { cliente_conta_id: null } }), "CONTA_OBRIGATORIA");
    ok("F: recusas não gravam nada", inserts.length === 2);
    contasDoCliente = [{ id: 51, marketplace: "tiktok" }, { id: 52, marketplace: "tiktok" }];
    await servico.criarEntrega({ userId: 1, body: semConta({ payload_json: { marketplace: "tiktok" } }) });
    ok("F: TikTok não exige conta (a tela não oferece a escolha)", inserts.length === 3);
    await servico.criarEntrega({ userId: 1, body: { tipo: "fechamento_mensal", titulo: "F", periodo: "", payload_json: { marketplace: "meli" } } });
    ok("F: fechamento avulso, sem cliente, segue livre", inserts.length === 4);
    const statusGravado = async (idRaw, status) => { await servico.atualizarEntrega({ idRaw, body: { status } }); return updates.at(-1)[1][0]; };
    ok("G: PATCH 'rascunho' numa publicada mantém 'publicado'", (await statusGravado(902, "rascunho")) === "publicado");
    ok("G: PATCH 'publicado' num rascunho não finge publicação", (await statusGravado(901, "publicado")) === "rascunho");
    await rejeitaCom("E: PATCH que move documento MELI para a conta Shopee → 409",
      servico.atualizarEntrega({ idRaw: 901, body: { cliente_conta_id: 34 } }), "MARKETPLACE_INCOMPATIVEL");
    await rejeitaCom("E: publicar documento Shopee gravado na conta MELI → 409",
      servico.publicarEntrega({ idRaw: 900 }), "MARKETPLACE_INCOMPATIVEL");
    await servico.atualizarEntrega({ idRaw: 900, body: { status: "rascunho" } });
    ok("E: PATCH só de status em registro antigo incoerente não revalida (histórico intocado)", true);
  } finally {
    pool.query = original;
  }
}

(async () => {
  classificacao();
  await leitura();
  await escrita();
  console.log(`financeiroVinculoIdentidade.test.js: ${checks} verificacoes passaram.`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
