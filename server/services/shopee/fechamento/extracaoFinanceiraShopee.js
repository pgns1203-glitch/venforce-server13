// EXTRAÇÃO do fechamento Shopee via API. Não calcula nada: devolve um
// snapshot JSON com as respostas cruas (só os campos de cada endpoint) para o
// cálculo (calculoFinanceiroShopee.js) rodar de forma pura e reprodutível.
//
// Competência = pedidos CRIADOS no mês, no fuso de São Paulo (UTC−3, sem
// horário de verão desde 2019) — o mesmo recorte do Order.all exportado por
// data de criação.
//
// Endpoints (contratos em docs/shopee/CONTRATO_FINANCEIRO_API.md):
//   order.get_order_list      janelas ≤ 15 dias, cursor, page_size 100
//   order.get_order_detail    até 50 order_sn por chamada (string separada por vírgula)
//   payment.get_escrow_detail_batch  POST {order_sn_list} (até 50; usamos 20)
//       → fallback payment.get_escrow_detail (GET, 1 pedido) se o batch falhar
//   payment.get_escrow_list   liberações (release_time) — prova de repasse
const { PATHS, ShopeeApiError, CODES } = require("./shopeeShopApi");

const SNAPSHOT_VERSAO = "shopee-fechamento-api/v2";
const OFFSET_SP_SEGUNDOS = 3 * 3600;
const JANELA_MAX_SEGUNDOS = 15 * 86400;
const DETALHE_LOTE = 50;
const ESCROW_LOTE = 20;
const LIBERACAO_DIAS_APOS_FIM = 90;

const DETAIL_OPTIONAL_FIELDS = [
  "item_list",
  "pay_time",
  "total_amount",
  "payment_method",
  "cancel_by",
  "cancel_reason",
  "buyer_cancel_reason",
  "shipping_carrier",
  "actual_shipping_fee",
  "estimated_shipping_fee",
].join(",");

function intervaloDaCompetencia(competencia) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(competencia || ""));
  if (!m) throw new ShopeeApiError(CODES.PARAMETRO, "Competência inválida (use YYYY-MM).");
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  if (mes < 1 || mes > 12) throw new ShopeeApiError(CODES.PARAMETRO, "Competência inválida (use YYYY-MM).");
  const inicio = Date.UTC(ano, mes - 1, 1) / 1000 + OFFSET_SP_SEGUNDOS;
  const fimExclusivo = Date.UTC(ano, mes, 1) / 1000 + OFFSET_SP_SEGUNDOS;
  return { inicio, fimExclusivo };
}

function janelas(inicio, fimExclusivo, max = JANELA_MAX_SEGUNDOS) {
  const out = [];
  for (let de = inicio; de < fimExclusivo; de += max) {
    out.push({ de, ate: Math.min(de + max, fimExclusivo) - 1 });
  }
  return out;
}

function lotes(lista, n) {
  const out = [];
  for (let i = 0; i < lista.length; i += n) out.push(lista.slice(i, i + n));
  return out;
}

function erroResumo(err) {
  if (err instanceof ShopeeApiError) return { code: err.code, shopeeError: err.shopeeError, requestId: err.requestId, path: err.path, message: err.message };
  return { code: "ERRO_INTERNO", message: String((err && err.message) || err).slice(0, 200) };
}

// Erros que tornam a extração inteira inválida (não adianta seguir pedido a pedido).
const FATAIS = new Set([CODES.TOKEN_INVALIDO, CODES.NAO_CONFIGURADO, CODES.GATEWAY_PATH, CODES.GATEWAY]);

// Concorrência: no máximo N chamadas à Shopee em voo por extração (um único
// limitador para todas as etapas). Cada chamada leva ~2 s pelo gateway; em
// série, 46 chamadas de nov/2026 da Tenda somaram ~94 s em produção.
const CONCORRENCIA_PADRAO = 4;
// Teto do PROCESSO, somado entre todas as extrações simultâneas (vários
// gestores, contas diferentes): sem ele, N extrações = 4×N chamadas em voo.
// Fila FIFO: extrações simultâneas se revezam, nenhuma fica parada.
const CONCORRENCIA_GLOBAL = 8;

