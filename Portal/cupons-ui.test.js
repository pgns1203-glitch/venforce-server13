/*
 * Cupons — tela Portal (Mercado Livre + Shopee) · Onda 2 + UI das escritas da Onda 3.
 *
 * Chrome headless de verdade, 100% offline: a página é servida deste diretório, toda
 * chamada à API de produção é interceptada (Fetch.requestPaused) e respondida com dados
 * no formato real das rotas /api/cupons (status, lista, detalhe, preparar, executar).
 * O vf-shell.js é trocado por um stub mínimo que só expõe window.VF.context e emite
 * `vf:context` — exatamente a interface que a tela consome.
 *
 * Prova: escopo/módulo; conta tiktok sem chamar API; meli com resumo, filtros (query
 * string correta), selo "Exclusivo Minha página", null→"—", nome com HTML como texto
 * (nenhum <img> criado); Shopee não liberada → aviso e 0 listas; troca de conta descarta
 * resposta antiga; flag off → nota exata, sem botões de ação e 0 POST; flag on → criar
 * (preparar → revisão → confirmar → executar 1x com idempotencyKey mesmo com 2 cliques)
 * e encerrar; 504 ESCRITA_INCERTA → aviso sem reenvio; 409 divergente volta ao formulário;
 * responsivo estreito sem rolagem horizontal.
 *
 * Rodar: node Portal/cupons-ui.test.js   (CHROME_BIN opcional)
 */
"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = __dirname;
const PROD_HOST = "venforce-server.onrender.com";
const CHROME = process.env.CHROME_BIN
  || (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "google-chrome");

// ---------- dados no formato real de montarCupom ----------
function cupomMeli(over) {
  return Object.assign({
    marketplace: "meli",
    id: "C-MLB1001",
    nome: "Cupom de inverno",
    codigo: "INVERNO10",
    publico: "com_codigo",
    escopo: "itens",
    tipo: "valor",
    valor: 15,
    desconto_maximo: null,
    valor_minimo: 60,
    orcamento: 500,
    saldo: 320.5,
    usos: 12,
    limite_usos: null,
    inicio: "2026-12-20T15:00:00.000Z",
    fim: "2026-12-31T02:59:00.000Z",
    status_origem: "started",
    status_exibicao: "ativo",
    criado_pela_plataforma: false,
    audiencia: "todos",
    audiencia_origem: "campo",
    audiencia_bruta: null,
    exclusivo_minha_pagina: false,
    aplicacao: "codigo",
    renovacao_automatica: null,
    todos_anuncios: null,
    somente_leitura: false,
    motivo_somente_leitura: null,
    acoes: ["editar", "encerrar"],
    itens_total: null,
    detalhe_completo: true,
  }, over || {});
}

const CUPOM_INVERNO = cupomMeli({});
const CUPOM_SEGUIDORES = cupomMeli({
  id: "C-MLB1002",
  nome: '<img src=x onerror="window.__xss=1">Oferta seguidores',
  codigo: null,
  publico: "todos",
  tipo: null,
  valor: null,
  desconto_maximo: null,
  valor_minimo: null,
  orcamento: null,
  saldo: null,
  usos: null,
  limite_usos: null,
  inicio: null,
  fim: null,
  status_origem: "pending",
  status_exibicao: "agendado",
  audiencia: "seguidores",
  audiencia_origem: "nome",
  audiencia_bruta: null,
  exclusivo_minha_pagina: true,
  aplicacao: "automatica",
  somente_leitura: true,
  motivo_somente_leitura: "Cupom exclusivo: criar e gerenciar no Seller Center do marketplace.",
  acoes: [],
});
const CUPOM_ENCERRADO = cupomMeli({
  id: "C-MLB1003",
  nome: "Cupom antigo",
  codigo: "ANTIGO5",
  status_origem: "finished",
  status_exibicao: "encerrado",
  // ADENDO 4: audiência desconhecida → exclusivo null (sem selo "Exclusivo").
  audiencia: "desconhecida",
  audiencia_origem: null,
  exclusivo_minha_pagina: null,
  acoes: [],
  inicio: "2026-11-01T03:00:00.000Z",
  fim: "2026-11-30T02:59:00.000Z",
});

const CUPOM_ON_AGENDADO = cupomMeli({
  id: "C-MLBON001",
  nome: "Cupom agendado",
  codigo: "AGENDA10",
  tipo: "percentual",
  valor: 10,
  desconto_maximo: 25,
  valor_minimo: 80,
  orcamento: 300,
  saldo: 300,
  usos: 0,
  inicio: "2026-12-25T15:00:00.000Z",
  fim: "2026-12-31T02:59:00.000Z",
  status_origem: "pending",
  status_exibicao: "agendado",
  acoes: ["editar", "excluir"],
});
const CUPOM_ON_ATIVO = cupomMeli({
  id: "C-MLBON002",
  nome: "Cupom ativo",
  codigo: "ATIVO5",
  status_origem: "started",
  status_exibicao: "ativo",
  acoes: ["editar", "encerrar"],
});

const CUPOM_45 = cupomMeli({ id: "C-MLB4500", nome: "Cupom da conta 45", codigo: "CTA45", acoes: [] });
const CUPOM_46 = cupomMeli({ id: "C-MLB4600", nome: "Cupom da conta 46", codigo: "CTA46", acoes: [] });
const CUPOM_INCERTO = cupomMeli({ id: "C-MLB470", nome: "Cupom incerto", codigo: "INCERTO1", status_origem: "started", status_exibicao: "ativo", acoes: ["editar", "encerrar"] });

