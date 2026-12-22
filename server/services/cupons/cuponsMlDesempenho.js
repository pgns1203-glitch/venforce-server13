// Cupons — desempenho por período (ADENDO 5 §C).
//
// Fonte: /orders/search ao vivo do Mercado Livre — o próprio pedido traz
// `coupon: { id, amount }` (uma chamada por 50 pedidos, sem /discounts por
// pedido). Teto de 40 páginas e 25 s totais; timeout por chamada; cache curto
// em memória (5 min, 200 entradas, LRU simples). Falha não é cacheada.
//
// Regra de cancelados: pedidos `cancelled`/`invalid` são excluídos
// (`regra_cancelados: "exclui_cancelados"`). Devolução/reembolso parcial NÃO é
// descontado — aviso fixo. `null` nunca vira 0; valores são somados em
// centavos inteiros e arredondados a centavos.
//
// Mesmo caminho de token do cuponsMlService: resolve o contexto da conta com
// grant utilizável (resolveMarketplaceAccountContext) e delega o token ao
// mlFetch (grant; refresh serializado no token service — sem refresh paralelo).
const { CuponsError, ERROS, erroCupons } = require("./cuponsModelo");

const FUSO = "America/Sao_Paulo";
const OFFSET_BRT_MS = 3 * 60 * 60 * 1000;
const REGEX_DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const DIA_MS = 24 * 60 * 60 * 1000;
const MAX_DIAS_INCLUSIVOS = 90;

const LIMITE_PAGINA = 50;
const MAX_PAGINAS = 40;
const MAX_DURACAO_MS = 25000;
const TIMEOUT_PADRAO_MS = 15000;
const TENTATIVAS_PADRAO = 4;
const STATUS_RETRYAVEIS = new Set([429, 500, 502, 503, 504]);
const RETRY_AFTER_MAX_MS = 30000;
const CODIGOS_REDE_TRANSITORIOS = new Set([
  "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "ECONNABORTED", "EPIPE", "EAI_AGAIN", "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET",
]);

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 200;

const STATUS_IGNORADOS = new Set(["cancelled", "invalid"]);
const AVISO_PARCIAL = "Período com muitos pedidos: valores parciais.";
const AVISO_DEVOLUCAO = "Inclui pedidos com devolução ou reembolso parcial.";
const REGRA_CANCELADOS = "exclui_cancelados";

// ERROS.PERIODO_INVALIDO ainda não existe em cuponsModelo (arquivo de outro
// agente): se existir, usa a mensagem/status dele; senão, 400 padronizado.
function erroPeriodo(campo) {
  const padrao = ERROS.PERIODO_INVALIDO;
  const status = Array.isArray(padrao) ? padrao[0] : 400;
  const message = Array.isArray(padrao) ? padrao[1] : "Período inválido.";
  return new CuponsError("PERIODO_INVALIDO", { status, message, campo });
}

function diaUtcNumero(ano, mes, dia) {
  const dt = new Date(0);
  dt.setUTCHours(0, 0, 0, 0);
  dt.setUTCFullYear(ano, mes - 1, dia);
  if (dt.getUTCFullYear() !== ano || dt.getUTCMonth() !== mes - 1 || dt.getUTCDate() !== dia) return null;
  return Math.round(dt.getTime() / DIA_MS);
}

function lerDiaIso(valor, campo) {
  if (typeof valor !== "string") throw erroPeriodo(campo);
  const m = REGEX_DATA_ISO.exec(valor);
  if (!m) throw erroPeriodo(campo);
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  if (ano < 1) throw erroPeriodo(campo);
  const numero = diaUtcNumero(ano, mes, dia);
  if (numero === null) throw erroPeriodo(campo);
  return { valor, numero };
}

