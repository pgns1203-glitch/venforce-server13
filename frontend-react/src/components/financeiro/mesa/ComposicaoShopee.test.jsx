// E1 — cascata Shopee clicável: cada degrau abre o painel com Composição,
// Pedidos e Origem e cobertura, só com o resultado já recebido (sem rede).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ResultadoShopeeApi } from "./ResultadoShopeeApi.jsx";

vi.mock("../../../services/apiClient.js", async (orig) => ({ ...(await orig()), ehAdmin: () => false }));

const pedido = (id, extra = {}) => ({
  "ID do pedido": id, Classificação: "Concluída", "Status Shopee": "COMPLETED",
  "Faturamento bruto": 101, "Cupom do vendedor (itens)": 1, "Faturamento após cupons": 100,
  "Comissão bruta": 14, "Comissão líquida": 12, "Serviço bruto": 6.4, "Serviço líquido": 6.4, "Taxa de transação": 0, "Taxa de processamento": 0,
  "Frete pago pelo comprador": 10, "Subsídio de frete Shopee": 5, "Frete real": 15,
  "Repasse usado": 79.6, "Situação do repasse": "liquidado", CMV: 40, Imposto: 12.12, LC: 27.48, "Cobertura de custo": "completa",
  ...extra,
});

function processamento(extra = {}) {
  const orderRows = [
    pedido("2611AAA"),
    pedido("2611BBB", { "Situação do repasse": "previsto", "Repasse usado": 80.6, LC: 28.48 }),
    pedido("2611CCC", { "Cobertura de custo": "sem custo", CMV: null, Imposto: null, LC: null }),
    pedido("2611ZZZ", { Classificação: "Cancelada sem pagamento", "Repasse usado": null }),
  ];
  return {
    fonteVendas: "api",
    marketplace: "shopee",
    costsBase: { id: 115, slug: "base-tenda", nome: "Base Tenda" },
    extracao: { id: 501, extraidoEm: "2026-12-10T12:00:00Z", integral: true, pedidosTotal: 4 },
    summary: {
      versaoCalculo: "shopee-api-calculo/2.0",
      statusResultado: "calculado",
      coberturaCustos: "parcial",
      finalResult: null,
      adsTotal: null, venforceTotal: 250, affiliatesTotal: null, fullCostTotal: null,
      cobertura: { pedidosListados: 4, comDetalhe: 4, comEscrow: 4, pedidosComErro: [], liberacoesDisponiveis: true },
      shopee: {
        faturamentoBrutoComercial: { pedidos: 4, aposCupons: 400 },
        faturamentoPago: { pedidos: 3, aposCupons: 300 },
        porClasse: {},
        despesasPendentes: ["Ads", "FULL"],
        rotulosClasse: {},
        concluidas: {
          pedidos: 3, receitaAntesCupons: 303, cupons: 3, receitaAposCupons: 300, receitaComCusto: 200, receitaSemCusto: 100,
          repasse: 239.8, repasseComCusto: 160.2, repasseLiquidado: 159.2, repassePrevisto: 80.6, pedidosLiquidados: 2, pedidosPrevistos: 1, pedidosSemRepasse: 0,
          cmv: 80, imposto: 24.24, lc: 55.96, mc: 0.2798, coberturaCustosPercent: 66.67,
        },
        composicaoConcluidas: { comissaoBruta: 42, comissao: 36, servicoBruto: 19.2, servico: 19.2, transacao: 0, processamento: 0, freteComprador: 30, freteRebateShopee: 15, freteReal: 45, afiliados: 0, recargaAds: 0, cupomShopee: 4, moedas: 0, pix: 2, promocaoCartao: 0 },
      },
    },
    orderRows,
    detailedRows: [
      { "ID do pedido": "2611AAA", Classificação: "Concluída", Produto: "Tenda Medieval Grande", SKU: "TG-1", "ID do item": "10", Quantidade: 1, "Receita bruta": 101, "Receita após cupons": 100, "Receita líquida": 79.6, "Custo unitário": 40, CMV: 40, "Alíquota (%)": 12, Imposto: 12.12, LC: 27.48 },
      { "ID do pedido": "2611BBB", Classificação: "Concluída", Produto: "Tenda Medieval Grande", SKU: "TG-1", "ID do item": "10", Quantidade: 1, "Receita bruta": 101, "Receita após cupons": 100, "Receita líquida": 80.6, "Custo unitário": 40, CMV: 40, "Alíquota (%)": 12, Imposto: 12.12, LC: 28.48 },
      { "ID do pedido": "2611CCC", Classificação: "Concluída", Produto: "Lona Reforçada", SKU: "LN-2", "ID do item": "20", Quantidade: 1, "Receita bruta": 101, "Receita após cupons": 100, "Receita líquida": 79.6, CMV: null, Imposto: null, LC: null },
    ],
    ruleRows: ["2611AAA", "2611BBB", "2611CCC"].flatMap((id, i) => [
      { "ID do pedido": id, Classificação: "Concluída", Tipo: "servico", Regra: 1000091, Valor: 5 },
      { "ID do pedido": id, Classificação: "Concluída", Tipo: "comissao", Regra: 1000076, Valor: [12, 10, 14][i] },
    ]),
    pendencias: [
      { codigo: "CUSTO_AUSENTE", severidade: "atencao", mensagem: "Lona Reforçada sem custo na base" },
      { codigo: "DESPESAS_NAO_INFORMADAS", severidade: "atencao", mensagem: "Ads e FULL não informados" },
    ],
    ...extra,
  };
}