const NOMES = { 41: "Meli Flag Off", 42: "Meli Flag On", 43: "Shopee Bloqueada", 44: "TikTok", 45: "Meli Lenta", 46: "Meli Rápida", 47: "Meli Incerta" };

const ESCRITA = {
  campos_criar: ["nome", "codigo", "tipo", "valor", "desconto_maximo", "valor_minimo", "orcamento", "limite_usos", "inicio", "fim"],
  campos_editaveis: {
    agendado: ["nome", "codigo", "tipo", "valor", "desconto_maximo", "valor_minimo", "orcamento", "limite_usos", "inicio", "fim"],
    ativo: ["nome", "fim", "orcamento"],
  },
};

const CONTAS = {
  41: { marketplace: "meli", flagOn: false, cupons: [CUPOM_INVERNO, CUPOM_SEGUIDORES, CUPOM_ENCERRADO], avisos: ["1 cupom sem detalhe"], truncado: true },
  42: { marketplace: "meli", flagOn: true, cupons: [CUPOM_ON_AGENDADO, CUPOM_ON_ATIVO], avisos: [], truncado: false },
  43: {
    marketplace: "shopee",
    statusFixo: {
      ok: true, clienteContaId: 43, marketplace: "shopee", suportado: true, pronto: false,
      code: "SHOPEE_VOUCHER_NAO_LIBERADO",
      mensagem: "Cupons Shopee ainda não liberados.",
      dica: "O gateway de IP fixo ainda não libera o módulo voucher.",
    },
  },
  44: { marketplace: "tiktok" },
  45: { marketplace: "meli", flagOn: false, cupons: [CUPOM_45], avisos: [], truncado: false },
  46: { marketplace: "meli", flagOn: false, cupons: [CUPOM_46], avisos: [], truncado: false },
  47: { marketplace: "meli", flagOn: true, cupons: [CUPOM_INCERTO], avisos: [], truncado: false },
};

const CENARIO = { atrasoLista: {}, executar409: false };
const CHAMADAS = [];
const ESCRITAS = [];
const PREPARACOES = [];

function resumir(lista) {
  const r = { total: 0, agendados: 0, ativos: 0, encerrados: 0, excluidos: 0 };
  for (const c of lista) {
    r.total += 1;
    if (c.status_exibicao === "agendado") r.agendados += 1;
    else if (c.status_exibicao === "ativo") r.ativos += 1;
    else if (c.status_exibicao === "encerrado") r.encerrados += 1;
    else if (c.status_exibicao === "excluido") r.excluidos += 1;
  }
  return r;
}
function filtrar(lista, q) {
  const st = q.get("status") || "";
  const tipo = q.get("tipo") || "";
  const aud = q.get("audiencia") || "";
  const exc = q.get("exclusivo") || "";
  const busca = (q.get("busca") || "").toLowerCase();
  return lista.filter((c) => {
    if (st && c.status_exibicao !== st) return false;
    if (tipo && c.tipo !== tipo) return false;
    if (aud && c.audiencia !== aud) return false;
    if (exc === "sim" && c.exclusivo_minha_pagina !== true) return false;
    if (exc === "nao" && c.exclusivo_minha_pagina !== false) return false;
    if (busca) {
      const nome = (c.nome || "").toLowerCase();
      const cod = (c.codigo || "").toLowerCase();
      if (!nome.includes(busca) && !cod.includes(busca)) return false;
    }
    return true;
  });
}

// Stub do Shell: só a interface de contexto que a tela usa.
const SHELL_STUB = `
  (function(){
    var st = { id: 41, mk: "meli" };
    var nomes = ${JSON.stringify(NOMES)};
    window.VF = window.VF || {};
    window.VF.context = {
      getState: function(){ return "READY"; },
      getContext: function(){ return { clienteContaId: st.id }; },
      getAccountMeta: function(){ return { marketplace: st.mk, nome: nomes[st.id] || ("Conta " + st.id) }; },
      getSnapshot: function(){ return { cliente: { nome: "Cliente Teste" } }; },
    };
    window.__setCtx = function(id, mk){ st.id = id; st.mk = mk || "meli"; document.dispatchEvent(new CustomEvent("vf:context")); };
    document.dispatchEvent(new CustomEvent("vf:context"));
  })();
`;
const SEMENTE = `
  try { localStorage.setItem("vf-token", "cpn-ui-token"); } catch (e) {}
`;

function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/vf-shell.js") {
      res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" });
      res.end(SHELL_STUB);
      return;
    }
    const target = path.resolve(PORTAL_DIR, u.pathname.replace(/^\/+/, ""));
    if (!target.startsWith(path.resolve(PORTAL_DIR) + path.sep)) { res.writeHead(403).end("forbidden"); return; }
    fs.readFile(target, (err, contents) => {
      if (err) { res.writeHead(404).end("not found"); return; }
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
      res.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(contents);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function waitChrome(port) {
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) return; } catch (_) { /* aguardando */ }
    await sleep(50);
  }
  throw new Error("Chrome DevTools não iniciou.");
}

