// frontend-react/src/components/financeiro/mesa/PrecosShopee.jsx
//
// Simulação de preços em massa (E5). SÓ SIMULA: nenhum preço é alterado na
// Shopee. Sobre uma versão salva: o servidor projeta, com o mesmo volume, o
// LC e a MC de cada produto/variação com o preço novo (premissas na tela) e
// compara com o realizado. Regras: % ou R$ sobre o preço, preço fixo, MC
// alvo — para os selecionados — e preço individual por linha. "Validar nos
// meses salvos" mostra quanto a taxa efetiva da Shopee variou por produto.
// Cenários de preço ficam no PostgreSQL (tipo "precos"), ligados à versão.

import { useCallback, useEffect, useMemo, useState } from "react";
import { VFDrawer } from "../../ui/VFDrawer/index.js";
import { VFButton } from "../../ui/VFButton/index.js";
import { VFBanner } from "../../ui/VFBanner/index.js";
import { formatarValor } from "../shared/ValorFinanceiro.jsx";
import { formatarDataHora } from "../../../utils/dates.js";
import {
  simularPrecosShopeeApi,
  validarPrecosShopeeApi,
  salvarCenarioShopeeApi,
  listarCenariosShopeeApi,
  abrirCenarioShopeeApi,
  atualizarCenarioShopeeApi,
} from "../../../services/fechamentoShopeeApi.js";

const fmt = (v, tipo = "moeda") => (v === null || v === undefined ? "—" : formatarValor(Number(v), tipo));
const quem = (p) => (p && (p.nome || (p.id != null ? `usuário #${p.id}` : null))) || "—";
const POR_PAGINA = 30;
const TIPOS = [
  { id: "percentual", rotulo: "% sobre o preço", ph: "ex.: 5 ou -3" },
  { id: "valor", rotulo: "R$ por unidade (±)", ph: "ex.: 2,50 ou -1" },
  { id: "preco", rotulo: "Preço fixo (R$)", ph: "ex.: 89,90" },
  { id: "margem", rotulo: "MC alvo (%)", ph: "ex.: 25" },
];
const ROTULO_TIPO = Object.fromEntries(TIPOS.map((t) => [t.id, t.rotulo]));

// Regras em massa + preços individuais (por último: vencem) → parâmetros.
export function parametrosDePrecos(regras, individuais) {
  const ind = Object.entries(individuais || {})
    .filter(([, v]) => String(v ?? "").trim() !== "")
    .map(([k, v]) => ({ tipo: "preco", valor: String(v).trim(), itens: [k] }));
  return { regras: [...(regras || []), ...ind] };
}

