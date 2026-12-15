// Cenários financeiros Shopee (E3 + E6): simular, salvar, reabrir, renomear,
// arquivar. Sempre sobre uma VERSÃO SALVA (cálculo imutável) da mesma Conta e
// competência — mesmo isolamento do fechamento (cliente pela carteira
// estrita na rota; conta do cliente, ativa, Shopee e liberada aqui).
//
// Nada aqui grava na versão, na entrega, na base de custos ou na Shopee.
const defaultPool = require("../../../config/database");
const repoFechamento = require("./fechamentoShopeeApiRepository");
const repoCenarios = require("./cenariosShopeeRepository");
const { resolverContexto, contaLiberada, reproduzirCalculoSalvo } = require("./fechamentoShopeeApiService");
const { simularPrecos, taxasPorMes } = require("./simuladorPrecosShopee");
const { resolverClientePorIdOuSlug, obterConta } = require("../../clienteContas/clienteContaService");
const { simularCenario } = require("./simuladorFechamentoShopee");

function erro(status, mensagem, code) {
  const e = new Error(mensagem);
  e.statusCode = status;
  e.code = code;
  return e;
}

function defaultDeps() {
  return {
    db: defaultPool,
    resolverClientePorIdOuSlug,
    obterConta,
    contaLiberada,
    repo: repoFechamento,
    repoCenarios,
    now: Date.now,
  };
}

function idPositivo(v, campo, code) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw erro(400, `${campo} inválido.`, code);
  return n;
}

function nomeValido(raw) {
  const nome = String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
  if (!nome) throw erro(400, "Dê um nome ao cenário.", "NOME_OBRIGATORIO");
  if (nome.length > 120) throw erro(400, "Nome do cenário: no máximo 120 caracteres.", "NOME_INVALIDO");
  return nome;
}

async function contextoMensal(params, deps) {
  const ctx = await resolverContexto(params, deps);
  if (ctx.periodo.tipo !== "mes") throw erro(400, "Cenários existem só por competência mensal (YYYY-MM).", "COMPETENCIA_OBRIGATORIA");
  return ctx;
}

async function carregarVersao(ctx, calculoId, deps) {
  const calculo = await deps.repo.lerCalculo(deps.db, { id: calculoId, clienteContaId: ctx.conta.id });
  if (!calculo || calculo.competencia !== ctx.competencia) {
    throw erro(404, "Versão salva não encontrada para esta conta e competência.", "CALCULO_NAO_ENCONTRADO");
  }
  const lida = await deps.repo.lerExtracao(deps.db, { id: calculo.extracaoId, clienteContaId: ctx.conta.id, competencia: ctx.competencia });
  if (!lida) throw erro(404, "A extração desta versão não está mais gravada.", "SEM_EXTRACAO_SALVA");
  return { calculo, snapshot: lida.snapshot };
}

function rodar(calculo, snapshot, parametros, tipo = "fechamento") {
  if (tipo === "precos") {
    // Realizado = a própria versão (mesma metodologia, base congelada).
    const { resultado } = reproduzirCalculoSalvo(calculo, snapshot);
    const sim = simularPrecos({ productRows: resultado.productRows, parametros });
    return {
      tipo,
      ...sim,
      metodologia: calculo.versaoCalculo,
      ...(resultado.summary.visaoFinanceira ? { visaoFinanceira: resultado.summary.visaoFinanceira } : {}),
      resumo: resultado.summary.visaoFinanceira ? { ...sim.totais, visaoFinanceira: resultado.summary.visaoFinanceira } : sim.totais,
      versao: { calculoId: calculo.id, criadoEm: calculo.criadoEm, versaoCalculo: calculo.versaoCalculo, base: calculo.base, resultadoSha256: calculo.resultadoSha256 },
    };
  }
  const sim = simularCenario({ snapshot, calculo, parametros });
  return {
    tipo,
    ...sim,
    resumo: sim.cenario.resumo,
    versao: { calculoId: calculo.id, criadoEm: calculo.criadoEm, versaoCalculo: calculo.versaoCalculo, base: calculo.base, resultadoSha256: calculo.resultadoSha256 },
  };
}

