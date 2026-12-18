/*
 * Testes da Área de Feedback do Portal (OC-front).
 *
 * Nível 1 (estático, sem navegador): contratos do HTML/módulo e do menu.
 * Nível 2 (Chrome headless + CDP puro, mesmo harness de
 * Portal/vf-shell-navigation-recovery-ui.test.js): a página real
 * `feedback.html` é servida pelo http local (com o <meta vf-api-base>
 * apontando para ele mesmo) e as rotas /feedback são atendidas por um fake
 * em memória — nada sai para a rede.
 *
 * Rodar no Windows:
 *   node -r C:/Users/vicap/venforce-feedback/tools/chrome-shim.js Portal/feedback-ui.test.js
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
const html = fs.readFileSync(path.join(PORTAL_DIR, "feedback.html"), "utf8");
const js = fs.readFileSync(path.join(PORTAL_DIR, "feedback.js"), "utf8");
const shellJs = fs.readFileSync(path.join(PORTAL_DIR, "vf-shell.js"), "utf8");

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`ok ${checks} - ${name}`);
}

/* ═══════════════════════════ Nível 1 — estático ═════════════════════════ */

async function checksEstaticos() {
  await check("feedback.html: body tem data-vf-scope=global e data-vf-module=feedback", async () => {
    assert.match(html, /<body[^>]*data-vf-scope="global"[^>]*data-vf-module="feedback"/);
  });

  await check("feedback.html: carrega vf-shell.js e feedback.js como module", async () => {
    assert.match(html, /<script\s+type="module"\s+src="\.\/vf-shell\.js"\s*><\/script>/);
    assert.match(html, /<script\s+type="module"\s+src="\.\/feedback\.js"\s*><\/script>/);
  });

  await check("feedback.html: campo de arquivo é imagens (multiple, PNG/JPEG/WebP)", async () => {
    const input = html.match(/<input[^>]*id="feedback-imagens"[^>]*>/);
    assert.ok(input, "input de arquivo ausente");
    assert.match(input[0], /name="imagens"/);
    assert.match(input[0], /type="file"/);
    assert.match(input[0], /accept="[^"]*image\/png[^"]*image\/jpeg[^"]*image\/webp[^"]*"/);
    assert.match(input[0], /\bmultiple\b/);
  });

  await check("feedback.html: três abas acessíveis (Enviar, Meus envios, Todos os envios)", async () => {
    assert.match(html, /role="tablist"/);
    for (const rotulo of ["Enviar", "Meus envios", "Todos os envios"]) {
      assert.ok(html.includes(`>${rotulo}</button>`), `aba "${rotulo}" ausente`);
    }
    assert.match(html, /role="tab"/);
    assert.match(html, /aria-selected="true"/);
    assert.match(html, /role="alert"/);
  });

  await check("feedback.js: nenhum innerHTML/insertAdjacentHTML dinâmico", async () => {
    assert.doesNotMatch(js, /insertAdjacentHTML/);
    const atribuicoes = js.match(/\.innerHTML\s*=\s*[^;\n]*/g) || [];
    for (const trecho of atribuicoes) {
      assert.match(trecho, /^\.innerHTML\s*=\s*(""|''|``)\s*$/, `innerHTML dinâmico encontrado: ${trecho}`);
    }
    assert.doesNotMatch(js, /outerHTML\s*=/);
    assert.doesNotMatch(js, /document\.write\s*\(/);
  });

  await check("feedback.js: usa URL.createObjectURL e URL.revokeObjectURL", async () => {
    assert.match(js, /URL\.createObjectURL\(/);
    assert.match(js, /URL\.revokeObjectURL\(/);
  });

  await check("feedback.js: POST /feedback com FormData, timeoutMs 60000 e campo imagens", async () => {
    assert.match(js, /new FormData\(\)/);
    assert.match(js, /vfApi\.post\("\/feedback",\s*\{\s*body:\s*formData,\s*timeoutMs:\s*60000\s*\}\)/);
    assert.match(js, /formData\.append\("imagens",/);
    assert.match(js, /formData\.append\("tipo",/);
    assert.match(js, /formData\.append\("titulo",/);
    assert.match(js, /formData\.append\("descricao",/);
    assert.match(js, /formData\.append\("origem",/);
    assert.match(js, /formData\.append\("viewport",/);
  });

  await check("feedback.js: trata paste e drop de imagens", async () => {
    assert.match(js, /addEventListener\("paste"/);
    assert.match(js, /addEventListener\("drop"/);
    assert.match(js, /addEventListener\("dragover"/);
  });

  await check("feedback.js: redimensiona para 1600px e usa webp com fallback jpeg", async () => {
    assert.match(js, /LADO_MAX\s*=\s*1600/);
    assert.match(js, /toBlob/);
    assert.match(js, /"image\/webp"/);
    assert.match(js, /"image\/jpeg"/);
  });

  await check("feedback.js: baixa anexo com Authorization Bearer e vfApi.get/patch", async () => {
    assert.match(js, /Authorization:\s*`Bearer \$\{token\}`/);
    assert.match(js, /vfApi\.get\("\/feedback\/meus"/);
    assert.match(js, /vfApi\.get\("\/feedback"/);
    assert.match(js, /vfApi\.patch\(`\/feedback\/\$\{item\.id\}`/);
  });

  await check("vf-shell.js: item feedback em GLOBAIS e no fim do grupo Gestão", async () => {
    const item = shellJs.match(/\{\s*id:\s*"feedback",\s*label:\s*"Feedback",\s*rota:\s*"feedback\.html"\s*\}/);
    assert.ok(item, "item feedback ausente de GLOBAIS");
    assert.ok(!/papeis/.test(item[0]), "item feedback não deve ter papeis");
    const gestao = shellJs.match(/titulo:\s*"Gestão",\s*ids:\s*\[([^\]]*)\]/);
    assert.ok(gestao, "grupo Gestão ausente em GRUPOS_NAV");
    const ids = gestao[1].split(",").map((x) => x.trim().replace(/^"|"$/g, ""));
    assert.strictEqual(ids[ids.length - 1], "feedback", `feedback deveria ser o último id de Gestão: ${JSON.stringify(ids)}`);
    assert.ok(ids.includes("feedback"));
  });

  await check("vf-shell.js: ICONS tem chave feedback com SVG de balão de mensagem", async () => {
    const bloco = shellJs.match(/const ICONS = \{([\s\S]*?)\n\};/);
    assert.ok(bloco, "mapa ICONS não encontrado em vf-shell.js");
    const entrada = bloco[1].match(/(?:^|\n)\s*(?:"feedback"|feedback):\s*'([^']+)'/);
    assert.ok(entrada, "ICONS não tem a chave feedback — o item cai na sigla de fallback");
    assert.match(entrada[1], /<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"><\/path>/);
  });
}

/* ═══════════════════════ Nível 2 — Chrome headless ══════════════════════ */

const N97 = {
  id: 87, nome: "N97 Comercial", slug: "n97", ativo: true,
  temGrant: true, grantStatus: "conectado", temBase: true, setupScore: 100,
  statusOperacional: "pronto", ultimaSincronizacao: "2026-08-25T14:00:00Z", pendencias: [],
};
const N97_CONTAS = [
  {
    id: 42, cliente_id: 87, marketplace: "meli", nome: "Mercado Livre", slug: "ml",
    external_account_id: "182993004", is_primary: true, ativo: true,
    grant: { id: 900, ml_user_id: "1099887766", token_status: "valid", is_primary: true },
    base: { vinculo_id: 509, base_id: 9, slug: "base-9", nome: "Custo 2026", resolvido_por: "conta" },
  },
];
const PORTFOLIO = { ok: true, clientes: [N97] };
const CONTAS = { n97: N97_CONTAS };

const PNG_1X1_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const XSS_TITULO = "<img src=x onerror=window.__xss=1>";

const MEU_ITEM = {
  id: 77,
  tipo: "bug",
  titulo: XSS_TITULO,
  descricao: "Texto com <b>HTML</b> literal e & símbolos.",
  origem: "financeiro-v3.html",
  status: "novo",
  nota_admin: null,
  criado_em: "2026-12-18T12:00:00.000Z",
  atualizado_em: "2026-12-18T12:00:00.000Z",
  anexos: [{ id: 9, mime: "image/png", tamanho: 70 }],
};

const ADMIN_ITEM = {
  id: 91,
  tipo: "duvida",
  titulo: "Como exporto relatórios?",
  descricao: "Não encontrei o botão de exportar.",
  origem: "relatorios.html",
  status: "novo",
  nota_admin: null,
  criado_em: "2026-12-18T12:00:00.000Z",
  atualizado_em: "2026-12-18T12:00:00.000Z",
  user_agent: "Mozilla/5.0 VenForceTest",
  viewport: "1280x720",
  autor: { id: 42, nome: "Ana Lima", email: "ana@venforce.com" },
  anexos: [],
};

let serverPort = 0;
const posts = [];
const anexoRequests = [];
const patches = [];
let forcedPost = null;

function parseMultipart(buffer, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || "");
  if (!m) return [];
  const boundary = m[1] || m[2];
  const delim = Buffer.from(`--${boundary}`);
  const parts = [];
  let pos = buffer.indexOf(delim);
  while (pos >= 0) {
    let cursor = pos + delim.length;
    if (buffer[cursor] === 45 && buffer[cursor + 1] === 45) break;
    if (buffer[cursor] === 13 && buffer[cursor + 1] === 10) cursor += 2;
    const headerEnd = buffer.indexOf(Buffer.from("\r\n\r\n"), cursor);
    if (headerEnd < 0) break;
    const headerText = buffer.slice(cursor, headerEnd).toString("utf8");
    const dataStart = headerEnd + 4;
    const next = buffer.indexOf(delim, dataStart);
    if (next < 0) break;
    let dataEnd = next;
    if (buffer[dataEnd - 2] === 13 && buffer[dataEnd - 1] === 10) dataEnd -= 2;
    const headers = {};
    for (const line of headerText.split("\r\n")) {
      const idx = line.indexOf(":");
      if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
    const cd = headers["content-disposition"] || "";
    const name = (/name="([^"]*)"/.exec(cd) || [])[1];
    const filename = (/filename="([^"]*)"/.exec(cd) || [])[1];
    parts.push({ name, filename, contentType: headers["content-type"] || "", data: buffer.slice(dataStart, dataEnd) });
    pos = next;
  }
  return parts;
}

function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    const sendJson = (status, obj) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(obj));
    };

    if (u.pathname === "/seed.html") {
      const role = u.searchParams.get("role") === "admin" ? "admin" : "user";
      res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
      res.end(
        `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>seed</title></head><body><script>` +
          `localStorage.setItem("vf-token","test-token");` +
          `localStorage.setItem("vf-user",JSON.stringify({id:12,nome:"Ana Teste",role:${JSON.stringify(role)}}));` +
          `</script></body></html>`
      );
      return;
    }

    if (u.pathname === "/feedback.html") {
      const raw = fs.readFileSync(path.join(PORTAL_DIR, "feedback.html"), "utf8");
      const withMeta = raw.replace(
        "<head>",
        `<head>\n  <meta name="vf-api-base" content="http://127.0.0.1:${serverPort}">`
      );
      res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
      res.end(withMeta);
      return;
    }

    if (u.pathname === "/me/context") { sendJson(404, { ok: false }); return; }
    if (u.pathname === "/me/avatar") { sendJson(200, { ok: true, avatar: null }); return; }
    if (u.pathname === "/chat-ia/status") { sendJson(200, { ok: true, habilitado: false }); return; }
    if (u.pathname === "/operacao/cliente-360/clientes") { sendJson(200, PORTFOLIO); return; }
    const contasMatch = u.pathname.match(/^\/clientes\/([^/]+)\/contas$/);
    if (contasMatch) {
      const slug = decodeURIComponent(contasMatch[1]);
      sendJson(200, { ok: true, cliente: { id: 87, nome: "N97 Comercial", slug, ativo: true }, contas: CONTAS[slug] || [] });
      return;
    }

    if (u.pathname === "/feedback/anexos/9" && req.method === "GET") {
      anexoRequests.push({ url: req.url, authorization: req.headers.authorization || "" });
      const png = Buffer.from(PNG_1X1_B64, "base64");
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": String(png.length),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=300",
      });
      res.end(png);
      return;
    }

    if (u.pathname === "/feedback/meus" && req.method === "GET") {
      sendJson(200, { ok: true, total: 1, limit: 20, offset: 0, itens: [MEU_ITEM] });
      return;
    }

    if (u.pathname === "/feedback" && req.method === "GET") {
      sendJson(200, { ok: true, total: 1, limit: 20, offset: 0, itens: [ADMIN_ITEM] });
      return;
    }

    if (u.pathname === "/feedback" && req.method === "POST") {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks);
        const contentType = req.headers["content-type"] || "";
        posts.push({
          raw,
          contentType,
          parts: parseMultipart(raw, contentType),
          authorization: req.headers.authorization || "",
          userAgent: req.headers["user-agent"] || "",
        });
        if (forcedPost) sendJson(forcedPost.status, forcedPost.body);
        else sendJson(201, { ok: true, id: 123 });
      });
      return;
    }

    const patchMatch = u.pathname.match(/^\/feedback\/(\d+)$/);
    if (patchMatch && req.method === "PATCH") {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (_) { body = {}; }
        patches.push({ id: Number(patchMatch[1]), body });
        const atualizado = {
          ...ADMIN_ITEM,
          ...body,
          status: body.status || ADMIN_ITEM.status,
          nota_admin: typeof body.nota_admin === "string" && body.nota_admin.trim() ? body.nota_admin : null,
          anexos: [],
        };
        sendJson(200, { ok: true, envio: atualizado });
      });
      return;
    }

    const target = path.resolve(PORTAL_DIR, u.pathname.replace(/^\/+/, ""));
    if (!target.startsWith(path.resolve(PORTAL_DIR) + path.sep)) {
      res.writeHead(403).end("forbidden");
      return;
    }
    fs.readFile(target, (err, contents) => {
      if (err) { res.writeHead(404).end("not found"); return; }
      const ext = path.extname(target);
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
      res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(contents);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      serverPort = server.address().port;
      resolve(server);
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitChrome(port) {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) return;
    } catch (_) { /* aguardando */ }
    await sleep(50);
  }
  throw new Error("Chrome DevTools não iniciou.");
}

class Cdp {
  constructor(url) {
    this.socket = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
  }
  async open() {
    await new Promise((resolve, reject) => {
      this.socket.addEventListener("open", resolve, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (!message.id || !this.pending.has(message.id)) return;
      const { resolve, reject } = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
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
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "Falha na avaliação do navegador");
    return result.result.value;
  }
  close() { this.socket.close(); }
}

async function waitFor(cdp, expression, message) {
  for (let i = 0; i < 200; i++) {
    if (await cdp.evaluate(`Boolean(${expression})`)) return;
    await sleep(50);
  }
  throw new Error(message || `Timeout: ${expression}`);
}

async function runNavegador() {
  const server = await startServer();
  const base = `http://127.0.0.1:${serverPort}`;
  const debugPort = 29000 + Math.floor(Math.random() * 800);
  const chrome = childProcess.spawn(
    "google-chrome",
    [
      "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${path.join(os.tmpdir(), `vf-feedback-ui-${process.pid}-${debugPort}`)}`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  let cdp;
  try {
    await waitChrome(debugPort);
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    async function abrir(role, query = "") {
      await cdp.send("Page.navigate", { url: `${base}/seed.html?role=${encodeURIComponent(role)}` });
      await waitFor(
        cdp,
        `location.pathname === "/seed.html" && (function(){ try { return JSON.parse(localStorage.getItem("vf-user") || "{}").role === ${JSON.stringify(role)}; } catch (e) { return false; } })()`,
        "seed não gravou o papel"
      );
      await cdp.send("Page.navigate", { url: `${base}/feedback.html${query}` });
      await waitFor(
        cdp,
        `location.pathname === "/feedback.html" && document.getElementById("feedback-form") && document.getElementById("feedback-enviar") && !document.getElementById("feedback-enviar").disabled`,
        "feedback.html não inicializou"
      );
    }

    function setValue(id, value) {
      return cdp.evaluate(
        `(function(){ var el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return el.value; })()`
      );
    }

    /* (a) visibilidade da aba admin por papel */
    await abrir("user");
    await check("(a) usuário role=user não vê a aba Todos os envios", async () => {
      const info = await cdp.evaluate(
        `(function(){ var b = document.getElementById("feedback-tab-todos"); if (!b) return null; return { hidden: b.hidden, display: getComputedStyle(b).display }; })()`
      );
      assert.ok(!info || info.hidden === true || info.display === "none", `aba admin visível para user: ${JSON.stringify(info)}`);
      const rotulos = await cdp.evaluate(
        `Array.from(document.querySelectorAll('#feedback-abas [role="tab"]')).filter(function(b){ return !b.hidden; }).map(function(b){ return b.textContent.trim(); })`
      );
      assert.deepStrictEqual(rotulos, ["Enviar", "Meus envios"]);
    });

    await check("(a) admin vê a aba Todos os envios", async () => {
      await abrir("admin");
      const info = await cdp.evaluate(
        `(function(){ var b = document.getElementById("feedback-tab-todos"); return b ? { hidden: b.hidden, display: getComputedStyle(b).display, texto: b.textContent.trim() } : null; })()`
      );
      assert.ok(info, "aba Todos os envios ausente");
      assert.strictEqual(info.hidden, false);
      assert.notStrictEqual(info.display, "none");
      assert.strictEqual(info.texto, "Todos os envios");
    });

    await check("admin: Todos os envios mostra autor/UA recolhido e PATCH salva status e nota", async () => {
      await cdp.evaluate(`document.getElementById("feedback-tab-todos").click()`);
      await waitFor(cdp, `document.querySelector("#feedback-todos-lista .fb-envio--admin")`, "lista admin não carregou");
      const info = await cdp.evaluate(
        `(function(){
          var c = document.querySelector("#feedback-todos-lista .fb-envio--admin");
          var d = c.querySelector("details");
          return { texto: c.textContent, detalhesAberto: d ? d.open : null, temDetalhes: !!d };
        })()`
      );
      assert.ok(info.texto.includes("Ana Lima"), "autor (nome) ausente");
      assert.ok(info.texto.includes("ana@venforce.com"), "autor (e-mail) ausente");
      assert.ok(info.texto.includes("1280x720"), "viewport ausente");
      assert.ok(info.temDetalhes, "user-agent deveria estar em <details>");
      assert.strictEqual(info.detalhesAberto, false, "user-agent deveria começar recolhido");

      await cdp.evaluate(`(function(){
        var c = document.querySelector("#feedback-todos-lista .fb-envio--admin");
        var s = c.querySelector("select.fb-admin-status");
        s.value = "em_analise";
        s.dispatchEvent(new Event("change", { bubbles: true }));
        var t = c.querySelector("textarea");
        t.value = "Vou verificar";
        t.dispatchEvent(new Event("input", { bubbles: true }));
        c.querySelector("button.vf-btn--primary").click();
      })()`);
      await waitFor(
        cdp,
        `document.querySelector("#feedback-todos-lista .fb-envio--admin .vf-badge") && document.querySelector("#feedback-todos-lista .fb-envio--admin .vf-badge").textContent === "Em análise"`,
        "status do card admin não atualizou com o envio devolvido"
      );
      assert.ok(patches.length >= 1, "PATCH /feedback/:id não foi chamado");
      const ultimo = patches[patches.length - 1];
      assert.deepStrictEqual(ultimo, { id: 91, body: { status: "em_analise", nota_admin: "Vou verificar" } });
    });

    /* Fluxo do usuário comum */
    await abrir("user", "?origem=financeiro-v3.html");

    await check("contexto automático exibe origem, viewport e user-agent", async () => {
      const ctx = await cdp.evaluate(
        `({ origem: document.getElementById("feedback-contexto-origem").textContent, viewport: document.getElementById("feedback-contexto-viewport").textContent, ua: document.getElementById("feedback-contexto-ua").textContent })`
      );
      assert.strictEqual(ctx.origem, "financeiro-v3.html");
      assert.match(ctx.viewport, /^\d+x\d+$/);
      assert.ok(ctx.ua && ctx.ua.length > 0);
    });

    /* (b) título curto */
    await check("(b) título curto mostra erro em role=alert sem chamar a API", async () => {
      await setValue("feedback-titulo", "ab");
      await setValue("feedback-descricao", "Descrição suficientemente longa para passar.");
      const antes = posts.length;
      await cdp.evaluate(`document.getElementById("feedback-enviar").click()`);
      await waitFor(cdp, `document.getElementById("feedback-erro").textContent.length > 0`, "erro de título não apareceu");
      const info = await cdp.evaluate(
        `(function(){ var e = document.getElementById("feedback-erro"); return { texto: e.textContent, role: e.getAttribute("role"), foco: document.activeElement && document.activeElement.id }; })()`
      );
      assert.strictEqual(info.role, "alert");
      assert.match(info.texto, /título/i);
      assert.strictEqual(info.foco, "feedback-titulo");
      assert.strictEqual(posts.length, antes, "não deveria chamar a API com título inválido");
    });

    /* (c) envio válido com imagem gerada na página */
    await check("(c) envio válido com PNG 3000×1000 chega em multipart com imagem reduzida e limpa o formulário", async () => {
      await cdp.evaluate(`(async function(){
        var canvas = document.createElement("canvas");
        canvas.width = 3000; canvas.height = 1000;
        var ctx = canvas.getContext("2d");
        ctx.fillStyle = "#5a2a8f"; ctx.fillRect(0, 0, 3000, 1000);
        ctx.fillStyle = "#ffffff"; ctx.fillRect(100, 100, 2800, 800);
        var blob = await new Promise(function(resolve){ canvas.toBlob(resolve, "image/png"); });
        var file = new File([blob], "print.png", { type: "image/png" });
        var dt = new DataTransfer();
        dt.items.add(file);
        var input = document.getElementById("feedback-imagens");
        input.files = dt.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return file.size;
      })()`);
      await waitFor(
        cdp,
        `document.querySelectorAll("#feedback-miniaturas .fb-miniatura img").length === 1 && document.querySelector("#feedback-miniaturas .fb-miniatura img").src.indexOf("blob:") === 0`,
        "miniatura local da imagem não apareceu"
      );

      await cdp.evaluate(`(function(){ var r = document.querySelector('input[name="tipo"][value="bug"]'); r.checked = true; r.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      await setValue("feedback-titulo", "Erro ao gerar relatório");
      await setValue("feedback-descricao", "Ao abrir a tela de relatórios o botão de exportar não responde.");
      const viewport = await cdp.evaluate(`window.innerWidth + "x" + window.innerHeight`);
      const antes = posts.length;
      await cdp.evaluate(`document.getElementById("feedback-enviar").click()`);
      await waitFor(cdp, `document.getElementById("feedback-status").textContent === "Enviado! Obrigado."`, "mensagem de sucesso não apareceu");
      assert.strictEqual(posts.length, antes + 1, "POST /feedback não chegou ao fake");

      const post = posts[posts.length - 1];
      assert.match(post.contentType, /^multipart\/form-data;\s*boundary=/i);
      const campos = {};
      const imagens = [];
      for (const part of post.parts) {
        if (part.name === "imagens") imagens.push(part);
        else if (part.name) campos[part.name] = part.data.toString("utf8");
      }
      assert.strictEqual(campos.tipo, "bug");
      assert.strictEqual(campos.titulo, "Erro ao gerar relatório");
      assert.strictEqual(campos.descricao, "Ao abrir a tela de relatórios o botão de exportar não responde.");
      assert.strictEqual(campos.origem, "financeiro-v3.html");
      assert.strictEqual(campos.viewport, viewport);
      assert.strictEqual(imagens.length, 1, `esperada 1 parte imagens, vieram ${imagens.length}`);
      assert.match(imagens[0].contentType, /^image\/(webp|jpeg)$/);
      assert.match(imagens[0].filename, /^print-1\.(webp|jpg)$/);

      const b64 = imagens[0].data.toString("base64");
      const dims = await cdp.evaluate(
        `new Promise(function(resolve, reject){ var img = new Image(); img.onload = function(){ resolve({ w: img.naturalWidth, h: img.naturalHeight }); }; img.onerror = function(){ reject(new Error("imagem inválida")); }; img.src = "data:${imagens[0].contentType};base64,${b64}"; })`
      );
      assert.ok(dims.w > 0 && dims.h > 0, "imagem enviada não decodifica");
      assert.ok(dims.w <= 1600 && dims.h <= 1600, `dimensão ${dims.w}x${dims.h} excede 1600px`);
      assert.strictEqual(dims.w, 1600, `maior lado deveria ser reduzido a 1600px, veio ${dims.w}x${dims.h}`);
      assert.ok(Math.abs(dims.w / dims.h - 3) < 0.05, `proporção inesperada ${dims.w}x${dims.h}`);

      const depois = await cdp.evaluate(
        `({ titulo: document.getElementById("feedback-titulo").value, descricao: document.getElementById("feedback-descricao").value, miniaturas: document.querySelectorAll("#feedback-miniaturas .fb-miniatura").length, status: document.getElementById("feedback-status").textContent, contador: document.getElementById("feedback-descricao-contador").textContent })`
      );
      assert.strictEqual(depois.titulo, "");
      assert.strictEqual(depois.descricao, "");
      assert.strictEqual(depois.miniaturas, 0);
      assert.strictEqual(depois.status, "Enviado! Obrigado.");
      assert.match(depois.contador, /^0 \/ 5000$/);
    });

    /* (d) e (e) Meus envios */
    await check("(d) Meus envios renderiza título com HTML como texto literal e sem XSS", async () => {
      await cdp.evaluate(`document.getElementById("feedback-tab-meus").click()`);
      await waitFor(cdp, `document.querySelector("#feedback-meus-lista .fb-envio")`, "lista de Meus envios não carregou");
      const info = await cdp.evaluate(
        `(function(){
          var item = document.querySelector("#feedback-meus-lista .fb-envio");
          var titulo = item.querySelector(".fb-envio__titulo");
          return {
            titulo: titulo ? titulo.textContent : null,
            imgX: !!item.querySelector('img[src="x"]'),
            xss: typeof window.__xss,
            rotulo: item.querySelector(".vf-tag") ? item.querySelector(".vf-tag").textContent : null,
            badge: item.querySelector(".vf-badge") ? item.querySelector(".vf-badge").textContent : null,
            data: item.querySelector(".fb-envio__data") ? item.querySelector(".fb-envio__data").textContent : null
          };
        })()`
      );
      assert.strictEqual(info.titulo, XSS_TITULO);
      assert.strictEqual(info.imgX, false, "o HTML do título foi interpretado como markup");
      assert.strictEqual(info.xss, "undefined", "window.__xss foi definido — XSS");
      assert.strictEqual(info.rotulo, "Bug");
      assert.strictEqual(info.badge, "Novo");
      assert.ok(info.data && info.data !== "—", "data não formatada");
    });

    await check("(e) miniatura do anexo usa src blob: e a requisição levou Authorization: Bearer", async () => {
      await waitFor(
        cdp,
        `document.querySelector("#feedback-meus-lista .fb-anexo img") && document.querySelector("#feedback-meus-lista .fb-anexo img").src.indexOf("blob:") === 0`,
        "miniatura blob do anexo não apareceu"
      );
      const src = await cdp.evaluate(`document.querySelector("#feedback-meus-lista .fb-anexo img").src`);
      assert.ok(src.startsWith("blob:"), `src inesperado: ${src}`);
      assert.ok(anexoRequests.length >= 1, "anexo não foi requisitado");
      const req = anexoRequests[anexoRequests.length - 1];
      assert.ok(req.url.startsWith("/feedback/anexos/9"), `url inesperada: ${req.url}`);
      assert.strictEqual(req.authorization, "Bearer test-token", `Authorization inesperado: ${req.authorization}`);
    });

    /* (f) 429 */
    await check("(f) erro 429 mostra a mensagem da API e mantém os campos preenchidos", async () => {
      await cdp.evaluate(`document.getElementById("feedback-tab-enviar").click()`);
      await waitFor(cdp, `!document.getElementById("feedback-painel-enviar").hidden`, "aba Enviar não ativou");
      forcedPost = {
        status: 429,
        body: {
          ok: false,
          erro: "Você atingiu o limite de 10 envios por hora. Tente novamente mais tarde.",
          code: "FEEDBACK_LIMITE_ENVIOS",
        },
      };
      await cdp.evaluate(`(function(){ var r = document.querySelector('input[name="tipo"][value="sugestao"]'); r.checked = true; })()`);
      await setValue("feedback-titulo", "Título mantido após 429");
      await setValue("feedback-descricao", "Descrição longa o bastante para ser válida no envio.");
      const antes = posts.length;
      await cdp.evaluate(`document.getElementById("feedback-enviar").click()`);
      await waitFor(cdp, `document.getElementById("feedback-erro").textContent.indexOf("limite de 10 envios") >= 0`, "mensagem 429 não apareceu");
      const estado = await cdp.evaluate(
        `(function(){
          var b = document.getElementById("feedback-enviar");
          var e = document.getElementById("feedback-erro");
          return {
            titulo: document.getElementById("feedback-titulo").value,
            descricao: document.getElementById("feedback-descricao").value,
            erroRole: e.getAttribute("role"),
            erro: e.textContent,
            botaoTexto: b.textContent,
            botaoDesabilitado: b.disabled
          };
        })()`
      );
      assert.strictEqual(posts.length, antes + 1, "POST não foi tentado");
      assert.strictEqual(estado.erroRole, "alert");
      assert.match(estado.erro, /limite de 10 envios/);
      assert.strictEqual(estado.titulo, "Título mantido após 429");
      assert.strictEqual(estado.descricao, "Descrição longa o bastante para ser válida no envio.");
      assert.strictEqual(estado.botaoTexto, "Enviar feedback");
      assert.strictEqual(estado.botaoDesabilitado, false);
      forcedPost = null;
    });

    console.log(`\n✓ ${checks} verificações da Área de Feedback (estático + Chrome headless)`);
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGTERM");
    server.close();
  }
}

async function run() {
  await checksEstaticos();
  await runNavegador();
}

run().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
