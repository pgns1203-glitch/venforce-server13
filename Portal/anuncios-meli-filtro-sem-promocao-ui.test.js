"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = __dirname;
const PROD_HOST = "venforce-server.onrender.com";

const N97 = { id: 87, nome: "N97 Comercial", slug: "n97", ativo: true, temGrant: true, grantStatus: "conectado", temBase: true, setupScore: 100, statusOperacional: "pronto", ultimaSincronizacao: null, pendencias: [] };
const N97_CONTAS = [
  { id: 42, cliente_id: 87, marketplace: "meli", nome: "Loja A", externalAccountLabel: "lojaa", ativo: true, grant: { token_status: "valid" }, base: { base_id: 9, nome: "Custo" } },
  { id: 43, cliente_id: 87, marketplace: "meli", nome: "Loja B", externalAccountLabel: "lojab", ativo: true, grant: { token_status: "valid" }, base: { base_id: 9, nome: "Custo" } },
];
const ME_CONTEXT = {
  ok: true,
  user: { id: 12, nome: "Pedro Gomes", email: null, role: "user" },
  squads: [], squadPrincipalId: null,
  clientes: [{ id: 87, slug: "n97", nome: "N97 Comercial", squadId: null, responsavelDireto: false, contasAtivas: 2 }],
  portfolio: { totalClientes: 1 },
  permissoes: { podeAdministrar: false },
};
const CAPA_FAM1 = "https://http2.mlstatic.com/capa-fam1.jpg";
const IMAGEM_DO_PRIMEIRO_ITEM = "https://http2.mlstatic.com/item-a1.jpg";
const IMAGEM_DO_ITEM_DA_FAM2 = "https://http2.mlstatic.com/item-b9.jpg";

const ESTOQUE_FAM1 = 300;
const LINHAS_CONTA_42 = [
  {
    tipo: "familia", key: "fam:FAM-1", family_id: "FAM-1",
    family_name: "Camiseta Dry Fit Masculina", titulo: "Camiseta Dry Fit Masculina",
    total_user_products: 3, total_itens: 4,
    estoque_total: ESTOQUE_FAM1, vendidos_total: 31,
    preco_min: 89.9, preco_max: 129.9, moeda: "BRL", score_min: 40,
    status_contagem: { ativos: 4, pausados: 0, encerrados: 0 },
    cover: { thumbnail: CAPA_FAM1, user_product_id: "MLBU-200" },
  },
  {
    tipo: "familia", key: "fam:FAM-2", family_id: "FAM-2",
    family_name: "Caneca Térmica 500ml", titulo: "Caneca Térmica 500ml",
    total_user_products: 1, total_itens: 1,
    estoque_total: 12, vendidos_total: 0,
    preco_min: 39.9, preco_max: 39.9, moeda: "BRL", score_min: 80,
    status_contagem: { ativos: 1, pausados: 0, encerrados: 0 },
    cover: { thumbnail: null, user_product_id: "MLBU-300" },
  },
  {
    tipo: "item", key: "item:MLB-SEMUP", item_id: "MLB-SEMUP", family_id: null,
    titulo: "Anúncio legado sem agrupamento", sku: null,
    preco: 49.9, preco_original: 69.9, moeda: "BRL", estoque: 3, vendidos: 1, status: "active",
    permalink: null, thumbnail: null, pictures_count: 1, is_full: false,
    catalog_listing: false, family_name: null, variations_count: 24,
    listing_type_id: "gold_special",
    score_venforce: 40, revisado: false,
    total_itens: 1, total_user_products: 0, estoque_total: 3, vendidos_total: 1,
    cover: { thumbnail: null, user_product_id: null },
    margemProjetadaPercent: 25, margemProjetadaProfit: 12.5, margemProjetadaComputable: true,
    margemProjetadaStatus: "HEALTHY", margemProjetadaCalculadaEm: "2026-09-20T10:00:00Z", margemProjetadaOrigemJob: "manual_cli",
  },
  {
    tipo: "item", key: "item:MLB-SEMVAR", item_id: "MLB-SEMVAR", family_id: null,
    titulo: "Anúncio simples, sem variações no ML", sku: "SKU-SEMVAR",
    preco: 29.9, preco_original: null, moeda: "BRL", estoque: 8, vendidos: 0, status: "active",
    permalink: null, thumbnail: null, pictures_count: 3, is_full: false,
    catalog_listing: false, family_name: null, variations_count: 0,
    score_venforce: 55, revisado: false,
    total_itens: 1, total_user_products: 0, estoque_total: 8, vendidos_total: 0,
    cover: { thumbnail: null, user_product_id: null },
  },
];

