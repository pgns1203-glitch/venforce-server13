// frontend-react/src/utils/financeiro/custosShopee.js
//
// Gestão de custos do Financeiro Shopee (E4) — funções puras. A identidade de
// custo é Item + Model (a mesma do upsert de Bases); o SKU só ajuda a achar o
// produto. Nada aqui grava: a gravação é o POST .../custos/aplicar (servidor).

import { produtosConcluidos } from "./composicaoShopee.js";

export const LIMITE_VARIACAO_SUSPEITA = 0.5; // ±50%: provável erro de digitação

export const chaveCusto = (item, model) => `${item}|${model || ""}`;

const r2 = (n) => Math.round(n * 100) / 100;

// Produtos vendidos (concluídos) agrupados pela identidade da base.
export function linhasDeCusto(detailedRows) {
  const porChave = new Map();
  for (const p of produtosConcluidos(detailedRows)) {
    const item = String(p.item || "").trim();
    const model = String(p.model || "").trim() === "0" ? "" : String(p.model || "").trim();
    const k = chaveCusto(item, model);
    if (!porChave.has(k)) {
      porChave.set(k, {
        chave: k, item, model, skus: new Set(), produto: p.produto, variacao: p.variacao,
        quantidade: 0, linhas: 0, linhasSemCusto: 0, receitaAposCupons: 0, custoNoFechamento: null, match: new Set(),
        editavel: /^\d+$/.test(item) && (!model || /^\d+$/.test(model)),
      });
    }
    const a = porChave.get(k);
    if (p.sku) a.skus.add(p.sku);
    a.quantidade += p.quantidade;
    a.linhas += p.linhas;
    a.linhasSemCusto += p.linhasSemCusto;
    a.receitaAposCupons = r2(a.receitaAposCupons + p.receitaAposCupons);
    if (p.custoUnitario !== null && p.custoUnitario !== undefined) a.custoNoFechamento = p.custoUnitario;
    for (const m of p.match || []) a.match.add(m);
  }
  return [...porChave.values()]
    .map((a) => ({ ...a, skus: [...a.skus], match: [...a.match], porSku: [...a.match].some((m) => /sku/i.test(m)), semCusto: a.linhasSemCusto === a.linhas, custoParcial: a.linhasSemCusto > 0 && a.linhasSemCusto < a.linhas }))
    .sort((x, y) => Number(y.semCusto) - Number(x.semCusto) || y.receitaAposCupons - x.receitaAposCupons);
}

// "45,50" / "45.5" / "1.234,56" → número > 0, ou null.
export function lerCusto(texto) {
  if (texto === null || texto === undefined) return null;
  const limpo = String(texto).trim().replace(/^R\$\s*/i, "");
  if (!limpo) return null;
  const normalizado = /,/.test(limpo) ? limpo.replace(/\./g, "").replace(",", ".") : limpo;
  const n = Number(normalizado);
  return Number.isFinite(n) && n > 0 ? r2(n) : null;
}

export function variacaoRelativa(anterior, novo) {
  if (anterior === null || anterior === undefined || !(anterior > 0) || novo === null || novo === undefined) return null;
  return (novo - anterior) / anterior;
}

// Preenche o novo custo das linhas selecionadas: valor fixo ou % sobre o
// custo ATUAL da base (linha sem custo não recebe %).
export function preencherEmMassa(linhas, selecionadas, { modo, valor }, atuais) {
  const out = {};
  for (const l of linhas) {
    if (!selecionadas.has(l.chave) || !l.editavel) continue;
    if (modo === "valor") {
      const v = lerCusto(valor);
      if (v !== null) out[l.chave] = String(v).replace(".", ",");
    } else if (modo === "percentual") {
      const p = Number(String(valor).replace(",", "."));
      const atual = custoEmUso(l, atuais.get(l.chave))?.custo;
      if (Number.isFinite(p) && atual > 0) {
        const novo = r2(atual * (1 + p / 100));
        if (novo > 0) out[l.chave] = String(novo).replace(".", ",");
      }
    }
  }
  return out;
}

// Custo que o fechamento aberto usa quando a base não tem linha por Item +
// Model: o motor também procura pelo SKU (linhas antigas da base cadastradas
// pelo SKU). Só para exibir — gravar cria a linha por Item, que o motor passa
// a usar (o ID do item vem antes do SKU na busca do motor).
export function custoEmUso(linha, atual) {
  if (atual) return { custo: atual.custo, origem: "base" };
  if (linha.custoNoFechamento !== null && linha.custoNoFechamento !== undefined) {
    return { custo: linha.custoNoFechamento, origem: linha.porSku ? "sku" : "fechamento" };
  }
  return null;
}

// O que vai para a base: só linhas editáveis com novo custo válido e diferente
// do que está em uso. custoAnterior = a linha Item + Model que a tela mostrou
// (o servidor confere; null = linha nova).
export function alteracoesPendentes(linhas, edicoes, atuais) {
  const out = [];
  for (const l of linhas) {
    if (!l.editavel || !(l.chave in edicoes)) continue;
    const novo = lerCusto(edicoes[l.chave]);
    if (novo === null) continue;
    const atual = atuais.get(l.chave);
    const anterior = atual ? atual.custo : null;
    const emUso = custoEmUso(l, atual);
    if (emUso && emUso.custo === novo) continue;
    out.push({
      chave: l.chave, item: l.item, model: l.model, produto: l.produto, skus: l.skus,
      custoAnterior: anterior, custoEmUso: emUso, custo: novo, variacao: variacaoRelativa(emUso ? emUso.custo : null, novo),
    });
  }
  return out;
}

export function edicoesInvalidas(linhas, edicoes) {
  return linhas.filter((l) => l.chave in edicoes && String(edicoes[l.chave]).trim() !== "" && lerCusto(edicoes[l.chave]) === null).map((l) => l.chave);
}

// Linha da base que cada pendência corrige (o "alvo" que o servidor resolveu:
// venda sem Model + item com uma única variação na base → a linha dessa
// variação). Duas linhas vendidas com o mesmo alvo viram um item só se o valor
// for o mesmo; valores diferentes para a mesma linha da base são recusados.
export function itensParaGravar(pendentes, alvos) {
  const porAlvo = new Map();
  for (const p of pendentes) {
    const alvo = alvos.get(p.chave) || { item: p.item, model: p.model };
    const k = chaveCusto(alvo.item, alvo.model);
    const ja = porAlvo.get(k);
    if (ja) {
      if (ja.custo !== p.custo) {
        return { itens: null, erro: `Item ${alvo.item}${alvo.model ? ` · Model ${alvo.model}` : ""} aparece em duas linhas com custos diferentes (${ja.custo} e ${p.custo}).` };
      }
      continue;
    }
    porAlvo.set(k, { item: alvo.item, model: alvo.model, custo: p.custo, custoAnterior: p.custoAnterior, produtoNome: p.produto || undefined });
  }
  return { itens: [...porAlvo.values()], erro: null };
}
