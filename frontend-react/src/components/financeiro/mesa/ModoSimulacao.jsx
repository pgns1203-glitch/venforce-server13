// frontend-react/src/components/financeiro/mesa/ModoSimulacao.jsx
//
// Modo simulação integrado ao fechamento Shopee. NÃO é uma segunda
// metodologia: cada mudança vai ao MESMO simulador do servidor
// (POST /cenarios/simular), que roda o motor sobre a extração e a base
// CONGELADAS da versão aberta. Nada aqui grava a versão, a base oficial nem
// altera preço na Shopee — só "Salvar cenário" grava um cenário na Biblioteca.
//
// Recalcula com debounce e cancela a chamada anterior; resultados por
// parâmetros ficam em cache (desfazer/alternar não repete a requisição).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VFDrawer } from "../../ui/VFDrawer/index.js";
import { VFButton } from "../../ui/VFButton/index.js";
import { formatarValor } from "../shared/ValorFinanceiro.jsx";
import { simularCenarioShopeeApi, salvarCenarioShopeeApi, abrirCenarioShopeeApi } from "../../../services/fechamentoShopeeApi.js";
import { FORM_VAZIO, chaveProduto, formDosParametros, parametrosDoForm } from "../../../utils/financeiro/simuladorShopee.js";
import { modeloDoResumoSimulado } from "../../../utils/financeiro/resultadoUnificado.js";

