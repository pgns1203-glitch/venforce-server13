// frontend-react/src/components/financeiro/mesa/SimuladorShopee.jsx
//
// Simulador de cenários do fechamento Shopee (E3 + E6). Sobre uma VERSÃO
// SALVA: o servidor recalcula com o MESMO motor, as vendas e a base
// congeladas da versão — a tela nunca recalcula. Simular não altera o
// fechamento oficial, a base de custos (correção oficial = "Custos") nem a
// Shopee. Cenários salvos ficam no PostgreSQL ligados à versão (só os
// parâmetros; nenhum pedido ou extração duplicado): reabrir, renomear,
// arquivar/recuperar e comparar.

import { useCallback, useEffect, useMemo, useState } from "react";
import { VFDrawer } from "../../ui/VFDrawer/index.js";
import { VFButton } from "../../ui/VFButton/index.js";
import { VFBanner } from "../../ui/VFBanner/index.js";
import { formatarValor } from "../shared/ValorFinanceiro.jsx";
import { formatarDataHora } from "../../../utils/dates.js";
import {
  simularCenarioShopeeApi,
  salvarCenarioShopeeApi,
  listarCenariosShopeeApi,
  abrirCenarioShopeeApi,
  atualizarCenarioShopeeApi,
} from "../../../services/fechamentoShopeeApi.js";
import {
  FORM_VAZIO,
  LINHAS_RESUMO,
  chaveProduto,
  delta,
  formDosParametros,
  mesmosParametros,
  parametrosDoForm,
} from "../../../utils/financeiro/simuladorShopee.js";

const fmt = (v, tipo) => (v === null || v === undefined ? "—" : formatarValor(Number(v), tipo));
const quem = (p) => (p && (p.nome || (p.id != null ? `usuário #${p.id}` : null))) || "—";
const POR_PAGINA = 30;
const MAX_COMPARAR = 4;

function valorResumo(resumo, k) {
  if (!resumo) return null;
  if (k === "resultadoFinal" && resumo.resultadoFinal === null) return null;
  return resumo[k] ?? null;
}

function textoFinal(resumo) {
  if (!resumo) return "—";
  if (resumo.resultadoFinal === null || resumo.resultadoFinal === undefined) return "pendente";
  return fmt(resumo.resultadoFinal, "moeda");
}

