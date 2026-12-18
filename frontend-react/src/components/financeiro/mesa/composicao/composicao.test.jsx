import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ComposicaoProvider } from "./contexto.jsx";
import { ListaPedidos } from "./ListaPedidos.jsx";
import { ProdutosMesa } from "../ProdutosMesa.jsx";
import { origemDaComposicao } from "../../../../services/composicaoShopeeApi.js";
import { normalizarLinhas } from "../../../../utils/financeiro/produtos.js";

const rede = vi.hoisted(() => ({ chamar: vi.fn() }));
vi.mock("../../../../services/fechamentoViaApiApi.js", async (orig) => ({ ...(await orig()), chamar: rede.chamar }));

const ID = "TESTEAFILIADO01";
const comp = (id, rotulo, papel, valor, extra = {}) => ({ id, grupo: "tarifas", rotulo, papel, origem: "marketplace", campo: `order_income.${id}`, quem: null, descricao: `${rotulo}.`, sinal: papel === "repasse" ? -1 : 1, valor, efeito: papel === "repasse" ? -valor : valor, percentual: 0.1, maturidade: "confirmado", disponibilidade: valor === 0 ? "zero_confirmado" : "disponivel", relevante: !!valor, rateado: false, ...extra });
const linha = (id, extra = {}) => ({ id, criado: "2026-09-10T12:00:00.000Z", classe: "Concluída", participa: true, situacao: "liquidado", itens: 1, unidades: 1, skus: ["S"], produto: "Produto", variacao: "42", preco: 90.55, receita: 89.55, taxas: 28.54, afiliados: 9.43, repasse: 49.79, cmv: 45, imposto: 6.81, lc: -2.02, mc: -0.0226, ...extra });
const identidade = { cliente: "Cliente A", conta: "Loja A", contaId: 7, competencia: "2026-09", extracaoId: 3, calculoId: null, visao: "concluidas", baseCustos: "Base" };
const ficha = (pedido) => ({
  ok: true, identidade,
  ficha: {
    pedido, resumo: linha(pedido), classe: "Concluída", criterio: "Pedido concluído.", situacaoRepasse: "liquidado", status: "COMPLETED", criado: "2026-09-10T12:00:00.000Z",
    itens: [{ chave: `${pedido}#0`, itemId: "900001", modelId: "9042", sku: "S", produto: "Produto", variacao: "42", quantidade: 1, preco: 90.55, receita: 89.55, repasse: 49.79, custo: 45, cmv: 45, aliquota: 7.52, incidencia: 90.55, imposto: 6.81, lc: -2.02, mc: -0.0226 }],
    componentes: [comp("comissao", "Comissão", "repasse", 10.75), comp("protecao_frete", "Proteção de frete", "repasse", 0), comp("repasse", "Repasse da Shopee", "subtotal", 49.79)],
    equacoes: [{ id: "mc", titulo: "Margem de contribuição", operador: "/", formato: "percentual", resultado: -0.0226, confere: true, termos: [{ id: "lc", rotulo: "LC", efeito: -2.02 }, { id: "receita", rotulo: "Receita", efeito: 89.55 }] }],
    regras: [], participacao: { bruto: { participa: true }, concluidas: { participa: true }, validas: { participa: true } },
    linhaDoTempo: [{ id: "envio", rotulo: "Envio", data: null, estado: "ocorreu", detalhe: null }], verificacoes: [],
    evidencias: { fonte: "API", extracao: { id: 3, extraidoEm: "2026-10-02T12:00:00.000Z", integral: true }, payout: null, campos: [], naoMapeados: [], transformacoes: [] },
  },
});
const pagina = (pedidos) => ({ ok: true, identidade, total: pedidos.length, pagina: 1, paginas: 1, porPagina: 25, totais: { participantes: pedidos.length, receita: 1, repasse: 1, lc: 1 }, comissoesObservadas: [], pedidos });
const pv = { marketplace: "shopee", extracao: { id: 3 }, resultadoSha256: "a".repeat(64), summary: {}, ajustesEnviados: { ads: "100", affiliates: "", fullCost: "" } };
const Tela = ({ processamento = pv, conta = 7, children }) => <ComposicaoProvider clienteSlug="cli" clienteContaId={conta} periodo="2026-09" processamento={processamento}>{children}</ComposicaoProvider>;

beforeEach(() => {
  rede.chamar.mockReset();
  rede.chamar.mockImplementation(async (url, { corpo }) => (url.endsWith("/ficha") ? ficha(corpo.pedido) : pagina([linha(ID), linha("TESTESEMAFIL002")])));
});

