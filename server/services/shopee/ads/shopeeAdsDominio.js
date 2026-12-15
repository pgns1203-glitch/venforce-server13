// Ads automático da Shopee — regras PURAS (sem rede, sem banco).
//
// Contrato provado em 15/12/2026 (sondas reais, contas 138 e 218):
//  • ads.get_all_cpc_ads_daily_performance (grant Marketing) devolve um array de
//    dias {date: "DD-MM-YYYY", expense, broad_gmv, broad_order, clicks, impression…};
//    `expense` = investimento CONSUMIDO do dia. Dia sem gasto vem com expense 0.
//  • Janela máxima de 30 dias (31 → error_date_range_too_long, provado); usamos 30.
//  • Histórico de ~6 meses (jun/2026 recusado em 15/12 com error_date_too_old).
//  • Soma das metades = mês inteiro; segunda leitura idêntica; sem duplicados.
// Recarga da carteira (SPM_DEDUCT "Recarga por compra de ADS") NÃO é investimento
// consumido: nunca entra aqui. Ausência de dado NUNCA vira zero.
const DIA_MS = 86400000;
const JANELA_DIAS = 30;
// Linhas só são "definitivas" 3 dias depois do dia (a Shopee ainda ajusta cliques inválidos).
const DIAS_PARA_DEFINITIVO = 3;

const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const iso = (d) => d.toISOString().slice(0, 10);

function competenciaValida(c) {
  return typeof c === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(c);
}

// Dias do mês (ISO) da competência YYYY-MM.
function diasDaCompetencia(competencia) {
  if (!competenciaValida(competencia)) throw new RangeError(`competência inválida: ${competencia}`);
  const [y, m] = competencia.split("-").map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => iso(new Date(Date.UTC(y, m - 1, i + 1))));
}

// Último dia FECHADO (ontem, horário de Brasília). Hoje nunca entra: está aberto.
function ultimoDiaFechado(nowMs) {
  const brt = new Date(Number(nowMs) - 3 * 3600000);
  return iso(new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate()) - DIA_MS));
}

const ddmmyyyy = (isoDia) => `${isoDia.slice(8, 10)}-${isoDia.slice(5, 7)}-${isoDia.slice(0, 4)}`;

function parseDataShopee(txt) {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(txt || ""));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])));
  const out = iso(d);
  return out === `${m[3]}-${m[2]}-${m[1]}` ? out : null;
}

// Dias a coletar: os esperados (≤ último fechado) que não têm linha, ou cuja
// linha ainda não é definitiva (coletada antes de data+3d).
function diasParaColetar({ esperados, linhasPorData, ultimoFechado }) {
  const alvo = [];
  for (const dia of esperados) {
    if (dia > ultimoFechado) continue;
    const l = linhasPorData.get(dia);
    if (!l) { alvo.push(dia); continue; }
    const limite = Date.parse(`${dia}T00:00:00Z`) + (1 + DIAS_PARA_DEFINITIVO) * DIA_MS;
    if (!(Date.parse(l.coletadoEm) >= limite)) alvo.push(dia);
  }
  return alvo;
}

// Janelas contíguas de até JANELA_DIAS dias cobrindo os dias-alvo (ordem ascendente).
function janelas(dias) {
  if (!dias.length) return [];
  const ord = [...dias].sort();
  const out = [];
  let ini = ord[0];
  const limite = (d) => iso(new Date(Date.parse(`${d}T00:00:00Z`) + (JANELA_DIAS - 1) * DIA_MS));
  let fimJanela = limite(ini);
  let ultimo = ini;
  for (const d of ord.slice(1)) {
    if (d > fimJanela) { out.push({ de: ini, ate: ultimo }); ini = d; fimJanela = limite(d); }
    ultimo = d;
  }
  out.push({ de: ini, ate: ultimo });
  return out;
}

// Interpreta a resposta da Shopee para UMA janela. Qualquer anomalia → null
// (a janela inteira fica sem dado; nada vira zero).
function interpretarJanela(resposta, { de, ate }) {
  const lista = Array.isArray(resposta) ? resposta : resposta && Array.isArray(resposta.list) ? resposta.list : null;
  if (!lista) return { linhas: null, motivo: "RESPOSTA_INVALIDA" };
  const vistos = new Set();
  const linhas = [];
  for (const d of lista) {
    const data = parseDataShopee(d && d.date);
    const gasto = Number(d && d.expense);
    if (!data || !Number.isFinite(gasto) || gasto < 0 || data < de || data > ate || vistos.has(data)) {
      return { linhas: null, motivo: "RESPOSTA_INVALIDA" };
    }
    vistos.add(data);
    const inteiro = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.trunc(Number(v)) : null);
    linhas.push({
      data,
      investimento: r2(gasto),
      gmvAds: Number.isFinite(Number(d.broad_gmv)) ? r2(d.broad_gmv) : null,
      pedidosAds: inteiro(d.broad_order),
      cliques: inteiro(d.clicks),
      impressoes: inteiro(d.impression),
    });
  }
  if (!linhas.length) return { linhas: null, motivo: "SEM_LINHAS" };
  return { linhas, motivo: null };
}

// Cobertura e totais da competência a partir das linhas guardadas.
function resumir({ competencia, linhas, ultimoFechado }) {
  const todos = diasDaCompetencia(competencia);
  const esperados = todos.filter((d) => d <= ultimoFechado);
  const porData = new Map(linhas.map((l) => [l.data, l]));
  const cobertos = esperados.filter((d) => porData.has(d));
  const total = r2(cobertos.reduce((a, d) => a + Number(porData.get(d).investimento), 0));
  const competenciaFechada = todos[todos.length - 1] <= ultimoFechado;
  const completo = esperados.length > 0 && cobertos.length === esperados.length;
  return {
    diasNoMes: todos.length,
    diasEsperados: esperados.length,
    diasCobertos: cobertos.length,
    diasSemDado: esperados.filter((d) => !porData.has(d)),
    competenciaFechada,
    completo,
    // O valor que PODE preencher o campo: só competência fechada e 100% coberta.
    investimentoAds: completo && competenciaFechada ? total : null,
    investimentoParcial: cobertos.length > 0 ? total : null,
    dias: cobertos.map((d) => ({ data: d, investimento: Number(porData.get(d).investimento) })),
  };
}

module.exports = { JANELA_DIAS, DIAS_PARA_DEFINITIVO, competenciaValida, diasDaCompetencia, ultimoDiaFechado, ddmmyyyy, parseDataShopee, diasParaColetar, janelas, interpretarJanela, resumir };
