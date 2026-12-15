import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PainelPrecosShopee, parametrosDePrecos } from "./PrecosShopee.jsx";
import * as api from "../../../services/fechamentoShopeeApi.js";

vi.mock("../../../services/fechamentoShopeeApi.js", () => ({
  simularPrecosShopeeApi: vi.fn(),
  validarPrecosShopeeApi: vi.fn(),
  salvarCenarioShopeeApi: vi.fn(),
  listarCenariosShopeeApi: vi.fn(),
  abrirCenarioShopeeApi: vi.fn(),
  atualizarCenarioShopeeApi: vi.fn(),
}));

const prod = (over = {}) => ({
  chave: "1|", itemId: "1", modelId: "", produto: "Caneca", variacao: null, sku: "C1", quantidade: 3, projetavel: true, motivo: null,
  custoUnitario: 40, taxaEfetiva: 0.2, realizado: { preco: 100, mc: 0.3, lc: 90 }, projetado: null, impactoLc: null, ...over,
});
const resposta = (produtos, totais = {}) => ({
  ok: true, produtos, avisos: [], premissas: ["Mesmo volume vendido na versão (sem elasticidade de demanda)."], resultadoSha256: "a".repeat(64),
  totais: { produtosAlterados: 0, produtosProjetaveis: 1, produtosSemCusto: 0, realizado: { receitaAposCupons: 300, lc: 90, mc: 0.3 }, projetado: { receitaAposCupons: 300, lc: 90, mc: 0.3 }, impactoLc: 0, impactoReceita: 0, ...totais },
});
const props = { clienteSlug: "cli", clienteContaId: 7, periodo: "2026-11", calculoId: 5, onClose: () => {} };

describe("parametrosDePrecos", () => {
  it("preço individual entra por último (vence) e vazio é ignorado", () => {
    expect(parametrosDePrecos([{ tipo: "percentual", valor: "5", itens: ["1|"] }], { "1|": "120", "2|": " " })).toEqual({
      regras: [{ tipo: "percentual", valor: "5", itens: ["1|"] }, { tipo: "preco", valor: "120", itens: ["1|"] }],
    });
  });
});

describe("PainelPrecosShopee", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listarCenariosShopeeApi.mockResolvedValue({ cenarios: [] });
  });

  it("abre com o realizado, aplica % aos selecionados, simula e salva como tipo precos", async () => {
    api.simularPrecosShopeeApi.mockResolvedValueOnce(resposta([prod()]));
    render(<PainelPrecosShopee {...props} />);
    await screen.findByText("Caneca");
    expect(api.simularPrecosShopeeApi).toHaveBeenCalledWith(expect.objectContaining({ calculoId: 5, parametros: { regras: [] } }));
    expect(screen.getByText("Somente simulação")).toBeTruthy();
    expect(api.listarCenariosShopeeApi).toHaveBeenCalledWith(expect.objectContaining({ tipo: "precos" }));

    fireEvent.click(screen.getByLabelText("Selecionar Caneca"));
    fireEvent.change(screen.getByLabelText("Valor da alteração"), { target: { value: "10" } });
    fireEvent.click(screen.getByText("Aplicar aos selecionados"));
    expect(screen.getByText(/% sobre o preço: 10 em 1 produto/)).toBeTruthy();

    api.simularPrecosShopeeApi.mockResolvedValueOnce(resposta([prod({ projetado: { preco: 110, mc: 0.35, lc: 111 }, impactoLc: 21 })], { produtosAlterados: 1, impactoLc: 21 }));
    fireEvent.click(screen.getByText("Simular"));
    await waitFor(() => expect(api.simularPrecosShopeeApi).toHaveBeenLastCalledWith(expect.objectContaining({ parametros: { regras: [{ tipo: "percentual", valor: "10", itens: ["1|"] }] } })));
    await screen.findByText(/1 produto\(s\) com preço simulado/);

    api.salvarCenarioShopeeApi.mockResolvedValueOnce({ cenario: { id: 9, nome: "Caneca +10%", criadoEm: "2026-12-15T10:00:00Z" } });
    fireEvent.change(screen.getByLabelText("Nome do cenário de preço"), { target: { value: "Caneca +10%" } });
    fireEvent.click(screen.getByText("Salvar cenário de preço"));
    await waitFor(() =>
      expect(api.salvarCenarioShopeeApi).toHaveBeenCalledWith(expect.objectContaining({ tipo: "precos", nome: "Caneca +10%", calculoId: 5, resultadoSha256: "a".repeat(64) }))
    );
  });

  it("produto sem custo não pode ser selecionado; salvar fica bloqueado sem alteração", async () => {
    api.simularPrecosShopeeApi.mockResolvedValueOnce(resposta([prod({ chave: "2|", itemId: "2", produto: "Prato", projetavel: false, motivo: "sem custo em alguma venda", custoUnitario: null })]));
    render(<PainelPrecosShopee {...props} />);
    await screen.findByText("Prato");
    expect(screen.getByLabelText("Selecionar Prato").disabled).toBe(true);
    expect(screen.getByText("sem custo em alguma venda")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Nome do cenário de preço"), { target: { value: "x" } });
    expect(screen.getByText("Salvar cenário de preço").closest("button").disabled).toBe(true);
  });

  it("validar nos meses salvos mostra a confiança por produto", async () => {
    api.simularPrecosShopeeApi.mockResolvedValueOnce(resposta([prod()]));
    api.validarPrecosShopeeApi.mockResolvedValueOnce({ competencias: [{ competencia: "2026-10" }, { competencia: "2026-11" }], produtos: { "1|": { confianca: "alta", amplitude: 0.01, meses: [{ competencia: "2026-10", taxaEfetiva: 0.19 }, { competencia: "2026-11", taxaEfetiva: 0.2 }] } } });
    render(<PainelPrecosShopee {...props} />);
    await screen.findByText("Caneca");
    fireEvent.click(screen.getByText("Validar nos meses salvos"));
    await screen.findByText("alta");
    expect(screen.getByText(/2 competência\(s\) salva\(s\): 2026-10, 2026-11/)).toBeTruthy();
  });
});
