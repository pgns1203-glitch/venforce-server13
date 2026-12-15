// frontend-react/src/services/fechamentoShopeeApi.js
//
// Modo "API Shopee" do Financeiro V3. O servidor é a única fonte dos números
// (a tela nunca recalcula):
//   GET  .../shopee/fechamento-api/status            autorização, base, última extração gravada
//   POST .../shopee/fechamento-api                   processa: origem "salva" (sem Shopee) ou "shopee" (nova extração)
//   POST .../shopee/fechamento-api/salvar            grava cálculo + entrega (confere a impressão)
//   GET  .../shopee/fechamento-api/calculos/:id      reabre um fechamento salvo (mesmos números)
//   GET  .../shopee/fechamento-api/versoes           versões salvas (cálculos) + o que está salvo hoje
//   GET  .../shopee/fechamento-api/versoes/comparar  o que mudou entre duas versões (vendas/custos/ajustes)
// O Excel NÃO vem no processamento nem na reabertura (eram ~4,75 MB em base64
// por resposta): baixarPlanilhaShopeeApi pede o arquivo só no clique.
// Rotas: admin (ou gestor com flag) + carteira + conta piloto.

import { chamar } from "./fechamentoViaApiApi.js";
import { API_BASE, getToken, irParaLogin } from "./apiClient.js";
import { FechamentoApiError } from "./financeiroFechamentoApi.js";

const base = (clienteSlug) => `/financeiro/${encodeURIComponent(clienteSlug)}/shopee/fechamento-api`;
const campo = (v) => (v === null || v === undefined ? "" : String(v));

// Ajustes vão como digitados: vazio = NÃO informado (não desconta e não deixa
// o resultado final pendente), nunca "0" inventado pela tela. Taxa Venforce
// retirada dos fechamentos: não é enviada.
function corpoAjustes(ajustes = {}) {
  return {
    ads: campo(ajustes.ads),
    affiliates: campo(ajustes.affiliates),
    fullCost: campo(ajustes.fullCost),
    ...(ajustes.visaoFinanceira ? { visaoFinanceira: ajustes.visaoFinanceira } : {}),
  };
}

// → { ok, marketplace, periodo, conta, app: { configurado, faltando },
//     grant: { status, shopId, accessTokenExpiraEm, vencido } | null,
//     base: { vinculada, ... }, ultimaExtracao: {...} | null, pronto }
export function obterStatusFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo) });
  return chamar(`${base(clienteSlug)}/status?${query}`, { signal });
}

// Ads automático: investimento CONSUMIDO (histórico diário gravado no servidor +
// coleta incremental). Só competência YYYY-MM. `atualizar` = ↻ (consulta a Shopee
// de novo, respeitando o intervalo mínimo do servidor).
export function obterAdsShopeeApi({ clienteSlug, clienteContaId, periodo, atualizar = false }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo) });
  if (atualizar) query.set("atualizar", "1");
  return chamar(`${base(clienteSlug)}/ads?${query}`, { signal });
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
// Rascunho legado (planilha) salvo: 409 SUBSTITUICAO_LEGADO_SEM_CONFIRMACAO
// até `confirmarSubstituicaoLegado`.
export function salvarFechamentoShopeeApi(
  { clienteSlug, clienteContaId, periodo, ajustes = {}, extracaoId, resultadoSha256, calculoOrigemId, substituir = false, confirmarSubstituicaoLegado = false },
  { signal } = {}
) {
  return chamar(`${base(clienteSlug)}/salvar`, {
    metodo: "POST",
    signal,
    corpo: {
      clienteContaId,
      periodo,
      extracaoId,
      resultadoSha256,
      ...(calculoOrigemId ? { calculoOrigemId } : {}),
      ...corpoAjustes(ajustes),
      ...(substituir ? { substituir: true } : {}),
      ...(confirmarSubstituicaoLegado ? { confirmarSubstituicaoLegado: true } : {}),
    },
  });
}

// Tornar vigente uma versão já salva: o servidor reproduz o cálculo gravado
// (base congelada) e confere a impressão; nenhum cálculo novo é criado.
export function restaurarVersaoShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId, resultadoSha256, confirmarSubstituicaoLegado = false }, { signal } = {}) {
  return chamar(`${base(clienteSlug)}/salvar`, {
    metodo: "POST",
    signal,
    corpo: {
      clienteContaId,
      periodo,
      restaurarCalculoId: calculoId,
      resultadoSha256,
      substituir: true,
      ...(confirmarSubstituicaoLegado ? { confirmarSubstituicaoLegado: true } : {}),
    },
  });
}

// → { versoes: [{ numero, id, criadoEm, criadoPor, extracao, base, ajustes, resumo, vigente, mudancas }], entregaAtual }
export function listarVersoesShopeeApi({ clienteSlug, clienteContaId, periodo }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo) });
  return chamar(`${base(clienteSlug)}/versoes?${query}`, { signal });
}

