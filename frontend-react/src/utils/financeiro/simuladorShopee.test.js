import { describe, it, expect } from "vitest";
import { FORM_VAZIO, parametrosDoForm, formDosParametros, chaveProduto, delta, mesmosParametros } from "./simuladorShopee.js";

describe("simuladorShopee · parâmetros esparsos", () => {
  it("vazio não vira zero: form vazio = nenhum parâmetro", () => {
    expect(parametrosDoForm(FORM_VAZIO)).toEqual({});
  });
  it("só o que foi digitado vai; alíquota só no modo única; custos por item|model", () => {
    const p = parametrosDoForm({
      ...FORM_VAZIO,
      ads: " 20,5 ",
      aliquotaModo: "base",
      aliquotaImposto: "12",
      custos: { "10|": "35", "10|77": "", "11|5": "8,9" },
    });
    expect(p).toEqual({ ads: "20,5", custos: [{ itemId: "10", modelId: "", custo: "35" }, { itemId: "11", modelId: "5", custo: "8,9" }] });
    expect(parametrosDoForm({ ...FORM_VAZIO, aliquotaModo: "unica", aliquotaImposto: "8" })).toEqual({ aliquotaImposto: "8" });
  });
  it("reabrir: parâmetros gravados voltam ao form e geram os mesmos parâmetros", () => {
    const gravado = { ads: 20.5, aliquotaImposto: 8, custoEmMassaPercent: -5, custos: [{ itemId: "10", modelId: "", custo: 35.1 }] };
    const f = formDosParametros(gravado);
    expect(f).toMatchObject({ ads: "20,5", aliquotaModo: "unica", aliquotaImposto: "8", custoEmMassaPercent: "-5", custos: { "10|": "35,1" } });
    expect(parametrosDoForm(f)).toEqual({ ads: "20,5", custoEmMassaPercent: "-5", aliquotaImposto: "8", custos: [{ itemId: "10", modelId: "", custo: "35,1" }] });
  });
  it("chave do produto trata model 0 como sem model; delta só com os dois lados", () => {
    expect(chaveProduto("10", "0")).toBe("10|");
    expect(chaveProduto(10, 77)).toBe("10|77");
    expect(delta(300, 260)).toBe(-40);
    expect(delta(null, 260)).toBeNull();
    expect(mesmosParametros({ ads: "1" }, { ads: "1" })).toBe(true);
    expect(mesmosParametros({ ads: "1" }, {})).toBe(false);
  });
});
