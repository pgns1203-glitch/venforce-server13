// Auditoria 17/12/2026 — troca de cliente/conta/competência no Financeiro V3:
// nenhum dado do contexto anterior pode ser devolvido para o contexto novo,
// nem por um render, com respostas lentas, fora de ordem ou com falha.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

const pendentes = new Map();
const pedir = (chave) =>
  new Promise((resolve, reject) => {
    pendentes.set(chave, { resolve, reject });
  });

vi.mock("../services/financeiroApi.js", () => ({
  obterFinanceiro: (slug, { clienteContaId, periodo, signal }) => {
    const p = pedir(`fin|${slug}|${clienteContaId}|${periodo}`);
    signal?.addEventListener("abort", () => pendentes.get(`fin|${slug}|${clienteContaId}|${periodo}`)?.reject(Object.assign(new Error("abort"), { name: "AbortError" })));
    return p;
  },
}));
vi.mock("../services/fechamentoShopeeApi.js", () => ({
  listarVersoesShopeeApi: ({ clienteSlug, clienteContaId, periodo }) => pedir(`ver|${clienteSlug}|${clienteContaId}|${periodo}`),
  obterCalculoShopeeApi: ({ clienteSlug, clienteContaId, periodo, calculoId }) => pedir(`calc|${clienteSlug}|${clienteContaId}|${periodo}|${calculoId}`),
}));
vi.mock("../services/entregasApi.js", () => ({
  listarEntregasDeFechamento: (slug, { clienteContaId }) => pedir(`ent|${slug}|${clienteContaId}`),
  buscarEntrega: (id) => pedir(`entrega|${id}`),
  publicarEntrega: vi.fn(),
  despublicarEntrega: vi.fn(),
  excluirEntrega: vi.fn(),
}));
vi.mock("../utils/periodoUrl.js", () => ({ lerPeriodoDaUrl: () => "2026-07", escreverPeriodoNaUrl: () => {} }));

import { useFinanceiro } from "./useFinanceiro.js";
import { useVersoesShopee } from "./useVersoesShopee.js";
import { useEntregasFechamento } from "./useEntregasFechamento.js";
import { useResumoSalvo } from "./useResumoSalvo.js";
import { useCalculoShopeeSalvo } from "./useCalculoShopeeSalvo.js";

const resolver = async (chave, valor) => act(async () => pendentes.get(chave).resolve(valor));
const contexto = (clienteContaId, periodo) => ({ contexto: { clienteContaId, periodo }, resultado: { conta: clienteContaId, periodo } });

beforeEach(() => pendentes.clear());

describe("useFinanceiro: troca de contexto", () => {
  it("trocar de conta não devolve o resultado da conta anterior nem por um render", async () => {
    const vistos = [];
    const { result, rerender } = renderHook((p) => {
      const r = useFinanceiro(p);
      vistos.push({ conta: p.clienteContaId, dados: r.dados });
      return r;
    }, { initialProps: { clienteSlug: "c", clienteContaId: 21, pronta: true } });
    await resolver("fin|c|21|2026-07", contexto(21, "2026-07"));
    expect(result.current.dados.resultado.conta).toBe(21);
    expect(result.current.contextoValidado).toBe(true);

    vistos.length = 0;
    rerender({ clienteSlug: "c", clienteContaId: 133, pronta: true });
    // Nenhum render com conta 133 trouxe dados da 21.
    expect(vistos.every((v) => v.conta !== 133 || v.dados === null)).toBe(true);
    expect(result.current.carregando).toBe(true);
    expect(result.current.contextoValidado).toBe(false);
    await resolver("fin|c|133|2026-07", contexto(133, "2026-07"));
    expect(result.current.dados.resultado.conta).toBe(133);
  });

  it("trocar de competência invalida na hora; resposta lenta da competência antiga não sobrescreve", async () => {
    const { result } = renderHook(() => useFinanceiro({ clienteSlug: "c", clienteContaId: 21, pronta: true }));
    act(() => result.current.setPeriodo("2026-08"));
    expect(result.current.dados).toBeNull();
    // A resposta de julho chega depois (abortada/descartada): nada muda.
    await act(async () => pendentes.get("fin|c|21|2026-07").resolve(contexto(21, "2026-07")));
    expect(result.current.dados).toBeNull();
    await resolver("fin|c|21|2026-08", contexto(21, "2026-08"));
    expect(result.current.dados.resultado.periodo).toBe("2026-08");
  });

  it("trocas rápidas (A→B→A): vale só a última, sem reaproveitar a leitura antiga de A", async () => {
    const { result, rerender } = renderHook((p) => useFinanceiro(p), { initialProps: { clienteSlug: "c", clienteContaId: 1, pronta: true } });
    await resolver("fin|c|1|2026-07", contexto(1, "2026-07"));
    rerender({ clienteSlug: "c", clienteContaId: 2, pronta: true });
    rerender({ clienteSlug: "c", clienteContaId: 1, pronta: true });
    expect(result.current.dados).toBeNull(); // relê A — não devolve a leitura velha
    await resolver("fin|c|1|2026-07", contexto(1, "2026-07"));
    expect(result.current.dados.resultado.conta).toBe(1);
  });

  it("trocar de cliente também invalida", async () => {
    const { result, rerender } = renderHook((p) => useFinanceiro(p), { initialProps: { clienteSlug: "a", clienteContaId: 5, pronta: true } });
    await resolver("fin|a|5|2026-07", contexto(5, "2026-07"));
    rerender({ clienteSlug: "b", clienteContaId: 5, pronta: true });
    expect(result.current.dados).toBeNull();
  });

  it("falha de rede: erro do contexto novo, sem dados do anterior", async () => {
    const { result, rerender } = renderHook((p) => useFinanceiro(p), { initialProps: { clienteSlug: "c", clienteContaId: 21, pronta: true } });
    await resolver("fin|c|21|2026-07", contexto(21, "2026-07"));
    rerender({ clienteSlug: "c", clienteContaId: 133, pronta: true });
    await act(async () => pendentes.get("fin|c|133|2026-07").reject(new Error("Failed to fetch")));
    expect(result.current.dados).toBeNull();
    expect(result.current.erro.mensagem).toBe("Failed to fetch");
    expect(result.current.contextoValidado).toBe(false);
  });

  it("resposta de outro contexto (eco divergente) é recusada", async () => {
    const { result } = renderHook(() => useFinanceiro({ clienteSlug: "c", clienteContaId: 21, pronta: true }));
    await resolver("fin|c|21|2026-07", contexto(133, "2026-07"));
    expect(result.current.dados).toBeNull();
    expect(result.current.erro.codigo).toBe("contexto_divergente");
  });

  it("recarregar o MESMO contexto mantém os dados dele durante a releitura", async () => {
    const { result } = renderHook(() => useFinanceiro({ clienteSlug: "c", clienteContaId: 21, pronta: true }));
    await resolver("fin|c|21|2026-07", contexto(21, "2026-07"));
    act(() => result.current.recarregar());
    expect(result.current.dados.resultado.conta).toBe(21);
    expect(result.current.contextoValidado).toBe(false); // releitura em curso: ações esperam
  });
});

