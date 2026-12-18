// Ficha individual do pedido: modal amplo, aberta de qualquer ID de pedido.
import { useEffect, useState } from "react";
import { VFDrawer } from "../../../ui/VFDrawer/index.js";
import { VFTabs } from "../../../ui/VFTabs/index.js";
import { formatarDataHora, rotularCompetencia } from "../../../../utils/dates.js";
import { useConsultaComposicao } from "./contexto.jsx";
import { BotaoCopiar, EstadoConsulta, MemoriaDeCalculo, TabelaComponentes, inteiro, moeda, pct, tomDe } from "./partes.jsx";
import { ComparacaoDoPedido } from "./Comparacao.jsx";
import { Conferencia } from "./Conferencia.jsx";

const ABAS = [["composicao", "Composição"], ["memoria", "Memória de cálculo"], ["tempo", "Linha do tempo"], ["evidencias", "Evidências"], ["comparacao", "Comparação"], ["conferir", "Conferir cálculo"]];
const REPASSE = { liquidado: ["is-success", "Repasse liberado"], previsto: ["is-warning", "Repasse previsto"], ausente: ["is-info", "Sem dados financeiros"] };

function Cabecalho({ f, identidade }) {
  const r = f.resumo;
  const [tom, rotulo] = REPASSE[f.situacaoRepasse] || REPASSE.ausente;
  return (
    <div className="vf-fin-ficha__cabeca">
      <dl className="vf-fin-ficha__numeros">
        {[["Receita", moeda(r.receita)], ["Repasse", moeda(r.repasse)], ["CMV", moeda(r.cmv)], ["Imposto", moeda(r.imposto)], ["LC", moeda(r.lc), tomDe(r.lc)], ["MC", pct(r.mc), tomDe(r.mc)]].map(([k, v, t = ""]) => <div key={k}><dt>{k}</dt><dd className={t.trim()}>{v}</dd></div>)}
      </dl>
      <p className="vf-fin-ficha__selos">
        <span className="vf-status is-info">{f.classe}</span>
        <span className={`vf-status ${tom}`}>{rotulo}</span>
        {r.afiliados ? <span className="vf-status is-warning">Com afiliado: {moeda(r.afiliados)}</span> : <span className="vf-field__hint">Sem afiliado</span>}
        <span className="vf-field__hint">{f.criterio}</span>
      </p>
      <p className="vf-field__hint">
        Criado em {formatarDataHora(f.criado)} · {rotularCompetencia(identidade.competencia)} · {identidade.visao === "vendas_validas" ? "vendas válidas" : "concluídas"} · extração #{identidade.extracaoId} · {identidade.calculoId ? `versão salva #${identidade.calculoId}` : "resultado não salvo"} · custos: {identidade.baseCustos || "sem base"}{identidade.baseCongelada ? " (congelada)" : ""}
      </p>
    </div>
  );
}