function item(id, titulo, up, extra) {
  return Object.assign({
    item_id: id, user_product_id: up, family_id: "FAM-1", titulo: titulo,
    status: "active", preco: 89.9, moeda: "BRL", estoque: 100, vendidos: 5, score_venforce: 62, sku: "SKU-" + id,
    thumbnail: null, permalink: "https://produto.mercadolivre.com.br/" + id,
    listing_type_id: "gold_special",
    pictures_count: 5, is_full: false, revisado: false, catalog_listing: false,
    margemProjetadaPercent: 20, margemProjetadaProfit: 15, margemProjetadaComputable: true,
    margemProjetadaStatus: "HEALTHY", margemProjetadaCalculadaEm: "2026-09-20T10:00:00Z", margemProjetadaOrigemJob: "manual_cli",
  }, extra || {});
}

const NOME_FAM1 = "Camiseta Dry Fit Masculina";
const DETALHE_CONTA_42 = {
  "FAM-1": {
    family_id: "FAM-1", family_name: NOME_FAM1,
    user_products: [
      { user_product_id: "MLBU-100", site_id: "MLB", domain_id: "MLB-T_SHIRTS", total_itens: 2,
        itens: [item("MLB-A1", NOME_FAM1 + " Azul P (12 parcelas)", "MLBU-100",
                  {
                    thumbnail: IMAGEM_DO_PRIMEIRO_ITEM, listing_type_id: "gold_pro",
                    pictures_count: 1, is_full: true, revisado: true, catalog_listing: true,
                    margemProjetadaPercent: -5, margemProjetadaProfit: -10, margemProjetadaStatus: "LOSS",
                  }),
                item("MLB-A2", NOME_FAM1 + " Azul P", "MLBU-100",
                  {
                    listing_type_id: "gold_special",
                    margemProjetadaPercent: null, margemProjetadaProfit: null, margemProjetadaComputable: false,
                    margemProjetadaStatus: "UNVALIDATED", margemProjetadaCalculadaEm: null,
                  })] },
      { user_product_id: "MLBU-200", site_id: "MLB", domain_id: "MLB-T_SHIRTS", total_itens: 1,
        itens: [item("MLB-A3", NOME_FAM1 + " Azul M", "MLBU-200",
          { listing_type_id: "gold_special" })] },
      { user_product_id: "MLBU-300", site_id: "MLB", domain_id: "MLB-T_SHIRTS", total_itens: 1,
        itens: [item("MLB-A4", NOME_FAM1 + " Azul G", "MLBU-300",
          { listing_type_id: "gold_pro" })] },
    ],
  },
  "FAM-2": {
    family_id: "FAM-2", family_name: "Caneca Térmica 500ml",
    user_products: [
      { user_product_id: "MLBU-300C", site_id: "MLB", domain_id: "MLB-MUGS", total_itens: 1,
        itens: [item("MLB-B9", "Caneca Térmica Inox 500ml", "MLBU-300C",
          {
            family_id: "FAM-2", estoque: 12, thumbnail: IMAGEM_DO_ITEM_DA_FAM2,
            margemProjetadaPercent: null, margemProjetadaProfit: null, margemProjetadaComputable: false,
            margemProjetadaStatus: null, margemProjetadaCalculadaEm: null,
          })] },
    ],
  },
};
const METRICAS_FIXTURE = {
  "MLB-SEMUP": { views: 249, vendas: 4, conversao: 1.6, anterior: { views: 261, vendas: 6, conversao: 2.3 }, periodos: { atual: { dateFrom: "2026-10-10", dateTo: "2026-10-16" }, anterior: { dateFrom: "2026-10-03", dateTo: "2026-10-09" } } },
  "MLB-A1": { views: null, vendas: 0, conversao: null },
  "MLB-A2": { views: 100, vendas: 0, conversao: 0 },
};

const MARGEM_FIXTURE = {
  "MLB-SEMUP": { origem: "projected", margin: 0.25, marginPercent: 25, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [], precoOriginal: 69.9 },
  "MLB-A1": { origem: "projected", margin: -0.05, marginPercent: -5, status: "LOSS", statusLabel: "Prejuízo", statusReasons: ["Margem negativa (-5.00%)."] },
  "MLB-A2": { origem: "projected", margin: null, marginPercent: null, status: "UNVALIDATED", statusLabel: "Não validado", statusReasons: ["Variáveis obrigatórias ausentes: custo."] },
};

