// frontend-react/src/components/financeiro/biblioteca/BibliotecaFinanceira.jsx
//
// Biblioteca Financeira — os fechamentos e cenários JÁ SALVOS do cliente, de
// todos os marketplaces, organizados automaticamente por conta › ano ›
// competência, mais as pastas que a equipe cria para o cliente.
//
// Só organização: criar/renomear/mover/arquivar pastas e mover/arquivar
// documentos grava nas tabelas de organização (nunca no documento). Abrir um
// documento leva ao Financeiro daquela conta e competência — o MELI abre na
// experiência atual do MELI; a Shopee, na mesa Shopee. Os números exibidos
// são os gravados no resumo de cada documento.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VFButton } from "../../ui/VFButton/index.js";
import { VFBanner } from "../../ui/VFBanner/index.js";
import { VFDrawer } from "../../ui/VFDrawer/index.js";
import { formatarValor } from "../shared/ValorFinanceiro.jsx";
import { formatarDataHora, rotularCompetencia } from "../../../utils/dates.js";
import {
  listarBibliotecaFinanceira,
  criarPastaBiblioteca,
  atualizarPastaBiblioteca,
  organizarItemBiblioteca,
} from "../../../services/bibliotecaFinanceiraApi.js";
import {
  montarBiblioteca,
  infoPasta,
  trilhaDaPasta,
  conteudoDaPasta,
  resumoDaPasta,
  buscarNaBiblioteca,
  recentes,
  opcoesDePasta,
  linkDoFinanceiro,
  docSemVinculo,
  rotuloConta,
  rotuloMarketplace,
  pastaArquivada,
  ORDENS,
  ordenarDocs,
  linkDoDocumento,
  podeCompararVersoes,
  podeAbrirCenario,
} from "../../../utils/financeiro/biblioteca.js";
import { atualizarCenarioShopeeApi } from "../../../services/fechamentoShopeeApi.js";
import { linkPublico } from "../EntregaAcoes.jsx";

const ICONE_MK = { shopee: "assets/marketplaces/shopee.svg", meli: "assets/marketplaces/mercado-livre.svg", tiktok: "assets/marketplaces/tiktok-shop.svg" };

function IconePasta() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.6l2 2h8.4A1.5 1.5 0 0 1 21 9.5v8A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z" />
    </svg>
  );
}

function IconeArquivo() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4" />
    </svg>
  );
}

function situacao(d) {
  if (d.tipo === "cenario") return { texto: "Cenário · não oficial", tom: "warning" };
  if (d.publicado) return { texto: "Publicado", tom: "success" };
  return { texto: "Rascunho salvo", tom: "info" };
}

function numeroPrincipal(d) {
  const r = d.resumo || {};
  if (r.resultadoFinal !== null && r.resultadoFinal !== undefined) return { rotulo: d.tipo === "cenario" ? "Resultado simulado" : "Resultado final", valor: r.resultadoFinal };
  if (r.lc !== null && r.lc !== undefined) return { rotulo: "Lucro de contribuição", valor: r.lc };
  return { rotulo: "Resultado", valor: null };
}

// Menu ⋯ de um documento: só ações reais (sem item decorativo).
function acoesDoDoc(d, { clienteSlug, onDetalhes, onRenomear, onMover, onArquivar, onCopiarLink }) {
  const navegar = (href) => () => window.location.assign(href);
  return [
    // Sem conta identificável (Legados sem vínculo): "Abrir" mostra o documento
    // aqui mesmo, sem levar a uma conta qualquer.
    linkDoDocumento(clienteSlug, d)
      ? { id: "abrir", rotulo: "Abrir", onClick: navegar(linkDoDocumento(clienteSlug, d)) }
      : { id: "abrir", rotulo: "Consultar", onClick: () => onDetalhes(d.chave) },
    { id: "detalhes", rotulo: "Detalhes", onClick: () => onDetalhes(d.chave) },
    d.tipo === "cenario" && !d.arquivadoNoSimulador ? { id: "renomear", rotulo: "Renomear", onClick: () => onRenomear(d) } : null,
    !d.arquivadoNoSimulador && !d.arquivado ? { id: "mover", rotulo: "Mover…", onClick: () => onMover(d) } : null,
    podeCompararVersoes(d) ? { id: "versoes", rotulo: "Comparar versões", onClick: navegar(linkDoDocumento(clienteSlug, d, "versoes")) } : null,
    podeAbrirCenario(d) ? { id: "cenario", rotulo: "Abrir cenário (modo simulação)", onClick: navegar(linkDoDocumento(clienteSlug, d, "cenario")) } : null,
    d.tipo === "entrega" && d.tokenPublico ? { id: "link", rotulo: "Copiar link do cliente", onClick: () => onCopiarLink(d) } : null,
    d.arquivadoNoSimulador ? null : d.arquivado ? { id: "restaurar", rotulo: "Restaurar", onClick: () => onArquivar(d, false) } : { id: "arquivar", rotulo: "Arquivar", onClick: () => onArquivar(d, true) },
  ].filter(Boolean);
}