export function PainelPrecosShopee({ clienteSlug, clienteContaId, periodo, calculoId, versaoRotulo = null, onClose }) {
  const [regras, setRegras] = useState([]);
  const [individuais, setIndividuais] = useState({});
  const [sim, setSim] = useState({ estado: "carregando", dados: null, erro: null, chave: null });
  const [selecionados, setSelecionados] = useState(() => new Set());
  const [nova, setNova] = useState({ tipo: "percentual", valor: "" });
  const [busca, setBusca] = useState("");
  const [pagina, setPagina] = useState(0);
  const [validacao, setValidacao] = useState({ estado: "idle", dados: null, erro: null });
  const [nome, setNome] = useState("");
  const [gravacao, setGravacao] = useState({ estado: "idle", erro: null });
  const [cenarios, setCenarios] = useState({ lista: [], erro: null });
  const [rodadaLista, setRodadaLista] = useState(0);
  const [aberto, setAberto] = useState(null);

  const parametros = useMemo(() => parametrosDePrecos(regras, individuais), [regras, individuais]);
  const chaveAtual = JSON.stringify(parametros);
  const desatualizado = sim.chave !== chaveAtual;

  const simular = useCallback(
    async (params) => {
      setSim((s) => ({ ...s, estado: "carregando", erro: null }));
      try {
        const dados = await simularPrecosShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId, parametros: params });
        setSim({ estado: "ok", dados, erro: null, chave: JSON.stringify(params) });
      } catch (err) {
        setSim((s) => ({ ...s, estado: "erro", erro: err }));
      }
    },
    [clienteSlug, clienteContaId, periodo, calculoId]
  );

  useEffect(() => {
    setRegras([]);
    setIndividuais({});
    setAberto(null);
    simular({ regras: [] });
  }, [simular]);

  useEffect(() => {
    let vivo = true;
    listarCenariosShopeeApi({ clienteSlug, clienteContaId, periodo, tipo: "precos" })
      .then((r) => vivo && setCenarios({ lista: r.cenarios || [], erro: null }))
      .catch((err) => vivo && setCenarios({ lista: [], erro: err }));
    return () => {
      vivo = false;
    };
  }, [clienteSlug, clienteContaId, periodo, rodadaLista]);

  const dados = sim.dados;
  const produtos = useMemo(() => dados?.produtos || [], [dados]);
  const filtrados = useMemo(() => {
    const q = busca.trim().toLowerCase();
    return q ? produtos.filter((p) => `${p.produto || ""} ${p.variacao || ""} ${p.sku || ""} ${p.itemId} ${p.modelId}`.toLowerCase().includes(q)) : produtos;
  }, [produtos, busca]);
  const paginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const visiveis = filtrados.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA);
  const tot = dados?.totais;
  const temAlteracao = parametros.regras.length > 0;

  const adicionarRegra = () => {
    if (!selecionados.size || String(nova.valor).trim() === "") return;
    setRegras((r) => [...r, { tipo: nova.tipo, valor: String(nova.valor).trim(), itens: [...selecionados].sort() }]);
    setNova((n) => ({ ...n, valor: "" }));
    setSelecionados(new Set()); // a próxima alteração começa de uma seleção nova
  };

  const validar = async () => {
    setValidacao({ estado: "carregando", dados: null, erro: null });
    try {
      setValidacao({ estado: "ok", dados: await validarPrecosShopeeApi({ clienteSlug, clienteContaId, periodo }), erro: null });
    } catch (err) {
      setValidacao({ estado: "erro", dados: null, erro: err });
    }
  };

  const salvar = async () => {
    setGravacao({ estado: "salvando", erro: null });
    try {
      const r = await salvarCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId, tipo: "precos", parametros: JSON.parse(sim.chave), nome, resultadoSha256: dados.resultadoSha256 });
      setGravacao({ estado: "salvo", erro: null });
      setAberto(r.cenario);
      setNome("");
      setRodadaLista((n) => n + 1);
    } catch (err) {
      setGravacao({ estado: "erro", erro: err });
    }
  };

  const abrir = async (c) => {
    setSim((s) => ({ ...s, estado: "carregando", erro: null }));
    try {
      const d = await abrirCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, cenarioId: c.id });
      // Regras gravadas voltam como estão (individuais inclusive, como regras de preço).
      setRegras(d.salvo?.parametros?.regras || []);
      setIndividuais({});
      setAberto(d.salvo || c);
      setSim({ estado: "ok", dados: d, erro: null, chave: JSON.stringify({ regras: d.salvo?.parametros?.regras || [] }) });
    } catch (err) {
      setSim((s) => ({ ...s, estado: "erro", erro: err }));
    }
  };

  const conf = (k) => validacao.dados?.produtos?.[k] || null;

  return (
    <VFDrawer
      title="Simular preços"
      subtitle={`${versaoRotulo || `versão #${calculoId}`} · realizado × projetado com o mesmo volume · nenhum preço é alterado na Shopee`}
      size="lg"
      className="vf-fin-composicao vf-fin-simulador vf-fin-precos vf-fin-sv3-drawer--largo"
      onClose={onClose}
    >
      <div data-testid="painel-precos-shopee">
        <VFBanner tone="info" role="note" title="Somente simulação">
          Os preços dos anúncios não mudam. A projeção usa a taxa efetiva que a Shopee descontou de cada produto nesta versão — não é regra
          universal: use “Validar nos meses salvos” para ver quanto ela variou.
        </VFBanner>
        {aberto ? (
          <p className="vf-field__hint" role="status">
            Cenário aberto: <strong>{aberto.nome}</strong> · {quem(aberto.criadoPor)} · {formatarDataHora(aberto.criadoEm)}
            {dados && dados.integro === false ? " · atenção: o recálculo não confere com o gravado" : ""}
          </p>
        ) : null}
        {sim.erro ? (
          <VFBanner tone="danger" role="alert" title="Não foi possível simular">
            {sim.erro.message || "erro"}
          </VFBanner>
        ) : null}

        {tot ? (
          <section aria-label="Impacto estimado" className={desatualizado ? "is-desatualizado" : undefined}>
            <div className="vf-table-wrap">
              <table className="vf-table vf-table--compact" data-testid="tabela-impacto-precos">
                <thead>
                  <tr>
                    <th scope="col">Produtos com custo ({tot.produtosProjetaveis})</th>
                    <th scope="col" className="vf-num">Realizado</th>
                    <th scope="col" className="vf-num">Projetado</th>
                    <th scope="col" className="vf-num">Impacto</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Receita após cupons</th>
                    <td className="vf-num">{fmt(tot.realizado.receitaAposCupons)}</td>
                    <td className="vf-num">{fmt(tot.projetado.receitaAposCupons)}</td>
                    <td className="vf-num">{fmt(tot.impactoReceita)}</td>
                  </tr>
                  <tr className="is-destaque" data-linha="lc">
                    <th scope="row">Lucro de contribuição</th>
                    <td className="vf-num">{fmt(tot.realizado.lc)}</td>
                    <td className="vf-num">{fmt(tot.projetado.lc)}</td>
                    <td className={`vf-num${tot.impactoLc > 0 ? " is-positivo" : tot.impactoLc < 0 ? " is-negativo" : ""}`}>{fmt(tot.impactoLc)}</td>
                  </tr>
                  <tr>
                    <th scope="row">Margem de contribuição</th>
                    <td className="vf-num">{fmt(tot.realizado.mc, "fracao")}</td>
                    <td className="vf-num">{fmt(tot.projetado.mc, "fracao")}</td>
                    <td className="vf-num">—</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="vf-field__hint">
              {tot.produtosAlterados} produto(s) com preço simulado{tot.produtosSemCusto ? ` · ${tot.produtosSemCusto} sem custo ficam fora (sem LC não há margem)` : ""}.
            </p>
            {dados.avisos?.length ? (
              <ul className="vf-fin-simulador__premissas" aria-label="Avisos">
                {dados.avisos.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            ) : null}
            <details>
              <summary className="vf-field__hint">Premissas da projeção</summary>
              <ul className="vf-fin-simulador__premissas" aria-label="Premissas">
                {(dados.premissas || []).map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </details>
          </section>
        ) : sim.estado === "carregando" ? (
          <p className="vf-field__hint">Carregando os produtos da versão…</p>
        ) : null}

        <section aria-label="Alterações de preço">
          <div className="vf-fin-sv3-regra">
          <div className="vf-fin-custos__massa" role="group" aria-label="Alterar os selecionados">
            <span className="vf-field__hint">{selecionados.size} selecionado(s)</span>
            <select className="vf-select" value={nova.tipo} onChange={(e) => setNova({ tipo: e.target.value, valor: "" })} aria-label="Tipo de alteração">
              {TIPOS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.rotulo}
                </option>
              ))}
            </select>
            <input
              className="vf-input"
              inputMode="decimal"
              value={nova.valor}
              placeholder={TIPOS.find((t) => t.id === nova.tipo)?.ph}
              onChange={(e) => setNova((n) => ({ ...n, valor: e.target.value }))}
              aria-label="Valor da alteração"
            />
            <VFButton size="sm" variant="ghost" disabled={!selecionados.size || String(nova.valor).trim() === ""} onClick={adicionarRegra}>
              Aplicar aos selecionados
            </VFButton>
          </div>
          <div className="vf-fin-custos__acoes">
            <VFButton variant="ghost" onClick={validar} disabled={validacao.estado === "carregando"}>
              {validacao.estado === "carregando" ? "Validando…" : "Validar nos meses salvos"}
            </VFButton>
            <VFButton
              variant="ghost"
              onClick={() => {
                setRegras([]);
                setIndividuais({});
                setAberto(null);
                simular({ regras: [] });
              }}
            >
              Limpar
            </VFButton>
            <VFButton variant="primary" onClick={() => simular(parametros)} disabled={sim.estado === "carregando" || !desatualizado}>
              {sim.estado === "carregando" ? "Simulando…" : "Simular"}
            </VFButton>
          </div>
          </div>
          {regras.length ? (
            <ol className="vf-fin-simulador__premissas" aria-label="Alterações">
              {regras.map((r, i) => (
                <li key={`${i}-${r.tipo}`}>
                  {ROTULO_TIPO[r.tipo]}: {r.valor} em {r.itens.length} produto(s){" "}
                  <button type="button" className="vf-link" onClick={() => setRegras((l) => l.filter((_, j) => j !== i))} aria-label={`Remover alteração ${i + 1}`}>
                    remover
                  </button>
                </li>
              ))}
            </ol>
          ) : null}
          {validacao.erro ? <span className="vf-status is-danger" role="alert">{validacao.erro.message}</span> : null}
          {validacao.dados ? (
            <p className="vf-field__hint">
              Taxa efetiva conferida em {validacao.dados.competencias.length} competência(s) salva(s): {validacao.dados.competencias.map((c) => c.competencia).join(", ")}.
              Confiança alta = variou até 2 p.p.; média até 5 p.p.; baixa acima disso.
            </p>
          ) : null}
        </section>


        <section aria-label="Produtos">
          <input
            type="search"
            className="vf-input vf-search vf-fin-mesa-produtos__busca"
            placeholder="Buscar produto, variação, SKU ou ID"
            value={busca}
            onChange={(e) => {
              setBusca(e.target.value);
              setPagina(0);
            }}
            aria-label="Buscar produto nos preços"
          />
          <div className="vf-table-wrap">
            <table className="vf-table vf-table--compact" data-testid="tabela-precos">
              <thead>
                <tr>
                  <th scope="col">
                    <input
                      type="checkbox"
                      aria-label="Selecionar todos os filtrados com custo"
                      checked={filtrados.some((p) => p.projetavel) && filtrados.filter((p) => p.projetavel).every((p) => selecionados.has(p.chave))}
                      onChange={(e) => setSelecionados(e.target.checked ? new Set(filtrados.filter((p) => p.projetavel).map((p) => p.chave)) : new Set())}
                    />
                  </th>
                  <th scope="col">Produto</th>
                  <th scope="col" className="vf-num">Qtd</th>
                  <th scope="col" className="vf-num">Preço realizado</th>
                  <th scope="col" className="vf-num">Custo un.</th>
                  <th scope="col" className="vf-num">Taxa Shopee</th>
                  <th scope="col" className="vf-num">MC realizada</th>
                  <th scope="col" className="vf-num">Preço simulado</th>
                  <th scope="col" className="vf-num">MC projetada</th>
                  <th scope="col" className="vf-num">Δ LC</th>
                  <th scope="col">Confiança</th>
                </tr>
              </thead>
              <tbody>
                {visiveis.map((p) => {
                  const c = conf(p.chave);
                  return (
                    <tr key={p.chave} className={p.projetado ? "is-alterado" : undefined} data-chave={p.chave}>
                      <td>
                        <input
                          type="checkbox"
                          disabled={!p.projetavel}
                          aria-label={`Selecionar ${p.produto || p.itemId}`}
                          checked={selecionados.has(p.chave)}
                          onChange={(e) =>
                            setSelecionados((s) => {
                              const n = new Set(s);
                              if (e.target.checked) n.add(p.chave);
                              else n.delete(p.chave);
                              return n;
                            })
                          }
                        />
                      </td>
                      <td>
                        <span className="vf-fin-composicao__produto">{p.produto || "—"}</span>
                        <span className="vf-fin-versoes__meta vf-mono">
                          {p.variacao ? `${p.variacao} · ` : ""}Item {p.itemId}
                          {p.modelId ? ` · Model ${p.modelId}` : ""}
                        </span>
                      </td>
                      <td className="vf-num">{p.quantidade}</td>
                      <td className="vf-num">{fmt(p.realizado.preco)}</td>
                      <td className="vf-num">{p.projetavel ? fmt(p.custoUnitario) : <span className="vf-status is-danger">{p.motivo}</span>}</td>
                      <td className="vf-num">{fmt(p.taxaEfetiva, "fracao")}</td>
                      <td className="vf-num">{fmt(p.realizado.mc, "fracao")}</td>
                      <td className="vf-num">
                        {p.projetavel ? (
                          <input
                            className="vf-input vf-fin-custos__novo"
                            inputMode="decimal"
                            value={individuais[p.chave] || ""}
                            placeholder={p.projetado ? String(p.projetado.preco).replace(".", ",") : "—"}
                            onChange={(e) => setIndividuais((m) => ({ ...m, [p.chave]: e.target.value }))}
                            aria-label={`Preço simulado de ${p.produto || p.itemId}${p.variacao ? ` (${p.variacao})` : ""}`}
                          />
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="vf-num">{p.projetado ? fmt(p.projetado.mc, "fracao") : "—"}</td>
                      <td className={`vf-num${p.impactoLc > 0 ? " is-positivo" : p.impactoLc < 0 ? " is-negativo" : ""}`}>{p.impactoLc === null ? "—" : fmt(p.impactoLc)}</td>
                      <td>
                        {c ? (
                          <span className={`vf-status ${c.confianca === "alta" ? "is-success" : c.confianca === "baixa" ? "is-danger" : "is-warning"}`} title={c.meses.map((m) => `${m.competencia}: ${(m.taxaEfetiva * 100).toFixed(1)}%`).join(" · ")}>
                            {c.confianca}
                          </span>
                        ) : (
                          "—"
                        )}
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
                Página {pagina + 1} de {paginas} · {filtrados.length} produto(s)
              </span>
              <VFButton size="sm" variant="ghost" disabled={pagina === 0} onClick={() => setPagina((n) => n - 1)}>
                Anterior
              </VFButton>
              <VFButton size="sm" variant="ghost" disabled={pagina + 1 >= paginas} onClick={() => setPagina((n) => n + 1)}>
                Próxima
              </VFButton>
            </div>
          ) : null}
        </section>

        <section aria-label="Cenários de preço">
          <div className="vf-fin-simulador__salvar">
            <input className="vf-input" value={nome} maxLength={120} onChange={(e) => setNome(e.target.value)} placeholder="Nome do cenário de preço" aria-label="Nome do cenário de preço" />
            <VFButton onClick={salvar} disabled={!temAlteracao || desatualizado || !nome.trim() || gravacao.estado === "salvando" || sim.estado !== "ok"}>
              {gravacao.estado === "salvando" ? "Salvando…" : "Salvar cenário de preço"}
            </VFButton>
            {gravacao.estado === "salvo" ? <span className="vf-status is-success" role="status">Cenário salvo.</span> : null}
            {gravacao.erro ? <span className="vf-status is-danger" role="alert">{gravacao.erro.message}</span> : null}
          </div>
          {cenarios.erro ? <span className="vf-status is-danger" role="alert">{cenarios.erro.message}</span> : null}
          {cenarios.lista.length ? (
            <ul className="vf-fin-precos__cenarios" data-testid="lista-cenarios-precos">
              {cenarios.lista.map((c) => (
                <li key={c.id}>
                  <strong>{c.nome}</strong>{" "}
                  <span className="vf-fin-versoes__meta">
                    {quem(c.criadoPor)} · {formatarDataHora(c.criadoEm)} · impacto LC {fmt(c.resumo?.impactoLc)}
                  </span>{" "}
                  <VFButton size="sm" variant="ghost" onClick={() => abrir(c)}>
                    Abrir
                  </VFButton>
                  <VFButton
                    size="sm"
                    variant="ghost"
                    onClick={() => atualizarCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, cenarioId: c.id, arquivado: true }).then(() => setRodadaLista((n) => n + 1)).catch((err) => setCenarios((s) => ({ ...s, erro: err })))}
                  >
                    Arquivar
                  </VFButton>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      </div>
    </VFDrawer>
  );
}
