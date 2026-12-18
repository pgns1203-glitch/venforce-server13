import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const api = vi.hoisted(() => ({
  listar: vi.fn(),
  criar: vi.fn(),
  atualizar: vi.fn(),
  organizar: vi.fn(),
}));
vi.mock("../../../services/bibliotecaFinanceiraApi.js", () => ({
  listarBibliotecaFinanceira: (...a) => api.listar(...a),
  criarPastaBiblioteca: (...a) => api.criar(...a),
  atualizarPastaBiblioteca: (...a) => api.atualizar(...a),
  organizarItemBiblioteca: (...a) => api.organizar(...a),
}));

import { BibliotecaFinanceira } from "./BibliotecaFinanceira.jsx";
import { montarBiblioteca, conteudoDaPasta, opcoesDePasta, linkDoFinanceiro, infoPasta, ordenarDocs, linkDoDocumento, podeCompararVersoes, podeAbrirCenario } from "../../../utils/financeiro/biblioteca.js";

const DADOS = {
  ok: true,
  contas: [
    { id: 10, marketplace: "shopee", nome: "Shopee Loja", ativo: true },
    { id: 11, marketplace: "meli", nome: "ML Loja", ativo: true },
  ],
  documentos: [
    { tipo: "entrega", id: 100, contaId: 10, marketplace: "shopee", competencia: "2026-11", publicado: false, criadoPor: "Ana", criadoEm: "2026-12-10T10:00:00Z", atualizadoEm: "2026-12-12T10:00:00Z", resumo: { resultadoFinal: 4600.6, lc: 6220.6, mc: 0.1361, cobertura: 98.11 } },
    { tipo: "entrega", id: 101, contaId: 11, marketplace: "meli", competencia: "2026-11", publicado: true, criadoPor: "Bia", criadoEm: "2026-12-09T10:00:00Z", atualizadoEm: "2026-12-11T10:00:00Z", resumo: { resultadoFinal: null, lc: 1500.25, mc: 0.12, cobertura: null } },
    { tipo: "entrega", id: 102, contaId: 11, marketplace: "meli", competencia: "2026-10", publicado: false, criadoPor: "Bia", criadoEm: "2026-11-05T10:00:00Z", resumo: { resultadoFinal: 900, lc: 1100, mc: 0.1, cobertura: 97 } },
    { tipo: "cenario", id: 300, contaId: 10, marketplace: "shopee", competencia: "2026-11", titulo: "Ads 1000", cenarioTipo: "fechamento", criadoPor: "Ana", criadoEm: "2026-12-13T10:00:00Z", resumo: { resultadoFinal: 5100.6, lc: 6220.6, mc: 0.1361, cobertura: null } },
  ],
  pastas: [{ id: 1, paiId: null, nome: "Reunião trimestral", arquivada: false, criadoPor: "Ana" }],
  itens: [{ tipo: "entrega", id: 102, pastaId: 1, arquivado: false }],
};

beforeEach(() => {
  api.listar.mockReset().mockResolvedValue(DADOS);
  api.criar.mockReset().mockResolvedValue({ ok: true, pasta: { id: 2 } });
  api.atualizar.mockReset().mockResolvedValue({ ok: true });
  api.organizar.mockReset().mockResolvedValue({ ok: true });
});

const bib = () => screen.getByTestId("biblioteca-financeira");
const abrir = async (u, nome) => u.click(within(bib()).getByRole("button", { name: new RegExp(nome) }));

