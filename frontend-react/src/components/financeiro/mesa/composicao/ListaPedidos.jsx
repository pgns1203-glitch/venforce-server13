// Lista de pedidos da composição (fechamento inteiro ou um produto): busca,
// recortes, ordenação e página no servidor. Todo ID é inteiro e copiável.
import { useState } from "react";
import { formatarDataHora } from "../../../../utils/dates.js";
import { useConsultaComposicao } from "./contexto.jsx";
import { EstadoConsulta, IdPedido, inteiro, moeda, pct, tomDe } from "./partes.jsx";

export const GRUPOS = [
  ["Participação", [["todos", "Todos os pedidos"], ["participantes", "No resultado"], ["fora", "Fora do resultado"], ["concluidas", "Concluídas"], ["validas", "Vendas válidas"], ["diferenca_visoes", "Válidas ainda não concluídas"], ["em_andamento", "Em andamento"]]],
  ["Eventos", [["pagos", "Pagos"], ["nao_pagos", "Sem pagamento"], ["canceladas", "Cancelados"], ["canceladas_pagas", "Cancelados após o pagamento"], ["canceladas_nao_pagas", "Cancelados sem pagamento"], ["devolucoes", "Com devolução"], ["devolucao_integral", "Devolução integral"], ["mediacao", "Devolução ou mediação em andamento"], ["reembolsos", "Com reembolso"]]],
  ["Repasse e taxas", [["liquidados", "Repasse liberado"], ["previstos", "Repasse previsto"], ["com_afiliados", "Com afiliados"], ["com_recarga", "Com recarga ou serviço técnico"], ["comissao_zero", "Comissão zero"], ["comissao_maxima", "Comissão máxima observada"], ["comissao_atipica", "Comissão fora do padrão observado"], ["residuo", "Com componente não identificado"]]],
  ["Margem", [["sem_custo", "Sem custo"], ["margem_negativa", "Margem negativa"], ["margem_baixa", "Margem de 0% a 5%"], ["margem_intermediaria", "Margem de 5% a 20%"], ["margem_alta", "Margem de 20% a 40%"], ["margem_excepcional", "Margem acima de 40%"], ["amostra", "Amostra de 20 pedidos"]]],
];

// Na lista os valores vão sem "R$" (dito no rodapé): repasse e LC cabem sem rolar.
const valor = (v) => moeda(v).replace(/R\$\s?/, "");

const COLUNAS = [
  { id: "criado", rotulo: "Criado em", render: (p) => <span title={formatarDataHora(p.criado)}>{formatarDataHora(p.criado).replace(/\/\d{4},?/, "")}</span>, ordem: true, texto: true },
  { id: "classe", rotulo: "Situação", render: (p) => <>{p.classe}{p.situacao === "previsto" && p.participa ? <small className="vf-field__hint"> · previsto</small> : null}</>, texto: true },
  { id: "variacao", rotulo: "Variação", render: (p) => p.variacao || "—", texto: true, soProduto: true },
  { id: "unidades", rotulo: "Qtd.", render: (p) => inteiro(p.unidades), ordem: true },
  { id: "preco", rotulo: "Preço un.", render: (p) => valor(p.preco), ordem: true, soProduto: true },
  { id: "receita", rotulo: "Receita", render: (p) => valor(p.receita), ordem: true },
  { id: "taxas", rotulo: "Taxas", render: (p) => valor(p.taxas), ordem: true },
  { id: "frete", rotulo: "Frete (saldo)", render: (p) => valor(p.frete), ordem: true, opcional: true },
  { id: "afiliados", rotulo: "Afiliados", render: (p) => valor(p.afiliados), ordem: true },
  { id: "repasse", rotulo: "Repasse", render: (p) => valor(p.repasse), ordem: true },
  { id: "lc", rotulo: "LC", render: (p) => valor(p.lc), ordem: true, tom: true },
  { id: "mc", rotulo: "MC", render: (p) => pct(p.mc), ordem: true, tom: true },
  { id: "cmv", rotulo: "CMV", render: (p) => valor(p.cmv), ordem: true },
  { id: "imposto", rotulo: "Imposto", render: (p) => valor(p.imposto), ordem: true },
  { id: "bruto", rotulo: "Antes do cupom", render: (p) => valor(p.bruto), ordem: true, opcional: true },
  { id: "comissaoPct", rotulo: "Comissão %", render: (p) => pct(p.comissaoPct), ordem: true, opcional: true },
  { id: "outros", rotulo: "Outros no repasse", render: (p) => valor(p.outros), opcional: true },
  { id: "skus", rotulo: "SKU", render: (p) => p.skus.filter(Boolean).join(", ") || "—", texto: true, opcional: true },
];

