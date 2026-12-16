// frontend-react/src/components/financeiro/mesa/PainelResultado.jsx
//
// Painel único de resultados do fechamento (Financeiro V3). Um só bloco com
// divisórias internas: à esquerda, o que a operação gera — LC e MC em
// destaque — e o resultado após as despesas do período; à direita, uma grade
// 4 × 2 de indicadores. Recebe o modelo de `resultadoUnificado.js` (API,
// planilha ou composição gravada): nada é recalculado aqui.
//
// Modo simulação: com `original`, cada indicador mostra a diferença do
// simulado para o original (R$ ou pontos percentuais) e marca o que mudou.

import { VFTooltip } from "../../ui/VFTooltip/index.js";
import { formatarValor, tomDoValor } from "../shared/ValorFinanceiro.jsx";
import { diferencas } from "../../../utils/financeiro/resultadoUnificado.js";

const vazio = (v) => v === null || v === undefined || !Number.isFinite(Number(v));
export const moeda = (v) => formatarValor(vazio(v) ? null : Number(v), "moeda");
// MC e margens: 2 casas (como no motor); cobertura vem em pontos (0–100).
export const fracao = (v) => (vazio(v) ? "—" : `${(Number(v) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`);
const pontos = (v) => (vazio(v) ? "—" : `${Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`);
const qtd = (v) => Number(v || 0).toLocaleString("pt-BR");

function textoDelta(d, tipo) {
  if (vazio(d)) return null;
  const sinal = d > 0 ? "+" : "−";
  if (tipo === "fracao") return `${sinal}${Math.abs(d * 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} p.p.`;
  if (tipo === "pontos") return `${sinal}${Math.abs(d).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} p.p.`;
  return `${sinal}${moeda(Math.abs(d))}`;
}

function Dica({ texto, children }) {
  if (!texto) return children;
  return (
    <VFTooltip content={texto}>
      <span className="vf-fin-pr__dica" tabIndex={0}>
        {children}
      </span>
    </VFTooltip>
  );
}

// Uma célula da grade: rótulo (com dica), valor, uma linha de apoio.
function Indicador({ chave, rotulo, dica, valor, tipo = "moeda", apoio = null, extra = null, delta = null, ausente = null, tom = null }) {
  const formatado = tipo === "fracao" ? fracao(valor) : tipo === "pontos" ? pontos(valor) : moeda(valor);
  const semValor = vazio(valor);
  const dt = delta !== null && delta !== undefined ? textoDelta(delta, tipo) : null;
  // Sentido "bom" do delta: custo maior é ruim.
  const ruim = ["cmv", "impostos", "ads", "tacos", "tacox"].includes(chave) ? delta > 0 : delta < 0;
  return (
    <div className={`vf-fin-pr__ind${dt ? " is-alterado" : ""}${tom ? ` is-${tom}` : ""}`} data-ind={chave} data-kpi={chave}>
      <span className="vf-fin-pr__rotulo">
        <Dica texto={dica}>{rotulo}</Dica>
      </span>
      {semValor ? (
        <VFTooltip content={ausente}>
          <span className="vf-fin-pr__valor is-ausente" tabIndex={0} aria-label={`${rotulo}: indisponível — ${ausente || "sem valor"}`}>
            —
          </span>
        </VFTooltip>
      ) : (
        <span className="vf-fin-pr__valor">{formatado}</span>
      )}
      {dt ? <span className={`vf-fin-pr__delta ${ruim ? "is-ruim" : "is-bom"}`} data-delta={chave}>{dt}</span> : apoio ? <span className="vf-fin-pr__apoio">{apoio}</span> : null}
      {extra}
    </div>
  );
}

/**
 * @param {object} props
 * @param {object} props.modelo     modelo de resultadoUnificado.js (o que está em tela)
 * @param {object} [props.original] modelo do fechamento oficial (modo simulação)
 * @param {string} props.periodoLabel
 * @param {object} [props.outraVisao] { rotulo, resultado } da outra visão, quando lida
 * @param {import("react").ReactNode} [props.acoes] ações à direita do cabeçalho
 */