function MenuDoc({ d, acoes }) {
  const [aberto, setAberto] = useState(false);
  const raiz = useRef(null);
  useEffect(() => {
    if (!aberto) return undefined;
    const fora = (e) => !raiz.current?.contains(e.target) && setAberto(false);
    document.addEventListener("mousedown", fora);
    raiz.current?.querySelector("[role=menuitem]")?.focus();
    return () => document.removeEventListener("mousedown", fora);
  }, [aberto]);
  const teclado = (e) => {
    const itens = [...(raiz.current?.querySelectorAll("[role=menuitem]") || [])];
    const i = itens.indexOf(document.activeElement);
    if (e.key === "Escape") {
      e.stopPropagation();
      setAberto(false);
      raiz.current?.querySelector("button")?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      itens[(i + (e.key === "ArrowDown" ? 1 : -1) + itens.length) % itens.length]?.focus();
    }
  };
  return (
    <div className="vf-fin-bib-menu" ref={raiz} onKeyDown={aberto ? teclado : undefined}>
      <button type="button" className="vf-fin-bib-menu__botao" aria-haspopup="menu" aria-expanded={aberto} aria-label={`Ações de ${d.nome}`} onClick={() => setAberto((v) => !v)}>
        ⋯
      </button>
      {aberto ? (
        <ul className="vf-fin-bib-menu__lista" role="menu">
          {acoes.map((a) => (
            <li key={a.id} role="none">
              <button
                type="button"
                role="menuitem"
                data-acao={a.id}
                onClick={() => {
                  setAberto(false);
                  a.onClick();
                }}
              >
                {a.rotulo}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// Destino de arrastar-e-soltar: só pastas do cliente e a raiz (tirar da pasta).
// Pastas de conta/competência não aceitam: mover nunca muda conta nem competência.
function propsDeSoltar(destino, onSoltar) {
  if (!onSoltar || !(destino === null || Number.isInteger(destino))) return {};
  return {
    onDragOver: (e) => {
      if (![...(e.dataTransfer?.types || [])].includes("application/x-vf-doc")) return;
      e.preventDefault();
      e.currentTarget.classList.add("is-alvo");
    },
    onDragLeave: (e) => e.currentTarget.classList.remove("is-alvo"),
    onDrop: (e) => {
      e.preventDefault();
      e.currentTarget.classList.remove("is-alvo");
      const chaves = String(e.dataTransfer.getData("application/x-vf-doc") || "").split("\n").filter(Boolean);
      if (chaves.length) onSoltar(chaves, destino);
    },
  };
}
const idDaPastaPropria = (id) => (typeof id === "string" && id.startsWith("pasta:") ? Number(id.slice(6)) : undefined);

function CartaoPasta({ bib, id, onAbrir, onSoltar }) {
  const p = infoPasta(bib, id);
  const icone = p.marketplace ? ICONE_MK[p.marketplace] : null;
  return (
    <button type="button" className="vf-card vf-card--interactive vf-fin-bib-pasta" onClick={() => onAbrir(id)} data-pasta={id} {...propsDeSoltar(idDaPastaPropria(id), onSoltar)}>
      <span className="vf-fin-bib-pasta__icone">{icone ? <img src={icone} alt="" width="20" height="20" /> : <IconePasta />}</span>
      <span className="vf-fin-bib-pasta__texto">
        <strong>{p.nome}</strong>
        <span>
          {resumoDaPasta(bib, id)}
          {p.auto && p.marketplace ? ` · ${rotuloMarketplace(p.marketplace) || p.marketplace}` : ""}
          {p.propria ? " · pasta do cliente" : ""}
        </span>
      </span>
    </button>
  );
}

function CartaoDoc({ d, bib, onDetalhes, mostrarConta, selecionado = false, onSelecionar = null, acoes = null, onArrastar = null }) {
  const n = numeroPrincipal(d);
  const st = situacao(d);
  const pasta = d.pastaId ? bib.pastas.get(d.pastaId) : null;
  return (
    <article
      className={`vf-card vf-fin-bib-doc${selecionado ? " is-selecionado" : ""}`}
      data-doc={d.chave}
      draggable={!!onArrastar && !d.arquivadoNoSimulador}
      onDragStart={onArrastar ? (e) => onArrastar(e, d) : undefined}
    >
      <header className="vf-fin-bib-doc__topo">
        {onSelecionar ? (
          <input type="checkbox" className="vf-fin-bib-doc__sel" aria-label={`Selecionar ${d.nome}`} checked={selecionado} onChange={(e) => onSelecionar(d.chave, e.nativeEvent?.shiftKey)} />
        ) : null}
        <span className={`vf-fin-bib-tag is-${d.tipo}`}>{d.tipo === "cenario" ? "Cenário" : "Fechamento"}</span>
        {d.marketplace && ICONE_MK[d.marketplace] ? <img src={ICONE_MK[d.marketplace]} alt={rotuloMarketplace(d.marketplace) || ""} width="16" height="16" /> : null}
        {acoes ? <MenuDoc d={d} acoes={acoes} /> : null}
      </header>
      <button type="button" className="vf-fin-bib-doc__corpo" onClick={() => onDetalhes(d.chave)} aria-label={`${d.nome}: detalhes`} data-nav-doc={d.chave}>
        <strong className="vf-fin-bib-doc__nome">{d.nome}</strong>
        {mostrarConta ? <span className="vf-fin-bib-doc__conta">{rotuloConta(d.conta, d.contaId, d.marketplace)}</span> : null}
        <span className="vf-fin-bib-doc__rotulo">{n.rotulo}</span>
        <span className={`vf-fin-bib-doc__valor${Number(n.valor) < 0 ? " is-negativo" : ""}`}>{n.valor === null ? "pendente" : formatarValor(n.valor, "moeda")}</span>
      </button>
      <footer className="vf-fin-bib-doc__rodape">
        <span className={`vf-status is-${st.tom}`}>{st.texto}</span>
        <span className="vf-fin-bib-apoio">
          {d.competencia ? rotularCompetencia(d.competencia) : "sem competência"}
          {d.criadoPor ? ` · ${d.criadoPor}` : ""}
          {d.atualizadoEm || d.criadoEm ? ` · ${formatarDataHora(d.atualizadoEm || d.criadoEm)}` : ""}
        </span>
        {pasta ? <span className="vf-fin-bib-apoio">Pasta: {pasta.nome}</span> : null}
      </footer>
    </article>
  );
}

function SeletorPasta({ bib, valor, onChange, excluir = null, rotuloVazio, id }) {
  return (
    <select id={id} className="vf-select" value={valor === null || valor === undefined ? "" : String(valor)} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}>
      <option value="">{rotuloVazio}</option>
      {opcoesDePasta(bib, { excluir }).map((o) => (
        <option key={o.id} value={o.id}>
          {`${"  ".repeat(o.nivel)}${o.nome}`}
        </option>
      ))}
    </select>
  );
}

function DetalhesDoc({ d, bib, clienteSlug, ocupado, avisos = null, onMover, onArquivar, onClose }) {
  const [destino, setDestino] = useState(d.pastaId);
  useEffect(() => setDestino(d.pastaId), [d.chave, d.pastaId]);
  const r = d.resumo || {};
  const st = situacao(d);
  const mk = d.contaId != null ? rotuloMarketplace(d.marketplace) : null;
  const linkMesa = linkDoFinanceiro(clienteSlug, d);
  return (
    <VFDrawer
      title={d.nome}
      subtitle={`${d.tipo === "cenario" ? "Cenário salvo" : "Fechamento salvo"} · ${rotuloConta(d.conta, d.contaId, d.marketplace)}${mk ? ` · ${mk}` : ""}`}
      onClose={onClose}
      className="vf-fin-bib-detalhes"
    >
      <div data-testid="biblioteca-detalhes">
        {avisos}
        <dl className="vf-fin-sv3-numeros" aria-label="Números gravados">
          {[
            [d.tipo === "cenario" ? "Resultado simulado" : "Resultado final", formatarValor(r.resultadoFinal, "moeda")],
            ["Lucro de contribuição", formatarValor(r.lc, "moeda")],
            ["Margem de contribuição", formatarValor(r.mc, "fracao")],
            ...(d.tipo === "entrega" ? [["Cobertura de custos", formatarValor(r.cobertura, "pontos")]] : []),
          ].map(([rot, val]) => (
            <div className="vf-fin-sv3-numero" key={rot}>
              <dt>{rot}</dt>
              <dd>
                <strong>{val}</strong>
              </dd>
            </div>
          ))}
        </dl>
        <p className="vf-field__hint">Números gravados no documento salvo — a Biblioteca não recalcula.</p>
        <dl className="vf-fin-bib-dl">
          <div>
            <dt>Situação</dt>
            <dd>
              <span className={`vf-status is-${st.tom}`}>{st.texto}</span>
            </dd>
          </div>
          <div>
            <dt>Competência</dt>
            <dd>{d.competencia ? rotularCompetencia(d.competencia) : "—"}</dd>
          </div>
          <div>
            <dt>Conta</dt>
            <dd>
              {rotuloConta(d.conta, d.contaId, d.marketplace)}
              {mk ? ` · ${mk}` : ""}
            </dd>
          </div>
          <div>
            <dt>Salvo por</dt>
            <dd>
              {d.criadoPor || "—"}
              {d.criadoEm ? ` · ${formatarDataHora(d.criadoEm)}` : ""}
            </dd>
          </div>
          {d.atualizadoEm ? (
            <div>
              <dt>Última alteração</dt>
              <dd>{formatarDataHora(d.atualizadoEm)}</dd>
            </div>
          ) : null}
          {d.tipo === "entrega" && d.visaoFinanceira ? (
            <div>
              <dt>Visão</dt>
              <dd>{d.visaoFinanceira === "vendas_validas" ? "Vendas válidas (projetado)" : "Concluídas"}</dd>
            </div>
          ) : null}
          {d.tipo === "cenario" ? (
            <div>
              <dt>Onde abrir</dt>
              <dd>{d.cenarioTipo === "precos" ? "Na mesa da competência: Modo simulação → Preços." : "Abrir cenário leva à mesa da competência no Modo simulação, com os parâmetros dele."}</dd>
            </div>
          ) : null}
        </dl>

        {d.arquivadoNoSimulador ? (
          <VFBanner tone="info" role="status">
            Arquivado no simulador — recupere em {d.cenarioTipo === "precos" ? "Simular preços" : "Simular cenário"} para voltar às pastas.
          </VFBanner>
        ) : (
          <section className="vf-fin-bib-organizar" aria-label="Organizar">
            <label className="vf-field" htmlFor={`bib-destino-${d.chave}`}>
              <span className="vf-field__label">Pasta do cliente</span>
              <SeletorPasta id={`bib-destino-${d.chave}`} bib={bib} valor={destino} onChange={setDestino} rotuloVazio="Nenhuma — só na conta e competência" />
            </label>
            <div className="vf-fin-bib-organizar__acoes">
              <VFButton size="sm" disabled={ocupado || (destino ?? null) === (d.pastaId ?? null)} onClick={() => onMover(d, destino)}>
                Mover
              </VFButton>
              <VFButton size="sm" variant="ghost" disabled={ocupado} onClick={() => onArquivar(d, !d.arquivado)}>
                {d.arquivado ? "Recuperar" : "Arquivar"}
              </VFButton>
            </div>
            <p className="vf-field__hint">A pasta é só organização: o documento continua na conta e na competência. Arquivar não apaga nem despublica.</p>
          </section>
        )}

        {d.tipo === "entrega" && docSemVinculo(d) ? (
          <VFBanner tone="info" role="status" title="Legado sem vínculo">
            {d.vinculo?.tipo === "incompativel"
              ? `Documento ${rotuloMarketplace(d.marketplace) || "de outro marketplace"} gravado numa conta de outro marketplace. Não aparece na mesa de nenhuma conta.`
              : `${d.vinculo?.motivo || "Não é possível saber de qual conta ele é."} Não aparece na mesa de nenhuma conta.`}{" "}
            Os números e o link publicado continuam exatamente como foram gravados.
          </VFBanner>
        ) : d.tipo === "entrega" && d.vinculo?.tipo === "legado_associado" ? (
          <p className="vf-field__hint">Fechamento salvo antes de a conta ser registrada; é desta conta por ser o único deste marketplace na competência.</p>
        ) : d.tipo === "entrega" && (d.contaId == null || !d.competencia) ? (
          <p className="vf-field__hint">
            {d.contaId == null ? "Fechamento legado, sem conta registrada." : "Sem competência reconhecida: aparece no Histórico da conta, em “sem competência”."}
          </p>
        ) : null}
        <div className="vf-fin-bib-detalhes__abrir">
          {linkMesa ? (
            <a className="vf-btn vf-btn--primary" href={linkMesa}>
              Abrir no Financeiro
            </a>
          ) : null}
          {!linkMesa && d.tipo === "entrega" && d.tokenPublico ? (
            <a className="vf-btn vf-btn--secondary" href={linkPublico(d.tokenPublico)} target="_blank" rel="noopener noreferrer">
              Abrir apresentação publicada
            </a>
          ) : null}
          {podeAbrirCenario(d) ? (
            <a className="vf-btn vf-btn--secondary" href={linkDoDocumento(clienteSlug, d, "cenario")}>
              Abrir cenário
            </a>
          ) : null}
          {podeCompararVersoes(d) ? (
            <a className="vf-btn vf-btn--ghost" href={linkDoDocumento(clienteSlug, d, "versoes")}>
              Comparar versões
            </a>
          ) : null}
        </div>
      </div>
    </VFDrawer>
  );
}

export function BibliotecaFinanceira({ clienteSlug, clienteNome = null, onVoltar = null }) {
  const [estado, setEstado] = useState({ carregando: true, dados: null, erro: null });
  const [rodada, setRodada] = useState(0);
  const [pastaAtual, setPastaAtual] = useState("raiz");
  const [visao, setVisao] = useState("grade");
  const [busca, setBusca] = useState("");
  const [detalhe, setDetalhe] = useState(null);
  const [novaPasta, setNovaPasta] = useState(null);
  const [renomeando, setRenomeando] = useState(null);
  const [movendoPasta, setMovendoPasta] = useState(undefined);
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState(null); // { texto, desfazer? }
  const [erroAcao, setErroAcao] = useState(null);
  const [sel, setSel] = useState(() => new Set());
  const [ordem, setOrdem] = useState("recentes");
  const [movendoDocs, setMovendoDocs] = useState(null); // { chaves, destino }
  const [renomeandoDoc, setRenomeandoDoc] = useState(null); // { d, nome }
  const buscaRef = useRef(null);
  const raizRef = useRef(null);
  const clienteRef = useRef(clienteSlug);
  clienteRef.current = clienteSlug;

  useEffect(() => {
    setPastaAtual("raiz");
    setBusca("");
    setDetalhe(null);
    setAviso(null);
    setSel(new Set());
  }, [clienteSlug]);

  useEffect(() => {
    if (!clienteSlug) return undefined;
    const controlador = new AbortController();
    setEstado((e) => ({ ...e, carregando: true, erro: null }));
    listarBibliotecaFinanceira(clienteSlug, { signal: controlador.signal })
      .then((dados) => !controlador.signal.aborted && setEstado({ carregando: false, dados, erro: null }))
      .catch((erro) => {
        if (controlador.signal.aborted || erro?.name === "AbortError") return;
        setEstado({ carregando: false, dados: null, erro });
      });
    return () => controlador.abort();
  }, [clienteSlug, rodada]);

  const bib = useMemo(() => montarBiblioteca(estado.dados), [estado.dados]);
  const emRecentes = pastaAtual === "recentes";
  const info = emRecentes ? { id: "recentes", nome: "Recentes", especial: true } : infoPasta(bib, pastaAtual);
  // Pasta que deixou de existir (ou ficou arquivada fora de "Arquivados") → volta à raiz.
  useEffect(() => {
    if (!estado.dados) return;
    if (info.inexistente) setPastaAtual("raiz");
  }, [estado.dados, info.inexistente]);

  // Toda escrita: um pedido por vez, depois um GET autoritativo (nada de
  // remendo local do estado) e, quando dá, "Desfazer".
  const agir = useCallback(
    async (fn, { texto, desfazer } = {}) => {
      if (ocupado) return false;
      const slug = clienteRef.current;
      setOcupado(true);
      setErroAcao(null);
      try {
        await fn(slug);
        if (slug !== clienteRef.current) return false;
        if (texto) setAviso({ texto, desfazer: desfazer || null });
        setRodada((n) => n + 1);
        return true;
      } catch (err) {
        if (slug === clienteRef.current) setErroAcao(err?.message || "Não foi possível salvar a organização.");
        return false;
      } finally {
        setOcupado(false);
      }
    },
    [ocupado]
  );

  const docDetalhe = detalhe ? bib.docs.find((d) => d.chave === detalhe) || null : null;
  const resultadoBusca = buscarNaBiblioteca(bib, busca);
  const conteudo = resultadoBusca || (emRecentes ? { pastas: [], docs: recentes(bib, 40) } : conteudoDaPasta(bib, pastaAtual));
  const pastas = conteudo.pastas;
  const docs = useMemo(() => ordenarDocs(conteudo.docs, ordem), [conteudo.docs, ordem]); // eslint-disable-line react-hooks/exhaustive-deps
  const trilha = emRecentes ? [{ id: "raiz", nome: "raiz" }, { id: "recentes", nome: "Recentes" }] : trilhaDaPasta(bib, pastaAtual);
  const pastaPropria = info.propria && info.pasta ? info.pasta : null;
  const dentroDePastaArquivada = pastaPropria ? pastaArquivada(bib.pastas, pastaPropria.id) : false;
  const mostrarConta = !!resultadoBusca || emRecentes || pastaAtual === "raiz" || pastaAtual === "arquivados" || !!pastaPropria;

  const abrirPasta = (id) => {
    setSel(new Set());
    setPastaAtual(id);
    setBusca("");
    setRenomeando(null);
    setMovendoPasta(undefined);
  };

  const moverDoc = (d, pastaId) =>
    agir((slug) => organizarItemBiblioteca(slug, d, { pastaId }), {
      texto: pastaId ? `“${d.nome}” movido para “${bib.pastas.get(pastaId)?.nome}”.` : `“${d.nome}” saiu da pasta do cliente.`,
      desfazer: () => agir((slug) => organizarItemBiblioteca(slug, d, { pastaId: d.pastaId ?? null }), { texto: "Movimentação desfeita." }),
    });
  const arquivarDoc = (d, arquivado) =>
    agir((slug) => organizarItemBiblioteca(slug, d, { arquivado }), {
      texto: arquivado ? `“${d.nome}” arquivado. Nada foi apagado.` : `“${d.nome}” recuperado.`,
      desfazer: () => agir((slug) => organizarItemBiblioteca(slug, d, { arquivado: !arquivado }), { texto: arquivado ? "Arquivamento desfeito." : "Recuperação desfeita." }),
    });
  // Lote: uma organização por documento (a rota grava item a item), depois um
  // GET. "Desfazer" devolve cada um ao estado anterior.
  const docsDe = (chaves) => chaves.map((k) => bib.docs.find((d) => d.chave === k)).filter((d) => d && !d.arquivadoNoSimulador);
  const emLote = (lista, mudanca, anterior) => async (slug) => {
    for (const d of lista) await organizarItemBiblioteca(slug, d, mudanca(d));
  };
  const moverDocs = (chaves, pastaId) => {
    const lista = docsDe(chaves).filter((d) => (d.pastaId ?? null) !== (pastaId ?? null));
    if (!lista.length) return Promise.resolve(false);
    const destino = pastaId ? `“${bib.pastas.get(pastaId)?.nome}”` : "fora das pastas";
    return agir(emLote(lista, () => ({ pastaId })), {
      texto: `${lista.length === 1 ? `“${lista[0].nome}” movido` : `${lista.length} documentos movidos`} para ${destino}. Conta e competência não mudam.`,
      desfazer: () => agir(async (slug) => { for (const d of lista) await organizarItemBiblioteca(slug, d, { pastaId: d.pastaId ?? null }); }, { texto: "Movimentação desfeita." }),
    }).then((ok) => {
      if (ok) setSel(new Set());
      return ok;
    });
  };
  const arquivarDocs = (chaves, arquivado) => {
    const lista = docsDe(chaves).filter((d) => d.arquivado !== arquivado);
    if (!lista.length) return;
    agir(emLote(lista, () => ({ arquivado })), {
      texto: `${lista.length === 1 ? `“${lista[0].nome}”` : `${lista.length} documentos`} ${arquivado ? "arquivado(s). Nada foi apagado nem despublicado." : "restaurado(s)."}`,
      desfazer: () => agir(async (slug) => { for (const d of lista) await organizarItemBiblioteca(slug, d, { arquivado: !arquivado }); }, { texto: "Desfeito." }),
    }).then((ok) => ok && setSel(new Set()));
  };
  const renomearCenario = async () => {
    const r = renomeandoDoc;
    const nome = String(r?.nome || "").trim();
    if (!r || !nome || nome === r.d.titulo) return;
    const ctx = { clienteSlug, clienteContaId: r.d.contaId, periodo: r.d.competencia, cenarioId: r.d.id };
    const anterior = r.d.titulo;
    const ok = await agir(() => atualizarCenarioShopeeApi({ ...ctx, nome }), {
      texto: `Cenário renomeado para “${nome}”.`,
      desfazer: () => agir(() => atualizarCenarioShopeeApi({ ...ctx, nome: anterior }), { texto: "Nome restaurado." }),
    });
    if (ok) setRenomeandoDoc(null);
  };
  const copiarLink = async (d) => {
    try {
      await navigator.clipboard.writeText(linkPublico(d.tokenPublico));
      setAviso({ texto: `Link do cliente de “${d.nome}” copiado.` });
    } catch {
      setErroAcao("Não foi possível copiar o link.");
    }
  };
  const alternarSel = (chave) =>
    setSel((s) => {
      const n = new Set(s);
      n.has(chave) ? n.delete(chave) : n.add(chave);
      return n;
    });
  const arrastar = (e, d) => {
    const chaves = sel.has(d.chave) ? [...sel] : [d.chave];
    e.dataTransfer.setData("application/x-vf-doc", chaves.join("\n"));
    e.dataTransfer.effectAllowed = "move";
  };
  const acoesDe = (d) =>
    acoesDoDoc(d, {
      clienteSlug,
      onDetalhes: setDetalhe,
      onRenomear: (doc) => setRenomeandoDoc({ d: doc, nome: doc.titulo || doc.nome }),
      onMover: (doc) => setMovendoDocs({ chaves: [doc.chave], destino: doc.pastaId ?? null }),
      onArquivar: (doc, arq) => arquivarDocs([doc.chave], arq),
      onCopiarLink: copiarLink,
    });
  const selecionaveis = docs.filter((d) => !d.arquivadoNoSimulador);
  const selVisiveis = selecionaveis.filter((d) => sel.has(d.chave));
  // Teclado: "/" busca · Esc limpa a seleção · Ctrl/⌘+A seleciona os visíveis ·
  // setas andam entre os documentos · Espaço marca o documento em foco.
  const teclado = (e) => {
    const emCampo = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
    if (e.key === "/" && !emCampo) {
      e.preventDefault();
      buscaRef.current?.focus();
      return;
    }
    if (emCampo) return;
    if (e.key === "Escape" && sel.size) {
      setSel(new Set());
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSel(new Set(selecionaveis.map((d) => d.chave)));
      return;
    }
    const alvos = [...(raizRef.current?.querySelectorAll("[data-nav-doc]") || [])];
    const i = alvos.indexOf(document.activeElement);
    if (i < 0) return;
    if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) {
      e.preventDefault();
      const passo = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
      alvos[Math.max(0, Math.min(alvos.length - 1, i + passo))]?.focus();
    } else if (e.key === " ") {
      e.preventDefault();
      const k = alvos[i].getAttribute("data-nav-doc");
      if (selecionaveis.some((d) => d.chave === k)) alternarSel(k);
    }
  };

  const criarPasta = async () => {
    const nome = String(novaPasta || "").trim();
    if (!nome) return;
    const paiId = pastaPropria && !dentroDePastaArquivada ? pastaPropria.id : null;
    const ok = await agir((slug) => criarPastaBiblioteca(slug, { nome, paiId }), { texto: `Pasta “${nome}” criada.` });
    if (ok) setNovaPasta(null);
  };
  const renomearPasta = async () => {
    const nome = String(renomeando || "").trim();
    if (!nome || !pastaPropria) return;
    const anterior = pastaPropria.nome;
    const id = pastaPropria.id;
    const ok = await agir((slug) => atualizarPastaBiblioteca(slug, id, { nome }), {
      texto: `Pasta renomeada para “${nome}”.`,
      desfazer: () => agir((slug) => atualizarPastaBiblioteca(slug, id, { nome: anterior }), { texto: "Nome restaurado." }),
    });
    if (ok) setRenomeando(null);
  };
  const moverPasta = async () => {
    if (!pastaPropria || movendoPasta === undefined) return;
    const id = pastaPropria.id;
    const anterior = pastaPropria.paiId ?? null;
    const ok = await agir((slug) => atualizarPastaBiblioteca(slug, id, { paiId: movendoPasta }), {
      texto: movendoPasta ? `Pasta movida para “${bib.pastas.get(movendoPasta)?.nome}”.` : "Pasta movida para a raiz.",
      desfazer: () => agir((slug) => atualizarPastaBiblioteca(slug, id, { paiId: anterior }), { texto: "Movimentação desfeita." }),
    });
    if (ok) setMovendoPasta(undefined);
  };
  const arquivarPasta = (arquivada) => {
    if (!pastaPropria) return;
    const id = pastaPropria.id;
    const nome = pastaPropria.nome;
    agir((slug) => atualizarPastaBiblioteca(slug, id, { arquivada }), {
      texto: arquivada ? `Pasta “${nome}” arquivada. Os documentos continuam nas contas e competências.` : `Pasta “${nome}” recuperada.`,
      desfazer: () => agir((slug) => atualizarPastaBiblioteca(slug, id, { arquivada: !arquivada }), { texto: "Desfeito." }),
    });
    if (arquivada) setPastaAtual(pastaPropria.paiId ? `pasta:${pastaPropria.paiId}` : "raiz");
  };

  const avisos = (
    <>
      {erroAcao ? (
      <VFBanner tone="danger" role="alert" title="Nada foi alterado">
        {erroAcao}
      </VFBanner>
    ) : null}
    {aviso ? (
      <VFBanner
        tone="success"
        role="status"
        actions={
          <>
            {aviso.desfazer ? (
              <VFButton size="sm" variant="ghost" disabled={ocupado} onClick={() => { const d = aviso.desfazer; setAviso(null); d(); }}>
                Desfazer
              </VFButton>
            ) : null}
            <VFButton size="sm" variant="ghost" onClick={() => setAviso(null)}>
              Fechar
            </VFButton>
          </>
        }
      >
        {aviso.texto}
      </VFBanner>
    ) : null}
    </>
  );

  const linhas = [
    ...pastas.map((id) => ({ id, pasta: true, nome: infoPasta(bib, id).nome, tipo: "Pasta", resumo: resumoDaPasta(bib, id) })),
    ...docs.map((d) => ({ id: d.chave, doc: d })),
  ];
  const nomeRaiz = clienteNome || "Cliente";

  return (
    <section className="vf-fin-bib" aria-label="Biblioteca financeira" data-testid="biblioteca-financeira" ref={raizRef} onKeyDown={teclado}>
      <header className="vf-fin-bib__cabecalho">
        <div>
          <h2 className="vf-fin-bib__titulo">Biblioteca financeira</h2>
          <p className="vf-fin-bib-apoio">Fechamentos e cenários salvos de todas as contas deste cliente, por conta e competência — e nas pastas que a equipe criar.</p>
        </div>
        <div className="vf-fin-bib__ferramentas">
          <input
            type="search"
            className="vf-input vf-search vf-fin-bib__busca"
            ref={buscaRef}
            placeholder="Buscar na biblioteca…  ( / )"
            aria-label="Buscar na biblioteca"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
          />
          <select className="vf-select vf-fin-bib__ordem" aria-label="Ordenar documentos" value={ordem} onChange={(e) => setOrdem(e.target.value)}>
            {ORDENS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.rotulo}
              </option>
            ))}
          </select>
          <div className="vf-segmented" role="radiogroup" aria-label="Modo de visualização">
            {[
              ["grade", "Grade"],
              ["lista", "Lista"],
            ].map(([v, rot]) => (
              <button key={v} type="button" role="radio" aria-checked={visao === v} className={`vf-segmented__item${visao === v ? " is-active" : ""}`} onClick={() => setVisao(v)}>
                {rot}
              </button>
            ))}
          </div>
          <VFButton size="sm" variant="secondary" onClick={() => setNovaPasta("")} disabled={dentroDePastaArquivada || pastaAtual === "arquivados"}>
            Nova pasta
          </VFButton>
          {onVoltar ? (
            <VFButton size="sm" variant="ghost" onClick={onVoltar}>
              Voltar ao fechamento
            </VFButton>
          ) : null}
        </div>
      </header>

      <nav className="vf-fin-bib-trilha" aria-label="Local na biblioteca">
        {trilha.map((p, i) => (
          <span key={p.id} className="vf-fin-bib-trilha__item">
            {i > 0 ? <span aria-hidden="true">›</span> : null}
            {i < trilha.length - 1 || resultadoBusca ? (
              <button type="button" className="vf-fin-bib-trilha__link" onClick={() => abrirPasta(p.id)} {...propsDeSoltar(p.id === "raiz" ? null : idDaPastaPropria(p.id), moverDocs)}>
                {p.id === "raiz" ? nomeRaiz : p.nome}
              </button>
            ) : (
              <strong aria-current="page">{p.id === "raiz" ? nomeRaiz : p.nome}</strong>
            )}
          </span>
        ))}
        {resultadoBusca ? <span className="vf-fin-bib-apoio"> · busca em toda a biblioteca</span> : null}
        <span className="vf-fin-bib-atalhos">
          {[
            ["raiz", "Início"],
            ["recentes", "Recentes"],
            ["arquivados", "Arquivados"],
          ].map(([id, rot]) => (
            <button key={id} type="button" className={`vf-fin-bib-atalho${pastaAtual === id && !resultadoBusca ? " is-ativo" : ""}`} aria-pressed={pastaAtual === id && !resultadoBusca} onClick={() => abrirPasta(id)}>
              {rot}
            </button>
          ))}
        </span>
      </nav>

      {selVisiveis.length ? (
        <div className="vf-fin-bib-lote" role="toolbar" aria-label="Ações nos selecionados" data-testid="biblioteca-lote">
          <strong>{selVisiveis.length} selecionado(s)</strong>
          <VFButton size="sm" onClick={() => setMovendoDocs({ chaves: selVisiveis.map((d) => d.chave), destino: null })} disabled={ocupado}>
            Mover…
          </VFButton>
          {selVisiveis.some((d) => !d.arquivado) ? (
            <VFButton size="sm" variant="ghost" disabled={ocupado} onClick={() => arquivarDocs(selVisiveis.map((d) => d.chave), true)}>
              Arquivar
            </VFButton>
          ) : null}
          {selVisiveis.some((d) => d.arquivado) ? (
            <VFButton size="sm" variant="ghost" disabled={ocupado} onClick={() => arquivarDocs(selVisiveis.map((d) => d.chave), false)}>
              Restaurar
            </VFButton>
          ) : null}
          <VFButton size="sm" variant="ghost" onClick={() => setSel(new Set())}>
            Limpar seleção
          </VFButton>
          <span className="vf-fin-bib-apoio">Arraste para uma pasta para mover · Esc limpa</span>
        </div>
      ) : null}

      {movendoDocs ? (
        <form
          className="vf-fin-bib-form"
          aria-label="Mover documentos"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await moverDocs(movendoDocs.chaves, movendoDocs.destino);
            if (ok !== false) setMovendoDocs(null);
          }}
        >
          <label className="vf-field">
            <span className="vf-field__label">Mover {movendoDocs.chaves.length === 1 ? `“${docsDe(movendoDocs.chaves)[0]?.nome || "documento"}”` : `${movendoDocs.chaves.length} documentos`} para</span>
            <SeletorPasta bib={bib} valor={movendoDocs.destino} onChange={(v) => setMovendoDocs((m) => ({ ...m, destino: v }))} rotuloVazio="Nenhuma pasta — só na conta e competência" />
          </label>
          <VFButton type="submit" size="sm" disabled={ocupado}>
            Mover
          </VFButton>
          <VFButton type="button" size="sm" variant="ghost" onClick={() => setMovendoDocs(null)}>
            Cancelar
          </VFButton>
        </form>
      ) : null}

      {renomeandoDoc ? (
        <form
          className="vf-fin-bib-form"
          aria-label="Renomear cenário"
          onSubmit={(e) => {
            e.preventDefault();
            renomearCenario();
          }}
        >
          <label className="vf-field">
            <span className="vf-field__label">Novo nome do cenário</span>
            <input className="vf-input" autoFocus maxLength={120} value={renomeandoDoc.nome} onChange={(e) => setRenomeandoDoc((r) => ({ ...r, nome: e.target.value }))} aria-label="Novo nome do cenário" />
          </label>
          <VFButton type="submit" size="sm" disabled={ocupado || !String(renomeandoDoc.nome).trim()}>
            Salvar nome
          </VFButton>
          <VFButton type="button" size="sm" variant="ghost" onClick={() => setRenomeandoDoc(null)}>
            Cancelar
          </VFButton>
        </form>
      ) : null}

      {docDetalhe ? null : avisos}

      {novaPasta !== null ? (
        <form
          className="vf-fin-bib-form"
          aria-label="Nova pasta"
          onSubmit={(e) => {
            e.preventDefault();
            criarPasta();
          }}
        >
          <label className="vf-field">
            <span className="vf-field__label">Nova pasta {pastaPropria && !dentroDePastaArquivada ? `dentro de “${pastaPropria.nome}”` : `na raiz de ${nomeRaiz}`}</span>
            <input className="vf-input" autoFocus maxLength={120} value={novaPasta} onChange={(e) => setNovaPasta(e.target.value)} aria-label="Nome da nova pasta" />
          </label>
          <VFButton type="submit" size="sm" disabled={ocupado || !String(novaPasta).trim()}>
            Criar
          </VFButton>
          <VFButton type="button" size="sm" variant="ghost" onClick={() => setNovaPasta(null)}>
            Cancelar
          </VFButton>
        </form>
      ) : null}

      {pastaPropria && !resultadoBusca ? (
        <div className="vf-fin-bib-pasta-acoes" role="group" aria-label={`Pasta ${pastaPropria.nome}`}>
          {renomeando !== null ? (
            <form
              className="vf-fin-bib-form"
              onSubmit={(e) => {
                e.preventDefault();
                renomearPasta();
              }}
            >
              <input className="vf-input" autoFocus maxLength={120} value={renomeando} onChange={(e) => setRenomeando(e.target.value)} aria-label="Novo nome da pasta" />
              <VFButton type="submit" size="sm" disabled={ocupado || !String(renomeando).trim()}>
                Salvar nome
              </VFButton>
              <VFButton type="button" size="sm" variant="ghost" onClick={() => setRenomeando(null)}>
                Cancelar
              </VFButton>
            </form>
          ) : movendoPasta !== undefined ? (
            <form
              className="vf-fin-bib-form"
              onSubmit={(e) => {
                e.preventDefault();
                moverPasta();
              }}
            >
              <label className="vf-field">
                <span className="vf-field__label">Mover “{pastaPropria.nome}” para</span>
                <SeletorPasta bib={bib} valor={movendoPasta} onChange={setMovendoPasta} excluir={pastaPropria.id} rotuloVazio={`Raiz de ${nomeRaiz}`} />
              </label>
              <VFButton type="submit" size="sm" disabled={ocupado || (movendoPasta ?? null) === (pastaPropria.paiId ?? null)}>
                Mover pasta
              </VFButton>
              <VFButton type="button" size="sm" variant="ghost" onClick={() => setMovendoPasta(undefined)}>
                Cancelar
              </VFButton>
            </form>
          ) : (
            <>
              <span className="vf-fin-bib-apoio">Pasta do cliente · só organização{pastaPropria.criadoPor ? ` · criada por ${pastaPropria.criadoPor}` : ""}</span>
              {pastaPropria.arquivada ? (
                <VFButton size="sm" variant="ghost" disabled={ocupado} onClick={() => arquivarPasta(false)}>
                  Recuperar pasta
                </VFButton>
              ) : (
                <>
                  <VFButton size="sm" variant="ghost" onClick={() => setRenomeando(pastaPropria.nome)}>
                    Renomear
                  </VFButton>
                  <VFButton size="sm" variant="ghost" onClick={() => setMovendoPasta(pastaPropria.paiId ?? null)}>
                    Mover
                  </VFButton>
                  <VFButton size="sm" variant="ghost" disabled={ocupado} onClick={() => arquivarPasta(true)}>
                    Arquivar pasta
                  </VFButton>
                </>
              )}
            </>
          )}
        </div>
      ) : null}

      {pastaAtual === "arquivados" && !resultadoBusca ? (
        <p className="vf-fin-bib-apoio">Arquivar só tira o item das pastas da Biblioteca: nada é apagado ou despublicado. Recupere quando quiser.</p>
      ) : null}

      {estado.carregando && !estado.dados ? <p className="vf-field__hint">Lendo os documentos salvos…</p> : null}
      {estado.erro ? (
        <VFBanner tone="danger" role="alert" title="Não foi possível abrir a Biblioteca" actions={<VFButton size="sm" onClick={() => setRodada((n) => n + 1)}>Tentar de novo</VFButton>}>
          {estado.erro.message}
        </VFBanner>
      ) : null}

      {estado.dados ? (
        <>
          {visao === "grade" ? (
            <>
              {pastas.length ? (
                <section className="vf-fin-bib-secao" aria-label="Pastas">
                  <h3 className="vf-fin-bib-secao__titulo">{pastaAtual === "raiz" && !resultadoBusca ? "Contas e pastas" : "Pastas"}</h3>
                  <div className="vf-fin-bib-pastas">
                    {pastas.map((id) => (
                      <CartaoPasta key={id} bib={bib} id={id} onAbrir={abrirPasta} onSoltar={moverDocs} />
                    ))}
                  </div>
                </section>
              ) : null}
              {docs.length ? (
                <section className="vf-fin-bib-secao" aria-label="Documentos">
                  <h3 className="vf-fin-bib-secao__titulo">{resultadoBusca ? `${docs.length} documento(s) encontrado(s)` : emRecentes ? "Alterados por último" : "Documentos"}</h3>
                  <div className="vf-fin-bib-docs">
                    {docs.map((d) => (
                      <CartaoDoc
                        key={d.chave}
                        d={d}
                        bib={bib}
                        onDetalhes={setDetalhe}
                        mostrarConta={mostrarConta}
                        selecionado={sel.has(d.chave)}
                        onSelecionar={d.arquivadoNoSimulador ? null : alternarSel}
                        acoes={acoesDe(d)}
                        onArrastar={arrastar}
                      />
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          ) : (
            <div className="vf-table-wrap">
              <table className="vf-table vf-table--compact" data-testid="biblioteca-lista">
                <thead>
                  <tr>
                    <th scope="col">
                      <input
                        type="checkbox"
                        aria-label="Selecionar os documentos visíveis"
                        checked={selecionaveis.length > 0 && selVisiveis.length === selecionaveis.length}
                        onChange={() => setSel(selVisiveis.length === selecionaveis.length ? new Set() : new Set(selecionaveis.map((d) => d.chave)))}
                      />
                    </th>
                    <th scope="col">Nome</th>
                    <th scope="col">Tipo</th>
                    <th scope="col">Conta</th>
                    <th scope="col" className="vf-num">Resultado</th>
                    <th scope="col">Situação</th>
                    <th scope="col">Última alteração</th>
                    <th scope="col"><span className="vf-visually-hidden">Ações</span></th>
                  </tr>
                </thead>
                <tbody>
                  {linhas.map((l) =>
                    l.pasta ? (
                      <tr key={l.id} {...propsDeSoltar(idDaPastaPropria(l.id), moverDocs)}>
                        <td />
                        <th scope="row">
                          <button type="button" className="vf-fin-bib-lista-nome" onClick={() => abrirPasta(l.id)}>
                            <IconePasta /> {l.nome}
                          </button>
                        </th>
                        <td>Pasta</td>
                        <td>—</td>
                        <td className="vf-num">—</td>
                        <td>{l.resumo}</td>
                        <td>—</td>
                        <td />
                      </tr>
                    ) : (
                      <tr key={l.id} className={sel.has(l.doc.chave) ? "is-selecionado" : undefined} draggable={!l.doc.arquivadoNoSimulador} onDragStart={(e) => arrastar(e, l.doc)} data-doc={l.doc.chave}>
                        <td>
                          {l.doc.arquivadoNoSimulador ? null : (
                            <input type="checkbox" aria-label={`Selecionar ${l.doc.nome}`} checked={sel.has(l.doc.chave)} onChange={() => alternarSel(l.doc.chave)} />
                          )}
                        </td>
                        <th scope="row">
                          <button type="button" className="vf-fin-bib-lista-nome" onClick={() => setDetalhe(l.doc.chave)} data-nav-doc={l.doc.chave}>
                            <IconeArquivo /> {l.doc.nome}
                          </button>
                        </th>
                        <td>{l.doc.tipo === "cenario" ? "Cenário" : "Fechamento"}</td>
                        <td>{rotuloConta(l.doc.conta, l.doc.contaId, l.doc.marketplace)}</td>
                        <td className="vf-num">{numeroPrincipal(l.doc).valor === null ? "pendente" : formatarValor(numeroPrincipal(l.doc).valor, "moeda")}</td>
                        <td>{situacao(l.doc).texto}</td>
                        <td>{formatarDataHora(l.doc.atualizadoEm || l.doc.criadoEm)}</td>
                        <td>
                          <MenuDoc d={l.doc} acoes={acoesDe(l.doc)} />
                        </td>
                      </tr>
                    )
                  )}
                </tbody>
              </table>
            </div>
          )}

          {pastaAtual === "raiz" && !resultadoBusca && recentes(bib, 4).length ? (
            <section className="vf-fin-bib-secao" aria-label="Recentes">
              <h3 className="vf-fin-bib-secao__titulo">Recentes</h3>
              <div className="vf-fin-bib-docs">
                {recentes(bib, 4).map((d) => (
                  <CartaoDoc key={d.chave} d={d} bib={bib} onDetalhes={setDetalhe} mostrarConta acoes={acoesDe(d)} onArrastar={arrastar} />
                ))}
              </div>
            </section>
          ) : null}

          {!pastas.length && !docs.length ? (
            <div className="vf-empty vf-fin-bib-vazio">
              <p className="vf-empty__title">{resultadoBusca ? "Nada encontrado" : "Pasta vazia"}</p>
              <p className="vf-empty__description">
                {resultadoBusca ? "A busca procura nome, conta, marketplace, competência, autor e situação." : pastaPropria ? "Mova fechamentos ou cenários para cá pelos detalhes do documento." : "Nenhum documento salvo aqui ainda."}
              </p>
            </div>
          ) : null}
        </>
      ) : null}

      {docDetalhe ? (
        <DetalhesDoc d={docDetalhe} bib={bib} clienteSlug={clienteSlug} ocupado={ocupado} avisos={avisos} onMover={moverDoc} onArquivar={arquivarDoc} onClose={() => setDetalhe(null)} />
      ) : null}
    </section>
  );
}
