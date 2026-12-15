// Fechamento Shopee via API — persistência no Financeiro V3 (serviço + rotas).
// Extração gravada, recálculo sem Shopee, salvar com impressão conferida,
// reabrir com a base CONGELADA, isolamento entre Contas e guardas de acesso.
// Valores SINTÉTICOS; sem rede, sem banco (repositório em memória — o SQL real
// está em shopeeFechamentoApiPersistencia.postgres.cjs).
const assert = require("assert");
const http = require("http");
const path = require("path");
const express = require("express");

// Carteira FALSA antes de carregar o middleware real: user 2 só enxerga "cli".
// `carteiraFalsa.enforcementGlobal = false` imita o rollout gate bloqueado:
// fora do modo estrito, qualquer interno passaria (é o que o modo estrito evita).
const carteiraFalsa = { enforcementGlobal: true, chamadasEstritas: 0 };
const authzPath = require.resolve("../services/squads/authorizationService");
require.cache[authzPath] = {
  id: authzPath, filename: authzPath, loaded: true,
  exports: {
    assertClienteNaCarteira: async (user, ref, _db, opcoes = {}) => {
      if (opcoes.estrita) carteiraFalsa.chamadasEstritas += 1;
      if (!opcoes.estrita && !carteiraFalsa.enforcementGlobal && user.role !== "seller") return { id: 1, slug: ref, nome: "Cliente", ativo: true };
      if (user.role === "admin" || (user.id === 2 && ref === "cli")) return { id: 1, slug: ref, nome: "Cliente", ativo: true };
      const e = new Error("Cliente fora da sua carteira."); e.statusCode = 403; e.code = "CLIENTE_FORA_DA_CARTEIRA"; throw e;
    },
    assertClienteContaNaCarteira: async () => { throw new Error("não usado"); },
    assertBaseNaCarteira: async () => { throw new Error("não usado"); },
  },
};

const svc = require("../services/shopee/fechamento/fechamentoShopeeApiService");
const { impressaoResultado } = require("../services/shopee/fechamento/fechamentoShopeeApiRepository");
const { repoShopeeFechamentoMemoria } = require("./helpers/repoShopeeFechamentoMemoria");
const { criarRouter, requireAcessoFechamentoShopeeApi } = require("../routes/shopeeFechamentoApiRoutes");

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
async function rejeita(label, fn, code) {
  await assert.rejects(fn, (e) => {
    assert.strictEqual(e.code, code, `${label}: code ${e.code} (${e.message})`);
    return true;
  });
  checks += 1;
  console.log(`  ok  ${label}`);
}

function oi(escrow, itens) {
  const preco = itens.reduce((s, i) => s + i.discounted_price, 0);
  return { escrow_amount: escrow, escrow_amount_after_adjustment: escrow, order_discounted_price: preco, commission_fee: 1, service_fee: 1, items: itens };
}
function it(itemId, preco, qtd = 1) {
  return { item_id: itemId, model_id: 0, item_sku: "", model_sku: "", item_name: `P${itemId}`, discounted_price: preco, quantity_purchased: qtd, discount_from_voucher_seller: 0 };
}
function ped(sn, status, escrow) {
  return { orderSn: sn, statusLista: status, detalhe: { order_sn: sn, order_status: status, currency: "BRL", create_time: 1793600000, pay_time: 1793600100 }, escrow, escrowOrigem: "batch" };
}
function snapshotDe(contaId) {
  return {
    versao: 1, competencia: "2026-11", app: "erp", extraidoEm: "2026-12-01T12:00:00.000Z",
    conta: { id: contaId }, liberacoes: { disponivel: true, liberacoes: { A: { payoutAmount: 80 } } },
    cobertura: { pedidosListados: 2, pedidosNoSnapshot: 2, comDetalhe: 2, comEscrow: 2, pedidosComErro: [] },
    erros: [], avisos: [],
    pedidos: [ped("A", "COMPLETED", { order_income: oi(80, [it(1, 100)]) }), ped("B", "COMPLETED", { order_income: oi(40, [it(2, 50)]) })],
  };
}

function montarDeps() {
  const estado = { extracoes: 0, custo1: 40, entregas: [] };
  const deps = {
    db: {},
    now: () => Date.parse("2026-12-11T15:00:00Z"),
    resolverClientePorIdOuSlug: async ({ clienteSlug }) => (clienteSlug === "outro" ? { id: 2, slug: "outro", nome: "Outro" } : { id: 1, slug: "cli", nome: "Cliente" }),
    obterConta: async (id) => ({ id, cliente_id: id === 8 ? 2 : 1, nome: `Loja ${id}`, ativo: true, marketplace: "shopee", external_account_id: "55" }),
    contaLiberada: (id) => [7, 8].includes(Number(id)),
    readLiveConfig: () => ({ configured: true, faltando: [] }),
    lerGrantLive: async () => ({ status: "active", shop_id: 55, access_token_expires_at: new Date(Date.parse("2026-12-11T18:00:00Z")) }),
    buildCostRowsFromBase: async () => ({
      base: { id: 3, slug: "b", nome: "Base" },
      costRows: [
        { "id do item": "1", "id model": "", sku: "", custo: estado.custo1, imposto: 10 },
        { "id do item": "2", "id model": "", sku: "", custo: 10, imposto: 10 },
      ],
    }),
    criarTokenProvider: () => ({}),
    createShopeeShopApi: () => ({}),
    extrair: async ({ conta }) => { estado.extracoes += 1; return snapshotDe(conta.id); },
    repo: repoShopeeFechamentoMemoria({ entregas: () => estado.entregas }),
    criarEntrega: async ({ body }) => {
      const existente = estado.entregas.find((e) => e.cliente_conta_id === body.cliente_conta_id && e.periodo === body.periodo);
      if (existente && !body.substituir) {
        const e = new Error("Ja existe"); e.statusCode = 409; e.code = "ENTREGA_JA_EXISTE";
        e.payload = { ok: false, code: "ENTREGA_JA_EXISTE", erro: "Ja existe", entregaId: existente.id, publicado: false };
        throw e;
      }
      if (existente) { Object.assign(existente, body); return { ok: true, entrega: existente }; }
      const entrega = { id: estado.entregas.length + 100, status: "rascunho", publicado: false, ...body };
      estado.entregas.push(entrega);
      return { ok: true, entrega };
    },
  };
  return { deps, estado };
}

