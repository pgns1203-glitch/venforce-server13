// frontend-react/src/components/financeiro/mesa/VersoesShopee.jsx
//
// Versões do fechamento Shopee via API (E2):
//   · BarraVersaoShopee — o chip "v3 · salva por … · aberta" acima do
//     resultado, com o atalho para o histórico;
//   · PainelVersoesShopee — histórico (quem salvou e quando, vendas, custos,
//     ajustes, LC), abrir uma versão anterior e comparar duas versões
//     (o que mudou em vendas, custos e ajustes).
// Tudo vem do PostgreSQL (cálculos imutáveis); nada consulta a Shopee.

import { useEffect, useMemo, useState } from "react";
import { VFDrawer } from "../../ui/VFDrawer/index.js";
import { VFButton } from "../../ui/VFButton/index.js";
import { ResumoNumeros } from "./MesaV3.jsx";
import { VFBanner } from "../../ui/VFBanner/index.js";
import { formatarValor } from "../shared/ValorFinanceiro.jsx";
import { formatarDataHora } from "../../../utils/dates.js";
import { compararVersoesShopeeApi } from "../../../services/fechamentoShopeeApi.js";

const brl = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : formatarValor(Number(v), "moeda"));
const pct = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : `${Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`);
const fracao = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : pct(Number(v) * 100));
const quem = (p) => (p && (p.nome || (p.id != null ? `usuário #${p.id}` : null))) || "—";

const NOMES_AJUSTE = { ads: "Ads", venforce: "Venforce", affiliates: "Afiliados", fullCost: "FULL" };
function textoAjustes(ajustes) {
  return Object.entries(NOMES_AJUSTE)
    .map(([k, nome]) => `${nome} ${ajustes && ajustes[k] !== null && ajustes[k] !== undefined ? brl(ajustes[k]) : "—"}`)
    .join(" · ");
}