// Semáforo FIFO: executa fn() com no máximo n em execução.
function criarSemaforo(n) {
  let ativos = 0;
  const fila = [];
  function proximo() {
    while (ativos < n && fila.length) {
      const t = fila.shift();
      ativos += 1;
      Promise.resolve()
        .then(t.fn)
        .then(t.ok, t.falha)
        .finally(() => { ativos -= 1; proximo(); });
    }
  }
  const executar = (fn) => new Promise((ok, falha) => { fila.push({ fn, ok, falha }); proximo(); });
  executar.estado = () => ({ ativos, naFila: fila.length, limite: n });
  return executar;
}

const LIMITADOR_GLOBAL = criarSemaforo(CONCORRENCIA_GLOBAL);

// Teto de N por extração, dentro do teto global do processo. Depois de um
// erro fatal, o que ainda não começou é recusado (não gasta chamada numa
// extração já perdida).
function criarApiLimitada(api, concorrencia, { global = LIMITADOR_GLOBAL } = {}) {
  const n = Math.max(1, Math.floor(Number(concorrencia) || CONCORRENCIA_PADRAO));
  const local = criarSemaforo(n);
  let fatal = null;
  return {
    call(path, opcoes) {
      return local(() => {
        if (fatal) return Promise.reject(fatal);
        return global(() => (fatal ? Promise.reject(fatal) : api.call(path, opcoes))).catch((err) => {
          if (err && FATAIS.has(err.code)) fatal = fatal || err;
          throw err;
        });
      });
    },
    chamadas: api.chamadas,
    concorrencia: n,
  };
}

// Pagina uma janela (cursor) — sequencial por natureza dentro da janela.
async function listarJanela(api, j) {
  const achados = [];
  let cursor = "";
  for (let pagina = 0; pagina < 1000; pagina += 1) {
    const data = await api.call(PATHS.ORDER_LIST, {
      query: {
        time_range_field: "create_time",
        time_from: j.de,
        time_to: j.ate,
        page_size: 100,
        cursor,
        response_optional_fields: "order_status",
      },
    });
    const r = data.response || {};
    for (const o of Array.isArray(r.order_list) ? r.order_list : []) {
      if (o && typeof o.order_sn === "string" && o.order_sn) achados.push([o.order_sn, o.order_status || null]);
    }
    if (!r.more) break;
    if (!r.next_cursor || r.next_cursor === cursor) {
      throw new ShopeeApiError(CODES.RESPOSTA_INVALIDA, "get_order_list indicou mais páginas sem cursor novo.", { path: PATHS.ORDER_LIST });
    }
    cursor = r.next_cursor;
  }
  return achados;
}

// Janelas em paralelo; o resultado é juntado na ordem das janelas (igual ao
// percurso sequencial).
async function listarPedidos(api, { inicio, fimExclusivo }) {
  const porJanela = await Promise.all(janelas(inicio, fimExclusivo).map((j) => listarJanela(api, j)));
  const vistos = new Map();
  for (const achados of porJanela) for (const [sn, status] of achados) vistos.set(sn, status);
  return vistos;
}

async function detalharPedidos(api, orderSns, erros) {
  const resultados = await Promise.all(lotes(orderSns, DETALHE_LOTE).map(async (lote) => {
    try {
      const data = await api.call(PATHS.ORDER_DETAIL, {
        query: { order_sn_list: lote.join(","), response_optional_fields: DETAIL_OPTIONAL_FIELDS },
      });
      return { lote, lista: (data.response && data.response.order_list) || [] };
    } catch (err) {
      if (FATAIS.has(err && err.code)) throw err;
      return { lote, err };
    }
  }));
  const detalhes = new Map();
  for (const r of resultados) {
    if (r.err) {
      for (const sn of r.lote) erros.push({ etapa: "order_detail", orderSn: sn, ...erroResumo(r.err) });
      continue;
    }
    for (const o of r.lista) if (o && o.order_sn) detalhes.set(o.order_sn, o);
  }
  return detalhes;
}