class Cdp {
  constructor(url) { this.socket = new WebSocket(url); this.nextId = 1; this.pending = new Map(); this.onEvent = null; }
  async open() {
    await new Promise((resolve, reject) => {
      this.socket.addEventListener("open", resolve, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
    this.socket.addEventListener("message", (event) => {
      const m = JSON.parse(event.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
        return;
      }
      if (m.method && this.onEvent) this.onEvent(m.method, m.params);
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error((result.exceptionDetails.exception && result.exceptionDetails.exception.description) || result.exceptionDetails.text || "Falha na avaliação");
    return result.result.value;
  }
  close() { this.socket.close(); }
}

async function waitFor(cdp, expression, message) {
  for (let i = 0; i < 140; i++) {
    let ok = false;
    try { ok = await cdp.evaluate(`Boolean(${expression})`); } catch (_) { ok = false; }
    if (ok) return;
    await sleep(50);
  }
  throw new Error(message || `Timeout: ${expression}`);
}

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`ok ${checks} - ${name}`);
}

function wire(cdp) {
  const excecoes = [];
  const respond = async (m, p) => {
    try { await cdp.send(m, p); } catch (err) { if (!/Invalid InterceptionId/.test(err.message || "")) throw err; }
  };
  cdp.onEvent = async (method, params) => {
    if (method === "Runtime.exceptionThrown") {
      excecoes.push(`${params?.exceptionDetails?.text || ""} ${params?.exceptionDetails?.exception?.description || ""}`.trim());
    }
    if (method !== "Fetch.requestPaused") return;
    const url = params.request.url;
    if (/fonts.(googleapis|gstatic).com/.test(url)) { await respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/css" }], body: "" }); return; }
    if (!url.includes(PROD_HOST)) { await respond("Fetch.continueRequest", { requestId: params.requestId }); return; }
    const cors = [
      { name: "access-control-allow-origin", value: "*" },
      { name: "access-control-allow-headers", value: "authorization,content-type" },
      { name: "access-control-allow-methods", value: "GET,POST,PUT,PATCH,DELETE,OPTIONS" },
    ];
    if (params.request.method === "OPTIONS") { await respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 204, responseHeaders: cors }); return; }
    const u = new URL(url);
    CHAMADAS.push(params.request.method + " " + u.pathname + u.search);
    const json = (obj, code) => respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: code || 200, responseHeaders: [...cors, { name: "content-type", value: "application/json" }], body: Buffer.from(JSON.stringify(obj)).toString("base64") });

    if (params.request.method !== "GET") {
      let body = null;
      try { body = JSON.parse(params.request.postData || "null"); } catch (_) { body = null; }
      ESCRITAS.push({ method: params.request.method, path: u.pathname, body, conta: Number((u.pathname.match(/\/contas\/(\d+)/) || [])[1] || 0) });
    }

    const m = u.pathname.match(/^\/api\/cupons\/contas\/(\d+)(\/.*)$/);
    if (!m) { await json({ ok: false, code: "ROTA_DESCONHECIDA", erro: "rota desconhecida no teste" }, 404); return; }
    const conta = Number(m[1]);
    const resto = m[2];
    const cfg = CONTAS[conta];
    if (!cfg) { await json({ ok: false, code: "CONTA_NAO_ENCONTRADA", erro: "Conta não encontrada." }, 404); return; }

    if (params.request.method === "GET" && resto === "/status") {
      if (cfg.statusFixo) { await json(cfg.statusFixo); return; }
      await json({
        ok: true, clienteContaId: conta, marketplace: cfg.marketplace, suportado: true, pronto: true,
        code: null, mensagem: null, dica: null,
        escrita_habilitada: cfg.flagOn === true,
        escrita: ESCRITA,
      });
      return;
    }

    if (params.request.method === "GET" && resto === "/cupons") {
      if (CENARIO.atrasoLista[conta]) await sleep(CENARIO.atrasoLista[conta]);
      const todos = cfg.cupons || [];
      const filtrados = filtrar(todos, u.searchParams);
      await json({
        ok: true, clienteContaId: conta, marketplace: cfg.marketplace,
        cupons: filtrados, resumo: resumir(filtrados), resumoTotal: resumir(todos),
        audiencias: {}, avisos: cfg.avisos || [], truncado: cfg.truncado === true,
      });
      return;
    }

    const mDet = resto.match(/^\/cupons\/([^/]+)$/);
    if (params.request.method === "GET" && mDet) {
      const id = decodeURIComponent(mDet[1]);
      const c = (cfg.cupons || []).find((x) => x.id === id);
      if (!c) { await json({ ok: false, code: "CUPOM_NAO_ENCONTRADO", erro: "Cupom não encontrado nesta conta." }, 404); return; }
      await json({ ok: true, clienteContaId: conta, marketplace: cfg.marketplace, cupom: c });
      return;
    }

    if (params.request.method === "POST" && resto === "/preparar") {
      if (cfg.flagOn !== true) {
        await json({ ok: false, code: "ESCRITA_DESABILITADA", erro: "Edição de cupons ainda não liberada neste ambiente." }, 403);
        return;
      }
      const body = ESCRITAS[ESCRITAS.length - 1] && ESCRITAS[ESCRITAS.length - 1].path === u.pathname ? ESCRITAS[ESCRITAS.length - 1].body : null;
      if (!body) { await json({ ok: false, code: "ENTRADA_INVALIDA", erro: "Valores inválidos para o cupom." }, 400); return; }
      const opId = "op-" + body.acao + "-" + conta + "-" + (PREPARACOES.length + 1);
      const fingerprint = "fp-" + (PREPARACOES.length + 1);
      let de = null;
      if (body.cupomId) de = (cfg.cupons || []).find((c) => c.id === body.cupomId) || null;
      const para = body.acao === "criar" ? (body.valores || {}) : body.acao === "editar" ? (body.valores || {}) : {};
      const riscos = body.acao === "criar" ? ["O cupom se soma às promoções ativas."]
        : body.acao === "encerrar" ? ["O encerramento é definitivo."]
          : body.acao === "excluir" ? ["A exclusão é definitiva."]
            : ["A alteração vale para os próximos usos."];
      PREPARACOES.push({ conta, body, opId, fingerprint });
      await json({
        ok: true, operacaoId: opId, fingerprint, acao: body.acao, marketplace: cfg.marketplace,
        cupomId: body.cupomId || null, de, para, riscos, avisos: [], expiraEm: new Date(Date.now() + 600000).toISOString(),
      });
      return;
    }

    if (params.request.method === "POST" && resto === "/executar") {
      const body = ESCRITAS[ESCRITAS.length - 1] && ESCRITAS[ESCRITAS.length - 1].path === u.pathname ? ESCRITAS[ESCRITAS.length - 1].body : null;
      await sleep(180);
      if (conta === 47) {
        await json({ ok: false, code: "ESCRITA_INCERTA", erro: "Sem confirmação do marketplace: o cupom pode ter sido alterado/criado. Confira a lista antes de tentar de novo.", operacaoId: body && body.operacaoId }, 504);
        return;
      }
      if (CENARIO.executar409) {
        await json({ ok: false, code: "OPERACAO_DIVERGENTE", erro: "O cupom mudou desde a preparação. Revise e prepare de novo." }, 409);
        return;
      }
      const prep = PREPARACOES.find((p) => p.opId === (body && body.operacaoId)) || {};
      await json({
        ok: true, operacaoId: body && body.operacaoId, status: "concluido",
        acao: (prep.body && prep.body.acao) || "criar",
        cupomId: prep.body && prep.body.cupomId ? prep.body.cupomId : "C-MLBNOVO1",
        cupom: null, avisos: ["O cupom se soma às promoções ativas."],
      });
      return;
    }

    await json({ ok: false, code: "ROTA_DESCONHECIDA", erro: "não previsto no teste" }, 404);
  };
  return excecoes;
}