export function PainelResultado({ modelo, original = null, periodoLabel, outraVisao = null, acoes = null, testId = "painel-resultado" }) {
  if (!modelo) return null;
  const i = modelo.ind || {};
  const d = original ? diferencas(modelo, original) : {};
  const aus = modelo.motivoAusente;
  const tomFinal = tomDoValor(i.resultado);
  const resultadoPendente = vazio(i.resultado);
  const despesasTxt = modelo.despesas.length
    ? `LC ${moeda(i.lc)} − ${modelo.despesas.map((x) => `${x.rotuloCurto} ${moeda(x.valor)}`).join(" − ")}`
    : "Nenhuma despesa complementar informada: resultado = LC";
  const cobTom = modelo.faixaCobertura?.tom || null;
  const deltaVisao = outraVisao && !resultadoPendente && !vazio(outraVisao.resultado) ? Number(i.resultado) - Number(outraVisao.resultado) : null;

  return (
    <section className={`vf-fin-pr${original ? " is-simulando" : ""}`} aria-label={`Resultado do fechamento · ${periodoLabel}`} data-testid={testId} data-origem={modelo.origem?.tipo}>
      <header className="vf-fin-pr__cabeca">
        <span className="vf-fin-pr__titulo">
          {original ? "Cenário simulado" : "Resultado"} · {periodoLabel}
          {modelo.rotulos?.vendas ? <span className="vf-fin-pr__visao"> · {modelo.rotulos.vendas}</span> : null}
        </span>
        <VFTooltip content={[modelo.origem?.metodologia, modelo.origem?.detalhe].filter(Boolean).join(" · ") || null}>
          <span className={`vf-fin-pr__origem is-${modelo.origem?.tipo}`} tabIndex={0} data-testid="origem-documento">
            {modelo.origem?.rotulo}
            {modelo.origem?.tipo !== "api" ? <span className="vf-fin-pr__origem-met"> · {modelo.origem?.metodologia}</span> : null}
          </span>
        </VFTooltip>
        {modelo.origem?.detalhe ? (
          <span className="vf-fin-pr__fonte" title={modelo.origem.detalhe}>
            {modelo.origem.detalhe}
          </span>
        ) : null}
        {acoes ? <span className="vf-fin-pr__acoes">{acoes}</span> : null}
      </header>

      <div className="vf-fin-pr__corpo">
        <div className="vf-fin-pr__principal">
          <div className="vf-fin-pr__contribuicao">
            <Indicador
              chave="lc"
              rotulo="Lucro de contribuição"
              dica="Repasse − CMV − impostos, só das vendas com custo. É o que a operação gera antes das despesas do período (Ads, FULL, afiliados)."
              valor={i.lc}
              delta={d.lc}
              ausente={aus}
              tom={tomDoValor(i.lc) === "negativo" ? "negativo" : "destaque"}
            />
            <Indicador
              chave="mc"
              rotulo="Margem de contribuição"
              dica={`LC ÷ receita com custo${vazio(i.receitaComCusto) ? "" : ` (${moeda(i.receitaComCusto)})`}.`}
              valor={i.mc}
              tipo="fracao"
              delta={d.mc}
              ausente={aus}
              tom="destaque"
            />
          </div>
          <div className={`vf-fin-pr__final is-${resultadoPendente ? "pendente" : tomFinal}`} data-ind="resultado" data-kpi="finalResult">
            <span className="vf-fin-pr__rotulo">
              <Dica texto={despesasTxt}>{modelo.rotuloResultado}</Dica>
            </span>
            <span className="vf-fin-pr__final-linha">
              <span className="vf-fin-pr__final-valor">
                {resultadoPendente && modelo.origem?.tipo !== "composicao" && modelo.origem?.tipo !== "planilha" ? (
                  <VFTooltip content={modelo.despesasPendentes?.length ? `Falta: ${modelo.despesasPendentes.join(", ")}` : aus}>
                    <span tabIndex={0}>Pendente</span>
                  </VFTooltip>
                ) : (
                  moeda(i.resultado)
                )}
              </span>
              <span className="vf-fin-pr__final-margem" data-ind="margemFinal">
                <Dica texto="Resultado ÷ receita com custo.">margem {fracao(i.margemFinal)}</Dica>
              </span>
            </span>
            {d.resultado !== undefined ? (
              <span className={`vf-fin-pr__delta ${d.resultado < 0 ? "is-ruim" : "is-bom"}`} data-delta="resultado">
                {textoDelta(d.resultado)} vs. oficial{d.margemFinal !== undefined ? ` · ${textoDelta(d.margemFinal, "fracao")}` : ""}
              </span>
            ) : deltaVisao !== null ? (
              <span className="vf-fin-pr__apoio" data-testid="delta-visoes">
                {deltaVisao >= 0 ? "+" : "−"}
                {moeda(Math.abs(deltaVisao))} vs. {outraVisao.rotulo} · {moeda(outraVisao.resultado)}
              </span>
            ) : null}
          </div>
        </div>

        <div className="vf-fin-pr__grade">
          <Indicador
            chave="bruto"
            rotulo="Faturamento bruto comercial"
            dica="Todos os pedidos do mês (pela data do pedido), antes dos cupons do vendedor — inclusive os depois cancelados ou devolvidos. Não é receita reconhecida."
            valor={i.bruto}
            apoio={i.brutoPedidos !== null ? `${qtd(i.brutoPedidos)} pedidos${i.brutoAposCupons !== null ? ` · ${moeda(i.brutoAposCupons)} após cupons` : ""}` : null}
            ausente={aus}
          />
          <Indicador
            chave="receita"
            rotulo={modelo.rotulos?.receita || "Receita"}
            dica={modelo.origem?.tipo === "api" ? "Receita das vendas da visão, após os cupons do vendedor. É a base do LC e da cobertura." : null}
            valor={i.receita}
            delta={d.receita}
            apoio={
              i.receitaPedidos !== null
                ? `${qtd(i.receitaPedidos)}${i.brutoPedidos ? ` de ${qtd(i.brutoPedidos)}` : ""} pedidos${!vazio(i.bruto) && !vazio(i.receitaAntesCupons) && i.bruto > 0 ? ` · ${fracao(i.receitaAntesCupons / i.bruto)} do bruto` : ""}`
                : null
            }
            ausente={aus}
          />
          <Indicador
            chave="receitaLiquida"
            rotulo="Receita líquida"
            dica={modelo.origem?.tipo === "api" ? "Repasse da Shopee: receita após comissões, taxas, frete e cupons (já descontados pela Shopee)." : "Receita após taxas e reembolsos, como gravada pelo motor anterior."}
            valor={i.receitaLiquida}
            delta={d.receitaLiquida}
            apoio={modelo.origem?.tipo === "api" ? "repasse Shopee" : null}
            ausente={aus}
          />
          <Indicador
            chave="cobertura"
            rotulo="Cobertura de custos"
            dica="Receita com custo ÷ receita da visão. Abaixo de 80% o LC não representa a operação."
            valor={i.cobertura}
            tipo="pontos"
            delta={d.cobertura}
            tom={cobTom === "danger" ? "alerta" : null}
            apoio={!vazio(i.receitaSemCusto) && i.receitaSemCusto > 0 ? `${moeda(i.receitaSemCusto)} sem custo` : !vazio(i.cobertura) ? "toda a receita tem custo" : null}
            extra={modelo.faixaCobertura && !d.cobertura ? <span className={`vf-status is-${modelo.faixaCobertura.tom} vf-fin-pr__faixa`}>{modelo.faixaCobertura.rotulo}</span> : null}
            ausente={aus}
          />
          <Indicador chave="ads" rotulo="Investimento em Ads" dica="Consumo de Ads da competência informado no fechamento." valor={i.ads} delta={d.ads} apoio={vazio(i.ads) ? null : "consumo no mês"} ausente="Ads não informado neste fechamento" />
          <Indicador chave="tacos" rotulo="TACOS" dica="Ads ÷ receita da visão." valor={i.tacos} tipo="fracao" delta={d.tacos} ausente="sem Ads informado" />
          <Indicador
            chave="tacox"
            rotulo="TACOX"
            dica={modelo.despesas.some((x) => x.chave === "venforce") ? "Ads + Venforce + afiliados ÷ receita (metodologia deste documento)." : "Ads + afiliados ÷ receita."}
            valor={i.tacox}
            tipo="fracao"
            delta={d.tacox}
            apoio={!vazio(i.tacox) && !vazio(i.tacos) && Math.abs(i.tacox - i.tacos) < 0.00005 ? "igual ao TACOS: sem afiliados" : null}
            ausente="sem Ads informado"
          />
          <Indicador
            chave="cmv"
            rotulo="CMV + impostos"
            dica="Custo dos produtos vendidos (base de custos) e impostos estimados (alíquota da base × receita)."
            valor={vazio(i.cmv) && vazio(i.impostos) ? null : (i.cmv || 0) + (i.impostos || 0)}
            delta={d.cmv !== undefined || d.impostos !== undefined ? (d.cmv || 0) + (d.impostos || 0) : null}
            apoio={!vazio(i.cmv) ? `CMV ${moeda(i.cmv)} · impostos ${moeda(i.impostos)}` : null}
            ausente={aus}
          />
        </div>
      </div>
    </section>
  );
}
