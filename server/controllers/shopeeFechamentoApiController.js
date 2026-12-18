// Fechamento financeiro Shopee via API (MVP). Controller fino sobre
// services/shopee/fechamento/fechamentoShopeeApiService.js.
// Não aceita snapshot nem números vindos do cliente: os números só saem da
// Shopee (extração gravada) + base de custos, calculados no servidor.
const {
  obterStatusFechamentoShopeeApi,
  gerarFechamentoShopeeApi,
  salvarFechamentoShopeeApi,
  obterCalculoShopeeApi,
  listarVersoesShopeeApi,
  compararVersoesShopeeApi,
} = require("../services/shopee/fechamento/fechamentoShopeeApiService");
const { consultarCustosShopee, aplicarCustosShopee } = require("../services/shopee/fechamento/custosFechamentoShopeeService");
const { extrairIp, dadosUsuarioDeReq } = require("../services/activityLogService");
const cenarios = require("../services/shopee/fechamento/cenariosShopeeService");
const { obterAdsShopee } = require("../services/shopee/ads/shopeeAdsService");

function responderErro(res, err) {
  const status = Number.isFinite(Number(err && err.statusCode)) && Number(err.statusCode) >= 400 ? Number(err.statusCode) : 500;
  if (status >= 500) console.error("[shopee-fechamento-api]", err && err.code, err && err.message);
  // Erro de entregas (409 ENTREGA_JA_EXISTE etc.) já vem com o envelope
  // próprio (`entregaId`, `publicado`): repassado igual, para a mesa oferecer
  // "substituir" exatamente como no Mercado Livre.
  if (err && err.payload && typeof err.payload === "object") {
    return res.status(status).json({ ...err.payload, ok: false, error: err.payload.erro || err.message });
  }
  const payload = { ok: false, error: (err && err.message) || "Erro interno." };
  if (err && err.code) payload.code = err.code;
  if (err && err.detalhe) payload.detalhe = err.detalhe;
  return res.status(status).json(payload);
}

function paramsPeriodo(src) {
  return { periodoRaw: src.periodo, deRaw: src.de, ateRaw: src.ate };
}

// GET /financeiro/:cliente/shopee/fechamento-api/status?conta=&periodo=YYYY-MM|ultimos30[&de=&ate=]
async function status(req, res) {
  try {
    const dados = await obterStatusFechamentoShopeeApi({
      clienteSlugRaw: req.params.cliente,
      clienteContaIdRaw: req.query.conta,
      ...paramsPeriodo(req.query || {}),
    });
    return res.json({ ok: true, ...dados });
  } catch (err) {
    return responderErro(res, err);
  }
}

