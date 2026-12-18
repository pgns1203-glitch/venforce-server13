// Composição financeira Shopee (Financeiro V3) — leitura. Controller fino.
const servico = require("../services/shopee/composicao/composicaoService");
const { responderErro } = require("./shopeeFechamentoApiController");

const acao = (fn, campos) => async (req, res) => {
  try {
    servico.exigirAtiva();
    const b = req.body || {};
    const params = { clienteSlugRaw: req.params.cliente, clienteContaIdRaw: b.clienteContaId, periodoRaw: b.periodo, origem: b.origem, resultadoSha256Raw: b.resultadoSha256 };
    for (const c of campos) params[c] = b[c];
    const dados = await fn(params);
    res.set("Cache-Control", "no-store");
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
};

module.exports = {
  ficha: acao(servico.obterFicha, ["pedido"]),
  pedidos: acao(servico.listarPedidos, ["filtros", "produto"]),
  produto: acao(servico.obterProduto, ["produto"]),
  populacoes: acao(servico.obterPopulacoes, []),
  verificacoes: acao(servico.obterVerificacoes, []),
  comparar: acao(servico.comparar, ["a", "b"]),
  conferir: acao(servico.conferirCalculo, ["pedido", "produto", "entrada"]),
};