export function ListaPedidos({ produto = null, grupoInicial = "todos", porPagina = 25 }) {
  const [filtros, setFiltros] = useState({ grupo: grupoInicial, busca: "", ordem: "criado", direcao: "desc", pagina: 1, valorMin: "", valorMax: "", campoValor: "receita" });
  const [extras, setExtras] = useState([]);
  const mudar = (novo) => setFiltros((f) => ({ ...f, pagina: 1, ...novo }));
  const n = (s) => { const t = String(s).trim(); return t === "" ? null : Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t); };
  const consulta = useConsultaComposicao("pedidos", {
    ...(produto ? { produto } : {}),
    filtros: { ...filtros, porPagina, valorMin: n(filtros.valorMin), valorMax: n(filtros.valorMax) },
  }, { atraso: 200 });
  const d = consulta.dados || (consulta.erro ? null : consulta.anterior);
  const colunas = COLUNAS.filter((c) => (produto || !c.soProduto) && (!c.opcional || extras.includes(c.id)));
  const ids = d ? d.pedidos.map((p) => p.id) : [];
  return (
    <div className="vf-stack vf-stack--sm" data-testid="lista-pedidos-composicao">
      <div className="vf-fin-comp-lista__ferramentas">
        <input type="search" className="vf-input vf-input--sm vf-search" placeholder="ID ou final do ID, SKU, item, model ou valor" aria-label="Buscar pedido" value={filtros.busca} onChange={(e) => mudar({ busca: e.target.value })} />
        <select className="vf-input vf-input--sm" aria-label="Recorte de pedidos" value={filtros.grupo} onChange={(e) => mudar({ grupo: e.target.value })}>
          {GRUPOS.map(([titulo, itens]) => <optgroup key={titulo} label={titulo}>{itens.filter(([id]) => !produto || id !== "diferenca_visoes").map(([id, rotulo]) => <option key={id} value={id}>{rotulo}</option>)}</optgroup>)}
        </select>
        <details className="vf-fin-comp-lista__mais">
          <summary>Valor e colunas</summary>
          <div>
            <label>Faixa de <select className="vf-input vf-input--sm" value={filtros.campoValor} onChange={(e) => mudar({ campoValor: e.target.value })}><option value="receita">receita</option><option value="repasse">repasse</option><option value="preco">preço unitário</option><option value="lc">LC</option></select></label>
            <span className="vf-cluster"><input className="vf-input vf-input--sm" inputMode="decimal" placeholder="de" aria-label="Valor mínimo" value={filtros.valorMin} onChange={(e) => mudar({ valorMin: e.target.value })} /><input className="vf-input vf-input--sm" inputMode="decimal" placeholder="até" aria-label="Valor máximo" value={filtros.valorMax} onChange={(e) => mudar({ valorMax: e.target.value })} /></span>
            {COLUNAS.filter((c) => c.opcional).map((c) => <label key={c.id}><input type="checkbox" checked={extras.includes(c.id)} onChange={(e) => setExtras(e.target.checked ? [...extras, c.id] : extras.filter((x) => x !== c.id))} /> {c.rotulo}</label>)}
          </div>
        </details>
      </div>
      {consulta.erro || !d ? <EstadoConsulta consulta={consulta}>{() => null}</EstadoConsulta> : (
        <>
          <div className="vf-table-wrap vf-fin-comp-lista" aria-busy={consulta.carregando ? "true" : undefined}>
            <table className="vf-table vf-table--compact">
              <thead>
                <tr>
                  <th scope="col">Pedido</th>
                  {colunas.map((c) => (
                    <th key={c.id} scope="col" className={c.texto ? undefined : "vf-num"} aria-sort={filtros.ordem === c.id ? (filtros.direcao === "asc" ? "ascending" : "descending") : undefined}>
                      {c.ordem ? <button type="button" className="vf-fin-ordenar" onClick={() => mudar({ ordem: c.id, direcao: filtros.ordem === c.id && filtros.direcao === "desc" ? "asc" : "desc" })}>{c.rotulo}</button> : c.rotulo}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.pedidos.map((p) => (
                  <tr key={p.id} data-pedido={p.id} className={p.participa ? undefined : "is-fora"}>
                    <td>
                      <IdPedido id={p.id} lista={ids} />
                      {!produto && <small className="vf-fin-comp-lista__produto" title={p.produto || undefined}>{p.produto || "Produto não identificado"}{p.variacao ? ` · ${p.variacao}` : ""}{p.itens > 1 ? ` +${p.itens - 1}` : ""}</small>}
                    </td>
                    {colunas.map((c) => <td key={c.id} className={c.texto ? "is-texto" : `vf-num${c.tom ? tomDe(p[c.id]) : ""}`}>{c.render(p)}</td>)}
                  </tr>
                ))}
                {!d.pedidos.length && <tr><td colSpan={colunas.length + 1} className="vf-field__hint">Nenhum pedido encontrado.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="vf-fin-comp-lista__rodape">
            <span className="vf-field__hint" data-testid="totais-lista">
              {inteiro(d.total)} pedido(s), {inteiro(d.totais.participantes)} no resultado · receita {moeda(d.totais.receita)} · repasse {moeda(d.totais.repasse)} · LC {moeda(d.totais.lc)} · valores da lista em R$
              {/^comissao_/.test(filtros.grupo) && d.comissoesObservadas.length > 0 && ` · percentuais observados: ${d.comissoesObservadas.map((x) => `${pct(x.percentual, 0)} em ${x.pedidos}`).join(", ")}. Fora do padrão não significa erro.`}
            </span>
            {d.paginas > 1 && (
              <span className="vf-cluster">
                <button type="button" className="vf-btn vf-btn--ghost vf-btn--sm" disabled={d.pagina <= 1} onClick={() => mudar({ pagina: d.pagina - 1 })}>Anterior</button>
                <span className="vf-field__hint">Página {d.pagina} de {d.paginas}</span>
                <button type="button" className="vf-btn vf-btn--ghost vf-btn--sm" disabled={d.pagina >= d.paginas} onClick={() => mudar({ pagina: d.pagina + 1 })}>Próxima</button>
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