const P = { clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11" };

async function testarServico() {
  const { deps, estado } = montarDeps();

  const st0 = await svc.obterStatusFechamentoShopeeApi(P, deps);
  eq("status sem extração gravada", st0.ultimaExtracao, null);
  await rejeita("processar com origem salva sem extração → 404", () => svc.gerarFechamentoShopeeApi({ ...P, origem: "salva" }, deps), "SEM_EXTRACAO_SALVA");
  await rejeita("origem desconhecida recusada", () => svc.gerarFechamentoShopeeApi({ ...P, origem: "planilha" }, deps), "ORIGEM_INVALIDA");

  // 1ª: vai à Shopee e GRAVA a extração
  const r1 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "shopee", ajustesRaw: { ads: "" } }, deps);
  eq("nova extração chama a Shopee uma vez", estado.extracoes, 1);
  ok("extração gravada devolvida", r1.extracao && r1.extracao.id === 1 && /^[0-9a-f]{64}$/.test(r1.extracao.sha256));
  ok("impressão do resultado devolvida", /^[0-9a-f]{64}$/.test(r1.resultadoSha256));
  eq("receita concluída (2 vendas)", r1.summary.grossRevenueTotal, 150);
  const st1 = await svc.obterStatusFechamentoShopeeApi(P, deps);
  eq("status mostra a extração gravada", st1.ultimaExtracao && st1.ultimaExtracao.id, 1);

  // 2ª: mesma extração, SEM Shopee, mesmo número
  const r2 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "salva", ajustesRaw: { ads: "" } }, deps);
  eq("extração salva não chama a Shopee", estado.extracoes, 1);
  eq("extração salva → mesma impressão", r2.resultadoSha256, r1.resultadoSha256);
  eq("origem declarada", r2.origem, "salva");

  // Ads alterado, sem Shopee: muda o resultado final
  const r3 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "salva", ajustesRaw: { ads: "10", venforce: "0", fullCost: "0" } }, deps);
  eq("alterar Ads não chama a Shopee", estado.extracoes, 1);
  ok("alterar Ads muda a impressão", r3.resultadoSha256 !== r1.resultadoSha256);
  eq("resultado final com despesas informadas", r3.summary.finalResult, Math.round((r3.summary.contributionProfitTotal - 10) * 100) / 100);

  // Salvar exige a impressão que o gestor viu
  await rejeita("salvar sem impressão recusado", () => svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: {} }, deps), "RESULTADO_OBRIGATORIO");
  await rejeita("salvar com impressão de outro resultado → 409", () => svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: { ads: "" }, resultadoSha256Raw: r3.resultadoSha256 }, deps), "RESULTADO_DIVERGENTE");
  const s1 = await svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: { ads: "10", venforce: "0", fullCost: "0" }, resultadoSha256Raw: r3.resultadoSha256, userId: 5 }, deps);
  ok("salvar cria entrega rascunho", s1.entrega && s1.entrega.status === "rascunho");
  const body = estado.entregas[0];
  eq("entrega é da Conta e competência", [body.cliente_conta_id, body.periodo, body.tipo], [7, "2026-11", "fechamento_mensal"]);
  const pj = body.payload_json;
  eq("payload aponta para o cálculo e a extração", [pj.metadados.shopeeApi.calculoId, pj.metadados.shopeeApi.extracaoId], [s1.calculo.id, 1]);
  eq("payload grava o summary que foi visto", pj.summary.finalResult, r3.summary.finalResult);
  eq("payload: fonte api-shopee, marketplace shopee", [pj.metadados.fonteVendas, pj.marketplace], ["api-shopee", "shopee"]);
  const texto = JSON.stringify(pj);
  ok("payload NÃO carrega snapshot cru nem base de custos", !/order_income|escrow_amount|"custo":40|costRows/.test(texto));
  eq("cálculo congela a base", deps.repo.calculos[0].costRows.length, 2);

  // Duplicidade: mesmo contrato do Mercado Livre
  await rejeita("salvar de novo sem substituir → ENTREGA_JA_EXISTE", () => svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: { ads: "10", venforce: "0", fullCost: "0" }, resultadoSha256Raw: r3.resultadoSha256 }, deps), "ENTREGA_JA_EXISTE");
  const s2 = await svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: { ads: "10", venforce: "0", fullCost: "0" }, resultadoSha256Raw: r3.resultadoSha256, substituir: true }, deps);
  eq("substituir reaproveita o mesmo cálculo (sem linha órfã)", [s2.calculo.id, deps.repo.calculos.length], [s1.calculo.id, 1]);

  // A base muda DEPOIS de salvar
  estado.custo1 = 70;
  const r4 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "salva", ajustesRaw: { ads: "10", venforce: "0", fullCost: "0" } }, deps);
  ok("recalcular com a base atualizada muda o LC (sem Shopee)", r4.summary.contributionProfitTotal < r3.summary.contributionProfitTotal && estado.extracoes === 1);

  // Reabrir o salvo: base CONGELADA → os números salvos, Excel incluso
  const ab = await svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: s1.calculo.id, incluirExcel: true }, deps);
  eq("reabrir reproduz a impressão salva", ab.resultadoSha256, r3.resultadoSha256);
  eq("reabrir mostra o LC salvo, não o da base nova", ab.summary.contributionProfitTotal, r3.summary.contributionProfitTotal);
  ok("reabrir gera o Excel do salvo", typeof ab.excelBase64 === "string" && ab.excelBase64.length > 100);
  eq("Excel do salvo e tela: mesmo resultado", impressaoResultado(ab), pj.metadados.shopeeApi.resultadoSha256);
  eq("reabrir não chamou a Shopee", estado.extracoes, 1);

  // Cálculo adulterado (ou motor que não reproduz) → recusa, nunca número diferente
  deps.repo.calculos[0].resultadoSha256 = "0".repeat(64);
  await rejeita("cálculo que não se reproduz → 409", () => svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: s1.calculo.id }, deps), "CALCULO_NAO_REPRODUZIDO");
  deps.repo.calculos[0].resultadoSha256 = r3.resultadoSha256;

  // Isolamento entre Contas/clientes
  await rejeita("cálculo da conta 7 lido pela conta 8 → 404", () => svc.obterCalculoShopeeApi({ clienteSlugRaw: "outro", clienteContaIdRaw: 8, periodoRaw: "2026-11", calculoIdRaw: s1.calculo.id }, deps), "CALCULO_NAO_ENCONTRADO");
  await rejeita("extração da conta 7 usada pela conta 8 → 404", () => svc.gerarFechamentoShopeeApi({ clienteSlugRaw: "outro", clienteContaIdRaw: 8, periodoRaw: "2026-11", origem: "salva", extracaoIdRaw: 1 }, deps), "SEM_EXTRACAO_SALVA");
  await rejeita("conta 8 com o slug do cliente 1 → recusada", () => svc.obterCalculoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 8, periodoRaw: "2026-11", calculoIdRaw: s1.calculo.id }, deps), "CONTA_NAO_PERTENCE_AO_CLIENTE");
  await rejeita("cálculo de outra competência → 404", () => svc.obterCalculoShopeeApi({ ...P, periodoRaw: "2026-10", calculoIdRaw: s1.calculo.id }, deps), "CALCULO_NAO_ENCONTRADO");
  await rejeita("conta fora do piloto não reabre", () => svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: s1.calculo.id }, { ...deps, contaLiberada: () => false }), "FECHAMENTO_API_FORA_DO_PILOTO");

  // Falha ao gravar a extração: o resultado aparece, mas declarado não salvável
  const r5 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "shopee" }, { ...deps, repo: { ...deps.repo, gravarExtracao: async () => { throw new Error("pg fora"); } } });
  eq("extração não gravada é declarada", [r5.extracao, r5.avisoPersistencia && r5.avisoPersistencia.code], [null, "EXTRACAO_NAO_GRAVADA"]);

  await testarVersoes();
  await testarMetodologiaHistorica();

  // Allowlist: "*" exato libera todas; lista explícita; vazio = nenhuma
  eq("allowlist: \"*\" libera; lista explícita sim; vazio não", [svc.contaLiberada(7, { SHOPEE_FECHAMENTO_API_CONTAS: "*" }), svc.contaLiberada(7, { SHOPEE_FECHAMENTO_API_CONTAS: "147, 7" }), svc.contaLiberada(7, { SHOPEE_FECHAMENTO_API_CONTAS: "" })], [true, true, false]);
}