async function run() {
  const server = await startServer();
  const porta = server.address().port;
  const debugPort = 23000 + Math.floor(Math.random() * 900);
  const perfil = fs.mkdtempSync(path.join(os.tmpdir(), "vf-cpn-ui-"));
  const chrome = childProcess.spawn(CHROME, [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run",
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${perfil}`, "about:blank",
  ], { stdio: "ignore" });

  let cdp;
  try {
    await waitChrome(debugPort);
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: SEMENTE });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    const excecoes = wire(cdp);

    const $t = (sel) => cdp.evaluate(`(document.querySelector(${JSON.stringify(sel)})||{}).textContent||""`);
    const setVal = (sel, value, ev) => cdp.evaluate(`(function(){ var el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error("sem elemento " + ${JSON.stringify(sel)}); el.value = ${JSON.stringify(String(value))}; el.dispatchEvent(new Event(${JSON.stringify(ev || "input")}, { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    const escritasDe = (re, conta) => ESCRITAS.filter((e) => re.test(e.path) && (conta === undefined || e.conta === conta));
    const chamadasLista = (conta) => CHAMADAS.filter((c) => new RegExp("^GET /api/cupons/contas/" + conta + "/cupons\\?").test(c));

    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/cupons.html` });
    await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "a lista real da conta 41 não carregou");

    await check("escopo CONTA do Shell: data-vf-scope=account, módulo cupons e sem seletor próprio", async () => {
      assert.strictEqual(await cdp.evaluate("document.body.dataset.vfScope"), "account");
      assert.strictEqual(await cdp.evaluate("document.body.dataset.vfModule"), "cupons");
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#selConta,#contaSelect,[data-fk=ctx-loja]').length"), 0);
      assert.match(await $t(".vf-page-header__title"), /Cupons/);
      assert.ok(await cdp.evaluate("document.getElementById('conteudoCupons').hidden === false"), "conteúdo deveria aparecer com a conta pronta");
      assert.strictEqual((await $t("#avisoTopo")).trim(), "");
      assert.ok(await cdp.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"), "a página não pode rolar na horizontal");
    });

    await check("meli: resumoTotal, selo Exclusivo Minha página, null vira — e nome com HTML é texto", async () => {
      const kpis = await cdp.evaluate("Array.from(document.querySelectorAll('#resumoCupons [data-kpi]')).map(function(k){ return [k.dataset.kpi, k.querySelector('.vf-kpi__value').textContent]; })");
      assert.deepStrictEqual(kpis, [["total", "3"], ["ativos", "1"], ["agendados", "1"], ["encerrados", "1"]]);
      const textoB = await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1002\"]').textContent");
      assert.match(textoB, /<img src=x onerror=/);
      assert.match(textoB, /Exclusivo Minha página/);
      assert.match(textoB, /Cupom exclusivo: criar e gerenciar no Seller Center/);
      assert.match(textoB, /Seguidores \(provável\)/);
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#corpoCupons img').length"), 0, "nome com HTML não pode criar <img>");
      assert.strictEqual(await cdp.evaluate("typeof window.__xss"), "undefined", "onerror do nome não pode executar");
      const celulasB = await cdp.evaluate("Array.from(document.querySelectorAll('#corpoCupons tr[data-cupom-id=\"C-MLB1002\"] td')).map(function(td){ return [td.getAttribute('data-label')||'', td.textContent.trim()]; })");
      const mapa = Object.fromEntries(celulasB);
      for (const rotulo of ["Código", "Desconto", "Mínimo", "Teto", "Orçamento / saldo", "Usos", "Vigência"]) {
        assert.strictEqual(mapa[rotulo], "—", `${rotulo} com null deveria ser —, veio ${JSON.stringify(mapa[rotulo])}`);
      }
      assert.strictEqual(await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1002\"] .cpn-selo-exclusivo').textContent"), "Exclusivo Minha página");
      // ADENDO 4: exclusivo null (audiência desconhecida) não mostra o selo "Exclusivo".
      assert.strictEqual(await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1003\"]') !== null && document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1003\"] .cpn-selo-exclusivo') === null"), true, "exclusivo null não pode ter selo Exclusivo");
      assert.doesNotMatch(await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1003\"]').textContent"), /Exclusivo/);
      const textoA = await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1001\"]').textContent");
      assert.match(textoA, /R\$\s?15,00/);
      assert.match(textoA, /R\$\s?60,00/);
      assert.match(textoA, /20\/12\/2026/);
      assert.match(textoA, /Ativo/);
      const avisos = await $t("#avisoLista");
      assert.match(avisos, /1 cupom sem detalhe/);
      assert.match(avisos, /Lista truncada/);
    });

    await check("filtros: query string correta, lista filtrada, busca com debounce e estado vazio", async () => {
      await setVal("#filtroStatus", "ativo", "change");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1", "filtro status=ativo não refiltrou");
      assert.ok(CHAMADAS.includes("GET /api/cupons/contas/41/cupons?status=ativo&tipo=&audiencia=&exclusivo=&busca="), "query string do filtro de status errada: " + JSON.stringify(CHAMADAS.slice(-3)));
      assert.match(await $t("#corpoCupons"), /Cupom de inverno/);

      await setVal("#filtroStatus", "", "change");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "limpar status não voltou os 3");
      await setVal("#filtroExclusivo", "sim", "change");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1 && Boolean(document.querySelector('#corpoCupons .cpn-selo-exclusivo'))", "filtro exclusivo=sim não filtrou");
      assert.ok(CHAMADAS.includes("GET /api/cupons/contas/41/cupons?status=&tipo=&audiencia=&exclusivo=sim&busca="), "query string do filtro exclusivo errada");
      await setVal("#filtroExclusivo", "", "change");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "limpar exclusivo não voltou os 3");

      const antesBusca = chamadasLista(41).length;
      await cdp.evaluate("(function(){ var i = document.getElementById('filtroBusca'); i.value = 'inverno'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1", "busca com debounce não filtrou");
      assert.ok(CHAMADAS.includes("GET /api/cupons/contas/41/cupons?status=&tipo=&audiencia=&exclusivo=&busca=inverno"), "query string da busca errada");
      assert.strictEqual(chamadasLista(41).length, antesBusca + 1, "busca com debounce deveria gerar só 1 chamada");
      assert.match(await $t("#corpoCupons"), /Cupom de inverno/);

      await setVal("#filtroBusca", "zzzz", "input");
      await waitFor(cdp, "!document.getElementById('vazioCupons').hidden && !document.querySelector('#corpoCupons tr[data-cupom-id]')", "estado vazio não apareceu");
      assert.strictEqual(await cdp.evaluate("document.getElementById('corpoCupons').textContent"), "Nenhum cupom encontrado.");

      await cdp.evaluate("document.getElementById('btnVazioLimpar').click()");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3 && document.getElementById('vazioCupons').hidden", "limpar filtros do vazio não voltou os 3");
      assert.ok(CHAMADAS.includes("GET /api/cupons/contas/41/cupons?status=&tipo=&audiencia=&exclusivo=&busca="), "limpar filtros deveria refazer a consulta vazia");
    });

    await check("detalhe em drawer (GET .../cupons/:id) e flag off: nota exata, sem ações e 0 POST", async () => {
      assert.strictEqual(await cdp.evaluate("document.getElementById('notaEscrita').hidden"), false);
      assert.strictEqual(await $t("#notaEscrita"), "Edição de cupons ainda não liberada neste ambiente");
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnCriarCupom').disabled"), true, "Criar cupom deveria estar desabilitado com a flag off");
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#corpoCupons [data-acao=editar],#corpoCupons [data-acao=encerrar],#corpoCupons [data-acao=excluir]').length"), 0, "sem botões de ação por cupom com a flag off");

      await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1001\"] [data-acao=detalhe]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').classList.contains('is-open') && /Cupom de inverno/.test(document.getElementById('detalheCabecalho').textContent)", "detalhe não abriu");
      assert.ok(CHAMADAS.includes("GET /api/cupons/contas/41/cupons/C-MLB1001"), "GET do detalhe não foi feito");
      const det = await $t("#detalheCabecalho");
      assert.match(det, /R\$\s?15,00/);
      assert.match(det, /R\$\s?60,00/);
      assert.match(await $t("#detalheSub"), /Mercado Livre/);
      assert.strictEqual(await cdp.evaluate("document.getElementById('detalheAcoes').hidden"), true, "detalhe com flag off não pode mostrar botões de escrita");
      assert.strictEqual(await cdp.evaluate("Array.from(document.querySelectorAll('#detalheAcoes button')).every(function(b){ return b.hidden; })"), true);
      await cdp.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
      await waitFor(cdp, "document.getElementById('cardDetalhe').hidden", "Esc não fechou o drawer");
      assert.strictEqual(escritasDe(/(preparar|executar)$/).length, 0, "flag off não pode enviar POST de escrita");
      assert.strictEqual(ESCRITAS.length, 0, "nenhuma escrita deveria ter saído");
    });

    await check("conta tiktok: aviso do marketplace sem chamar API", async () => {
      const antes = CHAMADAS.length;
      await cdp.evaluate("window.__setCtx(44, 'tiktok')");
      await waitFor(cdp, "document.getElementById('avisoTopo').textContent === 'Cupons não estão disponíveis para este marketplace.'", "aviso de marketplace sem suporte não apareceu");
      assert.strictEqual(await cdp.evaluate("document.getElementById('conteudoCupons').hidden"), true, "conteúdo deveria ficar oculto");
      await sleep(150);
      assert.ok(!CHAMADAS.slice(antes).some((c) => /\/api\/cupons\//.test(c)), "conta tiktok não pode chamar /api/cupons: " + JSON.stringify(CHAMADAS.slice(antes)));
    });

    await check("Shopee com status não liberado: aviso com mensagem/dica e 0 chamadas de lista", async () => {
      const antes = CHAMADAS.length;
      await cdp.evaluate("window.__setCtx(43, 'shopee')");
      await waitFor(cdp, "/Cupons Shopee ainda não liberados/.test(document.getElementById('avisoTopo').textContent)", "aviso de voucher não liberado não apareceu");
      const aviso = await $t("#avisoTopo");
      assert.match(aviso, /SHOPEE_VOUCHER_NAO_LIBERADO/);
      assert.match(aviso, /não libera o módulo voucher/);
      assert.strictEqual(await cdp.evaluate("document.getElementById('conteudoCupons').hidden"), true, "conteúdo deveria ficar oculto");
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnCriarCupom').disabled"), true);
      await sleep(150);
      const novas = CHAMADAS.slice(antes);
      assert.ok(novas.some((c) => /^GET \/api\/cupons\/contas\/43\/status$/.test(c)), "status da conta 43 deveria ter sido consultado");
      assert.ok(!novas.some((c) => /\/contas\/43\/cupons/.test(c)), "não pode chamar a lista da conta Shopee não liberada: " + JSON.stringify(novas));
    });

    await check("troca de conta descarta resposta antiga (token de geração)", async () => {
      CENARIO.atrasoLista[45] = 700;
      await cdp.evaluate("window.__setCtx(45, 'meli')");
      await sleep(80);
      await cdp.evaluate("window.__setCtx(46, 'meli')");
      await waitFor(cdp, "Boolean(document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB4600\"]'))", "conta 46 não carregou");
      await sleep(900);
      assert.strictEqual(await cdp.evaluate("Boolean(document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB4500\"]'))"), false, "resposta atrasada da conta 45 vazou para a 46");
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length"), 1, "só a conta 46 pode estar listada");
      CENARIO.atrasoLista[45] = 0;
    });

    await check("flag on: criar (preparar → revisão → confirmar → executar 1x com idempotencyKey mesmo com 2 cliques)", async () => {
      await cdp.evaluate("window.__setCtx(42, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 2 && !document.getElementById('btnCriarCupom').disabled", "conta 42 (flag on) não carregou");
      assert.strictEqual(await cdp.evaluate("document.getElementById('notaEscrita').hidden"), true, "nota de flag off não pode aparecer com a flag on");
      const postsAntes = ESCRITAS.filter((e) => e.conta === 42 && /\/contas\/42\/(preparar|executar)$/.test(e.path)).length;

      await cdp.evaluate("document.getElementById('btnCriarCupom').click()");
      await waitFor(cdp, "document.getElementById('cardCriar').classList.contains('is-open') && Boolean(document.querySelector('#criarPainel [data-cpn-form=\"criar\"]'))", "drawer de criar não abriu");
      assert.strictEqual(await $t("#criarAvisoMargem").then((t) => t.trim()), "O cupom se soma às promoções ativas; confira a margem.");
      const campos = await cdp.evaluate("Array.from(document.querySelectorAll('#criarPainel [data-campo]')).map(function(c){ return c.getAttribute('data-campo'); })");
      assert.deepStrictEqual(campos.slice().sort(), ["codigo", "desconto_maximo", "fim", "inicio", "limite_usos", "nome", "orcamento", "tipo", "valor", "valor_minimo"].sort());
      assert.strictEqual(await cdp.evaluate("document.querySelector('#criarPainel [data-campo-wrap=\"desconto_maximo\"]').hidden"), true, "teto deve começar oculto no tipo valor");
      await setVal('#criarPainel [data-campo="tipo"]', "percentual", "change");
      await waitFor(cdp, "document.querySelector('#criarPainel [data-campo-wrap=\"desconto_maximo\"]').hidden === false", "tipo percentual deveria mostrar o teto");

      await setVal('#criarPainel [data-campo="nome"]', "Cupom teste UI");
      await setVal('#criarPainel [data-campo="codigo"]', "TESTE10");
      await setVal('#criarPainel [data-campo="valor"]', "10");
      await setVal('#criarPainel [data-campo="desconto_maximo"]', "30");
      await setVal('#criarPainel [data-campo="valor_minimo"]', "50");
      await setVal('#criarPainel [data-campo="orcamento"]', "200");
      await setVal('#criarPainel [data-campo="limite_usos"]', "100");
      await setVal('#criarPainel [data-campo="inicio"]', "2026-12-23T10:00", "change");
      await setVal('#criarPainel [data-campo="fim"]', "2026-12-30T23:00", "change");

      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"preparar\"]').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]'))", "revisão do criar não apareceu");
      const prep = await $t("#criarPainel");
      assert.match(prep, /Revisão: Criar cupom/);
      assert.match(prep, /Novo cupom/);
      assert.match(prep, /Cupom teste UI/);
      assert.match(prep, /10%/);
      assert.match(prep, /R\$\s?30,00/);
      assert.match(prep, /O cupom se soma às promoções ativas\./);
      const prepBody = escritasDe(/\/contas\/42\/preparar$/, 42).slice(-1)[0].body;
      assert.strictEqual(prepBody.acao, "criar");
      assert.strictEqual(prepBody.valores.nome, "Cupom teste UI");
      assert.strictEqual(prepBody.valores.codigo, "TESTE10");
      assert.strictEqual(prepBody.valores.tipo, "percentual");
      assert.strictEqual(prepBody.valores.valor, 10);
      assert.strictEqual(prepBody.valores.desconto_maximo, 30);
      assert.strictEqual(prepBody.valores.valor_minimo, 50);
      assert.strictEqual(prepBody.valores.orcamento, 200);
      assert.strictEqual(prepBody.valores.limite_usos, 100);
      assert.match(prepBody.valores.inicio, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.match(prepBody.valores.fim, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.strictEqual(escritasDe(/\/contas\/42\/executar$/, 42).length, 0, "executar não pode sair antes do Confirmar");

      const listasAntes = chamadasLista(42).length;
      await cdp.evaluate("(function(){ var b = document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]'); b.click(); b.click(); })()");
      await waitFor(cdp, "document.getElementById('cardCriar').hidden && /Cupom criado\\./.test(document.getElementById('avisoOperacao').textContent)", "criação não concluiu");
      await sleep(250);
      const execs = escritasDe(/\/contas\/42\/executar$/, 42);
      assert.strictEqual(execs.length, 1, "2 cliques no Confirmar devem gerar só 1 POST executar");
      const execBody = execs[0].body;
      assert.strictEqual(execBody.operacaoId, PREPARACOES[PREPARACOES.length - 1].opId);
      assert.strictEqual(execBody.fingerprint, PREPARACOES[PREPARACOES.length - 1].fingerprint);
      assert.match(execBody.idempotencyKey, /^[A-Za-z0-9_-]{8,100}$/, "idempotencyKey fora do formato");
      await waitFor(cdp, `(${chamadasLista(42).length}) > ${listasAntes}`, "a lista não recarregou após executar");
      assert.strictEqual(ESCRITAS.filter((e) => e.conta === 42 && /\/contas\/42\/(preparar|executar)$/.test(e.path)).length, postsAntes + 2, "deveria ter 1 preparar + 1 executar");
    });

    await check("flag on: editar mostra só campos editáveis e encerrar executa com revisão", async () => {
      await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLBON002\"] [data-acao=detalhe]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').classList.contains('is-open') && /Cupom ativo/.test(document.getElementById('detalheCabecalho').textContent)", "detalhe da conta 42 não abriu");
      assert.strictEqual(await cdp.evaluate("document.getElementById('detalheAcoes').hidden"), false, "ações de escrita deveriam aparecer com a flag on");
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnDetalheEditar').hidden"), false);
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnDetalheEncerrar').hidden"), false);
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnDetalheExcluir').hidden"), true, "cupom ativo não tem Excluir");

      await cdp.evaluate("document.getElementById('btnDetalheEditar').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#opPainel [data-cpn-form=\"editar\"]'))", "form de editar não apareceu");
      const camposEd = await cdp.evaluate("Array.from(document.querySelectorAll('#opPainel [data-campo]')).map(function(c){ return c.getAttribute('data-campo'); })");
      assert.deepStrictEqual(camposEd.slice().sort(), ["nome", "fim", "orcamento"].sort(), "editar ativo deve mostrar só campos_editaveis.ativo");
      assert.strictEqual(await cdp.evaluate("document.querySelector('#opPainel [data-campo=\"nome\"]').value"), "Cupom ativo");
      await cdp.evaluate("document.querySelector('#opPainel [data-cpn-acao=\"cancelar\"]').click()");
      await waitFor(cdp, "document.getElementById('opPainel').hidden", "Cancelar não fechou o painel de edição");

      await cdp.evaluate("document.getElementById('btnDetalheEncerrar').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]'))", "revisão de encerrar não apareceu");
      const rev = await $t("#opPainel");
      assert.match(rev, /Revisão: Encerrar cupom/);
      assert.match(rev, /O cupom será encerrado\./);
      assert.match(rev, /Riscos/);
      assert.match(rev, /O encerramento é definitivo\./);
      assert.match(rev, /Cupom ativo/);
      const prepEnc = escritasDe(/\/contas\/42\/preparar$/, 42).slice(-1)[0].body;
      assert.deepStrictEqual(prepEnc, { acao: "encerrar", cupomId: "C-MLBON002" });
      const execAntes = escritasDe(/\/contas\/42\/executar$/, 42).length;
      const listasAntes = chamadasLista(42).length;
      await cdp.evaluate("document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').hidden && /Cupom encerrado\\./.test(document.getElementById('avisoOperacao').textContent)", "encerramento não concluiu");
      const execs = escritasDe(/\/contas\/42\/executar$/, 42);
      assert.strictEqual(execs.length, execAntes + 1, "encerrar deve gerar 1 executar");
      assert.match(execs[execs.length - 1].body.idempotencyKey, /^[A-Za-z0-9_-]{8,100}$/);
      await waitFor(cdp, `(${chamadasLista(42).length}) > ${listasAntes}`, "a lista não recarregou após encerrar");
    });

    await check("504 ESCRITA_INCERTA: aviso exato, sem botão de reenviar e 1 só POST", async () => {
      await cdp.evaluate("window.__setCtx(47, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1 && !document.getElementById('btnCriarCupom').disabled", "conta 47 não carregou");
      await cdp.evaluate("document.getElementById('btnCriarCupom').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-form=\"criar\"]'))", "form de criar (47) não abriu");
      await setVal('#criarPainel [data-campo="nome"]', "Cupom incerto");
      await setVal('#criarPainel [data-campo="valor"]', "20");
      await setVal('#criarPainel [data-campo="valor_minimo"]', "100");
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"preparar\"]').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]'))", "revisão (47) não apareceu");
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-escrita-incerta]'))", "aviso de escrita incerta não apareceu");
      assert.strictEqual((await $t("#criarPainel [data-escrita-incerta]")).trim(), "Pode ter sido aplicado; confira a lista antes de tentar de novo.");
      const botoes = await cdp.evaluate("Array.from(document.querySelectorAll('#criarPainel button')).map(function(b){ return b.textContent.trim(); })");
      assert.ok(!botoes.some((t) => /Confirmar|Tentar de novo|Reenviar/i.test(t)), "não pode oferecer reenvio após ESCRITA_INCERTA: " + JSON.stringify(botoes));
      assert.ok(botoes.includes("Fechar"), "deveria ter só Fechar");
      const execs = escritasDe(/\/contas\/47\/executar$/, 47);
      assert.strictEqual(execs.length, 1, "executar incerto deve sair 1 vez só");
      await sleep(350);
      assert.strictEqual(escritasDe(/\/contas\/47\/executar$/, 47).length, 1, "não pode haver reenvio automático");
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"fechar-incerto\"]').click()");
      await waitFor(cdp, "document.getElementById('cardCriar').hidden", "Fechar não fechou o drawer");
    });

    await check("409 OPERACAO_DIVERGENTE: mensagem e volta ao formulário com os valores digitados", async () => {
      CENARIO.executar409 = true;
      await cdp.evaluate("window.__setCtx(42, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 2 && !document.getElementById('btnCriarCupom').disabled", "conta 42 não voltou");
      await cdp.evaluate("document.getElementById('btnCriarCupom').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-form=\"criar\"]'))", "form de criar (409) não abriu");
      await setVal('#criarPainel [data-campo="nome"]', "Cupom divergente");
      await setVal('#criarPainel [data-campo="valor"]', "12");
      await setVal('#criarPainel [data-campo="valor_minimo"]', "40");
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"preparar\"]').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]'))", "revisão (409) não apareceu");
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-form=\"criar\"]')) && /OPERACAO_DIVERGENTE/.test(document.getElementById('criarPainel').textContent)", "409 não voltou ao formulário com a mensagem");
      assert.match(await $t("#criarPainel"), /cupom mudou desde a preparação/i);
      assert.strictEqual(await cdp.evaluate("document.querySelector('#criarPainel [data-campo=\"nome\"]').value"), "Cupom divergente", "valores digitados deveriam ser preservados");
      assert.strictEqual(await cdp.evaluate("Boolean(document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]'))"), false, "não pode manter Confirmar após divergente");
      CENARIO.executar409 = false;
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"cancelar\"]').click()");
      await waitFor(cdp, "document.getElementById('cardCriar').hidden", "Cancelar não fechou o drawer de criar");
    });

    await check("responsivo: no estreito tabela vira cartões e nada rola na horizontal", async () => {
      await cdp.evaluate("window.__setCtx(41, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "conta 41 não voltou");
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 820, height: 1000, deviceScaleFactor: 1, mobile: false });
      await sleep(200);
      const semRolagem = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 && document.querySelector('.cpn-card').scrollWidth <= document.querySelector('.cpn-card').clientWidth + 1";
      assert.ok(await cdp.evaluate(semRolagem), "a lista rola na horizontal no estreito");
      assert.strictEqual(await cdp.evaluate("getComputedStyle(document.querySelector('.cpn-tabela thead')).display"), "none", "cabeçalho da tabela deveria sumir em cartões ≤1080px");
      assert.strictEqual(await cdp.evaluate("getComputedStyle(document.querySelector('#corpoCupons tr')).display"), "grid", "linhas deveriam virar cartões ≤1080px");
      await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1002\"] [data-acao=detalhe]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').classList.contains('is-open') && /Oferta seguidores/.test(document.getElementById('detalheCabecalho').textContent)", "detalhe não abriu no estreito");
      const semRolagemDetalhe = "document.querySelector('#cardDetalhe .vf-drawer__body').scrollWidth <= document.querySelector('#cardDetalhe .vf-drawer__body').clientWidth + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1";
      assert.ok(await cdp.evaluate(semRolagemDetalhe), "o detalhe rola na horizontal no estreito");
      await cdp.evaluate("document.getElementById('btnDetalheFechar').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').hidden", "detalhe não fechou no estreito");
    });

    assert.deepStrictEqual(excecoes, [], "exceções no navegador: " + excecoes.join(" | "));
    console.log(`\n${checks} verificações ok — cupons-ui`);
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    server.close();
    try { fs.rmSync(perfil, { recursive: true, force: true }); } catch (_) { /* perfil ainda em uso */ }
  }
}

run().catch((e) => { console.error("FAIL", e && e.stack || e); process.exit(1); });
