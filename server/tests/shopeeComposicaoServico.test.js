// Serviço e rotas da composição (leitura): isolamento, cache, paginação.
const assert = require("assert");
const express = require("express");
const { repoShopeeFechamentoMemoria } = require("./helpers/repoShopeeFechamentoMemoria");
const F = require("./helpers/shopeeComposicaoFixture");
const S = require("../services/shopee/composicao/composicaoService");
const { _limparCache, _cache } = require("../services/shopee/composicao/contextoComposicao");
const { impressaoResultado } = require("../services/shopee/fechamento/fechamentoShopeeApiRepository");
const { calcularFechamentoShopeeApi } = require("../services/shopee/fechamento/calculoFinanceiroShopee");
const { buildShopeeCostMap } = require("../services/fechamentoFinanceiro/shopeePerformanceService");
const { criarRouter } = require("../routes/shopeeFechamentoApiRoutes");

let checks = 0;
const eq = (l, a, b) => { assert.deepStrictEqual(a, b, `${l}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); checks += 1; };
const ok = (l, c) => { assert.ok(c, l); checks += 1; };
async function falha(l, fn, code) { let e = null; try { await fn(); } catch (x) { e = x; } ok(`${l}: ${e && (e.code || e.message)}`, e && e.code === code); }

(async () => {
  const repo = repoShopeeFechamentoMemoria();
  const contas = { 7: { id: 7, cliente_id: 1, nome: "Loja A", marketplace: "shopee", ativo: true }, 8: { id: 8, cliente_id: 2, nome: "Loja B", marketplace: "shopee", ativo: true } };
  let custos = F.CUSTOS_BERMUDA, leituras = 0;
  const deps = {
    db: {}, now: () => Date.UTC(2026, 10, 1), contaLiberada: () => true,
    repo: { ...repo, lerExtracao: (...a) => { leituras += 1; return repo.lerExtracao(...a); } },
    resolverClientePorIdOuSlug: async ({ clienteSlug }) => ({ id: clienteSlug === "cli" ? 1 : 2, slug: clienteSlug, nome: clienteSlug }),
    obterConta: async (id) => contas[id],
    buildCostRowsFromBase: async () => ({ base: { id: 1, slug: "b", nome: "Base teste" }, costRows: custos }),
  };
  const snapshot = F.snapshotShopee([F.bermudaComAfiliado(), F.bermudaSemAfiliado()]);
  const x = await repo.gravarExtracao(null, { clienteContaId: 7, competencia: "2026-09", app: "erp", snapshot });
  const resultado = calcularFechamentoShopeeApi({ snapshot, costMap: buildShopeeCostMap(custos), ajustes: { ads: null, affiliates: null, fullCost: null } });
  const sha = impressaoResultado(resultado);
  const calc = await repo.gravarCalculo(null, { extracaoId: x.id, clienteContaId: 7, competencia: "2026-09", versaoCalculo: resultado.summary.versaoCalculo, base: { id: 1, nome: "Base teste" }, costRows: custos, ajustes: { ads: null, affiliates: null, fullCost: null }, resumo: {}, resultadoSha256: sha });
  const p = { clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-09", origem: { extracaoId: x.id } };
  const salvo = { ...p, origem: { calculoId: calc.id } };

  const f = await S.obterFicha({ ...p, pedido: F.COM_AFILIADO, resultadoSha256Raw: sha }, deps);
  eq("ficha do processado: mesmo resultado da tela", [f.ficha.resumo.lc, f.identidade.resultadoSha256], [-2.02, sha]);
  eq("identidade completa", [f.identidade.conta, f.identidade.competencia, f.identidade.extracaoId, f.identidade.modo, f.identidade.baseCongelada], ["Loja A", "2026-09", x.id, "original", false]);
  await S.obterFicha({ ...p, pedido: F.SEM_AFILIADO }, deps);
  eq("segunda ficha não relê a extração", leituras, 1);
  const fs = await S.obterFicha({ ...salvo, pedido: F.COM_AFILIADO, resultadoSha256Raw: sha }, deps);
  eq("ficha do cálculo salvo", [fs.ficha.resumo.lc, fs.identidade.calculoId, fs.identidade.baseCongelada], [-2.02, calc.id, true]);

  custos = F.CUSTOS_BERMUDA.map((c) => ({ ...c, custo: 50 }));
  eq("custo alterado: o processado usa a base atual", (await S.obterFicha({ ...p, pedido: F.COM_AFILIADO }, deps)).ficha.resumo.lc, -7.02);
  await falha("tela com resultado antigo é recusada", () => S.obterFicha({ ...p, pedido: F.COM_AFILIADO, resultadoSha256Raw: sha }, deps), "RESULTADO_DIVERGENTE");
  eq("o salvo continua na base congelada", (await S.obterFicha({ ...salvo, pedido: F.COM_AFILIADO }, deps)).ficha.resumo.lc, -2.02);
  custos = F.CUSTOS_BERMUDA;

  await falha("conta de outro cliente", () => S.obterFicha({ ...p, clienteContaIdRaw: 8, pedido: F.COM_AFILIADO }, deps), "CONTA_NAO_PERTENCE_AO_CLIENTE");
  await falha("extração de outra conta (mesmo com cache quente)", () => S.obterFicha({ ...p, clienteSlugRaw: "outro", clienteContaIdRaw: 8, pedido: F.COM_AFILIADO }, deps), "SEM_EXTRACAO_SALVA");
  await falha("cálculo de outra conta", () => S.obterFicha({ ...salvo, clienteSlugRaw: "outro", clienteContaIdRaw: 8, pedido: F.COM_AFILIADO }, deps), "CALCULO_NAO_ENCONTRADO");
  await falha("cálculo de outra competência", () => S.obterFicha({ ...salvo, periodoRaw: "2026-08", pedido: F.COM_AFILIADO }, deps), "CALCULO_NAO_ENCONTRADO");
  await falha("pedido inexistente", () => S.obterFicha({ ...p, pedido: "NAOEXISTE01" }, deps), "PEDIDO_NAO_ENCONTRADO");
  await falha("origem ausente", () => S.obterFicha({ ...p, origem: {}, pedido: F.COM_AFILIADO }, deps), "ORIGEM_OBRIGATORIA");

  const l = await S.listarPedidos({ ...p, filtros: { busca: "AFILIADO01" } }, deps);
  eq("lista por sufixo do ID", l.pedidos.map((y) => [y.id, y.repasse, y.afiliados]), [[F.COM_AFILIADO, 49.79, 9.43]]);
  eq("vendas do produto", (await S.listarPedidos({ ...p, produto: { itemId: "900001", modelId: "9042" } }, deps)).pedidos.map((y) => y.id), [F.COM_AFILIADO]);
  eq("busca por valor devolve os dois (nunca escolhe um)", (await S.listarPedidos({ ...p, filtros: { busca: "89,55" } }, deps)).total, 2);
  await falha("grupo inválido", () => S.listarPedidos({ ...p, filtros: { grupo: "x" } }, deps), "FILTRO_INVALIDO");
  const prod = await S.obterProduto({ ...p, produto: { itemId: "900001" } }, deps);
  eq("produto: LC das variações", [prod.resumo.lc, prod.variacoes.length, prod.resumo.pedidos], [4.9, 2, 2]);
  const cmp = await S.comparar({ ...p, a: { tipo: "pedido", pedido: F.SEM_AFILIADO }, b: { tipo: "pedido", pedido: F.COM_AFILIADO } }, deps);
  eq("comparação: 8,94 explicado e variação sinalizada", [cmp.explicacaoRepasse.diferenca, cmp.explicacaoRepasse.residual, cmp.alertas.map((y) => y.campo)], [8.94, 0, ["variacao", "sku", "afiliado"]]);
  await falha("mediana sem amostra não é inventada", () => S.comparar({ ...p, a: { tipo: "pedido", pedido: F.SEM_AFILIADO }, b: { tipo: "mediana" } }, deps), "SEM_AMOSTRA");
  eq("conferência", (await S.conferirCalculo({ ...p, pedido: F.COM_AFILIADO, entrada: { resultado: 8.86 } }, deps)).conferencia.diferenca, 10.88);
  ok("verificações e populações", (await S.obterVerificacoes(p, deps)).verificacoes.every((v) => v.ok) && (await S.obterPopulacoes(p, deps)).confere);

  // Volume: paginação estável e limite do cache.
  const g = F.extracaoSintetica(6000);
  const x2 = await repo.gravarExtracao(null, { clienteContaId: 7, competencia: "2026-10", app: "erp", snapshot: { ...g.snapshot, competencia: "2026-10" } });
  const pg = { ...p, periodoRaw: "2026-10", origem: { extracaoId: x2.id } };
  custos = g.custos;
  const t = { filtros: { ordem: "lc", porPagina: 200, pagina: 1 } };
  const p1 = await S.listarPedidos({ ...pg, ...t }, deps), p2 = await S.listarPedidos({ ...pg, filtros: { ...t.filtros, pagina: 2 } }, deps);
  eq("páginas não repetem pedidos", new Set([...p1.pedidos, ...p2.pedidos].map((y) => y.id)).size, 400);
  ok("cache limitado por pedidos", [..._cache.values()].reduce((s, v) => s + v.pedidos, 0) <= 8000);
  _limparCache();

  // Rotas: mesmas guardas do fechamento, em todas as ações.
  const app = express();
  const eco = new Proxy({}, { get: () => (req, res) => res.json({ ok: true }) });
  const montar = (role, carteira) => criarRouter({ env: { SHOPEE_FECHAMENTO_API_GESTORES: "true" }, autenticar: (req, res, next) => { if (!role) return res.status(401).end(); req.user = { id: 1, role }; return next(); }, carteira, composicao: eco });
  const passa = (req, res, next) => next(), nega = (req, res) => res.status(403).json({ code: "FORA" });
  app.use("/anon", montar(null, passa)); app.use("/gestor", montar("user", passa)); app.use("/fora", montar("user", nega)); app.use("/seller", montar("seller", passa));
  const srv = app.listen(0, "127.0.0.1");
  await new Promise((ok2) => srv.once("listening", ok2));
  const url = (pref, a) => `http://127.0.0.1:${srv.address().port}/${pref}/cli/shopee/fechamento-api/composicao/${a}`;
  const st = async (pref, a) => (await fetch(url(pref, a), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status;
  for (const a of ["ficha", "pedidos", "produto", "populacoes", "verificacoes", "comparar", "conferir"]) eq(`guardas de ${a}`, [await st("anon", a), await st("gestor", a), await st("fora", a), await st("seller", a)], [401, 200, 403, 403]);
  srv.close();
  console.log(`${checks} verificações ok`);
})().catch((e) => { console.error(e); process.exit(1); });
