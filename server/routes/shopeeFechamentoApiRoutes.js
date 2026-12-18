// Montado em server/index.js: app.use("/financeiro", shopeeFechamentoApiRoutes).
// Guardas, nesta ordem:
//   1. auth;
//   2. quem: admin sempre; gestor (role user/membro) com
//      SHOPEE_FECHAMENTO_API_GESTORES=true. Flag desligada = admin-only;
//   3. requireAutomacoesAccess (mesmo gate de role do Financeiro);
//   4. carteira ESTRITA: o cliente da URL precisa estar nos Squads ativos do
//      usuário MESMO com o enforcement global desligado / rollout gate
//      bloqueado (antes o gestor ficava de fora com 403
//      FECHAMENTO_API_CARTEIRA_DESLIGADA). Nada global muda: só estas rotas;
//   5. no serviço: a Conta é do cliente, é Shopee, está ativa e está na
//      allowlist SHOPEE_FECHAMENTO_API_CONTAS (lista de ids, ou "*" exato = todas).
const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");
const { requireClienteNaCarteira } = require("../middlewares/carteiraMiddleware");
const controllerPadrao = require("../controllers/shopeeFechamentoApiController");
const composicaoPadrao = require("../controllers/shopeeComposicaoController");

function gestoresLiberados(env = process.env) {
  return String(env.SHOPEE_FECHAMENTO_API_GESTORES || "").trim().toLowerCase() === "true";
}

// Substitui o requireAdmin puro: o gestor só passa com a flag ligada, e mesmo
// assim continua sujeito à carteira (próxima guarda) e à allowlist (serviço).
function requireAcessoFechamentoShopeeApi(req, res, next, { env = process.env } = {}) {
  const role = String((req.user && req.user.role) || "").toLowerCase();
  if (role === "admin") return next();
  // O escopo do gestor é a carteira ESTRITA (guarda 4), não o enforcement global.
  if (gestoresLiberados(env) && (role === "user" || role === "membro")) return next();
  return res.status(403).json({
    ok: false,
    erro: "Fechamento Shopee via API em homologação: restrito a administradores.",
    code: "FECHAMENTO_API_SO_ADMIN",
  });
}

// `autenticar`, `carteira` e `controller` só são trocados em teste.
function criarRouter({ env = process.env, autenticar = authMiddleware, carteira = requireClienteNaCarteira("cliente", { estrita: true }), controller = controllerPadrao, composicao = composicaoPadrao } = {}) {
  const router = express.Router();
  const guardas = [
    autenticar,
    function acessoFechamentoShopeeApi(req, res, next) { return requireAcessoFechamentoShopeeApi(req, res, next, { env }); },
    requireAutomacoesAccess,
    carteira,
  ];
  router.get("/:cliente/shopee/fechamento-api/status", ...guardas, controller.status);
  // Ads automático: leitura do histórico diário gravado + coleta incremental (só leitura na Shopee).
  router.get("/:cliente/shopee/fechamento-api/ads", ...guardas, controller.ads);
  router.post("/:cliente/shopee/fechamento-api/salvar", express.json({ limit: "64kb" }), ...guardas, controller.salvar);
  router.get("/:cliente/shopee/fechamento-api/calculos/:calculoId", ...guardas, controller.calculo);
  router.get("/:cliente/shopee/fechamento-api/versoes/comparar", ...guardas, controller.compararVersoes);
  router.get("/:cliente/shopee/fechamento-api/versoes", ...guardas, controller.versoes);
  // Custos na base oficial vinculada à Conta (mesma base do fechamento).
  router.post("/:cliente/shopee/fechamento-api/custos/consultar", express.json({ limit: "512kb" }), ...guardas, controller.consultarCustos);
  router.post("/:cliente/shopee/fechamento-api/custos/aplicar", express.json({ limit: "256kb" }), ...guardas, controller.aplicarCustos);
  // Cenários (E3/E6): sobre uma versão salva; nada grava na versão, na base ou na Shopee.
  router.post("/:cliente/shopee/fechamento-api/cenarios/simular", express.json({ limit: "512kb" }), ...guardas, controller.simularCenario);
  router.get("/:cliente/shopee/fechamento-api/cenarios", ...guardas, controller.listarCenarios);
  router.post("/:cliente/shopee/fechamento-api/cenarios", express.json({ limit: "512kb" }), ...guardas, controller.salvarCenario);
  router.get("/:cliente/shopee/fechamento-api/cenarios/:cenarioId", ...guardas, controller.abrirCenario);
  router.patch("/:cliente/shopee/fechamento-api/cenarios/:cenarioId", express.json({ limit: "16kb" }), ...guardas, controller.atualizarCenario);
  // Preços (E5): simulação apenas — nunca altera preço na Shopee.
  router.post("/:cliente/shopee/fechamento-api/precos/simular", express.json({ limit: "512kb" }), ...guardas, controller.simularPrecos);
  router.get("/:cliente/shopee/fechamento-api/precos/validacao", ...guardas, controller.validarPrecos);
  // Composição por produto e pedido: só leitura (POST porque o corpo leva a origem e os filtros).
  for (const acao of ["ficha", "pedidos", "produto", "populacoes", "verificacoes", "comparar", "conferir"]) {
    router.post(`/:cliente/shopee/fechamento-api/composicao/${acao}`, express.json({ limit: "64kb" }), ...guardas, composicao[acao]);
  }
  router.post("/:cliente/shopee/fechamento-api", express.json({ limit: "64kb" }), ...guardas, controller.gerar);
  return router;
}

module.exports = criarRouter();
module.exports.criarRouter = criarRouter;
module.exports.requireAcessoFechamentoShopeeApi = requireAcessoFechamentoShopeeApi;
module.exports.gestoresLiberados = gestoresLiberados;
