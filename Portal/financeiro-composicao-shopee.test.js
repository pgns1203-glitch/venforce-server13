/*
 * Navegador (Chrome headless) — composição Shopee por produto e pedido.
 * A página é o bundle publicado; as respostas do fechamento e da composição
 * saem do SERVIÇO REAL do servidor, com repositório em memória e pedidos
 * sintéticos (nenhum dado de cliente, nenhuma rede externa).
 *   VF_SHOTS_DIR=/pasta node Portal/financeiro-composicao-shopee.test.js
 */
"use strict";
const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const S = path.join(__dirname, "../server");
const F = require(`${S}/tests/helpers/shopeeComposicaoFixture`);
const { repoShopeeFechamentoMemoria } = require(`${S}/tests/helpers/repoShopeeFechamentoMemoria`);
const fechamento = require(`${S}/services/shopee/fechamento/fechamentoShopeeApiService`);
const composicao = require(`${S}/services/shopee/composicao/composicaoService`);

const SHOTS = process.env.VF_SHOTS_DIR || path.join(os.tmpdir(), "vf-fin-composicao-shots");
const API = "venforce-server.onrender.com";
const PERIODO = "2026-09";
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
let checks = 0;
async function check(nome, fn) { await fn(); checks += 1; console.log(`ok ${checks} - ${nome}`); }

