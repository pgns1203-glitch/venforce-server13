// Peças comuns da composição: formatos, ID copiável, estados e a tabela de
// componentes financeiros.
import { useState } from "react";
import { formatarValor } from "../../shared/ValorFinanceiro.jsx";
import { useComposicao } from "./contexto.jsx";

export const moeda = (v) => formatarValor(v, "moeda");
export const pct = (v, casas = 2) =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : `${Number(v) < 0 ? "−" : ""}${Math.abs(Number(v) * 100).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas })}%`;
export const inteiro = (v) => (v === null || v === undefined ? "—" : Number(v).toLocaleString("pt-BR"));
export const comSinal = (v) => (v === null || v === undefined ? "—" : `${v > 0 ? "+" : ""}${moeda(v)}`);
export const tomDe = (v) => (v === null || v === undefined || v === 0 ? "" : v > 0 ? " is-positivo" : " is-negativo");

async function copiar(texto) {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    return false;
  }
}

export function BotaoCopiar({ texto, rotulo = "Copiar ID do pedido" }) {
  const [estado, setEstado] = useState(null);
  return (
    <button
      type="button"
      className="vf-fin-comp-copiar"
      aria-label={rotulo}
      title={estado === "ok" ? "Copiado" : estado === "erro" ? "Selecione e copie manualmente" : rotulo}
      data-estado={estado || undefined}
      onClick={async (e) => {
        e.stopPropagation();
        setEstado((await copiar(texto)) ? "ok" : "erro");
        setTimeout(() => setEstado(null), 1600);
      }}
    >
      {estado === "ok" ? "✓" : (
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
          <path d="M10.5 3.5v-.2A1.3 1.3 0 0 0 9.2 2H3.3A1.3 1.3 0 0 0 2 3.3v5.9a1.3 1.3 0 0 0 1.3 1.3h.2" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      )}
      <span className="vf-sr-only" aria-live="polite">{estado === "ok" ? "Copiado" : ""}</span>
    </button>
  );
}

// ID sempre inteiro, copiável e clicável (abre a ficha quando há composição).
export function IdPedido({ id, lista = null }) {
  const ctx = useComposicao();
  return (
    <span className="vf-fin-comp-id">
      {ctx ? (
        <button type="button" className="vf-fin-comp-id__abrir vf-mono" onClick={(e) => { e.stopPropagation(); ctx.abrirFicha(id, { lista }); }} title="Abrir a ficha do pedido">
          {id}
        </button>
      ) : (
        <span className="vf-mono">{id}</span>
      )}
      <BotaoCopiar texto={id} />
    </span>
  );
}

export function EstadoConsulta({ consulta, children }) {
  if (consulta.erro) {
    return (
      <div className="vf-banner is-danger vf-banner--compact" role="alert">
        <div className="vf-banner__content"><p className="vf-banner__description">{consulta.erro.message || "Não foi possível abrir a composição."}</p></div>
        {consulta.erro.codigo !== "RESULTADO_DIVERGENTE" && (
          <button type="button" className="vf-btn vf-btn--secondary vf-btn--sm" onClick={consulta.tentarDeNovo}>Tentar de novo</button>
        )}
      </div>
    );
  }
  if (consulta.carregando) {
    return (
      <div aria-busy="true" aria-label="Carregando composição">
        <div className="vf-skeleton vf-skeleton--row" />
        <div className="vf-skeleton vf-skeleton--row" />
        <div className="vf-skeleton vf-skeleton--row" />
      </div>
    );
  }
  return consulta.dados ? children(consulta.dados) : null;
}

const ORIGEM = { marketplace: "Shopee", base: "Base de custos", motor: "Cálculo", gestor: "Gestor", regra: "Regra da conta" };
const MATURIDADE = { confirmado: "Confirmado", previsto: "Previsto", calculado: "Calculado", rateado: "Rateado", estimado: "Estimado", manual: "Manual" };
const AUSENCIA = { nao_identificado: "não identificado", nao_coletado: "não coletado", indisponivel: "não informado" };

const BLOCOS = [
  { titulo: "Receita", ids: (c) => c.grupo === "comercial" && c.papel !== "informativo" },
  { titulo: "Já descontado ou creditado no repasse", ids: (c) => c.papel === "repasse" && c.grupo !== "comercial" },
  { titulo: "Repasse", ids: (c) => c.id === "repasse" },
  { titulo: "Descontado do repasse para chegar ao LC", ids: (c) => c.papel === "deducao" },
  { titulo: "Lucro de contribuição", ids: (c) => c.id === "lc" },
  { titulo: "Informativo: não entra na conta", ids: (c) => c.papel === "informativo" },
];

