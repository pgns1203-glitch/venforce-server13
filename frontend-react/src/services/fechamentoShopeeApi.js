// frontend-react/src/services/fechamentoShopeeApi.js
//
// Modo "API Shopee" do Financeiro V3. O servidor é a única fonte dos números
// (a tela nunca recalcula):
//   GET  .../shopee/fechamento-api/status            autorização, base, última extração gravada
//   POST .../shopee/fechamento-api                   processa: origem "salva" (sem Shopee) ou "shopee" (nova extração)
//   POST .../shopee/fechamento-api/salvar            grava cálculo + entrega (confere a impressão)
//   GET  .../shopee/fechamento-api/calculos/:id      reabre um fechamento salvo (mesmos números)
// O Excel NÃO vem no processamento nem na reabertura (eram ~4,75 MB em base64
// por resposta): baixarPlanilhaShopeeApi pede o arquivo só no clique.
// Rotas: admin (ou gestor com flag) + carteira + conta piloto.

import { chamar } from "./fechamentoViaApiApi.js";
import { API_BASE, getToken, irParaLogin } from "./apiClient.js";
import { FechamentoApiError } from "./financeiroFechamentoApi.js";

const base = (clienteSlug) => `/financeiro/${encodeURIComponent(clienteSlug)}/shopee/fechamento-api`;
const campo = (v) => (v === null || v === undefined ? "" : String(v));

// Ajustes vão como digitados: vazio = NÃO informado (o backend mantém o
// resultado final pendente), nunca "0" inventado pela tela.
function corpoAjustes(ajustes = {}) {
  return {
    ads: campo(ajustes.ads),
    venforce: campo(ajustes.venforce),
    affiliates: campo(ajustes.affiliates),
    fullCost: campo(ajustes.fullCost),
  };
}

// → { ok, marketplace, periodo, conta, app: { configurado, faltando },
//     grant: { status, shopId, accessTokenExpiraEm, vencido } | null,
//     base: { vinculada, ... }, ultimaExtracao: {...} | null, pronto }
export function obterStatusFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo) });
  return chamar(`${base(clienteSlug)}/status?${query}`, { signal });
}

// origem "salva" = extração já gravada (não consulta a Shopee);
// origem "shopee" = nova extração (consulta a Shopee e grava).
export function processarFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo, ajustes = {}, origem = "shopee", extracaoId = null }, { signal } = {}) {
  return chamar(base(clienteSlug), {
    metodo: "POST",
    signal,
    corpo: {
      clienteContaId,
      periodo,
      origem,
      ...(extracaoId ? { extracaoId } : {}),
      ...corpoAjustes(ajustes),
      // Excel sob demanda (baixarPlanilhaShopeeApi). O servidor ainda manda
      // o Excel junto quando a extração não ficou gravada.
      excel: false,
    },
  });
}

// O servidor recalcula e só grava se a impressão bater com o que está na
// tela. 409 ENTREGA_JA_EXISTE → FechamentoApiError com entregaId/publicado.
export function salvarFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo, ajustes = {}, extracaoId, resultadoSha256, substituir = false }, { signal } = {}) {
  return chamar(`${base(clienteSlug)}/salvar`, {
    metodo: "POST",
    signal,
    corpo: {
      clienteContaId,
      periodo,
      extracaoId,
      resultadoSha256,
      ...corpoAjustes(ajustes),
      ...(substituir ? { substituir: true } : {}),
    },
  });
}

// Fechamento salvo: mesmo resultado (base congelada). Excel: baixarPlanilhaShopeeApi.
export function obterCalculoShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo) });
  return chamar(`${base(clienteSlug)}/calculos/${encodeURIComponent(calculoId)}?${query}`, { signal });
}

// Download autenticado que devolve o arquivo (Blob); erro no mesmo envelope
// JSON dos outros endpoints.
async function chamarArquivo(caminho, { metodo = "GET", corpo, signal } = {}) {
  const token = getToken();
  if (!token) {
    irParaLogin();
    throw new FechamentoApiError("Sessão expirada.", { status: 401, codigo: "nao_autenticado" });
  }
  let resposta;
  try {
    resposta = await fetch(`${API_BASE}${caminho}`, {
      method: metodo,
      signal,
      headers: { Authorization: `Bearer ${token}`, ...(corpo ? { "Content-Type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    throw new FechamentoApiError("Não foi possível falar com o servidor. Verifique a conexão.", { status: 0, codigo: "rede" });
  }
  if (resposta.status === 401) {
    irParaLogin();
    throw new FechamentoApiError("Sessão expirada. Faça login novamente.", { status: 401, codigo: "nao_autenticado" });
  }
  if (!resposta.ok) {
    let dados = null;
    try {
      dados = await resposta.json();
    } catch {
      dados = null;
    }
    throw new FechamentoApiError(dados?.error || dados?.erro || `Falha ao baixar a planilha (HTTP ${resposta.status}).`, {
      status: resposta.status,
      codigo: dados?.code || "erro_api",
    });
  }
  return resposta.blob();
}

// Excel do resultado em tela, gerado só no clique:
//   • fechamento salvo (calculoId) → GET .../calculos/:id?formato=xlsx (base congelada);
//   • resultado processado → recalcula da MESMA extração gravada com os ajustes
//     enviados e confere a impressão: se a base mudou desde o processamento, o
//     servidor recusa (409 RESULTADO_DIVERGENTE) em vez de entregar outra planilha.
export function baixarPlanilhaShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId = null, extracaoId = null, ajustes = {}, resultadoSha256 = null }, { signal } = {}) {
  if (calculoId) {
    const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo), formato: "xlsx" });
    return chamarArquivo(`${base(clienteSlug)}/calculos/${encodeURIComponent(calculoId)}?${query}`, { signal });
  }
  return chamarArquivo(`${base(clienteSlug)}?formato=xlsx`, {
    metodo: "POST",
    signal,
    corpo: { clienteContaId, periodo, origem: "salva", extracaoId, resultadoSha256Esperado: resultadoSha256, ...corpoAjustes(ajustes) },
  });
}
