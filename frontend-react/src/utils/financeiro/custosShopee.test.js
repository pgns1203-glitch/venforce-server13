import { describe, it, expect } from "vitest";
import { linhasDeCusto, lerCusto, preencherEmMassa, alteracoesPendentes, edicoesInvalidas, variacaoRelativa } from "./custosShopee.js";

const L = (item, model, sku, qtd, cmv, extra = {}) => ({
  "Classificação": "Concluída", "ID do item": item, "ID do model": model, SKU: sku, Produto: `P${item}`, Quantidade: qtd,
  "Receita após cupons": 100, "Receita bruta": 100, "Receita líquida": 70, CMV: cmv, Imposto: cmv === null ? null : 10, LC: cmv === null ? null : 20,
  "Custo unitário": cmv === null ? null : cmv / qtd, ...extra,
});

describe("custosShopee", () => {
  const rows = [
    L("100", "", "A", 2, 80), L("100", "", "A", 1, 40),
    L("200", "2001", "B1", 1, null), L("200", "2001", "B1-x", 1, null),
    L("", "", "SEM", 1, null),
    { ...L("300", "", "C", 1, 10), "Classificação": "Cancelada sem pagamento" },
  ];
  it("agrupa por Item + Model (SKU só identifica), só concluídas, sem custo primeiro", () => {
    const l = linhasDeCusto(rows);
    expect(l.map((x) => [x.item, x.model, x.quantidade, x.semCusto, x.editavel])).toEqual([
      ["200", "2001", 2, true, true],
      ["", "", 1, true, false],
      ["100", "", 3, false, true],
    ]);
    expect(l[0].skus).toEqual(["B1", "B1-x"]);
  });
  it("lê custo pt-BR e recusa zero/negativo/texto", () => {
    expect([lerCusto("45,90"), lerCusto("1.234,5"), lerCusto("12.5"), lerCusto("R$ 3"), lerCusto("0"), lerCusto("-2"), lerCusto("abc"), lerCusto("")]).toEqual([45.9, 1234.5, 12.5, 3, null, null, null, null]);
  });
  it("preenche em massa por valor ou % sobre a base (sem custo não recebe %)", () => {
    const l = linhasDeCusto(rows);
    const atuais = new Map([["100|", { custo: 40 }]]);
    const sel = new Set(["100|", "200|2001", "|"]);
    expect(preencherEmMassa(l, sel, { modo: "valor", valor: "50,5" }, atuais)).toEqual({ "100|": "50,5", "200|2001": "50,5" });
    expect(preencherEmMassa(l, sel, { modo: "percentual", valor: "10" }, atuais)).toEqual({ "100|": "44" });
  });
  it("pendências: só valores válidos e diferentes do atual, com anterior e variação", () => {
    const l = linhasDeCusto(rows);
    const atuais = new Map([["100|", { custo: 40 }]]);
    const p = alteracoesPendentes(l, { "100|": "40", "200|2001": "12,3", "|": "5" }, atuais);
    expect(p.map((x) => [x.item, x.model, x.custoAnterior, x.custo])).toEqual([["200", "2001", null, 12.3]]);
    expect(alteracoesPendentes(l, { "100|": "80" }, atuais)[0].variacao).toBe(1);
    expect(edicoesInvalidas(l, { "100|": "abc", "200|2001": "" })).toEqual(["100|"]);
    expect(variacaoRelativa(null, 10)).toBeNull();
  });
});

import { itensParaGravar } from "./custosShopee.js";
describe("itensParaGravar", () => {
  const p = (chave, item, model, custo, custoAnterior = 10) => ({ chave, item, model, custo, custoAnterior, produto: "P" });
  it("usa o alvo resolvido pelo servidor (variação única) e junta o mesmo alvo com o mesmo valor", () => {
    const alvos = new Map([["1|", { item: "1", model: "11" }], ["1|11", { item: "1", model: "11" }]]);
    expect(itensParaGravar([p("1|", "1", "", 20), p("1|11", "1", "11", 20), p("2|", "2", "", 5)], alvos).itens.map((i) => [i.item, i.model, i.custo])).toEqual([["1", "11", 20], ["2", "", 5]]);
  });
  it("recusa valores diferentes para a mesma linha da base", () => {
    const alvos = new Map([["1|", { item: "1", model: "11" }]]);
    const r = itensParaGravar([p("1|", "1", "", 20), p("1|11", "1", "11", 21)], alvos);
    expect(r.itens).toBeNull();
    expect(r.erro).toMatch(/duas linhas/);
  });
});

import { custoEmUso } from "./custosShopee.js";
describe("custo em uso pelo SKU (linha antiga da base)", () => {
  const rows = [{ ...L("500", "", "CHITRIC", 1, 60), "Match de custo": "direct_sku" }];
  it("sem linha Item + Model: mostra o custo do fechamento (pelo SKU) e grava como linha nova por Item", () => {
    const [l] = linhasDeCusto(rows);
    expect(l.porSku).toBe(true);
    expect(custoEmUso(l, undefined)).toEqual({ custo: 60, origem: "sku" });
    expect(custoEmUso(l, { custo: 70 })).toEqual({ custo: 70, origem: "base" });
    expect(alteracoesPendentes([l], { [l.chave]: "60" }, new Map())).toEqual([]);
    const [p] = alteracoesPendentes([l], { [l.chave]: "66" }, new Map());
    expect([p.custoAnterior, p.custoEmUso.custo, p.custo, Math.round(p.variacao * 100)]).toEqual([null, 60, 66, 10]);
  });
});