// P0 (hotfix #501): versões salvas na metodologia 2.0 reabrem, restauram e
// exportam EXATAMENTE como foram calculadas; fechamento novo usa a 2.1.
async function testarMetodologiaHistorica() {
  const { calcularFechamentoShopeeApi } = require("../services/shopee/fechamento/calculoFinanceiroShopee");
  const { buildShopeeCostMap } = require("../services/fechamentoFinanceiro/shopeePerformanceService");
  const XLSX = require("xlsx");
  const { deps, estado } = montarDeps();
  await svc.gerarFechamentoShopeeApi({ ...P, origem: "shopee" }, deps); // extração 1
  const { base, costRows } = await deps.buildCostRowsFromBase();
  const snap = snapshotDe(7);
  const gravar20 = async (ajustes) => {
    const r = calcularFechamentoShopeeApi({ snapshot: snap, costMap: buildShopeeCostMap(costRows), ajustes, metodologia: "shopee-api-calculo/2.0" });
    const sha = impressaoResultado(r);
    const c = await deps.repo.gravarCalculo({}, { extracaoId: 1, clienteContaId: 7, competencia: "2026-11", versaoCalculo: "shopee-api-calculo/2.0", base, costRows, ajustes, resumo: {}, resultadoSha256: sha, criadoPor: 6 });
    return { c, sha, r };
  };
  const pend = await gravar20({ ads: 10, venforce: 5, fullCost: null, affiliates: 0 });
  const comp = await gravar20({ ads: 10, venforce: 5, fullCost: 0, affiliates: 0 });

  const a = await svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: pend.c.id, incluirExcel: true }, deps);
  eq("versão 2.0 reabre com a impressão gravada", a.resultadoSha256, pend.sha);
  eq("versão 2.0: metodologia, Venforce e resultado pendente da época", [a.summary.versaoCalculo, a.summary.venforceTotal, a.summary.finalResult], ["shopee-api-calculo/2.0", 5, null]);
  ok("versão 2.0: pendências de despesas da época", a.pendencias.some((p) => p.codigo === "DESPESAS_NAO_INFORMADAS"));
  const b = await svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: comp.c.id }, deps);
  eq("versão 2.0 completa: resultado = LC − Ads − Venforce − FULL", b.summary.finalResult, Math.round((b.summary.contributionProfitTotal - 10 - 5) * 100) / 100);

  const wb = XLSX.read(Buffer.from(a.excelBase64, "base64"), { type: "buffer" });
  const textoXlsx = wb.SheetNames.map((n) => JSON.stringify(XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1 }))).join("\n");
  ok("Excel da versão 2.0 traz a taxa Venforce e a regra da época", /Taxa Venforce/.test(textoXlsx) && /Metodologia 2\.0/.test(textoXlsx) && /shopee-api-calculo\/2\.0/.test(textoXlsx));

  const antes = deps.repo.calculos.length;
  const rest = await svc.salvarFechamentoShopeeApi({ ...P, restaurarCalculoIdRaw: comp.c.id, resultadoSha256Raw: comp.sha, userId: 6 }, deps);
  eq("restaurar versão 2.0: mesmo cálculo, nada recalculado na metodologia nova", [rest.calculo.id, deps.repo.calculos.length], [comp.c.id, antes]);
  eq("restaurar não chamou a Shopee", estado.extracoes, 1);

  const novo = await svc.gerarFechamentoShopeeApi({ ...P, origem: "salva", ajustesRaw: { ads: "10", venforce: "5" } }, deps);
  eq("fechamento novo: metodologia vigente, sem Venforce, resultado sem pendência", [novo.summary.versaoCalculo, "venforceTotal" in novo.summary, novo.summary.finalResult === null], ["shopee-api-calculo/2.1", false, false]);

  deps.repo.calculos.find((c) => c.id === comp.c.id).versaoCalculo = "shopee-api-calculo/9.9";
  await rejeita("metodologia desconhecida → 409 claro (nunca número diferente)", () => svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: comp.c.id }, deps), "METODOLOGIA_NAO_SUPORTADA");
}

