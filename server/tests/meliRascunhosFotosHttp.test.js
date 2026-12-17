// server/tests/meliRascunhosFotosHttp.test.js
//
// Camada HTTP do upload de foto do rascunho:
//   POST /anuncios-meli/criacao/rascunhos/:id/fotos?clienteSlug&clienteContaId
//   (multipart, campo "file", 1 arquivo)
//
// Monta o router REAL num Express local e fala HTTP de verdade (fetch +
// FormData). Real: authMiddleware (JWT), requireAutomacoesAccess, guard de
// carteira, multer, controller. Simulado: a decisão de carteira
// (authorizationService), meliImagensService (normalizarParaJpg/enviarArquivo),
// meliRascunhosService.lerRascunho e meliAnunciosService (cliente/contexto).
// Nenhum ML/banco real.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "venforce_secret_local";

const assert = require("assert");
const Module = require("module");
const express = require("express");
const jwt = require("jsonwebtoken");

// ── stubs ───────────────────────────────────────────────────────────────────
const chamadasImagem = [];
let normalizarImpl = async () => ({ buffer: Buffer.from("jpg"), width: 800, height: 800, bytes: 3 });
let enviarImpl = async () => ({ ok: true, pictureId: "PIC1", url: "https://u/pic1.jpg" });

const servicoImagens = {
  async normalizarParaJpg(file) {
    chamadasImagem.push({ metodo: "normalizarParaJpg", file });
    return normalizarImpl(file);
  },
  async enviarArquivo(...args) {
    chamadasImagem.push({ metodo: "enviarArquivo", args });
    return enviarImpl(...args);
  },
};

const chamadasAnuncios = [];
let contextoImpl = async () => ({ mlUserId: "111", contaId: null });

const servicoAnuncios = {
  async resolverCliente(slug) {
    chamadasAnuncios.push({ metodo: "resolverCliente", slug });
    if (slug === "cliente-a") return { id: 1, slug: "cliente-a", nome: "Cliente A" };
    if (slug === "cliente-b") return { id: 2, slug: "cliente-b", nome: "Cliente B" };
    return null;
  },
  async resolverContextoConta(args) {
    chamadasAnuncios.push({ metodo: "resolverContextoConta", args });
    return contextoImpl(args);
  },
};

// Rascunho 7 é do cliente 1 (cliente-a); rascunho 8 é de outro cliente.
const DONO_DO_RASCUNHO = { "7": 1, "8": 2 };
const chamadasRascunhos = [];
let escritas = 0;

const servicoRascunhos = {
  async lerRascunho({ id, clienteId }) {
    chamadasRascunhos.push({ metodo: "lerRascunho", id, clienteId });
    const dono = DONO_DO_RASCUNHO[String(id)];
    if (!dono || dono !== clienteId) {
      const err = new Error("Rascunho não encontrado.");
      err.statusCode = 404;
      err.codigo = "RASCUNHO_NAO_ENCONTRADO";
      throw err;
    }
    return { id: Number(id), cliente_id: dono, cliente_slug: "cliente-a", dados: {}, versao: 1 };
  },
  async atualizarRascunho() { escritas += 1; return {}; },
  async criarRascunho() { escritas += 1; return {}; },
  async reservarParaPublicar() { escritas += 1; return {}; },
};

const CLIENTE = { id: 1, nome: "Cliente A", slug: "cliente-a", ativo: true };

