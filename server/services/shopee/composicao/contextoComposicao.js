// Abre a ORIGEM da composição: um cálculo salvo (base congelada) ou o
// resultado recém-processado (extração gravada + base atual). Mesmo isolamento
// do fechamento (cliente → Conta → competência) ANTES de qualquer leitura.
//
// A base pronta fica em memória por alguns minutos: abrir várias fichas do
// mesmo fechamento não relê nem recalcula a extração. A chave inclui Conta,
// extração, custos, ajustes e metodologia — nunca só cliente ou período.
const fechamento = require("../fechamento/fechamentoShopeeApiService");
const { impressaoResultado, stableStringify } = require("../fechamento/fechamentoShopeeApiRepository");
const { prepararBase } = require("./ajustes");
const crypto = require("crypto");

const TTL_MS = 10 * 60 * 1000;
const LIMITE_PEDIDOS = 8000;
const cache = new Map(); // chave → { base, sha, pedidos, expira }

function erro(status, message, code) {
  const e = new Error(message);
  e.statusCode = status;
  e.code = code;
  return e;
}

const hash = (o) => crypto.createHash("sha256").update(stableStringify(o)).digest("hex");

function guardar(chave, item, agora) {
  for (const [k, v] of cache) if (v.expira <= agora) cache.delete(k);
  cache.set(chave, item);
  let total = [...cache.values()].reduce((t, v) => t + v.pedidos, 0);
  for (const [k, v] of cache) {
    if (total <= LIMITE_PEDIDOS || k === chave) continue;
    cache.delete(k);
    total -= v.pedidos;
  }
}

function lerCache(chave, agora) {
  const x = cache.get(chave);
  if (!x || x.expira <= agora) { cache.delete(chave); return null; }
  cache.delete(chave); // reinsere no fim: descarte por uso mais antigo
  cache.set(chave, x);
  return x;
}

// origem: { calculoId, visaoFinanceira? } | { extracaoId, ads, affiliates, fullCost, visaoFinanceira? }
async function abrirComposicao({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, origem = {}, resultadoSha256Raw = null }, depsOverride = {}) {
  const deps = { ...fechamento.defaultDeps(), ...depsOverride };
  const ctx = await fechamento.resolverContexto({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const agora = deps.now();
  const o = origem && typeof origem === "object" ? origem : {};
  const salvo = o.calculoId !== undefined && o.calculoId !== null && o.calculoId !== "";
  const visao = fechamento.validarVisao(o.visaoFinanceira);
  let item, meta, custos, calculo = null;

  if (salvo) {
    const chave = `c|${ctx.conta.id}|${ctx.competencia}|${o.calculoId}|${visao || ""}`;
    item = lerCache(chave, agora);
    if (!item) {
      const x = await fechamento.carregarCalculoComExtracao(ctx, o.calculoId, deps);
      const v = fechamento.selecionarVisao(x.calculo, x.lida.snapshot, visao);
      item = {
        base: prepararBase({ snapshot: x.lida.snapshot, costMap: v.custos.costMap, ajustes: v.ajustes, metodologia: v.metodologia, resultado: v.resultado }),
        sha: v.sha, meta: x.lida.meta, custos: { nome: v.custos.base ? v.custos.base.nome : null, congelada: true },
        calculo: { id: x.calculo.id, criadoEm: x.calculo.criadoEm, versaoCalculo: x.calculo.versaoCalculo },
        pedidos: x.lida.snapshot.pedidos.length, expira: agora + TTL_MS,
      };
      guardar(chave, item, agora);
    }
    ({ meta, custos, calculo } = item);
  } else {
    if (!o.extracaoId) throw erro(400, "Informe o cálculo salvo ou a extração processada.", "ORIGEM_OBRIGATORIA");
    const ajustes = fechamento.parseAjustes(o);
    // A base atual é relida SEMPRE: custo alterado muda a chave.
    const c = await fechamento.resolverCustos(ctx, deps);
    const chave = `x|${ctx.conta.id}|${ctx.competencia}|${Number(o.extracaoId)}|${hash({ ajustes, custos: c.costRows, erro: c.erro })}`;
    item = lerCache(chave, agora);
    if (!item) {
      const lida = await fechamento.carregarExtracaoSalva(ctx, o.extracaoId, deps);
      const resultado = fechamento.calcular(lida.snapshot, c, ajustes);
      item = {
        base: prepararBase({ snapshot: lida.snapshot, costMap: c.costMap, ajustes, metodologia: resultado.summary.versaoCalculo, resultado }),
        sha: impressaoResultado(resultado), meta: lida.meta, custos: { nome: c.base ? c.base.nome : null, congelada: false },
        pedidos: lida.snapshot.pedidos.length, expira: agora + TTL_MS,
      };
      guardar(chave, item, agora);
    }
    ({ meta, custos } = item);
  }
  // A ficha só explica o número que está na tela.
  if (resultadoSha256Raw && String(resultadoSha256Raw) !== item.sha) {
    throw erro(409, "O resultado mudou desde que esta tela foi aberta (custos ou ajustes). Processe ou reabra o fechamento.", "RESULTADO_DIVERGENTE");
  }
  return {
    ctx, base: item.base, meta, custos, calculo, sha: item.sha,
    identidade: {
      cliente: ctx.cliente.nome || ctx.cliente.slug, conta: ctx.conta.nome, contaId: ctx.conta.id, marketplace: "shopee", competencia: ctx.competencia,
      extracaoId: meta.id, extraidoEm: meta.extraidoEm, calculoId: calculo ? calculo.id : null, metodologia: item.base.metodologia,
      visao: item.base.ajustes.visaoFinanceira || "concluidas", modo: "original", baseCustos: custos.nome, baseCongelada: custos.congelada, resultadoSha256: item.sha,
    },
  };
}

module.exports = { abrirComposicao, erro, _limparCache: () => cache.clear(), _cache: cache };