describe("utils da Biblioteca", () => {
  it("árvore automática por conta › ano › competência, para qualquer marketplace; pasta do cliente só organiza", () => {
    const b = montarBiblioteca(DADOS);
    expect(conteudoDaPasta(b, "raiz").pastas).toEqual(["conta:10", "conta:11", "pasta:1", "arquivados"]);
    expect(conteudoDaPasta(b, "conta:11").pastas).toEqual(["ano:11:2026"]);
    expect(conteudoDaPasta(b, "ano:11:2026").pastas).toEqual(["comp:11:2026-11", "comp:11:2026-10"]);
    // o fechamento na pasta do cliente continua na competência dele
    expect(conteudoDaPasta(b, "comp:11:2026-10").docs.map((d) => d.chave)).toEqual(["entrega:102"]);
    expect(conteudoDaPasta(b, "pasta:1").docs.map((d) => d.chave)).toEqual(["entrega:102"]);
    expect(conteudoDaPasta(b, "comp:10:2026-11").docs.map((d) => d.chave)).toEqual(["entrega:100", "cenario:300"]);
  });

  it("arquivado sai das pastas e vai para Arquivados; pasta de destino nunca inclui a própria", () => {
    const b = montarBiblioteca({ ...DADOS, itens: [{ tipo: "entrega", id: 100, pastaId: null, arquivado: true }], pastas: [...DADOS.pastas, { id: 2, paiId: 1, nome: "Q4" }] });
    expect(conteudoDaPasta(b, "comp:10:2026-11").docs.map((d) => d.chave)).toEqual(["cenario:300"]);
    expect(conteudoDaPasta(b, "arquivados").docs.map((d) => d.chave)).toEqual(["entrega:100"]);
    expect(opcoesDePasta(b).map((o) => `${o.nivel}:${o.nome}`)).toEqual(["0:Reunião trimestral", "1:Q4"]);
    expect(opcoesDePasta(b, { excluir: 1 })).toEqual([]);
  });

  it("legado sem conta fica numa pasta por marketplace; sem competência fica na raiz da pasta", () => {
    const b = montarBiblioteca({
      ...DADOS,
      documentos: [
        ...DADOS.documentos,
        { tipo: "entrega", id: 400, contaId: null, marketplace: "meli", competencia: "2026-05", periodoOriginal: "Maio 2026", resumo: {} },
        { tipo: "entrega", id: 401, contaId: null, marketplace: "shopee", competencia: null, periodoOriginal: "Fechamento especial", resumo: {} },
      ],
    });
    expect(conteudoDaPasta(b, "raiz").pastas).toEqual(["conta:10", "conta:11", "conta:sem-meli", "conta:sem-shopee", "pasta:1", "arquivados"]);
    expect(infoPasta(b, "conta:sem-meli")).toMatchObject({ nome: "Sem conta · Mercado Livre (legado)", marketplace: "meli", legado: true });
    expect(conteudoDaPasta(b, "comp:sem-meli:2026-05").docs.map((d) => d.chave)).toEqual(["entrega:400"]);
    const semComp = conteudoDaPasta(b, "conta:sem-shopee").docs;
    expect(semComp.map((d) => [d.chave, d.nome])).toEqual([["entrega:401", "Fechamento especial"]]);
  });

  it("abrir leva ao Financeiro da conta e competência do documento", () => {
    expect(linkDoFinanceiro("loja", { contaId: 11, competencia: "2026-11" })).toBe("financeiro-v3.html?cliente=loja&conta=11&periodo=2026-11");
    expect(linkDoFinanceiro("loja", { tipo: "entrega", id: 5, contaId: 11, competencia: "2026-11" })).toBe("financeiro-v3.html?cliente=loja&conta=11&periodo=2026-11&entrega=5");
    // Legado sem conta identificável nunca abre numa conta qualquer.
    expect(linkDoFinanceiro("loja", { tipo: "entrega", id: 6, contaId: null, competencia: "2026-07" })).toBeNull();
  });

  it("vínculo do servidor (auditoria 17/12): legado associado vai para a conta; ambíguo e incompatível vão para Legados sem vínculo", () => {
    const b = montarBiblioteca({
      ...DADOS,
      documentos: [
        ...DADOS.documentos,
        { tipo: "entrega", id: 501, contaId: null, marketplace: "meli", competencia: "2026-07", vinculo: { tipo: "legado_associado", contaId: 11 }, resumo: {} },
        { tipo: "entrega", id: 503, contaId: null, marketplace: "shopee", competencia: "2026-07", vinculo: { tipo: "sem_vinculo", contaId: null, motivo: "O cliente tem 2 contas shopee; o documento não diz de qual é." }, resumo: {} },
        { tipo: "entrega", id: 506, contaId: 11, marketplace: "shopee", competencia: "2026-09", publicado: true, tokenPublico: "tok506", vinculo: { tipo: "incompativel", contaId: 11 }, resumo: {} },
      ],
    });
    expect(conteudoDaPasta(b, "raiz").pastas).toEqual(["conta:10", "conta:11", "conta:sem-vinculo", "pasta:1", "arquivados"]);
    expect(infoPasta(b, "conta:sem-vinculo")).toMatchObject({ nome: "Legados sem vínculo", semVinculo: true });
    expect(conteudoDaPasta(b, "comp:11:2026-07").docs.map((d) => d.chave)).toEqual(["entrega:501"]);
    expect(conteudoDaPasta(b, "comp:sem-vinculo:2026-07").docs.map((d) => d.chave)).toEqual(["entrega:503"]);
    expect(conteudoDaPasta(b, "comp:sem-vinculo:2026-09").docs.map((d) => d.chave)).toEqual(["entrega:506"]);
    expect(conteudoDaPasta(b, "comp:11:2026-09").docs).toEqual([]);
    const assoc = b.docs.find((d) => d.id === 501);
    expect(linkDoFinanceiro("loja", assoc)).toBe("financeiro-v3.html?cliente=loja&conta=11&periodo=2026-07&entrega=501");
    expect(linkDoFinanceiro("loja", b.docs.find((d) => d.id === 503))).toBeNull();
    expect(linkDoFinanceiro("loja", b.docs.find((d) => d.id === 506))).toBeNull();
  });
});