function Itens({ itens, situacaoCusto }) {
  return (
    <div className="vf-table-wrap">
      <table className="vf-table vf-table--compact" aria-label="Itens do pedido">
        <thead><tr><th scope="col">Item</th><th scope="col" className="vf-num">Qtd.</th><th scope="col" className="vf-num">Preço un.</th><th scope="col" className="vf-num">Receita</th><th scope="col" className="vf-num">Repasse</th><th scope="col" className="vf-num">Custo un.</th><th scope="col" className="vf-num">CMV</th><th scope="col" className="vf-num">Imposto</th><th scope="col" className="vf-num">LC</th><th scope="col" className="vf-num">MC</th></tr></thead>
        <tbody>
          {itens.map((i) => (
            <tr key={i.chave}>
              <td><span className="vf-fin-ficha__produto">{i.produto || "—"}{i.variacao ? ` · ${i.variacao}` : ""}</span><span className="vf-field__hint vf-mono">Item {i.itemId}{i.modelId ? ` · Model ${i.modelId}` : ""}{i.sku ? ` · SKU ${i.sku}` : ""}</span></td>
              <td className="vf-num">{inteiro(i.quantidade)}</td><td className="vf-num">{moeda(i.preco)}</td><td className="vf-num">{moeda(i.receita)}</td><td className="vf-num">{moeda(i.repasse)}</td>
              <td className="vf-num">{moeda(i.custo)}</td><td className="vf-num">{moeda(i.cmv)}</td><td className="vf-num" title={i.aliquota !== null ? `${pct(i.aliquota / 100)} sobre ${moeda(i.incidencia)} (preço antes do cupom)` : undefined}>{moeda(i.imposto)}</td>
              <td className={`vf-num${tomDe(i.lc)}`}>{moeda(i.lc)}</td><td className="vf-num">{pct(i.mc)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {situacaoCusto && <p className="vf-field__hint">{situacaoCusto}</p>}
    </div>
  );
}

function Regras({ regras }) {
  if (!regras.length) return null;
  return (
    <section>
      <p className="vf-fin-mesa__rotulo-grupo">Regras de cobrança aplicadas pela Shopee</p>
      <div className="vf-table-wrap">
        <table className="vf-table vf-table--compact">
          <thead><tr><th scope="col">Regra</th><th scope="col">Tipo</th><th scope="col" className="vf-num">Valor líquido</th><th scope="col" className="vf-num">% da receita</th></tr></thead>
          <tbody>{regras.map((r, i) => <tr key={`${r.regra}-${i}`}><td>{r.nome || "Sem nome na API"} <span className="vf-field__hint vf-mono">#{r.regra}</span></td><td>{r.tipo === "comissao" ? "Comissão" : "Serviço"}</td><td className="vf-num">{moeda(r.valor)}</td><td className="vf-num">{pct(r.percentual)}</td></tr>)}</tbody>
        </table>
      </div>
    </section>
  );
}

const PONTO = { ocorreu: "is-ok", previsto: "is-previsto", nao_ocorreu: "is-nao", nao_informado: "is-nao", nao_se_aplica: "is-nao" };
const SEM_DATA = { ocorreu: "data não informada", nao_ocorreu: "não ocorreu", nao_informado: "não informado", nao_se_aplica: "não se aplica", previsto: "previsto" };

function Evidencias({ ev }) {
  return (
    <div className="vf-stack vf-stack--sm">
      <p className="vf-field__hint">{ev.fonte} em {formatarDataHora(ev.extracao.extraidoEm)} (#{ev.extracao.id}{ev.extracao.integral ? ", integral" : ", incompleta"}{ev.extracao.sha256 ? `, sha ${ev.extracao.sha256}…` : ""}).{ev.payout ? ` Liberado: ${moeda(ev.payout.valor)} em ${formatarDataHora(ev.payout.liberadoEm)}.` : ""}</p>
      <div className="vf-table-wrap">
        <table className="vf-table vf-table--compact">
          <thead><tr><th scope="col">Componente</th><th scope="col">Campo da API</th><th scope="col" className="vf-num">Valor original</th><th scope="col" className="vf-num">Usado no cálculo</th></tr></thead>
          <tbody>
            {ev.campos.map((c) => <tr key={c.id}><th scope="row">{c.rotulo}</th><td><code>{c.campo}</code></td><td className="vf-num">{c.original === null ? <span className="vf-field__hint">{/^items/.test(c.campo) ? "soma dos itens" : "derivado"}</span> : moeda(c.original)}</td><td className="vf-num">{moeda(c.processado)}</td></tr>)}
          </tbody>
        </table>
      </div>
      {ev.naoMapeados.length > 0 && <p className="vf-field__hint">Outros campos com valor, sem papel no cálculo: {ev.naoMapeados.map((c) => `${c.campo} = ${moeda(c.valor)}`).join(" · ")}</p>}
      <ul className="vf-field__hint">{ev.transformacoes.map((t) => <li key={t}>{t}</li>)}</ul>
    </div>
  );
}

function Participacao({ p }) {
  return (
    <ul className="vf-fin-comp-eixos">
      {[["Faturamento bruto", p.bruto], ["Concluídas", p.concluidas], ["Vendas válidas", p.validas]].map(([k, x]) => <li key={k}><span className={`vf-status ${x.participa ? "is-success" : "is-info"}`}>{k}: {x.participa ? "entra" : "não entra"}</span> {x.motivo}</li>)}
    </ul>
  );
}

export function FichaPedido({ pedido, abaInicial = "composicao", lista = null, onTrocar, onClose }) {
  const [aba, setAba] = useState(abaInicial);
  const consulta = useConsultaComposicao("ficha", { pedido });
  const pos = lista ? lista.indexOf(pedido) : -1;
  const anterior = pos > 0 ? lista[pos - 1] : null;
  const proximo = pos >= 0 && pos < lista.length - 1 ? lista[pos + 1] : null;
  // Alt + setas percorrem a lista de onde a ficha foi aberta.
  useEffect(() => {
    const tecla = (e) => {
      if (!e.altKey) return;
      const alvo = e.key === "ArrowLeft" ? anterior : e.key === "ArrowRight" ? proximo : null;
      if (alvo) { e.preventDefault(); onTrocar(alvo); }
    };
    document.addEventListener("keydown", tecla);
    return () => document.removeEventListener("keydown", tecla);
  }, [anterior, proximo, onTrocar]);
  const id = consulta.dados?.identidade;
  return (
    <VFDrawer
      title={<span className="vf-fin-ficha__titulo">Pedido <span className="vf-mono">{pedido}</span><BotaoCopiar texto={pedido} /></span>}
      subtitle={id ? `${id.cliente} · ${id.conta} · Shopee · ${rotularCompetencia(id.competencia)}` : "Carregando…"}
      size="lg"
      className="vf-fin-modal vf-fin-ficha"
      onClose={onClose}
      footer={lista && lista.length > 1 ? (
        <div className="vf-fin-ficha__rodape">
          <button type="button" className="vf-btn vf-btn--ghost vf-btn--sm" disabled={!anterior} onClick={() => onTrocar(anterior)} title="Alt + ←">← Anterior</button>
          <span className="vf-field__hint">{pos + 1} de {lista.length} nesta página</span>
          <button type="button" className="vf-btn vf-btn--ghost vf-btn--sm" disabled={!proximo} onClick={() => onTrocar(proximo)} title="Alt + →">Próximo →</button>
        </div>
      ) : null}
    >
      <EstadoConsulta consulta={consulta}>
        {({ ficha: f, identidade }) => {
          const i0 = f.itens[0];
          const semFinanceiro = f.resumo.repasse === null;
          return (
            <div className="vf-stack" data-testid="ficha-pedido">
              <Cabecalho f={f} identidade={identidade} />
              <VFTabs ariaLabel="Seções da ficha" value={aba} onValueChange={(v) => setAba(String(v))} tabs={ABAS.map(([value, label]) => ({ value, label, panelId: "vf-fin-ficha-painel" }))} />
              <div id="vf-fin-ficha-painel" role="tabpanel" className="vf-fin-ficha__corpo">
                {semFinanceiro && aba !== "tempo" ? (
                  <p className="vf-field__hint">A extração não trouxe os dados financeiros deste pedido. Nenhum valor é presumido.</p>
                ) : (
                  <>
                    {aba === "composicao" && (
                      <div className="vf-stack">
                        <Itens itens={f.itens} situacaoCusto={f.itens.length > 1 ? "O repasse do pedido é dividido entre os itens pela receita de cada um." : null} />
                        <TabelaComponentes componentes={f.componentes} />
                        <Regras regras={f.regras} />
                      </div>
                    )}
                    {aba === "memoria" && (
                      <div className="vf-stack">
                        <MemoriaDeCalculo equacoes={f.equacoes} />
                        <p className="vf-field__hint">{f.itens.filter((i) => i.imposto !== null).map((i) => `Imposto${f.itens.length > 1 ? ` de ${i.sku || i.itemId}` : ""}: ${pct(i.aliquota / 100)} × ${moeda(i.incidencia)} (preço antes do cupom) = ${moeda(i.imposto)}`).join(" · ")}</p>
                        <Participacao p={f.participacao} />
                      </div>
                    )}
                    {aba === "tempo" && (
                      <ol className="vf-fin-ficha__tempo">
                        {f.linhaDoTempo.map((e) => <li key={e.id} className={PONTO[e.estado]}><strong>{e.rotulo}</strong><span>{e.data ? formatarDataHora(e.data) : SEM_DATA[e.estado]}</span>{e.detalhe && <small>{e.detalhe}</small>}</li>)}
                      </ol>
                    )}
                    {aba === "evidencias" && (
                      <div className="vf-stack">
                        <ul className="vf-fin-comp-eixos">{f.verificacoes.map((v) => <li key={v.id}><span className={`vf-status ${v.ok ? "is-success" : "is-warning"}`}>{v.rotulo}</span> {v.detalhe}</li>)}</ul>
                        <Evidencias ev={f.evidencias} />
                      </div>
                    )}
                    {aba === "comparacao" && <ComparacaoDoPedido key={pedido} pedido={pedido} itemId={i0?.itemId} modelId={i0?.modelId} umItem={f.itens.length === 1} />}
                    {aba === "conferir" && <Conferencia key={pedido} alvo={{ pedido }} />}
                  </>
                )}
              </div>
            </div>
          );
        }}
      </EstadoConsulta>
    </VFDrawer>
  );
}

