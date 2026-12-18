// frontend-react/src/components/financeiro/mesa/ComposicaoShopee.jsx
//
// Painel lateral de um degrau da cascata do fechamento Shopee via API (E1).
// Três abas: Composição · Pedidos · Origem e cobertura. Tudo vem do resultado
// já processado/gravado (orderRows, ruleRows, detailedRows, summary,
// pendencias) — abrir o painel não chama a Shopee nem o servidor.

import { useMemo, useState } from "react";
import { VFDrawer } from "../../ui/VFDrawer/index.js";
import { VFTabs } from "../../ui/VFTabs/index.js";
import { VFButton } from "../../ui/VFButton/index.js";
import { formatarValor } from "../shared/ValorFinanceiro.jsx";
import { IdPedido } from "./composicao/partes.jsx";
import { formatarDataHora } from "../../../utils/dates.js";
import {
  COMPONENTES_SHOPEE,
  DESCRICAO_ESTADO,
  ROTULO_ESTADO,
  analisarRegras,
  faixasDePreco,
  impostoPorAliquota,
  indexarLinhas,
  pedidosConcluidos,
  pedidosDoComponente,
  pendenciasDoComponente,
  produtosConcluidos,
  r2,
  resumoEstados,
  valorDoPedido,
  ehMetodologia20,
  visaoDoResumoShopee,
} from "../../../utils/financeiro/composicaoShopee.js";

const POR_PAGINA = 15;
const vazio = (v) => v === null || v === undefined || !Number.isFinite(Number(v));
const num = (v) => (vazio(v) ? 0 : Number(v));
const moeda = (v) => formatarValor(v, "moeda");
const pct = (v, casas = 2) =>
  vazio(v) ? "—" : `${(Number(v) * 100).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas })}%`;

function Resumo({ itens }) {
  return (
    <div className="vf-fin-composicao__resumo">
      {itens.filter(Boolean).map((i) => (
        <div key={i.rotulo} className="vf-fin-composicao__numero" data-resumo={i.chave || undefined}>
          <span className="vf-fin-composicao__rotulo">{i.rotulo}</span>
          <span className={`vf-fin-composicao__valor${i.tom ? ` is-${i.tom}` : ""}`}>{i.valor}</span>
          {i.apoio && <span className="vf-field__hint">{i.apoio}</span>}
        </div>
      ))}
    </div>
  );
}

