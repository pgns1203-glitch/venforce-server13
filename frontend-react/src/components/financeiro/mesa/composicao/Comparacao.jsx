// Comparação de dois pedidos (ou produtos): diferença por componente e a soma
// que explica o total. Nenhuma causa é inventada: é aritmética do servidor.
import { useState } from "react";
import { useConsultaComposicao } from "./contexto.jsx";
import { EstadoConsulta, comSinal, moeda, tomDe } from "./partes.jsx";

export function ResultadoComparacao({ dados }) {
  const [soDiferentes, setSoDiferentes] = useState(true);
  const { explicacaoRepasse: rep, explicacaoLc: lc } = dados;
  const linhas = dados.linhas.filter((l) => !soDiferentes || l.diferenca || l.papel === "subtotal");
  return (
    <div className="vf-stack vf-stack--sm" data-testid="comparacao-resultado">
      {dados.alertas.length > 0 && (
        <div className="vf-banner is-warning vf-banner--compact" role="status">
          <div className="vf-banner__content">
            <p className="vf-banner__title">Os dois registros não são equivalentes</p>
            <ul className="vf-fin-comp-alertas">{dados.alertas.map((a) => <li key={a.campo}>{a.rotulo}: <strong>{String(a.a ?? "—")}</strong> × <strong>{String(a.b ?? "—")}</strong></li>)}</ul>
          </div>
        </div>
      )}
      {rep.diferenca !== null && (
        <p className="vf-fin-comp-explica">
          Repasse {comSinal(rep.diferenca)}{rep.receita ? <> = receita {comSinal(rep.receita)}</> : rep.causas.length ? " =" : ""}
          {rep.causas.map((c) => <span key={c.id}> {comSinal(c.efeito)} <small>{c.rotulo}</small></span>)}
          {rep.residual ? (dados.porUnidade && Math.abs(rep.residual) <= 0.02 ? <small> · {comSinal(rep.residual)} de arredondamento por unidade</small> : <strong> · sem explicação: {moeda(rep.residual)}</strong>) : null}
          {lc && lc.causas.length > 0 && <><br />LC {comSinal(lc.diferenca)} = repasse {comSinal(lc.repasse)}{lc.causas.map((c) => <span key={c.id}> {comSinal(c.efeito)} <small>{c.rotulo}</small></span>)}</>}
        </p>
      )}
      <div className="vf-table-wrap">
        <table className="vf-table vf-table--compact">
          <thead><tr><th scope="col">Componente</th><th scope="col" className="vf-num">{dados.a.rotulo}</th><th scope="col" className="vf-num">{dados.b.rotulo}</th><th scope="col" className="vf-num">Diferença</th></tr></thead>
          <tbody>
            {linhas.map((l) => (
              <tr key={l.id} className={l.papel === "subtotal" ? "is-total" : undefined}>
                <th scope="row">{l.rotulo}</th><td className="vf-num">{moeda(l.a)}</td><td className="vf-num">{moeda(l.b)}</td><td className={`vf-num${tomDe(l.efeito)}`}>{l.diferenca ? comSinal(l.diferenca) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="vf-field__hint">
        {dados.porUnidade ? "Valores por unidade. " : ""}
        {dados.b.amostra ? `Mediana de ${dados.b.amostra} pedido(s) da mesma variação e quantidade; ${dados.b.excluidos} fora da amostra. Cada componente tem a própria mediana: elas não somam entre si. ` : ""}
        <button type="button" className="vf-fin-comp-link" onClick={() => setSoDiferentes(!soDiferentes)}>{soDiferentes ? "Ver também os componentes iguais" : "Ver só as diferenças"}</button>
      </p>
    </div>
  );
}

export function ComparacaoDoPedido({ pedido, itemId, modelId, umItem }) {
  const [alvo, setAlvo] = useState(umItem ? { tipo: "mediana" } : null);
  const [busca, setBusca] = useState("");
  const [todos, setTodos] = useState(false);
  const candidatos = useConsultaComposicao("pedidos", {
    ...(!todos && itemId ? { produto: { itemId, modelId: modelId || "" } } : {}),
    filtros: { busca, porPagina: 10, ordem: "criado" },
  }, { atraso: 250 });
  const consulta = useConsultaComposicao("comparar", { a: { tipo: "pedido", pedido }, b: alvo }, { habilitado: !!alvo });
  const lista = (candidatos.dados || candidatos.anterior)?.pedidos?.filter((p) => p.id !== pedido && p.repasse !== null) || [];
  return (
    <div className="vf-fin-comp-comparar">
      <div className="vf-stack vf-stack--sm">
        <p className="vf-fin-mesa__rotulo-grupo">Comparar com</p>
        {umItem && <button type="button" className="vf-btn vf-btn--secondary vf-btn--sm" aria-pressed={alvo?.tipo === "mediana"} onClick={() => setAlvo({ tipo: "mediana" })}>Mediana desta variação</button>}
        <input type="search" className="vf-input vf-input--sm vf-search" placeholder="ID, final do ID, SKU ou valor" aria-label="Buscar pedido para comparar" value={busca} onChange={(e) => setBusca(e.target.value)} />
        <label className="vf-field__hint"><input type="checkbox" checked={todos} onChange={(e) => setTodos(e.target.checked)} /> Buscar em todos os produtos</label>
        <ul className="vf-fin-comp-candidatos">
          {lista.map((p) => (
            <li key={p.id}>
              <button type="button" aria-pressed={alvo?.pedido === p.id} onClick={() => setAlvo({ tipo: "pedido", pedido: p.id })}>
                <span className="vf-mono">{p.id}</span><span>{[p.variacao, `${p.unidades} un.`].filter(Boolean).join(" · ")}</span><span>{moeda(p.receita)} → {moeda(p.repasse)}</span>
              </button>
            </li>
          ))}
          {!candidatos.carregando && !lista.length && <li className="vf-field__hint">Nenhum outro pedido encontrado.</li>}
        </ul>
      </div>
      <div>{alvo ? <EstadoConsulta consulta={consulta}>{(d) => <ResultadoComparacao dados={d} />}</EstadoConsulta> : <p className="vf-field__hint">Escolha um pedido da lista.</p>}</div>
    </div>
  );
}

export function ComparacaoDoProduto({ itemId, modelId, variacoes }) {
  const outras = variacoes.filter((v) => (v.modelId || "") !== (modelId || ""));
  const [alvo, setAlvo] = useState(outras[0] ? outras[0].modelId || "" : null);
  const consulta = useConsultaComposicao("comparar", { a: { tipo: "produto", itemId, modelId: modelId || "" }, b: { tipo: "produto", itemId, modelId: alvo } }, { habilitado: alvo !== null });
  if (!outras.length) return <p className="vf-field__hint">Este anúncio não tem outra variação com vendas no período. Para comparar vendas entre si, abra um pedido na aba Pedidos.</p>;
  return (
    <div className="vf-stack vf-stack--sm">
      <label className="vf-cluster"><span className="vf-field__hint">Comparar com a variação</span>
        <select className="vf-input vf-input--sm" value={alvo} onChange={(e) => setAlvo(e.target.value)}>
          {outras.map((v) => <option key={v.modelId || "-"} value={v.modelId || ""}>{[v.variacao, v.sku].filter(Boolean).join(" · ") || v.modelId}</option>)}
        </select>
      </label>
      <EstadoConsulta consulta={consulta}>{(d) => <ResultadoComparacao dados={d} />}</EstadoConsulta>
    </div>
  );
}