// E2: versões, comparação, restauração e trava do rascunho legado.
async function testarVersoes() {
  const { deps, estado } = montarDeps();
  const AJ = { ads: "10", venforce: "0", fullCost: "0" };
  const v0 = await svc.listarVersoesShopeeApi(P, deps);
  eq("sem nada salvo: nenhuma versão, nenhuma entrega", [v0.versoes, v0.entregaAtual], [[], null]);
  await rejeita("versões exigem competência mensal", () => svc.listarVersoesShopeeApi({ ...P, periodoRaw: "ultimos30" }, deps), "COMPETENCIA_OBRIGATORIA");

  const r1 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "shopee", ajustesRaw: AJ }, deps);
  const s1 = await svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: r1.extracao.id, ajustesRaw: AJ, resultadoSha256Raw: r1.resultadoSha256, userId: 5 }, deps);

  // v2: base mudou (custo 40 → 55) e Ads mudou — mesma extração
  estado.custo1 = 55;
  const AJ2 = { ...AJ, ads: "25" };
  const r2 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "salva", ajustesRaw: AJ2 }, deps);
  await rejeita("2º salvar sem substituir → duplicidade", () => svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: AJ2, resultadoSha256Raw: r2.resultadoSha256, userId: 6 }, deps), "ENTREGA_JA_EXISTE");
  const s2 = await svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: AJ2, resultadoSha256Raw: r2.resultadoSha256, substituir: true, userId: 6 }, deps);
  ok("substituir API→API grava um cálculo novo e mantém o anterior", s2.calculo.id !== s1.calculo.id && deps.repo.calculos.length === 2);
  eq("payload registra o que foi substituído", estado.entregas[0].payload_json.metadados.shopeeApi.substituiu, { entregaId: estado.entregas[0].id, calculoId: s1.calculo.id, legado: false, salvoEm: null });

  // v3: nova extração (pedido B some, C entra, A muda de repasse)
  const antigo = deps.extrair;
  deps.extrair = async ({ conta }) => {
    const snap = await antigo({ conta });
    snap.pedidos[0].escrow.order_income.escrow_amount = 79;
    snap.pedidos[0].escrow.order_income.escrow_amount_after_adjustment = 79;
    snap.pedidos[1] = { ...snap.pedidos[1], orderSn: "C", detalhe: { ...snap.pedidos[1].detalhe, order_sn: "C" } };
    return snap;
  };
  const r3 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "shopee", ajustesRaw: AJ2 }, deps);
  const s3 = await svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: r3.extracao.id, ajustesRaw: AJ2, resultadoSha256Raw: r3.resultadoSha256, substituir: true, userId: 5 }, deps);

  const lista = await svc.listarVersoesShopeeApi(P, deps);
  eq("3 versões, a mais nova primeiro", lista.versoes.map((v) => [v.numero, v.id]), [[3, s3.calculo.id], [2, s2.calculo.id], [1, s1.calculo.id]]);
  eq("só a última é a vigente", lista.versoes.map((v) => v.vigente), [true, false, false]);
  eq("v2 mudou custos e ajustes, não vendas", lista.versoes[1].mudancas, { vendas: false, custos: true, ajustes: true, motor: false });
  eq("v3 mudou só as vendas", lista.versoes[0].mudancas, { vendas: true, custos: false, ajustes: false, motor: false });
  eq("v1 não tem anterior", lista.versoes[2].mudancas, null);
  eq("quem salvou cada versão", lista.versoes.map((v) => v.criadoPor && v.criadoPor.id), [5, 6, 5]);
  eq("entrega atual aponta para a v3 e não é legado", [lista.entregaAtual.calculoId, lista.entregaAtual.legado], [s3.calculo.id, false]);

  const c12 = await svc.compararVersoesShopeeApi({ ...P, deRaw: s1.calculo.id, paraRaw: s2.calculo.id }, deps);
  eq("v1→v2: mesma extração", c12.vendas.mesmaExtracao, true);
  eq("v1→v2: custo do item 1 de 40 para 55", c12.custos.itens, [{ tipo: "alterado", item: "1", model: "", sku: "", custoAntes: 40, custoDepois: 55, impostoAntes: 10, impostoDepois: 10 }]);
  eq("v1→v2: Ads 10 → 25", c12.ajustes, { ads: { antes: 10, depois: 25 } });
  ok("v1→v2: LC cai 15", c12.totais.lc.diferenca === -15);
  ok("v1→v2: faturamento comparado pelo valor após cupons", typeof c12.totais.faturamentoBrutoComercial.antes === "number" && c12.totais.faturamentoBrutoComercial.diferenca === 0);
  const c23 = await svc.compararVersoesShopeeApi({ ...P, deRaw: s2.calculo.id, paraRaw: s3.calculo.id }, deps);
  eq("v2→v3: pedidos novo/removido/alterado", [c23.vendas.novos, c23.vendas.removidos, c23.vendas.alterados], [1, 1, 1]);
  eq("v2→v3: pedido A mudou o repasse 80 → 79", c23.vendas.itens.find((i) => i.pedido === "A"), { tipo: "alterado", pedido: "A", statusAntes: "COMPLETED", statusDepois: "COMPLETED", repasseAntes: 80, repasseDepois: 79 });
  eq("v2→v3: base igual, ajustes iguais", [c23.custos.mesmaBase, c23.ajustes], [true, {}]);
  await rejeita("comparar com versão de outra conta → 404", () => svc.compararVersoesShopeeApi({ clienteSlugRaw: "outro", clienteContaIdRaw: 8, periodoRaw: "2026-11", deRaw: 1, paraRaw: 2 }, deps), "CALCULO_NAO_ENCONTRADO");
  eq("comparar não chamou a Shopee", estado.extracoes, 2);

  // Restaurar a v1: mesma impressão da v1, nenhum cálculo novo, base atual ignorada
  const ab1 = await svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: s1.calculo.id }, deps);
  await rejeita("restaurar com impressão de outra versão → 409", () => svc.salvarFechamentoShopeeApi({ ...P, restaurarCalculoIdRaw: s1.calculo.id, resultadoSha256Raw: r3.resultadoSha256, substituir: true }, deps), "RESULTADO_DIVERGENTE");
  const rs = await svc.salvarFechamentoShopeeApi({ ...P, restaurarCalculoIdRaw: s1.calculo.id, resultadoSha256Raw: ab1.resultadoSha256, substituir: true, userId: 6 }, deps);
  eq("restaurar reaproveita o cálculo da v1", [rs.calculo.id, deps.repo.calculos.length], [s1.calculo.id, 3]);
  const pjr = estado.entregas[0].payload_json;
  eq("entrega restaurada: números e ajustes da v1", [pjr.summary.contributionProfitTotal, pjr.metadados.ajustes.ads, pjr.metadados.shopeeApi.restauradoDoCalculo], [r1.summary.contributionProfitTotal, 10, s1.calculo.id]);
  eq("restaurar não chamou a Shopee", estado.extracoes, 2);
  eq("após restaurar, a v1 é a vigente", (await svc.listarVersoesShopeeApi(P, deps)).versoes.map((v) => v.vigente), [false, false, true]);
  await rejeita("restaurar versão inexistente → 404", () => svc.salvarFechamentoShopeeApi({ ...P, restaurarCalculoIdRaw: 99, resultadoSha256Raw: ab1.resultadoSha256, substituir: true }, deps), "CALCULO_NAO_ENCONTRADO");

  // Rascunho LEGADO (planilha) sem link: desde a E6 substituir não pede
  // confirmação (o serviço de entregas guarda a versão anterior como revisão)
  const leg = montarDeps();
  leg.estado.entregas.push({ id: 900, cliente_conta_id: 7, periodo: "2026-11", tipo: "fechamento_mensal", status: "rascunho", publicado: false, payload_json: { metadados: { fonteVendas: "planilha" }, summary: { finalResult: 1 } } });
  const rl = await svc.gerarFechamentoShopeeApi({ ...P, origem: "shopee", ajustesRaw: AJ }, leg.deps);
  const bodyLeg = { ...P, extracaoIdRaw: rl.extracao.id, ajustesRaw: AJ, resultadoSha256Raw: rl.resultadoSha256 };
  const dup = await svc.salvarFechamentoShopeeApi(bodyLeg, leg.deps).catch((e) => e);
  eq("duplicidade com legado avisa que é legado", [dup.code, dup.payload.legado, dup.payload.entregaId], ["ENTREGA_JA_EXISTE", true, 900]);
  await svc.salvarFechamentoShopeeApi({ ...bodyLeg, substituir: true }, leg.deps);
  eq("substituir legado sem confirmação: substitui e registra que era legado", [leg.estado.entregas[0].payload_json.metadados.fonteVendas, leg.estado.entregas[0].payload_json.metadados.shopeeApi.substituiu.legado, leg.estado.entregas[0].payload_json.metadados.shopeeApi.substituiu.entregaId], ["api-shopee", true, 900]);
}

