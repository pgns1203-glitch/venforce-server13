// server/tests/meliRascunhosFotos.test.js
// Upload de foto do rascunho (POST /anuncios-meli/criacao/rascunhos/:id/fotos):
// controller com stubs (meliAnunciosService/meliRascunhosService/meliImagensService)
// e o meliImagensService.enviarArquivo REAL com mlFetch falso.
const assert = require("assert");
const Module = require("module");

// ── enviarArquivo real com mlFetch falso (padrão de meliAnunciosFotos.test.js) ──
let mlRespostaUpload = { ok: true, status: 200, data: {} };
const mlChamadas = [];
let imagensReal;
{
  const originalLoad = Module._load;
  Module._load = function loadComMlFetchFalso(request, parent, isMain) {
    if (request === "../../utils/mlClient" || request === "../utils/mlClient" || request.includes("utils/mlClient")) {
      return {
        async mlFetch(clienteId, path, options = {}) {
          mlChamadas.push({ clienteId, path, metodo: options.method || "GET", mlUserId: options.mlUserId, body: options.body });
          return mlRespostaUpload;
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  imagensReal = require("../services/meliAnuncios/meliImagensService");
  Module._load = originalLoad;
}

// ── controller com stubs ─────────────────────────────────────────────────────
const eventos = [];
let escritas = 0;
let clienteImpl = async (slug) => {
  eventos.push(["resolverCliente", slug]);
  if (slug === "loja-a") return { id: 1, slug: "loja-a" };
  if (slug === "loja-b") return { id: 2, slug: "loja-b" };
  return null;
};
let contextoImpl = async (args) => {
  eventos.push(["contexto", args]);
  return { mlUserId: "99", contaId: null };
};
let normalizarImpl = async (file) => {
  eventos.push(["normalizar", file]);
  return { buffer: Buffer.from("jpg"), width: 800, height: 800, bytes: 3 };
};
let enviarImpl = async (...args) => {
  eventos.push(["enviar", ...args]);
  return { ok: true, pictureId: "PIC1", url: "https://http2.mlstatic.com/pic1.jpg" };
};

const stubs = {
  "meliAnunciosService": {
    resolverCliente: (...a) => clienteImpl(...a),
    resolverContextoConta: (...a) => contextoImpl(...a),
  },
  "meliRascunhosService": {
    lerRascunho: async ({ id, clienteId }) => {
      eventos.push(["ler", id, clienteId]);
      if (id === "404") return null;
      if (clienteId !== 1) {
        const err = new Error("Rascunho não encontrado.");
        err.statusCode = 404;
        err.codigo = "RASCUNHO_NAO_ENCONTRADO";
        throw err;
      }
      return { id: Number(id), clienteContaId: 5, dados: {} };
    },
    atualizarRascunho: async () => { escritas += 1; return {}; },
    salvarRascunho: async () => { escritas += 1; return {}; },
  },
  "meliImagensService": {
    normalizarParaJpg: (...a) => normalizarImpl(...a),
    enviarArquivo: (...a) => enviarImpl(...a),
  },
};

{
  const originalLoad = Module._load;
  Module._load = function loadComStubs(request, parent, isMain) {
    for (const nome of Object.keys(stubs)) {
      if (request.endsWith(`/${nome}`) || request.endsWith(`\\${nome}`)) return stubs[nome];
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  global.__ctrlFotos = require("../controllers/meliRascunhosFotosController");
  Module._load = originalLoad;
}
const ctrl = global.__ctrlFotos;
delete global.__ctrlFotos;

function resFake() {
  return {
    statusCode: 200, corpo: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.corpo = b; return this; },
  };
}

function reqFoto(over = {}) {
  return {
    params: { id: "7" },
    query: { clienteSlug: "loja-a", clienteContaId: "5" },
    body: {},
    file: { buffer: Buffer.from("img"), mimetype: "image/png", originalname: "a.png", size: 3 },
    ...over,
  };
}

(async () => {
  // 1) Sucesso: 200 { ok:true, picture:{ id, url } }, enviarArquivo 1x com
  //    clienteId/mlUserId certos, nenhuma escrita no rascunho.
  {
    eventos.length = 0;
    escritas = 0;
    const res = resFake();
    const file = reqFoto().file;
    await ctrl.enviarFoto(reqFoto({ file }), res);
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.corpo, { ok: true, picture: { id: "PIC1", url: "https://http2.mlstatic.com/pic1.jpg" } });
    const env = eventos.filter((e) => e[0] === "enviar");
    assert.strictEqual(env.length, 1);
    assert.strictEqual(env[0][1], 1, "clienteId");
    assert.strictEqual(env[0][2], "99", "mlUserId");
    assert.ok(env[0][3] && Buffer.isBuffer(env[0][3].buffer), "jpg normalizado");
    assert.ok(/^rascunho-7-\d+\.jpg$/.test(env[0][4]), `nome do arquivo: ${env[0][4]}`);
    const ctx = eventos.find((e) => e[0] === "contexto");
    assert.strictEqual(ctx[1].clienteId, 1);
    assert.strictEqual(ctx[1].clienteContaId, 5);
    assert.strictEqual(ctx[1].requireUsableGrant, true);
    assert.strictEqual(escritas, 0, "nenhuma escrita no rascunho");
    console.log("ok — upload de foto pelo rascunho devolve { id, url } sem gravar");
  }

  // 2) Sem arquivo → 400 SEM_ARQUIVO.
  {
    eventos.length = 0;
    const res = resFake();
    await ctrl.enviarFoto(reqFoto({ file: undefined }), res);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.corpo.ok, false);
    assert.strictEqual(res.corpo.codigo, "SEM_ARQUIVO");
    assert.strictEqual(res.corpo.motivo, 'Envie uma imagem no campo "file".');
    assert.ok(!eventos.some((e) => e[0] === "normalizar" || e[0] === "enviar"));
    console.log("ok — sem arquivo: 400 SEM_ARQUIVO");
  }

  // 3) normalizarParaJpg lança { codigo:"FORMATO_INVALIDO", statusCode:400 } → 400 ARQUIVO_INVALIDO.
  {
    const motivoOriginal = "O conteúdo do arquivo não é uma imagem PNG, JPG ou WebP válida.";
    normalizarImpl = async () => {
      const err = new Error(motivoOriginal);
      err.codigo = "FORMATO_INVALIDO";
      err.statusCode = 400;
      throw err;
    };
    const res = resFake();
    await ctrl.enviarFoto(reqFoto(), res);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.corpo.ok, false);
    assert.strictEqual(res.corpo.codigo, "ARQUIVO_INVALIDO");
    assert.strictEqual(res.corpo.motivo, "Envie uma imagem JPG, PNG ou WebP.");
    assert.strictEqual(res.corpo.detalhe, motivoOriginal);
    console.log("ok — imagem inválida: 400 ARQUIVO_INVALIDO com detalhe original");
  }

  // 4) normalizarParaJpg lança { statusCode:413 } → 400 ARQUIVO_GRANDE; SHARP_INDISPONIVEL → 503.
  {
    normalizarImpl = async () => {
      const err = new Error("Imagem muito grande. O limite é de 10 MB.");
      err.codigo = "ARQUIVO_GRANDE";
      err.statusCode = 413;
      throw err;
    };
    let res = resFake();
    await ctrl.enviarFoto(reqFoto(), res);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.corpo.codigo, "ARQUIVO_GRANDE");
    assert.strictEqual(res.corpo.motivo, "Imagem muito grande. O limite é de 10 MB.");

    normalizarImpl = async () => {
      const err = new Error("O processamento de imagens não está disponível neste servidor.");
      err.codigo = "SHARP_INDISPONIVEL";
      err.statusCode = 503;
      throw err;
    };
    res = resFake();
    await ctrl.enviarFoto(reqFoto(), res);
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.corpo.codigo, "SHARP_INDISPONIVEL");
    console.log("ok — arquivo grande: 400 ARQUIVO_GRANDE; Sharp ausente: 503");
  }

  // 5) Rascunho de outro cliente → 404 e enviarArquivo NÃO chamado; null → 404.
  {
    eventos.length = 0;
    normalizarImpl = async (file) => { eventos.push(["normalizar", file]); return { buffer: Buffer.from("jpg") }; };
    enviarImpl = async (...args) => { eventos.push(["enviar", ...args]); return { ok: true, pictureId: "X", url: null }; };
    let res = resFake();
    await ctrl.enviarFoto(reqFoto({ query: { clienteSlug: "loja-b", clienteContaId: "5" } }), res);
    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(res.corpo.ok, false);
    assert.ok(!eventos.some((e) => e[0] === "enviar"), "não chama o ML");
    assert.ok(!eventos.some((e) => e[0] === "normalizar"), "nem normaliza");

    res = resFake();
    await ctrl.enviarFoto(reqFoto({ params: { id: "404" } }), res);
    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(res.corpo.ok, false);
    assert.strictEqual(escritas, 0);
    console.log("ok — rascunho de outro cliente/inexistente: 404 sem tocar no ML");
  }

  // 6) ML recusa o upload → 502 com código/motivo (default quando ausentes).
  //    Sem conta ML → 400 NO_TOKEN.
  {
    normalizarImpl = async () => ({ buffer: Buffer.from("jpg") });
    enviarImpl = async () => ({ ok: false, codigo: "ML_UPLOAD_FALHOU", motivo: "O Mercado Livre recusou a imagem." });
    let res = resFake();
    await ctrl.enviarFoto(reqFoto(), res);
    assert.strictEqual(res.statusCode, 502);
    assert.strictEqual(res.corpo.ok, false);
    assert.strictEqual(res.corpo.codigo, "ML_UPLOAD_FALHOU");

    enviarImpl = async () => ({ ok: false });
    res = resFake();
    await ctrl.enviarFoto(reqFoto(), res);
    assert.strictEqual(res.statusCode, 502);
    assert.strictEqual(res.corpo.codigo, "ML_UPLOAD_FALHOU");
    assert.strictEqual(res.corpo.motivo, "O Mercado Livre recusou a imagem.");

    contextoImpl = async () => ({ mlUserId: null });
    res = resFake();
    await ctrl.enviarFoto(reqFoto(), res);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.corpo.codigo, "NO_TOKEN");
    console.log("ok — falha do ML: 502; conta sem ML: 400 NO_TOKEN");
  }

  // 7) tratarErroUpload (erros do multer no contrato 400).
  {
    let nextChamado = false;
    let res = resFake();
    ctrl.tratarErroUpload({ code: "LIMIT_FILE_SIZE" }, {}, res, () => { nextChamado = true; });
    assert.strictEqual(nextChamado, false);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.corpo.ok, false);
    assert.strictEqual(res.corpo.codigo, "ARQUIVO_GRANDE");
    assert.strictEqual(res.corpo.motivo, "Imagem muito grande. O limite é de 10 MB.");

    res = resFake();
    ctrl.tratarErroUpload({ code: "LIMIT_UNEXPECTED_FILE" }, {}, res, () => {});
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.corpo.codigo, "ARQUIVO_INVALIDO");
    assert.strictEqual(res.corpo.motivo, 'Envie um arquivo por vez no campo "file".');

    res = resFake();
    ctrl.tratarErroUpload({ code: "LIMIT_FILE_COUNT" }, {}, res, () => {});
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.corpo.codigo, "ARQUIVO_INVALIDO");

    let semErroNext = false;
    ctrl.tratarErroUpload(null, {}, resFake(), () => { semErroNext = true; });
    assert.strictEqual(semErroNext, true, "sem erro segue para o controller");

    const outro = new Error("outro erro");
    let repassado = null;
    ctrl.tratarErroUpload(outro, {}, resFake(), (e) => { repassado = e; });
    assert.strictEqual(repassado, outro);
    console.log("ok — tratarErroUpload: 400 ARQUIVO_GRANDE/ARQUIVO_INVALIDO e repassa o resto");
  }

  // 8) enviarArquivo REAL (meliImagensService) com mlFetch falso: url = secure_url
  //    da variação cujo size == max_size.
  {
    mlChamadas.length = 0;
    mlRespostaUpload = {
      ok: true,
      status: 200,
      data: {
        id: "PIC1",
        max_size: "1200x1200",
        variations: [
          { size: "500x500", secure_url: "https://a" },
          { size: "1200x1200", secure_url: "https://b" },
        ],
      },
    };
    const r = await imagensReal.enviarArquivo(1, "99", { buffer: Buffer.from("jpg") }, "rascunho-7-1.jpg");
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.pictureId, "PIC1");
    assert.strictEqual(r.url, "https://b");
    assert.strictEqual(mlChamadas.length, 1);
    assert.strictEqual(mlChamadas[0].path, "/pictures/items/upload");
    assert.strictEqual(mlChamadas[0].metodo, "POST");
    assert.strictEqual(mlChamadas[0].mlUserId, "99");
    console.log("ok — enviarArquivo real devolve url da variação max_size");
  }

  console.log("\nTodos os testes de meliRascunhosFotos passaram.");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