export function PainelSimuladorShopee({ clienteSlug, clienteContaId, periodo, calculoId, versaoRotulo = null, onClose }) {
  const [form, setForm] = useState(FORM_VAZIO);
  const [sim, setSim] = useState({ estado: "carregando", dados: null, erro: null, parametros: {} });
  const [aberto, setAberto] = useState(null); // cenário salvo aberto (registro)
  const [cenarios, setCenarios] = useState({ carregando: true, lista: [], erro: null });
  const [verArquivados, setVerArquivados] = useState(false);
  const [rodadaLista, setRodadaLista] = useState(0);
  const [nome, setNome] = useState("");
  const [gravacao, setGravacao] = useState({ estado: "idle", erro: null });
  const [comparar, setComparar] = useState(() => new Set());
  const [busca, setBusca] = useState("");
  const [pagina, setPagina] = useState(0);
  const [selecionados, setSelecionados] = useState(() => new Set());
  const [massaPct, setMassaPct] = useState("");
  const [renomeando, setRenomeando] = useState(null); // { id, nome }

  const ctx = { clienteSlug, clienteContaId, periodo };

  const rodar = useCallback(
    async (parametros, { cenarioId = null } = {}) => {
      setSim((s) => ({ ...s, estado: "carregando", erro: null }));
      try {
        const dados = cenarioId
          ? await abrirCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, cenarioId })
          : await simularCenarioShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId, parametros });
        if (cenarioId) {
          const f = formDosParametros(dados.salvo?.parametros);
          setForm(f);
          setAberto(dados.salvo || null);
          setSim({ estado: "ok", dados, erro: null, parametros: parametrosDoForm(f) });
        } else {
          setSim({ estado: "ok", dados, erro: null, parametros });
        }
      } catch (err) {
        setSim((s) => ({ ...s, estado: "erro", erro: err }));
      }
    },
    [clienteSlug, clienteContaId, periodo, calculoId]
  );

  useEffect(() => {
    setForm(FORM_VAZIO);
    setAberto(null);
    rodar({});
  }, [rodar]);

  useEffect(() => {
    let vivo = true;
    setCenarios((c) => ({ ...c, carregando: true, erro: null }));
    listarCenariosShopeeApi({ clienteSlug, clienteContaId, periodo, arquivados: verArquivados, tipo: "fechamento" })
      .then((r) => vivo && setCenarios({ carregando: false, lista: r.cenarios || [], erro: null }))
      .catch((err) => vivo && setCenarios({ carregando: false, lista: [], erro: err }));
    return () => {
      vivo = false;
    };
  }, [clienteSlug, clienteContaId, periodo, verArquivados, rodadaLista]);

  const parametrosAtuais = useMemo(() => parametrosDoForm(form), [form]);
  const desatualizado = !mesmosParametros(parametrosAtuais, sim.parametros);
  const temSimulacao = Object.keys(parametrosAtuais).length > 0;
  const dados = sim.dados;
  const ref = dados?.referencia?.resumo || null;
  const cen = dados?.cenario?.resumo || null;
  const produtos = dados?.referencia?.produtos || [];

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const setCusto = (k, v) => setForm((f) => ({ ...f, custos: { ...f.custos, [k]: v } }));

  const filtrados = useMemo(() => {
    const q = busca.trim().toLowerCase();
    const lista = produtos.map((p) => ({ ...p, chave: chaveProduto(p.itemId, p.modelId), custoUnit: !p.semLc && p.quantidade ? p.cmv / p.quantidade : null }));
    return q ? lista.filter((p) => `${p.produto || ""} ${p.variacao || ""} ${p.sku || ""} ${p.itemId} ${p.modelId}`.toLowerCase().includes(q)) : lista;
  }, [produtos, busca]);
  const paginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const visiveis = filtrados.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA);
  const nSimulados = Object.values(form.custos).filter((v) => String(v).trim() !== "").length;

  const aplicarMassa = () => {
    const n = Number(String(massaPct).replace(",", "."));
    if (!Number.isFinite(n)) return;
    setForm((f) => {
      const custos = { ...f.custos };
      for (const p of filtrados) {
        if (!selecionados.has(p.chave) || p.custoUnit === null) continue;
        custos[p.chave] = String(Math.round(p.custoUnit * (1 + n / 100) * 100) / 100).replace(".", ",");
      }
      return { ...f, custos };
    });
  };

  const salvar = async () => {
    setGravacao({ estado: "salvando", erro: null });
    try {
      const r = await salvarCenarioShopeeApi({ ...ctx, calculoId, parametros: sim.parametros, nome, resultadoSha256: dados.resultadoSha256 });
      setGravacao({ estado: "salvo", erro: null });
      setAberto(r.cenario);
      setNome("");
      setRodadaLista((n) => n + 1);
    } catch (err) {
      setGravacao({ estado: "erro", erro: err });
    }
  };

  const atualizar = async (c, mudancas) => {
    try {
      await atualizarCenarioShopeeApi({ ...ctx, cenarioId: c.id, ...mudancas });
      setRenomeando(null);
      setRodadaLista((n) => n + 1);
    } catch (err) {
      setCenarios((s) => ({ ...s, erro: err }));
    }
  };

  const restaurar = () => {
    setForm(FORM_VAZIO);
    setAberto(null);
    setSelecionados(new Set());
    rodar({});
  };

  const listaComparar = cenarios.lista.filter((c) => comparar.has(c.id));
  const pontosDePartida = cenarios.lista.filter((c) => !c.arquivado).slice(0, 6);
  const deltaFinal = ref && cen && ref.resultadoFinal !== null && cen.resultadoFinal !== null ? delta(ref.resultadoFinal, cen.resultadoFinal) : null;

  return (
    <VFDrawer
      title="Simular cenário"
      subtitle={`${versaoRotulo || `versão #${calculoId}`} · vendas e base congeladas da versão · nada é gravado na versão, na base ou na Shopee`}
      size="lg"
      className="vf-fin-composicao vf-fin-simulador vf-fin-sv3-drawer--largo"
      onClose={onClose}
    >
      <div data-testid="painel-simulador-shopee" className="vf-fin-sv3-sim">
        <div className="vf-fin-sv3-sim__premissas">
        <p className="vf-field__hint">
          O servidor recalcula com o mesmo motor do fechamento, na metodologia vigente. Campo vazio = mantém o valor da versão
          (nunca vira zero). Para corrigir um custo de verdade, use <strong>Custos</strong> (base oficial).
        </p>

        {aberto ? (
          <VFBanner tone="info" role="status" title={`Cenário aberto: ${aberto.nome}`}>
            Salvo por {quem(aberto.criadoPor)} em {formatarDataHora(aberto.criadoEm)}
            {aberto.calculoId !== calculoId ? ` · da versão #${aberto.calculoId} (simulações novas usam a versão aberta)` : ""}.
            {dados && dados.integro === false ? " Atenção: o recálculo não confere com o resultado gravado (o simulador mudou desde então)." : ""}
          </VFBanner>
        ) : null}
        {sim.erro ? (
          <VFBanner tone="danger" role="alert" title="Não foi possível simular">
            {sim.erro.message || "erro"}
          </VFBanner>
        ) : null}

        <section className="vf-fin-simulador__campos" aria-label="Valores simulados">
          <label className="vf-field">
            <span className="vf-field__label">Ads (R$)</span>
            <input className="vf-input" inputMode="decimal" value={form.ads} onChange={set("ads")} placeholder={ref?.ads != null ? `versão: ${fmt(ref.ads, "moeda")}` : "não informado"} aria-label="Ads simulado" />
          </label>
          <label className="vf-field">
            <span className="vf-field__label">FULL (R$)</span>
            <input className="vf-input" inputMode="decimal" value={form.fullCost} onChange={set("fullCost")} placeholder={ref?.fullCost != null ? `versão: ${fmt(ref.fullCost, "moeda")}` : "não informado"} aria-label="FULL simulado" />
          </label>
          <label className="vf-field">
            <span className="vf-field__label">Despesas adicionais (R$)</span>
            <input className="vf-input" inputMode="decimal" value={form.despesasAdicionais} onChange={set("despesasAdicionais")} placeholder="nenhuma" aria-label="Despesas adicionais simuladas" />
          </label>
          <label className="vf-field">
            <span className="vf-field__label">Imposto</span>
            <span className="vf-fin-simulador__inline">
              <select className="vf-select" value={form.aliquotaModo} onChange={set("aliquotaModo")} aria-label="Modo do imposto">
                <option value="base">da base (por SKU)</option>
                <option value="unica">alíquota única</option>
              </select>
              {form.aliquotaModo === "unica" ? (
                <input className="vf-input" inputMode="decimal" value={form.aliquotaImposto} onChange={set("aliquotaImposto")} placeholder="%" aria-label="Alíquota única (%)" />
              ) : null}
            </span>
          </label>
          <label className="vf-field">
            <span className="vf-field__label">Custos — ajuste geral (%)</span>
            <input className="vf-input" inputMode="decimal" value={form.custoEmMassaPercent} onChange={set("custoEmMassaPercent")} placeholder="0" aria-label="Ajuste geral de custos (%)" />
          </label>
        </section>

        <div className="vf-fin-custos__acoes">
          {nSimulados ? <span className="vf-field__hint">{nSimulados} custo(s) individual(is) simulado(s)</span> : null}
          <VFButton variant="ghost" onClick={restaurar} disabled={sim.estado === "carregando"}>
            Restaurar originais
          </VFButton>
          <VFButton variant="primary" onClick={() => rodar(parametrosAtuais)} disabled={sim.estado === "carregando" || !desatualizado} aria-busy={sim.estado === "carregando" ? "true" : undefined}>
            {sim.estado === "carregando" ? "Simulando…" : "Simular"}
          </VFButton>
        </div>

        {pontosDePartida.length ? (
          <div className="vf-fin-sv3-sim__partida" role="group" aria-label="Partir de um cenário salvo">
            <span className="vf-field__hint">Partir de um cenário salvo:</span>
            {pontosDePartida.map((c) => (
              <VFButton key={c.id} size="sm" variant="secondary" aria-pressed={aberto?.id === c.id} onClick={() => rodar(null, { cenarioId: c.id })}>
                {c.nome}
              </VFButton>
            ))}
          </div>
        ) : null}


        <section aria-label="Custos por produto">
          <h4 className="vf-fin-composicao__secao">Custos por produto (simulação)</h4>
          <div className="vf-fin-composicao__ferramentas">
            <input
              type="search"
              className="vf-input vf-search vf-fin-mesa-produtos__busca"
              placeholder="Buscar produto, variação, SKU ou ID"
              value={busca}
              onChange={(e) => {
                setBusca(e.target.value);
                setPagina(0);
              }}
              aria-label="Buscar produto no simulador"
            />
            <div className="vf-fin-custos__massa" role="group" aria-label="Simular % nos selecionados">
              <span className="vf-field__hint">{selecionados.size} selecionado(s)</span>
              <input className="vf-input" inputMode="decimal" value={massaPct} onChange={(e) => setMassaPct(e.target.value)} placeholder="%" aria-label="Percentual nos selecionados" />
              <VFButton size="sm" variant="ghost" disabled={!selecionados.size || String(massaPct).trim() === ""} onClick={aplicarMassa}>
                Simular % nos selecionados
              </VFButton>
            </div>
          </div>
          <div className="vf-table-wrap">
            <table className="vf-table vf-table--compact" data-testid="tabela-simulador-produtos">
              <thead>
                <tr>
                  <th scope="col">
                    <input
                      type="checkbox"
                      aria-label="Selecionar todos os filtrados"
                      checked={filtrados.length > 0 && filtrados.every((p) => selecionados.has(p.chave))}
                      onChange={(e) => setSelecionados(e.target.checked ? new Set(filtrados.map((p) => p.chave)) : new Set())}
                    />
                  </th>
                  <th scope="col">Produto</th>
                  <th scope="col" className="vf-num">Qtd</th>
                  <th scope="col" className="vf-num">Receita</th>
                  <th scope="col" className="vf-num">Custo na versão</th>
                  <th scope="col" className="vf-num">Custo simulado</th>
                </tr>
              </thead>
              <tbody>
                {visiveis.map((p) => (
                  <tr key={p.chave} className={String(form.custos[p.chave] || "").trim() ? "is-alterado" : undefined}>
                    <td>
                      <input
                        type="checkbox"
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
                    <td className="vf-num">{fmt(p.receita, "moeda")}</td>
                    <td className="vf-num">{p.custoUnit === null ? <span className="vf-status is-danger">sem custo</span> : fmt(p.custoUnit, "moeda")}</td>
                    <td className="vf-num">
                      <input
                        className="vf-input vf-fin-custos__novo"
                        inputMode="decimal"
                        value={form.custos[p.chave] || ""}
                        onChange={(e) => setCusto(p.chave, e.target.value)}
                        placeholder="—"
                        aria-label={`Custo simulado de ${p.produto || p.itemId}${p.variacao ? ` (${p.variacao})` : ""}`}
                      />
                    </td>
                  </tr>
                ))}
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

        <section aria-label="Cenários salvos">
          <h4 className="vf-fin-composicao__secao">Cenários salvos desta competência</h4>
          <label className="vf-field__hint">
            <input type="checkbox" checked={verArquivados} onChange={(e) => setVerArquivados(e.target.checked)} /> mostrar arquivados
          </label>
          {cenarios.erro ? <span className="vf-status is-danger" role="alert">{cenarios.erro.message}</span> : null}
          {cenarios.carregando ? <p className="vf-field__hint">Carregando cenários…</p> : null}
          {!cenarios.carregando && !cenarios.lista.length ? <p className="vf-field__hint">Nenhum cenário salvo ainda.</p> : null}
          {cenarios.lista.length ? (
            <div className="vf-table-wrap">
              <table className="vf-table vf-table--compact" data-testid="tabela-cenarios">
                <thead>
                  <tr>
                    <th scope="col">Comparar</th>
                    <th scope="col">Cenário</th>
                    <th scope="col" className="vf-num">LC</th>
                    <th scope="col" className="vf-num">Resultado final</th>
                    <th scope="col">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {cenarios.lista.map((c) => (
                    <tr key={c.id} className={c.arquivado ? "is-arquivado" : undefined}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Comparar ${c.nome}`}
                          checked={comparar.has(c.id)}
                          disabled={!comparar.has(c.id) && comparar.size >= MAX_COMPARAR}
                          onChange={(e) =>
                            setComparar((s) => {
                              const n = new Set(s);
                              if (e.target.checked) n.add(c.id);
                              else n.delete(c.id);
                              return n;
                            })
                          }
                        />
                      </td>
                      <td>
                        {renomeando?.id === c.id ? (
                          <span className="vf-fin-simulador__inline">
                            <input
                              className="vf-input"
                              value={renomeando.nome}
                              maxLength={120}
                              onChange={(e) => setRenomeando({ id: c.id, nome: e.target.value })}
                              aria-label="Novo nome do cenário"
                            />
                            <VFButton size="sm" disabled={!renomeando.nome.trim()} onClick={() => atualizar(c, { nome: renomeando.nome })}>
                              OK
                            </VFButton>
                          </span>
                        ) : (
                          <span className="vf-fin-composicao__produto">{c.nome}</span>
                        )}
                        <span className="vf-fin-versoes__meta">
                          {quem(c.criadoPor)} · {formatarDataHora(c.criadoEm)}
                          {c.atualizadoEm ? ` · alterado por ${quem(c.atualizadoPor)} ${formatarDataHora(c.atualizadoEm)}` : ""}
                          {c.calculoId !== calculoId ? ` · versão #${c.calculoId}` : ""}
                          {c.arquivado ? " · arquivado" : ""}
                        </span>
                      </td>
                      <td className="vf-num">{fmt(c.resumo?.lc, "moeda")}</td>
                      <td className="vf-num">{textoFinal(c.resumo)}</td>
                      <td>
                        <span className="vf-fin-simulador__inline">
                          <VFButton size="sm" variant="ghost" onClick={() => rodar(null, { cenarioId: c.id })}>
                            Abrir
                          </VFButton>
                          <VFButton size="sm" variant="ghost" onClick={() => setRenomeando({ id: c.id, nome: c.nome })}>
                            Renomear
                          </VFButton>
                          <VFButton size="sm" variant="ghost" onClick={() => atualizar(c, { arquivado: !c.arquivado })}>
                            {c.arquivado ? "Recuperar" : "Arquivar"}
                          </VFButton>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {listaComparar.length ? (
            <div className="vf-table-wrap">
              <table className="vf-table vf-table--compact" data-testid="tabela-comparar-cenarios">
                <thead>
                  <tr>
                    <th scope="col">Indicador</th>
                    <th scope="col" className="vf-num">Versão</th>
                    {listaComparar.map((c) => (
                      <th scope="col" className="vf-num" key={c.id}>
                        {c.nome}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {LINHAS_RESUMO.map((l) => (
                    <tr key={l.k}>
                      <th scope="row">{l.despesa ? `(−) ${l.rotulo}` : l.rotulo}</th>
                      <td className="vf-num">{l.k === "resultadoFinal" ? textoFinal(ref) : fmt(valorResumo(ref, l.k), l.tipo)}</td>
                      {listaComparar.map((c) => (
                        <td className="vf-num" key={c.id}>
                          {l.k === "resultadoFinal" ? textoFinal(c.resumo) : fmt(valorResumo(c.resumo, l.k), l.tipo)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="vf-field__hint">Coluna "Versão" = a versão aberta na metodologia vigente. Cenários de outra versão aparecem com o número dela.</p>
            </div>
          ) : null}
        </section>
        </div>

        <div className="vf-fin-sv3-sim__resultado">
          <section className="vf-fin-sv3-sim__hero" aria-label="Resultado do cenário" data-testid="resultado-cenario">
            <span className="vf-fin-sv3-sim__rotulo">Resultado do cenário</span>
            <strong className={`vf-fin-sv3-sim__valor${Number(cen?.resultadoFinal) < 0 ? " is-negativo" : ""}`}>{cen ? textoFinal(cen) : "—"}</strong>
            <span className="vf-field__hint">
              {ref ? `versão salva: ${textoFinal(ref)}` : sim.estado === "carregando" ? "Carregando a versão…" : "—"}
              {ref && desatualizado ? " · valores alterados: clique em Simular" : ""}
            </span>
            {deltaFinal ? (
              <span className={`vf-fin-sv3-sim__delta ${deltaFinal > 0 ? "is-positivo" : "is-negativo"}`}>
                {deltaFinal > 0 ? "+" : ""}
                {fmt(deltaFinal, "moeda")} no resultado
              </span>
            ) : null}
          </section>
          {ref ? (
            <section aria-label="Comparativo" className={desatualizado ? "is-desatualizado" : undefined}>
              <h4 className="vf-fin-composicao__secao">Versão × cenário{desatualizado ? " (valores alterados: clique em Simular)" : ""}</h4>
              <div className="vf-table-wrap">
                <table className="vf-table vf-table--compact" data-testid="tabela-simulacao">
                  <thead>
                    <tr>
                      <th scope="col">Indicador</th>
                      <th scope="col" className="vf-num">Versão</th>
                      <th scope="col" className="vf-num">Cenário</th>
                      <th scope="col" className="vf-num">Δ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {LINHAS_RESUMO.map((l) => {
                      const a = valorResumo(ref, l.k);
                      const b = valorResumo(cen, l.k);
                      // A versão não tem "despesas adicionais": a diferença parte de zero.
                      const d = l.k === "despesasAdicionais" ? delta(a ?? 0, b ?? 0) : delta(a, b);
                      // Despesa que sobe é ruim: o tom do Δ inverte nas linhas de despesa.
                      const bom = d === null || d === 0 ? null : l.despesa ? d < 0 : d > 0;
                      return (
                        <tr key={l.k} data-linha={l.k} className={l.destaque ? "is-destaque" : undefined}>
                          <th scope="row">{l.despesa ? `(−) ${l.rotulo}` : l.rotulo}</th>
                          <td className="vf-num">{l.k === "resultadoFinal" ? textoFinal(ref) : fmt(a, l.tipo)}</td>
                          <td className="vf-num">{l.k === "resultadoFinal" ? textoFinal(cen) : fmt(b, l.tipo)}</td>
                          <td className={`vf-num${bom === null ? "" : bom ? " is-positivo" : " is-negativo"}`}>{d === null || d === 0 ? "—" : fmt(d, l.tipo)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {cen && cen.receitaSemCusto > 0 ? (
                <p className="vf-field__hint">Receita sem custo fora do LC no cenário: {fmt(cen.receitaSemCusto, "moeda")} (cobertura {cen.cobertura ?? "—"}%).</p>
              ) : null}
              {cen && cen.resultadoFinal === null && cen.despesasPendentes?.length ? (
                <p className="vf-field__hint">Resultado final pendente até informar: {cen.despesasPendentes.join(", ")}.</p>
              ) : null}
              {dados?.premissas?.length ? (
                <ul className="vf-fin-simulador__premissas" aria-label="Premissas">
                  {dados.premissas.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              ) : null}

              <div className="vf-fin-simulador__salvar">
                <input
                  className="vf-input"
                  value={nome}
                  maxLength={120}
                  onChange={(e) => setNome(e.target.value)}
                  placeholder="Nome do cenário (ex.: Fornecedor +10%)"
                  aria-label="Nome do cenário"
                />
                <VFButton
                  onClick={salvar}
                  disabled={!temSimulacao || desatualizado || !nome.trim() || gravacao.estado === "salvando" || sim.estado !== "ok"}
                  title={!temSimulacao ? "Simule algum valor antes de salvar" : desatualizado ? "Clique em Simular antes de salvar" : undefined}
                >
                  {gravacao.estado === "salvando" ? "Salvando…" : "Salvar cenário"}
                </VFButton>
                {gravacao.estado === "salvo" ? <span className="vf-status is-success" role="status">Cenário salvo.</span> : null}
                {gravacao.erro ? <span className="vf-status is-danger" role="alert">{gravacao.erro.message}</span> : null}
              </div>
            </section>
          ) : sim.estado === "carregando" ? (
            <p className="vf-field__hint">Carregando a versão…</p>
          ) : null}
        </div>
      </div>
    </VFDrawer>
  );
}
