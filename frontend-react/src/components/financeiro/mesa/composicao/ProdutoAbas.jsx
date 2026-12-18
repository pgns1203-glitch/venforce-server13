// Produto expandido: Composição · Pedidos · Variações · Comparação.
import { useState } from "react";
import { VFTabs } from "../../../ui/VFTabs/index.js";
import { useConsultaComposicao } from "./contexto.jsx";
import { EstadoConsulta, MemoriaDeCalculo, TabelaComponentes, inteiro, moeda, pct, tomDe } from "./partes.jsx";
import { ListaPedidos } from "./ListaPedidos.jsx";
import { ComparacaoDoProduto } from "./Comparacao.jsx";

export function ProdutoAbas({ itemId, modelId }) {
  const [aba, setAba] = useState("composicao");
  const model = modelId || "";
  const consulta = useConsultaComposicao("produto", { produto: { itemId, modelId: model } });
  const d = consulta.dados;
  const variacoes = d?.variacoes || [];
  return (
    <div className="vf-fin-comp-produto" data-testid="produto-abas">
      <VFTabs
        ariaLabel="Seções do produto" value={aba} onValueChange={(v) => setAba(String(v))}
        tabs={[["composicao", "Composição"], ["pedidos", d ? `Pedidos (${inteiro(d.resumo.pedidos + d.foraDoResultado)})` : "Pedidos"], ["variacoes", d ? `Variações (${variacoes.length})` : "Variações"], ["comparacao", "Comparação"]].map(([value, label]) => ({ value, label }))}
      />
      {aba === "pedidos" ? <ListaPedidos produto={{ itemId, modelId: model }} /> : (
        <EstadoConsulta consulta={consulta}>
          {(x) => (
            <>
              {aba === "composicao" && (
                <div className="vf-stack vf-stack--sm">
                  <p className="vf-field__hint">
                    {inteiro(x.resumo.pedidos)} pedido(s) e {inteiro(x.resumo.unidades)} unidade(s) no resultado
                    {x.foraDoResultado ? `; ${inteiro(x.foraDoResultado)} pedido(s) fora dele, na aba Pedidos` : ""}.
                    {x.resumo.resultadoAtribuido !== null && x.resumo.despesasAtribuidas ? ` Depois das despesas do mês (${moeda(x.resumo.despesasAtribuidas)}, rateadas pela receita): ${moeda(x.resumo.resultadoAtribuido)}.` : ""}
                  </p>
                  <TabelaComponentes componentes={x.componentes} />
                  <details className="vf-fin-sv3-detalhe"><summary>Memória de cálculo</summary><MemoriaDeCalculo equacoes={x.equacoes} /></details>
                </div>
              )}
              {aba === "variacoes" && (
                <div className="vf-table-wrap">
                  <table className="vf-table vf-table--compact">
                    <thead><tr><th scope="col">Variação</th><th scope="col">SKU</th><th scope="col" className="vf-num">Un.</th><th scope="col" className="vf-num">Receita</th><th scope="col" className="vf-num">Repasse</th><th scope="col" className="vf-num">Repasse %</th><th scope="col" className="vf-num">CMV</th><th scope="col" className="vf-num">Imposto</th><th scope="col" className="vf-num">LC</th><th scope="col" className="vf-num">MC</th></tr></thead>
                    <tbody>
                      {x.variacoes.map((v) => (
                        <tr key={v.modelId || "-"} className={(v.modelId || "") === model ? "row--selected" : undefined}>
                          <th scope="row">{v.variacao || "Única"}{v.modelId ? <span className="vf-field__hint vf-mono"> Model {v.modelId}</span> : null}</th><td className="vf-mono">{v.sku || "—"}</td>
                          <td className="vf-num">{inteiro(v.unidades)}</td><td className="vf-num">{moeda(v.receita)}</td><td className="vf-num">{moeda(v.repasse)}</td><td className="vf-num">{pct(v.repassePct)}</td><td className="vf-num">{moeda(v.cmv)}</td><td className="vf-num">{moeda(v.imposto)}</td><td className={`vf-num${tomDe(v.lc)}`}>{moeda(v.lc)}</td><td className="vf-num">{pct(v.mc)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {aba === "comparacao" && <ComparacaoDoProduto itemId={itemId} modelId={model} variacoes={x.variacoes} />}
            </>
          )}
        </EstadoConsulta>
      )}
    </div>
  );
}
