import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { degrausShopee } from "./ResultadoShopeeApi.jsx";
import { DetalheFrete } from "./ComposicaoShopee.jsx";
import { residuoDoPedido } from "../../../utils/financeiro/composicaoShopee.js";

const summary = (extra = {}) => ({
  versaoCalculo: "shopee-api-calculo/2.1",
  adsTotal: null,
  affiliatesTotal: 12,
  fullCostTotal: null,
  finalResult: 30,
  shopee: {
    concluidas: { receitaAntesCupons: 100, cupons: 0, receitaAposCupons: 100, repasse: 61, repasseLiquidado: 61, repassePrevisto: 0, cmv: 20, imposto: 10, lc: 31, mc: 0.31 },
    composicaoConcluidas: { comissaoBruta: 14, servicoBruto: 6, transacao: 2, processamento: 0, freteComprador: 5, freteRebateShopee: 3, freteReal: 10, freteFinal: -7, freteReverso: 4, protecaoFrete: 1, afiliados: 9, recargaAds: 0, ...extra },
  },
});

describe("acabamento Shopee 2.1", () => {
  it("AMS, proteção e frete reverso viram degraus próprios; Outros só com o que sobra; sem Venforce na 2.1", () => {
    const passos = degrausShopee(summary());
    const rot = passos.map((p) => p.rotulo);
    expect(rot).toContain("(−) Afiliados AMS (automático)");
    expect(rot).toContain("(−) Proteção de frete");
    expect(rot).toContain("(−) Frete reverso");
    expect(rot).toContain("(−) Impostos (estimados)");
    expect(rot).toContain("(−) Afiliados complementares");
    expect(rot.join(" ")).not.toMatch(/Venforce/);
    expect(rot).not.toContain("(−) Recarga de Ads no repasse"); // zero não vira degrau
    // 100 − 14 − 6 − 2 + 5 + 3 − 10 − 4 − 1 − 9 = 62 → repasse 61 → resíduo −1
    expect(passos.find((p) => p.chave === "residuo").valor).toBe(-1);
  });

  it("resíduo do pedido desconta as mesmas cobranças já explicadas", () => {
    const p = { "Repasse usado": 61, "Faturamento após cupons": 100, "Comissão bruta": 14, "Serviço bruto": 6, "Taxa de transação": 2, "Taxa de processamento": 0, "Frete pago pelo comprador": 5, "Subsídio de frete Shopee": 3, "Frete real": 10, "Frete reverso": 4, "Proteção de frete": 1, "Afiliados (AMS)": 9, "Recarga de Ads no repasse": 0 };
    expect(residuoDoPedido(p)).toBe(-1);
  });

  it("frete: transporte, comprador, subsídio, saldo do vendedor e conferência com a Shopee; proteção à parte", () => {
    render(<DetalheFrete k={summary().shopee.composicaoConcluidas} />);
    const saldo = screen.getByText("Saldo do frete para o vendedor").closest("tr");
    expect(saldo).toHaveTextContent("−R$ 2,00");
    expect(saldo).toHaveTextContent("o vendedor arcou com esta parte");
    expect(screen.getByTestId("frete-conferencia")).toHaveTextContent("Confere com a Shopee");
    expect(screen.getByText("Proteção de frete").closest("tr")).toHaveTextContent("não é custo de transporte");
  });

  it("conferência divergente é mostrada, não escondida", () => {
    render(<DetalheFrete k={{ ...summary().shopee.composicaoConcluidas, freteFinal: -5 }} />);
    expect(screen.getByTestId("frete-conferencia")).toHaveTextContent("Não confere com a Shopee");
  });
});
