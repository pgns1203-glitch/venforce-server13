// Operações financeiras TIPADAS do modo de edição. Nada é fórmula livre: cada
// operação tem tipo, componente, operação, valor e um escopo que se resolve
// sobre a extração (imutável) — o conjunto atingido nunca muda depois.
const { componente } = require("./componentes");

const VERSAO_AJUSTES = "shopee-ajustes/1";
const MAX_OPERACOES = 400;
const MAX_CHAVES = 20000;

const OPERACOES = Object.freeze(["definir", "somar", "subtrair", "aumentar_pct", "reduzir_pct", "definir_pct", "zerar", "ignorar", "restaurar"]);
// Componentes que existem só na edição (não são linhas do catálogo).
const EXTRAS = Object.freeze({
  preco: { rotulo: "Preço de venda (unitário)", fase: 1 },
  quantidade: { rotulo: "Quantidade", fase: 1 },
  base_imposto: { rotulo: "Base do imposto", fase: 5 },
});
const FASE = Object.freeze({ comercial: 1, tarifas: 2, afiliados: 2, logistica: 2, financeiro: 2, interno: 5 });
const PERIODO = Object.freeze({ ads: "Ads", fullCost: "FULL", affiliates: "Afiliados complementares" });
const BASES_PERSONALIZADO = Object.freeze(["pedido", "unidade", "linha", "produto", "total", "periodo", "pct_receita", "pct_repasse"]);
const BASES_IMPOSTO = Object.freeze(["receita_bruta", "receita", "repasse"]);
const ESCOPOS = Object.freeze(["fechamento", "produtos", "anuncios", "skus", "pedidos", "linhas"]);

