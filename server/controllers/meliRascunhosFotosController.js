// server/controllers/meliRascunhosFotosController.js
// -----------------------------------------------------------------------------
// Upload de foto de um rascunho da tela de upagem de anúncios ML.
//
// POST /anuncios-meli/criacao/rascunhos/:id/fotos?clienteSlug&clienteContaId
// (multipart, campo "file", 1 arquivo). O multer (memoryStorage) já rodou:
// normaliza o arquivo para JPG, sobe ao CDN do ML (POST /pictures/items/upload)
// e devolve { ok:true, picture:{ id, url } }. NÃO grava nada no rascunho nem no
// banco: a tela adiciona a foto e o autosave do rascunho salva.
// -----------------------------------------------------------------------------

const anunciosService = require("../services/meliAnuncios/meliAnunciosService");
const rascunhos = require("../services/meliAnuncios/meliRascunhosService");
const imagens = require("../services/meliAnuncios/meliImagensService");

function extrairClienteContaId(valor) {
  return /^\d+$/.test(String(valor || "")) ? Number(valor) : null;
}

// O guard de carteira roda ANTES do multer e só enxerga a query — por isso o
// clienteSlug desta rota vem exclusivamente dela (nunca do body multipart).
function clienteSlugDaQuery(req) {
  const q = req.query && String(req.query.clienteSlug ?? "").trim();
  return q || null;
}

function contaDe(req) {
  const bruto = (req.body && req.body.clienteContaId) ?? (req.query && req.query.clienteContaId);
  return extrairClienteContaId(bruto);
}

async function mlUserIdDa(cliente, clienteContaId) {
  const contexto = await anunciosService.resolverContextoConta({
    clienteId: cliente.id, clienteContaId, requireUsableGrant: true,
  });
  return contexto && contexto.mlUserId ? String(contexto.mlUserId) : null;
}

function respostaErro(res, status, codigo, motivo, extra) {
  return res.status(status).json({ ok: false, codigo, motivo, ...(extra || {}) });
}

async function enviarFoto(req, res) {
  try {
    const slug = clienteSlugDaQuery(req);
    const cliente = slug ? await anunciosService.resolverCliente(slug) : null;
    if (!cliente) {
      return respostaErro(res, 404, "CLIENTE_NAO_ENCONTRADO", "Cliente não encontrado.");
    }

    let rascunho;
    try {
      rascunho = await rascunhos.lerRascunho({ id: req.params.id, clienteId: cliente.id });
    } catch (err) {
      if (err && (err.statusCode === 404 || /não encontrado/i.test(String(err.message || "")))) {
        return respostaErro(res, 404, err.codigo || "RASCUNHO_NAO_ENCONTRADO", err.message || "Rascunho não encontrado.");
      }
      throw err;
    }
    if (!rascunho) {
      return respostaErro(res, 404, "RASCUNHO_NAO_ENCONTRADO", "Rascunho não encontrado.");
    }

    if (!req.file) {
      return respostaErro(res, 400, "SEM_ARQUIVO", 'Envie uma imagem no campo "file".');
    }

    let jpg;
    try {
      jpg = await imagens.normalizarParaJpg(req.file);
    } catch (err) {
      if (err && err.codigo === "SHARP_INDISPONIVEL") {
        return respostaErro(res, 503, "SHARP_INDISPONIVEL", err.message || "O processamento de imagens não está disponível neste servidor.");
      }
      if (err && (err.statusCode === 413 || err.codigo === "ARQUIVO_GRANDE" || err.codigo === "IMAGEM_EXCESSIVA")) {
        return respostaErro(res, 400, "ARQUIVO_GRANDE", "Imagem muito grande. O limite é de 10 MB.");
      }
      if (err && err.codigo) {
        return respostaErro(res, 400, "ARQUIVO_INVALIDO", "Envie uma imagem JPG, PNG ou WebP.", { detalhe: err.message });
      }
      throw err;
    }

    const clienteContaId = contaDe(req);
    const mlUserId = await mlUserIdDa(cliente, clienteContaId);
    if (!mlUserId) {
      return respostaErro(res, 400, "NO_TOKEN", "Cliente sem conta Mercado Livre conectada.");
    }

    const nome = `rascunho-${req.params.id}-${Date.now()}.jpg`;
    const r = await imagens.enviarArquivo(cliente.id, mlUserId, jpg, nome);
    if (!r || !r.ok) {
      return respostaErro(
        res, 502,
        (r && r.codigo) || "ML_UPLOAD_FALHOU",
        (r && r.motivo) || "O Mercado Livre recusou a imagem."
      );
    }

    return res.status(200).json({ ok: true, picture: { id: r.pictureId, url: r.url || null } });
  } catch (err) {
    if (err && err.code === "MULTIPLE_MARKETPLACE_ACCOUNTS") {
      return res.status(409).json({ ok: false, code: err.code, motivo: err.message, contas: err.contas });
    }
    if (err && err.statusCode && err.codigo) {
      return respostaErro(res, err.statusCode, err.codigo, err.message);
    }
    console.error("[anuncios-meli] rascunhos.enviarFoto:", err && err.message);
    return respostaErro(res, 500, "ERRO_INTERNO", "Erro interno ao enviar a foto do rascunho.");
  }
}

// Erros do multer no contrato da rota (400 codigo/motivo), em vez de 500.
function tratarErroUpload(err, req, res, next) {
  if (!err) return next();
  if (err.code === "LIMIT_FILE_SIZE") {
    return respostaErro(res, 400, "ARQUIVO_GRANDE", "Imagem muito grande. O limite é de 10 MB.");
  }
  if (err.code === "LIMIT_UNEXPECTED_FILE" || err.code === "LIMIT_FILE_COUNT") {
    return respostaErro(res, 400, "ARQUIVO_INVALIDO", 'Envie um arquivo por vez no campo "file".');
  }
  return next(err);
}

module.exports = {
  enviarFoto,
  tratarErroUpload,
};