function chamar(server, metodo, url, user) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const req = http.request({ host: "127.0.0.1", port, path: url, method: metodo, headers: { "content-type": "application/json", "x-user": user ? JSON.stringify(user) : "" } }, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => resolve({ status: res.statusCode, body: b ? JSON.parse(b) : null }));
    });
    req.on("error", reject);
    req.end(metodo === "POST" ? "{}" : undefined);
  });
}

async function testarVendasValidas() {
  const { deps, estado } = montarDeps();
  const extrair = deps.extrair;
  deps.extrair = async (params) => {
    const snap = await extrair(params);
    const pedido = (id, status, extra = {}, item = 1) =>
      ped(id, status, { order_income: { ...oi(70, [it(item, 100)]), ...extra } });
    const semPagamento = pedido("SEM_PAGAMENTO", "SHIPPED");
    delete semPagamento.detalhe.pay_time;
    snap.pedidos.push(
      pedido("PAGO", "READY_TO_SHIP"),
      pedido("PARCIAL", "SHIPPED", { seller_return_refund: 20, order_ams_commission_fee: 2 }),
      pedido("DEVOLVENDO", "TO_RETURN"),
      pedido("DEVOLVIDO", "COMPLETED", { seller_return_refund: 100 }),
      pedido("CANCELADO", "CANCELLED"),
      pedido("NAO_PAGO", "UNPAID"),
      pedido("SEM_CUSTO", "TO_CONFIRM_RECEIVE", {}, 999),
      semPagamento
    );
    return snap;
  };
  const inicial = await svc.gerarFechamentoShopeeApi({ ...P, incluirExcel: false, ajustesRaw: { ads: 5, fullCost: 2, affiliates: 4 } }, deps);
  const salvo = await svc.salvarFechamentoShopeeApi({
    ...P, extracaoIdRaw: inicial.extracao.id, resultadoSha256Raw: inicial.resultadoSha256,
    ajustesRaw: { ads: 5, fullCost: 2, affiliates: 4 },
  }, deps);
  estado.custo1 = 55;
  const visaoFinanceira = "vendas_validas";
  const outro = await svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: salvo.calculo.id, visaoFinanceiraRaw: visaoFinanceira, incluirExcel: true }, deps);
  eq("a projeção seleciona pagamento e status, com devoluções discriminadas",
    outro.orderRows.filter((r) => r["Incluído na visão"] === "Sim").map((r) => r["ID do pedido"]),
    ["A", "B", "PAGO", "PARCIAL", "SEM_CUSTO"]);
  eq("devolução parcial mantém o CMV das unidades", outro.orderRows.find((r) => r["ID do pedido"] === "PARCIAL").CMV, 40);
  eq("custo ausente permanece nulo", outro.detailedRows.find((r) => r["ID do pedido"] === "SEM_CUSTO").LC, null);
  eq("receita, CMV, imposto e LC usam os pedidos elegíveis e a base congelada",
    [outro.summary.grossRevenueTotal, outro.summary.cmvTotal, outro.summary.taxValueTotal, outro.summary.contributionProfitTotal],
    [450, -130, -35, 95]);
  eq("payout e escrow exclusivos, despesas descontadas uma vez e AMS já no repasse",
    [outro.summary.repasseLiquidadoTotal, outro.summary.repassePrevistoTotal, outro.summary.finalResult],
    [80, 250, 88]);
  const XLSX = require("xlsx");
  const wb = XLSX.read(Buffer.from(outro.excelBase64, "base64"));
  const linhas = XLSX.utils.sheet_to_json(wb.Sheets["01 Fechamento"], { header: 1 });
  eq("Excel identifica e exporta o resultado da visão selecionada",
    [linhas.find((r) => r[0] === "Visão financeira")[1], linhas.find((r) => r[0] === "RESULTADO FINAL")[1]],
    ["Vendas válidas (projetado)", 88]);
  const novo = await svc.salvarFechamentoShopeeApi({
    ...P, calculoOrigemIdRaw: salvo.calculo.id, resultadoSha256Raw: outro.resultadoSha256,
    ajustesRaw: { visaoFinanceira }, substituir: true,
  }, deps);
  const calc = await deps.repo.lerCalculo(deps.db, { id: novo.calculo.id, clienteContaId: 7 });
  const { simularCenario } = require("../services/shopee/fechamento/simuladorFechamentoShopee");
  const { snapshot } = await deps.repo.lerExtracao(deps.db, { id: calc.extracaoId, clienteContaId: 7, competencia: "2026-11" });
  const sim = simularCenario({ snapshot, calculo: calc, parametros: { despesasAdicionais: 3 } });
  eq("cenário herda a seleção e desconta a despesa simulada uma vez",
    [sim.visaoFinanceira, sim.referencia.resumo.resultadoFinal, sim.cenario.resumo.resultadoFinal], [visaoFinanceira, 88, 85]);
  const reaberto = await svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: novo.calculo.id }, deps);
  const anterior = await svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: salvo.calculo.id }, deps);
  eq("reabertura conserva a visão gravada e o hash histórico",
    [reaberto.summary.visaoFinanceira, reaberto.resultadoSha256, anterior.resultadoSha256],
    [visaoFinanceira, outro.resultadoSha256, inicial.resultadoSha256]);
  eq("alternar, salvar, exportar e reabrir não chamam a Shopee", estado.extracoes, 1);
}