function escrowDoItemBatch(item) {
  // Cada elemento: { escrow_detail: {...mesmo formato do get_escrow_detail...} }
  // ou falha por pedido (fail_error/fail_message). Aceita as duas formas.
  if (!item || typeof item !== "object") return null;
  if (item.escrow_detail && typeof item.escrow_detail === "object") return item.escrow_detail;
  if (item.order_sn && item.order_income) return item;
  return null;
}

// Batch em paralelo. Se um lote falhar, SÓ os pedidos dele (e os lotes que
// ainda não começaram) caem para o get_escrow_detail individual — lotes que já
// voltaram certos não são refeitos. Um aviso só, como antes.
async function buscarEscrows(api, orderSns, erros, avisos) {
  let batchDisponivel = true;
  let avisoBatch = null;
  const resultados = await Promise.all(lotes(orderSns, ESCROW_LOTE).map(async (lote, indice) => {
    if (!batchDisponivel) return { lote, indice, individual: true };
    try {
      const data = await api.call(PATHS.ESCROW_DETAIL_BATCH, { method: "POST", body: { order_sn_list: lote } });
      return { lote, indice, lista: Array.isArray(data.response) ? data.response : [] };
    } catch (err) {
      if (err && [CODES.TOKEN_INVALIDO, CODES.NAO_CONFIGURADO].includes(err.code)) throw err;
      // Batch fora da allowlist, sem permissão, ou método diferente do
      // documentado (GET no espelho da doc × POST no SDK): segue 1 a 1.
      batchDisponivel = false;
      if (!avisoBatch || indice < avisoBatch.indice) avisoBatch = { indice, err };
      return { lote, indice, individual: true };
    }
  }));
  if (avisoBatch) avisos.push({ etapa: "escrow_detail_batch", ...erroResumo(avisoBatch.err), acao: "fallback para get_escrow_detail por pedido" });

  const escrows = new Map();
  const pendentesIndividuais = [];
  for (const r of resultados) {
    if (r.individual) {
      pendentesIndividuais.push(...r.lote);
      continue;
    }
    const achados = new Set();
    for (const item of r.lista) {
      const ed = escrowDoItemBatch(item);
      if (ed && ed.order_sn) {
        escrows.set(ed.order_sn, { origem: "batch", detalhe: ed });
        achados.add(ed.order_sn);
      }
    }
    for (const sn of r.lote) if (!achados.has(sn)) pendentesIndividuais.push(sn);
  }

  const individuais = await Promise.all(pendentesIndividuais.map(async (sn) => {
    try {
      const data = await api.call(PATHS.ESCROW_DETAIL, { query: { order_sn: sn } });
      return { sn, ed: data.response || null };
    } catch (err) {
      if (FATAIS.has(err && err.code)) throw err;
      return { sn, err };
    }
  }));
  for (const r of individuais) {
    if (r.err) erros.push({ etapa: "escrow_detail", orderSn: r.sn, ...erroResumo(r.err) });
    else if (r.ed && r.ed.order_income) escrows.set(r.sn, { origem: "individual", detalhe: { order_sn: r.sn, ...r.ed } });
    else erros.push({ etapa: "escrow_detail", orderSn: r.sn, code: CODES.RESPOSTA_INVALIDA, message: "Escrow sem order_income." });
  }
  return escrows;
}