const ESPERA_MS = 450;
const brl = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : formatarValor(Number(v), "moeda"));
const numero = (txt) => {
  const s = String(txt ?? "").trim();
  if (!s) return null;
  const neg = s.startsWith("-");
  const limpo = (neg ? s.slice(1) : s).replace(/\s|R\$/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
  const n = Number(limpo);
  return Number.isFinite(n) ? (neg ? -n : n) : NaN;
};
const texto = (n) => (n === null || n === undefined ? "" : String(Math.round(n * 100) / 100).replace(".", ","));

const CAMPOS = [
  { k: "ads", rotulo: "Ads", unidade: "R$", ajuda: "Total de Ads do mês no cenário. Vazio mantém o da versão." },
  { k: "fullCost", rotulo: "FULL", unidade: "R$", ajuda: "Custo FULL do mês. Vazio mantém o da versão." },
  { k: "despesasAdicionais", rotulo: "Despesas complementares", unidade: "R$", ajuda: "Descontadas do resultado final do cenário." },
  { k: "aliquotaImposto", rotulo: "Alíquota única", unidade: "%", ajuda: "Substitui a alíquota da base em todas as linhas com custo." },
  { k: "custoEmMassaPercent", rotulo: "Custos em lote", unidade: "%", ajuda: "Custo da base × (1 + %) em todos os produtos, exceto os com custo individual." },
];

export const ROTULO_CAMPO = Object.fromEntries(CAMPOS.map((c) => [c.k, c.rotulo]));

/** Estado do modo simulação (form, histórico p/ desfazer, chamadas com cache). */
export function useModoSimulacao({ clienteSlug, clienteContaId, periodo, calculoId, ativo, baseModelo }) {
  const [form, setForm] = useState(FORM_VAZIO);
  const [pilha, setPilha] = useState([]);
  const [estado, setEstado] = useState({ status: "idle", dados: null, erro: null, chave: null });
  const [verOriginal, setVerOriginal] = useState(false);
  const [aberto, setAberto] = useState(null); // cenário salvo aberto
  const cache = useRef(new Map());
  const controlador = useRef(null);

  const parametros = useMemo(() => parametrosDoForm(form), [form]);
  const chave = JSON.stringify(parametros);

  useEffect(() => {
    cache.current = new Map();
    setForm(FORM_VAZIO);
    setPilha([]);
    setAberto(null);
    setEstado({ status: "idle", dados: null, erro: null, chave: null });
  }, [calculoId, clienteContaId, periodo]);

  useEffect(() => {
    if (!ativo || !calculoId) return undefined;
    const emCache = cache.current.get(chave);
    if (emCache) {
      setEstado({ status: "ok", dados: emCache, erro: null, chave });
      return undefined;
    }
    setEstado((e) => ({ ...e, status: "carregando", erro: null }));
    const t = setTimeout(() => {
      controlador.current?.abort();
      const c = new AbortController();
      controlador.current = c;
      simularCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId, parametros }, { signal: c.signal })
        .then((dados) => {
          if (c.signal.aborted) return;
          cache.current.set(chave, dados);
          setEstado({ status: "ok", dados, erro: null, chave });
        })
        .catch((err) => {
          if (c.signal.aborted || err?.name === "AbortError") return;
          setEstado((e) => ({ ...e, status: "erro", erro: err }));
        });
    }, cache.current.size ? ESPERA_MS : 0);
    return () => clearTimeout(t);
  }, [ativo, calculoId, chave, clienteSlug, clienteContaId, periodo]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => controlador.current?.abort(), []);

  const mudar = useCallback((proximo) => {
    setForm((atual) => {
      const novo = typeof proximo === "function" ? proximo(atual) : proximo;
      if (JSON.stringify(parametrosDoForm(novo)) !== JSON.stringify(parametrosDoForm(atual))) setPilha((p) => [...p.slice(-49), atual]);
      return novo;
    });
  }, []);
  const setCampo = useCallback(
    (k, v) =>
      mudar((f) => ({
        ...f,
        [k]: v,
        ...(k === "aliquotaImposto" ? { aliquotaModo: String(v).trim() ? "unica" : "base" } : {}),
      })),
    [mudar],
  );
  const setCustos = useCallback((custos) => mudar((f) => ({ ...f, custos })), [mudar]);
  const desfazer = useCallback(() => {
    setPilha((p) => {
      if (!p.length) return p;
      setForm(p[p.length - 1]);
      return p.slice(0, -1);
    });
  }, []);
  const restaurar = useCallback(() => mudar(FORM_VAZIO), [mudar]);

  const salvar = useCallback(
    async (nome) => {
      const dados = estado.dados;
      if (!dados || estado.chave !== chave) throw new Error("Aguarde o recálculo do cenário.");
      const r = await salvarCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId, parametros, nome, resultadoSha256: dados.resultadoSha256 });
      setAberto(r.cenario || null);
      return r;
    },
    [estado, chave, clienteSlug, clienteContaId, periodo, calculoId, parametros],
  );

  const abrirCenario = useCallback(
    async (cenarioId) => {
      const dados = await abrirCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, cenarioId });
      const f = formDosParametros(dados.salvo?.parametros);
      cache.current.set(JSON.stringify(parametrosDoForm(f)), dados);
      setPilha([]);
      setForm(f);
      setAberto(dados.salvo || null);
      return dados;
    },
    [clienteSlug, clienteContaId, periodo],
  );

  const atualizado = estado.status === "ok" && estado.chave === chave;
  const dados = estado.dados;
  const original = dados?.referencia?.resumo ? modeloDoResumoSimulado(dados.referencia.resumo, baseModelo) : null;
  const simulado = dados?.cenario?.resumo ? modeloDoResumoSimulado(dados.cenario.resumo, baseModelo) : null;
  const alterados = [
    ...CAMPOS.filter((c) => parametros[c.k] !== undefined).map((c) => ({ k: c.k, rotulo: c.rotulo, valor: `${c.unidade === "R$" ? "R$ " : ""}${parametros[c.k]}${c.unidade === "%" ? "%" : ""}` })),
    ...(parametros.custos?.length ? [{ k: "custos", rotulo: "Custos individuais", valor: `${parametros.custos.length} produto(s)` }] : []),
  ];

  return {
    form, setCampo, setCustos, desfazer, restaurar, podeDesfazer: pilha.length > 0,
    parametros, alterados, estado, atualizado, dados, original, simulado,
    verOriginal, setVerOriginal, salvar, abrirCenario, aberto,
  };
}

