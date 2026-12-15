import { describe, it, expect } from "vitest";
import {
  analisarRegras,
  estadoDoPedido,
  faixasDePreco,
  impostoPorAliquota,
  indexarLinhas,
  pedidosConcluidos,
  pedidosDoComponente,
  pendenciasDoComponente,
  produtosConcluidos,
  residuoDoPedido,
  resumoEstados,
  valorDoPedido,
} from "./composicaoShopee.js";

const pedido = (id, extra = {}) => ({
  "ID do pedido": id,
  Classificação: "Concluída",
  "Faturamento bruto": 101,
  "Cupom do vendedor (itens)": 1,
  "Faturamento após cupons": 100,
  "Comissão bruta": 14,
  "Serviço bruto": 6.4,
  "Taxa de transação": 0,
  "Taxa de processamento": 0,
  "Frete pago pelo comprador": 10,
  "Subsídio de frete Shopee": 5,
  "Frete real": 15,
  "Repasse usado": 79.6,
  "Situação do repasse": "liquidado",
  CMV: 40,
  Imposto: 12.12,
  LC: 27.48,
  "Cobertura de custo": "completa",
  ...extra,
});

const PEDIDOS = [
  pedido("P1"),
  pedido("P2", { "Situação do repasse": "previsto", "Repasse usado": 80.6 }), // 1,00 a mais que os componentes
  pedido("P3", { "Cobertura de custo": "sem custo", CMV: null, Imposto: null, LC: null, "Faturamento após cupons": 50, "Faturamento bruto": 51, "Comissão bruta": 9, "Serviço bruto": 3.2, "Repasse usado": 37.8 }),
  pedido("X9", { Classificação: "Cancelada sem pagamento", "Repasse usado": null }),
];
const LINHAS = [
  { "ID do pedido": "P1", Classificação: "Concluída", Produto: "Tenda Grande", SKU: "TG-1", "ID do item": "10", "ID do model": "", Quantidade: 1, "Receita bruta": 101, "Receita após cupons": 100, "Receita líquida": 79.6, "Custo unitário": 40, CMV: 40, "Alíquota (%)": 12, Imposto: 12.12, LC: 27.48, "Match de custo": "direct_item_id" },
  { "ID do pedido": "P2", Classificação: "Concluída", Produto: "Tenda Grande", SKU: "TG-1", "ID do item": "10", "ID do model": "", Quantidade: 1, "Receita bruta": 101, "Receita após cupons": 100, "Receita líquida": 80.6, "Custo unitário": 40, CMV: 40, "Alíquota (%)": 12, Imposto: 12.12, LC: 28.48, "Match de custo": "direct_item_id" },
  { "ID do pedido": "P3", Classificação: "Concluída", Produto: "Lona", SKU: "LN-2", "ID do item": "20", "ID do model": "7", Quantidade: 2, "Receita bruta": 51, "Receita após cupons": 50, "Receita líquida": 37.8, "Custo unitário": null, CMV: null, "Alíquota (%)": null, Imposto: null, LC: null },
];