// Liberações (repasse efetivo) de release_time_from = início da competência
// até agora (no máximo fim + 90 dias). Sem permissão/erro: disponivel=false —
// todo escrow fica "previsto", nunca "liquidado". Janelas em paralelo,
// páginas em sequência dentro da janela; junta na ordem das janelas.
async function buscarLiberacoes(api, { inicio, fimExclusivo }, agoraSeg) {
  const ate = Math.min(agoraSeg, fimExclusivo + LIBERACAO_DIAS_APOS_FIM * 86400);
  const liberacoes = {};
  if (ate <= inicio) return { disponivel: true, consultadoAte: ate, liberacoes };
  try {
    const porJanela = await Promise.all(janelas(inicio, ate + 1).map(async (j) => {
      const itens = [];
      for (let pagina = 1; pagina <= 10000; pagina += 1) {
        const data = await api.call(PATHS.ESCROW_LIST, {
          query: { release_time_from: j.de, release_time_to: j.ate, page_size: 100, page_no: pagina },
        });
        const r = data.response || {};
        for (const e of Array.isArray(r.escrow_list) ? r.escrow_list : []) if (e && e.order_sn) itens.push(e);
        if (!r.more) break;
      }
      return itens;
    }));
    for (const itens of porJanela) {
      for (const e of itens) {
        // Mesma liberação pode aparecer em janelas vizinhas: guarda a 1ª.
        if (!liberacoes[e.order_sn]) {
          liberacoes[e.order_sn] = { payoutAmount: e.payout_amount ?? null, escrowReleaseTime: e.escrow_release_time ?? null };
        }
      }
    }
    return { disponivel: true, consultadoAte: ate, liberacoes };
  } catch (err) {
    if ([CODES.TOKEN_INVALIDO, CODES.NAO_CONFIGURADO].includes(err && err.code)) throw err;
    return { disponivel: false, consultadoAte: ate, erro: erroResumo(err), liberacoes: {} };
  }
}

// Campos pessoais que o fechamento não usa: removidos ANTES de guardar.
const PESSOAIS_PEDIDO = ["buyer_user_id", "buyer_username", "recipient_address", "buyer_cpf_id", "message_to_seller", "note", "invoice_data", "dropshipper", "dropshipper_phone"];
const PESSOAIS_ESCROW = ["buyer_user_name"];
function sem(obj, campos) {
  if (!obj || typeof obj !== "object") return obj;
  const out = { ...obj };
  for (const c of campos) delete out[c];
  return out;
}

// Pedido "completo" = tem detalhe e escrow. Na retomada só os incompletos
// voltam à Shopee; os completos são reaproveitados do snapshot anterior.
function completo(p) {
  return !!(p && p.detalhe && p.escrow);
}