describe("composição por produto e pedido", () => {
  it("origem: salvo usa o cálculo congelado; processado usa a extração e os ajustes; planilha e MELI não têm", () => {
    expect(origemDaComposicao({ ...pv, calculo: { id: 9 } })).toEqual({ calculoId: 9, visaoFinanceira: "concluidas" });
    expect(origemDaComposicao(pv)).toEqual({ extracaoId: 3, ads: "100", affiliates: "", fullCost: "", visaoFinanceira: "concluidas" });
    expect(origemDaComposicao({ ...pv, marketplace: "meli" })).toBeNull();
    expect(origemDaComposicao({ marketplace: "shopee" })).toBeNull();
  });

  it("ID inteiro, copiável, e abre a ficha com o resultado em tela como referência", async () => {
    const escrever = vi.fn().mockResolvedValue();
    Object.defineProperty(navigator, "clipboard", { value: { writeText: escrever }, configurable: true });
    render(<Tela><ListaPedidos /></Tela>);
    const abrir = await screen.findByRole("button", { name: ID });
    fireEvent.click(within(abrir.closest("td")).getByRole("button", { name: "Copiar ID do pedido" }));
    await waitFor(() => expect(escrever).toHaveBeenCalledWith(ID));
    fireEvent.click(abrir);
    const f = await screen.findByTestId("ficha-pedido");
    expect(rede.chamar.mock.calls.find(([u]) => u.endsWith("/ficha"))[1].corpo).toMatchObject({ clienteContaId: 7, periodo: "2026-09", resultadoSha256: pv.resultadoSha256, pedido: ID });
    expect(within(f).getByText(/Repasse liberado/)).toBeInTheDocument();
    expect(within(f).queryByText("Proteção de frete")).not.toBeInTheDocument();
    fireEvent.click(within(f).getByRole("button", { name: /Mostrar todos os componentes \(\+1\)/ }));
    expect(within(f).getByText("Proteção de frete")).toBeInTheDocument();
  });

  it("trocar de conta descarta a ficha e a resposta atrasada da conta anterior", async () => {
    let soltar;
    const { rerender } = render(<Tela><ListaPedidos /></Tela>);
    fireEvent.click(await screen.findByRole("button", { name: ID }));
    await screen.findByTestId("ficha-pedido");
    rede.chamar.mockImplementation((url, { corpo }) => new Promise((ok) => { if (corpo.clienteContaId === 8) soltar = () => ok(pagina([linha("PEDIDODACONTA8")])); }));
    rerender(<Tela conta={8}><ListaPedidos /></Tela>);
    expect(screen.queryByTestId("ficha-pedido")).not.toBeInTheDocument();
    expect(screen.queryByText(ID)).not.toBeInTheDocument();
    await waitFor(() => expect(soltar).toBeTypeOf("function"));
    soltar();
    expect(await screen.findByText("PEDIDODACONTA8")).toBeInTheDocument();
  });

  it("resultado divergente é dito e não oferece repetir", async () => {
    rede.chamar.mockRejectedValue(Object.assign(new Error("O resultado mudou"), { codigo: "RESULTADO_DIVERGENTE" }));
    render(<Tela><ListaPedidos /></Tela>);
    expect(await screen.findByRole("alert")).toHaveTextContent("O resultado mudou");
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
  });

  it("produto Shopee pela API abre as abas; fora dela continua a expansão de sempre", async () => {
    const linhas = normalizarLinhas([{ "ID do item": "900001", "ID do model": "9042", SKU: "S", Produto: "Produto", Quantidade: 1, "Receita após cupons": 89.55, "Receita líquida": 49.79, CMV: 45, Imposto: 6.81, LC: -2.02, "MC (%)": -2.26, "Receita com custo": 89.55, "Linhas sem LC": 0 }]);
    rede.chamar.mockImplementation(async () => ({ ok: true, identidade, resumo: { pedidos: 1, unidades: 1, resultadoAtribuido: null }, foraDoResultado: 0, componentes: [comp("comissao", "Comissão", "repasse", 10.75)], equacoes: [], variacoes: [] }));
    const { unmount } = render(<Tela><ProdutosMesa linhas={linhas} marketplace="shopee" /></Tela>);
    fireEvent.click(screen.getByText("Produto", { selector: ".vf-fin-mesa-produto__titulo" }).closest("[role=button]"));
    expect(await screen.findByRole("tab", { name: "Pedidos (1)" })).toBeInTheDocument();
    unmount();
    render(<Tela processamento={null}><ProdutosMesa linhas={linhas} marketplace="shopee" /></Tela>);
    fireEvent.click(screen.getByText("Produto", { selector: ".vf-fin-mesa-produto__titulo" }).closest("[role=button]"));
    expect(screen.getByText("Composição do produto")).toBeInTheDocument();
  });
});