function numeroDiaHojeBrt(agoraMs) {
  const bruto = Number(agoraMs);
  const ms = Number.isFinite(bruto) ? bruto : Date.now();
  const dt = new Date(ms - OFFSET_BRT_MS);
  return diaUtcNumero(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

// Validação pura do período (America/Sao_Paulo = UTC-03:00, sem DST desde 2019).
// Formato estrito YYYY-MM-DD, data real, de <= ate <= hoje(BRT) e no máximo
// 90 dias inclusivos. Erro: 400 PERIODO_INVALIDO com `campo`.
function validarPeriodo(periodo, agoraMs = Date.now()) {
  const p = periodo && typeof periodo === "object" && !Array.isArray(periodo) ? periodo : {};
  if (p.de === undefined || p.de === null) throw erroPeriodo("de");
  if (p.ate === undefined || p.ate === null) throw erroPeriodo("ate");
  const de = lerDiaIso(p.de, "de");
  const ate = lerDiaIso(p.ate, "ate");
  if (de.numero > ate.numero) throw erroPeriodo("de");
  const hojeNum = numeroDiaHojeBrt(agoraMs);
  if (ate.numero > hojeNum) throw erroPeriodo("ate");
  if (ate.numero - de.numero + 1 > MAX_DIAS_INCLUSIVOS) throw erroPeriodo("ate");
  return { de: de.valor, ate: ate.valor, fuso: FUSO };
}

function caminhoOrders(sellerId, de, ate, offset) {
  return `/orders/search?seller=${encodeURIComponent(sellerId)}`
    + `&order.date_created.from=${de}T00:00:00.000-03:00`
    + `&order.date_created.to=${ate}T23:59:59.999-03:00`
    + `&sort=date_asc&limit=${LIMITE_PAGINA}&offset=${offset}`;
}

function ehErroTransitorioRede(err) {
  if (!err) return false;
  if (err.name === "MlTimeoutError") return err.code === "ML_TIMEOUT";
  if (err.statusCode) return false;
  if (typeof err.code === "string" && err.code.startsWith("ML_")) return false;
  if (err.name === "AbortError" || err.name === "TimeoutError") return true;
  const code = err.code || (err.cause && err.cause.code);
  if (code && CODIGOS_REDE_TRANSITORIOS.has(code)) return true;
  return err.name === "TypeError" && /fetch failed/i.test(String(err.message || ""));
}

class PrazoTotalEsgotadoError extends Error {
  constructor() {
    super("Prazo total da coleta esgotado.");
    this.name = "PrazoTotalEsgotadoError";
  }
}

function centavosDe(valor) {
  return Math.round(valor * 100);
}

function reaisDe(centavos) {
  return centavos / 100;
}

// Agrega os pedidos coletados. Ignora cancelled/invalid; considera só
// coupon.amount número > 0 e coupon.id presente; chave = String(coupon.id).
function agregarDesempenho(pedidos) {
  const porCupom = new Map();
  let totalDescontoCent = 0;
  let totalPedidos = 0;
  let totalVendasCent = 0;
  let temVendaGlobal = false;

  for (const order of pedidos) {
    if (!order || typeof order !== "object" || Array.isArray(order)) continue;
    const status = String(order.status ?? "").trim().toLowerCase();
    if (STATUS_IGNORADOS.has(status)) continue;
    const coupon = order.coupon;
    if (!coupon || typeof coupon !== "object" || Array.isArray(coupon)) continue;
    const idBruto = coupon.id;
    if (idBruto === null || idBruto === undefined || String(idBruto).trim() === "") continue;
    const amount = coupon.amount;
    if (typeof amount !== "number" || !Number.isFinite(amount) || !(amount > 0)) continue;

    const chave = String(idBruto);
    let bucket = porCupom.get(chave);
    if (!bucket) {
      bucket = { descontoCent: 0, pedidos: 0, vendasCent: 0, temVenda: false };
      porCupom.set(chave, bucket);
    }
    const descontoCent = centavosDe(amount);
    bucket.descontoCent += descontoCent;
    bucket.pedidos += 1;
    totalDescontoCent += descontoCent;
    totalPedidos += 1;

    const totalAmount = order.total_amount;
    if (typeof totalAmount === "number" && Number.isFinite(totalAmount)) {
      const vendaCent = centavosDe(totalAmount);
      bucket.vendasCent += vendaCent;
      bucket.temVenda = true;
      totalVendasCent += vendaCent;
      temVendaGlobal = true;
    }
  }

  const por_cupom = Object.fromEntries([...porCupom].map(([chave, b]) => [chave, {
    desconto_periodo: reaisDe(b.descontoCent),
    pedidos_periodo: b.pedidos,
    vendas_periodo: b.temVenda ? reaisDe(b.vendasCent) : null,
  }]));

  // Sem pedidos com cupom: zero é FATO medido. Com pedidos e nenhum
  // total_amount numérico: null (ausente nunca vira 0).
  let vendasPeriodo = 0;
  if (totalPedidos === 0) vendasPeriodo = 0;
  else if (temVendaGlobal) vendasPeriodo = reaisDe(totalVendasCent);
  else vendasPeriodo = null;

  return {
    por_cupom,
    total: {
      desconto_periodo: reaisDe(totalDescontoCent),
      pedidos_periodo: totalPedidos,
      vendas_periodo: vendasPeriodo,
    },
  };
}

function createCuponsMlDesempenho({
  mlFetch,
  resolverContextoMl,
  obterToken,
  agora,
  now,
  timeoutMs = TIMEOUT_PADRAO_MS,
  maxPaginas = MAX_PAGINAS,
  maxDuracaoMs = MAX_DURACAO_MS,
  cacheTtlMs = CACHE_TTL_MS,
  cacheMax = CACHE_MAX,
  tentativasMax = TENTATIVAS_PADRAO,
  sleep,
  random,
} = {}) {
  let _mlFetch = mlFetch;
  const obterMlFetch = () => {
    if (_mlFetch === undefined) _mlFetch = require("../../utils/mlClient").mlFetch;
    return _mlFetch;
  };

  // obterToken é aceito como alias de resolverContextoMl (mesma assinatura:
  // função(conta) → contexto com mlUserId/grant, como no cuponsMlService).
  let _resolver = resolverContextoMl !== undefined ? resolverContextoMl : obterToken;
  const obterResolver = () => {
    if (_resolver === undefined || _resolver === null) {
      const { resolveMarketplaceAccountContext } = require("../clienteContas/clienteContaService");
      _resolver = (conta) => resolveMarketplaceAccountContext({
        clienteId: conta.clienteId,
        marketplace: "meli",
        clienteContaId: conta.id,
        requireUsableGrant: true,
      });
    }
    return _resolver;
  };

  let _sleep = sleep;
  const dormir = (ms) => {
    if (_sleep === undefined) _sleep = (espera) => new Promise((resolve) => setTimeout(resolve, espera));
    return _sleep(ms);
  };
  const randomSeguro = typeof random === "function" ? random : Math.random;
  const relogioBase = typeof agora === "function" ? agora : typeof now === "function" ? now : Date.now;
  const nowMs = () => {
    const v = Number(relogioBase());
    return Number.isFinite(v) ? v : Date.now();
  };

  const timeoutSeguro = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : TIMEOUT_PADRAO_MS;
  const maxPaginasSeguro = Number.isSafeInteger(maxPaginas) && maxPaginas > 0 ? maxPaginas : MAX_PAGINAS;
  const maxDuracaoSegura = Number.isFinite(Number(maxDuracaoMs)) && Number(maxDuracaoMs) > 0 ? Number(maxDuracaoMs) : MAX_DURACAO_MS;
  const ttlSeguro = Number.isFinite(Number(cacheTtlMs)) && Number(cacheTtlMs) > 0 ? Number(cacheTtlMs) : CACHE_TTL_MS;
  const cacheMaxSeguro = Number.isSafeInteger(cacheMax) && cacheMax > 0 ? cacheMax : CACHE_MAX;
  const tentativasSeguras = Number.isSafeInteger(tentativasMax) && tentativasMax > 0 ? tentativasMax : TENTATIVAS_PADRAO;

  const cache = new Map();
  function cacheLer(chave, agoraMs) {
    const item = cache.get(chave);
    if (!item) return null;
    if (agoraMs >= item.expiraEm) {
      cache.delete(chave);
      return null;
    }
    cache.delete(chave);
    cache.set(chave, item);
    return item.valor;
  }
  function cacheGravar(chave, valor, agoraMs) {
    if (cache.has(chave)) cache.delete(chave);
    cache.set(chave, { valor, expiraEm: agoraMs + ttlSeguro });
    while (cache.size > cacheMaxSeguro) {
      const maisAntigo = cache.keys().next().value;
      cache.delete(maisAntigo);
    }
  }

  function extrairMlUserId(valor, conta) {
    if (valor && typeof valor === "object") {
      const candidatos = [
        valor.mlUserId,
        valor.ml_user_id,
        valor.sellerId,
        valor.seller_id,
        valor.externalAccountId,
        valor.external_account_id,
        valor.grant && valor.grant.ml_user_id,
        valor.conta && valor.conta.external_account_id,
      ];
      for (const c of candidatos) {
        if (c !== undefined && c !== null && String(c).trim() !== "") return String(c).trim();
      }
      return null;
    }
    if (valor !== undefined && valor !== null && String(valor).trim() !== "") {
      const texto = String(valor).trim();
      if (/^\d+$/.test(texto)) return texto;
    }
    if (conta && conta.externalAccountId !== undefined && conta.externalAccountId !== null && String(conta.externalAccountId).trim() !== "") {
      return String(conta.externalAccountId).trim();
    }
    return null;
  }

  async function resolverMl(conta) {
    if (!conta || typeof conta !== "object" || conta.marketplace !== "meli") {
      throw erroCupons("MARKETPLACE_INCORRETO");
    }
    let contexto;
    try {
      contexto = await obterResolver()(conta);
    } catch (err) {
      const code = err && err.code ? String(err.code) : "";
      const statusHttp = err && err.status !== undefined && err.status !== null ? Number(err.status) : null;
      if (code.startsWith("ML_GRANT") || code === "ML_TOKEN_EXPIRED" || statusHttp === 424) throw erroCupons("ML_SEM_GRANT");
      if (code === "CONTA_INATIVA") throw erroCupons("CONTA_INATIVA");
      if (code === "MARKETPLACE_INCOMPATIVEL") throw erroCupons("MARKETPLACE_INCORRETO");
      if (code === "CONTA_NAO_ENCONTRADA") throw erroCupons("CONTA_NAO_ENCONTRADA");
      if (code === "CLIENTE_INATIVO") throw erroCupons("CLIENTE_INATIVO");
      if (code === "CONTA_NAO_PERTENCE_AO_CLIENTE") throw erroCupons("CONTA_NAO_ENCONTRADA");
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
    const mlUserId = extrairMlUserId(contexto, conta);
    if (!mlUserId) throw erroCupons("ML_SEM_GRANT");
    return { mlUserId };
  }

  function executarComTimeout(fn, limiteMs) {
    if (!(limiteMs > 0)) return Promise.resolve().then(fn);
    let timer = null;
    const esgotou = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error("Tempo esgotado aguardando o Mercado Livre.");
        err.name = "MlTimeoutError";
        err.code = "ML_TIMEOUT";
        reject(err);
      }, limiteMs);
    });
    return Promise.race([Promise.resolve().then(fn), esgotou]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  function traduzirErroFetch(err) {
    const code = err && err.code ? String(err.code) : "";
    const status = err && err.status !== undefined && err.status !== null ? Number(err.status) : null;
    if (code.startsWith("ML_GRANT") || code === "ML_TOKEN_EXPIRED" || status === 424) return erroCupons("ML_SEM_GRANT");
    return erroCupons("MARKETPLACE_INDISPONIVEL");
  }

  function esperaRetry(tentativa, retryAfterSegundos) {
    const ra = Number(retryAfterSegundos);
    if (Number.isFinite(ra) && ra > 0) return Math.min(ra * 1000, RETRY_AFTER_MAX_MS);
    const base = 1000 * 2 ** (tentativa - 1);
    const jitter = Math.floor(randomSeguro() * 250);
    return Math.min(base + jitter, 8000);
  }

  async function lerPaginaComRetry(clienteId, mlUserId, caminho, inicio) {
    const fetchMl = obterMlFetch();
    const deadline = inicio + maxDuracaoSegura;
    const restanteAteDeadline = () => deadline - nowMs();
    // Antes de cada sleep de backoff: se o deadline já estourou ou o sleep
    // passaria dele, para aqui (o prazo total de 25s é efetivo também no retry).
    const aguardarOuParar = async (esperaMs) => {
      const restante = restanteAteDeadline();
      if (!(restante > 0)) throw new PrazoTotalEsgotadoError();
      if (esperaMs >= restante) throw new PrazoTotalEsgotadoError();
      await dormir(esperaMs);
      if (!(restanteAteDeadline() > 0)) throw new PrazoTotalEsgotadoError();
    };
    for (let tentativa = 1; tentativa <= tentativasSeguras; tentativa += 1) {
      const restante = restanteAteDeadline();
      if (!(restante > 0)) throw new PrazoTotalEsgotadoError();
      const limiteTentativa = Math.min(timeoutSeguro, restante);
      let resp;
      try {
        resp = await executarComTimeout(
          () => fetchMl(clienteId, caminho, { mlUserId, timeoutMs: limiteTentativa }),
          limiteTentativa
        );
      } catch (err) {
        if (err instanceof PrazoTotalEsgotadoError) throw err;
        if (ehErroTransitorioRede(err) && tentativa < tentativasSeguras) {
          await aguardarOuParar(esperaRetry(tentativa, null));
          continue;
        }
        throw traduzirErroFetch(err);
      }
      if (!resp || typeof resp !== "object") throw erroCupons("MARKETPLACE_INDISPONIVEL");
      if (resp.ok) return resp;
      const status = Number(resp.status);
      if (STATUS_RETRYAVEIS.has(status) && tentativa < tentativasSeguras) {
        await aguardarOuParar(esperaRetry(tentativa, resp.retryAfter));
        continue;
      }
      if (status === 401) throw erroCupons("ML_SEM_GRANT");
      if (status === 429 || status >= 500) throw erroCupons("MARKETPLACE_INDISPONIVEL");
      if (status >= 400 && status < 500) throw erroCupons("ML_RECUSOU");
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
    throw erroCupons("MARKETPLACE_INDISPONIVEL");
  }

  async function coletarPedidos({ clienteId, mlUserId, de, ate, inicio }) {
    const vistos = new Set();
    const pedidos = [];
    let parcial = false;
    let offset = 0;
    let paginasLidas = 0;

    for (let pagina = 0; pagina < maxPaginasSeguro; pagina += 1) {
      const caminho = caminhoOrders(mlUserId, de, ate, offset);
      let resp;
      try {
        resp = await lerPaginaComRetry(clienteId, mlUserId, caminho, inicio);
      } catch (err) {
        if (err instanceof PrazoTotalEsgotadoError) {
          if (paginasLidas > 0) {
            parcial = true;
            break;
          }
          throw erroCupons("MARKETPLACE_INDISPONIVEL");
        }
        throw err;
      }
      paginasLidas += 1;
      const data = resp.data && typeof resp.data === "object" && !Array.isArray(resp.data) ? resp.data : {};
      const results = Array.isArray(data.results) ? data.results : [];
      for (const order of results) {
        if (!order || typeof order !== "object" || Array.isArray(order)) continue;
        if (order.id !== undefined && order.id !== null) {
          const chaveOrdem = String(order.id);
          if (vistos.has(chaveOrdem)) continue;
          vistos.add(chaveOrdem);
        }
        pedidos.push(order);
      }
      if (!results.length) break;
      const paging = data.paging && typeof data.paging === "object" && !Array.isArray(data.paging) ? data.paging : null;
      const totalBruto = paging ? paging.total : undefined;
      const total = totalBruto !== null && totalBruto !== undefined && totalBruto !== "" && Number.isFinite(Number(totalBruto))
        ? Number(totalBruto)
        : null;
      offset += LIMITE_PAGINA;
      const acabou = total !== null ? offset >= total : results.length < LIMITE_PAGINA;
      if (acabou) break;
      if (pagina === maxPaginasSeguro - 1) {
        parcial = true;
        break;
      }
    }
    return { pedidos, parcial };
  }

  async function desempenho(conta, pedidoPeriodo = {}) {
    const agoraInicial = nowMs();
    const periodo = validarPeriodo(pedidoPeriodo, agoraInicial);
    if (!conta || typeof conta !== "object" || conta.marketplace !== "meli") {
      throw erroCupons("MARKETPLACE_INCORRETO");
    }
    const idCliente = conta.clienteId !== undefined && conta.clienteId !== null ? String(conta.clienteId) : "";
    const idConta = conta.id !== undefined && conta.id !== null ? String(conta.id) : "";
    const chaveCache = `${idCliente}|${idConta}|${periodo.de}|${periodo.ate}`;
    const emCache = cacheLer(chaveCache, agoraInicial);
    if (emCache) return emCache;

    const { mlUserId } = await resolverMl(conta);
    const { pedidos, parcial } = await coletarPedidos({
      clienteId: conta.clienteId,
      mlUserId,
      de: periodo.de,
      ate: periodo.ate,
      inicio: agoraInicial,
    });
    const agregado = agregarDesempenho(pedidos);
    const avisos = [AVISO_DEVOLUCAO];
    if (parcial) avisos.push(AVISO_PARCIAL);
    const resposta = {
      ok: true,
      marketplace: "meli",
      disponivel: true,
      periodo,
      por_cupom: agregado.por_cupom,
      total: agregado.total,
      parcial,
      avisos,
      regra_cancelados: REGRA_CANCELADOS,
    };
    cacheGravar(chaveCache, resposta, agoraInicial);
    return resposta;
  }

  return { desempenho };
}

const cuponsMlDesempenho = createCuponsMlDesempenho();

module.exports = {
  createCuponsMlDesempenho,
  cuponsMlDesempenho,
  validarPeriodo,
  FUSO,
  MAX_DIAS_INCLUSIVOS,
  MAX_PAGINAS,
  AVISO_PARCIAL,
  AVISO_DEVOLUCAO,
  REGRA_CANCELADOS,
};
