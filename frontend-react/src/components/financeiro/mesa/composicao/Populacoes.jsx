// Do bruto ao resultado: cada grupo de pedidos aparece uma vez e abre a lista.
import { useState } from "react";
import { useComposicao, useConsultaComposicao } from "./contexto.jsx";
import { BotaoCopiar, EstadoConsulta, IdPedido, inteiro, moeda } from "./partes.jsx";
import { ListaPedidos } from "./ListaPedidos.jsx";

// Só consulta o servidor quando o gestor abre: a mesa não fica mais pesada.
export function Populacoes() {
  const ctx = useComposicao();
  const [aberto, setAberto] = useState(false);
  const [grupo, setGrupo] = useState(null);
  const consulta = useConsultaComposicao("populacoes", {}, { habilitado: aberto });
  if (!ctx) return null;
  const abrir = (id) => setGrupo(grupo === id ? null : id);
  const linha = (p, nota = null) => (
    <tr key={p.id} className={grupo === p.id ? "row--selected" : undefined}>
      <th scope="row"><button type="button" className="vf-fin-comp-link" aria-expanded={grupo === p.id} onClick={() => abrir(p.id)} title={p.criterio}>{p.rotulo}</button>{nota && <small className="vf-field__hint">{nota}</small>}</th>
      <td className="vf-num">{inteiro(p.pedidos)}</td><td className="vf-num">{inteiro(p.unidades)}</td><td className="vf-num">{moeda(p.bruto)}</td><td className="vf-num">{moeda(p.receita)}</td><td className="vf-num">{moeda(p.lc)}</td>
    </tr>
  );
  return (
    <section className="vf-stack vf-stack--sm vf-fin-comp-pop" data-testid="populacoes">
      <button type="button" className="vf-btn vf-btn--secondary vf-btn--sm vf-fin-comp-abrir" aria-expanded={aberto} onClick={() => { setAberto(!aberto); setGrupo(null); }}>{aberto ? "Ocultar os pedidos de cada número" : "Ver os pedidos de cada número"}</button>
      <EstadoConsulta consulta={consulta}>
        {(d) => (
          <>
            <div className="vf-table-wrap">
              <table className="vf-table vf-table--compact">
                <thead><tr><th scope="col">Grupo</th><th scope="col" className="vf-num">Pedidos</th><th scope="col" className="vf-num">Unidades</th><th scope="col" className="vf-num">Antes dos cupons</th><th scope="col" className="vf-num">Após cupons</th><th scope="col" className="vf-num">LC</th></tr></thead>
                <tbody>
                  {d.exclusivas.map((p) => linha(p, p.naConcluidas ? "bruto, concluídas e válidas" : p.naProjecao ? "bruto; válidas, se pago" : "só no bruto"))}
                  <tr className="is-total"><th scope="row">Faturamento bruto comercial<small className="vf-field__hint">{d.confere ? "a soma dos grupos confere" : "a soma dos grupos não confere"}</small></th><td className="vf-num">{inteiro(d.total.pedidos)}</td><td className="vf-num">{inteiro(d.total.unidades)}</td><td className="vf-num">{moeda(d.total.bruto)}</td><td className="vf-num">{moeda(d.total.receita)}</td><td /></tr>
                  {d.diferencaVisoes.pedidos > 0 && linha({ ...d.diferencaVisoes, id: "diferenca_visoes", rotulo: "Diferença entre concluídas e válidas" }, "abra para ver a contribuição de cada pedido")}
                </tbody>
                <tbody>
                  <tr className="vf-fin-comp-tabela__bloco"><th scope="rowgroup" colSpan={6}>Eventos (já contados acima)</th></tr>
                  {d.eventos.filter((p) => p.pedidos > 0).map((p) => linha(p))}
                </tbody>
              </table>
            </div>
            <p className="vf-field__hint">{d.nota} Os números vêm da API e podem diferir do painel da Shopee.</p>
          </>
        )}
      </EstadoConsulta>
      {aberto && grupo && <ListaPedidos key={grupo} grupoInicial={grupo} />}
    </section>
  );
}

export function VerificacoesDeIntegridade({ ativo }) {
  const ctx = useComposicao();
  const consulta = useConsultaComposicao("verificacoes", {}, { habilitado: ativo });
  if (!ctx) return null;
  return (
    <section className="vf-stack vf-stack--sm" data-testid="verificacoes-integridade">
      <p className="vf-fin-mesa__rotulo-grupo">Verificações de integridade</p>
      <EstadoConsulta consulta={consulta}>
        {(d) => (
          <ul className="vf-fin-comp-eixos">
            {d.verificacoes.map((v) => (
              <li key={v.id}><span className={`vf-status ${v.ok ? "is-success" : "is-warning"}`}>{v.rotulo}</span> {v.detalhe}
                {v.pedidos.length > 0 && <details><summary>Ver pedidos{v.quantidade > v.pedidos.length ? ` (${v.pedidos.length} de ${v.quantidade})` : ""}</summary><span className="vf-fin-comp-ids">{v.pedidos.map((p) => <IdPedido key={p} id={p} lista={v.pedidos} />)}<BotaoCopiar texto={v.pedidos.join("\n")} rotulo="Copiar todos os IDs" /></span></details>}
              </li>
            ))}
          </ul>
        )}
      </EstadoConsulta>
      <p className="vf-field__hint">As somas provam que o Portal é coerente com os dados recebidos; não substituem a conferência na Shopee.</p>
    </section>
  );
}
