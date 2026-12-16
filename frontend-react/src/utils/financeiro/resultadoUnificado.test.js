import { describe, it, expect } from "vitest";
import { modeloDoResumo, ponteDoBrutoShopee, rotuloDoResultado, modeloDoResumoSimulado, faixaDaCobertura } from "./resultadoUnificado.js";

const r2 = (v) => Math.round(v * 100) / 100;
// Resumo no formato do motor shopee-api-calculo/2.1 (classes somam o bruto).
function resumoApi({ visao = "concluidas", extraClasse = {}, versao = "shopee-api-calculo/2.1", ...over } = {}) {
  const porClasse = {
    concluida: { pedidos: 341, antesCupons: 52310.35, cupons: 452, aposCupons: 51858.35 },
    emAndamento: { pedidos: 40, antesCupons: 6120.5, cupons: 40, aposCupons: 6080.5 },
    canceladaPaga: { pedidos: 30, antesCupons: 4100, cupons: 10, aposCupons: 4090 },
    devolucaoIntegral: { pedidos: 12, antesCupons: 2049.96, cupons: 0, aposCupons: 2049.96 },
    devolucaoEmAndamento: { pedidos: 7, antesCupons: 1400, cupons: 0, aposCupons: 1400 },
    naoPaga: { pedidos: 60, antesCupons: 9000, cupons: 0, aposCupons: 9000 },
    canceladaNaoPaga: { pedidos: 141, antesCupons: 21695.58, cupons: 0, aposCupons: 21695.58 },
    ...extraClasse,
  };
  const soma = (k) => r2(Object.values(porClasse).reduce((t, c) => t + (c[k] || 0), 0));
  const pedidos = Object.values(porClasse).reduce((t, c) => t + c.pedidos, 0);
  const pagosClasses = ["concluida", "emAndamento", "canceladaPaga", "devolucaoIntegral", "devolucaoEmAndamento"];
  const pago = (k) => r2(pagosClasses.reduce((t, c) => t + (porClasse[c]?.[k] || 0), 0));
  return {
    calculationMode: "real_financial_api",
    versaoCalculo: versao,
    visaoFinanceira: visao,
    adsTotal: 3000, affiliatesTotal: 120, fullCostTotal: 0, venforceTotal: 0,
    tacos: 0.0578, tacox: 0.0601, finalResult: 2100.4, finalMarginCalculated: 0.0405,
    shopee: {
      faturamentoBrutoComercial: { pedidos, antesCupons: soma("antesCupons"), cupons: soma("cupons"), aposCupons: soma("aposCupons") },
      faturamentoPago: { pedidos: pagosClasses.reduce((t, c) => t + porClasse[c].pedidos, 0), antesCupons: pago("antesCupons"), cupons: pago("cupons"), aposCupons: pago("aposCupons") },
      porClasse,
      concluidas: { pedidos: 341, receitaAntesCupons: 52310.35, cupons: 452, receitaAposCupons: 51858.35, repasse: 36120.1, lc: 5300.2, mc: 0.1022, cmv: -24000, imposto: -6800, coberturaCustosPercent: 98.4 },
      emAndamento: { pedidos: 31, receitaAntesCupons: 4800, receitaAposCupons: 4770 },
      vendasValidas: { pedidos: 372, receitaAntesCupons: 57110.35, receitaAposCupons: 56628.35, repasse: 39500, lc: 5800, mc: 0.1024, coberturaCustosPercent: 98.1 },
      rotulosClasse: { concluida: "Concluída", emAndamento: "Em andamento", canceladaPaga: "Cancelada após pagamento", devolucaoIntegral: "Devolução integral", devolucaoEmAndamento: "Devolução em andamento", naoPaga: "Não paga", canceladaNaoPaga: "Cancelada sem pagamento" },
      despesasPendentes: [],
    },
    ...over,
  };
}
const passo = (p, chave) => p.passos.find((x) => x.chave === chave);
const somaPonte = (p) => r2(p.passos.filter((x) => x.tipo === "total" && !x.soma).reduce((t, x) => t + x.valor, 0) + p.passos.filter((x) => x.tipo === "fora" || x.tipo === "conciliar").reduce((t, x) => t + x.valor, 0));

describe("ponte do faturamento bruto comercial à receita (Shopee API)", () => {
  it("concluídas: bruto − classes fora = receita concluída, ao centavo, sem diferença a conciliar", () => {
    const s = resumoApi();
    const p = ponteDoBrutoShopee(s);
    expect(passo(p, "bruto")).toMatchObject({ valor: s.shopee.faturamentoBrutoComercial.antesCupons, pedidos: 631 });
    expect(p.residuo).toBe(0);
    expect(p.residuoPedidos).toBe(0);
    expect(passo(p, "aConciliar")).toBeUndefined();
    expect(somaPonte(p)).toBe(52310.35);
    expect(passo(p, "receitaVisao")).toMatchObject({ valor: 52310.35, pedidos: 341, rotulo: "Receita das vendas concluídas" });
    // "Vendas pagas" é marco de referência: não entra na soma.
    expect(passo(p, "pagos")).toMatchObject({ tipo: "marco", pedidos: 430, valor: r2(s.shopee.faturamentoBrutoComercial.antesCupons - 9000 - 21695.58) });
    // Diferença de população nunca é despesa: as linhas fora são classes de pedido.
    expect(p.passos.filter((x) => x.tipo === "fora").map((x) => x.chave)).toEqual(["naoPaga", "canceladaNaoPaga", "canceladaPaga", "devolucaoIntegral", "devolucaoEmAndamento", "emAndamento"]);
  });

  it("vendas válidas: só o 'em andamento' não elegível fica fora", () => {
    const p = ponteDoBrutoShopee(resumoApi({ visao: "vendas_validas" }));
    expect(passo(p, "emAndamento")).toMatchObject({ valor: -1320.5, pedidos: 9 });
    expect(p.residuo).toBe(0);
    expect(passo(p, "receitaVisao")).toMatchObject({ valor: 57110.35, pedidos: 372, rotulo: "Receita das vendas válidas" });
  });

  it("sobra entre as classes e a receita aparece explícita como 'Diferença a conciliar'", () => {
    const s = resumoApi();
    s.shopee.concluidas = { ...s.shopee.concluidas, receitaAntesCupons: 52300.35 };
    const p = ponteDoBrutoShopee(s);
    expect(p.residuo).toBe(10);
    expect(passo(p, "aConciliar")).toMatchObject({ tipo: "conciliar", valor: -10 });
    expect(somaPonte(p)).toBe(52300.35);
  });
});