const SEMENTE = `
  try {
    localStorage.setItem("vf-token", "lista-token");
    localStorage.setItem("vf-user", JSON.stringify({ id: 12, nome: "Pedro Gomes", role: "user" }));
    sessionStorage.removeItem("vf-ctx");
  } catch (e) {}
`;

const pedidos = [];
const excecoes = [];

function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    const target = path.resolve(PORTAL_DIR, u.pathname.replace(/^\/+/, ""));
    if (!target.startsWith(path.resolve(PORTAL_DIR) + path.sep)) { res.writeHead(403).end("forbidden"); return; }
    fs.readFile(target, (err, contents) => {
      if (err) { res.writeHead(404).end("not found"); return; }
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
      res.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(contents);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitChrome(port) {
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) return; } catch (_) { }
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
    if (result.exceptionDetails) throw new Error((result.exceptionDetails.text || "Falha") + " " + String(result.exceptionDetails.exception && result.exceptionDetails.exception.description || "").slice(0, 200));
    return result.result.value;
  }
  close() { this.socket.close(); }
}

async function waitFor(cdp, expression, message) {
  for (let i = 0; i < 200; i++) {
    let ok = false;
    try { ok = await cdp.evaluate(`Boolean(${expression})`); } catch (_) { ok = false; }
    if (ok) return;
    await sleep(50);
  }
  throw new Error(message || `Timeout: ${expression}`);
}

async function waitForNode(fn, message) {
  for (let i = 0; i < 200; i++) {
    if (fn()) return;
    await sleep(50);
  }
  throw new Error(message || "Timeout (condição do lado do Node)");
}

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try { await fn(); console.log(`ok ${checks} - ${name}`); }
  catch (err) { failures += 1; console.error(`not ok ${checks} - ${name}: ${err.message}`); }
}

function wireInterception(cdp) {
  const respond = async (m, p) => {
    try { await cdp.send(m, p); } catch (err) { if (!/Invalid InterceptionId/.test(err.message || "")) throw err; }
  };
  cdp.onEvent = async (method, params) => {
    if (method === "Runtime.exceptionThrown") {
      excecoes.push(`${params?.exceptionDetails?.text || ""} ${params?.exceptionDetails?.exception?.description || ""}`.trim());
      return;
    }
    if (method !== "Fetch.requestPaused") return;
    const url = params.request.url;
    const requestId = params.requestId;
    if (!url.includes(PROD_HOST)) {
      await respond("Fetch.continueRequest", { requestId }); return;
    }
    const headers = [
      { name: "access-control-allow-origin", value: "*" },
      { name: "access-control-allow-headers", value: "authorization,content-type" },
      { name: "access-control-allow-methods", value: "GET,OPTIONS" },
      { name: "content-type", value: "application/json" },
    ];
    async function fulfill(obj, code = 200) {
      await respond("Fetch.fulfillRequest", {
        requestId, responseCode: code, responseHeaders: headers,
        body: Buffer.from(JSON.stringify(obj)).toString("base64"),
      });
    }
    if (params.request.method === "OPTIONS") { await fulfill({}, 204); return; }
    const caminho = url.replace(`https://${PROD_HOST}`, "");
    if (/^\/anuncios-meli\/familias\?/.test(caminho)) pedidos.push(caminho);
    const pathname = new URL(url).pathname;
    if (pathname.includes("/me/context")) return fulfill(ME_CONTEXT);
    if (pathname.includes("/operacao/cliente-360/clientes")) return fulfill({ ok: true, clientes: [N97] });
    if (/\/clientes\/[^/?]+\/contas/.test(pathname)) return fulfill({ ok: true, cliente: N97, contas: N97_CONTAS });
    if (pathname === "/anuncios-meli/clientes") return fulfill({ ok: true, clientes: [{ id: 87, nome: N97.nome, slug: "n97", mlConectado: true, totalAnuncios: 5 }] });
    if (pathname === "/anuncios-meli/resumo") return fulfill({ ok: true, resumo: { total: 11, ativos: 9, pausados: 2, scoreBaixo: 3, semSku: 1, semCusto: 2, full: 2, ultimaSync: new Date().toISOString() } });
    const family = pathname.match(/^\/anuncios-meli\/familias\/([^/]+)/);
    if (family) return fulfill({ ok: true, cliente: N97, familia: DETALHE_CONTA_42[decodeURIComponent(family[1])] });
    if (pathname === "/anuncios-meli/familias") return fulfill({ ok: true, cliente: N97, anuncios: LINHAS_CONTA_42, paginacao: { page: 1, limit: 20, total: LINHAS_CONTA_42.length, totalPaginas: 1 } });
    if (pathname === "/anuncios-meli/performance") {
      const qs = new URL(url).searchParams;
      const metricas7d = {}, margem = {};
      (qs.get("itemIds") || "").split(",").filter(Boolean).forEach((id) => {
        if (qs.get("incluirMetricas") !== "0") metricas7d[id] = METRICAS_FIXTURE[id] || { views: 10, vendas: 1, conversao: 10 };
        if (qs.get("incluirMargem") !== "0") margem[id] = MARGEM_FIXTURE[id] || { origem: "projected", margin: 0.2, marginPercent: 20, status: "HEALTHY", statusLabel: "Saudável", statusReasons: [] };
      });
      return fulfill({ ok: true, metricas7d, margem, margemIndisponivel: null, faturamento: null, unidadesVendidas: null, curvaAbc: null, margemPorFamilia: null });
    }
    await respond("Fetch.failRequest", { requestId, errorReason: "ConnectionRefused" });
  };
}