function erro(message, code = "OPERACAO_INVALIDA") {
  const e = new Error(message);
  e.statusCode = 400;
  e.code = code;
  return e;
}
const texto = (v, max) => String(v === null || v === undefined ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

function numero(v, rotulo, { min = -1e9, max = 1e9 } = {}) {
  if (typeof v === "boolean" || v === null || v === undefined || (typeof v === "string" && !v.trim())) throw erro(`${rotulo}: informe um valor (vazio não vira zero).`, "VALOR_AUSENTE");
  const n = Number(v);
  if (!Number.isFinite(n)) throw erro(`${rotulo}: valor inválido.`, "VALOR_INVALIDO");
  if (n < min || n > max) throw erro(`${rotulo}: fora do intervalo permitido (${min} a ${max}).`, "VALOR_FORA_DO_INTERVALO");
  return n;
}

const CHAVE = Object.freeze({
  produtos: /^\d{1,20}\|\d{0,20}$/,
  anuncios: /^\d{1,20}$/,
  skus: /^.{1,120}$/,
  pedidos: /^[A-Za-z0-9]{6,40}$/,
  linhas: /^[A-Za-z0-9]{6,40}#\d{1,3}$/,
});

function normalizarEscopo(raw) {
  const tipo = String((raw && raw.tipo) || "");
  if (!ESCOPOS.includes(tipo)) throw erro("Escopo da alteração inválido.", "ESCOPO_INVALIDO");
  if (tipo === "fechamento") return { tipo };
  const lista = Array.isArray(raw.chaves) ? raw.chaves : [];
  if (!lista.length) throw erro("Nenhum registro selecionado para a alteração.", "ESCOPO_VAZIO");
  if (lista.length > MAX_CHAVES) throw erro(`No máximo ${MAX_CHAVES} registros por alteração.`, "ESCOPO_GRANDE_DEMAIS");
  const chaves = [...new Set(lista.map((x) => String(x).trim()))].sort();
  for (const c of chaves) if (!CHAVE[tipo].test(c)) throw erro("Escopo com identificador inválido.", "ESCOPO_INVALIDO");
  return { tipo, chaves };
}

function normalizarOperacao(raw, i = 0) {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const id = texto(r.id, 40);
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw erro(`Alteração ${i + 1}: identificador inválido.`);
  const comum = {
    id,
    rotulo: texto(r.rotulo, 160) || null,
    justificativa: texto(r.justificativa, 500) || null,
    lote: /^[A-Za-z0-9_-]{1,40}$/.test(String(r.lote || "")) ? String(r.lote) : null,
  };
  const tipo = String(r.tipo || "componente");

  if (tipo === "participacao") {
    return { ...comum, tipo, operacao: "ignorar", escopo: normalizarEscopo(r.escopo), fase: 0 };
  }
  if (tipo === "periodo") {
    if (!PERIODO[r.componente]) throw erro("Despesa do período desconhecida.", "COMPONENTE_INVALIDO");
    const operacao = String(r.operacao || "definir");
    if (!OPERACOES.includes(operacao) || operacao === "definir_pct") throw erro("Operação inválida para despesa do período.");
    const op = { ...comum, tipo, componente: r.componente, operacao, escopo: { tipo: "fechamento" }, fase: 7 };
    if (["zerar", "ignorar", "restaurar"].includes(operacao)) return op;
    return { ...op, valor: numero(r.valor, PERIODO[r.componente], { min: 0, max: operacao.endsWith("_pct") ? 1000 : 1e9 }) };
  }
  if (tipo === "personalizado") {
    const nome = texto(r.nome, 80);
    if (!nome) throw erro("Dê um nome ao componente personalizado.", "NOME_OBRIGATORIO");
    const natureza = String(r.natureza || "despesa");
    if (!["despesa", "credito"].includes(natureza)) throw erro("Natureza: despesa ou crédito.");
    const base = String(r.base || "");
    if (!BASES_PERSONALIZADO.includes(base)) throw erro("Base de aplicação inválida.", "BASE_INVALIDA");
    const incidencia = base === "periodo" ? "resultado" : String(r.incidencia || "lc");
    if (!["lc", "resultado"].includes(incidencia)) throw erro("Incidência: lc ou resultado.");
    return {
      ...comum, tipo, nome, natureza, base, incidencia,
      valor: numero(r.valor, nome, { min: 0, max: base.startsWith("pct_") ? 100 : 1e9 }),
      escopo: base === "periodo" ? { tipo: "fechamento" } : normalizarEscopo(r.escopo), fase: 6,
    };
  }
  if (tipo === "resultado") {
    if (!comum.justificativa) throw erro("Ajuste direto no resultado exige justificativa.", "JUSTIFICATIVA_OBRIGATORIA");
    return { ...comum, tipo, operacao: "definir", valor: numero(r.valor, "Resultado final"), escopo: { tipo: "fechamento" }, fase: 8 };
  }
  if (tipo !== "componente") throw erro("Tipo de alteração desconhecido.", "TIPO_INVALIDO");

  const id2 = String(r.componente || "");
  const c = componente(id2);
  const extra = EXTRAS[id2];
  if (!extra && !(c && c.editavel)) throw erro("Componente não editável.", "COMPONENTE_INVALIDO");
  const operacao = String(r.operacao || (id2 === "base_imposto" ? "definir" : ""));
  if (!OPERACOES.includes(operacao)) throw erro("Operação inválida.");
  const rotulo = extra ? extra.rotulo : c.rotulo;
  const op = {
    ...comum, tipo, componente: id2, operacao, escopo: normalizarEscopo(r.escopo),
    fase: extra ? extra.fase : id2 === "repasse" || id2 === "ajuste_repasse" ? 4 : FASE[c.grupo],
  };
  if (["preco", "quantidade", "receita_bruta", "cupom_vendedor"].includes(id2)) {
    op.modoPreco = r.modoPreco === "recalcular" ? "recalcular" : "manter";
  }
  if (id2 === "base_imposto") {
    if (operacao === "restaurar") return op;
    if (!BASES_IMPOSTO.includes(String(r.valor))) throw erro("Base do imposto: preço praticado, receita após cupom ou repasse.", "BASE_INVALIDA");
    return { ...op, operacao: "definir", valor: String(r.valor) };
  }
  if (["zerar", "ignorar"].includes(operacao)) {
    if (["preco", "quantidade", "receita_bruta"].includes(id2)) throw erro(`${rotulo} não pode ser zerado: ignore o pedido no cenário.`, "ZERAR_NAO_PERMITIDO");
    return op;
  }
  if (operacao === "restaurar") return op;
  if (operacao === "definir_pct") {
    const permitido = c && (["tarifas", "afiliados", "logistica"].includes(c.grupo) || ["recarga_ads", "cupom_vendedor", "cmv"].includes(id2));
    if (!permitido) throw erro(`${rotulo} não aceita percentual da receita.`);
    return { ...op, valor: numero(r.valor, `${rotulo} (%)`, { min: 0, max: 100 }) };
  }
  if (operacao === "aumentar_pct" || operacao === "reduzir_pct") {
    return { ...op, valor: numero(r.valor, `${rotulo} (%)`, { min: 0, max: operacao === "reduzir_pct" ? 100 : 1000 }) };
  }
  const limites = id2 === "aliquota" ? { min: 0, max: 100 } : id2 === "quantidade" ? { min: operacao === "definir" ? 1 : 0, max: 1e6 }
    : ["preco", "receita_bruta"].includes(id2) ? { min: 0.01 } : ["repasse", "ajuste_repasse"].includes(id2) ? {} : { min: 0 };
  op.valor = numero(r.valor, rotulo, limites);
  if (id2 === "quantidade" && !Number.isInteger(op.valor)) throw erro("Quantidade deve ser um número inteiro.", "VALOR_INVALIDO");
  if (["definir", "somar", "subtrair"].includes(operacao)) op.por = r.por === "unidade" ? "unidade" : "pedido";
  return op;
}

function normalizarOperacoes(lista) {
  if (lista === undefined || lista === null) return [];
  if (!Array.isArray(lista)) throw erro("Lista de alterações inválida.");
  if (lista.length > MAX_OPERACOES) throw erro(`No máximo ${MAX_OPERACOES} alterações por versão.`, "ALTERACOES_DEMAIS");
  const vistos = new Set();
  return lista.map((r, i) => {
    const op = normalizarOperacao(r, i);
    if (vistos.has(op.id)) throw erro("A mesma alteração foi enviada duas vezes.", "ALTERACAO_DUPLICADA");
    vistos.add(op.id);
    return op;
  });
}

function rotuloDoComponente(op) {
  if (op.tipo === "periodo") return PERIODO[op.componente];
  if (op.tipo === "personalizado") return op.nome;
  if (op.tipo === "resultado") return "Ajuste direto no resultado";
  if (op.tipo === "participacao") return "Participação no resultado";
  return EXTRAS[op.componente] ? EXTRAS[op.componente].rotulo : (componente(op.componente) || {}).rotulo || op.componente;
}

module.exports = { VERSAO_AJUSTES, MAX_OPERACOES, OPERACOES, PERIODO, EXTRAS, BASES_PERSONALIZADO, BASES_IMPOSTO, normalizarOperacao, normalizarOperacoes, rotuloDoComponente, erro };