describe("BibliotecaFinanceira", () => {
  it("raiz mostra as contas Shopee e Mercado Livre, as pastas do cliente, Arquivados e os recentes", async () => {
    render(<BibliotecaFinanceira clienteSlug="loja" clienteNome="Loja" />);
    expect(await within(bib()).findByRole("button", { name: /Shopee Loja/ })).toBeInTheDocument();
    expect(within(bib()).getByRole("button", { name: /ML Loja/ })).toBeInTheDocument();
    expect(within(bib()).getByRole("button", { name: /Reunião trimestral/ })).toBeInTheDocument();
    expect(bib().querySelector('[data-pasta="arquivados"]')).toBeInTheDocument();
    // Atalhos Início / Recentes / Arquivados ao lado da trilha.
    expect(within(bib()).getByRole("button", { name: "Recentes", pressed: false })).toBeInTheDocument();
    const recentes = within(bib()).getByRole("region", { name: "Recentes" });
    expect(within(recentes).getAllByRole("article")).toHaveLength(4);
    expect(api.listar).toHaveBeenCalledWith("loja", expect.any(Object));
  });

  it("fechamento do Mercado Livre abre na experiência atual do MELI (link da conta e competência), com os números gravados", async () => {
    const u = userEvent.setup();
    render(<BibliotecaFinanceira clienteSlug="loja" clienteNome="Loja" />);
    await within(bib()).findByRole("button", { name: /ML Loja/ });
    await abrir(u, "ML Loja");
    await abrir(u, "^2026");
    await abrir(u, "Novembro/2026");
    await u.click(within(bib()).getByRole("button", { name: /Fechamento Novembro\/2026: detalhes/ }));
    const det = screen.getByTestId("biblioteca-detalhes");
    expect(det).toHaveTextContent("R$ 1.500,25");
    expect(det).toHaveTextContent("Publicado");
    // Abre o documento EXATO (id) na conta e competência dele — nunca a conta da sessão.
    expect(within(det).getByRole("link", { name: "Abrir no Financeiro" })).toHaveAttribute("href", "financeiro-v3.html?cliente=loja&conta=11&periodo=2026-11&entrega=101");
  });

  it("Legados sem vínculo: consulta os números gravados e o link publicado, sem abrir numa conta", async () => {
    api.listar.mockResolvedValue({
      ...DADOS,
      documentos: [
        ...DADOS.documentos,
        { tipo: "entrega", id: 506, contaId: 11, marketplace: "shopee", competencia: "2026-09", publicado: true, tokenPublico: "tok506", vinculo: { tipo: "incompativel", contaId: 11 }, resumo: { resultadoFinal: 500.5, lc: null, mc: null, cobertura: null } },
      ],
    });
    const u = userEvent.setup();
    render(<BibliotecaFinanceira clienteSlug="loja" clienteNome="Loja" />);
    await within(bib()).findByRole("button", { name: /Legados sem vínculo/ });
    await abrir(u, "Legados sem vínculo");
    await abrir(u, "^2026");
    await abrir(u, "Setembro/2026");
    await u.click(within(bib()).getByRole("button", { name: /Fechamento Setembro\/2026: detalhes/ }));
    const det = screen.getByTestId("biblioteca-detalhes");
    expect(det).toHaveTextContent("R$ 500,50");
    expect(det).toHaveTextContent("Legado sem vínculo");
    expect(within(det).queryByRole("link", { name: "Abrir no Financeiro" })).not.toBeInTheDocument();
    expect(within(det).getByRole("link", { name: "Abrir apresentação publicada" }).getAttribute("href")).toContain("tok506");
  });

  it("criar pasta grava só a organização e relê a Biblioteca", async () => {
    const u = userEvent.setup();
    render(<BibliotecaFinanceira clienteSlug="loja" clienteNome="Loja" />);
    await within(bib()).findByRole("button", { name: /Shopee Loja/ });
    await u.click(screen.getByRole("button", { name: "Nova pasta" }));
    await u.type(screen.getByRole("textbox", { name: "Nome da nova pasta" }), "Negociação fornecedor");
    await u.click(screen.getByRole("button", { name: "Criar" }));
    await waitFor(() => expect(api.criar).toHaveBeenCalledWith("loja", { nome: "Negociação fornecedor", paiId: null }));
    await waitFor(() => expect(api.listar).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Pasta “Negociação fornecedor” criada/)).toBeInTheDocument();
  });

  it("mover um fechamento para a pasta e desfazer; arquivar não apaga", async () => {
    const u = userEvent.setup();
    render(<BibliotecaFinanceira clienteSlug="loja" clienteNome="Loja" />);
    await within(bib()).findByRole("button", { name: /Shopee Loja/ });
    const recentes = within(bib()).getByRole("region", { name: "Recentes" });
    await u.click(within(recentes).getAllByRole("button", { name: /Fechamento Novembro\/2026: detalhes/ })[0]);
    const det = screen.getByTestId("biblioteca-detalhes");
    await u.selectOptions(within(det).getByRole("combobox", { name: "Pasta do cliente" }), "1");
    await u.click(within(det).getByRole("button", { name: "Mover" }));
    await waitFor(() => expect(api.organizar).toHaveBeenCalledWith("loja", expect.objectContaining({ tipo: "entrega", id: 100 }), { pastaId: 1 }));
    await u.click(await screen.findByRole("button", { name: "Desfazer" }));
    await waitFor(() => expect(api.organizar).toHaveBeenLastCalledWith("loja", expect.objectContaining({ tipo: "entrega", id: 100 }), { pastaId: null }));
    await u.click(within(screen.getByTestId("biblioteca-detalhes")).getByRole("button", { name: "Arquivar" }));
    await waitFor(() => expect(api.organizar).toHaveBeenLastCalledWith("loja", expect.objectContaining({ id: 100 }), { arquivado: true }));
    expect(await screen.findByText(/arquivado\. Nada foi apagado/)).toBeInTheDocument();
  });

  it("busca em toda a biblioteca (marketplace, conta, competência)", async () => {
    const u = userEvent.setup();
    render(<BibliotecaFinanceira clienteSlug="loja" clienteNome="Loja" />);
    await within(bib()).findByRole("button", { name: /Shopee Loja/ });
    await u.type(screen.getByRole("searchbox", { name: "Buscar na biblioteca" }), "mercado livre");
    const docs = within(bib()).getByRole("region", { name: "Documentos" });
    expect(within(docs).getAllByRole("article").map((a) => a.getAttribute("data-doc")).sort()).toEqual(["entrega:101", "entrega:102"]);
  });

  it("pasta do cliente: renomear e arquivar; falha de escrita não muda nada e avisa", async () => {
    const u = userEvent.setup();
    render(<BibliotecaFinanceira clienteSlug="loja" clienteNome="Loja" />);
    await within(bib()).findByRole("button", { name: /Reunião trimestral/ });
    await abrir(u, "Reunião trimestral");
    await u.click(screen.getByRole("button", { name: "Renomear" }));
    const campo = screen.getByRole("textbox", { name: "Novo nome da pasta" });
    await u.clear(campo);
    await u.type(campo, "Reunião Q4");
    api.atualizar.mockRejectedValueOnce(new Error("Pasta não encontrada neste cliente."));
    await u.click(screen.getByRole("button", { name: "Salvar nome" }));
    expect(await screen.findByText("Pasta não encontrada neste cliente.")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Salvar nome" }));
    await waitFor(() => expect(api.atualizar).toHaveBeenLastCalledWith("loja", 1, { nome: "Reunião Q4" }));
    await u.click(await screen.findByRole("button", { name: "Arquivar pasta" }));
    await waitFor(() => expect(api.atualizar).toHaveBeenLastCalledWith("loja", 1, { arquivada: true }));
  });
});