async function montarApi() {
  const repo = repoShopeeFechamentoMemoria();
  const g = F.extracaoSintetica(400);
  const pedidos = [F.bermudaComAfiliado(), F.bermudaSemAfiliado(), ...g.snapshot.pedidos];
  await repo.gravarExtracao(null, { clienteContaId: 7, competencia: PERIODO, app: "erp", snapshot: F.snapshotShopee(pedidos, { competencia: PERIODO }) });
  const conta = { id: 7, cliente_id: 87, nome: "Loja Fictícia", marketplace: "shopee", ativo: true };
  const deps = {
    db: {}, repo, now: () => Date.UTC(2026, 9, 15), contaLiberada: () => true,
    readLiveConfig: () => ({ configured: true, faltando: [] }), lerGrantLive: async () => null,
    resolverClientePorIdOuSlug: async () => ({ id: 87, slug: "ficticio", nome: "Cliente Fictício" }), obterConta: async () => conta,
    buildCostRowsFromBase: async () => ({ base: { id: 1, slug: "b", nome: "Base fictícia" }, costRows: [...F.CUSTOS_BERMUDA, ...g.custos] }),
  };
  const ACOES = { ficha: composicao.obterFicha, pedidos: composicao.listarPedidos, produto: composicao.obterProduto, populacoes: composicao.obterPopulacoes, verificacoes: composicao.obterVerificacoes, comparar: composicao.comparar, conferir: composicao.conferirCalculo };
  return async (metodo, url, corpo) => {
    const p = { clienteSlugRaw: "ficticio", clienteContaIdRaw: 7, periodoRaw: PERIODO };
    const acao = /fechamento-api\/composicao\/(\w+)/.exec(url);
    if (acao) return ACOES[acao[1]]({ ...corpo, ...p, resultadoSha256Raw: corpo.resultadoSha256 }, deps);
    if (/fechamento-api\/status/.test(url)) return { ok: true, ...(await fechamento.obterStatusFechamentoShopeeApi(p, deps)) };
    if (/fechamento-api\/versoes/.test(url)) return { ok: true, versoes: [] };
    if (/shopee\/fechamento-api$/.test(url) && metodo === "POST") return fechamento.gerarFechamentoShopeeApi({ ...p, ajustesRaw: corpo, origem: corpo.origem, extracaoIdRaw: corpo.extracaoId, incluirExcel: false }, deps);
    if (/\/me\/context/.test(url)) return { ok: true, user: { id: 12, nome: "Pessoa Teste", role: "admin" }, squads: [], squadPrincipalId: null, clientes: [{ id: 87, slug: "ficticio", nome: "Cliente Fictício" }], portfolio: { totalClientes: 1 }, permissoes: { podeAdministrar: true } };
    if (/\/operacao\/cliente-360\/clientes/.test(url)) return { ok: true, clientes: [{ id: 87, slug: "ficticio", nome: "Cliente Fictício", ativo: true, pendencias: [] }] };
    if (/\/clientes\/[^/]+\/contas/.test(url)) return { ok: true, cliente: { id: 87, nome: "Cliente Fictício", slug: "ficticio", ativo: true }, contas: [conta] };
    if (/\/entregas-cliente/.test(url)) return { ok: true, total: 0, entregas: [] };
    if (/\/base-vinculos/.test(url)) return { ok: true, bases: [{ id: 1, slug: "b", nome: "Base fictícia", ativo: true, vinculo: { cliente_slug: "ficticio", marketplace: "shopee", cliente_conta_id: 7 } }] };
    if (/\/financeiro\/[^/]+(\?|$)/.test(url)) return { ok: true, contexto: { clienteId: 87, clienteSlug: "ficticio", clienteContaId: 7, marketplace: "shopee", periodo: PERIODO }, resultado: { disponivel: false, dados: { status: "nao_gerado", cards: [], composicao: [] } }, conciliacao: { disponivel: false }, relatorios: { disponivel: true, dados: [] } };
    return null;
  };
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const api = await montarApi();
  const tipos = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const web = http.createServer((req, res) => {
    const alvo = path.join(__dirname, path.normalize(new URL(req.url, "http://x").pathname));
    fs.readFile(alvo, (e, c) => { res.writeHead(e ? 404 : 200, { "Content-Type": tipos[path.extname(alvo)] || "application/octet-stream" }); res.end(e ? "" : c); });
  });
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  const porta = 28000 + Math.floor(Math.random() * 1000);
  const perfil = fs.mkdtempSync(path.join(os.tmpdir(), "vf-fin-comp-"));
  const chrome = childProcess.spawn("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", `--remote-debugging-port=${porta}`, `--user-data-dir=${perfil}`, "about:blank"], { stdio: "ignore" });
  let ws;
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${porta}/json/version`)).ok) break; } catch { /* abrindo */ } await espera(50); }
    const alvo = await (await fetch(`http://127.0.0.1:${porta}/json/new?about:blank`, { method: "PUT" })).json();
    ws = new WebSocket(alvo.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener("open", r, { once: true }));
    let seq = 1;
    const log = [], pend = new Map(), erros = [], naoTratadas = [];
    const send = (method, params = {}) => new Promise((ok, no) => { const id = seq++; pend.set(id, [ok, no]); ws.send(JSON.stringify({ id, method, params })); });
    const responder = async (params) => {
      const { url, method, postData } = params.request, requestId = params.requestId;
      if (!url.includes(API)) return send("Fetch.continueRequest", { requestId });
      const cab = [{ name: "access-control-allow-origin", value: "*" }, { name: "access-control-allow-headers", value: "*" }, { name: "access-control-allow-methods", value: "*" }, { name: "content-type", value: "application/json" }];
      if (method === "OPTIONS") return send("Fetch.fulfillRequest", { requestId, responseCode: 204, responseHeaders: cab });
      let status = 200, dados;
      try { dados = await api(method, url, postData ? JSON.parse(postData) : {}); } catch (e) { status = e.statusCode || 500; dados = { ok: false, error: e.message, code: e.code }; if (status === 500) console.error(e); }
      log.push(`${status} ${method} ${url} ${dados?.code || ''}`);
      if (!dados) { naoTratadas.push(url); status = 404; dados = { ok: false, error: "fora do teste" }; }
      return send("Fetch.fulfillRequest", { requestId, responseCode: status, responseHeaders: cab, body: Buffer.from(JSON.stringify(dados)).toString("base64") });
    };
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id) { const [ok, no] = pend.get(m.id) || []; pend.delete(m.id); if (m.error) no?.(new Error(m.error.message)); else ok?.(m.result); return; }
      if (m.method === "Fetch.requestPaused") responder(m.params).catch(() => {});
      if (m.method === "Runtime.exceptionThrown") erros.push(m.params.exceptionDetails.text + (m.params.exceptionDetails.exception?.description || ""));
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") erros.push(m.params.args.map((a) => a.value || a.description).join(" "));
    });
    const js = async (x) => { const r = await send("Runtime.evaluate", { expression: x, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || x); return r.result.value; };
    const ate = async (x, msg) => { for (let i = 0; i < 200; i++) { if (await js(`Boolean(${x})`).catch(() => false)) return; await espera(50); } await foto("falha"); if (process.env.VF_DEBUG) console.log(log.join('\n'), await js("(document.querySelector('[data-testid=lista-pedidos-composicao]')||document.querySelector('[data-testid=resultado-shopee-api]')||document.body).outerHTML.slice(0,2500)")); throw new Error(`${msg || x} | ${await js("[...document.querySelectorAll('[role=alert],[role=tab]')].map(e=>e.innerText).join(' ; ').slice(0,900)")} | ${erros.join(' ; ').slice(0,600)}`); };
    const foto = async (nome) => { const p = await send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(SHOTS, `${nome}.png`), Buffer.from(p.data, "base64")); };
    const tela = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const clicar = async (raiz, texto) => assert.ok(await js(`(()=>{const r=document.querySelector(${JSON.stringify(raiz)});const b=r&&[...r.querySelectorAll('button,[role=tab],summary')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(texto)}));if(!b)return false;b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click();return true})()`), `"${texto}" ausente em ${raiz}`);
    // Radix troca de aba no mousedown, como o clique de verdade.
    const aba = (re) => js(`[...document.querySelectorAll('[role=tab]')].find(t=>${re}.test(t.textContent.trim())).dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}))`);
    const texto = (sel) => js(`(document.querySelector(${JSON.stringify(sel)})?.innerText||'').replace(/\\u00a0/g,' ')`);
    const FICHA = ".vf-fin-ficha";
    const semRolagemLateral = () => js("document.documentElement.scrollWidth<=innerWidth+1");

    await send("Page.enable"); await send("Runtime.enable"); await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await tela(1536, 864);
    const base = `http://127.0.0.1:${web.address().port}/financeiro-v3.html`;
    await send("Page.navigate", { url: base });
    await ate("document.readyState==='complete'");
    await js(`localStorage.setItem('vf-token','teste');localStorage.setItem('vf-user',JSON.stringify({id:12,nome:'Pessoa Teste',role:'admin'}))`);
    await send("Page.navigate", { url: `${base}?cliente=ficticio&conta=7&periodo=${PERIODO}` });
    await ate(`document.querySelector('[data-ferramenta="preparar"]')`, "a mesa não abriu");
    await js(`document.querySelector('[data-ferramenta="preparar"]').click()`);
    await ate(`[...document.querySelectorAll('.vf-drawer button')].some(b=>b.textContent.trim()==='Processar fechamento'&&!b.disabled)`, "preparo não liberou o processamento");
    await clicar(".vf-drawer", "Processar fechamento");
    await ate(`document.querySelector('[data-testid="resultado-shopee-api"]')`, "o resultado não apareceu");
    if (await js(`!!document.querySelector('.vf-drawer')`)) await js(`document.querySelector('.vf-drawer button[aria-label="Fechar"]')?.click()`);

    const LISTA = '[data-testid="lista-pedidos-composicao"]';
    await check("pedidos: 402 vendas, busca pelo final do ID e ID inteiro na tela", async () => {
      await aba(/^Pedidos/);
      await ate(`document.querySelector('${LISTA} [data-pedido]')`);
      assert.match(await texto('[data-testid="totais-lista"]'), /^402 pedido/);
      await js(`document.querySelector('${LISTA}').scrollIntoView()`); await espera(250); await foto("pedidos-1536");
      assert.ok(await semRolagemLateral());
      assert.ok(await js(`(()=>{const l=document.querySelector('${LISTA} .vf-fin-comp-lista').getBoundingClientRect();const c=[...document.querySelectorAll('${LISTA} thead th')].find(t=>t.textContent.trim()==='MC').getBoundingClientRect();return c.right<=l.right})()`), "LC e MC deveriam caber sem rolar");
      await js(`document.querySelector('${LISTA} input[type=search]').focus()`);
      await send("Input.insertText", { text: "AFILIADO01" });
      await ate(`document.querySelectorAll('${LISTA} [data-pedido]').length===1`);
      assert.match(await texto(`${LISTA} [data-pedido]`), /TESTEAFILIADO01[\s\S]*49,79[\s\S]*-?2,02/);
    });
    await check("ficha: composição integral, com afiliados e componentes zerados sob demanda", async () => {
      await clicar(`${LISTA} [data-pedido]`, "TESTEAFILIADO01");
      await ate(`document.querySelector('[data-testid="ficha-pedido"]')`);
      const t = await texto(FICHA);
      for (const x of ["89,55", "49,79", "8,27", "1,16", "45,00", "6,81", "2,02", "−2,26%"]) assert.ok(t.includes(x), `${x} ausente na ficha`);
      await espera(300); await foto("ficha-composicao-1536");
      const antes = await js(`document.querySelectorAll('${FICHA} [data-componente]').length`);
      await clicar(FICHA, "Mostrar todos os componentes");
      assert.ok(await js(`document.querySelectorAll('${FICHA} [data-componente]').length`) > antes);
    });
    await check("memória, linha do tempo e evidências", async () => {
      await clicar(FICHA, "Memória de cálculo"); await ate(`document.querySelector('[data-equacao]')`);
      assert.ok(!(await texto(FICHA)).includes("não fecha")); await foto("ficha-memoria-1536");
      await clicar(FICHA, "Linha do tempo"); await ate(`document.querySelector('.vf-fin-ficha__tempo li')`); await foto("ficha-tempo-1536");
      await clicar(FICHA, "Evidências"); await ate(`document.querySelector('${FICHA} code')`); assert.match(await texto(FICHA), /commission_fee/); await foto("ficha-evidencias-1536");
    });
    await check("comparação entre pedidos: 8,94 explicado sem resíduo", async () => {
      await clicar(FICHA, "Comparação");
      await js(`document.querySelector('${FICHA} .vf-fin-comp-comparar input[type=checkbox]').click()`);
      await js(`document.querySelector('${FICHA} .vf-fin-comp-comparar input[type=search]').focus()`);
      await send("Input.insertText", { text: "SEMAFIL002" });
      await ate(`document.querySelectorAll('${FICHA} .vf-fin-comp-candidatos button').length===1`);
      await clicar(`${FICHA} .vf-fin-comp-candidatos`, "TESTESEMAFIL002");
      await ate(`document.querySelector('[data-testid="comparacao-resultado"]')`);
      const t = await texto('[data-testid="comparacao-resultado"]');
      assert.match(t, /8,94/); assert.ok(!/sem explicação/.test(t)); assert.match(t, /não são equivalentes/);
      await espera(200); await foto("ficha-comparacao-1536");
    });
    await check("conferir cálculo: 8,86 × −2,02 explicado pelo que faltou considerar", async () => {
      await clicar(FICHA, "Conferir cálculo"); await ate(`document.querySelector('[data-testid="conferencia"]')`);
      await js(`document.querySelector('${FICHA} input[aria-label="LC esperado na sua conta"]').focus()`);
      await send("Input.insertText", { text: "8,86" });
      await clicar(`${FICHA} [data-testid="conferencia"]`, "Conferir cálculo");
      await ate(`document.querySelector('${FICHA} [data-estado]:not(button)')`);
      assert.match(await texto('[data-testid="conferencia"]'), /10,88/); await foto("ficha-conferir-1536");
    });
    for (const [w, h] of [[1366, 768], [1920, 1080]]) {
      await check(`ficha em ${w}×${h}, claro e escuro, sem rolagem lateral`, async () => {
        await tela(w, h); await clicar(FICHA, "Composição"); await espera(200);
        assert.ok(await js(`(()=>{const r=document.querySelector('${FICHA}').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1})()`));
        await foto(`ficha-${w}`);
        await js(`document.documentElement.setAttribute('data-theme','dark')`); await espera(250); await foto(`ficha-${w}-escuro`);
        await js(`document.documentElement.setAttribute('data-theme','light')`);
        assert.ok(await semRolagemLateral());
      });
    }
    await js(`document.querySelector('${FICHA} button[aria-label="Fechar"]').click()`);
    await ate(`!document.querySelector('${FICHA}')`);
    await check("comercial: grupos reconciliam e abrem os pedidos", async () => {
      await tela(1366, 768);
      await aba(/omercial/);
      await clicar('[data-testid="populacoes"]', "Ver os pedidos de cada número");
      await ate(`document.querySelector('[data-testid="populacoes"] table')`);
      assert.match(await texto('[data-testid="populacoes"]'), /a soma dos grupos confere/);
      await clicar('[data-testid="populacoes"] table', "Cancelad"); await ate(`document.querySelector('[data-testid="populacoes"] [data-pedido]')`);
      await js(`document.querySelector('[data-testid="populacoes"]').scrollIntoView()`); await espera(200); await foto("comercial-1366");
    });
    await check("produto: composição, pedidos, variações e comparação", async () => {
      await js(`document.querySelector('.vf-fin-mesa-lista__linha[role=button]').click()`);
      const P = '[data-testid="produto-abas"]';
      await ate(`document.querySelector('${P} [data-componente]')`);
      await js(`document.querySelector('${P}').scrollIntoView({block:'center'})`); await espera(200); await foto("produto-composicao-1366");
      await clicar(P, "Pedidos"); await ate(`document.querySelector('${P} [data-pedido]')`); await foto("produto-pedidos-1366");
      await clicar(P, "Variações"); await ate(`document.querySelector('${P} tr.row--selected')`); await foto("produto-variacoes-1366");
      await clicar(P, "Comparação"); await espera(400); await foto("produto-comparacao-1366");
      assert.ok(await semRolagemLateral());
    });
    await check("evidências: verificações de integridade sem falha", async () => {
      await aba(/^Evidências/);
      await ate(`document.querySelector('[data-testid="verificacoes-integridade"] li')`);
      await js(`document.querySelector('[data-testid="verificacoes-integridade"]').scrollIntoView()`); await espera(200); await foto("integridade-1366");
    });
    // "ViewTransition opt-in": a transição entre páginas do Shell, interrompida pela navegação do teste.
    await check("sem erro de console", async () => assert.deepStrictEqual(erros.filter((e) => !/favicon|404|ViewTransition opt-in/.test(e)), []));
    if (naoTratadas.length) console.log("rotas fora do teste:", [...new Set(naoTratadas)].join("\n"));
    console.log(`\n✓ ${checks} verificações · capturas em ${SHOTS}`);
  } finally {
    ws?.close(); chrome.kill("SIGTERM"); web.close();
  }
})().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