// → { de, para, totais, vendas, custos, ajustes }
export function compararVersoesShopeeApi({ clienteSlug, clienteContaId, periodo, de, para }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo), de: String(de), para: String(para) });
  return chamar(`${base(clienteSlug)}/versoes/comparar?${query}`, { signal });
}

// Fechamento salvo: mesmo resultado (base congelada). Excel: baixarPlanilhaShopeeApi.
export function obterCalculoShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId, visaoFinanceira }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo) });
  if (visaoFinanceira) query.set("visaoFinanceira", visaoFinanceira);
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
export function baixarPlanilhaShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId = null, visaoFinanceira, extracaoId = null, ajustes = {}, resultadoSha256 = null }, { signal } = {}) {
  if (calculoId) {
    const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo), formato: "xlsx" });
    if (visaoFinanceira) query.set("visaoFinanceira", visaoFinanceira);
    if (resultadoSha256) query.set("resultadoSha256Esperado", resultadoSha256);
    return chamarArquivo(`${base(clienteSlug)}/calculos/${encodeURIComponent(calculoId)}?${query}`, { signal });
  }
  return chamarArquivo(`${base(clienteSlug)}?formato=xlsx`, {
    metodo: "POST",
    signal,
    corpo: { clienteContaId, periodo, origem: "salva", extracaoId, resultadoSha256Esperado: resultadoSha256, ...corpoAjustes(ajustes) },
  });
}

// ── Custos na base oficial (E4) ────────────────────────────────────────────
// A base é a vinculada à Conta (resolvida no servidor, a mesma do fechamento).
// → { base, contas: [{ cliente, conta, contaId }], custos: [{ item, model, atual: { custo, imposto } | null, conflito }] }
export function consultarCustosShopeeApi({ clienteSlug, clienteContaId, periodo, itens }, { signal } = {}) {
  return chamar(`${base(clienteSlug)}/custos/consultar`, { metodo: "POST", signal, corpo: { clienteContaId, periodo, itens } });
}

// Grava o lote numa transação (tudo ou nada). itens: [{ item, model, custo, custoAnterior }].
// 409 CUSTO_MUDOU quando o custo da base mudou desde a consulta.
export function aplicarCustosShopeeApi({ clienteSlug, clienteContaId, periodo, itens }, { signal } = {}) {
  return chamar(`${base(clienteSlug)}/custos/aplicar`, { metodo: "POST", signal, corpo: { clienteContaId, periodo, itens } });
}

// ── Cenários (E3/E6) ─────────────────────────────────────────────────────────
// Sempre sobre uma versão SALVA (calculoId). O servidor recalcula com o MESMO
// motor, a extração e a base congeladas; nada grava na versão, na base ou na
// Shopee. `parametros` vai esparso (só o que foi simulado).
export function simularCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId, parametros = {} }, { signal } = {}) {
  return chamar(`${base(clienteSlug)}/cenarios/simular`, { metodo: "POST", signal, corpo: { clienteContaId, periodo, calculoId, parametros } });
}

export function salvarCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId, parametros, nome, resultadoSha256, tipo = "fechamento" }, { signal } = {}) {
  return chamar(`${base(clienteSlug)}/cenarios`, { metodo: "POST", signal, corpo: { clienteContaId, periodo, calculoId, parametros, nome, resultadoSha256, tipo } });
}

export function listarCenariosShopeeApi({ clienteSlug, clienteContaId, periodo, arquivados = false, tipo = null }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo), ...(arquivados ? { arquivados: "1" } : {}), ...(tipo ? { tipo } : {}) });
  return chamar(`${base(clienteSlug)}/cenarios?${query}`, { signal });
}

export function abrirCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, cenarioId }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo) });
  return chamar(`${base(clienteSlug)}/cenarios/${encodeURIComponent(cenarioId)}?${query}`, { signal });
}

// { nome } ou { arquivado: true|false }
export function atualizarCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, cenarioId, ...mudancas }, { signal } = {}) {
  return chamar(`${base(clienteSlug)}/cenarios/${encodeURIComponent(cenarioId)}`, { metodo: "PATCH", signal, corpo: { clienteContaId, periodo, ...mudancas } });
}

// ── Preços (E5) — simulação apenas; nunca altera preço na Shopee ────────────
// parametros: { regras: [{ tipo: percentual|valor|preco|margem, valor, itens: ["item|model"] }] }
export function simularPrecosShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId, parametros = {} }, { signal } = {}) {
  return chamar(`${base(clienteSlug)}/precos/simular`, { metodo: "POST", signal, corpo: { clienteContaId, periodo, calculoId, parametros } });
}

// Taxa efetiva por produto nas versões salvas da conta (até 6 competências).
export function validarPrecosShopeeApi({ clienteSlug, clienteContaId, periodo }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo) });
  return chamar(`${base(clienteSlug)}/precos/validacao?${query}`, { signal });
}
