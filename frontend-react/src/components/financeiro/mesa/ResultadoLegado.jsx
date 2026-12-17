// frontend-react/src/components/financeiro/mesa/ResultadoLegado.jsx
//
// Fechamento legado (planilha / motor anterior, ou documento que só gravou a
// composição) na MESMA apresentação da mesa atual: painel único de
// resultados + composição gravada no visual da cascata. Os números são os
// gravados no documento — nada é recalculado nem trocado pela metodologia
// atual. "Gerar nova versão pela API" só abre o preparo: o documento antigo,
// suas publicações e links continuam como estão (vai para o histórico de
// revisões quando a nova versão for salva).

import { PainelResultado } from "./PainelResultado.jsx";
import { VFButton } from "../../ui/VFButton/index.js";
import { formatarValor } from "../shared/ValorFinanceiro.jsx";
import { degrausDoResultado } from "../../../utils/financeiro/mesa.js";
import { modeloDoResumo, modeloDaComposicao } from "../../../utils/financeiro/resultadoUnificado.js";
import { AUSENTE } from "../../../utils/numbers.js";
import { formatarPercentual, pontosParaFracao } from "../../../utils/percentage.js";

function valorDoItem(item) {
  if (!item.disponivel) return AUSENTE;
  if (typeof item.valor === "string") return item.valor;
  if (String(item.rotulo || "").includes("%")) return formatarPercentual(pontosParaFracao(item.valor));
  return formatarValor(item.valor, "moeda");
}

function CascataGravada({ summary }) {
  const degraus = degrausDoResultado(summary);
  return (
    <div className="vf-fin-mesa-cascata__degraus" role="list">
      {degraus.map((d) => {
        const neg = d.valor !== null && d.valor < 0;
        const classe = d.tipo === "saida" ? "is-saida" : d.final ? (neg ? "is-final is-negativo" : "is-final") : "is-total";
        return (
          <div key={d.chave} className={`vf-fin-mesa-cascata__degrau${d.tipo === "total" ? " is-soma" : " is-recuo"}`} role="listitem" data-degrau={d.chave}>
            <span className="vf-fin-mesa-cascata__rotulo">{d.tipo === "saida" ? `(−) ${d.rotulo}` : d.rotulo}</span>
            <span className="vf-fin-mesa-cascata__trilho" aria-hidden="true">
              {d.barra && <span className={`vf-fin-mesa-cascata__barra ${classe}`} style={{ left: `${d.barra.inicio}%`, width: `${Math.max(d.barra.largura, 0.5)}%` }} />}
            </span>
            <span className={`vf-fin-mesa-cascata__valor${d.valor === null ? " is-pendente" : d.tipo === "saida" ? " is-negativo" : d.final ? (neg ? " is-negativo" : " is-positivo") : ""}`}>
              {d.valor === null ? "—" : formatarValor(d.tipo === "saida" ? -Math.abs(d.valor) : d.valor, "moeda")}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * @param {object} props
 * @param {object|null} props.summary     summary gravado (planilha ou API que não reabriu)
 * @param {Array|null} [props.composicao] composição gravada (documento sem summary)
 * @param {string} props.periodoLabel
 * @param {string|null} [props.origemTexto]
 * @param {Function|null} [props.onNovaVersaoApi]
 * @param {import("react").ReactNode} [props.aviso]
 */
export function ResultadoLegado({ summary = null, composicao = null, periodoLabel, origemTexto = null, onNovaVersaoApi = null, onBaixarPlanilha = null, onDetalhes = null, aviso = null }) {
  const modelo = summary ? modeloDoResumo(summary, { origemTexto }) : modeloDaComposicao(composicao || [], { origemTexto });
  const acoes =
    onNovaVersaoApi || onBaixarPlanilha || onDetalhes ? (
      <>
        {onDetalhes ? (
          <VFButton size="sm" variant="ghost" onClick={onDetalhes}>
            Detalhes
          </VFButton>
        ) : null}
        {onBaixarPlanilha ? (
          <VFButton size="sm" variant="ghost" onClick={onBaixarPlanilha}>
            Baixar planilha
          </VFButton>
        ) : null}
        {onNovaVersaoApi ? (
          <VFButton size="sm" variant="secondary" onClick={onNovaVersaoApi}>
            Gerar nova versão pela API
          </VFButton>
        ) : null}
      </>
    ) : null;
  return (
    <div className="vf-stack" data-testid="resultado-legado">
      <PainelResultado modelo={modelo} periodoLabel={periodoLabel} acoes={acoes} testId="kpis-processamento" />
      {aviso}
      <section className="vf-card vf-fin-mesa-cascata vf-fin-sv3-cascata" aria-label="Composição gravada">
        <header className="vf-fin-mesa-cascata__cabecalho">
          <div>
            <h3 className="vf-fin-mesa__titulo">Composição gravada</h3>
            <p className="vf-fin-mesa__descricao">
              {modelo.origem.tipo === "api"
                ? "Os números gravados no fechamento (o detalhamento por pedido não reabriu)."
                : "Como o documento foi calculado e gravado — sem recálculo. Indicadores que o motor anterior não registrava aparecem como “—”."}
            </p>
          </div>
        </header>
        {summary ? (
          <CascataGravada summary={summary} />
        ) : (composicao || []).length ? (
          <div className="vf-fin-mesa-cascata__degraus" role="list">
            {composicao.map((item, idx) => (
              <div key={item.chave || idx} className="vf-fin-mesa-cascata__degrau is-recuo" role="listitem">
                <span className="vf-fin-mesa-cascata__rotulo">{item.rotulo || item.chave || "—"}</span>
                <span className="vf-fin-mesa-cascata__trilho" aria-hidden="true" />
                <span className="vf-fin-mesa-cascata__valor">{valorDoItem(item)}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="vf-field__hint">O documento não registrou a composição do resultado.</p>
        )}
      </section>
    </div>
  );
}
