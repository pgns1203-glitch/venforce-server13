// Ads automático do Financeiro Shopee: investimento CONSUMIDO por Conta+mês,
// vindo do histórico diário gravado (shopee_ads_diario) e completado
// incrementalmente na Shopee (somente leitura, grant Marketing, via gateway).
//
// Regras:
//  • identidade = cliente_conta_id + loja atual da Conta + competência (YYYY-MM):
//    nada cruza contas/meses, nem a loja que a Conta representava antes;
//  • dias já gravados e definitivos nunca são consultados de novo;
//  • só os dias que faltam (ou ainda não definitivos) viram chamada, em janelas
//    de ≤30 dias, uma Conta por vez, com intervalo mínimo entre tentativas;
//  • falha/ausência NUNCA vira zero: o campo só é sugerido com a competência
//    FECHADA e 100% dos dias cobertos; parcial é mostrado como parcial.
const pool = require("../../../config/database");
const { readLiveConfig } = require("../shopeeLiveConfig");
const { createShopeeShopApi, ShopeeApiError, CODES } = require("../fechamento/shopeeShopApi");
const { criarTokenProvider, lerGrantLive } = require("../fechamento/shopeeShopToken");
const { resolverContexto, contaLiberada } = require("../fechamento/fechamentoShopeeApiService");
const { resolverClientePorIdOuSlug, obterConta } = require("../../clienteContas/clienteContaService");
const dominio = require("./shopeeAdsDominio");
const repo = require("./shopeeAdsRepository");

const APP = "marketing";
const PATH_ADS = "/api/v2/ads/get_all_cpc_ads_daily_performance";
const MIN = 60000;
// Intervalo mínimo entre tentativas na Shopee por Conta+competência.
const INTERVALO = { ok: 2 * 60 * MIN, erro: 10 * MIN, sem_permissao: 10 * MIN, historico_indisponivel: 24 * 60 * MIN };
const INTERVALO_FORCADO = 1 * MIN;
const emAndamento = new Map();

function criarErro(statusCode, message, code) {
  const e = new Error(message);
  e.statusCode = statusCode;
  e.code = code;
  return e;
}

function defaultDeps() {
  return { db: pool, repo, readLiveConfig, criarTokenProvider, createShopeeShopApi, lerGrantLive, resolverClientePorIdOuSlug, obterConta, contaLiberada, now: Date.now };
}

function classificar(err) {
  const shopee = String((err && err.shopeeError) || "");
  if (/too_old/.test(shopee)) return { status: "historico_indisponivel", codigo: "HISTORICO_INDISPONIVEL" };
  if (err && err.code === CODES.SEM_PERMISSAO) return { status: "sem_permissao", codigo: "SEM_PERMISSAO_ADS" };
  if (err && err.code === CODES.TOKEN_INVALIDO) return { status: "sem_permissao", codigo: "GRANT_MARKETING_INVALIDO" };
  if (err && err.code === CODES.GATEWAY_PATH) return { status: "erro", codigo: "GATEWAY_SEM_PATH_ADS" };
  if (err && err.code === CODES.LIMITE) return { status: "erro", codigo: "LIMITE_SHOPEE" };
  return { status: "erro", codigo: (err && err.code) || "ERRO_SHOPEE_ADS" };
}

const MOTIVO_VISIVEL = {
  SEM_GRANT_MARKETING: "Esta conta não autorizou o app Marketing da Shopee.",
  SEM_PERMISSAO_ADS: "A Shopee recusou o acesso ao Ads desta loja.",
  GRANT_MARKETING_INVALIDO: "A autorização Marketing desta loja venceu ou foi revogada.",
  HISTORICO_INDISPONIVEL: "A Shopee não guarda mais esse período de Ads.",
  LIMITE_SHOPEE: "A Shopee limitou as consultas agora. Tente de novo em alguns minutos.",
  COMPETENCIA_EM_ABERTO: "O mês ainda está em andamento: o Ads só fica completo após o último dia.",
};

