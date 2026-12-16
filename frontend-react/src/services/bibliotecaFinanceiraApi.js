// frontend-react/src/services/bibliotecaFinanceiraApi.js
//
// Biblioteca Financeira (server/routes/financeiroBibliotecaRoutes.js): os
// documentos salvos do cliente (todos os marketplaces) e a organização deles.
// Só a organização é gravada (pastas, pasta do item, arquivado); nenhum
// documento financeiro muda.

import { requisitar } from "./apiClient.js";

const base = (clienteSlug) => `/financeiro/biblioteca/${encodeURIComponent(clienteSlug)}`;

export function listarBibliotecaFinanceira(clienteSlug, { signal } = {}) {
  return requisitar(base(clienteSlug), { signal });
}

export function criarPastaBiblioteca(clienteSlug, { nome, paiId = null }) {
  return requisitar(`${base(clienteSlug)}/pastas`, { metodo: "POST", body: { nome, paiId } });
}

// mudancas: { nome?, paiId? (null = raiz), arquivada? }
export function atualizarPastaBiblioteca(clienteSlug, pastaId, mudancas) {
  return requisitar(`${base(clienteSlug)}/pastas/${encodeURIComponent(pastaId)}`, { metodo: "PATCH", body: mudancas });
}

// mudancas: { pastaId? (null = só a organização automática), arquivado? }
export function organizarItemBiblioteca(clienteSlug, { tipo, id }, mudancas) {
  return requisitar(`${base(clienteSlug)}/itens`, { metodo: "PUT", body: { tipo, id, ...mudancas } });
}