const cascata = () => screen.getByTestId("cascata-shopee-api");
// A cascata abre recolhida em passos; "Expandir tudo" mostra os componentes.
const abrir = async (usuario, rotulo) => {
  const expandir = within(cascata()).queryByRole("button", { name: "Expandir tudo" });
  if (expandir) await usuario.click(expandir);
  await usuario.click(within(cascata()).getByRole("button", { name: new RegExp(`${rotulo}.*ver composição`) }));
};
const painel = () => screen.getByTestId("painel-composicao-shopee");

describe("E1 · cascata Shopee interativa", () => {
  let fetchSpy;
  beforeEach(() => { fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => { throw new Error("não deveria chamar a rede"); }); });
  afterEach(() => fetchSpy.mockRestore());

  it("comissão: bruta × líquida, regra variável e faixas — sem chamada de rede", async () => {
    const usuario = userEvent.setup();
    render(<ResultadoShopeeApi processamento={processamento()} periodoLabel="Novembro/2026" />);
    await abrir(usuario, "Comissão");
    expect(painel().dataset.componente).toBe("comissao");
    expect(within(painel()).getByText("Líquida (após incentivos)")).toBeInTheDocument();
    const regras = within(painel()).getByTestId("composicao-regras");
    expect(within(regras).getByText(/varia por pedido/)).toBeInTheDocument();
    expect(within(painel()).getByTestId("composicao-faixas")).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("taxa de serviço proporcional aparece como % exato da receita", async () => {
    const usuario = userEvent.setup();
    render(<ResultadoShopeeApi processamento={processamento()} periodoLabel="Novembro/2026" />);
    await abrir(usuario, "Taxa de serviço");
    expect(within(painel()).getByText(/5,00% da receita · 3 de 3 pedidos exatos/)).toBeInTheDocument();
  });

  it("repasse: comprovado × previsto, aba Pedidos com filtro e busca", async () => {
    const usuario = userEvent.setup();
    render(<ResultadoShopeeApi processamento={processamento()} periodoLabel="Novembro/2026" />);
    await abrir(usuario, "Repasse Shopee");
    const estados = within(painel()).getByTestId("composicao-estados");
    expect(within(estados).getByText("Comprovado").closest("tr")).toHaveTextContent("2");
    expect(within(estados).getByText("Previsto").closest("tr")).toHaveTextContent("80,60");
    await usuario.click(within(painel()).getByRole("tab", { name: "Pedidos" }));
    const lista = within(painel()).getByTestId("composicao-pedidos");
    expect(lista.querySelectorAll("tbody tr[data-pedido]")).toHaveLength(3);
    await usuario.click(within(lista).getByRole("button", { name: /Previstos/ }));
    expect([...lista.querySelectorAll("tbody tr[data-pedido]")].map((tr) => tr.dataset.pedido)).toEqual(["2611BBB"]);
    await usuario.click(within(lista).getByRole("button", { name: /Todos/ }));
    await usuario.type(within(lista).getByRole("searchbox"), "lona");
    expect([...lista.querySelectorAll("tbody tr[data-pedido]")].map((tr) => tr.dataset.pedido)).toEqual(["2611CCC"]);
  });

  it("CMV: produto sem custo aparece como ausente (não vira zero) e a pendência é listada na origem", async () => {
    const usuario = userEvent.setup();
    render(<ResultadoShopeeApi processamento={processamento()} periodoLabel="Novembro/2026" />);
    await abrir(usuario, "CMV");
    expect(within(painel()).getByTestId("composicao-sem-custo")).toHaveTextContent("1 sem custo");
    const lona = within(painel()).getByTestId("composicao-produtos").querySelector('[data-produto="20||LN-2"]');
    expect(lona).toHaveTextContent("sem custo");
    await usuario.click(within(painel()).getByRole("tab", { name: "Origem e cobertura" }));
    const origem = within(painel()).getByTestId("composicao-origem");
    expect(origem).toHaveTextContent("Base Tenda (custos atuais da base)");
    expect(origem).toHaveTextContent("66,67% da receita concluída com custo");
    expect(origem).toHaveTextContent("Lona Reforçada sem custo na base");
    expect(origem).not.toHaveTextContent("Ads e FULL não informados");
  });

  it("fechamento salvo: a origem indica a base congelada", async () => {
    const usuario = userEvent.setup();
    render(<ResultadoShopeeApi processamento={processamento()} periodoLabel="Novembro/2026" salvoEm="2026-12-14T19:40:00Z" />);
    await abrir(usuario, "Impostos");
    expect(within(painel()).getByTestId("composicao-aliquotas")).toHaveTextContent("12%");
    await usuario.click(within(painel()).getByRole("tab", { name: "Origem e cobertura" }));
    expect(within(painel()).getByTestId("composicao-origem")).toHaveTextContent("congelada no salvamento");
  });

  it("despesa opcional vazia não desconta nem aparece na cascata; resultado final = LC (Venforce retirada)", async () => {
    const usuario = userEvent.setup();
    const base = processamento();
    const atual = {
      ...base,
      summary: {
        ...base.summary,
        versaoCalculo: "shopee-api-calculo/2.1",
        finalResult: 55.96,
        venforceTotal: undefined,
        shopee: { ...base.summary.shopee, despesasPendentes: [] },
      },
    };
    render(<ResultadoShopeeApi processamento={atual} periodoLabel="Novembro/2026" />);
    expect(cascata().querySelector('[data-degrau="ads"]')).toBeNull();
    expect(cascata().querySelector('[data-degrau="venforce"]')).toBeNull();
    await abrir(usuario, "Resultado final");
    const formula = within(painel()).getByTestId("composicao-formula");
    expect(formula).toHaveTextContent("Ads (não informado)");
    expect(formula).not.toHaveTextContent("Venforce");
    expect(formula).toHaveTextContent("= R$ 55,96");
  });

  it("versão salva na metodologia 2.0 reabre como foi calculada: Venforce descontada, despesa vazia pendente, aviso", async () => {
    const usuario = userEvent.setup();
    render(<ResultadoShopeeApi processamento={processamento()} periodoLabel="Novembro/2026" />);
    expect(screen.getByTestId("aviso-metodologia-20")).toHaveTextContent("Versão calculada na metodologia 2.0");
    expect(cascata().querySelector('[data-degrau="venforce"]')).toHaveTextContent("R$ 250,00");
    expect(cascata().querySelector('[data-degrau="ads"]')).toHaveTextContent("Pendente");
    expect(cascata().querySelector('[data-degrau="final"] [title]').getAttribute("title")).toMatch(/pendente até Ads, Venforce e FULL/);
    await abrir(usuario, "Resultado final");
    expect(within(painel()).getByTestId("composicao-formula")).toHaveTextContent("Venforce R$ 250,00");
  });

  it("linha da cascata inteira abre o painel (clique fora do rótulo)", async () => {
    const usuario = userEvent.setup();
    render(<ResultadoShopeeApi processamento={processamento()} periodoLabel="Novembro/2026" />);
    await usuario.click(cascata().querySelector('[data-degrau="lc"] .vf-fin-mesa-cascata__valor'));
    expect(painel().dataset.componente).toBe("lc");
    expect(within(painel()).getByTestId("composicao-formula")).toHaveTextContent("= R$ 55,96");
  });

  it("sem orderRows (resposta antiga): a cascata continua só de leitura", () => {
    render(<ResultadoShopeeApi processamento={processamento({ orderRows: undefined })} periodoLabel="Novembro/2026" />);
    expect(within(cascata()).queryByRole("button", { name: /ver composição/ })).toBeNull();
  });
});
