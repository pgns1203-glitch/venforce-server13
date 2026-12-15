// Campo ADS da Shopee: origem, cobertura, parcial e indisponível (nunca zero).
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { FechamentoAjustes } from "./FechamentoAjustes.jsx";
import { origemDoAds } from "../../../hooks/useAdsMercadoAds.js";

const base = { ads: "", affiliates: "", fullCost: "" };
const dadosOk = { investimentoAds: 5336.96, diasCobertos: 30, diasEsperados: 30, fonte: "banco", consultadoEm: "2026-12-15T12:00:00Z" };

function montar(ads, ajustes = base, origem = null) {
  return render(
    <FechamentoAjustes marketplace="shopee" ajustes={ajustes} onAjuste={vi.fn()} ads={{ atualizar: vi.fn(), ...ads }} adsOrigem={origem} onUsarAdsDaApi={vi.fn()} />
  );
}

describe("ADS Shopee automático", () => {
  it("ok: selo Shopee Ads, cobertura e 'investimento consumido'", () => {
    const ads = { status: "ok", dados: dadosOk, valorCampo: "5.336,96", origemApi: "shopee_ads" };
    montar(ads, { ...base, ads: "5.336,96" }, origemDoAds("5.336,96", ads));
    expect(screen.getAllByText("Shopee Ads").length).toBeGreaterThan(0);
    expect(screen.getByText(/30\/30 dias/)).toBeTruthy();
    expect(screen.getByText(/investimento consumido/)).toBeTruthy();
  });
  it("origem: igual ao da Shopee = shopee_ads; digitado = manual; vazio = null", () => {
    const ads = { status: "ok", dados: dadosOk, valorCampo: "5.336,96", origemApi: "shopee_ads" };
    expect(origemDoAds("5.336,96", ads)).toBe("shopee_ads");
    expect(origemDoAds("1.000,00", ads)).toBe("manual");
    expect(origemDoAds("", ads)).toBeNull();
    expect(origemDoAds("5.336,96", { status: "ok", valorCampo: "5.336,96" })).toBe("mercado_ads");
  });
  it("manual com valor da Shopee diferente: oferece voltar ao da Shopee", () => {
    const ads = { status: "ok", dados: dadosOk, valorCampo: "5.336,96", origemApi: "shopee_ads" };
    montar(ads, { ...base, ads: "1,00" }, "manual");
    expect(screen.getByText("Usar o da Shopee")).toBeTruthy();
  });
  it("parcial: mostra dias e valor, deixa claro que NÃO preencheu", () => {
    montar({ status: "parcial", dados: { diasCobertos: 14, diasEsperados: 14, investimentoParcial: 3567.51, motivo: "O mês ainda está em andamento" }, valorCampo: null });
    expect(screen.getByText(/parcial · 14 de 14 dias/)).toBeTruthy();
    expect(screen.getByText(/não preenchido/)).toBeTruthy();
    expect(screen.getAllByPlaceholderText("0,00")[0].value).toBe("");
  });
  it("indisponível: motivo claro, campo vazio (não zero)", () => {
    montar({ status: "indisponivel", dados: null, codigo: "SEM_GRANT_MARKETING", valorCampo: null });
    expect(screen.getByText(/não autorizou o app Marketing/)).toBeTruthy();
    expect(screen.getAllByPlaceholderText("0,00")[0].value).toBe("");
  });
  it("histórico expirado tem mensagem própria", () => {
    montar({ status: "indisponivel", dados: null, codigo: "HISTORICO_INDISPONIVEL", valorCampo: null });
    expect(screen.getByText(/não guarda mais o Ads/)).toBeTruthy();
  });
  it("Mercado Livre segue com o seu campo (sem regressão)", () => {
    render(<FechamentoAjustes marketplace="meli" ajustes={base} onAjuste={vi.fn()} ads={{ status: "carregando", dados: null, atualizar: vi.fn() }} full={{ status: "inativo" }} />);
    expect(screen.getByText(/Buscando no Mercado Ads/)).toBeTruthy();
  });
  it("sem hook ativo (inativo): campo manual simples", () => {
    montar({ status: "inativo", dados: null });
    expect(screen.queryByText(/Shopee Ads/)).toBeNull();
  });
});
