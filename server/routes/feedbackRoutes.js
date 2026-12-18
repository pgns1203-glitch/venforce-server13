// server/routes/feedbackRoutes.js
// Montado em server/index.js: app.use("/feedback", feedbackRoutes).
//
//   POST  /feedback              envia sugestão/bug/dúvida/outro (multipart, até 5 imagens)
//   GET   /feedback/meus         envios do próprio usuário
//   GET   /feedback/anexos/:id   bytes da imagem (dono do envio ou admin)
//   GET   /feedback              listagem admin (filtros status/tipo/q)
//   PATCH /feedback/:id          admin atualiza status/nota_admin
const express = require("express");
const multer = require("multer");
const { authMiddleware, requireAdmin } = require("../middlewares/authMiddleware");
const controller = require("../controllers/feedbackController");
const service = require("../services/feedback/feedbackService");

const router = express.Router();
const { LIMITES, CODES } = service;

router.use(authMiddleware);

// Limite por processo (não compartilhado entre workers/instâncias), em memória.
// Conta TODAS as chamadas na janela, inclusive inválidas, e roda ANTES do multer.
const enviosFeedback = new Map();
const JANELA_ENVIO_MS = 60 * 60 * 1000;
const MAX_ENVIOS_FEEDBACK = 10;
const MAX_CONTAS_LIMITER_FEEDBACK = 10000;

function limitarEnvios(req, res, next) {
  const agora = Date.now();
  for (const [id, entrada] of enviosFeedback) {
    if (entrada.expira <= agora) enviosFeedback.delete(id);
  }
  const id = String(req.user.id);
  let entrada = enviosFeedback.get(id);
  if (!entrada || entrada.expira <= agora) entrada = { quantidade: 0, expira: agora + JANELA_ENVIO_MS };
  if (entrada.quantidade >= MAX_ENVIOS_FEEDBACK) {
    enviosFeedback.set(id, entrada);
    res.set("Retry-After", String(Math.max(1, Math.ceil((entrada.expira - agora) / 1000))));
    return res.status(429).json({ ok: false, code: CODES.LIMITE_ENVIOS, erro: "Limite de envios atingido. Tente novamente mais tarde." });
  }
  if (!entrada.quantidade && !enviosFeedback.has(id) && enviosFeedback.size >= MAX_CONTAS_LIMITER_FEEDBACK) {
    const proximaVagaMs = Math.min(...Array.from(enviosFeedback.values(), (item) => item.expira - agora));
    res.set("Retry-After", String(Math.max(1, Math.ceil(proximaVagaMs / 1000))));
    return res.status(503).json({ ok: false, code: CODES.LIMITE_ENVIOS, erro: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
  }
  entrada.quantidade += 1;
  enviosFeedback.set(id, entrada);
  return next();
}

const uploadImagens = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: LIMITES.MAX_BYTES_IMAGEM,
    files: LIMITES.MAX_IMAGENS,
    fields: 10,
    fieldSize: 32 * 1024,
    parts: 15,
  },
}).array("imagens", LIMITES.MAX_IMAGENS);

function receberImagens(req, res, next) {
  uploadImagens(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({ ok: false, code: CODES.IMAGEM_INVALIDA, erro: "Cada imagem pode ter no máximo 2 MB." });
      }
      if (err.code === "LIMIT_FILE_COUNT") {
        return res.status(400).json({ ok: false, code: CODES.LIMITE_IMAGENS, erro: "Envie no máximo 5 imagens." });
      }
      if (err.code === "LIMIT_UNEXPECTED_FILE") {
        return res.status(400).json({ ok: false, code: CODES.IMAGEM_INVALIDA, erro: "Envie as imagens no campo \"imagens\"." });
      }
      const corpo = { ok: false, code: CODES.CAMPO_INVALIDO, erro: "Não foi possível ler o formulário enviado." };
      if (typeof err.field === "string" && err.field) corpo.campo = err.field;
      return res.status(400).json(corpo);
    }
    return res.status(400).json({ ok: false, code: CODES.CAMPO_INVALIDO, erro: "Não foi possível ler o formulário enviado." });
  });
}

router.post("/", limitarEnvios, receberImagens, controller.criar);
router.get("/meus", controller.meus);
router.get("/anexos/:id", controller.anexo);
router.get("/", requireAdmin, controller.listar);
router.patch("/:id", requireAdmin, controller.atualizar);

module.exports = router;