/** Faixa do modo simulação: identificação inequívoca + premissas editáveis. */
export function BarraSimulacao({ sim, versaoRotulo, onSair, onAbrirProdutos, onAbrirPrecos, nProdutos }) {
  const [nome, setNome] = useState("");
  const [gravacao, setGravacao] = useState({ estado: "idle", erro: null });
  const salvar = async () => {
    setGravacao({ estado: "salvando", erro: null });
    try {
      await sim.salvar(nome.trim() || `Cenário ${new Date().toLocaleString("pt-BR")}`);
      setGravacao({ estado: "salvo", erro: null });
      setNome("");
    } catch (err) {
      setGravacao({ estado: "erro", erro: err });
    }
  };
  const ref = sim.dados?.referencia?.resumo || {};
  const placeholders = {
    ads: texto(Math.abs(Number(ref.ads) || 0)),
    fullCost: texto(Math.abs(Number(ref.fullCost) || 0)),
    despesasAdicionais: "0",
    aliquotaImposto: "base",
    custoEmMassaPercent: "0",
  };
  return (
    <section className="vf-fin-sim" aria-label="Modo simulação" data-testid="modo-simulacao">
      <header className="vf-fin-sim__topo">
        <span className="vf-fin-sim__selo" role="status">
          <strong>Modo simulação</strong> · {versaoRotulo || "versão aberta"} · nada é gravado no fechamento, na base ou na Shopee
        </span>
        <span className="vf-fin-sim__estado" aria-live="polite">
          {sim.estado.status === "carregando" ? "Recalculando…" : sim.estado.status === "erro" ? <span className="vf-status is-danger">{sim.estado.erro?.message || "Erro ao simular"}</span> : sim.atualizado ? "Atualizado" : ""}
        </span>
        <div className="vf-fin-sim__acoes">
          <div className="vf-segmented" role="radiogroup" aria-label="Valores exibidos">
            <button type="button" role="radio" aria-checked={!sim.verOriginal} className={`vf-segmented__item${!sim.verOriginal ? " is-active" : ""}`} onClick={() => sim.setVerOriginal(false)}>
              Simulado
            </button>
            <button type="button" role="radio" aria-checked={sim.verOriginal} className={`vf-segmented__item${sim.verOriginal ? " is-active" : ""}`} onClick={() => sim.setVerOriginal(true)}>
              Original
            </button>
          </div>
          <VFButton size="sm" variant="ghost" disabled={!sim.podeDesfazer} onClick={sim.desfazer}>
            Desfazer
          </VFButton>
          <VFButton size="sm" variant="ghost" disabled={!sim.alterados.length} onClick={sim.restaurar}>
            Restaurar original
          </VFButton>
          <VFButton size="sm" onClick={onSair}>
            Sair da simulação
          </VFButton>
        </div>
      </header>
      <div className="vf-fin-sim__campos">
        {CAMPOS.map((c) => {
          const alterado = sim.parametros[c.k] !== undefined;
          const invalido = Number.isNaN(numero(sim.form[c.k]));
          return (
            <label key={c.k} className={`vf-fin-sim__campo${alterado ? " is-alterado" : ""}`} title={c.ajuda}>
              <span>
                {c.rotulo} <small>{c.unidade}</small>
              </span>
              <input
                className="vf-input"
                inputMode="decimal"
                aria-invalid={invalido ? "true" : undefined}
                placeholder={placeholders[c.k]}
                value={sim.form[c.k] ?? ""}
                onChange={(e) => sim.setCampo(c.k, e.target.value)}
              />
            </label>
          );
        })}
        <div className="vf-fin-sim__campo vf-fin-sim__campo--botoes">
          <VFButton size="sm" onClick={onAbrirProdutos} disabled={!nProdutos}>
            Produtos e custos{sim.parametros.custos?.length ? ` · ${sim.parametros.custos.length} alterado(s)` : ""}
          </VFButton>
          {onAbrirPrecos ? (
            <VFButton size="sm" variant="ghost" onClick={onAbrirPrecos}>
              Preços
            </VFButton>
          ) : null}
        </div>
      </div>
      <footer className="vf-fin-sim__rodape">
        <div className="vf-fin-sim__alterados" aria-label="Campos alterados">
          {sim.alterados.length ? (
            sim.alterados.map((a) => (
              <span key={a.k} className="vf-fin-sim__chip">
                {a.rotulo}: <strong>{a.valor}</strong>
              </span>
            ))
          ) : (
            <span className="vf-fin-sim__vazio">Sem alterações: os números são os da versão.</span>
          )}
          {sim.aberto ? <span className="vf-fin-sim__chip is-cenario">Cenário: {sim.aberto.nome}</span> : null}
        </div>
        <div className="vf-fin-sim__salvar">
          <input className="vf-input" aria-label="Nome do cenário" placeholder="Nome do cenário" value={nome} onChange={(e) => setNome(e.target.value)} maxLength={120} />
          <VFButton size="sm" variant="primary" disabled={!sim.alterados.length || !sim.atualizado || gravacao.estado === "salvando"} onClick={salvar}>
            {gravacao.estado === "salvando" ? "Salvando…" : "Salvar cenário"}
          </VFButton>
          {gravacao.estado === "salvo" ? <span className="vf-status is-success" role="status">Cenário salvo na Biblioteca</span> : null}
          {gravacao.estado === "erro" ? <span className="vf-status is-danger" role="alert">{gravacao.erro?.message || "Não salvou"}</span> : null}
        </div>
      </footer>
      {sim.dados?.premissas?.length ? (
        <details className="vf-fin-sim__premissas">
          <summary>Premissas do cenário ({sim.dados.premissas.length})</summary>
          <ul>
            {sim.dados.premissas.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

/** Modal amplo: custos por produto/variação no cenário (nunca na base oficial). */
export function ModalProdutosSimulacao({ sim, onClose }) {
  const refProdutos = sim.dados?.referencia?.produtos || [];
  const cenProdutos = useMemo(() => new Map((sim.dados?.cenario?.produtos || []).map((p) => [chaveProduto(p.itemId, p.modelId), p])), [sim.dados]);
  const [rascunho, setRascunho] = useState(() => ({ ...(sim.form.custos || {}) }));
  const [busca, setBusca] = useState("");
  const [soSemCusto, setSoSemCusto] = useState(false);
  const [sel, setSel] = useState(() => new Set());
  const [lote, setLote] = useState({ modo: "percentual", valor: "" });
  const tabela = useRef(null);

  const linhas = useMemo(
    () =>
      refProdutos
        .map((p) => {
          const k = chaveProduto(p.itemId, p.modelId);
          const q = Number(p.quantidade) || 0;
          const unit = q && p.cmv !== null && p.cmv !== undefined && !p.semLc ? Math.abs(Number(p.cmv)) / q : null;
          return { ...p, k, unit, cen: cenProdutos.get(k) || null };
        })
        .sort((a, b) => (a.semLc === b.semLc ? (Number(b.receita) || 0) - (Number(a.receita) || 0) : a.semLc ? -1 : 1)),
    [refProdutos, cenProdutos],
  );
  const termo = busca.trim().toLowerCase();
  const visiveis = linhas.filter((l) => (!soSemCusto || l.semLc) && (!termo || [l.produto, l.variacao, l.sku, l.itemId, l.modelId].some((t) => String(t || "").toLowerCase().includes(termo))));
  const alterados = Object.entries(rascunho).filter(([, v]) => String(v ?? "").trim() !== "");
  const invalidos = alterados.filter(([, v]) => !(numero(v) > 0)).length;

  const focar = (i) => tabela.current?.querySelector(`input[data-linha="${i}"]`)?.focus();
  const tecla = (e, i) => {
    if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      focar(i + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focar(i - 1);
    }
  };
  const colar = (e, i) => {
    const vals = (e.clipboardData?.getData("text") ?? "").replace(/\r/g, "").split("\n").map((v) => v.split("\t")[0].trim());
    while (vals.length && vals[vals.length - 1] === "") vals.pop();
    if (vals.length < 2) return;
    e.preventDefault();
    setRascunho((r) => {
      const n = { ...r };
      visiveis.slice(i, i + vals.length).forEach((l, j) => {
        if (vals[j] !== "") n[l.k] = vals[j];
      });
      return n;
    });
  };
  const aplicarLote = () => {
    const v = numero(lote.valor);
    if (!Number.isFinite(v)) return;
    setRascunho((r) => {
      const n = { ...r };
      for (const l of linhas) {
        if (!sel.has(l.k)) continue;
        if (lote.modo === "valor") n[l.k] = texto(v);
        else if (l.unit) n[l.k] = texto(l.unit * (1 + v / 100));
      }
      return n;
    });
  };
  const todasSel = visiveis.length > 0 && visiveis.every((l) => sel.has(l.k));

  return (
    <VFDrawer
      title="Produtos e custos do cenário"
      subtitle={`${linhas.length} produto(s) vendidos · os custos daqui valem só para a simulação; a base oficial não muda`}
      size="lg"
      className="vf-fin-modal vf-fin-sim-modal"
      onClose={onClose}
      footer={
        <div className="vf-fin-sim-modal__rodape">
          <span className="vf-field__hint">
            {alterados.length} custo(s) no cenário{invalidos ? ` · ${invalidos} inválido(s)` : ""}
          </span>
          <VFButton variant="ghost" onClick={() => setRascunho({})} disabled={!alterados.length}>
            Limpar custos do cenário
          </VFButton>
          <VFButton
            variant="primary"
            disabled={invalidos > 0}
            onClick={() => {
              sim.setCustos(Object.fromEntries(alterados));
              onClose();
            }}
          >
            Aplicar ao cenário
          </VFButton>
        </div>
      }
    >
      <div className="vf-fin-composicao__ferramentas">
        <input type="search" className="vf-input vf-search" placeholder="Produto, SKU, item ou variação" aria-label="Buscar produto" value={busca} onChange={(e) => setBusca(e.target.value)} />
        <label className="vf-fin-sim-modal__filtro">
          <input type="checkbox" checked={soSemCusto} onChange={(e) => setSoSemCusto(e.target.checked)} /> Só sem custo ({linhas.filter((l) => l.semLc).length})
        </label>
        <div className="vf-fin-custos__massa" role="group" aria-label="Alterar os selecionados">
          <span>{sel.size} selecionado(s)</span>
          <select className="vf-select" aria-label="Como alterar" value={lote.modo} onChange={(e) => setLote((m) => ({ ...m, modo: e.target.value }))}>
            <option value="percentual">% sobre o custo da versão</option>
            <option value="valor">Custo (R$)</option>
          </select>
          <input className="vf-input" inputMode="decimal" aria-label="Valor do lote" placeholder={lote.modo === "valor" ? "ex.: 45,90" : "ex.: 10 ou -5"} value={lote.valor} onChange={(e) => setLote((m) => ({ ...m, valor: e.target.value }))} />
          <VFButton size="sm" disabled={!sel.size || !String(lote.valor).trim()} onClick={aplicarLote}>
            Preencher selecionados
          </VFButton>
        </div>
      </div>
      <div className="vf-table-wrap">
        <table className="vf-table vf-table--compact" ref={tabela} data-testid="tabela-produtos-simulacao">
          <thead>
            <tr>
              <th scope="col">
                <input
                  type="checkbox"
                  aria-label="Selecionar os produtos visíveis"
                  checked={todasSel}
                  onChange={() =>
                    setSel((s) => {
                      const n = new Set(s);
                      for (const l of visiveis) todasSel ? n.delete(l.k) : n.add(l.k);
                      return n;
                    })
                  }
                />
              </th>
              <th scope="col">Produto · variação · SKU</th>
              <th scope="col" className="vf-num">Qtd</th>
              <th scope="col" className="vf-num">Receita</th>
              <th scope="col" className="vf-num">Custo un. (versão)</th>
              <th scope="col" className="vf-num">Custo un. (cenário)</th>
              <th scope="col" className="vf-num">LC original</th>
              <th scope="col" className="vf-num">LC simulado</th>
            </tr>
          </thead>
          <tbody>
            {visiveis.map((l, i) => {
              const v = rascunho[l.k] ?? "";
              const alterado = String(v).trim() !== "";
              const lcSim = alterado && sim.form.custos?.[l.k] === v ? l.cen?.lc : null;
              return (
                <tr key={l.k} className={alterado ? "is-alterado" : undefined}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Selecionar ${l.produto || l.itemId}`}
                      checked={sel.has(l.k)}
                      onChange={() =>
                        setSel((s) => {
                          const n = new Set(s);
                          n.has(l.k) ? n.delete(l.k) : n.add(l.k);
                          return n;
                        })
                      }
                    />
                  </td>
                  <td>
                    <span className="vf-fin-composicao__produto">{l.produto || "—"}</span>
                    <span className="vf-fin-versoes__meta vf-mono">
                      {[l.variacao, l.sku, l.itemId, l.modelId].filter(Boolean).join(" · ")}
                    </span>
                  </td>
                  <td className="vf-num">{l.quantidade}</td>
                  <td className="vf-num">{brl(l.receita)}</td>
                  <td className="vf-num">{l.unit ? brl(l.unit) : <span className="vf-status is-danger">sem custo</span>}</td>
                  <td className="vf-num">
                    <input
                      className="vf-input vf-fin-custos__novo"
                      inputMode="decimal"
                      data-linha={i}
                      aria-label={`Custo no cenário de ${l.produto || l.itemId}`}
                      aria-invalid={alterado && !(numero(v) > 0) ? "true" : undefined}
                      placeholder={l.unit ? texto(l.unit) : "—"}
                      value={v}
                      onKeyDown={(e) => tecla(e, i)}
                      onPaste={(e) => colar(e, i)}
                      onChange={(e) => setRascunho((r) => ({ ...r, [l.k]: e.target.value }))}
                    />
                  </td>
                  <td className="vf-num">{l.semLc ? "—" : brl(l.lc)}</td>
                  <td className="vf-num">{lcSim !== null && lcSim !== undefined ? brl(lcSim) : alterado ? <span className="vf-field__hint">ao aplicar</span> : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </VFDrawer>
  );
}
