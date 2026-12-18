// server/controllers/feedbackController.js
// Área de Feedback do Portal — ver services/feedback/feedbackService.js.
const service = require("../services/feedback/feedbackService");

function responderErro(res, err) {
  const status = err && err.statusCode ? err.statusCode : 500;
  if (status >= 500) {
    console.error("[feedback]", err);
    return res.status(status).json({ ok: false, erro: "Não foi possível concluir a operação." });
  }
  const corpo = { ok: false, erro: err.message, code: err.code };
  if (err.campo) corpo.campo = err.campo;
  return res.status(status).json(corpo);
}

async function criar(req, res) {
  try {
    const resultado = await service.criarEnvio({
      usuarioId: req.user.id,
      campos: req.body || {},
      arquivos: req.files || [],
      userAgent: req.headers["user-agent"] || null,
    });
    return res.status(201).json({ ok: true, id: resultado.id });
  } catch (err) {
    return responderErro(res, err);
  }
}

async function meus(req, res) {
  try {
    const dados = await service.listarMeus(req.user.id, req.query || {});
    return res.json({
      ok: true,
      total: dados.total,
      limit: dados.limit,
      offset: dados.offset,
      itens: dados.itens,
    });
  } catch (err) {
    return responderErro(res, err);
  }
}

async function anexo(req, res) {
  try {
    const dados = await service.obterAnexo(req.params.id, req.user);
    const bytes = Buffer.isBuffer(dados.bytes) ? dados.bytes : Buffer.from(dados.bytes || []);
    const extensao = dados.mime === "image/png" ? "png" : dados.mime === "image/jpeg" ? "jpg" : "webp";
    res.set({
      "Content-Type": dados.mime,
      "Content-Length": String(bytes.length),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=300",
      "Content-Disposition": `inline; filename="feedback-${dados.id}.${extensao}"`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
    return res.end(bytes);
  } catch (err) {
    return responderErro(res, err);
  }
}

async function listar(req, res) {
  try {
    const dados = await service.listarTodos(req.query || {});
    return res.json({
      ok: true,
      total: dados.total,
      limit: dados.limit,
      offset: dados.offset,
      itens: dados.itens,
    });
  } catch (err) {
    return responderErro(res, err);
  }
}

async function atualizar(req, res) {
  try {
    const envio = await service.atualizarEnvio(req.params.id, req.body || {});
    return res.json({ ok: true, envio });
  } catch (err) {
    return responderErro(res, err);
  }
}

module.exports = { criar, meus, anexo, listar, atualizar };
