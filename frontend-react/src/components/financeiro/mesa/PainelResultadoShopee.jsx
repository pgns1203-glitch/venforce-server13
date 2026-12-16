// frontend-react/src/components/financeiro/mesa/PainelResultadoShopee.jsx
//
// Painel de resultados do fechamento Shopee via API (Financeiro V3). Duas linhas
// de cartões:
//   1. resultado operacional — receita da visão, LC e MC (protagonistas);
//   2. após despesas — resultado final (com a composição resumida das despesas),
//      margem final e cobertura de custos.
// Os números vêm prontos do motor (summary); nada é recalculado aqui. A única
// conta da tela é a diferença entre as duas visões, para comparação.

import { formatarValor, tomDoValor } from "../shared/ValorFinanceiro.jsx";
import { ehMetodologia20, visaoDoResumoShopee } from "../../../utils/financeiro/composicaoShopee.js";

const vazio = (v) => v === null || v === undefined || v === "" || !Number.isFinite(Number(v));
const moeda = (v) => formatarValor(vazio(v) ? null : Number(v), "moeda");
export const mc2 = (v) => (vazio(v) ? "—" : `${(Number(v) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`);
const pct = (v) => (vazio(v) ? "—" : `${Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`);
const qtd = (n) => Number(n || 0).toLocaleString("pt-BR");

export const FAIXA_COBERTURA = {
  utilizavel: { rotulo: "Utilizável", tom: "is-success" },
  parcial: { rotulo: "Parcial", tom: "is-warning" },
  nao_representativa: { rotulo: "NÃO representativa", tom: "is-danger" },
  sem_receita: { rotulo: "Sem receita concluída", tom: "is-warning" },
};

function Cartao({ chave, rotulo, valor, apoio = null, extra = null, tom = null, destaque = false, className = "" }) {
  return (
    <div className={`vf-fin-sv3-cartao${destaque ? " is-destaque" : ""}${tom ? ` is-${tom}` : ""} ${className}`.trim()} data-kpi={chave}>
      <span className="vf-fin-sv3-cartao__rotulo">{rotulo}</span>
      <span className="vf-fin-sv3-cartao__valor vf-fin-mesa-kpi__valor">{valor}</span>
      {apoio && <span className="vf-fin-sv3-cartao__apoio">{apoio}</span>}
      {extra}
    </div>
  );
}

/**
 * @param {object} props
 * @param {object} props.summary  summary do motor (visão em tela)
 * @param {string} props.periodoLabel
 * @param {string} props.origem  metadados técnicos (salvo em, fontes, versão do cálculo)
 * @param {object | null} [props.outraVisao]  summary da outra visão, quando já disponível
 */
