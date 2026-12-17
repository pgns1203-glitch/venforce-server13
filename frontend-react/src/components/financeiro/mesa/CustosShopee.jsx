// frontend-react/src/components/financeiro/mesa/CustosShopee.jsx
//
// Gestão de custos a partir do Financeiro Shopee (E4): cadastrar o custo que
// falta e corrigir o existente — um produto ou vários — DIRETO na base oficial
// vinculada à Conta (a mesma do fechamento). Antes de gravar, confirmação com
// anterior → novo, variação e as contas que usam a base. A gravação é uma
// transação no servidor (tudo ou nada) com auditoria. Fechamentos salvos não
// mudam (cada versão guarda os custos congelados): o aberto só muda com
// "Recalcular com a base atual", sem consultar a Shopee.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VFDrawer } from "../../ui/VFDrawer/index.js";
import { VFButton } from "../../ui/VFButton/index.js";
import { VFBanner } from "../../ui/VFBanner/index.js";
import { formatarValor } from "../shared/ValorFinanceiro.jsx";
import { consultarCustosShopeeApi, aplicarCustosShopeeApi } from "../../../services/fechamentoShopeeApi.js";
import { visaoDoResumoShopee } from "../../../utils/financeiro/composicaoShopee.js";
import { ResumoNumeros } from "./MesaV3.jsx";
import {
  linhasDeCusto,
  preencherEmMassa,
  alteracoesPendentes,
  edicoesInvalidas,
  chaveCusto,
  itensParaGravar,
  custoEmUso,
  LIMITE_VARIACAO_SUSPEITA,
} from "../../../utils/financeiro/custosShopee.js";