// Cascata completa. Por padrão, só o que tem valor; "Mostrar todos" abre os
// zerados (confirmados pela Shopee) e os que ela não informou.
export function TabelaComponentes({ componentes, todosInicial = false }) {
  const [todos, setTodos] = useState(todosInicial);
  const [explicando, setExplicando] = useState(null);
  const ocultos = componentes.filter((c) => !c.relevante).length;
  return (
    <div className="vf-fin-comp-tabela">
      <table className="vf-table vf-table--compact">
        <thead>
          <tr>
            <th scope="col">Componente</th>
            <th scope="col" className="vf-num">Valor</th>
            <th scope="col" className="vf-num">% da receita</th>
            <th scope="col">Origem</th>
            <th scope="col">Situação</th>
          </tr>
        </thead>
        {BLOCOS.map((b) => {
          const linhas = componentes.filter((c) => b.ids(c) && (todos || c.relevante));
          if (!linhas.length) return null;
          const soTotal = linhas.length === 1 && linhas[0].papel === "subtotal";
          return (
            <tbody key={b.titulo}>
              {!soTotal && <tr className="vf-fin-comp-tabela__bloco"><th scope="rowgroup" colSpan={5}>{b.titulo}</th></tr>}
              {linhas.map((c) => {
                const ausente = AUSENCIA[c.disponibilidade];
                const aberto = explicando === c.id;
                const valor = c.papel === "repasse" || c.papel === "deducao" ? c.efeito : c.valor;
                return [
                  <tr key={c.id} data-componente={c.id} className={c.papel === "subtotal" ? "is-total" : undefined}>
                    <th scope="row">
                      <button type="button" className="vf-fin-comp-tabela__nome" aria-expanded={aberto} onClick={() => setExplicando(aberto ? null : c.id)}>{c.rotulo}</button>
                    </th>
                    <td className={`vf-num${c.papel === "subtotal" ? tomDe(c.id === "lc" ? valor : null) : ""}`}>{ausente ? <span className="vf-field__hint">{ausente}</span> : moeda(valor)}</td>
                    <td className="vf-num">{ausente ? "—" : pct(c.percentual === null ? null : Math.abs(c.percentual) * (valor < 0 ? -1 : 1))}</td>
                    <td>{ORIGEM[c.origem] || c.origem}</td>
                    <td><span className={`vf-fin-comp-selo is-${c.maturidade}`}>{ausente ? "—" : MATURIDADE[c.maturidade]}</span></td>
                  </tr>,
                  aberto && (
                    <tr key={`${c.id}-explica`} className="vf-fin-comp-tabela__explica">
                      <td colSpan={5}>
                        {c.descricao} {c.papel === "repasse" && c.grupo !== "comercial" && "Já está dentro do repasse: não é descontado de novo no LC."}
                        {c.rateado && " Parcela deste produto em pedidos com mais de um item, proporcional à receita."}
                        {c.quem && <> Quem paga: {c.quem}.</>}
                        {c.campo && <> Campo da API: <code>{c.campo}</code>.</>}
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          );
        })}
      </table>
      {(ocultos > 0 || todos) && (
        <button type="button" className="vf-btn vf-btn--ghost vf-btn--sm" aria-pressed={todos} onClick={() => setTodos(!todos)}>
          {todos ? "Mostrar só os componentes com valor" : `Mostrar todos os componentes (+${ocultos})`}
        </button>
      )}
    </div>
  );
}

// Equações montadas pelo servidor com os componentes reais.
export function MemoriaDeCalculo({ equacoes }) {
  const abs = (v) => moeda(Math.abs(v));
  return (
    <ol className="vf-fin-comp-memoria">
      {equacoes.map((e) => (
        <li key={e.id} data-equacao={e.id}>
          <p className="vf-fin-comp-memoria__titulo">
            {e.titulo}
            <span className={`vf-status ${e.confere ? "is-success" : "is-warning"}`}>{e.confere ? "confere" : "não fecha"}</span>
          </p>
          <p className="vf-fin-comp-memoria__conta">
            {e.termos.map((t, i) => (
              <span key={`${t.id}-${i}`} className="vf-fin-comp-memoria__termo">
                {e.operador ? (i ? <b>÷</b> : null) : (i || t.efeito < 0) ? <b>{t.efeito < 0 ? "−" : "+"}</b> : null}
                <span><em>{e.operador ? moeda(t.efeito) : abs(t.efeito)}</em><small>{t.rotulo}</small></span>
              </span>
            ))}
            <span className="vf-fin-comp-memoria__termo is-resultado"><b>=</b><span><em>{e.formato === "percentual" ? pct(e.resultado) : moeda(e.resultado)}</em><small>{e.titulo}</small></span></span>
          </p>
        </li>
      ))}
    </ol>
  );
}