describe("Biblioteca · ações de documento (menu ⋯, lote, atalhos)", () => {
  const DADOS2 = {
    ...DADOS,
    documentos: DADOS.documentos.map((d) => (d.id === 101 ? { ...d, tokenPublico: "tok-101" } : d.id === 100 ? { ...d, fonteVendas: "api-shopee", calculoId: 9 } : d)),
  };
  beforeEach(() => api.listar.mockResolvedValue(DADOS2));

  it("menu ⋯ só oferece ações reais: versões para Shopee via API, cenário para cenário, link só se publicado", async () => {
    const u = userEvent.setup();
    render(<BibliotecaFinanceira clienteSlug="loja" clienteNome="Loja" />);
    const recentes = await within(bib()).findByRole("region", { name: "Recentes" });
    const docShopee = recentes.querySelector('[data-doc="entrega:100"]');
    await u.click(within(docShopee).getByRole("button", { name: /^Ações de/ }));
    const itens = within(docShopee).getAllByRole("menuitem").map((b) => b.textContent);
    expect(itens).toEqual(["Abrir", "Detalhes", "Mover…", "Comparar versões", "Arquivar"]);
    await u.keyboard("{Escape}");
    const docMl = recentes.querySelector('[data-doc="entrega:101"]');
    await u.click(within(docMl).getByRole("button", { name: /^Ações de/ }));
    expect(within(docMl).getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["Abrir", "Detalhes", "Mover…", "Copiar link do cliente", "Arquivar"]);
  });

  it("seleção múltipla: arquivar em lote grava cada documento e oferece desfazer", async () => {
    const u = userEvent.setup();
    render(<BibliotecaFinanceira clienteSlug="loja" clienteNome="Loja" />);
    await abrir(u, "Recentes");
    const docs = await within(bib()).findByRole("region", { name: "Documentos" });
    const marcas = within(docs).getAllByRole("checkbox");
    await u.click(marcas[0]);
    await u.click(marcas[1]);
    const lote = within(bib()).getByTestId("biblioteca-lote");
    expect(lote).toHaveTextContent("2 selecionado(s)");
    await u.click(within(lote).getByRole("button", { name: "Arquivar" }));
    await waitFor(() => expect(api.organizar).toHaveBeenCalledTimes(2));
    expect(api.organizar.mock.calls.every(([, , m]) => m.arquivado === true)).toBe(true);
    expect(await within(bib()).findByText(/2 documentos arquivado\(s\)\. Nada foi apagado nem despublicado/)).toBeInTheDocument();
    await u.click(within(bib()).getByRole("button", { name: "Desfazer" }));
    await waitFor(() => expect(api.organizar).toHaveBeenCalledTimes(4));
    expect(api.organizar.mock.calls.slice(2).every(([, , m]) => m.arquivado === false)).toBe(true);
  });

  it("utils: ordenação e links profundos sem inventar ação", () => {
    const b = montarBiblioteca(DADOS2);
    expect(ordenarDocs(b.docs, "resultado").map((d) => d.chave)[0]).toBe("cenario:300");
    expect(ordenarDocs(b.docs, "nome").map((d) => d.nome)[0]).toMatch(/^Ads 1000|^Fechamento/);
    const cen = b.docs.find((d) => d.chave === "cenario:300");
    expect(podeAbrirCenario(cen)).toBe(true);
    expect(linkDoDocumento("loja", cen, "cenario")).toBe("financeiro-v3.html?cliente=loja&conta=10&periodo=2026-11&cenario=300");
    const api100 = b.docs.find((d) => d.chave === "entrega:100");
    expect(podeCompararVersoes(api100)).toBe(true);
    expect(podeCompararVersoes(b.docs.find((d) => d.chave === "entrega:101"))).toBe(false);
    expect(linkDoDocumento("loja", api100, "versoes")).toBe("financeiro-v3.html?cliente=loja&conta=10&periodo=2026-11&entrega=100&ferramenta=versoes");
  });
});
