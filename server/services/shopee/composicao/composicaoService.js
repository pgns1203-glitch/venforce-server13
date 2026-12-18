// Composição financeira por produto e pedido — SÓ LEITURA. Não grava, não
// chama a Shopee e não recalcula com regra própria (ver ajustes/consultas).
const { abrirComposicao, erro } = require("./contextoComposicao");
const { abrirPedido } = require("./ajustes");
const C = require("./consultas");
const { fichaDoPedido } = require("./ficha");
const { compararComponentes, alertasDeComparacao, conferir } = require("./comparacao");
const { COMPONENTES } = require("./componentes");

const r = (c) => (c === null || c === undefined ? null : c / 100);
const inteiro = (v, padrao, min, max) => { const n = Number(v); return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : padrao; };
const numero = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const habilitada = (env = process.env) => String(env.FINANCEIRO_V3_COMPOSICAO || "").trim().toLowerCase() !== "false";

function exigirAtiva(env) {
  if (!habilitada(env)) throw erro(503, "Composição financeira desligada neste ambiente.", "COMPOSICAO_DESLIGADA");
}

function pedidoValido(raw) {
  const sn = String(raw || "").trim();
  if (!/^[A-Za-z0-9]{6,40}$/.test(sn)) throw erro(400, "ID do pedido inválido.", "PEDIDO_INVALIDO");
  return sn;
}
function produtoValido(p) {
  const itemId = String((p && p.itemId) || "").trim();
  if (!/^\d{1,20}$/.test(itemId)) throw erro(400, "ID do item inválido.", "PRODUTO_INVALIDO");
  const modelId = p.modelId === undefined || p.modelId === null ? null : String(p.modelId).trim();
  if (modelId !== null && !/^\d{0,20}$/.test(modelId)) throw erro(400, "ID do model inválido.", "PRODUTO_INVALIDO");
  return { itemId, modelId };
}

function ficha(x, sn) {
  const f = fichaDoPedido(x.base, null, sn, { meta: x.meta, custos: x.custos });
  if (!f) throw erro(404, "Pedido não encontrado nesta extração (confira a competência: o mês é o da criação do pedido).", "PEDIDO_NAO_ENCONTRADO");
  return f;
}

async function obterFicha(params, deps) {
  const x = await abrirComposicao(params, deps);
  return { ok: true, identidade: x.identidade, ficha: ficha(x, pedidoValido(params.pedido)) };
}

// Lista paginada no servidor: todos os pedidos, ou só a parcela de um produto.
async function listarPedidos(params, deps) {
  const x = await abrirComposicao(params, deps);
  const f = params.filtros && typeof params.filtros === "object" ? params.filtros : {};
  const grupo = f.grupo ? String(f.grupo) : "todos";
  if (!C.GRUPO[grupo]) throw erro(400, "Filtro desconhecido.", "FILTRO_INVALIDO");
  let linhas;
  if (params.produto) {
    const p = produtoValido(params.produto);
    linhas = C.parcelasDoProduto(x.base, null, (l) => l.item === p.itemId && (p.modelId === null || l.model === p.modelId)).map((y) => y.resumo);
  } else if (grupo === "diferenca_visoes") linhas = C.diferencaEntreVisoes(x.base);
  else linhas = C.indicePedidos(x.base);
  const { lista, ctx } = C.filtrarPedidos(x.base, linhas, {
    ...f, grupo, busca: f.busca, valorMin: numero(f.valorMin) ?? undefined, valorMax: numero(f.valorMax) ?? undefined, semente: inteiro(f.semente, 1, 1, 1e6),
  });
  const porPagina = inteiro(f.porPagina, 50, 10, 200);
  const paginas = Math.max(1, Math.ceil(lista.length / porPagina));
  const pagina = inteiro(f.pagina, 1, 1, paginas);
  return { ok: true, identidade: x.identidade, total: lista.length, pagina, paginas, porPagina, totais: C.totais(lista), comissoesObservadas: ctx.distribuicao, pedidos: lista.slice((pagina - 1) * porPagina, pagina * porPagina) };
}

async function obterProduto(params, deps) {
  const x = await abrirComposicao(params, deps);
  const p = produtoValido(params.produto);
  const c = C.composicaoDoProduto(x.base, null, p);
  if (!c) throw erro(404, "Produto não encontrado nesta extração.", "PRODUTO_NAO_ENCONTRADO");
  const l = x.base.linhas.find((y) => y.item === p.itemId && (p.modelId === null || y.model === p.modelId));
  const info = abrirPedido(x.base, l.sn).linhas[l.i];
  return { ok: true, identidade: x.identidade, produto: { ...p, sku: info.sku, produto: info.produto, variacao: p.modelId === null ? null : info.variacao }, ...c, variacoes: C.variacoesDoAnuncio(x.base, null, p.itemId) };
}

async function obterPopulacoes(params, deps) {
  const x = await abrirComposicao(params, deps);
  return { ok: true, identidade: x.identidade, ...C.populacoes(x.base, C.indicePedidos(x.base)) };
}

