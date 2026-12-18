// frontend-react/src/utils/financeiro/biblioteca.js
//
// Árvore da Biblioteca Financeira a partir do que o servidor devolve
// (documentos salvos + pastas + organização). Independente de marketplace:
// cada conta do cliente vira uma pasta automática (conta › ano › competência),
// e as pastas do cliente são só organização — um documento numa pasta do
// cliente continua na sua conta e competência.
//
// Ids das pastas virtuais: "raiz", "arquivados", "conta:<id>", "conta:sem-<mk>"
// (legado sem conta, separado por marketplace — só quando o servidor não manda
// o vínculo), "conta:sem-vinculo" (Legados sem vínculo: legado ambíguo ou
// documento gravado numa conta de outro marketplace — auditoria 17/12/2026),
// "ano:<conta>:<aaaa>", "comp:<conta>:<aaaa-mm>", "pasta:<id>".

import { rotularCompetencia } from "../dates.js";
import { MK_LABEL } from "./marketplace.js";

export const chaveDoc = (d) => `${d.tipo}:${d.id}`;
// Identidade do documento (servidor: utils/vinculoFechamento). Sem o campo
// (servidor antigo), vale o vínculo gravado.
export const SEM_VINCULO = "sem-vinculo";
export function docSemVinculo(d) {
  const t = d?.vinculo?.tipo;
  return t === "sem_vinculo" || t === "incompativel";
}
export function contaDoDoc(d) {
  if (docSemVinculo(d)) return null;
  return d?.vinculo ? d.vinculo.contaId ?? null : d?.contaId ?? null;
}
const contaChave = (d) => {
  if (docSemVinculo(d)) return SEM_VINCULO;
  const id = contaDoDoc(d);
  return id == null ? `sem-${d.marketplace || "outro"}` : String(id);
};

const norm = (t) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

export function montarBiblioteca(dados) {
  const contas = new Map((dados?.contas || []).map((c) => [String(c.id), c]));
  const organizacao = new Map((dados?.itens || []).map((i) => [`${i.tipo}:${i.id}`, i]));
  const pastas = new Map((dados?.pastas || []).map((p) => [p.id, p]));
  const docs = (dados?.documentos || []).map((d) => {
    const org = organizacao.get(chaveDoc(d)) || null;
    const contaEfetiva = contaDoDoc(d);
    const conta = contaEfetiva != null ? contas.get(String(contaEfetiva)) || null : null;
    const marketplace = d.marketplace || conta?.marketplace || null;
    return {
      ...d,
      chave: chaveDoc(d),
      conta,
      marketplace,
      pastaId: org?.pastaId && pastas.has(org.pastaId) ? org.pastaId : null,
      arquivado: org?.arquivado === true || d.arquivadoNoSimulador === true,
      arquivadoNoSimulador: d.arquivadoNoSimulador === true,
      nome: nomeDoDoc(d),
    };
  });
  return { contas, pastas, docs };
}

export function nomeDoDoc(d) {
  if (d.tipo === "cenario") return d.titulo || "Cenário";
  if (!d.competencia) return d.titulo || d.periodoOriginal || "Fechamento sem competência";
  return `Fechamento ${rotularCompetencia(d.competencia)}`;
}

export function rotuloConta(conta, contaId, marketplace = null) {
  if (contaId === SEM_VINCULO) return "Legados sem vínculo";
  if (contaId == null) {
    const mk = rotuloMarketplace(marketplace);
    return mk ? `Sem conta · ${mk} (legado)` : "Sem conta (legado)";
  }
  if (!conta) return `Conta #${contaId}`;
  return conta.nome;
}

export function rotuloMarketplace(mk) {
  return MK_LABEL[String(mk || "").toLowerCase()] || null;
}

// Uma pasta do cliente está arquivada se ela ou alguma acima dela estiver.
export function pastaArquivada(pastas, id) {
  for (let p = pastas.get(id), n = 0; p && n < 20; p = pastas.get(p.paiId), n += 1) if (p.arquivada) return true;
  return false;
}

