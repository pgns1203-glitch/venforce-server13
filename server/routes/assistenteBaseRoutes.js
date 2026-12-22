// server/routes/assistenteBaseRoutes.js
// Rota isolada do Assistente de Base. Multer próprio, sem dependência do index.js.

const express = require("express");
const multer  = require("multer");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { previewAssistenteBaseController } = require("../controllers/assistenteBaseController");

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

// POST /bases/assistente/preview
router.post("/preview", authMiddleware, upload.single("arquivo"), previewAssistenteBaseController);

const pool = require("../config/database");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");
const { requireBaseNaCarteira } = require("../middlewares/carteiraMiddleware");
const { fonteDaBase, normalizarFonte, lerFonte } = require("../services/bases/fonteSheets");

const acesso = [authMiddleware, requireAutomacoesAccess, requireBaseNaCarteira("baseId", { bySlug: true })];
async function sheets(req, res) {
  res.set("Cache-Control", "no-store");
  try {
    const { rows } = await pool.query(
      "SELECT id, slug, marketplace FROM bases WHERE slug = $1 AND ativo = true", [req.params.baseId]);
    if (!rows.length) return res.status(404).json({ erro: "Base indisponível." });
    const base = rows[0];
    const fonte = fonteDaBase(base);
    const disponivel = !!(fonte && process.env.BASES_SHEETS_CREDENCIAIS);
    if (req.method === "GET") return res.json({ disponivel });
    if (!disponivel) return res.status(404).json({ erro: "Fonte não configurada." });
    const valores = await lerFonte(fonte);
    const custos = await pool.query(
      "SELECT produto_id, id_model, sku_id, sku FROM custos WHERE base_id = $1", [base.id]);
    return res.json(normalizarFonte(valores, fonte, custos.rows));
  } catch (err) {
    return res.status(err.fonteInvalida ? 422 : 502).json({
      erro: err.fonteInvalida ? err.message : "Não foi possível consultar a planilha. Verifique o acesso e a configuração.",
    });
  }
}
router.get("/sheets/:baseId", ...acesso, sheets);
router.post("/sheets/:baseId", ...acesso, sheets);

module.exports = router;
