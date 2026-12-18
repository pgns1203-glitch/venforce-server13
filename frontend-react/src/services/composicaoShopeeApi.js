// frontend-react/src/services/composicaoShopeeApi.js
//
// Composição financeira Shopee por produto e pedido (só leitura). O servidor
// lê a extração gravada e o mesmo motor do fechamento; a tela não recalcula.
//   POST .../shopee/fechamento-api/composicao/{ficha|pedidos|produto|populacoes|verificacoes|comparar|conferir}
import { chamar } from "./fechamentoViaApiApi.js";

export function consultarComposicao(acao, { clienteSlug, ...corpo }, { signal } = {}) {
  return chamar(`/financeiro/${encodeURIComponent(clienteSlug)}/shopee/fechamento-api/composicao/${acao}`, { metodo: "POST", corpo, signal });
}

// De onde sai a composição: o MESMO resultado que está na tela. Salvo → cálculo
// congelado; processado → extração gravada + ajustes enviados.
export function origemDaComposicao(pv) {
  if (!pv?.extracao?.id || pv.marketplace !== "shopee") return null;
  const calculoId = pv.calculoOrigemId ?? pv.calculo?.id ?? null;
  const visaoFinanceira = pv.summary?.visaoFinanceira || "concluidas";
  if (calculoId) return { calculoId, visaoFinanceira };
  const a = pv.ajustesEnviados || {};
  return { extracaoId: pv.extracao.id, ads: a.ads ?? "", affiliates: a.affiliates ?? "", fullCost: a.fullCost ?? "", visaoFinanceira };
}