const brl = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : formatarValor(Number(v), "moeda"));
const pct = (v) => (v === null || v === undefined ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`);
const POR_PAGINA = 40;

const FILTROS = [
  { id: "todos", rotulo: "Todos" },
  { id: "semCusto", rotulo: "Sem custo" },
  { id: "comCusto", rotulo: "Com custo" },
  { id: "alterados", rotulo: "Alterados" },
];

function rotuloContas(contas, contaId) {
  const outras = (contas || []).filter((c) => c.contaId !== contaId);
  if (!outras.length) return "nenhuma outra conta";
  return outras.map((c) => `${c.cliente}${c.conta ? ` · ${c.conta}` : ""}`).join(", ");
}

export function PainelCustosShopee({ processamento, clienteSlug, clienteContaId, periodo, onRecalcular = null, onCustosGravados = null, recalculo = null, reprocessando = false, onClose }) {
  const linhas = useMemo(() => linhasDeCusto(processamento?.detailedRows), [processamento]);
  const [consulta, setConsulta] = useState({ carregando: true, dados: null, erro: null });
  const [rodada, setRodada] = useState(0);
  const [edicoes, setEdicoes] = useState({});
  const [selecionadas, setSelecionadas] = useState(() => new Set());
  const [filtro, setFiltro] = useState("todos");
  const [busca, setBusca] = useState("");
  const [pagina, setPagina] = useState(0);
  const [massa, setMassa] = useState({ modo: "valor", valor: "" });
  const [confirmando, setConfirmando] = useState(false);
  const [gravacao, setGravacao] = useState({ estado: "idle", erro: null, resultado: null });
  // Ordenação: "padrao" = sem custo primeiro e, depois, pela receita (impacto).
  const [ordem, setOrdem] = useState({ col: "padrao", dir: "desc" });
  const tabelaRef = useRef(null);

  const identidades = useMemo(() => linhas.filter((l) => l.editavel).map((l) => ({ item: l.item, model: l.model })), [linhas]);

  useEffect(() => {
    if (!identidades.length) {
      setConsulta({ carregando: false, dados: null, erro: null });
      return undefined;
    }
    const controlador = new AbortController();
    setConsulta((c) => ({ ...c, carregando: true, erro: null }));
    consultarCustosShopeeApi({ clienteSlug, clienteContaId, periodo, itens: identidades }, { signal: controlador.signal })
      .then((dados) => {
        if (!controlador.signal.aborted) setConsulta({ carregando: false, dados, erro: null });
      })
      .catch((err) => {
        if (controlador.signal.aborted || err?.name === "AbortError") return;
        setConsulta({ carregando: false, dados: null, erro: err });
      });
    return () => controlador.abort();
  }, [identidades, clienteSlug, clienteContaId, periodo, rodada]);

  const atuais = useMemo(() => {
    const m = new Map();
    for (const c of consulta.dados?.custos || []) if (c.atual) m.set(chaveCusto(c.item, c.model), c.atual);
    return m;
  }, [consulta.dados]);
  // Linha da base que o fechamento usa para cada produto vendido (resolvida no servidor).
  const alvos = useMemo(() => {
    const m = new Map();
    for (const c of consulta.dados?.custos || []) if (c.alvo) m.set(chaveCusto(c.item, c.model), c.alvo);
    return m;
  }, [consulta.dados]);
  const conflitos = useMemo(() => {
    const m = new Map();
    for (const c of consulta.dados?.custos || []) if (c.conflito) m.set(chaveCusto(c.item, c.model), c.conflito);
    return m;
  }, [consulta.dados]);

  const pendentes = useMemo(() => alteracoesPendentes(linhas, edicoes, atuais), [linhas, edicoes, atuais]);
  const invalidas = useMemo(() => new Set(edicoesInvalidas(linhas, edicoes)), [linhas, edicoes]);
  const chavesPendentes = useMemo(() => new Set(pendentes.map((p) => p.chave)), [pendentes]);
  const comConflitoPendente = pendentes.filter((p) => conflitos.has(p.chave));
  const lote = useMemo(() => itensParaGravar(pendentes, alvos), [pendentes, alvos]);

  // "Sem custo" = sem custo NO FECHAMENTO em tela (linhas sem CMV, inclusive
  // parciais) — a mesma fonte e o mesmo critério do alerta da mesa. O custo
  // atual da base aparece na coluna; ele só entra nos números ao recalcular.
  const temCusto = (l) => !(l.linhasSemCusto > 0);
  const contagem = {
    todos: linhas.length,
    semCusto: linhas.filter((l) => !temCusto(l)).length,
    comCusto: linhas.filter((l) => temCusto(l)).length,
    alterados: chavesPendentes.size,
  };
  const termo = busca.trim().toLowerCase();
  const visiveis = linhas.filter((l) => {
    if (filtro === "semCusto" && temCusto(l)) return false;
    if (filtro === "comCusto" && !temCusto(l)) return false;
    if (filtro === "alterados" && !chavesPendentes.has(l.chave)) return false;
    if (!termo) return true;
    return [l.produto, l.variacao, l.item, l.model, ...l.skus].some((t) => String(t || "").toLowerCase().includes(termo));
  });
  if (ordem.col !== "padrao") {
    const val = {
      produto: (l) => String(l.produto || "").toLowerCase(),
      quantidade: (l) => Number(l.quantidade) || 0,
      receita: (l) => Number(l.receitaAposCupons) || 0,
      custo: (l) => Number(custoEmUso(l, atuais.get(l.chave))?.custo ?? -1),
    }[ordem.col];
    const sinal = ordem.dir === "asc" ? 1 : -1;
    visiveis.sort((a, b) => {
      const x = val(a);
      const y = val(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sinal;
    });
  }
  const paginas = Math.max(1, Math.ceil(visiveis.length / POR_PAGINA));
  const pag = Math.min(pagina, paginas - 1);
  const daPagina = visiveis.slice(pag * POR_PAGINA, (pag + 1) * POR_PAGINA);
  const todasVisiveisSelecionadas = visiveis.length > 0 && visiveis.every((l) => !l.editavel || selecionadas.has(l.chave));

  const alternar = (chave) =>
    setSelecionadas((s) => {
      const n = new Set(s);
      if (n.has(chave)) n.delete(chave);
      else n.add(chave);
      return n;
    });
  const alternarVisiveis = () =>
    setSelecionadas((s) => {
      const n = new Set(s);
      for (const l of visiveis) if (l.editavel) (todasVisiveisSelecionadas ? n.delete(l.chave) : n.add(l.chave));
      return n;
    });
  const ordenarPor = (col) =>
    setOrdem((o) => (o.col === col ? (o.dir === "desc" ? { col, dir: "asc" } : { col: "padrao", dir: "desc" }) : { col, dir: col === "produto" ? "asc" : "desc" }));
  const ariaSort = (col) => (ordem.col === col ? (ordem.dir === "asc" ? "ascending" : "descending") : "none");
  // Teclado: Enter/↓ desce para o próximo custo, ↑ sobe (como numa planilha).
  const focarLinha = (idx) => {
    const alvo = tabelaRef.current?.querySelector(`input[data-linha="${idx}"]:not(:disabled)`);
    if (alvo) {
      alvo.focus();
      alvo.select?.();
    }
  };
  const teclaNoCusto = (e, idx) => {
    if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      focarLinha(idx + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focarLinha(idx - 1);
    } else if (e.key === "Escape" && edicoes[daPagina[idx]?.chave] !== undefined) {
      e.stopPropagation();
      const chave = daPagina[idx].chave;
      setEdicoes((ed) => {
        const n = { ...ed };
        delete n[chave];
        return n;
      });
    }
  };
  // Colar uma coluna copiada de planilha: um valor por linha, a partir desta.
  const colarNoCusto = (e, idx) => {
    const texto = e.clipboardData?.getData("text") ?? "";
    const valores = texto.replace(/\r/g, "").split("\n").map((v) => v.split("\t")[0].trim());
    while (valores.length && valores[valores.length - 1] === "") valores.pop();
    if (valores.length < 2) return;
    e.preventDefault();
    const alvos = daPagina.slice(idx).filter((l) => l.editavel);
    setEdicoes((ed) => {
      const n = { ...ed };
      alvos.slice(0, valores.length).forEach((l, i) => {
        if (valores[i] !== "") n[l.chave] = valores[i];
      });
      return n;
    });
  };
  const aplicarMassa = () => setEdicoes((e) => ({ ...e, ...preencherEmMassa(linhas, selecionadas, massa, atuais) }));

  const gravar = useCallback(async () => {
    setGravacao({ estado: "gravando", erro: null, resultado: null });
    try {
      const r = await aplicarCustosShopeeApi({
        clienteSlug,
        clienteContaId,
        periodo,
        itens: lote.itens,
      });
      setGravacao({ estado: "gravado", erro: null, resultado: r });
      // O resultado em tela foi calculado com os custos anteriores.
      onCustosGravados?.();
      setConfirmando(false);
      setEdicoes({});
      setSelecionadas(new Set());
      setRodada((n) => n + 1);
    } catch (err) {
      setGravacao({ estado: "idle", erro: err, resultado: null });
      setConfirmando(false);
      if (err?.codigo === "CUSTO_MUDOU") setRodada((n) => n + 1);
    }
  }, [clienteSlug, clienteContaId, periodo, lote, onCustosGravados]);

  const confirmacaoRef = useRef(null);
  useEffect(() => {
    if (confirmando) confirmacaoRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [confirmando]);

  const base = consulta.dados?.base;
  // Impacto antes da tabela: o que falta custo e quanto da receita fica fora do LC.
  const visao = processamento?.summary ? visaoDoResumoShopee(processamento.summary) : null;
  const receitaSemCusto = Number(visao?.resultado?.receitaSemCusto);
  const receitaVisao = Number(visao?.resultado?.receitaAposCupons);
  const parciais = linhas.filter((l) => l.custoParcial).length;
  const impacto = [
    { id: "produtos", rotulo: "Produtos vendidos", valor: String(linhas.length) },
    { id: "semCusto", rotulo: "Sem custo", valor: String(contagem.semCusto), apoio: "neste fechamento · custo ausente não vira zero", tom: contagem.semCusto ? "perigo" : undefined },
    parciais ? { id: "parciais", rotulo: "Custo parcial", valor: String(parciais), apoio: "dos sem custo: parte das vendas sem custo", tom: "atencao" } : null,
    Number.isFinite(receitaSemCusto)
      ? {
          id: "receitaSemCusto",
          rotulo: "Receita sem custo",
          valor: brl(receitaSemCusto),
          apoio: receitaVisao > 0 ? `${((receitaSemCusto / receitaVisao) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}% da receita · fora do LC neste fechamento` : "fora do LC neste fechamento",
          tom: receitaSemCusto > 0 ? "atencao" : undefined,
        }
      : null,
  ];
  const suspeitas = pendentes.filter((p) => p.variacao !== null && Math.abs(p.variacao) > LIMITE_VARIACAO_SUSPEITA);

  return (
    <VFDrawer
      title="Custos dos produtos vendidos"
      subtitle={
        base
          ? `Base oficial: ${base.nome || base.slug} (#${base.id}) · usada também por: ${rotuloContas(consulta.dados.contas, clienteContaId)} · ${linhas.length} produto(s) vendido(s) · ${contagem.semCusto} sem custo neste fechamento`
          : "Base oficial vinculada à conta"
      }
      size="lg"
      className="vf-fin-composicao vf-fin-custos vf-fin-modal"
      onClose={onClose}
    >
      <div data-testid="painel-custos-shopee">
        <p className="vf-field__hint">
          Grava na <strong>base oficial</strong> (o mesmo cadastro da tela Bases, por Item + Model), com registro de quem alterou, do valor anterior e do
          horário. Só o custo muda; o imposto da base fica como está. As versões salvas mantêm os custos congelados.
        </p>

        <ResumoNumeros itens={impacto} ariaLabel="Impacto dos custos no fechamento" testId="impacto-custos" />
        <p className="vf-field__hint">
          {ordem.col === "padrao" ? "Ordenado pelo que falta custo e, depois, pela receita do produto." : "Clique no cabeçalho para ordenar; de novo inverte; a terceira vez volta ao padrão."} Enter ou ↓ vai para o próximo custo; colar uma coluna de planilha preenche as linhas abaixo; Esc desfaz a linha.
        </p>

        {consulta.erro ? (
          <VFBanner tone="danger" role="alert">
            Não foi possível ler a base de custos: {consulta.erro.message || "erro"}
          </VFBanner>
        ) : null}
        {gravacao.erro ? (
          <VFBanner tone="danger" role="alert" title={gravacao.erro.codigo === "CUSTO_MUDOU" ? "O custo mudou na base" : "Nada foi gravado"}>
            {gravacao.erro.message}
            {gravacao.erro.codigo === "CUSTO_MUDOU" ? " Os valores atuais foram recarregados." : ""}
          </VFBanner>
        ) : null}
        {gravacao.estado === "gravado" && gravacao.resultado ? (
          <VFBanner
            tone={recalculo === "falhou" ? "warning" : recalculo === "recalculando" ? "info" : "success"}
            role="status"
            data-testid="status-gravacao-custos"
            title={
              recalculo === "falhou"
                ? "Os custos foram salvos, mas o fechamento precisa ser recalculado"
                : `${gravacao.resultado.aplicados.length} custo(s) gravado(s) na base ${gravacao.resultado.base?.nome || gravacao.resultado.base?.slug || ""}${recalculo === "ok" ? " · fechamento recalculado" : ""}`
            }
            actions={
              onRecalcular && recalculo !== "ok" ? (
                <VFButton size="sm" disabled={reprocessando} aria-busy={reprocessando ? "true" : undefined} onClick={onRecalcular}>
                  {reprocessando ? "Recalculando…" : "Recalcular com a base atual"}
                </VFButton>
              ) : null
            }
          >
            {recalculo === "recalculando"
              ? "Recalculando o fechamento com a base atual — mesmas vendas gravadas, sem consultar a Shopee…"
              : recalculo === "ok"
                ? "Os indicadores já usam a base atual (mesmas vendas gravadas, sem consultar a Shopee). Os ajustes preenchidos foram mantidos; versões já salvas não mudam."
                : recalculo === "falhou"
                  ? "O recálculo automático não foi concluído. O fechamento em tela ainda usa os custos anteriores: recalcule com a base atual (sem consultar a Shopee)."
                  : "O fechamento aberto ainda mostra os custos anteriores. Recalcular usa as mesmas vendas gravadas com os custos de agora — sem consultar a Shopee. Versões já salvas não mudam."}
          </VFBanner>
        ) : null}

        {confirmando ? (
          <section ref={confirmacaoRef} className="vf-fin-custos__confirmacao" data-testid="confirmacao-custos" aria-label="Confirmar gravação na base">
            <h4 className="vf-fin-composicao__secao">Gravar {pendentes.length} custo(s) na base oficial?</h4>
            <p>
              Base <strong>{base?.nome || base?.slug}</strong> (#{base?.id}) · contas que usam esta base:{" "}
              <strong>{(consulta.dados?.contas || []).map((c) => `${c.cliente}${c.conta ? ` · ${c.conta}` : ""}`).join(", ") || "—"}</strong>. A mudança vale para
              todas elas.
            </p>
            <div className="vf-table-wrap">
              <table className="vf-table vf-table--compact">
                <thead>
                  <tr>
                    <th scope="col">Produto · Item · Model</th>
                    <th scope="col" className="vf-num">Anterior</th>
                    <th scope="col" className="vf-num">Novo</th>
                    <th scope="col" className="vf-num">Variação</th>
                  </tr>
                </thead>
                <tbody>
                  {pendentes.map((p) => (
                    <tr key={p.chave}>
                      <td>
                        <span className="vf-fin-composicao__produto">{p.produto || "—"}</span>
                        <span className="vf-fin-versoes__meta vf-mono">
                          {p.item}
                          {(alvos.get(p.chave)?.model ?? p.model) ? ` · ${alvos.get(p.chave)?.model ?? p.model}` : ""}
                        </span>
                      </td>
                      <td className="vf-num">
                        {p.custoEmUso ? brl(p.custoEmUso.custo) : "sem custo"}
                        {p.custoEmUso && p.custoEmUso.origem !== "base" ? <span className="vf-fin-versoes__meta">{p.custoEmUso.origem === "sku" ? "pelo SKU (linha antiga)" : "no fechamento aberto"} · cria linha por Item</span> : null}
                      </td>
                      <td className="vf-num">
                        <strong>{brl(p.custo)}</strong>
                      </td>
                      <td className={`vf-num${p.variacao !== null && Math.abs(p.variacao) > LIMITE_VARIACAO_SUSPEITA ? " is-negativo" : ""}`}>{pct(p.variacao)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {suspeitas.length ? (
              <VFBanner tone="warning" role="status">
                Variação acima de 50% em {suspeitas.length} produto(s) — confira se não é erro de digitação.
              </VFBanner>
            ) : null}
            {comConflitoPendente.length ? (
              <VFBanner tone="danger" role="alert">
                {comConflitoPendente.length} produto(s) sem Model têm variações na base: informe o custo por variação na tela Bases. A gravação será recusada.
              </VFBanner>
            ) : null}
            <p className="vf-field__hint">
              Fechamentos salvos mantêm os custos congelados. Ao gravar, o fechamento aberto é recalculado com a base atual — mesmas vendas, sem consultar a Shopee.
            </p>
            <div className="vf-fin-custos__acoes">
              <VFButton variant="ghost" onClick={() => setConfirmando(false)} disabled={gravacao.estado === "gravando"}>
                Cancelar
              </VFButton>
              <VFButton variant="primary" onClick={gravar} disabled={gravacao.estado === "gravando"} aria-busy={gravacao.estado === "gravando" ? "true" : undefined}>
                {gravacao.estado === "gravando" ? "Gravando…" : "Gravar na base"}
              </VFButton>
            </div>
          </section>
        ) : null}

        <div className="vf-fin-composicao__ferramentas">
          <input
            type="search"
            className="vf-input vf-search vf-fin-mesa-produtos__busca"
            placeholder="Produto, SKU, item ou model"
            aria-label="Buscar produto"
            value={busca}
            onChange={(e) => {
              setBusca(e.target.value);
              setPagina(0);
            }}
          />
          <div className="vf-fin-mesa-filtros" role="group" aria-label="Filtrar produtos">
            {FILTROS.map((f) => (
              <button
                key={f.id}
                type="button"
                className="vf-fin-mesa-filtros__item"
                aria-pressed={filtro === f.id}
                onClick={() => {
                  setFiltro(f.id);
                  setPagina(0);
                }}
              >
                {f.rotulo}
                <span className="vf-fin-mesa-filtros__contagem">{contagem[f.id]}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="vf-fin-custos__massa" role="group" aria-label="Alterar os selecionados">
          <span>{selecionadas.size} selecionado(s)</span>
          <select className="vf-select" aria-label="Como alterar" value={massa.modo} onChange={(e) => setMassa((m) => ({ ...m, modo: e.target.value }))}>
            <option value="valor">Custo (R$)</option>
            <option value="percentual">% sobre o custo da base</option>
          </select>
          <input
            className="vf-input"
            inputMode="decimal"
            aria-label={massa.modo === "valor" ? "Custo para os selecionados" : "Percentual sobre o custo da base"}
            placeholder={massa.modo === "valor" ? "ex.: 45,90" : "ex.: 10 ou -5"}
            value={massa.valor}
            onChange={(e) => setMassa((m) => ({ ...m, valor: e.target.value }))}
          />
          <VFButton size="sm" disabled={!selecionadas.size || !String(massa.valor).trim()} onClick={aplicarMassa}>
            Preencher selecionados
          </VFButton>
        </div>

        {consulta.carregando && !consulta.dados ? <p className="vf-field__hint">Lendo os custos atuais da base…</p> : null}
        <div className="vf-table-wrap">
          <table className="vf-table vf-table--compact" data-testid="tabela-custos-shopee" ref={tabelaRef}>
            <thead>
              <tr>
                <th scope="col">
                  <input type="checkbox" aria-label="Selecionar os produtos visíveis" checked={todasVisiveisSelecionadas} onChange={alternarVisiveis} />
                </th>
                <th scope="col" aria-sort={ariaSort("produto")}>
                  <button type="button" className="vf-fin-ordenar" onClick={() => ordenarPor("produto")}>Produto · Item · Model · SKU</button>
                </th>
                <th scope="col" className="vf-num" aria-sort={ariaSort("quantidade")}>
                  <button type="button" className="vf-fin-ordenar" onClick={() => ordenarPor("quantidade")}>Qtd</button>
                </th>
                <th scope="col" className="vf-num" aria-sort={ariaSort("receita")}>
                  <button type="button" className="vf-fin-ordenar" onClick={() => ordenarPor("receita")}>Receita</button>
                </th>
                <th scope="col" className="vf-num" aria-sort={ariaSort("custo")}>
                  <button type="button" className="vf-fin-ordenar" onClick={() => ordenarPor("custo")}>Custo na base</button>
                </th>
                <th scope="col" className="vf-num">Novo custo</th>
              </tr>
            </thead>
            <tbody>
              {daPagina.map((l, idx) => {
                const atual = atuais.get(l.chave);
                const pend = pendentes.find((x) => x.chave === l.chave) || null;
                const invalida = invalidas.has(l.chave);
                const conflito = conflitos.get(l.chave);
                return (
                  <tr key={l.chave} className={chavesPendentes.has(l.chave) ? "is-alterado" : undefined} data-chave={l.chave}>
                    <td>
                      <input type="checkbox" aria-label={`Selecionar ${l.produto || l.item}`} disabled={!l.editavel} checked={selecionadas.has(l.chave)} onChange={() => alternar(l.chave)} />
                    </td>
                    <td>
                      <span className="vf-fin-composicao__produto">{l.produto || "—"}</span>
                      <span className="vf-fin-versoes__meta vf-mono">
                        {l.item || "sem ID"}
                        {l.model ? ` · ${l.model}` : ""}
                        {l.skus.length ? ` · ${l.skus.join(", ")}` : ""}
                      </span>
                      {l.custoParcial ? <span className="vf-status is-warning">custo parcial no fechamento</span> : null}
                      {conflito ? <span className="vf-status is-warning"> item com variações na base: use o Model</span> : null}
                      {!l.model && alvos.get(l.chave)?.model ? (
                        <span className="vf-fin-versoes__meta">venda sem Model · na base: Model {alvos.get(l.chave).model}</span>
                      ) : null}
                    </td>
                    <td className="vf-num">{l.quantidade}</td>
                    <td className="vf-num">{brl(l.receitaAposCupons)}</td>
                    <td className="vf-num">
                      {(() => {
                        const emUso = custoEmUso(l, atual);
                        if (!emUso) return <span className="vf-status is-danger">sem custo</span>;
                        if (emUso.origem === "base") return brl(emUso.custo);
                        return (
                          <>
                            {brl(emUso.custo)}
                            <span className="vf-fin-versoes__meta">{emUso.origem === "sku" ? "pelo SKU (linha antiga)" : "no fechamento aberto"}</span>
                          </>
                        );
                      })()}
                    </td>
                    <td className="vf-num">
                      <input
                        className={`vf-input vf-fin-custos__novo${invalida ? " is-invalido" : ""}`}
                        inputMode="decimal"
                        aria-label={`Novo custo de ${l.produto || l.item}`}
                        aria-invalid={invalida ? "true" : undefined}
                        disabled={!l.editavel}
                        placeholder={custoEmUso(l, atual) ? String(custoEmUso(l, atual).custo).replace(".", ",") : "—"}
                        value={edicoes[l.chave] ?? ""}
                        data-linha={idx}
                        onKeyDown={(e) => teclaNoCusto(e, idx)}
                        onPaste={(e) => colarNoCusto(e, idx)}
                        onChange={(e) => setEdicoes((ed) => ({ ...ed, [l.chave]: e.target.value }))}
                      />
                      {pend ? (
                        <span className={`vf-fin-versoes__meta vf-fin-custos__var${pend.variacao !== null && Math.abs(pend.variacao) > LIMITE_VARIACAO_SUSPEITA ? " is-negativo" : ""}`} data-testid="variacao-linha">
                          {pend.custoEmUso ? `${brl(pend.custoEmUso.custo)} → ${brl(pend.custo)}` : `sem custo → ${brl(pend.custo)}`}
                          {pend.variacao !== null ? ` (${pct(pend.variacao)})` : ""}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {paginas > 1 ? (
          <div className="vf-fin-custos__paginas">
            <span className="vf-field__hint">
              {visiveis.length} produto(s) · página {pag + 1} de {paginas}
            </span>
            <VFButton size="sm" variant="ghost" disabled={pag === 0} onClick={() => setPagina(pag - 1)}>
              Anterior
            </VFButton>
            <VFButton size="sm" variant="ghost" disabled={pag >= paginas - 1} onClick={() => setPagina(pag + 1)}>
              Próxima
            </VFButton>
          </div>
        ) : null}

        <div className="vf-fin-custos__rodape">
          {lote.erro ? <span className="vf-status is-danger" role="alert">{lote.erro}</span> : null}
          {invalidas.size ? <span className="vf-status is-danger" role="alert">{invalidas.size} valor(es) inválido(s) — use um número maior que zero.</span> : null}
          <VFButton
            variant="primary"
            disabled={!pendentes.length || !!invalidas.size || !!lote.erro || !base || confirmando}
            onClick={() => {
              setGravacao((g) => ({ ...g, erro: null }));
              setConfirmando(true);
            }}
          >
            Gravar {pendentes.length || ""} custo(s) na base oficial…
          </VFButton>
        </div>
      </div>
    </VFDrawer>
  );
}