describe("useVersoesShopee / useEntregasFechamento / salvos: nada do contexto anterior", () => {
  it("versões: a vigente da competência anterior não vale para a nova", async () => {
    const { result, rerender } = renderHook((p) => useVersoesShopee(p), { initialProps: { clienteSlug: "c", clienteContaId: 138, periodo: "2026-11" } });
    await resolver("ver|c|138|2026-11", { versoes: [], entregaAtual: { calculoId: 33, legado: false } });
    expect(result.current.dados.entregaAtual.calculoId).toBe(33);
    rerender({ clienteSlug: "c", clienteContaId: 138, periodo: "2026-12" });
    expect(result.current.dados).toBeNull();
    expect(result.current.carregando).toBe(true);
  });

  it("entregas: a lista da conta anterior não é devolvida para a nova", async () => {
    const { result, rerender } = renderHook((p) => useEntregasFechamento(p), { initialProps: { clienteSlug: "c", clienteContaId: 21, habilitado: true } });
    await resolver("ent|c|21", { entregas: [{ id: 1, cliente_conta_id: 21 }] });
    expect(result.current.entregas).toHaveLength(1);
    rerender({ clienteSlug: "c", clienteContaId: 133, habilitado: true });
    expect(result.current.entregas).toBeNull();
    expect(result.current.carregando).toBe(true);
    await resolver("ent|c|133", { entregas: [] });
    await waitFor(() => expect(result.current.entregas).toEqual([]));
  });

  it("resumo salvo: trocar de entrega não mostra o resumo anterior", async () => {
    const { result, rerender } = renderHook((p) => useResumoSalvo(p), { initialProps: { entregaId: 1 } });
    await resolver("entrega|1", { entrega: { payload_json: { summary: { finalResult: 10 } } } });
    expect(result.current.summary.finalResult).toBe(10);
    rerender({ entregaId: 2 });
    expect(result.current.summary).toBeNull();
    expect(result.current.carregando).toBe(true);
  });

  it("cálculo Shopee salvo: trocar de competência não mostra o cálculo anterior", async () => {
    const { result, rerender } = renderHook((p) => useCalculoShopeeSalvo(p), { initialProps: { clienteSlug: "c", clienteContaId: 138, periodo: "2026-11", calculoId: 33 } });
    await resolver("calc|c|138|2026-11|33", { summary: { finalResult: 1 } });
    expect(result.current.dados.summary.finalResult).toBe(1);
    rerender({ clienteSlug: "c", clienteContaId: 138, periodo: "2026-12", calculoId: 33 });
    expect(result.current.dados).toBeNull();
  });
});