describe("modelo unificado do resultado", () => {
  it("API 2.1: LC/MC do motor, bruto antes dos cupons, rótulo só com as despesas que entraram; sem Venforce", () => {
    const m = modeloDoResumo(resumoApi());
    expect(m.origem).toMatchObject({ tipo: "api", rotulo: "API Shopee" });
    expect(m.ind).toMatchObject({ bruto: 96676.39, brutoPedidos: 631, receita: 51858.35, receitaLiquida: 36120.1, lc: 5300.2, mc: 0.1022, cmv: 24000, impostos: 6800, resultado: 2100.4 });
    expect(m.rotuloResultado).toBe("Resultado após Ads e afiliados");
    expect(m.despesas.map((d) => d.chave)).toEqual(["ads", "afiliados"]);
  });

  it("API 2.0 (histórico): mantém a taxa Venforce gravada na composição e no rótulo", () => {
    const m = modeloDoResumo(resumoApi({ versao: "shopee-api-calculo/2.0", venforceTotal: 500, fullCostTotal: 80 }));
    expect(m.despesas.map((d) => d.chave)).toEqual(["ads", "venforce", "full", "afiliados"]);
    expect(m.rotuloResultado).toBe("Resultado após Ads, Venforce, FULL e afiliados");
    expect(m.origem.metodologia).toMatch(/2\.0 · com taxa Venforce/);
  });

  it("planilha (motor anterior): números como gravados, Venforce histórica preservada, ausentes viram null com motivo", () => {
    const legado = { grossRevenueTotal: 70000, paidRevenueTotal: 41000, contributionProfitTotal: 6100, averageContributionMargin: 0.138, revenueWithCost: 44200, finalResult: 2300, adsTotal: 2500, venforceTotal: 1300, affiliatesTotal: 0, cmvTotal: -25000, taxValueTotal: -7000, tacos: 0.0357, tacox: 0.055 };
    const m = modeloDoResumo(legado, { origemTexto: "custos: base X" });
    expect(m.origem).toMatchObject({ tipo: "planilha", detalhe: "custos: base X" });
    expect(m.ind).toMatchObject({ bruto: 70000, receitaLiquida: 41000, lc: 6100, mc: 0.138, resultado: 2300, cobertura: null, margemFinal: null, receita: null });
    expect(m.despesas.map((d) => d.chave)).toEqual(["ads", "venforce"]);
    expect(m.rotuloResultado).toBe("Resultado após Ads e Venforce");
    expect(m.motivoAusente).toMatch(/não registrado neste documento/);
  });

  it("planilha sem receita com custo: o 0 do motor antigo não vira margem", () => {
    const m = modeloDoResumo({ grossRevenueTotal: 100, contributionProfitTotal: 0, averageContributionMargin: 0, revenueWithCost: 0 });
    expect(m.ind.mc).toBeNull();
  });

  it("sem despesas complementares, o rótulo diz isso em vez de inventar componentes", () => {
    expect(rotuloDoResultado([])).toBe("Resultado · sem despesas complementares");
    expect(rotuloDoResultado([{ rotuloCurto: "Ads" }, { rotuloCurto: "FULL" }, { rotuloCurto: "afiliados" }])).toBe("Resultado após Ads, FULL e afiliados");
  });

  it("simulação: TACOS/TACOX do cenário com a mesma razão do motor (Ads ÷ receita)", () => {
    const m = modeloDoResumoSimulado({ receita: 1000, repasse: 700, lc: 300, mc: 0.3, cmv: -400, impostos: -120, ads: 50, afiliados: 10, fullCost: null, despesasAdicionais: 0, resultadoFinal: 240, margemFinal: 0.24, cobertura: 100 }, null);
    expect(m.ind).toMatchObject({ tacos: 0.05, tacox: 0.06, lc: 300, resultado: 240, cmv: 400 });
    expect(m.rotuloResultado).toBe("Resultado após Ads e afiliados");
  });

  it("faixa da cobertura segue os cortes do motor", () => {
    expect(faixaDaCobertura(98)).toMatchObject({ tom: "success" });
    expect(faixaDaCobertura(85)).toMatchObject({ tom: "warning" });
    expect(faixaDaCobertura(6.73, "nao_representativa")).toMatchObject({ rotulo: "NÃO representativa", tom: "danger" });
    expect(faixaDaCobertura(null)).toBeNull();
  });
});