function textoBase(base) {
  if (!base) return "sem base";
  return `${base.nome || base.slug || "base"}${base.id != null ? ` (#${base.id})` : ""}`;
}

// Rótulo curto de quem ocupa a competência hoje.
export function rotuloEntregaAtual(entregaAtual) {
  if (!entregaAtual) return null;
  return `${quem(entregaAtual.criadoPor)} · ${formatarDataHora(entregaAtual.atualizadoEm || entregaAtual.criadoEm)}`;
}

// ── Chip da versão aberta ──────────────────────────────────────────────────
export function BarraVersaoShopee({ versoes, calculoAbertoId = null, processadoNaoSalvo = false, onAbrirVersoes, children = null, compacta = false }) {
  const lista = versoes?.versoes || [];
  const entregaAtual = versoes?.entregaAtual || null;
  const aberta = calculoAbertoId ? lista.find((v) => v.id === calculoAbertoId) : null;
  let texto;
  if (processadoNaoSalvo) {
    texto = lista.length ? `Resultado novo, ainda não salvo · salvar cria a v${lista.length + 1}` : "Resultado novo, ainda não salvo · salvar cria a v1";
  } else if (aberta) {
    texto = `v${aberta.numero} · salva por ${quem(aberta.criadoPor)} · ${formatarDataHora(aberta.criadoEm)}${aberta.vigente ? " · vigente" : " · versão anterior"}`;
  } else if (entregaAtual?.legado) {
    texto = `${entregaAtual.publicado ? "Fechamento legado (planilha) · publicado" : "Rascunho legado (planilha)"} · ${rotuloEntregaAtual(entregaAtual)}`;
  } else {
    texto = lista.length ? `${lista.length} versão(ões) salva(s)` : "Nenhuma versão salva";
  }
  // Na faixa de contexto o chip é curto: o detalhe fica na dica e em "Versões e comparações".
  const curto = !compacta || processadoNaoSalvo
    ? null
    : aberta
      ? (aberta.vigente ? "vigente" : "versão anterior")
      : entregaAtual?.legado
        ? (entregaAtual.publicado ? "Legado (planilha) · publicado" : "Legado (planilha) · rascunho")
        : null;
  return (
    <div className={`vf-fin-versao${compacta ? " is-compacta" : ""}`} data-testid="barra-versao-shopee">
      <button
        type="button"
        className={`vf-fin-versao__chip${aberta && !aberta.vigente ? " is-anterior" : ""}`}
        onClick={onAbrirVersoes}
        aria-label={`Versões do fechamento: ${texto}`}
        title={texto}
      >
        {aberta ? <span className="vf-fin-versao__n">v{aberta.numero}</span> : null}
        <span>{curto || (aberta ? texto.replace(/^v\d+ · /, "") : texto)}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {compacta ? null : (
        <VFButton size="sm" variant="ghost" onClick={onAbrirVersoes}>
          Versões{lista.length ? ` (${lista.length})` : ""}
        </VFButton>
      )}
      {children}
    </div>
  );
}

// ── Comparação ─────────────────────────────────────────────────────────────
const TOTAIS = [
  ["faturamentoBrutoComercial", "Faturamento bruto comercial", brl],
  ["receitaConcluida", "Receita concluída", brl],
  ["receitaVendasValidas", "Receita das vendas válidas", brl],
  ["lc", "Lucro de contribuição", brl],
  ["mc", "Margem de contribuição", fracao],
  ["resultadoFinal", "Resultado final", brl],
  ["pedidos", "Pedidos", (v) => (v === null || v === undefined ? "—" : String(v))],
  ["cobertura", "Cobertura de custo", pct],
];

const TIPO_VENDA = { novo: "Novo", removido: "Saiu", alterado: "Mudou" };
const TIPO_CUSTO = { incluido: "Incluído", removido: "Removido", alterado: "Alterado" };

function TabelaLimitada({ itens, testid, cabecalho, linha, vazio }) {
  const [todos, setTodos] = useState(false);
  if (!itens.length) return <p className="vf-field__hint">{vazio}</p>;
  const visiveis = todos ? itens : itens.slice(0, 15);
  return (
    <>
      <div className="vf-table-wrap">
        <table className="vf-table vf-table--compact" data-testid={testid}>
          <thead>
            <tr>{cabecalho}</tr>
          </thead>
          <tbody>{visiveis.map(linha)}</tbody>
        </table>
      </div>
      {itens.length > 15 ? (
        <VFButton size="sm" variant="ghost" onClick={() => setTodos((v) => !v)}>
          {todos ? "Mostrar menos" : `Mostrar todos (${itens.length})`}
        </VFButton>
      ) : null}
    </>
  );
}

function textoDiferenca(dif, fmt) {
  if (dif === null || dif === undefined || dif === 0) return "—";
  if (fmt === brl) return brl(dif);
  if (fmt === fracao) return `${dif > 0 ? "+" : ""}${(dif * 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} p.p.`;
  if (fmt === pct) return `${dif > 0 ? "+" : ""}${dif.toLocaleString("pt-BR")} p.p.`;
  return (dif > 0 ? "+" : "") + dif.toLocaleString("pt-BR");
}

// A diferença de fração (MC) vem arredondada a 2 casas do servidor (0,0006 vira
// 0): para não dizer "sem mudança" quando 13,61% → 13,55%, usa depois − antes.
function diferencaExibida(t, fmt) {
  const a = t?.antes === null || t?.antes === undefined ? NaN : Number(t.antes);
  const d = t?.depois === null || t?.depois === undefined ? NaN : Number(t.depois);
  if (fmt === fracao && Number.isFinite(a) && Number.isFinite(d)) return d - a;
  return t?.diferenca;
}

// Os três números que decidem a leitura da comparação, antes da tabela.
function resumoDaComparacao(totais) {
  return [
    ["resultadoFinal", "Resultado final", brl, true],
    ["lc", "Lucro de contribuição", brl, false],
    ["mc", "Margem de contribuição", fracao, false],
  ]
    .filter(([k]) => totais[k])
    .map(([k, rotulo, fmt, destaque]) => {
      const t = totais[k];
      const dif = diferencaExibida(t, fmt);
      const valor = dif === null || dif === undefined ? "—" : dif === 0 ? "sem mudança" : `${fmt === brl && dif > 0 ? "+" : ""}${textoDiferenca(dif, fmt)}`;
      return { id: k, rotulo, valor, apoio: `${fmt(t.antes)} → ${fmt(t.depois)}`, tom: dif > 0 ? "positivo" : dif < 0 ? "negativo" : undefined, destaque };
    });
}

function Comparacao({ dados, rotuloA, rotuloB }) {
  const { totais = {}, vendas = {}, custos = {}, ajustes = {} } = dados;
  const ajustesMudados = Object.entries(ajustes);
  return (
    <div data-testid="comparacao-versoes">
      <ResumoNumeros itens={resumoDaComparacao(totais)} ariaLabel={`Diferença de ${rotuloA} para ${rotuloB}`} testId="comparacao-resumo" />
      <div className="vf-table-wrap">
        <table className="vf-table vf-table--compact" data-testid="comparacao-totais">
          <thead>
            <tr>
              <th scope="col"></th>
              <th scope="col" className="vf-num">{rotuloA}</th>
              <th scope="col" className="vf-num">{rotuloB}</th>
              <th scope="col" className="vf-num">Diferença</th>
            </tr>
          </thead>
          <tbody>
            {TOTAIS.filter(([k]) => totais[k]).map(([k, rotulo, fmt]) => {
              const t = totais[k];
              const dif = diferencaExibida(t, fmt);
              return (
                <tr key={k}>
                  <th scope="row">{rotulo}</th>
                  <td className="vf-num">{fmt(t.antes)}</td>
                  <td className="vf-num">{fmt(t.depois)}</td>
                  <td className={`vf-num${dif < 0 ? " is-negativo" : ""}`}>{textoDiferenca(dif, fmt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h4 className="vf-fin-composicao__secao">O que mudou</h4>
      <dl className="vf-fin-versoes__mudou">
        <dt><span className="vf-status is-info">Vendas</span></dt>
        <dd data-testid="mudou-vendas">
          {vendas.mesmaExtracao
            ? "Mesma extração: nenhum pedido mudou."
            : `Extração #${vendas.extracaoDe?.id} (${formatarDataHora(vendas.extracaoDe?.extraidoEm)}) → #${vendas.extracaoPara?.id} (${formatarDataHora(vendas.extracaoPara?.extraidoEm)}): ${vendas.novos} pedido(s) novo(s), ${vendas.removidos} fora, ${vendas.alterados} com status ou repasse diferente.`}
        </dd>
        <dt><span className="vf-status is-warning">Custos</span></dt>
        <dd data-testid="mudou-custos">
          {custos.mesmaBase
            ? `Mesmos custos (${textoBase(custos.basePara)}).`
            : `${textoBase(custos.baseDe)} → ${textoBase(custos.basePara)}: ${custos.alterados} produto(s) com custo ou imposto diferente, ${custos.incluidos} incluído(s), ${custos.removidos} removido(s).`}
        </dd>
        <dt><span className="vf-status is-neutral">Ajustes</span></dt>
        <dd data-testid="mudou-ajustes">
          {ajustesMudados.length
            ? ajustesMudados.map(([k, v]) => `${NOMES_AJUSTE[k] || k}: ${brl(v.antes)} → ${brl(v.depois)}`).join(" · ")
            : "Mesmos ajustes."}
        </dd>
        <dt><span className="vf-status is-success">Motor</span></dt>
        <dd>{dados.de?.versaoCalculo === dados.para?.versaoCalculo ? `${dados.para?.versaoCalculo} nas duas.` : `${dados.de?.versaoCalculo} → ${dados.para?.versaoCalculo}`}</dd>
      </dl>

      {!custos.mesmaBase && custos.itens?.length ? (
        <>
          <h4 className="vf-fin-composicao__secao">Custos alterados (anterior → novo)</h4>
          <TabelaLimitada
            itens={custos.itens}
            testid="comparacao-custos"
            vazio=""
            cabecalho={
              <>
                <th scope="col">Item</th>
                <th scope="col">Model</th>
                <th scope="col">SKU</th>
                <th scope="col" className="vf-num">Custo</th>
                <th scope="col" className="vf-num">Imposto</th>
                <th scope="col"></th>
              </>
            }
            linha={(i) => (
              <tr key={`${i.tipo}|${i.item}|${i.model}|${i.sku}`}>
                <td className="vf-mono">{i.item || "—"}</td>
                <td className="vf-mono">{i.model || "—"}</td>
                <td>{i.sku || "—"}</td>
                <td className="vf-num">{brl(i.custoAntes)} → {brl(i.custoDepois)}</td>
                <td className="vf-num">{pct(i.impostoAntes)} → {pct(i.impostoDepois)}</td>
                <td>{TIPO_CUSTO[i.tipo]}</td>
              </tr>
            )}
          />
          {custos.truncado ? <p className="vf-field__hint">Lista limitada às primeiras 300 diferenças.</p> : null}
        </>
      ) : null}

      {!vendas.mesmaExtracao && vendas.itens?.length ? (
        <>
          <h4 className="vf-fin-composicao__secao">Pedidos que mudaram</h4>
          <TabelaLimitada
            itens={vendas.itens}
            testid="comparacao-vendas"
            vazio=""
            cabecalho={
              <>
                <th scope="col">Pedido</th>
                <th scope="col">Status</th>
                <th scope="col" className="vf-num">Repasse</th>
                <th scope="col"></th>
              </>
            }
            linha={(i) => (
              <tr key={i.pedido}>
                <td className="vf-mono">{i.pedido}</td>
                <td>{i.statusAntes || "—"} → {i.statusDepois || "—"}</td>
                <td className="vf-num">{brl(i.repasseAntes)} → {brl(i.repasseDepois)}</td>
                <td>{TIPO_VENDA[i.tipo]}</td>
              </tr>
            )}
          />
          {vendas.truncado ? <p className="vf-field__hint">Lista limitada às primeiras 300 diferenças.</p> : null}
        </>
      ) : null}
    </div>
  );
}

// ── Painel ─────────────────────────────────────────────────────────────────
export function PainelVersoesShopee({
  versoes,
  carregando = false,
  erro = null,
  periodoLabel,
  clienteSlug,
  clienteContaId,
  periodo,
  calculoAbertoId = null,
  avisoDescartar = false,
  onAbrir,
  onClose,
}) {
  const lista = useMemo(() => versoes?.versoes || [], [versoes]);
  const entregaAtual = versoes?.entregaAtual || null;
  const [a, setA] = useState(null);
  const [b, setB] = useState(null);
  const [comp, setComp] = useState({ carregando: false, dados: null, erro: null });

  // Padrão: a versão anterior (A) contra a mais nova (B).
  useEffect(() => {
    if (lista.length >= 2) {
      setA((atual) => (lista.some((v) => v.id === atual) ? atual : lista[1].id));
      setB((atual) => (lista.some((v) => v.id === atual) ? atual : lista[0].id));
    }
  }, [lista]);

  useEffect(() => {
    if (!a || !b || a === b) {
      setComp({ carregando: false, dados: null, erro: null });
      return undefined;
    }
    const controlador = new AbortController();
    setComp({ carregando: true, dados: null, erro: null });
    compararVersoesShopeeApi({ clienteSlug, clienteContaId, periodo, de: a, para: b }, { signal: controlador.signal })
      .then((dados) => {
        if (!controlador.signal.aborted) setComp({ carregando: false, dados, erro: null });
      })
      .catch((err) => {
        if (controlador.signal.aborted || err?.name === "AbortError") return;
        setComp({ carregando: false, dados: null, erro: err });
      });
    return () => controlador.abort();
  }, [a, b, clienteSlug, clienteContaId, periodo]);

  const num = (id) => lista.find((v) => v.id === id)?.numero;

  return (
    <VFDrawer
      title={`Versões de ${periodoLabel}`}
      subtitle="Cada versão congela vendas, custos e ajustes. Salvar de novo cria uma versão nova; as anteriores continuam aqui."
      size="lg"
      className="vf-fin-composicao vf-fin-versoes"
      onClose={onClose}
    >
      <div data-testid="painel-versoes-shopee">
        {entregaAtual?.legado ? (
          <VFBanner tone="warning" role="status" title="O fechamento salvo hoje é um rascunho legado (planilha)">
            Criado por {rotuloEntregaAtual(entregaAtual)}. Ele não tem histórico de versões: o histórico começa no primeiro salvamento pela API, e substituí-lo exige
            confirmação explícita.
          </VFBanner>
        ) : null}
        {avisoDescartar ? (
          <VFBanner tone="info" role="status">
            Abrir uma versão descarta o resultado processado que ainda não foi salvo.
          </VFBanner>
        ) : null}
        {erro ? (
          <VFBanner tone="danger" role="alert">
            Não foi possível carregar as versões: {erro.message || "erro"}
          </VFBanner>
        ) : null}
        {carregando && !lista.length ? <p className="vf-field__hint">Carregando versões…</p> : null}
        {!carregando && !erro && !lista.length ? <p className="vf-field__hint">Nenhuma versão salva pela API Shopee nesta competência ainda.</p> : null}

        <ol className="vf-fin-versoes__lista" data-testid="lista-versoes">
          {lista.map((v) => {
            const aberta = v.id === calculoAbertoId;
            const mud = v.mudancas;
            return (
              <li key={v.id} className={`vf-fin-versoes__item${aberta ? " is-aberta" : ""}`} data-versao={v.numero}>
                <span className="vf-fin-versao__n">v{v.numero}</span>
                <div className="vf-fin-versoes__corpo">
                  <div>
                    <strong>{quem(v.criadoPor)}</strong> · {formatarDataHora(v.criadoEm)}
                    {v.resumo?.visaoFinanceira && <span className="vf-status is-info"> Vendas válidas (projetado)</span>}
                    {v.vigente ? <span className="vf-status is-success"> vigente</span> : null}
                    {aberta ? <span className="vf-status is-info"> aberta</span> : null}
                  </div>
                  <div className="vf-fin-versoes__meta">
                    Vendas: extração #{v.extracao?.id} · {formatarDataHora(v.extracao?.extraidoEm)}
                    {v.extracao?.pedidosTotal != null ? ` · ${v.extracao.pedidosTotal} pedidos` : ""} · Custos: {textoBase(v.base)} · {textoAjustes(v.ajustes)}
                  </div>
                  {mud ? (
                    <div className="vf-fin-versoes__meta">
                      Mudou em relação à v{v.numero - 1}:{" "}
                      {[mud.vendas && "vendas", mud.custos && "custos", mud.ajustes && "ajustes", mud.motor && "motor"].filter(Boolean).join(", ") || "nada (mesmo resultado)"}
                    </div>
                  ) : null}
                  <div className="vf-fin-versoes__escolha">
                    <label>
                      <input type="radio" name="versao-a" checked={a === v.id} onChange={() => setA(v.id)} /> comparar como A
                    </label>
                    <label>
                      <input type="radio" name="versao-b" checked={b === v.id} onChange={() => setB(v.id)} /> como B
                    </label>
                  </div>
                </div>
                <div className="vf-fin-versoes__lc">
                  <span className="vf-fin-composicao__valor">{brl(v.resumo?.lc)}</span>
                  <span className="vf-fin-versoes__meta">LC</span>
                  {aberta ? null : (
                    <VFButton size="sm" variant="ghost" onClick={() => onAbrir?.(v)} aria-label={`Abrir a versão ${v.numero}`}>
                      Abrir
                    </VFButton>
                  )}
                </div>
              </li>
            );
          })}
        </ol>

        {lista.length >= 2 ? (
          <>
            <h4 className="vf-fin-composicao__secao">
              Comparação v{num(a) ?? "?"} → v{num(b) ?? "?"}
            </h4>
            {a === b ? <p className="vf-field__hint">Escolha duas versões diferentes.</p> : null}
            {comp.carregando ? <p className="vf-field__hint">Comparando…</p> : null}
            {comp.erro ? (
              <VFBanner tone="danger" role="alert">
                Não foi possível comparar: {comp.erro.message || "erro"}
              </VFBanner>
            ) : null}
            {comp.dados ? <Comparacao dados={comp.dados} rotuloA={`v${num(a)}`} rotuloB={`v${num(b)}`} /> : null}
          </>
        ) : null}
      </div>
    </VFDrawer>
  );
}