export function infoPasta(bib, id) {
  if (id === "raiz") return { id, nome: null, pai: null };
  if (id === "arquivados") return { id, nome: "Arquivados", pai: "raiz", especial: true };
  const [tipo, ...resto] = id.split(":");
  if (tipo === "conta" && resto[0] === SEM_VINCULO) {
    return { id, nome: "Legados sem vínculo", pai: "raiz", auto: true, marketplace: null, contaId: null, legado: true, semVinculo: true };
  }
  if (tipo === "conta") {
    const legado = resto[0].startsWith("sem-");
    const contaId = legado ? null : resto[0];
    const conta = contaId != null ? bib.contas.get(contaId) : null;
    const marketplace = legado ? resto[0].slice(4) : conta?.marketplace || null;
    return { id, nome: rotuloConta(conta, contaId, marketplace), pai: "raiz", auto: true, marketplace, contaId, legado };
  }
  if (tipo === "ano") return { id, nome: resto[1], pai: `conta:${resto[0]}`, auto: true };
  if (tipo === "comp") return { id, nome: rotularCompetencia(resto[1]), pai: `ano:${resto[0]}:${resto[1].slice(0, 4)}`, auto: true, competencia: resto[1] };
  if (tipo === "pasta") {
    const p = bib.pastas.get(Number(resto[0]));
    if (!p) return { id, nome: "Pasta", pai: "raiz", propria: true, inexistente: true };
    return { id, nome: p.nome, pai: p.paiId ? `pasta:${p.paiId}` : "raiz", propria: true, pasta: p };
  }
  return { id, nome: id, pai: "raiz" };
}

export function trilhaDaPasta(bib, id) {
  const out = [];
  for (let x = id, n = 0; x && n < 20; x = infoPasta(bib, x).pai, n += 1) out.unshift(infoPasta(bib, x));
  return out;
}

const porData = (a, b) => String(b.atualizadoEm || b.criadoEm || "").localeCompare(String(a.atualizadoEm || a.criadoEm || ""));

// Conteúdo de uma pasta: { pastas: [ids], docs: [docs] }.
export function conteudoDaPasta(bib, id) {
  const vivos = bib.docs.filter((d) => !d.arquivado);
  const pastasVivas = [...bib.pastas.values()].filter((p) => !p.arquivada);
  if (id === "raiz") {
    const contasComDoc = new Set(bib.docs.map(contaChave));
    const contas = [...bib.contas.values()].map((c) => String(c.id));
    const legados = [...contasComDoc].filter((k) => k.startsWith("sem-")).sort();
    const ordem = [...contas, ...[...contasComDoc].filter((k) => !k.startsWith("sem-") && !bib.contas.has(k)), ...legados];
    return {
      pastas: [...ordem.map((k) => `conta:${k}`), ...pastasVivas.filter((p) => !p.paiId).map((p) => `pasta:${p.id}`), "arquivados"],
      docs: [],
    };
  }
  if (id === "arquivados") {
    return {
      pastas: [...bib.pastas.values()].filter((p) => p.arquivada).map((p) => `pasta:${p.id}`),
      docs: bib.docs.filter((d) => d.arquivado).sort(porData),
    };
  }
  const [tipo, ...resto] = id.split(":");
  if (tipo === "conta") {
    const anos = [...new Set(vivos.filter((d) => contaChave(d) === resto[0] && d.competencia).map((d) => d.competencia.slice(0, 4)))].sort().reverse();
    return { pastas: anos.map((a) => `ano:${resto[0]}:${a}`), docs: vivos.filter((d) => contaChave(d) === resto[0] && !d.competencia) };
  }
  if (tipo === "ano") {
    const comps = [...new Set(vivos.filter((d) => contaChave(d) === resto[0] && String(d.competencia || "").startsWith(resto[1])).map((d) => d.competencia))].sort().reverse();
    return { pastas: comps.map((c) => `comp:${resto[0]}:${c}`), docs: [] };
  }
  if (tipo === "comp") {
    const docs = vivos.filter((d) => contaChave(d) === resto[0] && d.competencia === resto[1]);
    return { pastas: [], docs: docs.sort((a, b) => (a.tipo === b.tipo ? porData(a, b) : a.tipo === "entrega" ? -1 : 1)) };
  }
  if (tipo === "pasta") {
    const pid = Number(resto[0]);
    return {
      pastas: pastasVivas.filter((p) => p.paiId === pid).map((p) => `pasta:${p.id}`),
      docs: vivos.filter((d) => d.pastaId === pid).sort(porData),
    };
  }
  return { pastas: [], docs: [] };
}

export function resumoDaPasta(bib, id) {
  const { pastas, docs } = conteudoDaPasta(bib, id);
  if (id.startsWith("conta:")) {
    const n = vivosDaConta(bib, id.slice(6));
    return n ? `${n} ${n === 1 ? "documento" : "documentos"}` : "Nenhum fechamento salvo";
  }
  if (id.startsWith("ano:")) return `${pastas.length} ${pastas.length === 1 ? "competência" : "competências"}`;
  const n = pastas.length + docs.length;
  return n ? `${n} ${n === 1 ? "item" : "itens"}` : "Vazia";
}