// GET /financeiro/:cliente/shopee/fechamento-api/ads?conta=&periodo=YYYY-MM[&atualizar=1]
// Investimento consumido em Shopee Ads (histórico diário gravado + coleta incremental).
async function ads(req, res) {
  try {
    const q = req.query || {};
    const dados = await obterAdsShopee({
      clienteSlugRaw: req.params.cliente,
      clienteContaIdRaw: q.conta,
      periodoRaw: q.periodo,
      atualizar: q.atualizar === "1" || q.atualizar === "true",
    });
    res.set("Cache-Control", "no-store");
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// POST /financeiro/:cliente/shopee/fechamento-api[?formato=json|xlsx|snapshot]
// { clienteContaId, periodo | de+ate, ads?, venforce?, affiliates?, fullCost?, amostra? }
// xlsx/snapshot: download autenticado direto na resposta — nada fica no disco
// (efêmero) do Render e não existe link público.
async function gerar(req, res) {
  try {
    const body = req.body || {};
    const formato = String((req.query && req.query.formato) || "json").toLowerCase();
    if (!["json", "xlsx", "snapshot"].includes(formato)) {
      return res.status(400).json({ ok: false, error: "formato: json, xlsx ou snapshot.", code: "FORMATO_INVALIDO" });
    }
    const dados = await gerarFechamentoShopeeApi({
      clienteSlugRaw: req.params.cliente,
      clienteContaIdRaw: body.clienteContaId,
      ...paramsPeriodo(body),
      ajustesRaw: body,
      origem: body.origem,
      extracaoIdRaw: body.extracaoId,
      userId: req.user && req.user.id,
      incluirExcel: formato !== "snapshot" && body.excel !== false,
      resultadoSha256EsperadoRaw: body.resultadoSha256Esperado,
      incluirSnapshot: formato === "snapshot",
      limitePedidos: Number(body.amostra) > 0 ? Math.min(Number(body.amostra), 50) : null,
    });
    const nome = String(dados.excelFileName || "fechamento-shopee-api.xlsx").replace(/[^A-Za-z0-9_.-]/g, "_");
    res.set("Cache-Control", "no-store");
    if (formato === "xlsx") {
      res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.set("Content-Disposition", `attachment; filename="${nome}"`);
      return res.send(Buffer.from(dados.excelBase64, "base64"));
    }
    if (formato === "snapshot") {
      res.set("Content-Disposition", `attachment; filename="${nome.replace(/\.xlsx$/, "")}-snapshot.json"`);
      return res.json(dados.snapshot);
    }
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// POST /financeiro/:cliente/shopee/fechamento-api/salvar
// { clienteContaId, periodo, extracaoId, resultadoSha256, ads?, venforce?, affiliates?, fullCost?, substituir? }
async function salvar(req, res) {
  try {
    const body = req.body || {};
    const dados = await salvarFechamentoShopeeApi({
      clienteSlugRaw: req.params.cliente,
      clienteContaIdRaw: body.clienteContaId,
      periodoRaw: body.periodo,
      extracaoIdRaw: body.extracaoId,
      resultadoSha256Raw: body.resultadoSha256,
      ajustesRaw: body,
      substituir: body.substituir === true,
      confirmarSubstituicaoLegado: body.confirmarSubstituicaoLegado === true,
      calculoOrigemIdRaw: body.calculoOrigemId,
      restaurarCalculoIdRaw: body.restaurarCalculoId ?? null,
      userId: req.user && req.user.id,
    });
    return res.status(201).json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// GET /financeiro/:cliente/shopee/fechamento-api/calculos/:calculoId?conta=&periodo=[&formato=xlsx]
async function calculo(req, res) {
  try {
    const q = req.query || {};
    const formato = String(q.formato || "json").toLowerCase();
    if (!["json", "xlsx"].includes(formato)) {
      return res.status(400).json({ ok: false, error: "formato: json ou xlsx.", code: "FORMATO_INVALIDO" });
    }
    const dados = await obterCalculoShopeeApi({
      clienteSlugRaw: req.params.cliente,
      clienteContaIdRaw: q.conta,
      periodoRaw: q.periodo,
      calculoIdRaw: req.params.calculoId,
      visaoFinanceiraRaw: q.visaoFinanceira,
      resultadoSha256EsperadoRaw: q.resultadoSha256Esperado,
      incluirExcel: formato === "xlsx" || q.excel === "1",
    });
    res.set("Cache-Control", "no-store");
    if (formato === "xlsx") {
      const nome = String(dados.excelFileName || "fechamento-shopee-api.xlsx").replace(/[^A-Za-z0-9_.-]/g, "_");
      res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.set("Content-Disposition", `attachment; filename="${nome}"`);
      return res.send(Buffer.from(dados.excelBase64, "base64"));
    }
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// GET /financeiro/:cliente/shopee/fechamento-api/versoes?conta=&periodo=YYYY-MM
async function versoes(req, res) {
  try {
    const q = req.query || {};
    const dados = await listarVersoesShopeeApi({ clienteSlugRaw: req.params.cliente, clienteContaIdRaw: q.conta, periodoRaw: q.periodo });
    res.set("Cache-Control", "no-store");
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// GET /financeiro/:cliente/shopee/fechamento-api/versoes/comparar?conta=&periodo=&de=&para=
async function compararVersoes(req, res) {
  try {
    const q = req.query || {};
    const dados = await compararVersoesShopeeApi({
      clienteSlugRaw: req.params.cliente, clienteContaIdRaw: q.conta, periodoRaw: q.periodo, deRaw: q.de, paraRaw: q.para,
    });
    res.set("Cache-Control", "no-store");
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// POST /financeiro/:cliente/shopee/fechamento-api/custos/consultar
// { clienteContaId, periodo, itens: [{ item, model }] } → base, contas que a usam, custo atual
async function consultarCustos(req, res) {
  try {
    const body = req.body || {};
    const dados = await consultarCustosShopee({ clienteSlugRaw: req.params.cliente, clienteContaIdRaw: body.clienteContaId, periodoRaw: body.periodo, itens: body.itens, user: req.user });
    res.set("Cache-Control", "no-store");
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// POST /financeiro/:cliente/shopee/fechamento-api/custos/aplicar
// { clienteContaId, periodo, itens: [{ item, model, custo, custoAnterior }] } → grava na base oficial (transação)
async function aplicarCustos(req, res) {
  try {
    const body = req.body || {};
    const dados = await aplicarCustosShopee({
      clienteSlugRaw: req.params.cliente,
      clienteContaIdRaw: body.clienteContaId,
      periodoRaw: body.periodo,
      itens: body.itens,
      user: req.user,
      usuario: dadosUsuarioDeReq(req),
      ip: extrairIp(req),
    });
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// ── Cenários (E3/E6) ─────────────────────────────────────────────────────────
// POST .../cenarios/simular { clienteContaId, periodo, calculoId, parametros } — não grava nada
async function simularCenario(req, res) {
  try {
    const b = req.body || {};
    const dados = await cenarios.simularCenarioShopee({ clienteSlugRaw: req.params.cliente, clienteContaIdRaw: b.clienteContaId, periodoRaw: b.periodo, calculoIdRaw: b.calculoId, parametros: b.parametros });
    res.set("Cache-Control", "no-store");
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// POST .../cenarios { clienteContaId, periodo, calculoId, parametros, nome, resultadoSha256 }
async function salvarCenario(req, res) {
  try {
    const b = req.body || {};
    const dados = await cenarios.salvarCenarioShopee({
      clienteSlugRaw: req.params.cliente, clienteContaIdRaw: b.clienteContaId, periodoRaw: b.periodo, calculoIdRaw: b.calculoId,
      parametros: b.parametros, nomeRaw: b.nome, resultadoSha256Raw: b.resultadoSha256, tipoRaw: b.tipo, userId: req.user && req.user.id,
    });
    return res.status(201).json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// ── Preços (E5) ──────────────────────────────────────────────────────────────
// POST .../precos/simular { clienteContaId, periodo, calculoId, parametros: { regras } } — nunca altera preço real
async function simularPrecos(req, res) {
  try {
    const b = req.body || {};
    const dados = await cenarios.simularPrecosShopee({ clienteSlugRaw: req.params.cliente, clienteContaIdRaw: b.clienteContaId, periodoRaw: b.periodo, calculoIdRaw: b.calculoId, parametros: b.parametros });
    res.set("Cache-Control", "no-store");
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// GET .../precos/validacao?conta=&periodo= — taxa efetiva por produto nas versões salvas
async function validarPrecos(req, res) {
  try {
    const q = req.query || {};
    const dados = await cenarios.validarTaxasPrecosShopee({ clienteSlugRaw: req.params.cliente, clienteContaIdRaw: q.conta, periodoRaw: q.periodo });
    res.set("Cache-Control", "no-store");
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// GET .../cenarios?conta=&periodo=[&arquivados=1][&tipo=fechamento|precos]
async function listarCenarios(req, res) {
  try {
    const q = req.query || {};
    const dados = await cenarios.listarCenariosShopee({ clienteSlugRaw: req.params.cliente, clienteContaIdRaw: q.conta, periodoRaw: q.periodo, incluirArquivados: q.arquivados === "1", tipoRaw: q.tipo });
    res.set("Cache-Control", "no-store");
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// GET .../cenarios/:cenarioId?conta=&periodo=
async function abrirCenario(req, res) {
  try {
    const q = req.query || {};
    const dados = await cenarios.abrirCenarioShopee({ clienteSlugRaw: req.params.cliente, clienteContaIdRaw: q.conta, periodoRaw: q.periodo, cenarioIdRaw: req.params.cenarioId });
    res.set("Cache-Control", "no-store");
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

// PATCH .../cenarios/:cenarioId { clienteContaId, periodo, nome?, arquivado? }
async function atualizarCenario(req, res) {
  try {
    const b = req.body || {};
    const dados = await cenarios.atualizarCenarioShopee({
      clienteSlugRaw: req.params.cliente, clienteContaIdRaw: b.clienteContaId, periodoRaw: b.periodo, cenarioIdRaw: req.params.cenarioId,
      nomeRaw: b.nome, arquivado: b.arquivado, userId: req.user && req.user.id,
    });
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

module.exports = {
  responderErro,
  status, ads, gerar, salvar, calculo, versoes, compararVersoes, consultarCustos, aplicarCustos,
  simularCenario, salvarCenario, listarCenarios, abrirCenario, atualizarCenario, simularPrecos, validarPrecos,
};