// periodo: resultado de resolverPeriodo (periodoShopee.js).
// snapshotAnterior: retomada — mesmo período/conta/app; reaproveita pedidos completos.
async function extrairFechamentoShopee({ api, periodo, conta = null, app = null, now = Date.now, limitePedidos = null, snapshotAnterior = null, concorrencia = CONCORRENCIA_PADRAO }) {
  if (!periodo || !Number.isFinite(periodo.inicio)) throw new ShopeeApiError(CODES.PARAMETRO, "Período não resolvido.");
  const intervalo = { inicio: periodo.inicio, fimExclusivo: periodo.fimExclusivo };
  const agoraSeg = Math.floor(now() / 1000);
  const erros = [];
  const avisos = [];

  const reaproveitar = new Map();
  if (snapshotAnterior) {
    if (snapshotAnterior.periodo?.chave !== periodo.chave || (conta && snapshotAnterior.conta && Number(snapshotAnterior.conta.id) !== Number(conta.id)) || (app && snapshotAnterior.app && snapshotAnterior.app !== app)) {
      throw new ShopeeApiError(CODES.PARAMETRO, "Snapshot anterior é de outro período, conta ou app.");
    }
    for (const p of snapshotAnterior.pedidos || []) if (completo(p)) reaproveitar.set(p.orderSn, p);
  }

  const inicioMs = Date.now();
  const etapasMs = {};
  const medir = (nome, promessa) => promessa.then((v) => { etapasMs[nome] = Date.now() - inicioMs; return v; });
  const lim = criarApiLimitada(api, concorrencia);

  // Liberações não dependem da lista de pedidos: correm junto com o resto.
  const liberacoesP = medir("liberacoes", buscarLiberacoes(lim, intervalo, agoraSeg));
  liberacoesP.catch(() => {}); // erro (fatal) é tratado no await abaixo
  const statusDaLista = await medir("lista", listarPedidos(lim, intervalo));
  const todos = [...statusDaLista.keys()].sort();
  // limitePedidos: só para sonda de contrato (amostra); fechamento real usa todos.
  const orderSns = Number(limitePedidos) > 0 ? todos.slice(0, Number(limitePedidos)) : todos;
  const buscar = orderSns.filter((sn) => !reaproveitar.has(sn));
  // Detalhe e escrow em paralelo; erros juntados na mesma ordem de antes
  // (detalhe primeiro, depois escrow).
  const errosDetalhe = [];
  const errosEscrow = [];
  const [detalhes, escrows] = await Promise.all([
    medir("detalhe", detalharPedidos(lim, buscar, errosDetalhe)),
    medir("escrow", buscarEscrows(lim, buscar, errosEscrow, avisos)),
  ]);
  erros.push(...errosDetalhe, ...errosEscrow);
  const liberacoes = await liberacoesP;

  const pedidos = orderSns.map((sn) => {
    if (reaproveitar.has(sn)) return { ...reaproveitar.get(sn), statusLista: statusDaLista.get(sn) || reaproveitar.get(sn).statusLista, reaproveitado: true };
    return {
      orderSn: sn,
      statusLista: statusDaLista.get(sn) || null,
      detalhe: sem(detalhes.get(sn) || null, PESSOAIS_PEDIDO),
      escrow: escrows.has(sn) ? sem(escrows.get(sn).detalhe, PESSOAIS_ESCROW) : null,
      escrowOrigem: escrows.has(sn) ? escrows.get(sn).origem : null,
    };
  });

  return {
    versao: SNAPSHOT_VERSAO,
    extraidoEm: new Date(agoraSeg * 1000).toISOString(),
    competencia: periodo.chave,
    periodo,
    fuso: "America/Sao_Paulo (UTC-3)",
    recorte: "create_time",
    intervalo,
    conta,
    app,
    amostra: orderSns.length < todos.length ? { usados: orderSns.length, listados: todos.length } : null,
    cobertura: {
      pedidosListados: todos.length,
      pedidosNoSnapshot: pedidos.length,
      comDetalhe: pedidos.filter((p) => p.detalhe).length,
      comEscrow: pedidos.filter((p) => p.escrow).length,
      reaproveitados: pedidos.filter((p) => p.reaproveitado).length,
      pedidosComErro: [...new Set(erros.map((e) => e.orderSn).filter(Boolean))],
      liberacoesDisponiveis: liberacoes.disponivel,
      liberacoesConsultadasAte: new Date(liberacoes.consultadoAte * 1000).toISOString(),
      chamadasApi: Array.isArray(api.chamadas) ? api.chamadas.length : null,
      falhasApi: Array.isArray(api.chamadas) ? api.chamadas.filter((c) => !c.ok).length : null,
    },
    // Só observabilidade (não entra no cálculo): tempo total e por etapa,
    // contados do início da extração até o fim de cada uma.
    desempenho: {
      concorrencia: lim.concorrencia,
      duracaoMs: Date.now() - inicioMs,
      etapasMs,
    },
    pedidos,
    liberacoes,
    erros,
    avisos,
  };
}

module.exports = {
  extrairFechamentoShopee,
  intervaloDaCompetencia,
  janelas,
  SNAPSHOT_VERSAO,
  DETAIL_OPTIONAL_FIELDS,
  CONCORRENCIA_PADRAO,
  CONCORRENCIA_GLOBAL,
  criarApiLimitada,
  criarSemaforo,
  LIMITADOR_GLOBAL,
};