async function testarRotas() {
  const respostaOk = (req, res) => res.json({ ok: true, rota: req.path });
  const controller = { status: respostaOk, ads: respostaOk, gerar: respostaOk, salvar: respostaOk, calculo: respostaOk, versoes: respostaOk, compararVersoes: respostaOk, consultarCustos: respostaOk, aplicarCustos: respostaOk,
    simularCenario: respostaOk, salvarCenario: respostaOk, listarCenarios: respostaOk, abrirCenario: respostaOk, atualizarCenario: respostaOk, simularPrecos: respostaOk, validarPrecos: respostaOk };
  const autenticar = (req, res, next) => {
    const raw = req.headers["x-user"];
    if (!raw) return res.status(401).json({ ok: false });
    req.user = JSON.parse(raw);
    return next();
  };
  const { requireClienteNaCarteira } = require("../middlewares/carteiraMiddleware");
  const montar = (env, carteira = undefined) => {
    const app = express();
    app.use("/financeiro", criarRouter({ env, autenticar, controller, ...(carteira ? { carteira } : {}) }));
    return new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  };
  const admin = { id: 1, role: "admin" };
  const gestor = { id: 2, role: "user" };
  const outroGestor = { id: 3, role: "user" };
  const seller = { id: 4, role: "seller" };
  const rotas = [
    ["GET", "/financeiro/cli/shopee/fechamento-api/status?conta=7&periodo=2026-11"],
    ["GET", "/financeiro/cli/shopee/fechamento-api/ads?conta=7&periodo=2026-11"],
    ["POST", "/financeiro/cli/shopee/fechamento-api"],
    ["POST", "/financeiro/cli/shopee/fechamento-api/salvar"],
    ["GET", "/financeiro/cli/shopee/fechamento-api/calculos/1?conta=7&periodo=2026-11"],
    ["GET", "/financeiro/cli/shopee/fechamento-api/versoes?conta=7&periodo=2026-11"],
    ["GET", "/financeiro/cli/shopee/fechamento-api/versoes/comparar?conta=7&periodo=2026-11&de=1&para=2"],
    ["POST", "/financeiro/cli/shopee/fechamento-api/custos/consultar"],
    ["POST", "/financeiro/cli/shopee/fechamento-api/custos/aplicar"],
    ["POST", "/financeiro/cli/shopee/fechamento-api/cenarios/simular"],
    ["GET", "/financeiro/cli/shopee/fechamento-api/cenarios?conta=7&periodo=2026-11"],
    ["POST", "/financeiro/cli/shopee/fechamento-api/cenarios"],
    ["GET", "/financeiro/cli/shopee/fechamento-api/cenarios/1?conta=7&periodo=2026-11"],
    ["PATCH", "/financeiro/cli/shopee/fechamento-api/cenarios/1"],
    ["POST", "/financeiro/cli/shopee/fechamento-api/precos/simular"],
    ["GET", "/financeiro/cli/shopee/fechamento-api/precos/validacao?conta=7&periodo=2026-11"],
  ];

  const desligado = await montar({});
  try {
    for (const [m, u] of rotas) {
      eq(`flag OFF: admin passa ${m} ${u.split("?")[0].split("/").pop()}`, (await chamar(desligado, m, u, admin)).status, 200);
      const g = await chamar(desligado, m, u, gestor);
      eq(`flag OFF: gestor barrado ${m} ${u.split("?")[0].split("/").pop()}`, [g.status, g.body.code], [403, "FECHAMENTO_API_SO_ADMIN"]);
    }
    eq("sem sessão → 401", (await chamar(desligado, "GET", rotas[0][1], null)).status, 401);
  } finally {
    desligado.close();
  }

  const ligado = await montar({ SHOPEE_FECHAMENTO_API_GESTORES: "true" });
  try {
    for (const [m, u] of rotas) {
      const nome = `${m} ${u.split("?")[0].split("/").pop()}`;
      eq(`flag ON: gestor da carteira passa ${nome}`, (await chamar(ligado, m, u, gestor)).status, 200);
      const fora = await chamar(ligado, m, u, outroGestor);
      eq(`flag ON: gestor fora da carteira → 403 ${nome}`, [fora.status, fora.body.code], [403, "CLIENTE_FORA_DA_CARTEIRA"]);
      eq(`flag ON: seller nunca passa ${nome}`, (await chamar(ligado, m, u, seller)).status, 403);
    }
  } finally {
    ligado.close();
  }

  // Rollout gate bloqueado (enforcement global efetivo OFF): a guarda padrão
  // das rotas é a carteira ESTRITA — o gestor do Squad passa, o de fora não.
  carteiraFalsa.enforcementGlobal = false;
  const gateBloqueado = await montar({ SHOPEE_FECHAMENTO_API_GESTORES: "true" });
  try {
    const antes = carteiraFalsa.chamadasEstritas;
    for (const [m, u] of rotas) {
      const nome = `${m} ${u.split("?")[0].split("/").pop()}`;
      eq(`gate bloqueado: gestor do Squad passa ${nome}`, (await chamar(gateBloqueado, m, u, gestor)).status, 200);
      const fora = await chamar(gateBloqueado, m, u, outroGestor);
      eq(`gate bloqueado: gestor fora do Squad → 403 ${nome}`, [fora.status, fora.body.code], [403, "CLIENTE_FORA_DA_CARTEIRA"]);
      eq(`gate bloqueado: admin passa ${nome}`, (await chamar(gateBloqueado, m, u, admin)).status, 200);
    }
    ok("as rotas usam a carteira em modo estrito", carteiraFalsa.chamadasEstritas - antes >= rotas.length * 3);
  } finally {
    gateBloqueado.close();
  }
  // Contraprova: com a carteira comum o gestor de fora passaria — por isso o modo estrito.
  const comum = await montar({ SHOPEE_FECHAMENTO_API_GESTORES: "true" }, requireClienteNaCarteira("cliente"));
  try {
    eq("contraprova: carteira comum com gate bloqueado deixaria passar", (await chamar(comum, "GET", rotas[0][1], outroGestor)).status, 200);
  } finally {
    comum.close();
    carteiraFalsa.enforcementGlobal = true;
  }

  // Ordem das guardas na rota real (exportada): auth → acesso → role → carteira → controller
  const real = require("../routes/shopeeFechamentoApiRoutes");
  const layer = real.stack.find((l) => l.route && l.route.path === "/:cliente/shopee/fechamento-api/salvar");
  const nomes = layer.route.stack.map((s) => s.name);
  eq("rota real: ordem das guardas", nomes, ["jsonParser", "authMiddleware", "acessoFechamentoShopeeApi", "requireAutomacoesAccess", "carteiraClienteGuard", "salvar"]);
  for (const [rota, handler] of [["/:cliente/shopee/fechamento-api/custos/consultar", "consultarCustos"], ["/:cliente/shopee/fechamento-api/custos/aplicar", "aplicarCustos"], ["/:cliente/shopee/fechamento-api/cenarios/simular", "simularCenario"]]) {
    const l = real.stack.find((x) => x.route && x.route.path === rota);
    eq(`rota real ${handler}: só POST, mesmas guardas`, [Object.keys(l.route.methods), l.route.stack.map((x) => x.name)], [["post"], ["jsonParser", "authMiddleware", "acessoFechamentoShopeeApi", "requireAutomacoesAccess", "carteiraClienteGuard", handler]]);
  }
  const lc = real.stack.filter((x) => x.route && x.route.path === "/:cliente/shopee/fechamento-api/cenarios/:cenarioId");
  eq("rota real cenários/:id: GET e PATCH com as mesmas guardas", lc.map((l) => [Object.keys(l.route.methods)[0], l.route.stack.map((x) => x.name).filter((n) => n !== "jsonParser")]),
    [["get", ["authMiddleware", "acessoFechamentoShopeeApi", "requireAutomacoesAccess", "carteiraClienteGuard", "abrirCenario"]], ["patch", ["authMiddleware", "acessoFechamentoShopeeApi", "requireAutomacoesAccess", "carteiraClienteGuard", "atualizarCenario"]]]);
  for (const [rota, handler] of [["/:cliente/shopee/fechamento-api/versoes", "versoes"], ["/:cliente/shopee/fechamento-api/versoes/comparar", "compararVersoes"]]) {
    const l = real.stack.find((x) => x.route && x.route.path === rota);
    eq(`rota real ${handler}: só GET, mesmas guardas`, [Object.keys(l.route.methods), l.route.stack.map((x) => x.name)], [["get"], ["authMiddleware", "acessoFechamentoShopeeApi", "requireAutomacoesAccess", "carteiraClienteGuard", handler]]);
  }
  eq("guarda exportada: role desconhecida barrada", await new Promise((resolve) => requireAcessoFechamentoShopeeApi({ user: { role: "x" } }, { status: (c) => ({ json: () => resolve(c) }) }, () => resolve(200), { env: { SHOPEE_FECHAMENTO_API_GESTORES: "true" } })), 403);
}

(async () => {
  await testarServico();
  await testarVendasValidas();
  await testarRotas();
  console.log(`\n${checks} verificações ok`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

void path;
