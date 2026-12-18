/* Tela pública do seller (pedido-seller.html) — teste de UI no Chrome headless
   via CDP. Servidor http local serve a página real com charset=utf-8 e injeta um
   <script> de fetch falso no contrato das rotas públicas
   /public/pedidos-seller/:token e .../responder. Harness copiado de
   criar-anuncios-meli-upagem-ui.test.js. */
"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = __dirname;
const API_BASE = "https://venforce-server.onrender.com";
const TOKEN = "0123456789abcdef".repeat(4);
const USER_DATA_DIR = path.join(os.platform() === "win32" ? "C:\\tmp" : "/tmp", `vf-pedido-seller-${process.pid}`);
const MSG_CONFIRMACAO = "Respostas enviadas. Obrigado! A equipe vai conferir e seguir com os anúncios.";

function gtinValido(codigo) {
  if (!/^\d+$/.test(codigo) || ![8, 12, 13, 14].includes(codigo.length)) return false;
  let soma = 0;
  let peso = 3;
  for (let i = codigo.length - 2; i >= 0; i--) {
    soma += Number(codigo[i]) * peso;
    peso = peso === 3 ? 1 : 3;
  }
  const dv = (10 - (soma % 10)) % 10;
  return dv === Number(codigo[codigo.length - 1]);
}
function gerarGtin(base) {
  let soma = 0;
  let peso = 3;
  for (let i = base.length - 1; i >= 0; i--) {
    soma += Number(base[i]) * peso;
    peso = peso === 3 ? 1 : 3;
  }
  return base + ((10 - (soma % 10)) % 10);
}
const GTIN_OK = gerarGtin("789123456780");
const GTIN_ERRADO = GTIN_OK.slice(0, -1) + ((Number(GTIN_OK.slice(-1)) + 1) % 10);
assert.ok(gtinValido(GTIN_OK), "GTIN de teste inválido");
assert.strictEqual(gtinValido(GTIN_ERRADO), false, "GTIN errado deveria ser inválido");

// Backend falso. F.chamadas registra tudo; F.pedido mantém as respostas mescladas.
const FAKE = `<script>
(function () {
  function copia(o) { return JSON.parse(JSON.stringify(o)); }
  function resposta(status, body) {
    return new Promise(function (resolve) {
      setTimeout(function () {
        resolve(new Response(JSON.stringify(body), { status: status, headers: { "Content-Type": "application/json" } }));
      }, 10);
    });
  }
  function pedidoBase() {
    var status = sessionStorage.getItem("ps-status") || "aberto";
    return {
      loja: "Loja da Ana",
      status: status,
      expiraEm: "2027-01-05T15:00:00.000Z",
      respondidoEm: status === "respondido" || status === "aplicado" ? "2026-12-18T12:00:00.000Z" : null,
      produtos: [
        {
          chave: "p1",
          titulo: "Garrafa térmica 1L",
          capa: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NCIgaGVpZ2h0PSI2NCI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiBmaWxsPSIjZGRkIi8+PC9zdmc+",
          campos: [
            { id: "custo", rotulo: "Quanto você paga por unidade (custo)", tipo: "moeda", unidade: "R$", obrigatorio: false },
            { id: "estoque", rotulo: "Quantas unidades você tem em estoque", tipo: "inteiro", unidade: "un", obrigatorio: true },
            { id: "atributo:GTIN", rotulo: "Código de barras (EAN)", tipo: "gtin", unidade: null, obrigatorio: true },
            { id: "atributo:SELLER_PACKAGE_LENGTH", rotulo: "Comprimento da caixa", tipo: "cm", unidade: "cm", obrigatorio: true },
            { id: "atributo:SELLER_PACKAGE_WIDTH", rotulo: "Largura da caixa", tipo: "cm", unidade: "cm", obrigatorio: true },
            { id: "atributo:SELLER_PACKAGE_HEIGHT", rotulo: "Altura da caixa", tipo: "cm", unidade: "cm", obrigatorio: true },
            { id: "atributo:SELLER_PACKAGE_WEIGHT", rotulo: "Peso da caixa com o produto", tipo: "kg", unidade: "kg", obrigatorio: true }
          ],
          respostas: {}
        },
        {
          chave: "p2",
          titulo: 'Caneca <img src=x onerror="window.__xss=1">',
          capa: null,
          campos: [
            { id: "custo", rotulo: "Quanto você paga por unidade (custo)", tipo: "moeda", unidade: "R$", obrigatorio: false }
          ],
          respostas: {}
        }
      ]
    };
  }
  var F = window.F = {
    chamadas: [],
    cenario: sessionStorage.getItem("ps-cenario") || "ok",
    pedido: pedidoBase(),
    erroResponder: null
  };
  window.fetch = function (url, opts) {
    var o = opts || {};
    var metodo = o.method || "GET";
    var corpo = null;
    if (o.body) {
      if (typeof o.body === "string") { try { corpo = JSON.parse(o.body); } catch (e) { corpo = o.body; } }
      else corpo = o.body;
    }
    var urlStr = String(url);
    F.chamadas.push({ metodo: metodo, url: urlStr, corpo: corpo, cabecalhos: o.headers || null });
    var u = new URL(urlStr, "http://localhost");
    var p = u.pathname;
    var prefixo = "/public/pedidos-seller/";
    if (p.indexOf(prefixo) !== 0) return resposta(404, { ok: false, codigo: "NAO_ENCONTRADO", motivo: "Link inválido ou expirado." });
    var partes = p.slice(prefixo.length).split("/");
    var token = partes[0] || "";
    var acao = partes[1] || "";
    if (metodo === "GET" && !acao) {
      if (!token) return resposta(404, { ok: false, codigo: "NAO_ENCONTRADO", motivo: "Link inválido ou expirado." });
      if (F.cenario === "rede") return Promise.reject(new TypeError("Failed to fetch"));
      if (F.cenario === "404") return resposta(404, { ok: false, codigo: "NAO_ENCONTRADO", motivo: "Link inválido ou expirado." });
      if (F.cenario === "429") return resposta(429, { ok: false, codigo: "LIMITE_TENTATIVAS", motivo: "Muitas tentativas. Tente novamente em alguns minutos." });
      return resposta(200, { ok: true, pedido: copia(F.pedido) });
    }
    if (metodo === "POST" && acao === "responder") {
      if (F.erroResponder) return resposta(F.erroResponder.status, F.erroResponder.body);
      if (F.cenario === "rede") return Promise.reject(new TypeError("Failed to fetch"));
      var body = corpo || {};
      var enviar = !!body.enviar;
      var respostas = body.respostas || {};
      Object.keys(respostas).forEach(function (chave) {
        var prod = null;
        F.pedido.produtos.forEach(function (pr) { if (pr.chave === chave) prod = pr; });
        if (!prod) return;
        var campos = respostas[chave] || {};
        Object.keys(campos).forEach(function (campo) {
          var v = campos[campo];
          if (v === null || v === "") delete prod.respostas[campo];
          else prod.respostas[campo] = v;
        });
      });
      if (enviar) { F.pedido.status = "respondido"; F.pedido.respondidoEm = new Date().toISOString(); }
      return resposta(200, { ok: true, pedido: copia(F.pedido) });
    }
    return resposta(404, { ok: false, codigo: "NAO_ENCONTRADO", motivo: "Link inválido ou expirado." });
  };
})();
</script>`;