function Estados({ chave, pedidos }) {
  const def = COMPONENTES_SHOPEE[chave];
  const familia = chave === "imposto" ? "imposto" : def.familia;
  const est = useMemo(() => resumoEstados(chave, pedidos), [chave, pedidos]);
  const desc = DESCRICAO_ESTADO[familia];
  if (!desc) return null;
  return (
    <table className="vf-table vf-table--compact" data-testid="composicao-estados">
      <thead>
        <tr>
          <th scope="col">Estado</th>
          <th scope="col" className="vf-num">Pedidos</th>
          <th scope="col" className="vf-num">Valor</th>
        </tr>
      </thead>
      <tbody>
        {Object.keys(desc).map((e) => (
          <tr key={e} data-estado={e}>
            <th scope="row">
              <span className={`vf-status ${ROTULO_ESTADO[e].tom}`}>{ROTULO_ESTADO[e].rotulo}</span>{" "}
              <span className="vf-field__hint">{desc[e]}</span>
            </th>
            <td className="vf-num">{est[e].pedidos.toLocaleString("pt-BR")}</td>
            <td className="vf-num">{e === "ausente" && est[e].pedidos > 0 && def.familia !== "repasse" ? "não calculado" : moeda(est[e].valor)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function TabelaRegras({ tipoRegra, processamento, pedidos }) {
  const regras = useMemo(() => analisarRegras(tipoRegra, processamento?.ruleRows, pedidos), [tipoRegra, processamento, pedidos]);
  if (!regras.length) return <p className="vf-field__hint">A Shopee não detalhou regras deste tipo nos pedidos desta visão.</p>;
  return (
    <table className="vf-table vf-table--compact" data-testid="composicao-regras">
      <thead>
        <tr>
          <th scope="col">Regra Shopee</th>
          <th scope="col" className="vf-num">Pedidos</th>
          <th scope="col" className="vf-num">Valor cobrado</th>
          <th scope="col">Comportamento observado</th>
        </tr>
      </thead>
      <tbody>
        {regras.map((r) => (
          <tr key={r.regra} data-regra={r.regra}>
            <th scope="row" className="vf-mono">{r.regra}{r.nome ? ` · ${r.nome}` : ""}</th>
            <td className="vf-num">{r.pedidos}</td>
            <td className="vf-num">{moeda(r.valor)}</td>
            <td>
              {r.comportamento.tipo === "proporcional" ? (
                <span className="vf-status is-success">
                  {pct(r.comportamento.percentual)} da receita · {r.comportamento.exatos} de {r.comportamento.pedidos} pedidos exatos
                </span>
              ) : r.comportamento.tipo === "variavel" ? (
                <span className="vf-status is-warning">
                  varia por pedido ({pct(r.comportamento.minimo, 1)} a {pct(r.comportamento.maximo, 1)})
                </span>
              ) : (
                <span className="vf-field__hint">sem receita para comparar</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function TabelaFaixas({ chave, pedidos, linhas }) {
  const { faixas, foraDaFaixa } = useMemo(() => faixasDePreco(chave, pedidos, linhas), [chave, pedidos, linhas]);
  if (!faixas.length) return null;
  const mostrarPct = !["receitaAntes", "receitaApos"].includes(chave);
  return (
    <>
      <table className="vf-table vf-table--compact" data-testid="composicao-faixas">
        <thead>
          <tr>
            <th scope="col">Preço unitário</th>
            <th scope="col" className="vf-num">Pedidos</th>
            <th scope="col" className="vf-num">Receita após cupons</th>
            {mostrarPct && <th scope="col" className="vf-num">Valor</th>}
            {mostrarPct && <th scope="col" className="vf-num">% da receita</th>}
          </tr>
        </thead>
        <tbody>
          {faixas.map((f) => (
            <tr key={f.id}>
              <th scope="row">{f.rotulo}</th>
              <td className="vf-num">{f.pedidos}</td>
              <td className="vf-num">{moeda(f.receita)}</td>
              {mostrarPct && <td className="vf-num">{moeda(f.valor)}</td>}
              {mostrarPct && <td className="vf-num">{pct(f.percentual)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {foraDaFaixa > 0 && <p className="vf-field__hint">{foraDaFaixa} pedido(s) sem quantidade ou receita ficam fora das faixas.</p>}
    </>
  );
}

function TabelaProdutos({ chave, processamento }) {
  const [todos, setTodos] = useState(false);
  const produtos = useMemo(() => {
    const ps = produtosConcluidos(processamento?.detailedRows);
    if (chave === "lc") return ps.sort((a, b) => (a.semCusto === b.semCusto ? a.lc - b.lc : a.semCusto ? -1 : 1));
    if (chave === "cmv") return ps.sort((a, b) => (a.semCusto === b.semCusto ? b.cmv - a.cmv : a.semCusto ? -1 : 1));
    return ps.sort((a, b) => b.receitaAposCupons - a.receitaAposCupons);
  }, [chave, processamento]);
  const visiveis = todos ? produtos : produtos.slice(0, 20);
  const semCusto = produtos.filter((p) => p.semCusto).length;
  return (
    <>
      {semCusto > 0 && (
        <p className="vf-field__hint" data-testid="composicao-sem-custo">
          <span className="vf-status is-danger">{semCusto} sem custo</span> CMV, imposto e LC dessas linhas ficam fora do cálculo (não viram zero).
        </p>
      )}
      <table className="vf-table vf-table--compact" data-testid="composicao-produtos">
        <thead>
          <tr>
            <th scope="col">Produto · Item · Model · SKU</th>
            <th scope="col" className="vf-num">Qtd</th>
            {chave === "cmv" && <th scope="col" className="vf-num">Custo un.</th>}
            {chave === "cmv" && <th scope="col" className="vf-num">CMV</th>}
            {chave === "imposto" && <th scope="col" className="vf-num">Receita bruta</th>}
            {chave === "imposto" && <th scope="col" className="vf-num">Alíquota</th>}
            {chave === "imposto" && <th scope="col" className="vf-num">Imposto</th>}
            {chave === "lc" && <th scope="col" className="vf-num">Repasse</th>}
            {chave === "lc" && <th scope="col" className="vf-num">LC</th>}
            {chave === "lc" && <th scope="col" className="vf-num">MC</th>}
            {!["cmv", "imposto", "lc"].includes(chave) && <th scope="col" className="vf-num">Receita após cupons</th>}
          </tr>
        </thead>
        <tbody>
          {visiveis.map((p) => (
            <tr key={p.chave} data-produto={p.chave}>
              <th scope="row" className="vf-fin-composicao__produto">
                <span title={p.produto}>{p.produto || "—"}</span>
                <span className="vf-mono vf-field__hint">{[p.item, p.model, p.sku].filter(Boolean).join(" · ")}</span>
              </th>
              <td className="vf-num">{p.quantidade}</td>
              {chave === "cmv" && <td className="vf-num">{p.semCusto ? <span className="vf-status is-danger">sem custo</span> : moeda(p.custoUnitario)}</td>}
              {chave === "cmv" && <td className="vf-num">{p.semCusto ? "—" : moeda(p.cmv)}</td>}
              {chave === "imposto" && <td className="vf-num">{moeda(p.receitaBruta)}</td>}
              {chave === "imposto" && <td className="vf-num">{p.aliquotas.length ? p.aliquotas.map((a) => `${a.toLocaleString("pt-BR")}%`).join(", ") : "—"}</td>}
              {chave === "imposto" && <td className="vf-num">{p.semCusto ? "—" : moeda(p.imposto)}</td>}
              {chave === "lc" && <td className="vf-num">{moeda(p.repasse)}</td>}
              {chave === "lc" && <td className={`vf-num${p.lc < 0 ? " is-negativo" : ""}`}>{p.semCusto ? "—" : moeda(p.lc)}</td>}
              {chave === "lc" && <td className="vf-num">{pct(p.mc, 1)}</td>}
              {!["cmv", "imposto", "lc"].includes(chave) && <td className="vf-num">{moeda(p.receitaAposCupons)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {produtos.length > 20 && (
        <VFButton size="sm" variant="ghost" onClick={() => setTodos(!todos)}>
          {todos ? "Mostrar só os 20 primeiros" : `Mostrar todos os ${produtos.length} produtos`}
        </VFButton>
      )}
    </>
  );
}

function ComposicaoDoComponente({ chave, degrau, processamento, pedidos, linhas }) {
  const s = processamento?.summary || {};
  const { resultado: c, composicao: k, vendas } = visaoDoResumoShopee(s);
  const def = COMPONENTES_SHOPEE[chave];
  const total = degrau?.valor ?? null;
  const comValor = pedidos.filter((p) => {
    const v = valorDoPedido(chave, p);
    return v !== null && Math.abs(v) >= 0.005;
  }).length;

  if (def.familia === "despesa" || def.familia === "final") {
    const valor = s[def.resumo];
    const pendentes = s.shopee?.despesasPendentes || [];
    return (
      <div className="vf-stack vf-stack--sm">
        <Resumo
          itens={[
            { rotulo: def.titulo, valor: vazio(valor) ? "Não informado" : moeda(def.familia === "despesa" ? -Math.abs(valor) : valor), tom: vazio(valor) ? "pendente" : null },
            { rotulo: "Estado", valor: vazio(valor) ? "Ausente" : "Informado", tom: vazio(valor) ? "pendente" : "positivo" },
          ]}
        />
        {def.familia === "final" ? (
          <p className="vf-fin-composicao__formula" data-testid="composicao-formula">
            Resultado final = LC {moeda(c.lc)} − Ads {vazio(s.adsTotal) ? "(não informado)" : moeda(s.adsTotal)}
            {ehMetodologia20(s) ? ` − Venforce ${vazio(s.venforceTotal) ? "(não informado)" : moeda(s.venforceTotal)}` : ""} − afiliados complementares {vazio(s.affiliatesTotal) ? "(não informado)" : moeda(s.affiliatesTotal)} − FULL{" "}
            {vazio(s.fullCostTotal) ? "(não informado)" : moeda(s.fullCostTotal)}
            {vazio(s.finalResult) ? ` → pendente até informar ${pendentes.join(", ") || "as despesas"}` : ` = ${moeda(s.finalResult)}`}
          </p>
        ) : (
          <p className="vf-field__hint">
            Valor do gestor, gravado junto com o fechamento. Vazio não é descontado.
            {chave === "ads" && !vazio(k.recargaAds) && num(k.recargaAds) !== 0 ? ` A recarga de Ads de ${moeda(k.recargaAds)} já está dentro do repasse.` : ""}
            {chave === "afiliados"
              ? ` Aqui entram só despesas complementares manuais. Afiliados automáticos (AMS)${!vazio(k.afiliados) && num(k.afiliados) !== 0 ? ` de ${moeda(Math.abs(num(k.afiliados)))}` : ""} já estão descontados no repasse, em degrau próprio.`
              : ""}
          </p>
        )}
      </div>
    );
  }

  const resumoItens = [{ chave: "total", rotulo: "Total na cascata", valor: moeda(total) }];
  if (chave !== "residuo") resumoItens.push({ rotulo: "Pedidos com valor", valor: `${comValor.toLocaleString("pt-BR")} de ${pedidos.length.toLocaleString("pt-BR")}` });
  if (chave === "comissao") resumoItens.push({ rotulo: "Líquida (após incentivos)", valor: moeda(k.comissao), apoio: `incentivo Shopee ${moeda(r2(num(k.comissaoBruta) - num(k.comissao)))}` }, { rotulo: "% efetivo (bruta)", valor: pct(num(k.comissaoBruta) / num(c.receitaAposCupons) || null) });
  if (chave === "servico") resumoItens.push({ rotulo: "Líquida", valor: moeda(k.servico) }, { rotulo: "% efetivo (bruta)", valor: pct(num(k.servicoBruto) / num(c.receitaAposCupons) || null) });
  if (["freteReal", "freteComprador", "freteRebate", "freteReverso", "protecaoFrete"].includes(chave))
    resumoItens.push({ rotulo: "Saldo do frete para o vendedor", valor: moeda(r2(num(k.freteComprador) + num(k.freteRebateShopee) - Math.abs(num(k.freteReal)))), apoio: "comprador + subsídio − transporte" });
  if (chave === "cmv" || chave === "imposto" || chave === "lc")
    resumoItens.push({ rotulo: "Cobertura de custos", valor: `${(c.coberturaCustosPercent ?? 0).toLocaleString("pt-BR")}%`, apoio: num(c.receitaSemCusto) > 0 ? `${moeda(c.receitaSemCusto)} sem custo` : "toda a receita com custo" });
  if (chave === "repasse") resumoItens.push({ rotulo: "Liquidado", valor: moeda(c.repasseLiquidado) }, { rotulo: "Previsto", valor: moeda(c.repassePrevisto) });

  return (
    <div className="vf-stack vf-stack--sm">
      <Resumo itens={resumoItens} />
      {chave === "lc" && (
        <p className="vf-fin-composicao__formula" data-testid="composicao-formula">
          LC = repasse com custo {moeda(c.repasseComCusto)} − CMV {moeda(Math.abs(num(c.cmv)))} − impostos {moeda(Math.abs(num(c.imposto)))} = {moeda(c.lc)}
        </p>
      )}
      {chave !== "residuo" && <Estados chave={chave} pedidos={pedidos} />}
      {def.tipoRegra && (
        <>
          <h4 className="vf-fin-composicao__secao">Por regra de cobrança</h4>
          <TabelaRegras tipoRegra={def.tipoRegra} processamento={processamento} pedidos={pedidos} />
        </>
      )}
      {["comissao", "servico", "receitaAntes", "receitaApos", "cupons"].includes(chave) && (
        <>
          <h4 className="vf-fin-composicao__secao">Por faixa de preço unitário</h4>
          <TabelaFaixas chave={chave} pedidos={pedidos} linhas={linhas} />
        </>
      )}
      {chave === "comissao" && (
        <p className="vf-field__hint">A comissão vem da cobrança de cada pedido: quando varia no mesmo preço, nenhum percentual único a representa.</p>
      )}
      {["freteReal", "freteComprador", "freteRebate", "freteReverso", "protecaoFrete"].includes(chave) && <DetalheFrete k={k} vendas={vendas} />}
      {(chave === "residuo" || chave === "repasse") && <ComponentesDoRepasse k={k} pedidos={pedidos} linhas={linhas} />}
      {["cmv", "imposto", "lc", "receitaAntes", "receitaApos"].includes(chave) && (
        <>
          <h4 className="vf-fin-composicao__secao">Por produto</h4>
          {chave === "imposto" && <ImpostoPorAliquota processamento={processamento} />}
          <TabelaProdutos chave={chave} processamento={processamento} />
        </>
      )}
    </div>
  );
}

function ImpostoPorAliquota({ processamento }) {
  const grupos = useMemo(() => impostoPorAliquota(processamento?.detailedRows), [processamento]);
  return (
    <table className="vf-table vf-table--compact" data-testid="composicao-aliquotas">
      <thead>
        <tr>
          <th scope="col">Alíquota da base</th>
          <th scope="col" className="vf-num">Linhas</th>
          <th scope="col" className="vf-num">Receita bruta</th>
          <th scope="col" className="vf-num">Imposto</th>
        </tr>
      </thead>
      <tbody>
        {grupos.map((g) => (
          <tr key={String(g.aliquota)}>
            <th scope="row">{g.aliquota === null ? "—" : `${g.aliquota.toLocaleString("pt-BR")}%`}</th>
            <td className="vf-num">{g.linhas}</td>
            <td className="vf-num">{moeda(g.base)}</td>
            <td className="vf-num">{moeda(g.imposto)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// Frete das vendas concluídas: custo do transporte, quem pagou o quê e o
// saldo que fica para o vendedor. Proteção de frete e frete reverso são
// cobranças à parte (não custo do transporte da venda). Só exibe o que o
// escrow devolveu — nada é estimado aqui.
export function DetalheFrete({ k, vendas = "vendas concluídas" }) {
  const transporte = Math.abs(num(k.freteReal));
  const comprador = num(k.freteComprador);
  const subsidio = num(k.freteRebateShopee);
  const saldo = r2(comprador + subsidio - transporte);
  // final_shipping_fee da Shopee = subsídio − frete real (não inclui o comprador).
  const conferencia = vazio(k.freteFinal) ? null : r2(comprador + num(k.freteFinal));
  const confere = conferencia !== null && Math.abs(conferencia - saldo) < 0.02;
  return (
    <>
      <h4 className="vf-fin-composicao__secao">Frete das {vendas}</h4>
      <table className="vf-table vf-table--compact" data-testid="composicao-frete">
        <tbody>
          <tr><th scope="row">Custo do transporte <span className="vf-field__hint">frete real cobrado pela transportadora</span></th><td className="vf-num">{moeda(vazio(k.freteReal) ? null : -transporte)}</td></tr>
          <tr><th scope="row">Contribuição do comprador <span className="vf-field__hint">frete pago na compra</span></th><td className="vf-num">{moeda(k.freteComprador)}</td></tr>
          <tr><th scope="row">Subsídio de frete Shopee</th><td className="vf-num">{moeda(k.freteRebateShopee)}</td></tr>
          <tr data-linha="saldo-frete"><th scope="row"><strong>Saldo do frete para o vendedor</strong> <span className="vf-field__hint">{saldo < 0 ? "o vendedor arcou com esta parte" : saldo > 0 ? "o vendedor recebeu mais do que o transporte custou" : "transporte coberto exatamente"}</span></th><td className="vf-num"><strong>{moeda(vazio(k.freteReal) ? null : saldo)}</strong></td></tr>
        </tbody>
      </table>
      {conferencia !== null && (
        <p className="vf-field__hint" data-testid="frete-conferencia">
          {confere
            ? `Confere com a Shopee: comprador + final_shipping_fee (${moeda(k.freteFinal)}) = ${moeda(conferencia)}.`
            : `Não confere com a Shopee: comprador + final_shipping_fee = ${moeda(conferencia)} (diferença ${moeda(r2(conferencia - saldo))}). Veja os pedidos em "Outros no repasse".`}
        </p>
      )}
      <h4 className="vf-fin-composicao__secao">Cobranças de frete à parte</h4>
      <table className="vf-table vf-table--compact" data-testid="composicao-frete-apartes">
        <tbody>
          <tr><th scope="row">Proteção de frete <span className="vf-field__hint">taxa do seguro do envio — não é custo de transporte</span></th><td className="vf-num">{moeda(vazio(k.protecaoFrete) ? null : -Math.abs(num(k.protecaoFrete)))}</td></tr>
          <tr><th scope="row">Frete reverso <span className="vf-field__hint">devoluções cobradas do vendedor</span></th><td className="vf-num">{moeda(vazio(k.freteReverso) ? null : -Math.abs(num(k.freteReverso)))}</td></tr>
        </tbody>
      </table>
      <p className="vf-field__hint">Todos já estão dentro do repasse: aparecem para explicar o número, não são descontados de novo.</p>
    </>
  );
}

function ComponentesDoRepasse({ k, pedidos, linhas }) {
  const comResiduo = useMemo(() => pedidosDoComponente("residuo", pedidos, linhas), [pedidos, linhas]);
  const soma = r2(comResiduo.reduce((t, x) => t + num(x.valor), 0));
  const dentro = [
    ["Afiliados AMS (automático)", k.afiliados],
    ["Recarga de Ads no repasse", k.recargaAds],
    ["Frete reverso", k.freteReverso],
    ["Proteção de frete", k.protecaoFrete],
    ["Reembolso ao comprador", k.devolucaoVendedor],
    ["Compensação por extravio", k.compensacaoExtravio],
    ["Cashback em moedas pago pelo vendedor", k.cashbackMoedasVendedor],
  ];
  const fora = [
    ["Cupom Shopee", k.cupomShopee],
    ["Moedas Shopee", k.moedas],
    ["Desconto PIX", k.pix],
    ["Promoção de cartão", k.promocaoCartao],
  ];
  return (
    <>
      <Resumo
        itens={[
          { rotulo: "Pedidos com diferença", valor: comResiduo.length.toLocaleString("pt-BR"), apoio: comResiduo.length ? `somam ${moeda(soma)}` : "repasse conciliado pedido a pedido" },
          { rotulo: "Situação", valor: comResiduo.length ? "A explicar" : "Conciliado", tom: comResiduo.length ? "pendente" : "positivo" },
        ]}
      />
      <h4 className="vf-fin-composicao__secao">Dentro do repasse (o escrow já considera)</h4>
      <table className="vf-table vf-table--compact" data-testid="composicao-repasse-dentro">
        <tbody>
          {dentro.map(([r, v]) => (
            <tr key={r}><th scope="row">{r}</th><td className="vf-num">{moeda(v)}</td></tr>
          ))}
        </tbody>
      </table>
      <h4 className="vf-fin-composicao__secao">Pagos pela Shopee ao comprador — não saem do repasse</h4>
      <table className="vf-table vf-table--compact">
        <tbody>
          {fora.map(([r, v]) => (
            <tr key={r}><th scope="row">{r}</th><td className="vf-num">{moeda(v)}</td></tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

const FILTROS_ESTADO = [
  { id: "todos", rotulo: "Todos" },
  { id: "comprovado", rotulo: "Comprovados" },
  { id: "previsto", rotulo: "Previstos" },
  { id: "ausente", rotulo: "Ausentes" },
];

function PedidosDoComponente({ chave, pedidos, linhas }) {
  const [estado, setEstado] = useState("todos");
  const [busca, setBusca] = useState("");
  const [pagina, setPagina] = useState(0);
  const lista = useMemo(() => pedidosDoComponente(chave, pedidos, linhas, { estado, busca }), [chave, pedidos, linhas, estado, busca]);
  const contagem = useMemo(
    () => Object.fromEntries(FILTROS_ESTADO.map((f) => [f.id, pedidosDoComponente(chave, pedidos, linhas, { estado: f.id }).length])),
    [chave, pedidos, linhas]
  );
  const paginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
  const atual = Math.min(pagina, paginas - 1);
  const visiveis = lista.slice(atual * POR_PAGINA, (atual + 1) * POR_PAGINA);
  const titulo = COMPONENTES_SHOPEE[chave].titulo;
  return (
    <div className="vf-stack vf-stack--sm" data-testid="composicao-pedidos">
      <div className="vf-fin-mesa-produtos__ferramentas">
        <input
          type="search"
          className="vf-input vf-search vf-fin-mesa-produtos__busca"
          placeholder="Pedido, produto, SKU, item ou model"
          aria-label="Buscar pedido do componente"
          value={busca}
          onChange={(e) => { setBusca(e.target.value); setPagina(0); }}
        />
        <div className="vf-fin-mesa-filtros" role="group" aria-label="Filtrar por estado do valor">
          {FILTROS_ESTADO.map((f) => (
            <button key={f.id} type="button" className="vf-fin-mesa-filtros__item" aria-pressed={estado === f.id} onClick={() => { setEstado(f.id); setPagina(0); }}>
              {f.rotulo}
              <span className="vf-fin-mesa-filtros__contagem">{(contagem[f.id] ?? 0).toLocaleString("pt-BR")}</span>
            </button>
          ))}
        </div>
      </div>
      <table className="vf-table vf-table--compact">
        <thead>
          <tr>
            <th scope="col">Pedido</th>
            <th scope="col">Produto</th>
            <th scope="col" className="vf-num">Após cupons</th>
            <th scope="col" className="vf-num">{chave === "residuo" ? "Diferença" : titulo}</th>
            <th scope="col" className="vf-num">Repasse</th>
            <th scope="col">Estado</th>
          </tr>
        </thead>
        <tbody>
          {visiveis.length === 0 && (
            <tr><td colSpan={6} className="vf-field__hint">{chave === "residuo" && estado === "todos" && !busca ? "Nenhum pedido com diferença: o repasse fecha com os componentes da cascata." : "Nenhum pedido neste filtro."}</td></tr>
          )}
          {visiveis.map(({ pedido: p, valor, estado: e }) => {
            const prods = linhas.get(p["ID do pedido"])?.produtos || [];
            return (
              <tr key={p["ID do pedido"]} data-pedido={p["ID do pedido"]}>
                <td><IdPedido id={p["ID do pedido"]} /></td>
                <td className="vf-fin-composicao__produto" title={prods.join(" + ")}>
                  <span>{prods[0] || "—"}</span>
                  {prods.length > 1 && <span className="vf-field__hint"> +{prods.length - 1}</span>}
                </td>
                <td className="vf-num">{moeda(p["Faturamento após cupons"])}</td>
                <td className="vf-num">{valor === null ? "—" : moeda(valor)}</td>
                <td className="vf-num">{moeda(p["Repasse usado"])}</td>
                <td><span className={`vf-status ${ROTULO_ESTADO[e].tom}`}>{ROTULO_ESTADO[e].rotulo}</span></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="vf-cluster" style={{ justifyContent: "space-between" }}>
        <span className="vf-field__hint">
          {lista.length.toLocaleString("pt-BR")} pedido(s){lista.length > POR_PAGINA ? ` · página ${atual + 1} de ${paginas}` : ""}
        </span>
        {paginas > 1 && (
          <span className="vf-cluster">
            <VFButton size="sm" variant="ghost" disabled={atual === 0} onClick={() => setPagina(atual - 1)}>Anterior</VFButton>
            <VFButton size="sm" variant="ghost" disabled={atual >= paginas - 1} onClick={() => setPagina(atual + 1)}>Próxima</VFButton>
          </span>
        )}
      </div>
    </div>
  );
}

function OrigemECobertura({ chave, processamento, salvoEm }) {
  const def = COMPONENTES_SHOPEE[chave];
  const s = processamento?.summary || {};
  const { resultado: c, vendas, projetado } = visaoDoResumoShopee(s);
  const cob = s.cobertura || {};
  const ext = processamento?.extracao || null;
  const base = processamento?.costsBase || null;
  const { proprias, gerais } = pendenciasDoComponente(chave, processamento?.pendencias);
  const fonte =
    def.familia === "despesa" || def.familia === "final"
      ? salvoEm ? `Ajustes gravados no fechamento salvo em ${formatarDataHora(salvoEm)}` : "Ajustes do período informados no processamento"
      : def.familia === "custo"
        ? base ? `Base de custos ${base.nome || base.slug}${salvoEm ? " (congelada no salvamento)" : " (custos atuais da base)"}` : "Sem base de custos vinculada"
        : ext ? `Extração #${ext.id} da API Shopee (app ERP) · ${formatarDataHora(ext.extraidoEm)} · ${ext.pedidosTotal ?? cob.pedidosListados ?? "—"} pedidos · ${ext.integral ? "integral" : "INCOMPLETA"}` : "API Shopee (app ERP)";
  const lista = [...proprias, ...gerais];
  return (
    <dl className="vf-fin-composicao__origem" data-testid="composicao-origem">
      <dt>De onde vem</dt>
      <dd>{def.origem}</dd>
      <dt>Fonte gravada</dt>
      <dd>
        {fonte}
        {def.familia === "lc" && base ? ` · custos: ${base.nome || base.slug}` : ""}
      </dd>
      <dt>Cobertura</dt>
      <dd>
        {def.familia === "despesa" || def.familia === "final"
          ? vazio(s[def.resumo]) ? "Não informado — não descontado." : "Informado."
          : def.familia === "custo" || def.familia === "lc"
            ? `${(c.coberturaCustosPercent ?? 0).toLocaleString("pt-BR")}% da receita ${projetado ? "apurada das vendas válidas" : "concluída"} com custo${num(c.receitaSemCusto) > 0 ? ` · ${moeda(c.receitaSemCusto)} sem custo` : ""}`
            : `${c.pedidosLiquidados ?? 0} de ${c.pedidos ?? 0} ${vendas} com repasse liberado · ${c.pedidosPrevistos ?? 0} previstas · ${c.pedidosSemRepasse ?? 0} sem repasse · extração: ${cob.comEscrow ?? "—"} de ${cob.pedidosListados ?? "—"} pedidos com financeiro`}
      </dd>
      <dt>Pendências e divergências</dt>
      <dd>
        {lista.length === 0 ? (
          <span className="vf-status is-success">nenhuma</span>
        ) : (
          <ul className="vf-fin-composicao__pendencias">
            {lista.slice(0, 30).map((p, i) => (
              <li key={`${p.codigo}-${p.pedido || i}`}>
                <span className={`vf-status ${p.severidade === "bloqueante" ? "is-danger" : "is-warning"}`}>{p.severidade === "bloqueante" ? "Bloqueante" : "Atenção"}</span> {p.mensagem}
              </li>
            ))}
            {lista.length > 30 && <li className="vf-field__hint">E mais {lista.length - 30} — veja Pendências no detalhamento.</li>}
          </ul>
        )}
      </dd>
    </dl>
  );
}

export function PainelComposicaoShopee({ chave, degrau, processamento, periodoLabel, salvoEm = null, onClose }) {
  const { vendas, receita, projetado } = visaoDoResumoShopee(processamento?.summary);
  const def = COMPONENTES_SHOPEE[chave];
  const pedidos = useMemo(() => pedidosConcluidos(processamento?.orderRows), [processamento]);
  const linhas = useMemo(() => indexarLinhas(processamento?.detailedRows), [processamento]);
  const temPedidos = def && def.familia !== "despesa" && def.familia !== "final";
  const [aba, setAba] = useState("composicao");
  if (!def) return null;
  const abas = [
    { value: "composicao", label: "Composição", panelId: "vf-fin-composicao-painel" },
    ...(temPedidos ? [{ value: "pedidos", label: "Pedidos", panelId: "vf-fin-composicao-painel" }] : []),
    { value: "origem", label: "Origem e cobertura", panelId: "vf-fin-composicao-painel" },
  ];
  const titulo = projetado && chave === "receitaAntes" ? receita : def.titulo;
  return (
    <VFDrawer
      title={titulo}
      subtitle={`${periodoLabel} · ${vendas}${salvoEm ? ` · fechamento salvo em ${formatarDataHora(salvoEm)}` : ""}`}
      size="lg"
      className="vf-fin-composicao"
      onClose={onClose}
    >
      <div data-testid="painel-composicao-shopee" data-componente={chave}>
        <VFTabs ariaLabel={`Seções de ${titulo}`} value={aba} onValueChange={(v) => setAba(String(v))} tabs={abas} className="vf-fin-composicao__abas" />
        <div id="vf-fin-composicao-painel" role="tabpanel" className="vf-fin-composicao__corpo">
          {aba === "composicao" && <ComposicaoDoComponente chave={chave} degrau={degrau} processamento={processamento} pedidos={pedidos} linhas={linhas} />}
          {aba === "pedidos" && temPedidos && <PedidosDoComponente chave={chave} pedidos={pedidos} linhas={linhas} />}
          {aba === "origem" && <OrigemECobertura chave={chave} processamento={processamento} salvoEm={salvoEm} />}
        </div>
      </div>
    </VFDrawer>
  );
}