async function obterVerificacoes(params, deps) {
  const x = await abrirComposicao(params, deps);
  return { ok: true, identidade: x.identidade, verificacoes: C.verificacoes(x.base, x.meta) };
}

// Um lado da comparação. Pedido com vários itens pode ser comparado pela linha.
function ladoPedido(x, alvo) {
  const f = ficha(x, pedidoValido(alvo.pedido));
  return {
    tipo: "pedido", rotulo: f.pedido, componentes: f.componentes,
    contexto: {
      competencia: x.identidade.competencia, variacao: f.itens.map((i) => i.variacao).join(" + "), sku: f.itens.map((i) => i.sku).join(" + "), quantidade: f.resumo.unidades,
      status: f.status, situacao: f.situacaoRepasse, afiliado: !!f.resumo.afiliados, itens: f.itens.length,
    },
  };
}

function ladoMediana(x, sn) {
  const w = abrirPedido(x.base, sn);
  if (w.linhas.length !== 1) throw erro(422, "A mediana da variação só compara pedidos de um item.", "MEDIANA_INDISPONIVEL");
  const m = C.medianaDaVariacao(x.base, w);
  if (!m.valores) throw erro(422, "Nenhum outro pedido comparável desta variação na competência.", "SEM_AMOSTRA");
  const comps = COMPONENTES.filter((c) => m.valores[c.id] !== undefined).map((c) => ({ id: c.id, grupo: c.grupo, rotulo: c.rotulo, papel: c.papel, sinal: c.sinal, valor: r(m.valores[c.id]), efeito: m.valores[c.id] === null ? null : r(c.sinal * m.valores[c.id]) }));
  return { tipo: "mediana", rotulo: `Mediana de ${m.amostra} pedido(s)`, componentes: comps, amostra: m.amostra, excluidos: m.excluidos, contexto: null };
}

function ladoProduto(x, alvo) {
  const p = produtoValido(alvo);
  const c = C.composicaoDoProduto(x.base, null, p);
  if (!c) throw erro(404, "Produto não encontrado nesta extração.", "PRODUTO_NAO_ENCONTRADO");
  return { tipo: "produto", rotulo: [p.itemId, p.modelId].filter(Boolean).join(" · "), componentes: c.componentes, contexto: { competencia: x.identidade.competencia, quantidade: c.resumo.unidades, itens: 1 } };
}

async function comparar(params, deps) {
  const x = await abrirComposicao(params, deps);
  const { a, b } = params;
  if (!a || !b) throw erro(400, "Informe os dois lados da comparação.", "COMPARACAO_INVALIDA");
  const lado = (l) => (l.tipo === "produto" ? ladoProduto(x, l) : l.tipo === "mediana" ? ladoMediana(x, pedidoValido(a.pedido)) : ladoPedido(x, l));
  const A = lado(a), B = lado(b);
  if ((A.tipo === "produto") !== (B.tipo === "produto")) throw erro(400, "Compare pedido com pedido ou produto com produto.", "COMPARACAO_INVALIDA");
  const qa = A.contexto.quantidade, qb = B.contexto ? B.contexto.quantidade : qa;
  const porUnidade = A.tipo === "produto" || (qa !== qb && qa > 0 && qb > 0);
  const c = compararComponentes(A.componentes, B.componentes, porUnidade ? { divisorA: qa || 1, divisorB: qb || 1 } : {});
  // As medianas são independentes por componente: não se somam.
  if (B.tipo === "mediana") { c.explicacaoRepasse.residual = null; if (c.explicacaoLc) c.explicacaoLc.residual = null; }
  const limpo = ({ componentes: _c, ...l }) => l;
  return { ok: true, identidade: x.identidade, a: limpo(A), b: limpo(B), porUnidade, alertas: B.contexto ? alertasDeComparacao(A.contexto, B.contexto) : [], ...c };
}

// "Conferir cálculo": compara e devolve; nada é gravado.
async function conferirCalculo(params, deps) {
  const x = await abrirComposicao(params, deps);
  let alvo;
  if (params.produto) {
    const p = produtoValido(params.produto);
    const c = C.composicaoDoProduto(x.base, null, p);
    if (!c) throw erro(404, "Produto não encontrado nesta extração.", "PRODUTO_NAO_ENCONTRADO");
    alvo = { componentes: c.componentes, pedido: null, repasseSituacao: c.componentes.find((y) => y.id === "comissao").maturidade === "previsto" ? "previsto" : "liquidado", custoCompleto: c.resumo.lc !== null };
  } else {
    const f = ficha(x, pedidoValido(params.pedido));
    alvo = { componentes: f.componentes, pedido: f.pedido, repasseSituacao: f.situacaoRepasse, custoCompleto: f.itens.every((i) => i.custo !== null) };
  }
  return { ok: true, identidade: x.identidade, conferencia: conferir(alvo, params.entrada && typeof params.entrada === "object" ? params.entrada : {}) };
}

module.exports = { habilitada, exigirAtiva, obterFicha, listarPedidos, obterProduto, obterPopulacoes, obterVerificacoes, comparar, conferirCalculo };