function paginaComFake() {
  const html = fs.readFileSync(path.join(PORTAL_DIR, "pedido-seller.html"), "utf8");
  return html.replace("<head>", "<head>" + FAKE);
}

function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/pedido-seller.html") {
      let pagina;
      try { pagina = paginaComFake(); }
      catch (err) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("erro ao ler pedido-seller.html: " + err.message);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(pagina);
      return;
    }
    if (/fonts\.googleapis|fonts\.gstatic/.test(req.url)) { res.writeHead(204).end(); return; }
    const target = path.resolve(PORTAL_DIR, u.pathname.replace(/^\/+/, ""));
    if (!target.startsWith(path.resolve(PORTAL_DIR) + path.sep)) { res.writeHead(403).end("forbidden"); return; }
    fs.readFile(target, (err, contents) => {
      if (err) { res.writeHead(404).end("not found"); return; }
      const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };
      res.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(contents);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitChrome(port) {
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) return; } catch (_) { /* ainda subindo */ }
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
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "Falha na avaliação do navegador");
    return result.result.value;
  }
  close() { this.socket.close(); }
}

async function waitFor(cdp, expression, message, tentativas = 200) {
  for (let i = 0; i < tentativas; i++) {
    let ok = false;
    try { ok = await cdp.evaluate(`Boolean(${expression})`); } catch (_) { ok = false; }
    if (ok) return;
    await sleep(50);
  }
  throw new Error(message || `Timeout: ${expression}`);
}

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try { await fn(); console.log(`ok ${checks} - ${name}`); }
  catch (err) { failures += 1; console.error(`not ok ${checks} - ${name}: ${err.message}`); }
}

const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const textoDe = (sel) => `((${q(sel)} || {}).textContent || "").replace(/\\s+/g, " ").trim()`;
const corpoTexto = `((document.body || {}).textContent || "").replace(/\\s+/g, " ").trim()`;
const seletorInput = (chave, campo) => `.ps-campo[data-chave="${chave}"][data-campo="${campo}"] input.ps-input`;
const seletorCheck = (chave, campo) => `.ps-campo[data-chave="${chave}"][data-campo="${campo}"] input[type="checkbox"]`;
const seletorErro = (chave, campo) => `.ps-campo[data-chave="${chave}"][data-campo="${campo}"] .ps-erro`;
const seletorStatus = (chave, campo) => `.ps-campo[data-chave="${chave}"][data-campo="${campo}"] .ps-status`;
const POSTS = `F.chamadas.filter(function (c) { return c.metodo === "POST" && c.url.indexOf("/responder") >= 0; })`;
const GETS = `F.chamadas.filter(function (c) { return c.metodo === "GET"; })`;

const preencher = (cdp, sel, valor) => cdp.evaluate(`(function () {
  var e = ${q(sel)};
  if (!e) throw new Error("campo ausente: " + ${JSON.stringify(sel)});
  e.value = ${JSON.stringify(valor)};
  e.dispatchEvent(new Event("input", { bubbles: true }));
})()`);

const focarESair = (cdp, sel, valor) => cdp.evaluate(`(function () {
  var e = ${q(sel)};
  if (!e) throw new Error("campo ausente: " + ${JSON.stringify(sel)});
  e.focus();
  e.value = ${JSON.stringify(valor)};
  e.dispatchEvent(new Event("input", { bubbles: true }));
  e.blur();
  e.dispatchEvent(new Event("blur"));
})()`);

