// frontend-react/src/components/financeiro/mesa/MesaV3.jsx
//
// Peças de apresentação da mesa do Financeiro V3, independentes de marketplace
// (hoje usadas pela mesa Shopee via API):
//   - SeletorVisao: as duas visões lado a lado, com o resultado de cada
//     uma quando já conhecido (sem precisar trocar para comparar);
//   - FaixaEtapas: as seis etapas numa faixa horizontal compacta;
//   - PainelFerramentas: tudo o que age sobre o fechamento (custos,
//     simuladores, versões, preparar) e, no rodapé, a ação do próximo passo.
// Só apresentação: as ações chegam prontas da MesaFechamento.

import { useRef } from "react";
import { formatarValor } from "../shared/ValorFinanceiro.jsx";

export const VISOES_FINANCEIRAS = [
  { value: "concluidas", label: "Concluídas" },
  { value: "vendas_validas", label: "Vendas válidas (projetado)" },
];

const CHECK = (
  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const ROTULO_ESTADO = { feita: "concluída", atual: "próximo passo", pendente: "pendente", atencao: "atenção" };

export function SeletorVisao({ valor, valores = {}, onTrocar, desabilitado = false, visoes = VISOES_FINANCEIRAS }) {
  const refs = useRef([]);
  const teclado = (e, i) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const j = (i + (e.key === "ArrowRight" ? 1 : -1) + visoes.length) % visoes.length;
    refs.current[j]?.focus();
    onTrocar(visoes[j].value);
  };
  return (
    <div className="vf-segmented vf-fin-sv3-visoes" role="radiogroup" aria-label="Visão financeira">
      {visoes.map((v, i) => {
        const ativo = v.value === valor;
        const total = valores[v.value];
        return (
          <button
            key={v.value}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="radio"
            aria-checked={ativo}
            tabIndex={ativo ? 0 : -1}
            className={`vf-segmented__item${ativo ? " is-active" : ""}`}
            disabled={desabilitado}
            onClick={() => onTrocar(v.value)}
            onKeyDown={(e) => teclado(e, i)}
            data-visao={v.value}
          >
            {v.label}
            {total !== undefined && total !== null && Number.isFinite(Number(total)) && (
              <span className="vf-fin-sv3-visoes__valor">{formatarValor(Number(total), "moeda")}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function FaixaEtapas({ etapas, proxima = null }) {
  const feitas = etapas.filter((e) => e.estado === "feita").length;
  const atual = etapas.find((e) => e.estado === "atencao") || etapas.find((e) => e.estado === "atual") || null;
  const acaoProxima = proxima === false ? null : proxima || (atual?.acao ? { ...atual.acao, rotulo: `${atual.acao.rotulo}: ${atual.titulo.toLowerCase()}` } : null);
  return (
    <nav className="vf-fin-sv3-etapas vf-fin-etapas2" aria-label="Etapas do fechamento">
      <details className="vf-fin-etapas2__resumo">
        <summary>
          <strong>{feitas}/{etapas.length}</strong>
          {atual ? <span> · {atual.estado === "atencao" ? "atenção" : "próximo"}: {atual.titulo}</span> : <span> · tudo pronto</span>}
        </summary>
      </details>
      <span className="vf-fin-sv3-etapas__progresso vf-fin-etapas2__progresso" aria-hidden="true">
        <span className="vf-fin-etapas2__barra"><span style={{ width: `${(feitas / Math.max(etapas.length, 1)) * 100}%` }} /></span>
        <strong>{feitas}/{etapas.length}</strong>
      </span>
      <ol className="vf-fin-sv3-etapas__lista vf-fin-etapas2__lista">
        {etapas.map((e, i) => {
          const conteudo = (
            <>
              <span className="vf-fin-sv3-etapa__marca" aria-hidden="true">{e.estado === "feita" ? CHECK : e.estado === "atencao" ? "!" : i + 1}</span>
              <span className="vf-fin-sv3-etapa__texto">
                <span className="vf-fin-sv3-etapa__titulo">
                  {e.titulo}
                  <span className="vf-visually-hidden"> ({ROTULO_ESTADO[e.estado]})</span>
                </span>
                {e.detalhe && <span className="vf-fin-sv3-etapa__detalhe">{e.detalhe}</span>}
              </span>
            </>
          );
          const dica = e.detalhe ? `${e.titulo} — ${e.detalhe}` : e.titulo;
          return (
            <li key={e.id} className={`vf-fin-sv3-etapa is-${e.estado}`} data-etapa={e.id} data-estado={e.estado}>
              {e.acao ? (
                <button
                  type="button"
                  className="vf-fin-etapas2__item"
                  onClick={e.acao.onClick}
                  disabled={e.acao.disabled}
                  title={`${dica} · ${e.acao.rotulo}`}
                  aria-label={`${e.acao.rotulo}: ${e.titulo}`}
                >
                  {conteudo}
                </button>
              ) : (
                <span className="vf-fin-etapas2__item" title={dica}>
                  {conteudo}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {acaoProxima ? (
        <button type="button" className="vf-btn vf-btn--primary vf-btn--sm vf-fin-etapas2__proxima" onClick={acaoProxima.onClick} disabled={acaoProxima.disabled}>
          {acaoProxima.rotulo}
        </button>
      ) : null}
    </nav>
  );
}

export const ICONES_FERRAMENTA = {
  custos: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <ellipse cx="12" cy="5" rx="8" ry="3" />
      <path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5" />
      <path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" />
    </svg>
  ),
  simular: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />
    </svg>
  ),
  precos: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z" />
      <circle cx="7.5" cy="7.5" r="1.5" />
    </svg>
  ),
  versoes: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5M12 7v5l3 2" />
    </svg>
  ),
  preparar: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 0 1-15.5 6.2M3 12A9 9 0 0 1 18.5 5.8" />
      <path d="M21 4v5h-5M3 20v-5h5" />
    </svg>
  ),
  exportar: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3v12M7 10l5 5 5-5" />
      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  ),
  biblioteca: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  ),
};

/**
 * @param {object} props
 * @param {Array<{id: string, titulo: string, apoio?: string, tom?: "warning"|"success"|null, onClick?: () => void, disabled?: boolean, motivo?: string}>} props.ferramentas
 * @param {import("react").ReactNode} [props.children]  ação do próximo passo (salvar, Excel, entrega)
 */
export function PainelFerramentas({ titulo, subtitulo, ferramentas, etapas = null, children }) {
  return (
    <aside className="vf-card vf-fin-sv3-ferramentas" aria-label="Ferramentas do fechamento">
      <header className="vf-fin-sv3-ferramentas__cabecalho">
        <h3 className="vf-fin-mesa__titulo">{titulo}</h3>
        {etapas?.length ? (
          // As etapas ficam recolhidas aqui (revisão 17/12): fora da coluna do resultado.
          <details className="vf-fin-ferr-etapas">
            <summary className="vf-fin-mesa__descricao">{subtitulo}</summary>
            <ol aria-label="Etapas do fechamento">
              {etapas.map((e, i) => {
                const conteudo = (
                  <>
                    <span className={`vf-fin-ferr-etapas__marca is-${e.estado}`} aria-hidden="true">{e.estado === "feita" ? "✓" : e.estado === "atencao" ? "!" : i + 1}</span>
                    <span className="vf-fin-ferr-etapas__texto">
                      <strong>
                        {e.titulo}
                        <span className="vf-visually-hidden"> ({ROTULO_ESTADO[e.estado]})</span>
                      </strong>
                      {e.detalhe && <span>{e.detalhe}</span>}
                    </span>
                  </>
                );
                return (
                  <li key={e.id} data-etapa={e.id} data-estado={e.estado}>
                    {e.acao ? (
                      <button type="button" onClick={e.acao.onClick} disabled={e.acao.disabled} aria-label={`${e.acao.rotulo}: ${e.titulo}`}>
                        {conteudo}
                      </button>
                    ) : (
                      <span>{conteudo}</span>
                    )}
                  </li>
                );
              })}
            </ol>
          </details>
        ) : (
          subtitulo && <p className="vf-fin-mesa__descricao">{subtitulo}</p>
        )}
      </header>
      <ul className="vf-fin-sv3-ferramentas__lista">
        {ferramentas.map((f) => (
          <li key={f.id}>
            <button
              type="button"
              className="vf-fin-sv3-ferramenta"
              data-ferramenta={f.id}
              aria-label={f.titulo}
              aria-describedby={`vf-fin-sv3-ferramenta-${f.id}`}
              onClick={f.onClick}
              disabled={f.disabled}
              title={f.disabled ? f.motivo : f.apoio}
            >
              <span className="vf-fin-sv3-ferramenta__icone">{ICONES_FERRAMENTA[f.icone || f.id]}</span>
              <span className="vf-fin-sv3-ferramenta__texto">
                <strong>{f.titulo}</strong>
                <span id={`vf-fin-sv3-ferramenta-${f.id}`}>{f.disabled && f.motivo ? f.motivo : f.apoio}</span>
              </span>
              {f.tom && <span className={`vf-status is-${f.tom}`}>{f.tom === "warning" ? "Atenção" : "OK"}</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="vf-fin-sv3-ferramentas__rodape vf-fin-mesa-painel__rodape">{children}</div>
    </aside>
  );
}

// Linha de números-resumo (impacto, diferença entre versões, resultado de
// cenário). Cada item: { id, rotulo, valor, apoio?, tom? ("positivo" |
// "negativo" | "atencao" | "perigo"), destaque? }.
export function ResumoNumeros({ itens, ariaLabel, testId }) {
  const lista = (itens || []).filter(Boolean);
  if (!lista.length) return null;
  return (
    <dl className="vf-fin-sv3-numeros" aria-label={ariaLabel} data-testid={testId}>
      {lista.map((i) => (
        <div key={i.id} className={`vf-fin-sv3-numero${i.tom ? ` is-${i.tom}` : ""}${i.destaque ? " is-destaque" : ""}`} data-numero={i.id}>
          <dt>{i.rotulo}</dt>
          <dd>
            <strong>{i.valor}</strong>
            {i.apoio ? <span>{i.apoio}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
