// server/routes/financeiroBibliotecaRoutes.js
//
// Biblioteca Financeira — documentos salvos de um cliente (todos os
// marketplaces) e a organização deles. Mesmos portões da leitura de entregas
// e contas do Financeiro: autenticado, acesso às automações e cliente NA
// CARTEIRA do usuário (403 fora dela). O cliente vem SEMPRE do guard da
// carteira (req.clienteAutorizado), nunca do corpo da requisição.
//
//   GET   /financeiro/biblioteca/:cliente                  documentos + pastas + organização
//   POST  /financeiro/biblioteca/:cliente/pastas           { nome, paiId? }
//   PATCH /financeiro/biblioteca/:cliente/pastas/:pastaId  { nome?, paiId?, arquivada? }
//   PUT   /financeiro/biblioteca/:cliente/itens            { tipo, id, pastaId?, arquivado? }

const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");
const { requireClienteNaCarteira } = require("../middlewares/carteiraMiddleware");
const service = require("../services/financeiro/bibliotecaFinanceiraService");

const router = express.Router();
const guard = [authMiddleware, requireAutomacoesAccess, requireClienteNaCarteira("cliente")];

function responder(res, err) {
  const status = Number(err?.statusCode || err?.status);
  if (Number.isFinite(status) && status >= 400 && status < 500) {
    return res.status(status).json({ ok: false, erro: err.message, code: err.codigo || err.code || null });
  }
  console.error("[financeiro-biblioteca]", err?.message);
  return res.status(500).json({ ok: false, erro: "Erro interno do servidor" });
}

function clienteAutorizado(req) {
  const id = req.clienteAutorizado?.id;
  if (!id) {
    const err = new Error("Cliente não autorizado.");
    err.statusCode = 403;
    err.codigo = "CLIENTE_FORA_DA_CARTEIRA";
    throw err;
  }
  return id;
}

router.get("/financeiro/biblioteca/:cliente", ...guard, async (req, res) => {
  try {
    return res.json(await service.listarBiblioteca({ clienteId: clienteAutorizado(req) }));
  } catch (err) {
    return responder(res, err);
  }
});

router.post("/financeiro/biblioteca/:cliente/pastas", ...guard, async (req, res) => {
  try {
    const r = await service.criarPasta({ clienteId: clienteAutorizado(req), nome: req.body?.nome, paiId: req.body?.paiId ?? null, userId: req.user?.id ?? null });
    return res.status(201).json(r);
  } catch (err) {
    return responder(res, err);
  }
});

router.patch("/financeiro/biblioteca/:cliente/pastas/:pastaId", ...guard, async (req, res) => {
  try {
    const b = req.body || {};
    const r = await service.atualizarPasta({
      clienteId: clienteAutorizado(req),
      pastaId: req.params.pastaId,
      nome: b.nome,
      paiId: Object.prototype.hasOwnProperty.call(b, "paiId") ? b.paiId : undefined,
      arquivada: b.arquivada,
      userId: req.user?.id ?? null,
    });
    return res.json(r);
  } catch (err) {
    return responder(res, err);
  }
});

router.put("/financeiro/biblioteca/:cliente/itens", ...guard, async (req, res) => {
  try {
    const b = req.body || {};
    const r = await service.organizarItem({
      clienteId: clienteAutorizado(req),
      tipo: b.tipo,
      itemId: b.id,
      pastaId: Object.prototype.hasOwnProperty.call(b, "pastaId") ? b.pastaId : undefined,
      arquivado: b.arquivado,
      userId: req.user?.id ?? null,
    });
    return res.json(r);
  } catch (err) {
    return responder(res, err);
  }
});

module.exports = router;