const originalLoad = Module._load;
Module._load = function loadComStubs(request, parent, isMain) {
  if (request === "../services/meliAnuncios/meliImagensService") return servicoImagens;
  if (request === "../services/meliAnuncios/meliRascunhosService" || request === "./meliRascunhosService") return servicoRascunhos;
  if (request === "../services/meliAnuncios/meliAnunciosService" || request === "./meliAnunciosService") return servicoAnuncios;
  if (request === "../services/squads/authorizationService") {
    const real = originalLoad.call(this, request, parent, isMain);
    return {
      ...real,
      async assertClienteNaCarteira(user, ref) {
        if (ref !== CLIENTE.slug || user.id === 99) {
          const err = new Error("Cliente fora da sua carteira.");
          err.statusCode = 403;
          err.code = "CLIENTE_FORA_DA_CARTEIRA";
          throw err;
        }
        return CLIENTE;
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const pool = require("../config/database");
const router = require("../routes/meliAnunciosRoutes");
Module._load = originalLoad;

// ── banco simulado (só o necessário para o authMiddleware) ──────────────────
const USERS = {
  1: { id: 1, nome: "Operador", role: "user", ativo: true },
  2: { id: 2, nome: "Cliente externo", role: "cliente", ativo: true },
  99: { id: 99, nome: "Fora da carteira", role: "user", ativo: true },
};

pool.query = async (sql, params = []) => {
  const q = String(sql).replace(/\s+/g, " ").trim();
  if (q.startsWith("SELECT * FROM users WHERE id = $1")) return { rows: USERS[params[0]] ? [USERS[params[0]]] : [] };
  if (q.includes("FROM clientes WHERE LOWER(slug) = $1")) return { rows: params[0] === CLIENTE.slug ? [CLIENTE] : [] };
  return { rows: [] };
};
pool.connect = async () => ({ query: pool.query, release() {} });

// ── servidor ────────────────────────────────────────────────────────────────
let base = "";
const token = (id) => `Bearer ${jwt.sign({ id }, process.env.JWT_SECRET)}`;

async function http(metodo, caminho, { auth = token(1), form, headers = {} } = {}) {
  const h = { ...headers };
  if (auth) h.Authorization = auth;
  const resp = await fetch(base + caminho, { method: metodo, headers: h, body: form });
  let corpo = null;
  try { corpo = await resp.json(); } catch (_) { corpo = null; }
  return { status: resp.status, corpo };
}

const UPLOAD = "/anuncios-meli/criacao/rascunhos/7/fotos?clienteSlug=cliente-a&clienteContaId=5";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

function formUpload({ arquivos = 1, campo = "file", tamanho = null, nome = "foto.png", tipo = "image/png" } = {}) {
  const f = new FormData();
  for (let i = 0; i < arquivos; i++) {
    const bytes = tamanho != null ? Buffer.alloc(tamanho, i + 1) : PNG;
    f.append(campo, new Blob([bytes], { type: tipo }), arquivos > 1 ? `foto-${i}.png` : nome);
  }
  return f;
}

let checks = 0;
function ok(msg) { checks += 1; console.log(`  ✓ ${msg}`); }

function reset() {
  chamadasImagem.length = 0;
  chamadasAnuncios.length = 0;
  chamadasRascunhos.length = 0;
  escritas = 0;
  normalizarImpl = async () => ({ buffer: Buffer.from("jpg"), width: 800, height: 800, bytes: 3 });
  enviarImpl = async () => ({ ok: true, pictureId: "PIC1", url: "https://u/pic1.jpg" });
  contextoImpl = async () => ({ mlUserId: "111", contaId: null });
}

const chamouUpload = () => chamadasImagem.some((c) => c.metodo === "enviarArquivo" || c.metodo === "normalizarParaJpg");

async function run() {
  const app = express();
  app.use(express.json());
  app.use("/anuncios-meli", router);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;

  try {
    // a) clienteSlug de fora da carteira na query → 403 antes do multer/serviço.
    {
      reset();
      let p = await http("POST", "/anuncios-meli/criacao/rascunhos/7/fotos?clienteSlug=cliente-b", { form: formUpload() });
      assert.strictEqual(p.status, 403, JSON.stringify(p.corpo));
      assert.strictEqual(p.corpo.code, "CLIENTE_FORA_DA_CARTEIRA");
      p = await http("POST", UPLOAD, { auth: token(99), form: formUpload() });
      assert.strictEqual(p.status, 403, JSON.stringify(p.corpo));
      assert.strictEqual(p.corpo.code, "CLIENTE_FORA_DA_CARTEIRA");
      assert.ok(!chamouUpload(), "guard antes do multer: nenhuma chamada a normalizarParaJpg/enviarArquivo");
      assert.strictEqual(chamadasRascunhos.length, 0);
      ok("a) cliente fora da carteira: 403 sem normalizar nem enviar");
    }

    // b) sem clienteSlug na query (só no corpo multipart): não chega ao upload.
    {
      reset();
      const f = formUpload();
      f.append("clienteSlug", "cliente-a");
      const p = await http("POST", "/anuncios-meli/criacao/rascunhos/7/fotos", { form: f });
      assert.notStrictEqual(p.status, 200);
      assert.strictEqual(p.corpo.ok, false);
      assert.ok(!chamouUpload(), "nenhuma chamada a normalizarParaJpg/enviarArquivo");
      ok("b) clienteSlug só no corpo multipart: recusado sem upload");
    }

    // c) arquivo de 10 MB + 1 byte → 400 ARQUIVO_GRANDE (multer).
    {
      reset();
      const p = await http("POST", UPLOAD, { form: formUpload({ tamanho: 10 * 1024 * 1024 + 1 }) });
      assert.strictEqual(p.status, 400, JSON.stringify(p.corpo));
      assert.strictEqual(p.corpo.ok, false);
      assert.strictEqual(p.corpo.codigo, "ARQUIVO_GRANDE");
      assert.ok(!chamouUpload());
      ok("c) arquivo > 10 MB: 400 ARQUIVO_GRANDE sem upload");
    }

    // d) dois arquivos no campo "file" → 400 ARQUIVO_INVALIDO.
    {
      reset();
      const p = await http("POST", UPLOAD, { form: formUpload({ arquivos: 2 }) });
      assert.strictEqual(p.status, 400, JSON.stringify(p.corpo));
      assert.strictEqual(p.corpo.ok, false);
      assert.strictEqual(p.corpo.codigo, "ARQUIVO_INVALIDO");
      assert.ok(!chamouUpload());
      ok("d) dois arquivos no campo file: 400 ARQUIVO_INVALIDO sem upload");
    }

    // e) campo errado ("imagem") → 400 ARQUIVO_INVALIDO.
    {
      reset();
      const p = await http("POST", UPLOAD, { form: formUpload({ campo: "imagem" }) });
      assert.strictEqual(p.status, 400, JSON.stringify(p.corpo));
      assert.strictEqual(p.corpo.ok, false);
      assert.strictEqual(p.corpo.codigo, "ARQUIVO_INVALIDO");
      assert.ok(!chamouUpload());
      ok("e) campo errado: 400 ARQUIVO_INVALIDO sem upload");
    }

    // f) sem arquivo → 400 SEM_ARQUIVO.
    {
      reset();
      const p = await http("POST", UPLOAD, { form: new FormData() });
      assert.strictEqual(p.status, 400, JSON.stringify(p.corpo));
      assert.strictEqual(p.corpo.ok, false);
      assert.strictEqual(p.corpo.codigo, "SEM_ARQUIVO");
      assert.ok(!chamouUpload());
      ok("f) sem arquivo: 400 SEM_ARQUIVO sem upload");
    }

    // g) PNG pequeno válido → 200 { ok:true, picture:{ id, url } } e o arquivo
    //    chega ao normalizarParaJpg; enviarArquivo com clienteId/mlUserId certos.
    {
      reset();
      const jpgNormalizado = { buffer: Buffer.from("jpg-normalizado"), width: 800, height: 800, bytes: 15 };
      normalizarImpl = async () => jpgNormalizado;
      const p = await http("POST", UPLOAD, { form: formUpload() });
      assert.strictEqual(p.status, 200, JSON.stringify(p.corpo));
      assert.deepStrictEqual(p.corpo, { ok: true, picture: { id: "PIC1", url: "https://u/pic1.jpg" } });
      assert.strictEqual(chamadasImagem.length, 2);
      const norm = chamadasImagem[0];
      assert.strictEqual(norm.metodo, "normalizarParaJpg");
      assert.ok(norm.file && norm.file.buffer && norm.file.buffer.equals(PNG), "bytes do PNG chegaram intactos");
      assert.strictEqual(norm.file.mimetype, "image/png");
      assert.strictEqual(norm.file.originalname, "foto.png");
      const env = chamadasImagem[1];
      assert.strictEqual(env.metodo, "enviarArquivo");
      assert.strictEqual(env.args[0], 1, "clienteId");
      assert.strictEqual(env.args[1], "111", "mlUserId");
      assert.strictEqual(env.args[2], jpgNormalizado, "jpg normalizado");
      assert.ok(/^rascunho-7-\d+\.jpg$/.test(env.args[3]), `nome do arquivo: ${env.args[3]}`);
      assert.deepStrictEqual(chamadasRascunhos[0], { metodo: "lerRascunho", id: "7", clienteId: 1 });
      const ctx = chamadasAnuncios.find((c) => c.metodo === "resolverContextoConta");
      assert.strictEqual(ctx.args.clienteId, 1);
      assert.strictEqual(ctx.args.clienteContaId, 5);
      assert.strictEqual(ctx.args.requireUsableGrant, true);
      assert.strictEqual(escritas, 0, "não grava no rascunho");
      ok("g) PNG pequeno válido: 200 { ok:true, picture:{ id, url } }");
    }

    // h) rascunho de outro cliente → 404 sem upload.
    {
      reset();
      const p = await http("POST", "/anuncios-meli/criacao/rascunhos/8/fotos?clienteSlug=cliente-a", { form: formUpload() });
      assert.strictEqual(p.status, 404, JSON.stringify(p.corpo));
      assert.strictEqual(p.corpo.ok, false);
      assert.strictEqual(p.corpo.codigo, "RASCUNHO_NAO_ENCONTRADO");
      assert.ok(!chamouUpload(), "rascunho de outro cliente não chama normalizar/enviar");
      assert.deepStrictEqual(chamadasRascunhos[0], { metodo: "lerRascunho", id: "8", clienteId: 1 });
      ok("h) rascunho de outro cliente: 404 sem upload");
    }
  } finally {
    server.close();
  }

  console.log(`\n✓ ${checks} verificações da camada HTTP do upload de foto do rascunho`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1; // sem process.exit: deixa o servidor fechar (libuv no Windows)
});