async function coletar(ctx, alvo, deps) {
  const cfg = deps.readLiveConfig(APP);
  const grant = cfg.configured ? await deps.lerGrantLive(ctx.conta.id, { app: APP, db: deps.db }) : null;
  if (!cfg.configured || !grant || grant.status !== "active") {
    const codigo = !cfg.configured ? "APP_MARKETING_NAO_CONFIGURADO" : !grant ? "SEM_GRANT_MARKETING" : "GRANT_MARKETING_INVALIDO";
    await deps.repo.gravarColeta(deps.db, { clienteContaId: ctx.conta.id, competencia: ctx.competencia, status: "sem_permissao", codigo, em: new Date(deps.now()).toISOString() });
    return { codigo, consultou: false };
  }
  const api = deps.createShopeeShopApi({ config: cfg, tokenProvider: deps.criarTokenProvider(ctx.conta.id, { app: APP, chaveCifra: cfg.chaveCifra, db: deps.db, lojaEsperada: ctx.conta.shopId }) });
  let primeiroErro = null;
  let devolvidos = 0;
  for (const j of dominio.janelas(alvo)) {
    try {
      const r = await api.call(PATH_ADS, { query: { start_date: dominio.ddmmyyyy(j.de), end_date: dominio.ddmmyyyy(j.ate) } });
      const it = dominio.interpretarJanela(r.response ?? r, j);
      if (!it.linhas) { primeiroErro = primeiroErro || { status: "erro", codigo: it.motivo }; continue; }
      await deps.repo.gravarDias(deps.db, { clienteContaId: ctx.conta.id, shopId: ctx.conta.shopId, linhas: it.linhas, em: new Date(deps.now()).toISOString() });
      devolvidos += it.linhas.length;
    } catch (err) {
      const c = classificar(err);
      primeiroErro = primeiroErro && primeiroErro.status !== "historico_indisponivel" ? primeiroErro : c;
      if (c.status !== "historico_indisponivel") break; // permissão/limite/rede: não insiste nas outras janelas
    }
  }
  await deps.repo.gravarColeta(deps.db, {
    clienteContaId: ctx.conta.id,
    competencia: ctx.competencia,
    status: primeiroErro ? primeiroErro.status : "ok",
    codigo: primeiroErro ? primeiroErro.codigo : null,
    diasDevolvidos: devolvidos,
    em: new Date(deps.now()).toISOString(),
  });
  return { codigo: primeiroErro ? primeiroErro.codigo : null, consultou: true };
}

async function obterAdsShopee({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, atualizar = false }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  if (!dominio.competenciaValida(String(periodoRaw || ""))) {
    throw criarErro(400, "periodo deve ser uma competência YYYY-MM.", "ADS_PERIODO_INVALIDO");
  }
  const ctx = await resolverContexto({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const chave = `${ctx.conta.id}|${ctx.competencia}`;
  if (emAndamento.has(chave)) return emAndamento.get(chave);
  const p = (async () => {
    await deps.repo.garantirSchema(deps.db);
    const agora = deps.now();
    const ultimoFechado = dominio.ultimoDiaFechado(agora);
    const esperados = dominio.diasDaCompetencia(ctx.competencia);
    const intervalo = { clienteContaId: ctx.conta.id, de: esperados[0], ate: esperados[esperados.length - 1] };
    let linhas = await deps.repo.lerDias(deps.db, intervalo);
    const alvo = dominio.diasParaColetar({ esperados, linhasPorData: new Map(linhas.map((l) => [l.data, l])), ultimoFechado });
    let fonte = "banco";
    let codigo = null;
    if (alvo.length) {
      const coleta = await deps.repo.lerColeta(deps.db, { clienteContaId: ctx.conta.id, competencia: ctx.competencia });
      const espera = atualizar ? INTERVALO_FORCADO : INTERVALO[coleta && coleta.status] ?? 0;
      const liberado = !coleta || agora - Date.parse(coleta.tentadoEm) >= espera;
      if (liberado) {
        const r = await coletar(ctx, alvo, deps);
        codigo = r.codigo;
        if (r.consultou) fonte = "ao_vivo";
        linhas = await deps.repo.lerDias(deps.db, intervalo);
      } else {
        codigo = coleta.codigo || null;
      }
    }
    const resumo = dominio.resumir({ competencia: ctx.competencia, linhas, ultimoFechado });
    const consultadoEm = linhas.length ? linhas.map((l) => l.coletadoEm).sort().pop() : null;
    if (!resumo.completo && !codigo) codigo = resumo.competenciaFechada ? "COBERTURA_INCOMPLETA" : "COMPETENCIA_EM_ABERTO";
    if (resumo.completo && !resumo.competenciaFechada) codigo = "COMPETENCIA_EM_ABERTO";
    const disponivel = resumo.investimentoAds !== null;
    return {
      ok: true,
      marketplace: "shopee",
      competencia: ctx.competencia,
      conta: { id: ctx.conta.id },
      disponivel,
      codigo: disponivel ? null : codigo,
      motivo: disponivel ? null : MOTIVO_VISIVEL[codigo] || null,
      fonte,
      consultadoEm,
      ...resumo,
      // Recarga de carteira ≠ consumo: este valor é só o consumo (expense).
      metodologia: "consumo_diario_expense",
    };
  })();
  emAndamento.set(chave, p);
  try {
    return await p;
  } finally {
    emAndamento.delete(chave);
  }
}

module.exports = { obterAdsShopee, classificar, APP, PATH_ADS };