function vivosDaConta(bib, k) {
  return bib.docs.filter((d) => !d.arquivado && contaChave(d) === k).length;
}

export function buscarNaBiblioteca(bib, termo) {
  const q = norm(termo.trim());
  if (!q) return null;
  const docs = bib.docs.filter((d) =>
    norm(
      [d.nome, d.tipo === "cenario" ? "cenário" : "fechamento", rotuloConta(d.conta, d.contaId, d.marketplace), rotuloMarketplace(d.marketplace), rotularCompetencia(d.competencia), d.competencia, d.periodoOriginal, d.titulo, d.criadoPor, d.publicado ? "publicado" : "rascunho", d.arquivado ? "arquivado" : ""].join(" ")
    ).includes(q)
  );
  const pastas = [...bib.pastas.values()].filter((p) => norm(p.nome).includes(q)).map((p) => `pasta:${p.id}`);
  return { pastas, docs: docs.sort(porData) };
}

export function recentes(bib, n = 6) {
  return bib.docs.filter((d) => !d.arquivado).sort(porData).slice(0, n);
}

// Opções de destino para mover (pastas do cliente, com recuo pela hierarquia).
// `excluir`: id de pasta que não pode ser destino (ela e as de dentro dela).
export function opcoesDePasta(bib, { excluir = null } = {}) {
  const filhos = new Map();
  for (const p of bib.pastas.values()) {
    if (p.arquivada) continue;
    const k = p.paiId || 0;
    if (!filhos.has(k)) filhos.set(k, []);
    filhos.get(k).push(p);
  }
  const out = [];
  const visitar = (pai, nivel) => {
    for (const p of (filhos.get(pai) || []).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"))) {
      if (p.id === excluir) continue;
      out.push({ id: p.id, nome: p.nome, nivel });
      if (nivel < 8) visitar(p.id, nivel + 1);
    }
  };
  visitar(0, 0);
  return out;
}

// Abre o documento pela IDENTIDADE dele: a conta e a competência do próprio
// documento (nunca a conta que estava na sessão) e, para fechamento, o id
// exato. Documento sem conta identificável não abre na mesa (null): é
// consultado na própria Biblioteca.
export function linkDoFinanceiro(clienteSlug, d) {
  const contaId = contaDoDoc(d);
  if (contaId == null || !d.competencia) return null;
  const q = new URLSearchParams({ cliente: clienteSlug, conta: String(contaId), periodo: d.competencia });
  if (d.tipo === "entrega" && d.id != null) q.set("entrega", String(d.id));
  return `financeiro-v3.html?${q.toString()}`;
}

// Ordenação da lista de documentos (a Biblioteca não recalcula: ordena o gravado).
export const ORDENS = [
  { id: "recentes", rotulo: "Mais recentes" },
  { id: "nome", rotulo: "Nome" },
  { id: "competencia", rotulo: "Competência" },
  { id: "resultado", rotulo: "Resultado" },
];
export function ordenarDocs(docs, ordem = "recentes") {
  const lista = [...(docs || [])];
  const data = (d) => String(d.atualizadoEm || d.criadoEm || "");
  if (ordem === "nome") return lista.sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  if (ordem === "competencia") return lista.sort((a, b) => String(b.competencia || "").localeCompare(String(a.competencia || "")) || data(b).localeCompare(data(a)));
  if (ordem === "resultado") {
    const v = (d) => (d.resumo?.resultadoFinal === null || d.resumo?.resultadoFinal === undefined ? -Infinity : Number(d.resumo.resultadoFinal));
    return lista.sort((a, b) => v(b) - v(a));
  }
  return lista.sort((a, b) => data(b).localeCompare(data(a)));
}

// Link para abrir o documento na mesa — com a ferramenta pedida, quando houver.
// Só ações que existem: versões (fechamento Shopee via API) e cenário de
// fechamento (abre o Modo simulação com os parâmetros dele).
export function linkDoDocumento(clienteSlug, d, acao = "abrir") {
  const base = linkDoFinanceiro(clienteSlug, d);
  if (!base) return null;
  if (acao === "versoes") return `${base}&ferramenta=versoes`;
  if (acao === "cenario" && d.tipo === "cenario") return `${base}&cenario=${encodeURIComponent(String(d.id))}`;
  return base;
}
export const podeCompararVersoes = (d) => d.tipo === "entrega" && d.marketplace === "shopee" && d.fonteVendas === "api-shopee" && d.contaId != null && !!d.competencia;
export const podeAbrirCenario = (d) => d.tipo === "cenario" && d.cenarioTipo !== "precos" && !d.arquivadoNoSimulador && d.contaId != null && !!d.competencia;