async function clicar(cdp, seletor) {
  const ok = await cdp.evaluate(`(function(){ var e = document.querySelector(${JSON.stringify(seletor)}); if(!e) return false; e.click(); return true; })()`);
  assert.ok(ok, `não achei ${seletor} para clicar`);
}

async function cliqueReal(cdp, seletor) {
  const pos = await cdp.evaluate(`(function(){
    var e = document.querySelector(${JSON.stringify(seletor)});
    if (!e) return null;
    e.scrollIntoView({ block: "center", inline: "center" });
    var r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(pos, `não achei ${seletor} para clicar de verdade`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pos.x, y: pos.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pos.x, y: pos.y, button: "left", buttons: 1, clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pos.x, y: pos.y, button: "left", buttons: 0, clickCount: 1 });
}

async function pedidoFamilias(desde, predicado, mensagem) {
  let achado = null;
  await waitForNode(() => {
    const caminho = pedidos.slice(desde).filter((u) => /^\/anuncios-meli\/familias\?/.test(u)).pop();
    if (!caminho) return false;
    const q = new URLSearchParams(caminho.split("?")[1]);
    if (!predicado(q)) return false;
    achado = { caminho, q };
    return true;
  }, mensagem);
  return achado;
}

async function run() {
  await check("5 — estático: anuncios-meli.html referencia anuncios-meli.js?v=20261217-1", async () => {
    const html = fs.readFileSync(path.join(PORTAL_DIR, "anuncios-meli.html"), "utf8");
    assert.ok(/anuncios-meli\.js\?v=20261217-1(?:["'])/.test(html), "a tag do anuncios-meli.js não está com ?v=20261217-1");
  });

  const server = await startServer();
  const debugPort = 24000 + Math.floor(Math.random() * 900);
  const chrome = childProcess.spawn("google-chrome", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--window-size=1440,900", `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=/tmp/vf-sem-promocao-${process.pid}`, "about:blank",
  ], { stdio: "ignore" });
  let cdp;
  try {
    await waitChrome(debugPort);
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    wireInterception(cdp);
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: SEMENTE });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        window.__erros = [];
        addEventListener("error", function (e) {
          window.__erros.push(String(e.message) + " @ " + e.filename + ":" + e.lineno);
        });
        addEventListener("unhandledrejection", function (e) {
          window.__erros.push("rejeição: " + String((e.reason && e.reason.stack) || e.reason));
        });
      `,
    });
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/anuncios-meli.html?cliente=n97&conta=42` });
    await waitFor(cdp, "document.querySelector('.am-row--grupo[data-familia=\"FAM-1\"]') && document.querySelectorAll('.am-resumo .am-kpi').length === 9", "Lista e nove KPIs nao renderizaram");

    await cdp.evaluate("document.fonts.ready.then(() => true)");
    await clicar(cdp, "#am-filtros-botao");
    await waitFor(cdp, "document.getElementById('am-filtros-lista') && !document.getElementById('am-filtros-lista').hidden && document.querySelector('.am-pop[data-pop=\"extras\"]')", "Os filtros não abriram");
    await clicar(cdp, '.am-pop[data-pop="extras"] [data-pop-botao]');
    await waitFor(cdp, "!document.querySelector('.am-pop[data-pop=\"extras\"] .am-pop__painel').hidden", "O popover Mais filtros não abriu");

    await check("1 — Mais filtros tem o checkbox Sem promoção logo depois de Em promoção", async () => {
      const opcoes = await cdp.evaluate(`(function(){
        var painel = document.querySelector('.am-pop[data-pop="extras"] .am-pop__painel');
        if (!painel) return [];
        return Array.from(painel.querySelectorAll('input[data-filtro-grupo="extras"]')).map(function (i) {
          var label = i.closest('label');
          var span = label && label.querySelector('span');
          return { value: i.value, texto: (span || label || i).textContent.replace(/\\s+/g, " ").trim() };
        });
      })()`);
      const valores = opcoes.map((o) => o.value);
      const idxEm = valores.indexOf("em_promocao");
      const idxSem = valores.indexOf("sem_promocao");
      assert.ok(idxSem >= 0, `não existe o checkbox sem_promocao: ${JSON.stringify(valores)}`);
      assert.ok(idxEm >= 0, `não existe o checkbox em_promocao: ${JSON.stringify(valores)}`);
      assert.strictEqual(idxSem, idxEm + 1, `sem_promocao precisa vir logo depois de em_promocao: ${JSON.stringify(valores)}`);
      assert.strictEqual(opcoes[idxSem].texto, "Sem promoção", `texto do checkbox: ${JSON.stringify(opcoes[idxSem])}`);
    });

    await check("2 — marcar Sem promoção envia filtro=sem_promocao na listagem", async () => {
      await waitFor(cdp, "document.querySelector('input[data-filtro-grupo=\"extras\"][value=\"sem_promocao\"]')", "O checkbox Sem promoção não existe");
      const antes = pedidos.length;
      await cliqueReal(cdp, 'input[data-filtro-grupo="extras"][value="sem_promocao"]');
      const { q } = await pedidoFamilias(antes, (q) => (q.get("filtro") || "").split(",").includes("sem_promocao"),
        "o próximo pedido a /anuncios-meli/familias não levou filtro=sem_promocao");
      assert.ok((q.get("filtro") || "").split(",").includes("sem_promocao"), `filtro enviado: ${q.get("filtro")}`);
    });

    await check("3 — chip Sem promoção aparece e o X remove o filtro do próximo pedido", async () => {
      await waitFor(cdp, "document.querySelector('#am-filtros-chips button[data-remover-filtro=\"extras\"][data-valor=\"sem_promocao\"]')", "O chip Sem promoção não apareceu");
      const chip = await cdp.evaluate(`(function(){
        var b = document.querySelector('#am-filtros-chips button[data-remover-filtro="extras"][data-valor="sem_promocao"]');
        var caixa = document.getElementById('am-filtros-chips');
        return { texto: b ? (b.parentElement.textContent || "").replace(/\\s+/g, " ").trim() : null, hidden: caixa.hidden };
      })()`);
      assert.ok(chip.texto && chip.texto.indexOf("Sem promoção") >= 0, `chip sem o rótulo: ${JSON.stringify(chip)}`);
      assert.strictEqual(chip.hidden, false, "a caixa de chips está escondida");
      const antes = pedidos.length;
      await clicar(cdp, '#am-filtros-chips button[data-remover-filtro="extras"][data-valor="sem_promocao"]');
      const { q } = await pedidoFamilias(antes, (q) => !(q.get("filtro") || "").split(",").includes("sem_promocao"),
        "o pedido seguinte a /anuncios-meli/familias ainda levou sem_promocao");
      assert.ok(!(q.get("filtro") || "").split(",").includes("sem_promocao"), `filtro enviado: ${q.get("filtro")}`);
      await waitFor(cdp, "!document.querySelector('#am-filtros-chips button[data-remover-filtro=\"extras\"][data-valor=\"sem_promocao\"]')", "O chip Sem promoção não sumiu");
    });

    await check("4 — nenhum erro de JavaScript durante o fluxo", async () => {
      const jsErros = await cdp.evaluate("window.__erros || []");
      assert.deepStrictEqual(jsErros, [], `erros de JS: ${JSON.stringify(jsErros)}`);
      assert.deepStrictEqual(excecoes, [], `exceções: ${JSON.stringify(excecoes)}`);
    });

    console.log(`\n${failures ? "RED" : "GREEN"}: ${checks - failures}/${checks} checks passaram; ${failures} falharam.`);
    if (failures) process.exitCode = 1;
  } catch (err) {
    try {
      const jsErros = await cdp.evaluate("window.__erros || []");
      if (jsErros && jsErros.length) console.error("erros de JS na página:", JSON.stringify(jsErros, null, 2));
    } catch (_) { }
    console.error(err);
    process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGTERM");
    server.close();
  }
}
run().catch((err) => { console.error(err); process.exitCode = 1; });