export function PainelResultadoShopee({ summary, periodoLabel, origem, outraVisao = null }) {
  const s = summary || {};
  const x = s.shopee || {};
  const { resultado: c, vendas, receita, projetado } = visaoDoResumoShopee(s);
  const bc = x.faturamentoBrutoComercial || {};
  const bp = x.faturamentoPago || {};
  const faixa = FAIXA_COBERTURA[s.coberturaCustos] || FAIXA_COBERTURA.sem_receita;
  const naoRepresentativa = s.coberturaCustos === "nao_representativa";
  const finalPendente = vazio(s.finalResult);
  const pendentes = x.despesasPendentes || [];
  const v20 = ehMetodologia20(s);

  // Composição resumida das despesas após o LC (só as informadas; vazio não desconta).
  const despesas = [
    ["Ads", s.adsTotal],
    ...(v20 ? [["Venforce", s.venforceTotal]] : []),
    ["Afiliados", s.affiliatesTotal],
    ["FULL", s.fullCostTotal],
  ].filter(([, v]) => !vazio(v) && Math.abs(Number(v)) >= 0.005);
  const totalDespesas = despesas.reduce((t, [, v]) => t + Math.abs(Number(v)), 0);

  // Comparação entre as visões: só quando a outra visão já foi lida.
  const so = outraVisao || null;
  const delta = so && !finalPendente && !vazio(so.finalResult) ? Math.round((Number(s.finalResult) - Number(so.finalResult)) * 100) / 100 : null;
  const rotuloOutra = projetado ? "concluídas" : "vendas válidas";

  return (
    <section className="vf-fin-sv3-resultado" aria-label="Resultado do fechamento Shopee pela API" data-testid="kpis-shopee-api">
      <div className="vf-fin-sv3-resultado__linha" data-linha="operacional">
        <span className="vf-fin-sv3-resultado__grupo">Resultado operacional · {vendas} · {periodoLabel}</span>
        <div className="vf-fin-sv3-resultado__cartoes">
          <Cartao
            chave="receitaConcluida"
            rotulo={receita}
            valor={moeda(c.receitaAposCupons)}
            apoio={`${qtd(c.pedidos)} ${vendas} · após cupons`}
            extra={
              <span className="vf-fin-sv3-cartao__complemento">
                <span data-kpi="brutoComercial">Bruto comercial {moeda(bc.aposCupons)} · {qtd(bc.pedidos)} pedidos</span>
                <span data-kpi="faturamentoPago">Pago {moeda(bp.aposCupons)} · {qtd(bp.pedidos)} pagos</span>
              </span>
            }
          />
          <Cartao
            chave="lc"
            destaque
            tom={tomDoValor(c.lc)}
            rotulo="Lucro de contribuição"
            valor={moeda(c.lc)}
            apoio={naoRepresentativa ? "parcial — não representativo" : "repasse − CMV − impostos"}
          />
          <Cartao
            chave="mc"
            destaque
            tom={naoRepresentativa ? "alerta" : null}
            rotulo="Margem de contribuição"
            valor={mc2(c.mc)}
            apoio={`sobre ${moeda(c.receitaComCusto)} com custo`}
          />
        </div>
      </div>

      <div className="vf-fin-sv3-resultado__linha" data-linha="apos-despesas">
        <span className="vf-fin-sv3-resultado__grupo">Após despesas</span>
        <div className="vf-fin-sv3-resultado__cartoes">
          {finalPendente ? (
            <Cartao
              chave="finalResult"
              className="is-final"
              tom="pendente"
              rotulo={projetado ? "Resultado projetado" : "Resultado final"}
              valor="Pendente"
              apoio={projetado ? "Dados insuficientes para apurar o LC" : `falta ${pendentes.join(", ") || "despesas"} (vazio não é zero)`}
            />
          ) : (
            <Cartao
              chave="finalResult"
              className="is-final"
              tom={tomDoValor(s.finalResult)}
              rotulo={projetado ? "Resultado projetado" : "Resultado final"}
              valor={moeda(s.finalResult)}
              apoio={
                despesas.length
                  ? `LC ${moeda(c.lc)} − ${despesas.map(([r, v]) => `${r} ${moeda(Math.abs(Number(v)))}`).join(" − ")}`
                  : `= LC · nenhuma despesa complementar informada`
              }
              extra={
                delta !== null ? (
                  <span className="vf-fin-sv3-cartao__delta" data-testid="delta-visoes">
                    {delta >= 0 ? "+" : "−"}
                    {moeda(Math.abs(delta))} vs. {rotuloOutra} · {moeda(so.finalResult)}
                  </span>
                ) : null
              }
            />
          )}
          <Cartao
            chave="margemFinal"
            rotulo="Margem final"
            valor={mc2(s.finalMarginCalculated)}
            apoio={despesas.length ? `despesas ${moeda(totalDespesas)} · sobre a receita com custo` : "sobre a receita com custo"}
          />
          <Cartao
            chave="cobertura"
            rotulo="Cobertura de custos"
            valor={pct(c.coberturaCustosPercent)}
            apoio={Number(c.receitaSemCusto) > 0 ? `${moeda(c.receitaSemCusto)} sem custo` : "toda a receita tem custo"}
            extra={<span className={`vf-status ${faixa.tom}`}>{projetado && s.coberturaCustos === "sem_receita" ? "Sem receita apurada" : faixa.rotulo}</span>}
          />
        </div>
      </div>

      <div className="vf-fin-sv3-resultado__rodape">
        <details className="vf-fin-sv3-detalhe" data-testid="base-percentuais">
          <summary>Base dos percentuais</summary>
          <dl className="vf-fin-sv3-base">
            <div><dt>MC</dt><dd>LC {moeda(c.lc)} ÷ receita com custo {moeda(c.receitaComCusto)}</dd></div>
            <div><dt>Margem final</dt><dd>resultado {finalPendente ? "pendente" : moeda(s.finalResult)} ÷ receita com custo {moeda(c.receitaComCusto)}</dd></div>
            <div><dt>Cobertura</dt><dd>receita com custo {moeda(c.receitaComCusto)} ÷ {receita.toLowerCase()} {moeda(c.receitaAposCupons)}</dd></div>
          </dl>
        </details>
        <details className="vf-fin-sv3-detalhe" data-testid="origem-numeros">
          <summary>Origem dos números</summary>
          <p className="vf-fin-sv3-origem">{origem}</p>
        </details>
      </div>
    </section>
  );
}