describe("composição Shopee — só organiza o resultado do motor", () => {
  const concl = pedidosConcluidos(PEDIDOS);
  const idx = indexarLinhas(LINHAS);

  it("considera só as vendas concluídas", () => {
    expect(concl.map((p) => p["ID do pedido"])).toEqual(["P1", "P2", "P3"]);
  });

  it("resíduo do pedido = repasse − componentes da cascata (sem redistribuir)", () => {
    expect(residuoDoPedido(concl[0])).toBe(0);
    expect(residuoDoPedido(concl[1])).toBe(1);
    expect(residuoDoPedido({ ...concl[0], "Repasse usado": null })).toBeNull();
    expect(pedidosDoComponente("residuo", concl, idx).map((x) => x.pedido["ID do pedido"])).toEqual(["P2"]);
  });

  it("frete real e CMV entram em valor absoluto; ausente continua null", () => {
    expect(valorDoPedido("freteReal", { ...concl[0], "Frete real": -15 })).toBe(15);
    expect(valorDoPedido("cmv", concl[2])).toBeNull();
    expect(valorDoPedido("inexistente", concl[0])).toBeNull();
  });

  it("estados: comprovado (payout), previsto (escrow), ausente (sem custo/sem repasse); LC e imposto nunca comprovados", () => {
    expect(estadoDoPedido("repasse", concl[0])).toBe("comprovado");
    expect(estadoDoPedido("repasse", concl[1])).toBe("previsto");
    expect(estadoDoPedido("cmv", concl[2])).toBe("ausente");
    expect(estadoDoPedido("lc", concl[1])).toBe("previsto");
    expect(estadoDoPedido("lc", concl[2])).toBe("ausente");
    const r = resumoEstados("lc", concl);
    // LC carrega o imposto estimado pela alíquota: o melhor estado é "calculado".
    expect(r.comprovado).toEqual({ pedidos: 0, valor: 0 });
    expect(r.calculado).toEqual({ pedidos: 1, valor: 27.48 });
    expect(r.previsto).toEqual({ pedidos: 1, valor: 27.48 });
    expect(estadoDoPedido("imposto", concl[0])).toBe("calculado");
    expect(estadoDoPedido("imposto", concl[2])).toBe("ausente");
    expect(estadoDoPedido("cmv", concl[0])).toBe("comprovado");
    expect(r.ausente.pedidos).toBe(1);
  });

  it("regra proporcional só quando bate o mesmo % em ≥ 98% dos pedidos; senão varia", () => {
    const regras = [
      ...["P1", "P2", "P3"].map((id) => ({ "ID do pedido": id, Classificação: "Concluída", Tipo: "servico", Regra: 1000091, Valor: id === "P3" ? 2.5 : 5 })),
      { "ID do pedido": "P1", Classificação: "Concluída", Tipo: "comissao", Regra: 1000076, Valor: 14 },
      { "ID do pedido": "P2", Classificação: "Concluída", Tipo: "comissao", Regra: 1000076, Valor: 11 },
      { "ID do pedido": "X9", Classificação: "Cancelada sem pagamento", Tipo: "comissao", Regra: 1000076, Valor: 99 },
    ];
    const [serv] = analisarRegras("servico", regras, concl);
    expect(serv.comportamento).toMatchObject({ tipo: "proporcional", percentual: 0.05, exatos: 3 });
    const [com] = analisarRegras("comissao", regras, concl);
    expect(com).toMatchObject({ pedidos: 2, valor: 25 });
    expect(com.comportamento.tipo).toBe("variavel");
    expect(com.comportamento.minimo).toBeCloseTo(0.11);
    expect(com.comportamento.maximo).toBeCloseTo(0.14);
  });

  it("faixas pelo preço unitário (receita ÷ quantidade)", () => {
    const { faixas, foraDaFaixa } = faixasDePreco("comissao", concl, idx);
    expect(foraDaFaixa).toBe(0);
    expect(faixas.map((f) => [f.id, f.pedidos, f.valor])).toEqual([["ate80", 1, 9], ["100a200", 2, 28]]);
  });

  it("produtos: Item+Model, custo ausente não vira zero", () => {
    const ps = produtosConcluidos(LINHAS);
    const tenda = ps.find((p) => p.sku === "TG-1");
    expect(tenda).toMatchObject({ quantidade: 2, cmv: 80, lc: 55.96, semCusto: false, aliquotas: [12], custoUnitario: 40 });
    const lona = ps.find((p) => p.sku === "LN-2");
    expect(lona).toMatchObject({ semCusto: true, custoUnitario: null, mc: null, model: "7" });
    expect(impostoPorAliquota(LINHAS)).toEqual([{ aliquota: 12, linhas: 2, base: 202, imposto: 24.24 }]);
  });

  it("pedidos do componente: filtro por estado e busca por pedido, produto ou SKU", () => {
    expect(pedidosDoComponente("repasse", concl, idx, { estado: "previsto" }).map((x) => x.pedido["ID do pedido"])).toEqual(["P2"]);
    expect(pedidosDoComponente("comissao", concl, idx, { busca: "lona" }).map((x) => x.pedido["ID do pedido"])).toEqual(["P3"]);
    expect(pedidosDoComponente("comissao", concl, idx, { busca: "tg-1" })).toHaveLength(2);
    expect(pedidosDoComponente("cmv", concl, idx, { estado: "ausente" }).map((x) => x.valor)).toEqual([null]);
  });

  it("pendências: as do componente separadas das gerais da extração", () => {
    const pend = [
      { codigo: "CUSTO_AUSENTE", severidade: "bloqueante", mensagem: "sem custo" },
      { codigo: "REPASSE_DIVERGENTE", severidade: "atencao", mensagem: "repasse" },
      { codigo: "EXTRACAO_ESCROW_DETAIL", severidade: "bloqueante", mensagem: "falhou" },
    ];
    expect(pendenciasDoComponente("cmv", pend)).toEqual({ proprias: [pend[0]], gerais: [pend[2]] });
    expect(pendenciasDoComponente("repasse", pend).proprias).toEqual([pend[1]]);
    expect(pendenciasDoComponente("ads", pend).proprias).toEqual([]);
  });
});
