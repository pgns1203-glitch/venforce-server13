// frontend-react/src/utils/financeiro/simuladorShopee.js
//
// Simulador de cenários Shopee (E3): só monta os parâmetros e as linhas de
// comparação. A conta é do servidor (mesmo motor); a tela nunca recalcula.

export const FORM_VAZIO = Object.freeze({
  ads: "",
  fullCost: "",
  despesasAdicionais: "",
  aliquotaModo: "base", // "base" (por SKU) | "unica"
  aliquotaImposto: "",
  custoEmMassaPercent: "",
  custos: {}, // chave item|model → texto do custo
});

const vazio = (v) => v === null || v === undefined || String(v).trim() === "";

export function chaveProduto(itemId, modelId) {
  const m = modelId === null || modelId === undefined || String(modelId) === "0" ? "" : String(modelId);
  return `${String(itemId ?? "")}|${m}`;
}

// Form → parâmetros esparsos (vazio = não simulado, nunca zero).
export function parametrosDoForm(form) {
  const f = form || FORM_VAZIO;
  const p = {};
  for (const k of ["ads", "fullCost", "despesasAdicionais", "custoEmMassaPercent"]) {
    if (!vazio(f[k])) p[k] = String(f[k]).trim();
  }
  if (f.aliquotaModo === "unica" && !vazio(f.aliquotaImposto)) p.aliquotaImposto = String(f.aliquotaImposto).trim();
  const custos = Object.entries(f.custos || {})
    .filter(([, v]) => !vazio(v))
    .map(([k, v]) => {
      const [itemId, modelId] = k.split("|");
      return { itemId, modelId, custo: String(v).trim() };
    });
  if (custos.length) p.custos = custos;
  return p;
}

// Parâmetros gravados (números) → form (texto pt-BR), para reabrir um cenário.
export function formDosParametros(parametros) {
  const p = parametros || {};
  const txt = (v) => (v === null || v === undefined ? "" : String(v).replace(".", ","));
  const custos = {};
  for (const c of p.custos || []) custos[chaveProduto(c.itemId, c.modelId)] = txt(c.custo);
  return {
    ...FORM_VAZIO,
    ads: txt(p.ads),
    fullCost: txt(p.fullCost),
    despesasAdicionais: txt(p.despesasAdicionais),
    aliquotaModo: p.aliquotaImposto !== undefined ? "unica" : "base",
    aliquotaImposto: txt(p.aliquotaImposto),
    custoEmMassaPercent: txt(p.custoEmMassaPercent),
    custos,
  };
}

export function mesmosParametros(a, b) {
  return JSON.stringify(a || {}) === JSON.stringify(b || {});
}

// Linhas do comparativo (valores do servidor). `tipo`: moeda | fracao.
export const LINHAS_RESUMO = [
  { k: "receita", rotulo: "Receita após cupons", tipo: "moeda" },
  { k: "cmv", rotulo: "CMV", tipo: "moeda" },
  { k: "impostos", rotulo: "Impostos", tipo: "moeda" },
  { k: "lc", rotulo: "Lucro de contribuição (LC)", tipo: "moeda", destaque: true },
  { k: "mc", rotulo: "Margem de contribuição (MC)", tipo: "fracao" },
  { k: "ads", rotulo: "Ads", tipo: "moeda", despesa: true },
  { k: "fullCost", rotulo: "FULL", tipo: "moeda", despesa: true },
  { k: "despesasAdicionais", rotulo: "Despesas adicionais", tipo: "moeda", despesa: true },
  { k: "resultadoFinal", rotulo: "Resultado final", tipo: "moeda", destaque: true },
  { k: "margemFinal", rotulo: "Margem final", tipo: "fracao" },
];

export function delta(a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  const d = Number(b) - Number(a);
  return Number.isFinite(d) ? Math.round(d * 10000) / 10000 : null;
}