async function navegar(cdp, base, qs, espera) {
  await cdp.send("Page.navigate", { url: base + "/pedido-seller.html" + (qs || "") });
  await sleep(60);
  await waitFor(cdp, `window.F && document.readyState !== "loading"`, "página não carregou");
  if (espera) await waitFor(cdp, espera, "estado esperado não apareceu");
}

async function cenario(cdp, valores) {
  await cdp.evaluate(`(function () {
    var v = ${JSON.stringify(valores)};
    Object.keys(v).forEach(function (k) { sessionStorage.setItem(k, v[k]); });
  })()`);
}

async function run() {
  const server = await startServer();
  const porta = server.address().port;
  const base = `http://127.0.0.1:${porta}`;
  const debugPort = 26000 + Math.floor(Math.random() * 900);
  const chrome = childProcess.spawn("google-chrome", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--window-size=390,844", `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${USER_DATA_DIR}`, "about:blank",
  ], { stdio: "ignore" });
  let cdp;
  const excecoes = [];
  const consoleErros = [];
  try {
    await waitChrome(debugPort);
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    cdp.onEvent = (method, params) => {
      if (method === "Runtime.exceptionThrown") {
        excecoes.push(`${params?.exceptionDetails?.text || ""} ${params?.exceptionDetails?.exception?.description || ""}`.trim());
      }
      if (method === "Runtime.consoleAPICalled" && params && params.type === "error") {
        consoleErros.push((params.args || []).map((a) => (a.value != null ? String(a.value) : (a.description || a.type || ""))).join(" "));
      }
    };
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await cdp.send("Page.bringToFront");
    try { await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }); } catch (_) { /* método opcional */ }

    await navegar(cdp, base, `?token=${TOKEN}`, `document.querySelectorAll(".ps-produto").length === 2 && document.querySelector("#ps-enviar")`);

    await check("1 — 390×844: pedido com 2 produtos mostra loja, validade, 2 cards, sem rolagem horizontal", async () => {
      const chamadas = await cdp.evaluate(`F.chamadas`);
      assert.strictEqual(chamadas.length, 1, "deveria fazer exatamente 1 GET");
      assert.strictEqual(chamadas[0].metodo, "GET");
      assert.strictEqual(chamadas[0].url, `${API_BASE}/public/pedidos-seller/${TOKEN}`);
      const texto = await cdp.evaluate(corpoTexto);
      assert.match(texto, /VenForce/);
      assert.match(texto, /Informações para anunciar seus produtos — Loja da Ana/);
      assert.match(texto, /Este link vale até 05\/01\/2027/);
      assert.strictEqual(await cdp.evaluate(`document.documentElement.scrollWidth <= 390`), true, "rolagem horizontal no html");
      assert.strictEqual(await cdp.evaluate(`document.body.scrollWidth <= 390`), true, "rolagem horizontal no body");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll(".ps-produto").length`), 2, "não há 2 cards");
      assert.strictEqual(await cdp.evaluate(`${q('.ps-produto[data-chave="p1"] .ps-capa')}.tagName`), "IMG", "capa do p1 não é imagem");
      assert.match(await cdp.evaluate(`${q('.ps-produto[data-chave="p1"] .ps-capa')}.getAttribute("src")`), /^data:image\//);
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector('.ps-produto[data-chave="p2"] .ps-capa--vazia')`), true, "placeholder do p2 ausente");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector('.ps-produto[data-chave="p2"] img.ps-capa')`), false, "p2 sem capa não pode ter imagem");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll(".ps-produto fieldset legend").length`), 1, "só o card com medidas deveria ter fieldset de caixa");
      assert.strictEqual(await cdp.evaluate(textoDe(`.ps-produto[data-chave="p1"] fieldset legend`)), "Caixa em que o produto é enviado");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll('.ps-produto[data-chave="p1"] fieldset input.ps-input').length`), 4, "fieldset deveria ter 4 medidas");
      const detalhes = await cdp.evaluate(`(function () {
        var campos = Array.from(document.querySelectorAll('.ps-produto[data-chave="p1"] .ps-campo'));
        var faltas = [];
        campos.forEach(function (w) {
          var inp = w.querySelector("input.ps-input");
          var lab = inp && document.querySelector('label[for="' + inp.id + '"]');
          if (!inp) { faltas.push("sem input em " + w.getAttribute("data-campo")); return; }
          if (!lab || !lab.textContent.trim()) faltas.push("sem label for em " + w.getAttribute("data-campo"));
          if (inp.getBoundingClientRect().height < 44) faltas.push("input com menos de 44px em " + w.getAttribute("data-campo"));
        });
        return faltas;
      })()`);
      assert.deepStrictEqual(detalhes, [], "campos/labels com problema");
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "custo"))}.getAttribute("inputmode")`), "decimal");
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "estoque"))}.getAttribute("inputmode")`), "numeric");
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "atributo:GTIN"))}.getAttribute("inputmode")`), "numeric");
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "atributo:SELLER_PACKAGE_WEIGHT"))}.getAttribute("inputmode")`), "decimal");
      assert.match(await cdp.evaluate(`${q('.ps-campo[data-chave="p1"][data-campo="atributo:GTIN"]')}.textContent`), /os números embaixo das barras/);
      assert.match(await cdp.evaluate(`${q('.ps-campo[data-chave="p1"][data-campo="estoque"] label')}.textContent`), /obrigatório/);
      assert.doesNotMatch(await cdp.evaluate(`${q('.ps-campo[data-chave="p1"][data-campo="custo"] label')}.textContent`), /obrigatório/);
      const unidades = await cdp.evaluate(`Array.from(document.querySelectorAll('.ps-produto[data-chave="p1"] .ps-unidade')).map(function (u) { return u.textContent.trim(); })`);
      ["R$", "un", "cm", "kg"].forEach((u) => assert.ok(unidades.includes(u), `unidade ${u} não visível`));
      assert.ok(unidades.filter((u) => u === "cm").length >= 3, "unidades cm das 3 medidas não visíveis");
      const alturas = await cdp.evaluate(`(function () {
        var inp = ${q(seletorInput("p1", "custo"))};
        var btn = ${q("#ps-enviar")};
        return { input: inp.getBoundingClientRect().height, botao: btn.getBoundingClientRect().height };
      })()`);
      assert.ok(alturas.input >= 44, `input com altura ${alturas.input} (< 44px)`);
      assert.ok(alturas.botao >= 44, `botão com altura ${alturas.botao} (< 44px)`);
      assert.strictEqual(await cdp.evaluate(`localStorage.getItem("vf-token")`), null, "não deve usar localStorage de token");
    });

    await check("7 — título com HTML vindo da API aparece como texto (escape)", async () => {
      const esperado = 'Caneca <img src=x onerror="window.__xss=1">';
      assert.strictEqual(await cdp.evaluate(`${q('.ps-produto[data-chave="p2"] .ps-titulo')}.textContent`), esperado);
      assert.strictEqual(await cdp.evaluate(`typeof window.__xss`), "undefined", "onerror executou");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll('.ps-produto[data-chave="p2"] .ps-titulo img').length`), 0, "HTML virou elemento no título");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll("[onerror]").length`), 0, "atributo onerror injetado");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll(".ps-produto[data-chave=p2] img").length`), 0, "imagem injetada no card sem capa");
    });

    // 3 — blur no custo "12,50" salva rascunho só com o campo alterado
    await check("3 — blur no custo '12,50' → POST enviar:false com { custo: 12.5 } e 'Salvo' aparece", async () => {
      await focarESair(cdp, seletorInput("p1", "custo"), "12,50");
      await waitFor(cdp, `${POSTS}.length === 1`, "POST de rascunho não foi feito");
      const post = await cdp.evaluate(`${POSTS}[0]`);
      assert.strictEqual(post.metodo, "POST");
      assert.strictEqual(post.url, `${API_BASE}/public/pedidos-seller/${TOKEN}/responder`);
      assert.deepStrictEqual(post.corpo, { respostas: { p1: { custo: 12.5 } }, enviar: false });
      await waitFor(cdp, `${textoDe(seletorStatus("p1", "custo"))} === "Salvo"`, "'Salvo' não apareceu");
      await sleep(80);
      assert.strictEqual(await cdp.evaluate(`${POSTS}.length`), 1, "mais de um POST para o mesmo campo");
      assert.strictEqual(await cdp.evaluate(textoDe(seletorStatus("p1", "custo"))), "Salvo");
    });

    // 4 — GTIN com verificador errado não envia; caixinha sem código envia { semCodigo: true } e desabilita
    await check("4 — GTIN inválido dá erro local sem POST; 'não tem código' envia semCodigo:true e desabilita o input", async () => {
      const antes = await cdp.evaluate(`${POSTS}.length`);
      await focarESair(cdp, seletorInput("p1", "atributo:GTIN"), GTIN_ERRADO);
      await sleep(80);
      assert.strictEqual(await cdp.evaluate(`${POSTS}.length`), antes, "enviou GTIN inválido");
      assert.match(await cdp.evaluate(textoDe(seletorErro("p1", "atributo:GTIN"))), /inválido/i);
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "atributo:GTIN"))}.getAttribute("aria-invalid")`), "true");
      const desc1 = await cdp.evaluate(`${q(seletorInput("p1", "atributo:GTIN"))}.getAttribute("aria-describedby") || ""`);
      const idErro = await cdp.evaluate(`${q(seletorErro("p1", "atributo:GTIN"))}.id`);
      assert.ok(idErro && desc1.split(/\s+/).includes(idErro), "aria-describedby sem o erro do campo");
      await cdp.evaluate(`${q(seletorCheck("p1", "atributo:GTIN"))}.click()`);
      await waitFor(cdp, `${POSTS}.length === ${antes + 1}`, "POST de sem codigo não foi feito");
      const post = await cdp.evaluate(`${POSTS}[${antes}]`);
      assert.deepStrictEqual(post.corpo, { respostas: { p1: { "atributo:GTIN": { semCodigo: true } } }, enviar: false });
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "atributo:GTIN"))}.disabled`), true, "input de GTIN não foi desabilitado");
      assert.strictEqual(await cdp.evaluate(`${q(seletorCheck("p1", "atributo:GTIN"))}.checked`), true);
      assert.strictEqual(await cdp.evaluate(textoDe(seletorErro("p1", "atributo:GTIN"))), "");
      assert.notStrictEqual(await cdp.evaluate(`${q(seletorInput("p1", "atributo:GTIN"))}.getAttribute("aria-invalid")`), "true");
      await sleep(80);
      assert.strictEqual(await cdp.evaluate(`${POSTS}.length`), antes + 1, "POST duplicado ao marcar sem código");
    });

    // 5 — peso "0,35" vira 0.35 kg; estoque "1.5" é erro local
    await check("5 — peso '0,35' envia 0.35 (kg); estoque '1.5' dá erro local sem POST", async () => {
      const antesPeso = await cdp.evaluate(`${POSTS}.length`);
      await focarESair(cdp, seletorInput("p1", "atributo:SELLER_PACKAGE_WEIGHT"), "0,35");
      await waitFor(cdp, `${POSTS}.length === ${antesPeso + 1}`, "POST do peso não foi feito");
      const postPeso = await cdp.evaluate(`${POSTS}[${antesPeso}]`);
      assert.deepStrictEqual(postPeso.corpo, { respostas: { p1: { "atributo:SELLER_PACKAGE_WEIGHT": 0.35 } }, enviar: false });
      const antesEstoque = await cdp.evaluate(`${POSTS}.length`);
      await focarESair(cdp, seletorInput("p1", "estoque"), "1.5");
      await sleep(80);
      assert.strictEqual(await cdp.evaluate(`${POSTS}.length`), antesEstoque, "enviou estoque 1.5");
      assert.notStrictEqual(await cdp.evaluate(textoDe(seletorErro("p1", "estoque"))), "");
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "estoque"))}.getAttribute("aria-invalid")`), "true");
      // Corrige o estoque e confirma que o erro some e o rascunho salva
      await focarESair(cdp, seletorInput("p1", "estoque"), "10");
      await waitFor(cdp, `${POSTS}.length === ${antesEstoque + 1}`, "POST do estoque corrigido não foi feito");
      const postEstoque = await cdp.evaluate(`${POSTS}[${antesEstoque}]`);
      assert.deepStrictEqual(postEstoque.corpo, { respostas: { p1: { estoque: 10 } }, enviar: false });
      assert.strictEqual(await cdp.evaluate(textoDe(seletorErro("p1", "estoque"))), "");
      assert.notStrictEqual(await cdp.evaluate(`${q(seletorInput("p1", "estoque"))}.getAttribute("aria-invalid")`), "true");
    });

    // 6 — Enviar respostas com obrigatório vazio; depois completo
    await check("6 — 'Enviar respostas' com obrigatório vazio foca o 1º erro sem enviar; completo envia e trava em leitura", async () => {
      const postsAntes = await cdp.evaluate(`${POSTS}.length`);
      await cdp.evaluate(`${q("#ps-enviar")}.click()`);
      await sleep(100);
      const enviados = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "POST" && c.corpo && c.corpo.enviar === true; }).length`);
      assert.strictEqual(enviados, 0, "enviou mesmo com obrigatórios vazios");
      assert.strictEqual(await cdp.evaluate(`${POSTS}.length`), postsAntes, "fez POST de envio com obrigatório vazio");
      assert.strictEqual(await cdp.evaluate(`document.activeElement === ${q(seletorInput("p1", "atributo:SELLER_PACKAGE_LENGTH"))}`), true, "foco não foi ao 1º campo inválido");
      assert.match(await cdp.evaluate(textoDe(seletorErro("p1", "atributo:SELLER_PACKAGE_LENGTH"))), /obrigatório/i);
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "atributo:SELLER_PACKAGE_LENGTH"))}.getAttribute("aria-invalid")`), "true");
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "atributo:SELLER_PACKAGE_HEIGHT"))}.getAttribute("aria-invalid")`), "true");
      // Completa os campos sem focar (sem blur) e envia.
      await preencher(cdp, seletorInput("p1", "atributo:SELLER_PACKAGE_LENGTH"), "20");
      await preencher(cdp, seletorInput("p1", "atributo:SELLER_PACKAGE_WIDTH"), "15");
      await preencher(cdp, seletorInput("p1", "atributo:SELLER_PACKAGE_HEIGHT"), "10");
      await preencher(cdp, seletorInput("p2", "custo"), "5");
      await cdp.evaluate(`${q("#ps-enviar")}.click()`);
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.metodo === "POST" && c.corpo && c.corpo.enviar === true; })`, "POST enviar:true não foi feito");
      const envio = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "POST" && c.corpo && c.corpo.enviar === true; }).pop()`);
      assert.strictEqual(envio.corpo.enviar, true);
      assert.deepStrictEqual(envio.corpo.respostas, {
        p1: {
          custo: 12.5,
          estoque: 10,
          "atributo:GTIN": { semCodigo: true },
          "atributo:SELLER_PACKAGE_LENGTH": 20,
          "atributo:SELLER_PACKAGE_WIDTH": 15,
          "atributo:SELLER_PACKAGE_HEIGHT": 10,
          "atributo:SELLER_PACKAGE_WEIGHT": 0.35,
        },
        p2: { custo: 5 },
      });
      await waitFor(cdp, `document.querySelector(".ps-confirmacao") && ${q(".ps-confirmacao")}.textContent.indexOf(${JSON.stringify(MSG_CONFIRMACAO)}) >= 0`, "tela de confirmação não apareceu");
      assert.ok((await cdp.evaluate(textoDe(".ps-confirmacao"))).includes(MSG_CONFIRMACAO));
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#ps-enviar") === null`), true, "botão de enviar continua na tela");
      const leitura = await cdp.evaluate(`(function () {
        var inputs = Array.from(document.querySelectorAll(".ps-produto input"));
        return {
          total: inputs.length,
          todosTravados: inputs.every(function (i) { return i.disabled === true; }),
          textosReadonly: inputs.filter(function (i) { return i.type !== "checkbox"; }).every(function (i) { return i.readOnly === true; }),
          checkboxTravado: ${q(seletorCheck("p1", "atributo:GTIN"))}.disabled === true && ${q(seletorCheck("p1", "atributo:GTIN"))}.checked === true,
          valorComprimento: ${q(seletorInput("p1", "atributo:SELLER_PACKAGE_LENGTH"))}.value
        };
      })()`);
      assert.ok(leitura.total >= 8, "poucos inputs na tela de leitura");
      assert.strictEqual(leitura.todosTravados, true, "há input editável após enviar");
      assert.strictEqual(leitura.textosReadonly, true, "inputs de texto sem readonly");
      assert.strictEqual(leitura.checkboxTravado, true, "checkbox de sem código não ficou travado/marcado");
      assert.strictEqual(leitura.valorComprimento, "20", "valor enviado não ficou visível");
    });

    // 8 — estados de abertura: respondido/aplicado somente leitura; 404; 429; sem token sem fetch
    await check("8 — respondido/aplicado abre somente leitura; 404, 429 e sem ?token= mostram as mensagens certas", async () => {
      for (const status of ["respondido", "aplicado"]) {
        await cenario(cdp, { "ps-cenario": "ok", "ps-status": status });
        await navegar(cdp, base, `?token=${TOKEN}`, `document.querySelectorAll(".ps-produto").length === 2 && document.querySelector(".ps-confirmacao")`);
        assert.ok((await cdp.evaluate(textoDe(".ps-confirmacao"))).includes(MSG_CONFIRMACAO), `confirmação ausente em ${status}`);
        assert.strictEqual(await cdp.evaluate(`Array.from(document.querySelectorAll(".ps-produto input")).every(function (i) { return i.disabled === true; })`), true, `campos editáveis em ${status}`);
        assert.strictEqual(await cdp.evaluate(`document.querySelector("#ps-enviar") === null`), true, `botão de enviar visível em ${status}`);
        assert.strictEqual(await cdp.evaluate(`${POSTS}.length`), 0, `fez POST ao abrir ${status}`);
      }
      await cenario(cdp, { "ps-cenario": "404", "ps-status": "aberto" });
      await navegar(cdp, base, `?token=${TOKEN}`, `document.querySelector(".ps-erro-msg")`);
      assert.strictEqual(await cdp.evaluate(textoDe(".ps-erro-msg")), "Link inválido ou expirado.");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll(".ps-produto").length`), 0, "mostrou produtos no 404");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector(".ps-btn-tentar")`), false, "404 não deve oferecer tentar de novo");

      await cenario(cdp, { "ps-cenario": "429", "ps-status": "aberto" });
      await navegar(cdp, base, `?token=${TOKEN}`, `document.querySelector(".ps-erro-msg")`);
      assert.strictEqual(await cdp.evaluate(textoDe(".ps-erro-msg")), "Muitas tentativas. Tente de novo em alguns minutos.");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll(".ps-produto").length`), 0, "mostrou produtos no 429");

      await cenario(cdp, { "ps-cenario": "ok", "ps-status": "aberto" });
      await cdp.send("Page.navigate", { url: base + "/pedido-seller.html" });
      await sleep(60);
      await waitFor(cdp, `window.F && document.readyState !== "loading" && document.querySelector(".ps-erro-msg")`, "sem token não mostrou link inválido");
      assert.strictEqual(await cdp.evaluate(textoDe(".ps-erro-msg")), "Link inválido ou expirado.");
      assert.strictEqual(await cdp.evaluate(`F.chamadas.length`), 0, "fez fetch sem token");
    });

    // 9 — 400 do servidor com erros[] aparece no campo certo
    await check("9 — erro 400 do servidor com erros[] aparece no campo certo (aria-invalid/aria-describedby)", async () => {
      await cenario(cdp, { "ps-cenario": "ok", "ps-status": "aberto" });
      await navegar(cdp, base, `?token=${TOKEN}`, `document.querySelectorAll(".ps-produto").length === 2 && document.querySelector("#ps-enviar")`);
      await cdp.evaluate(`F.erroResponder = { status: 400, body: { ok: false, codigo: "RESPOSTA_INVALIDA", motivo: "Algumas respostas estão inválidas.", erros: [{ chave: "p1", campo: "estoque", motivo: "Estoque inválido no servidor." }] } }`);
      const antes = await cdp.evaluate(`${POSTS}.length`);
      await focarESair(cdp, seletorInput("p1", "estoque"), "7");
      await waitFor(cdp, `${POSTS}.length === ${antes + 1} && ${textoDe(seletorErro("p1", "estoque"))} === "Estoque inválido no servidor."`, "erro 400 não apareceu no campo certo");
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "estoque"))}.getAttribute("aria-invalid")`), "true");
      const desc = await cdp.evaluate(`${q(seletorInput("p1", "estoque"))}.getAttribute("aria-describedby") || ""`);
      const idErro = await cdp.evaluate(`${q(seletorErro("p1", "estoque"))}.id`);
      assert.ok(idErro && desc.split(/\s+/).includes(idErro), "aria-describedby sem o id do erro");
      assert.notStrictEqual(await cdp.evaluate(`${q(seletorInput("p1", "custo"))}.getAttribute("aria-invalid")`), "true", "erro vazou para outro campo");
      assert.strictEqual(await cdp.evaluate(textoDe(seletorErro("p1", "custo"))), "");
      await preencher(cdp, seletorInput("p1", "estoque"), "8");
      assert.strictEqual(await cdp.evaluate(textoDe(seletorErro("p1", "estoque"))), "", "erro não sumiu ao editar");
      await cdp.evaluate(`F.erroResponder = null`);
    });

    // Extra — 409 recarrega e mostra só leitura
    await check("E1 — 409 PEDIDO_FECHADO recarrega o pedido e mostra só leitura", async () => {
      await cenario(cdp, { "ps-cenario": "ok", "ps-status": "aberto" });
      await navegar(cdp, base, `?token=${TOKEN}`, `document.querySelectorAll(".ps-produto").length === 2 && document.querySelector("#ps-enviar")`);
      await cdp.evaluate(`F.pedido.status = "respondido"; F.erroResponder = { status: 409, body: { ok: false, codigo: "PEDIDO_FECHADO", motivo: "Estas respostas já foram enviadas." } }`);
      const getsAntes = await cdp.evaluate(`${GETS}.length`);
      await focarESair(cdp, seletorInput("p1", "custo"), "9");
      await waitFor(cdp, `document.querySelector(".ps-confirmacao") && ${GETS}.length === ${getsAntes + 1}`, "não recarregou após 409");
      assert.ok((await cdp.evaluate(textoDe(".ps-confirmacao"))).includes(MSG_CONFIRMACAO));
      assert.strictEqual(await cdp.evaluate(`Array.from(document.querySelectorAll(".ps-produto input")).every(function (i) { return i.disabled === true; })`), true, "campos editáveis após 409");
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#ps-enviar") === null`), true, "botão de enviar visível após 409");
    });

    // Extra — rede caiu no GET mostra aviso com "Tentar de novo" e recupera
    await check("E2 — falha de rede mostra aviso com 'Tentar de novo' e recarrega ao tocar", async () => {
      await cenario(cdp, { "ps-cenario": "rede", "ps-status": "aberto" });
      await navegar(cdp, base, `?token=${TOKEN}`, `document.querySelector(".ps-erro-msg")`);
      assert.match(await cdp.evaluate(textoDe(".ps-erro-msg")), /conectar|conexão|internet/i);
      assert.strictEqual(await cdp.evaluate(textoDe(".ps-btn-tentar")), "Tentar de novo");
      await cdp.evaluate(`F.cenario = "ok"`);
      await cdp.evaluate(`${q(".ps-btn-tentar")}.click()`);
      await waitFor(cdp, `document.querySelectorAll(".ps-produto").length === 2 && document.querySelector("#ps-enviar")`, "tentar de novo não recarregou o pedido");
      assert.ok((await cdp.evaluate(`${GETS}.length`)) >= 2, "não fez novo GET ao tentar de novo");
    });

    // Extra — 409 PEDIDO_OCUPADO no rascunho: mantém editável, avisa no campo e "Tentar de novo" refaz o mesmo POST
    await check("E3 — 409 PEDIDO_OCUPADO no rascunho mantém a tela editável, avisa no campo e 'Tentar de novo' refaz o POST", async () => {
      await cdp.evaluate(`F.erroResponder = { status: 409, body: { ok: false, codigo: "PEDIDO_OCUPADO", motivo: "Tente salvar de novo." } }`);
      const postsAntes = await cdp.evaluate(`${POSTS}.length`);
      const getsAntes = await cdp.evaluate(`${GETS}.length`);
      await focarESair(cdp, seletorInput("p1", "custo"), "12,50");
      await waitFor(cdp, `${POSTS}.length === ${postsAntes + 1}`, "POST de rascunho (409) não foi feito");
      const avisoCampo = `.ps-campo[data-chave="p1"][data-campo="custo"] .ps-aviso-campo`;
      await waitFor(cdp, `!${q(avisoCampo)}.hidden && ${q(avisoCampo)}.textContent.indexOf("Tente salvar de novo.") >= 0`, "aviso de pedido ocupado não apareceu no campo");
      assert.strictEqual(await cdp.evaluate(textoDe(`${avisoCampo} .ps-btn-tentar`)), "Tentar de novo");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector("#ps-enviar")`), true, "tela deixou de ser editável após PEDIDO_OCUPADO");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector(".ps-confirmacao")`), false, "virou somente leitura após PEDIDO_OCUPADO");
      assert.strictEqual(await cdp.evaluate(`${GETS}.length`), getsAntes, "recarregou o pedido após PEDIDO_OCUPADO");
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "custo"))}.disabled`), false, "campo ficou desabilitado após PEDIDO_OCUPADO");
      assert.strictEqual(await cdp.evaluate(`${q(seletorInput("p1", "custo"))}.value`), "12,50", "valor do campo se perdeu após PEDIDO_OCUPADO");
      assert.notStrictEqual(await cdp.evaluate(`${q(seletorInput("p1", "custo"))}.getAttribute("aria-invalid")`), "true", "PEDIDO_OCUPADO marcou o campo como inválido");
      const primeiro = await cdp.evaluate(`${POSTS}[${postsAntes}].corpo`);
      assert.deepStrictEqual(primeiro, { respostas: { p1: { custo: 12.5 } }, enviar: false });
      await cdp.evaluate(`F.erroResponder = null`);
      await cdp.evaluate(`${q(`${avisoCampo} .ps-btn-tentar`)}.click()`);
      await waitFor(cdp, `${POSTS}.length === ${postsAntes + 2}`, "'Tentar de novo' não refez o POST");
      const segundo = await cdp.evaluate(`${POSTS}[${postsAntes + 1}].corpo`);
      assert.deepStrictEqual(segundo, primeiro, "'Tentar de novo' não refez o mesmo POST");
      await waitFor(cdp, `${textoDe(seletorStatus("p1", "custo"))} === "Salvo"`, "'Salvo' não apareceu depois do retry");
      assert.strictEqual(await cdp.evaluate(`${q(avisoCampo)}.hidden`), true, "aviso de campo continuou visível após salvar");
    });

    // Extra — 409 PEDIDO_OCUPADO no envio: mantém editável, aviso geral com "Tentar de novo" refaz o mesmo envio
    await check("E4 — 409 PEDIDO_OCUPADO no envio mantém a tela editável, aviso geral e 'Tentar de novo' refaz o POST", async () => {
      await preencher(cdp, seletorInput("p1", "estoque"), "10");
      await preencher(cdp, seletorInput("p1", "atributo:GTIN"), GTIN_OK);
      await preencher(cdp, seletorInput("p1", "atributo:SELLER_PACKAGE_LENGTH"), "20");
      await preencher(cdp, seletorInput("p1", "atributo:SELLER_PACKAGE_WIDTH"), "15");
      await preencher(cdp, seletorInput("p1", "atributo:SELLER_PACKAGE_HEIGHT"), "10");
      await preencher(cdp, seletorInput("p1", "atributo:SELLER_PACKAGE_WEIGHT"), "0,35");
      await preencher(cdp, seletorInput("p2", "custo"), "5");
      await cdp.evaluate(`F.erroResponder = { status: 409, body: { ok: false, codigo: "PEDIDO_OCUPADO", motivo: "Tente salvar de novo." } }`);
      const getsAntes = await cdp.evaluate(`${GETS}.length`);
      await cdp.evaluate(`${q("#ps-enviar")}.click()`);
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.metodo === "POST" && c.corpo && c.corpo.enviar === true; })`, "POST enviar:true não foi feito no 409");
      await waitFor(cdp, `!${q("#ps-aviso")}.hidden && ${textoDe("#ps-aviso-texto")} === "Tente salvar de novo." && !${q("#ps-aviso-retry")}.hidden`, "aviso geral de pedido ocupado não apareceu no envio");
      assert.strictEqual(await cdp.evaluate(textoDe("#ps-aviso-retry")), "Tentar de novo");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector(".ps-confirmacao")`), false, "virou somente leitura após PEDIDO_OCUPADO no envio");
      assert.strictEqual(await cdp.evaluate(`${GETS}.length`), getsAntes, "recarregou o pedido após PEDIDO_OCUPADO no envio");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector("#ps-enviar") && !${q("#ps-enviar")}.disabled`), true, "botão de enviar não voltou habilitado após PEDIDO_OCUPADO");
      assert.strictEqual(await cdp.evaluate(`Array.from(document.querySelectorAll(".ps-produto input")).some(function (i) { return i.disabled === true; })`), false, "algum campo ficou travado após PEDIDO_OCUPADO no envio");
      const envios = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "POST" && c.corpo && c.corpo.enviar === true; })`);
      assert.strictEqual(envios.length, 1, "deveria ter 1 POST enviar:true até aqui");
      const primeiro = envios[0].corpo;
      assert.strictEqual(primeiro.respostas.p1["atributo:GTIN"].codigo, GTIN_OK);
      await cdp.evaluate(`F.erroResponder = null`);
      await cdp.evaluate(`${q("#ps-aviso-retry")}.click()`);
      await waitFor(cdp, `document.querySelector(".ps-confirmacao") && F.chamadas.filter(function (c) { return c.metodo === "POST" && c.corpo && c.corpo.enviar === true; }).length === 2`, "Tentar de novo não refez o envio");
      const envios2 = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "POST" && c.corpo && c.corpo.enviar === true; })`);
      assert.deepStrictEqual(envios2[1].corpo, primeiro, "'Tentar de novo' não refez o mesmo envio");
      assert.ok((await cdp.evaluate(textoDe(".ps-confirmacao"))).includes(MSG_CONFIRMACAO), "confirmação não apareceu após retry do envio");
      assert.strictEqual(await cdp.evaluate(`Array.from(document.querySelectorAll(".ps-produto input")).every(function (i) { return i.disabled === true; })`), true, "campos não ficaram somente leitura após retry do envio");
    });

    await check("2 — nenhuma exceção JS nem console.error durante todo o teste", async () => {
      assert.deepStrictEqual(excecoes, [], "exceções JS: " + excecoes.join(" | "));
      assert.deepStrictEqual(consoleErros, [], "console.error: " + consoleErros.join(" | "));
    });

    if (failures) {
      console.error(`\n${failures} de ${checks} verificações falharam.`);
      process.exitCode = 1;
    } else {
      console.log(`\n✓ ${checks} verificações`);
    }
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGTERM");
    server.close();
    await sleep(500);
    try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch (_) { /* Chrome ainda segurando arquivos */ }
  }
}

run().catch((err) => { console.error(err); process.exitCode = 1; });