// POST simular: não grava nada.
async function simularCenarioShopee({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, calculoIdRaw, parametros }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await contextoMensal({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const { calculo, snapshot } = await carregarVersao(ctx, idPositivo(calculoIdRaw, "calculoId", "CALCULO_ID_INVALIDO"), deps);
  return { ok: true, conta: ctx.conta, competencia: ctx.competencia, ...rodar(calculo, snapshot, parametros) };
}

// POST salvar: recalcula no servidor e só grava se a impressão bater com a
// que o gestor viu (mesma regra do salvar fechamento).
function tipoValido(raw) {
  const tipo = raw === undefined || raw === null || raw === "" ? "fechamento" : String(raw);
  if (!["fechamento", "precos"].includes(tipo)) throw erro(400, "tipo: fechamento ou precos.", "PARAMETRO_INVALIDO");
  return tipo;
}

// POST simular preços (E5): não grava nada; nunca altera preço real.
async function simularPrecosShopee({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, calculoIdRaw, parametros }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await contextoMensal({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const { calculo, snapshot } = await carregarVersao(ctx, idPositivo(calculoIdRaw, "calculoId", "CALCULO_ID_INVALIDO"), deps);
  return { ok: true, conta: ctx.conta, competencia: ctx.competencia, ...rodar(calculo, snapshot, parametros, "precos") };
}

// GET validação: taxa efetiva de cada produto nas últimas versões salvas da
// Conta (a mais recente de cada competência, até 6). Lê só o que já está
// gravado; não consulta a Shopee.
async function validarTaxasPrecosShopee({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await contextoMensal({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const versoes = await deps.repo.ultimaVersaoPorCompetencia(deps.db, { clienteContaId: ctx.conta.id, limite: 6 });
  const meses = [];
  for (const v of versoes) {
    const calculo = await deps.repo.lerCalculo(deps.db, { id: v.id, clienteContaId: ctx.conta.id });
    if (!calculo) continue;
    const lida = await deps.repo.lerExtracao(deps.db, { id: calculo.extracaoId, clienteContaId: ctx.conta.id, competencia: calculo.competencia });
    if (!lida) continue;
    const { resultado } = reproduzirCalculoSalvo(calculo, lida.snapshot);
    meses.push({ competencia: calculo.competencia, calculoId: calculo.id, productRows: resultado.productRows });
  }
  return {
    ok: true,
    conta: ctx.conta,
    competencias: meses.map((m) => ({ competencia: m.competencia, calculoId: m.calculoId })),
    produtos: taxasPorMes(meses),
  };
}

async function salvarCenarioShopee({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, calculoIdRaw, parametros, nomeRaw, resultadoSha256Raw, tipoRaw, userId = null }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await contextoMensal({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const nome = nomeValido(nomeRaw);
  const tipo = tipoValido(tipoRaw);
  const { calculo, snapshot } = await carregarVersao(ctx, idPositivo(calculoIdRaw, "calculoId", "CALCULO_ID_INVALIDO"), deps);
  const sim = rodar(calculo, snapshot, parametros, tipo);
  const vazio = tipo === "precos" ? !sim.parametros.regras.length : !Object.keys(sim.parametros).length;
  if (vazio) throw erro(400, "Nenhum valor simulado: o cenário seria igual à versão.", "CENARIO_VAZIO");
  if (String(resultadoSha256Raw || "") !== sim.resultadoSha256) {
    throw erro(409, "O cenário mudou desde a simulação. Simule de novo antes de salvar.", "RESULTADO_DIVERGENTE");
  }
  const cenario = await deps.repoCenarios.gravarCenario(deps.db, {
    calculoId: calculo.id,
    clienteContaId: ctx.conta.id,
    competencia: ctx.competencia,
    tipo,
    nome,
    parametros: sim.parametros,
    versaoSimulador: sim.versaoSimulador,
    metodologia: sim.metodologia,
    resumo: sim.resumo,
    resultadoSha256: sim.resultadoSha256,
    criadoPor: userId,
  });
  return { ok: true, cenario };
}

async function listarCenariosShopee({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, incluirArquivados = false, tipoRaw = null }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await contextoMensal({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const tipo = tipoRaw === null || tipoRaw === undefined || tipoRaw === "" ? null : tipoValido(tipoRaw);
  const cenarios = await deps.repoCenarios.listarCenarios(deps.db, { clienteContaId: ctx.conta.id, competencia: ctx.competencia, incluirArquivados, tipo });
  return { ok: true, conta: ctx.conta, competencia: ctx.competencia, cenarios };
}

async function cenarioDaConta(ctx, idRaw, deps) {
  const id = idPositivo(idRaw, "cenário", "CENARIO_ID_INVALIDO");
  const cenario = await deps.repoCenarios.lerCenario(deps.db, { id, clienteContaId: ctx.conta.id });
  if (!cenario || cenario.competencia !== ctx.competencia) throw erro(404, "Cenário não encontrado para esta conta e competência.", "CENARIO_NAO_ENCONTRADO");
  return cenario;
}

// GET um cenário: recalcula da versão com os parâmetros gravados e confere a
// impressão (integridade). Divergência = o simulador mudou: avisa, não esconde.
async function abrirCenarioShopee({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, cenarioIdRaw }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await contextoMensal({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const cenario = await cenarioDaConta(ctx, cenarioIdRaw, deps);
  const { calculo, snapshot } = await carregarVersao(ctx, cenario.calculoId, deps);
  const sim = rodar(calculo, snapshot, cenario.parametros, cenario.tipo);
  // `salvo` = o registro gravado; `cenario`/`referencia` = o recálculo (mesmo formato do simular).
  return { ok: true, salvo: cenario, ...sim, integro: sim.resultadoSha256 === cenario.resultadoSha256 };
}

async function atualizarCenarioShopee({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, cenarioIdRaw, nomeRaw, arquivado, userId = null }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await contextoMensal({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const atual = await cenarioDaConta(ctx, cenarioIdRaw, deps);
  const mudancas = {};
  if (nomeRaw !== undefined) mudancas.nome = nomeValido(nomeRaw);
  if (arquivado !== undefined) {
    if (typeof arquivado !== "boolean") throw erro(400, "arquivado: true ou false.", "PARAMETRO_INVALIDO");
    mudancas.arquivado = arquivado;
  }
  if (!Object.keys(mudancas).length) throw erro(400, "Nada para alterar (nome ou arquivado).", "NADA_PARA_ALTERAR");
  const cenario = await deps.repoCenarios.atualizarCenario(deps.db, { id: atual.id, clienteContaId: ctx.conta.id, ...mudancas, userId });
  if (!cenario) throw erro(404, "Cenário não encontrado para esta conta e competência.", "CENARIO_NAO_ENCONTRADO");
  return { ok: true, cenario };
}

module.exports = {
  simularPrecosShopee,
  validarTaxasPrecosShopee,
  simularCenarioShopee,
  salvarCenarioShopee,
  listarCenariosShopee,
  abrirCenarioShopee,
  atualizarCenarioShopee,
};
