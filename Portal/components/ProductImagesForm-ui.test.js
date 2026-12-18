/* ProductImagesForm (upload de fotos com arrastar-e-soltar) — teste de UI no
   Chrome headless via CDP. Serve uma página mínima com os tokens, o CSS do
   componente e o componente, montando 2 instâncias (#a normal com max: 3 e #b
   compacto) com um uploadFn falso em window.F. Harness copiado de
   criar-anuncios-meli-upagem-ui.test.js. */
"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = path.join(__dirname, "..");
const USER_DATA_DIR = path.join(os.platform() === "win32" ? "C:\\tmp" : "/tmp", `vf-pif-${process.pid}`);
const DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function pagina() {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>ProductImagesForm UI</title>
<link rel="stylesheet" href="/css/vf-tokens-v2.css">
<link rel="stylesheet" href="/css/components/product-images-form.css">
</head>
<body>
<div id="a"></div>
<div id="b"></div>
<script src="/components/ProductImagesForm.js"></script>
<script>
(function () {
  var DATA = ${JSON.stringify(DATA_URL)};
  var F = window.F = {
    calls: [], active: 0, maxActive: 0, seq: 0,
    changeA: [], changeB: [], errorA: [], errorB: [], events: [], unhandled: [],
    uploadFn: function (file, onProgress) {
      F.calls.push({ name: file.name, type: file.type, size: file.size });
      F.active += 1;
      if (F.active > F.maxActive) F.maxActive = F.active;
      return new Promise(function (resolve, reject) {
        setTimeout(function () {
          F.active -= 1;
          if (file.name.indexOf("falha") >= 0) { reject(new Error("Servidor recusou " + file.name)); return; }
          F.seq += 1;
          resolve({ id: "P" + F.seq, url: DATA });
        }, 50);
      });
    },
    reset: function () {
      F.calls = []; F.active = 0; F.maxActive = 0; F.seq = 0;
      F.changeA = []; F.changeB = []; F.errorA = []; F.errorB = []; F.events = []; F.unhandled = [];
    }
  };
  window.addEventListener("unhandledrejection", function (ev) {
    F.unhandled.push(String((ev.reason && ev.reason.message) || ev.reason));
  });
  window.DATA_URL = DATA;
  window.T = {
    file: function (name, type, size) {
      return new File([new Uint8Array(size || 16)], name, { type: type });
    },
    png: function (name) { return T.file(name || "a.png", "image/png", 16); },
    drop: function (sel, files) {
      var dt = new DataTransfer();
      files.forEach(function (f) { dt.items.add(f); });
      var zona = document.querySelector(sel + " .pif-drop");
      zona.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    },
    pick: function (sel, files) {
      var dt = new DataTransfer();
      files.forEach(function (f) { dt.items.add(f); });
      var input = document.querySelector(sel + " input[type=file]");
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };
  window.A = ProductImagesForm.mount(document.getElementById("a"), {
    uploadFn: function (file, onProgress) { return F.uploadFn(file, onProgress); },
    max: 3,
    onChange: function (pictures) { F.changeA.push(JSON.parse(JSON.stringify(pictures))); },
    onError: function (msg) { F.errorA.push(msg); }
  });
  window.B = ProductImagesForm.mount(document.getElementById("b"), {
    uploadFn: function (file, onProgress) { return F.uploadFn(file, onProgress); },
    compacto: true,
    rotuloVazio: "Vazio = usa as fotos do anúncio.",
    onChange: function (pictures) { F.changeB.push(JSON.parse(JSON.stringify(pictures))); },
    onError: function (msg) { F.errorB.push(msg); }
  });
  document.getElementById("a").addEventListener("pif:change", function (ev) {
    F.events.push({ inst: "a", pictures: ev.detail && ev.detail.pictures });
  });
  document.getElementById("b").addEventListener("pif:change", function (ev) {
    F.events.push({ inst: "b", pictures: ev.detail && ev.detail.pictures });
  });
})();
</script>
</body>
</html>`;
}

function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/test.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(pagina());
      return;
    }
    if (/fonts\.googleapis/.test(req.url)) { res.writeHead(204).end(); return; }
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
const texto = (sel) => `((${q(sel)} || {}).textContent || "").replace(/\\s+/g, " ").trim()`;

async function limpar(cdp, inst) {
  const sel = inst === "A" ? "#a" : "#b";
  await cdp.evaluate(`(function(){ ${inst}.setPictures([]); F.reset(); return document.querySelector(${JSON.stringify(sel)}).querySelectorAll(".pif-item").length; })()`);
}

async function run() {
  const server = await startServer();
  const porta = server.address().port;
  const debugPort = 26000 + Math.floor(Math.random() * 900);
  const chrome = childProcess.spawn("google-chrome", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--window-size=1440,900", `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${USER_DATA_DIR}`, "about:blank",
  ], { stdio: "ignore" });
  let cdp;
  const excecoes = [];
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
    };
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/test.html` });

    await check("0 — página de teste carrega e monta as 2 instâncias com .pif-drop", async () => {
      await waitFor(cdp, `window.A && window.B && document.querySelector("#a .pif-drop") && document.querySelector("#b .pif-drop")`, "ProductImagesForm não montou .pif-drop nas 2 instâncias");
      assert.strictEqual(await cdp.evaluate(`${q(".pif")}.className`), "pif");
      assert.match(await cdp.evaluate(`document.querySelector("#b .pif").className`), /pif--compact/);
    });

    await check("1 — drop de 2 PNG: 2 chamadas, getPictures na ordem, Capa na 1ª, onChange e pif:change", async () => {
      await limpar(cdp, "A");
      const durante = await cdp.evaluate(`(function(){ T.drop("#a", [T.png("a.png"), T.png("b.png")]); return { busy: A.isBusy(), calls: F.calls.length, ups: document.querySelectorAll("#a .pif-item--uploading").length }; })()`);
      assert.strictEqual(durante.calls, 2, "uploadFn deveria ser chamado 2x");
      assert.strictEqual(durante.busy, true, "isBusy deveria ser true durante o envio");
      assert.strictEqual(durante.ups, 2, "2 itens enviando não apareceram");
      await waitFor(cdp, `A.getPictures().length === 2 && !A.isBusy()`, "os 2 uploads não concluíram");
      const pics = await cdp.evaluate(`A.getPictures()`);
      assert.deepStrictEqual(pics, [{ id: "P1", url: DATA_URL }, { id: "P2", url: DATA_URL }]);
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll("#a .pif-item--photo").length`), 2, "2 miniaturas");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll("#a .pif-badge").length`), 1, "só 1 selo Capa");
      assert.strictEqual(await cdp.evaluate(texto("#a .pif-item:first-child .pif-badge")), "Capa");
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#a .pif-item img").getAttribute("src")`), DATA_URL, "miniatura sem a url");
      assert.ok(await cdp.evaluate(`F.changeA.length >= 2 && JSON.stringify(F.changeA[F.changeA.length - 1]) === JSON.stringify(A.getPictures())`), "onChange não foi chamado com as fotos finais");
      assert.ok(await cdp.evaluate(`F.events.some(function (e) { return e.inst === "a" && e.pictures.length === 2; })`), "evento pif:change não disparado");
      assert.strictEqual(await cdp.evaluate(texto("#a .pif-live")), "Foto enviada");
    });

    await check("2 — input (Escolher arquivos) com 1 arquivo funciona igual; botão/Enter/Espaço abrem o seletor", async () => {
      await limpar(cdp, "A");
      const aberto = await cdp.evaluate(`(function(){
        var inp = document.querySelector("#a input[type=file]");
        var n = 0; inp.click = function () { n++; };
        var choose = document.querySelector("#a .pif-choose");
        if (!choose || !/Escolher arquivos/.test(choose.textContent)) return -1;
        choose.click();
        var zona = document.querySelector("#a .pif-drop");
        if (zona.getAttribute("role") !== "button" || zona.tabIndex !== 0) return -2;
        zona.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        zona.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
        return n;
      })()`);
      assert.strictEqual(aberto, 3, "botão, Enter e Espaço deveriam abrir o seletor");
      assert.strictEqual(await cdp.evaluate(texto("#a .pif-drop-text")), "Arraste as fotos aqui ou Escolher arquivos");
      assert.strictEqual(await cdp.evaluate(texto("#a .pif-drop-hint")), "JPG, PNG ou WebP, até 10 MB. A primeira foto é a capa.");
      const attrs = await cdp.evaluate(`(function(){ var i = document.querySelector("#a input[type=file]"); return { multiple: i.multiple, accept: i.accept, hidden: i.hidden }; })()`);
      assert.strictEqual(attrs.multiple, true);
      assert.strictEqual(attrs.accept, "image/jpeg,image/png,image/webp");
      assert.strictEqual(attrs.hidden, true);
      await cdp.evaluate(`T.pick("#a", [T.png("c.png")])`);
      await waitFor(cdp, `A.getPictures().length === 1 && !A.isBusy()`, "upload pelo input não concluiu");
      assert.deepStrictEqual(await cdp.evaluate(`A.getPictures()`), [{ id: "P1", url: DATA_URL }]);
      assert.strictEqual(await cdp.evaluate(`F.calls.length`), 1);
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#a input[type=file]").value`), "", "input.value não foi limpo");
    });

    await check("3 — .txt e arquivo > 10 MB viram item de erro sem chamar uploadFn", async () => {
      await limpar(cdp, "A");
      await cdp.evaluate(`T.drop("#a", [T.file("nota.txt", "text/plain", 10)])`);
      await waitFor(cdp, `document.querySelector("#a .pif-item--error")`, "item de erro do .txt não apareceu");
      assert.match(await cdp.evaluate(texto("#a .pif-item--error")), /Formato não aceito \(use JPG, PNG ou WebP\)\./);
      assert.strictEqual(await cdp.evaluate(`F.calls.length`), 0, "uploadFn chamado para .txt");
      assert.strictEqual(await cdp.evaluate(`A.getPictures().length`), 0);
      await limpar(cdp, "A");
      await cdp.evaluate(`T.drop("#a", [T.file("grande.png", "image/png", 10 * 1024 * 1024 + 1)])`);
      await waitFor(cdp, `document.querySelector("#a .pif-item--error")`, "item de erro do arquivo grande não apareceu");
      assert.match(await cdp.evaluate(texto("#a .pif-item--error")), /Arquivo maior que 10 MB\./);
      assert.strictEqual(await cdp.evaluate(`F.calls.length`), 0, "uploadFn chamado para arquivo > 10 MB");
      assert.strictEqual(await cdp.evaluate(`A.isBusy()`), false);
    });

    await check("4 — falha no envio: erro com a mensagem, Tentar de novo reenvia, Remover tira o item", async () => {
      await limpar(cdp, "A");
      await cdp.evaluate(`T.drop("#a", [T.png("falha.png")])`);
      await waitFor(cdp, `document.querySelector("#a .pif-item--error") && !A.isBusy()`, "erro de envio não apareceu");
      assert.match(await cdp.evaluate(texto("#a .pif-item--error")), /Servidor recusou falha\.png/);
      assert.strictEqual(await cdp.evaluate(texto("#a .pif-live")), "Falha ao enviar falha.png");
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#a .pif-live").getAttribute("aria-live")`), "polite");
      assert.strictEqual(await cdp.evaluate(`F.calls.length`), 1);
      const busyRetry = await cdp.evaluate(`(function(){ document.querySelector("#a .pif-item--error [data-action=retry]").click(); return A.isBusy(); })()`);
      assert.strictEqual(busyRetry, true, "retry não voltou a ficar ocupado");
      await waitFor(cdp, `document.querySelector("#a .pif-item--error") && !A.isBusy() && F.calls.length === 2`, "retry não reenviou");
      assert.match(await cdp.evaluate(texto("#a .pif-item--error")), /Servidor recusou falha\.png/);
      await cdp.evaluate(`document.querySelector("#a .pif-item--error [data-action=remove]").click()`);
      await waitFor(cdp, `document.querySelectorAll("#a .pif-item").length === 0`, "Remover não tirou o item");
      assert.strictEqual(await cdp.evaluate(`A.getPictures().length`), 0);
    });

    await check("5 — limite max 3: soltar 5 envia só 3, onError avisa e no máximo 2 em paralelo", async () => {
      await limpar(cdp, "A");
      await cdp.evaluate(`T.drop("#a", [T.png("1.png"), T.png("2.png"), T.png("3.png"), T.png("4.png"), T.png("5.png")])`);
      await waitFor(cdp, `A.getPictures().length === 3 && !A.isBusy()`, "não terminou com 3 fotos");
      assert.strictEqual(await cdp.evaluate(`F.calls.length`), 3, "enviou mais que o limite");
      assert.deepStrictEqual(await cdp.evaluate(`F.calls.map(function (c) { return c.name; })`), ["1.png", "2.png", "3.png"]);
      assert.deepStrictEqual(await cdp.evaluate(`F.errorA`), ["Limite de 3 fotos: 2 arquivo(s) ignorado(s)."]);
      assert.strictEqual(await cdp.evaluate(`F.maxActive`), 2, "limite de 2 uploads em paralelo não respeitado");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll("#a .pif-item--error").length`), 0, "excedentes não deveriam virar item de erro");
      assert.deepStrictEqual(await cdp.evaluate(`A.getPictures().map(function (p) { return p.id; })`), ["P1", "P2", "P3"]);
    });

    await check("6 — ordenar (mover 2ª para a esquerda troca ordem e capa) e remover", async () => {
      await limpar(cdp, "A");
      await cdp.evaluate(`T.drop("#a", [T.png("x.png"), T.png("y.png")])`);
      await waitFor(cdp, `A.getPictures().length === 2 && !A.isBusy()`, "uploads não terminaram");
      assert.deepStrictEqual(await cdp.evaluate(`A.getPictures().map(function (p) { return p.id; })`), ["P1", "P2"]);
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#a .pif-item--photo [data-action=left]").getAttribute("aria-label")`), "Mover para a esquerda");
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#a .pif-item--photo [data-action=right]").getAttribute("aria-label")`), "Mover para a direita");
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#a .pif-item--photo [data-action=remove]").getAttribute("aria-label")`), "Remover foto 1");
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#a .pif-item--photo [data-action=left]").disabled`), true, "mover-esquerda da 1ª deveria estar desabilitado");
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#a .pif-item--photo:last-child [data-action=right]").disabled`), true, "mover-direita da última deveria estar desabilitado");
      await cdp.evaluate(`document.querySelectorAll("#a .pif-item--photo")[1].querySelector("[data-action=left]").click()`);
      await waitFor(cdp, `A.getPictures()[0].id === "P2"`, "ordem não mudou");
      assert.deepStrictEqual(await cdp.evaluate(`A.getPictures().map(function (p) { return p.id; })`), ["P2", "P1"]);
      assert.strictEqual(await cdp.evaluate(texto("#a .pif-item:first-child .pif-badge")), "Capa");
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#a .pif-item:first-child img").getAttribute("src") === A.getPictures()[0].url`), true);
      assert.ok(await cdp.evaluate(`JSON.stringify(F.changeA[F.changeA.length - 1]) === JSON.stringify(A.getPictures())`), "onChange não refletiu a nova ordem");
      await cdp.evaluate(`document.querySelector("#a .pif-item:first-child [data-action=remove]").click()`);
      await waitFor(cdp, `A.getPictures().length === 1 && A.getPictures()[0].id === "P1"`, "remover não funcionou");
      assert.strictEqual(await cdp.evaluate(texto("#a .pif-item:first-child .pif-badge")), "Capa");
      assert.ok(await cdp.evaluate(`JSON.stringify(F.changeA[F.changeA.length - 1]) === JSON.stringify(A.getPictures())`), "onChange não refletiu a remoção");
    });

    await check("7 — setPictures aceita legado {source} e upload {id,url} misturados e getPictures devolve igual", async () => {
      await limpar(cdp, "A");
      const entrada = [{ source: "https://x/a.jpg" }, { id: "Q", url: "https://x/q.jpg" }];
      await cdp.evaluate(`A.setPictures(${JSON.stringify(entrada)})`);
      assert.deepStrictEqual(await cdp.evaluate(`A.getPictures()`), entrada);
      assert.deepStrictEqual(await cdp.evaluate(`F.changeA[F.changeA.length - 1]`), entrada, "setPictures não chamou onChange");
      assert.strictEqual(await cdp.evaluate(`F.calls.length`), 0, "foto legada não pode ser reenviada");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll("#a .pif-item--photo").length`), 2, "não renderizou as 2 fotos");
      assert.deepStrictEqual(await cdp.evaluate(`F.events[F.events.length - 1].pictures`), entrada);
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#a .pif-item--photo img").getAttribute("src")`), "https://x/a.jpg");
      await cdp.evaluate(`A.setPictures([null, {}, { source: "" }, { id: "so-id" }, { source: "https://x/b.jpg" }])`);
      assert.deepStrictEqual(await cdp.evaluate(`A.getPictures()`), [{ source: "https://x/b.jpg" }], "vazios deveriam ser ignorados");
      const semFoto = await cdp.evaluate(`(function(){ A.setPictures([]); return A.validate(); })()`);
      assert.deepStrictEqual(semFoto, { ok: false, mensagem: "Envie ao menos uma foto." });
      await cdp.evaluate(`A.setPictures([{ id: "Q", url: "https://x/q.jpg" }])`);
      assert.deepStrictEqual(await cdp.evaluate(`A.validate()`), { ok: true });
      await cdp.evaluate(`A.setPictures([{ source: location.origin + "/nao-existe.jpg" }])`);
      await waitFor(cdp, `document.querySelector("#a .pif-item--photo img").classList.contains("is-broken")`, "imagem quebrada não recebeu a classe is-broken");
    });

    await check("8 — duas instâncias independentes, compacto em #b (~56px, zona 1 linha) e nenhum id gerado", async () => {
      await limpar(cdp, "A");
      await limpar(cdp, "B");
      assert.strictEqual(await cdp.evaluate(`getComputedStyle(document.querySelector("#b .pif--compact .pif-drop")).flexDirection`), "row", "zona compacta não é de 1 linha");
      assert.match(await cdp.evaluate(texto("#b .pif-empty")), /Vazio = usa as fotos do anúncio\./);
      await cdp.evaluate(`T.drop("#b", [T.png("b.png")])`);
      await waitFor(cdp, `B.getPictures().length === 1 && !B.isBusy()`, "upload em #b não concluiu");
      assert.deepStrictEqual(await cdp.evaluate(`B.getPictures()`), [{ id: "P1", url: DATA_URL }]);
      assert.strictEqual(await cdp.evaluate(`A.getPictures().length`), 0, "drop em #b alterou #a");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll("#a .pif-item").length`), 0, "#a ganhou itens");
      assert.deepStrictEqual(await cdp.evaluate(`F.changeA`), [], "onChange de #a foi chamado");
      assert.strictEqual(await cdp.evaluate(`F.errorA.length`), 0);
      assert.strictEqual(await cdp.evaluate(`getComputedStyle(document.querySelector("#b .pif-thumb")).width`), "56px", "miniatura compacta deveria ter 56px");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll("#a [id], #b [id]").length`), 0, "componente gerou id fixo");
      assert.strictEqual(await cdp.evaluate(`(function(){ var l = Array.prototype.map.call(document.querySelectorAll("[id]"), function (e) { return e.id; }); return l.length === new Set(l).size; })()`), true, "id duplicado no documento");
    });

    await check("9 — isBusy() true durante o envio e false depois", async () => {
      await limpar(cdp, "A");
      const r = await cdp.evaluate(`(function(){ T.drop("#a", [T.png("z.png")]); return { busy: A.isBusy(), enviando: document.querySelectorAll("#a .pif-item--uploading").length }; })()`);
      assert.strictEqual(r.busy, true, "isBusy deveria ser true logo após o drop");
      assert.strictEqual(r.enviando, 1, "item enviando não apareceu");
      assert.match(await cdp.evaluate(texto("#a .pif-item--uploading")), /Enviando/);
      await waitFor(cdp, `!A.isBusy()`, "isBusy não voltou a false");
      assert.strictEqual(await cdp.evaluate(`A.isBusy()`), false);
      assert.strictEqual(await cdp.evaluate(`A.getPictures().length`), 1);
      assert.strictEqual(await cdp.evaluate(texto("#a .pif-live")), "Foto enviada");
    });

    await check("10 — extras: sem uploadFn desabilita a zona, <progress> via onProgress, initial e destroy", async () => {
      const extra = await cdp.evaluate(`(function(){
        var host = document.createElement("div");
        document.body.appendChild(host);
        var semUpload = ProductImagesForm.mount(host, { initial: [{ source: "https://x/a.jpg" }] });
        var zona = host.querySelector(".pif-drop");
        var r = {
          texto: (zona.textContent || "").replace(/\\s+/g, " ").trim(),
          disabled: zona.getAttribute("aria-disabled"),
          temInput: !!host.querySelector("input[type=file]"),
          fotos: semUpload.getPictures(),
          itens: host.querySelectorAll(".pif-item--photo").length
        };
        host.querySelector(".pif-item--photo [data-action=remove]").click();
        r.aposRemover = semUpload.getPictures().length;
        semUpload.destroy();
        r.destroyLimpo = host.innerHTML === "";
        host.remove();
        return r;
      })()`);
      assert.strictEqual(extra.texto, "Envio de fotos indisponível.");
      assert.strictEqual(extra.disabled, "true");
      assert.strictEqual(extra.temInput, false);
      assert.deepStrictEqual(extra.fotos, [{ source: "https://x/a.jpg" }], "initial não foi aplicado");
      assert.strictEqual(extra.itens, 1);
      assert.strictEqual(extra.aposRemover, 0);
      assert.strictEqual(extra.destroyLimpo, true, "destroy não limpou o container");

      const prog = await cdp.evaluate(`(function(){
        var host = document.createElement("div");
        document.body.appendChild(host);
        var release;
        var inst = ProductImagesForm.mount(host, {
          uploadFn: function (file, onProgress) {
            if (typeof onProgress === "function") { onProgress(40); }
            return new Promise(function (resolve) { release = function () { resolve({ id: "R1", url: "https://x/r.jpg" }); }; });
          }
        });
        var dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(8)], "p.png", { type: "image/png" }));
        host.querySelector(".pif-drop").dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
        var barra = host.querySelector("progress");
        var r = { temProgresso: !!barra, valor: barra ? Number(barra.value) : null, busy: inst.isBusy() };
        release();
        return new Promise(function (res) {
          setTimeout(function () {
            r.pics = inst.getPictures();
            r.busyDepois = inst.isBusy();
            inst.destroy();
            host.remove();
            res(r);
          }, 30);
        });
      })()`);
      assert.strictEqual(prog.temProgresso, true, "sem <progress> quando onProgress é chamado");
      assert.strictEqual(prog.valor, 40);
      assert.strictEqual(prog.busy, true);
      assert.deepStrictEqual(prog.pics, [{ id: "R1", url: "https://x/r.jpg" }]);
      assert.strictEqual(prog.busyDepois, false);
    });

    await check("10b — legenda: {source} sem name mostra Capa/Foto N, title com a URL e alt Foto N; com name mostra o nome", async () => {
      const legado = await cdp.evaluate(`(function(){
        var host = document.createElement("div");
        document.body.appendChild(host);
        var inst = ProductImagesForm.mount(host, { initial: [
          { source: "https://x/a.jpg" },
          { source: "https://x/b.jpg" }
        ] });
        var nomes = Array.prototype.map.call(host.querySelectorAll(".pif-item-name"), function (e) {
          return { texto: (e.textContent || "").trim(), title: e.getAttribute("title") };
        });
        var alts = Array.prototype.map.call(host.querySelectorAll(".pif-item img"), function (i) { return i.getAttribute("alt"); });
        inst.destroy();
        host.remove();
        return { nomes: nomes, alts: alts };
      })()`);
      assert.deepStrictEqual(legado.nomes, [
        { texto: "Capa", title: "https://x/a.jpg" },
        { texto: "Foto 2", title: "https://x/b.jpg" }
      ], "legenda/title das fotos {source} sem name");
      assert.deepStrictEqual(legado.alts, ["Foto 1", "Foto 2"], "alt das fotos sem name");
      await limpar(cdp, "A");
      await cdp.evaluate(`T.drop("#a", [T.png("minha-foto.png")])`);
      await waitFor(cdp, `A.getPictures().length === 1 && !A.isBusy()`, "upload com nome não concluiu");
      const comNome = await cdp.evaluate(`(function(){
        var e = document.querySelector("#a .pif-item-name");
        return { texto: (e.textContent || "").trim(), title: e.getAttribute("title") };
      })()`);
      assert.deepStrictEqual(comNome, { texto: "minha-foto.png", title: DATA_URL }, "foto com name deve continuar mostrando o nome");
    });

    await check("11 — nenhuma exceção de JavaScript", async () => {
      assert.deepStrictEqual(excecoes, [], "exceções: " + excecoes.join(" | "));
      assert.deepStrictEqual(await cdp.evaluate(`F.unhandled`), [], "promessas rejeitadas sem tratamento");
    });

    console.log(`\n${failures ? "RED" : "GREEN"}: ${checks - failures}/${checks} checks passaram; ${failures} falharam.`);
    if (failures) process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGTERM");
    server.close();
    await sleep(500);
    try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch (_) { /* Chrome ainda segurando arquivos */ }
  }
}
run().catch((err) => { console.error(err); process.exitCode = 1; });
