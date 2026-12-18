// frontend-react/src/components/financeiro/mesa/ResultadoShopeeApi.jsx
//
// Resultado do fechamento Shopee pela API (metodologia shopee-api-calculo/2.0)
// dentro da mesa do Financeiro V3. Hierarquia:
//   1. destaque: resultado final + bruto comercial, pago, receita concluída, LC, MC, cobertura;
//   2. "Da receita ao resultado": a formação do LC das vendas concluídas, com as
//      deduções e créditos que a Shopee já aplicou DENTRO do repasse (nada é
//      descontado duas vezes) e o resíduo de conciliação à vista;
//   3. desempenho comercial: todos os pedidos por classe, perdas, em andamento;
//   4. detalhamento recolhido: pedidos (filtro/busca), regras de cobrança,
//      evidências do repasse, cobertura da extração, pendências.
// Tudo vem da resposta do servidor (o mesmo resultado do Excel); nada é
// recalculado aqui — a cascata só ORGANIZA componentes que o motor somou.
//
// Também exporta StatusShopeeApi (conta autorizada / base) e
// OrigemExtracaoShopee (extração gravada × nova extração) do drawer Preparar.

import { useMemo, useState } from "react";
import { formatarValor } from "../shared/ValorFinanceiro.jsx";
import { VFButton } from "../../ui/VFButton/index.js";
import { formatarDataHora } from "../../../utils/dates.js";
import { GRUPOS_PENDENCIA_SHOPEE, classificarPendenciasShopee } from "../../../utils/financeiro/pendenciasShopeeApi.js";
import { COMPONENTES_SHOPEE, ehMetodologia20, linhaNaVisaoShopee, visaoDoResumoShopee } from "../../../utils/financeiro/composicaoShopee.js";
import { PainelComposicaoShopee } from "./ComposicaoShopee.jsx";
import { PainelResultado } from "./PainelResultado.jsx";
import { modeloDoResumo, ponteDoBrutoShopee } from "../../../utils/financeiro/resultadoUnificado.js";
import { VFTabs } from "../../ui/VFTabs/index.js";
import { useComposicao } from "./composicao/contexto.jsx";
import { ListaPedidos } from "./composicao/ListaPedidos.jsx";
import { IdPedido } from "./composicao/partes.jsx";
import { Populacoes, VerificacoesDeIntegridade } from "./composicao/Populacoes.jsx";


const ORDEM_CLASSES = ["concluida", "emAndamento", "canceladaPaga", "canceladaNaoPaga", "naoPaga", "devolucaoIntegral", "devolucaoEmAndamento"];
const ROTULO_TIPO_REGRA = { comissao: "Comissão", servico: "Taxa de serviço", transacao: "Taxa de transação" };
const POR_PAGINA = 20;

const vazio = (v) => v === null || v === undefined || !Number.isFinite(Number(v));
const num = (v) => (vazio(v) ? 0 : Number(v));
const r2 = (v) => Math.round(v * 100) / 100;
// MC/MC final: fração do motor → "13,64%" (duas casas, sem arredondar a 13,6%).
const mc2 = (v) => (vazio(v) ? "—" : `${(Number(v) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`);
const pct = (v) => (vazio(v) ? "—" : `${Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`);


function Linha({ rotulo, valor, tipo = "moeda", nota = null, forte = false }) {
  return (
    <tr>
      <th scope="row" style={forte ? { fontWeight: 600 } : undefined}>{rotulo}</th>
      <td className="vf-num" style={forte ? { fontWeight: 600 } : undefined}>{formatarValor(valor, tipo)}</td>
      <td className="vf-field__hint">{nota}</td>
    </tr>
  );
}

// Degraus da cascata das vendas concluídas. Cada degrau é um total do motor
// (receita, cupons, componentes do escrow, repasse, CMV, imposto, LC, despesas).
// O resíduo (repasse − soma dos componentes mostrados) aparece explícito como
// "Outros componentes do repasse" — nunca é escondido nem redistribuído.
export function degrausShopee(summary) {
  const s = summary || {};
  const { resultado: c, composicao: k, receita, projetado } = visaoDoResumoShopee(s);
  const passos = [];
  const total = (chave, rotulo, valor, extra = {}) => passos.push({ chave, rotulo, valor, tipo: "total", ...extra });
  const mov = (chave, rotulo, valor, nota) => {
    if (vazio(valor) || Math.abs(Number(valor)) < 0.005) return;
    passos.push({ chave, rotulo, valor: Number(valor), tipo: Number(valor) < 0 ? "saida" : "entrada", nota });
  };

  total("receitaAntes", receita, c.receitaAntesCupons);
  mov("cupons", "(−) Cupons", -num(c.cupons));
  total("receitaApos", "Receita após cupons", c.receitaAposCupons, { soma: true });
  mov("comissao", "(−) Comissão", -num(k.comissaoBruta));
  mov("servico", "(−) Taxa de serviço", -num(k.servicoBruto));
  mov("transacao", "(−) Transação", -Math.abs(num(k.transacao)));
  mov("processamento", "(−) Processamento", -Math.abs(num(k.processamento)));
  mov("freteComprador", "(+) Frete comprador", num(k.freteComprador));
  mov("freteRebate", "(+) Subsídio frete", num(k.freteRebateShopee));
  mov("freteReal", "(−) Frete real", -Math.abs(num(k.freteReal)));
  // Cobranças já dentro do repasse, em degrau próprio (antes caíam em "Outros").
  mov("freteReverso", "(−) Frete reverso", -Math.abs(num(k.freteReverso)));
  mov("protecaoFrete", "(−) Proteção de frete", -Math.abs(num(k.protecaoFrete)));
  mov("afiliadosAms", "(−) Afiliados AMS (automático)", -Math.abs(num(k.afiliados)), "já no repasse");
  mov("recargaAds", "(−) Recarga de Ads no repasse", -Math.abs(num(k.recargaAds)), "já no repasse");
  const mostrados = passos.filter((p) => p.tipo !== "total" && p.chave !== "cupons").reduce((a, p) => a + p.valor, 0);
  const repasse = c.repasse;
  if (!vazio(repasse) && !vazio(c.receitaAposCupons)) {
    const residuo = r2(Number(repasse) - Number(c.receitaAposCupons) - mostrados);
    mov("residuo", "(±) Outros no repasse", residuo, "reembolsos, extravio, ajustes da Shopee — clique para ver os pedidos");
  }
  total("repasse", "Repasse Shopee", repasse, {
    soma: true,
    nota: `liquidado ${formatarValor(c.repasseLiquidado, "moeda")} · previsto ${formatarValor(c.repassePrevisto, "moeda")}`,
  });
  if (projetado && c.receitaSemCusto > 0) {
    total("repasseComCusto", "Repasse com custo, alíquota e financeiro", c.repasseComCusto, { soma: true });
  }
  mov("cmv", "(−) CMV", -num(c.cmv));
  mov("imposto", "(−) Impostos (estimados)", -num(c.imposto), "alíquota da base × receita");
  total("lc", "Lucro de contribuição", c.lc, { soma: true, nota: `MC ${mc2(c.mc)} sobre a receita com custo` });
  // Versão salva na metodologia 2.0: mostra como foi calculada (com taxa
  // Venforce; despesa vazia = pendente). Fechamentos novos: regra vigente.
  const v20 = ehMetodologia20(s);
  const desp = [
    ["ads", "(−) Ads", s.adsTotal],
    ...(v20 ? [["venforce", "(−) Taxa Venforce", s.venforceTotal]] : []),
    ["afiliados", "(−) Afiliados complementares", s.affiliatesTotal],
    ["full", "(−) FULL", s.fullCostTotal],
  ];
  for (const [chave, rotulo, v] of desp) {
    // Despesa opcional: vazio não desconta e não deixa o resultado pendente.
    if (!vazio(v)) mov(chave, rotulo, -Math.abs(Number(v)));
    else if (v20 && chave !== "afiliados") passos.push({ chave, rotulo, valor: null, tipo: "pendente", nota: "não informado" });
  }
  total("final", projetado ? "Resultado projetado" : "Resultado final", s.finalResult, {
    soma: true,
    final: true,
    nota: v20 && vazio(s.finalResult) ? "pendente até Ads, Venforce e FULL (metodologia 2.0 desta versão)" : null,
  });

  // Barras: escala pela maior receita; saídas/entradas partem do total corrente.
  const escala = Math.max(num(c.receitaAntesCupons), num(c.receitaAposCupons), num(repasse), 1);
  let corrente = 0;
  for (const p of passos) {
    if (p.tipo === "total") {
      corrente = num(p.valor);
      p.barra = vazio(p.valor) ? null : { inicio: 0, largura: (Math.abs(corrente) / escala) * 100 };
    } else if (p.tipo === "saida" || p.tipo === "entrada") {
      const de = corrente;
      const ate = corrente + p.valor;
      p.barra = { inicio: (Math.max(Math.min(de, ate), 0) / escala) * 100, largura: (Math.abs(p.valor) / escala) * 100 };
      corrente = ate;
    } else {
      p.barra = null;
    }
  }
  return passos;
}

// Linha da cascata: a linha inteira abre a composição (clique); o rótulo é o
// botão acessível (teclado/leitor de tela) — mesmo comportamento.
function DegrauShopee({ d, onAbrir, recuo = false, semRotulo = false }) {
  const negativo = d.valor !== null && d.valor < 0;
  const clicavel = !!onAbrir && !!COMPONENTES_SHOPEE[d.chave];
  const classe = d.tipo === "saida" ? "is-saida" : d.tipo === "entrada" ? "is-entrada" : d.final ? (negativo ? "is-final is-negativo" : "is-final") : negativo ? "is-negativo" : "is-total";
  return (
    <div
      className={`vf-fin-mesa-cascata__degrau${d.soma ? " is-soma" : ""}${clicavel ? " is-clicavel" : ""}${recuo ? " is-recuo" : ""}${semRotulo ? " is-sem-rotulo" : ""}`}
      data-degrau={semRotulo ? undefined : d.chave}
      role="listitem"
      title={d.nota || undefined}
      onClick={clicavel ? () => onAbrir(d.chave) : undefined}
    >
      {semRotulo ? null : clicavel ? (
        <button
          type="button"
          className="vf-fin-mesa-cascata__rotulo is-botao"
          title={d.nota ? `${d.rotulo} · ${d.nota}` : d.rotulo}
          aria-label={`${d.rotulo}: ver composição`}
          onClick={(e) => { e.stopPropagation(); onAbrir(d.chave); }}
        >
          {d.rotulo}
        </button>
      ) : (
        <span className="vf-fin-mesa-cascata__rotulo" title={d.nota ? `${d.rotulo} · ${d.nota}` : d.rotulo}>
          {d.rotulo}
        </span>
      )}
      <span className="vf-fin-mesa-cascata__trilho" aria-hidden="true">
        {d.barra && <span className={`vf-fin-mesa-cascata__barra ${classe}`} style={{ left: `${d.barra.inicio}%`, width: `${Math.max(d.barra.largura, 0.5)}%` }} />}
      </span>
      <span className={`vf-fin-mesa-cascata__valor${d.tipo === "pendente" || (d.final && vazio(d.valor)) ? " is-pendente" : d.tipo === "saida" ? " is-negativo" : d.final ? (negativo ? " is-negativo" : " is-positivo") : ""}`}>
        {d.tipo === "pendente" || (d.final && vazio(d.valor)) ? "Pendente" : formatarValor(d.valor, "moeda")}
      </span>
    </div>
  );
}

// Passos da cascata: cada total (degrau "soma") fecha um bloco com os
// componentes que o formam. Só organiza — os valores são os do motor.
const NOME_BLOCO = { receitaApos: "Receita", repasse: "Repasse Shopee", repasseComCusto: "Repasse com custo", lc: "Lucro de contribuição", final: "Resultado" };
export function blocosDaCascataShopee(degraus) {
  const blocos = [];
  let filhos = [];
  for (const d of degraus) {
    if (d.soma) {
      blocos.push({ chave: d.chave, total: d, filhos, nome: NOME_BLOCO[d.chave] || d.rotulo });
      filhos = [];
    } else filhos.push(d);
  }
  if (filhos.length) blocos.push({ chave: "outros", total: null, filhos, nome: "Outros" });
  return blocos;
}

const CHEVRON = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="vf-fin-sv3-bloco__chevron">
    <path d="m9 18 6-6-6-6" />
  </svg>
);

// Passo 1 da cascata: do bruto comercial à receita da visão, classe a classe.
// Diferença de POPULAÇÃO de pedidos (neutra), não despesa.
function PonteDoBruto({ ponte, aberto, onAlternar }) {
  const total = ponte.passos[ponte.passos.length - 1];
  const filhos = ponte.passos.slice(0, -1);
  const escala = Math.max(1, ...ponte.passos.filter((p) => p.tipo === "total" || p.tipo === "marco").map((p) => Math.abs(p.valor)));
  const qtdTxt = (n) => `${Number(n || 0).toLocaleString("pt-BR")} ped.`;
  return (
    <div className={`vf-fin-sv3-bloco${aberto ? " is-aberto" : ""}`} data-bloco="ponte" data-testid="ponte-bruto">
      <div className="vf-fin-sv3-bloco__cabeca">
        <button type="button" className="vf-fin-sv3-bloco__toggle" aria-expanded={aberto} aria-controls="vf-shopee-bloco-ponte" onClick={onAlternar}>
          {CHEVRON}
          <span className="vf-fin-sv3-bloco__passo">1</span>
          <span className="vf-fin-sv3-bloco__nome">Vendas do mês → receita</span>
          <span className="vf-fin-sv3-bloco__qtd">{filhos.filter((p) => p.tipo !== "total").length} recortes de pedidos</span>
        </button>
        <div role="list" className="vf-fin-sv3-bloco__total">
          <div className="vf-fin-mesa-cascata__degrau is-soma is-sem-rotulo" role="listitem">
            <span className="vf-fin-mesa-cascata__trilho" aria-hidden="true">
              <span className="vf-fin-mesa-cascata__barra is-total" style={{ left: 0, width: `${(Math.abs(total.valor) / escala) * 100}%` }} />
            </span>
            <span className="vf-fin-mesa-cascata__valor">{formatarValor(total.valor, "moeda")}</span>
          </div>
        </div>
      </div>
      <div className="vf-fin-mesa-cascata__degraus vf-fin-sv3-bloco__filhos" role="list" id="vf-shopee-bloco-ponte" hidden={!aberto}>
        {ponte.passos.map((p) => {
          const largura = (Math.abs(p.valor) / escala) * 100;
          return (
            <div key={p.chave} className={`vf-fin-mesa-cascata__degrau vf-fin-ponte is-${p.tipo}${p.tipo === "total" ? " is-soma" : ""} is-recuo`} role="listitem" data-degrau={`ponte-${p.chave}`} title={p.nota || undefined}>
              <span className="vf-fin-mesa-cascata__rotulo" title={p.nota ? `${p.rotulo} · ${p.nota}` : p.rotulo}>
                {p.tipo === "fora" ? "fora: " : p.tipo === "marco" ? "= " : p.tipo === "conciliar" ? "± " : ""}
                {p.rotulo}
                <span className="vf-fin-ponte__qtd">{qtdTxt(Math.abs(p.pedidos))}</span>
              </span>
              <span className="vf-fin-mesa-cascata__trilho" aria-hidden="true">
                <span className={`vf-fin-mesa-cascata__barra vf-fin-ponte__barra is-${p.tipo}`} style={{ left: 0, width: `${Math.max(largura, 0.5)}%` }} />
              </span>
              <span className={`vf-fin-mesa-cascata__valor${p.tipo === "conciliar" ? " is-pendente" : ""}`}>{formatarValor(p.valor, "moeda")}</span>
            </div>
          );
        })}
        <p className="vf-field__hint vf-fin-ponte__nota">Recortes de pedidos, não despesas: cada linha diz quantos pedidos e quanto do bruto ficaram fora da {ponte.projetado ? "projeção" : "receita concluída"}. Vendas pagas é a referência do motor (pedidos com pagamento confirmado).</p>
      </div>
    </div>
  );
}

function CascataShopee({ summary, onAbrir = null }) {
  const { resultado, vendas, projetado } = visaoDoResumoShopee(summary);
  const degraus = useMemo(() => degrausShopee(summary), [summary]);
  const blocos = useMemo(() => blocosDaCascataShopee(degraus), [degraus]);
  const [abertos, setAbertos] = useState(() => new Set());
  const alternar = (k) => setAbertos((a) => { const n = new Set(a); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const ponte = useMemo(() => ponteDoBrutoShopee(summary), [summary]);
  const comFilhos = [...(ponte ? [{ chave: "ponte" }] : []), ...blocos.filter((b) => b.filhos.length)];
  const todos = comFilhos.length > 0 && comFilhos.every((b) => abertos.has(b.chave));
  return (
    <section className="vf-card vf-fin-mesa-cascata vf-fin-sv3-cascata" aria-labelledby="vf-shopee-api-cascata" data-testid="cascata-shopee-api">
      <header className="vf-fin-mesa-cascata__cabecalho">
        <div>
          <h3 className="vf-fin-mesa__titulo" id="vf-shopee-api-cascata">Do faturamento bruto ao resultado · {vendas}</h3>
          <p className="vf-fin-mesa__descricao">
            {blocos.length + (ponte ? 1 : 0)} passos com o total à vista. Abra um passo para ver os componentes e os pedidos.
          </p>
        </div>
        {comFilhos.length > 0 && (
          <div className="vf-cluster">
            <VFButton size="sm" variant="ghost" onClick={() => setAbertos(todos ? new Set() : new Set(comFilhos.map((b) => b.chave)))}>
              {todos ? "Recolher tudo" : "Expandir tudo"}
            </VFButton>
          </div>
        )}
      </header>
      <div className="vf-fin-sv3-blocos">
        {ponte && <PonteDoBruto ponte={ponte} aberto={abertos.has("ponte")} onAlternar={() => alternar("ponte")} />}
        {blocos.map((b, i0) => {
          const i = i0 + (ponte ? 1 : 0);
          const aberto = abertos.has(b.chave);
          const idFilhos = `vf-shopee-bloco-${b.chave}`;
          return (
            <div key={b.chave} className={`vf-fin-sv3-bloco${aberto ? " is-aberto" : ""}${b.total?.final ? " is-final" : ""}`} data-bloco={b.chave}>
              <div className="vf-fin-sv3-bloco__cabeca">
                <button
                  type="button"
                  className="vf-fin-sv3-bloco__toggle"
                  aria-expanded={b.filhos.length ? aberto : undefined}
                  aria-controls={b.filhos.length ? idFilhos : undefined}
                  disabled={!b.filhos.length}
                  onClick={() => alternar(b.chave)}
                >
                  {CHEVRON}
                  <span className="vf-fin-sv3-bloco__passo">{i + 1}</span>
                  <span className="vf-fin-sv3-bloco__nome">{b.nome}</span>
                  {b.filhos.length > 0 && <span className="vf-fin-sv3-bloco__qtd">{b.filhos.length} {b.filhos.length === 1 ? "componente" : "componentes"}</span>}
                </button>
                {b.total && b.filhos.length > 0 && (
                  <div role="list" className="vf-fin-sv3-bloco__total">
                    <DegrauShopee d={b.total} onAbrir={null} semRotulo />
                  </div>
                )}
              </div>
              <div className="vf-fin-mesa-cascata__degraus vf-fin-sv3-bloco__filhos" role="list" id={idFilhos} hidden={b.filhos.length > 0 && !aberto}>
                {b.filhos.map((d) => <DegrauShopee key={d.chave} d={d} onAbrir={onAbrir} recuo />)}
                {b.total && <DegrauShopee d={b.total} onAbrir={onAbrir} recuo />}
              </div>
            </div>
          );
        })}
      </div>
      <p className="vf-field__hint" data-testid="legenda-cascata">
        {onAbrir ? "Clique em uma linha para ver a composição, os pedidos e a origem do valor. " : ""}
        Comissão, taxas e frete já estão dentro do repasse da Shopee — explicam o repasse, não são deduzidos de novo. Comissão e taxa de serviço brutas (antes dos incentivos da Shopee) · repasse liquidado{" "}
        {formatarValor(resultado.repasseLiquidado, "moeda")}, previsto {formatarValor(resultado.repassePrevisto, "moeda")} ·
        MC {mc2(resultado.mc)} sobre a receita com custo. Despesas vazias não são descontadas.{projetado ? " Projeção: não é o fechamento salvo." : ""}
      </p>
    </section>
  );
}

function DesempenhoComercial({ summary }) {
  const { projetado, resultado } = visaoDoResumoShopee(summary);
  const x = summary?.shopee || {};
  const bc = x.faturamentoBrutoComercial || {};
  const bp = x.faturamentoPago || {};
  const pc = x.porClasse || {};
  const rot = x.rotulosClasse || {};
  const a = x.emAndamento || {};
  const CLASSES_PERDA = ["canceladaPaga", "canceladaNaoPaga", "naoPaga", "devolucaoIntegral", "devolucaoEmAndamento"];
  const perdasPedidos = CLASSES_PERDA.reduce((t, k) => t + num(pc[k]?.pedidos), 0);
  const perdas = r2(num(pc.canceladaPaga?.aposCupons) + num(pc.canceladaNaoPaga?.aposCupons) + num(pc.naoPaga?.aposCupons) + num(pc.devolucaoIntegral?.aposCupons) + num(pc.devolucaoEmAndamento?.aposCupons));
  return (
    <section className="vf-stack vf-stack--sm" aria-labelledby="vf-shopee-api-comercial" data-testid="comercial-shopee-api">
      <header>
        <h4 className="vf-visually-hidden" id="vf-shopee-api-comercial">Desempenho comercial</h4>
        <p className="vf-fin-mesa__descricao">
          {projetado
            ? "Volume comercial de todos os pedidos do mês. A projeção usa as vendas válidas."
            : "Todo o volume gerado no mês (pela data do pedido), mesmo o que depois foi cancelado ou devolvido. Não é receita reconhecida: o LC usa só as vendas concluídas."}
        </p>
      </header>
      <table className="vf-table vf-table--compact">
        <thead>
          <tr>
            <th scope="col">Pedidos</th>
            <th scope="col" className="vf-num">Qtd</th>
            <th scope="col" className="vf-num">Antes dos cupons</th>
            <th scope="col" className="vf-num">Cupons do vendedor</th>
            <th scope="col" className="vf-num">Após cupons</th>
          </tr>
        </thead>
        <tbody>
          <tr data-classe="todos" className="is-total">
            <th scope="row">Todos os pedidos (bruto comercial)</th>
            <td className="vf-num">{bc.pedidos ?? 0}</td>
            <td className="vf-num">{formatarValor(bc.antesCupons, "moeda")}</td>
            <td className="vf-num">{formatarValor(bc.cupons, "moeda")}</td>
            <td className="vf-num">{formatarValor(bc.aposCupons, "moeda")}</td>
          </tr>
          <tr data-classe="pagos" className="is-total">
            <th scope="row">Pagos (faturamento pago)</th>
            <td className="vf-num">{bp.pedidos ?? 0}</td>
            <td className="vf-num">{formatarValor(bp.antesCupons, "moeda")}</td>
            <td className="vf-num">{formatarValor(bp.cupons, "moeda")}</td>
            <td className="vf-num">{formatarValor(bp.aposCupons, "moeda")}</td>
          </tr>
          {ORDEM_CLASSES.filter((k) => pc[k]?.pedidos > 0 || k === "concluida").map((k) => (
            <tr key={k} data-classe={k}>
              <th scope="row" className="vf-fin-shopee-classe">{rot[k] || k}</th>
              <td className="vf-num">{pc[k]?.pedidos ?? 0}</td>
              <td className="vf-num">{formatarValor(pc[k]?.antesCupons, "moeda")}</td>
              <td className="vf-num">{formatarValor(pc[k]?.cupons, "moeda")}</td>
              <td className="vf-num">{formatarValor(pc[k]?.aposCupons, "moeda")}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr data-classe="perdas">
            <th scope="row">Perdas comerciais</th>
            <td className="vf-num">{perdasPedidos}</td>
            <td colSpan={2} className="vf-field__hint">canceladas, não pagas e devoluções</td>
            <td className="vf-num">{formatarValor(perdas, "moeda")}</td>
          </tr>
        </tfoot>
      </table>
      <div className="vf-fin-shopee-andamento" data-testid="andamento-shopee-api">
        <span className="vf-fin-mesa__rotulo-grupo">Em andamento · resultado previsto</span>
        <span className="vf-fin-shopee-andamento__valor">{formatarValor(a.lc, "moeda")}</span>
        <span className="vf-field__hint">
          {a.pedidos ?? 0} pedidos · receita {formatarValor(a.receitaAposCupons, "moeda")} · MC {mc2(a.mc)} · {projetado ? "incluído no LC projetado" : "entra no LC quando concluir"}
        </span>
      </div>
      {projetado && <p className="vf-field__hint">{resultado.devolucoesParciais} devolução(ões) parcial(is) na projeção · {pc.devolucaoEmAndamento?.pedidos ?? 0} em andamento, fora da projeção</p>}
    </section>
  );
}

const CLASSES_FILTRO = [
  { id: "todos", rotulo: "Todos" },
  { id: "Concluída", rotulo: "Concluídas" },
  { id: "Em andamento", rotulo: "Em andamento" },
  { id: "cancel", rotulo: "Cancelamentos" },
  { id: "devol", rotulo: "Devoluções" },
  { id: "Não paga", rotulo: "Não pagas" },
];

function casaFiltro(linha, filtro) {
  const c = String(linha["Classificação"] || "");
  if (filtro === "todos") return true;
  if (filtro === "cancel") return /^Cancelada/i.test(c);
  if (filtro === "devol") return /^Devolu/i.test(c) || !!linha["Situação da devolução"];
  if (filtro === "validas") return linhaNaVisaoShopee(linha);
  return c === filtro;
}

export function PedidosShopee({ pedidos, projetado = false }) {
  const [filtro, setFiltro] = useState(projetado ? "validas" : "todos");
  const filtros = useMemo(() => projetado ? [{ id: "validas", rotulo: "Vendas válidas" }, ...CLASSES_FILTRO] : CLASSES_FILTRO, [projetado]);
  const [busca, setBusca] = useState("");
  const [pagina, setPagina] = useState(0);
  const [aberto, setAberto] = useState(null);
  const contagem = useMemo(() => Object.fromEntries(filtros.map((f) => [f.id, pedidos.filter((p) => casaFiltro(p, f.id)).length])), [pedidos, filtros]);
  const filtrados = useMemo(() => {
    const q = busca.trim().toUpperCase();
    return pedidos.filter((p) => casaFiltro(p, filtro) && (!q || String(p["ID do pedido"] || "").toUpperCase().includes(q)));
  }, [pedidos, filtro, busca]);
  const paginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const atual = Math.min(pagina, paginas - 1);
  const visiveis = filtrados.slice(atual * POR_PAGINA, (atual + 1) * POR_PAGINA);
  const mudar = (fn) => (v) => { fn(v); setPagina(0); setAberto(null); };

  return (
    <div className="vf-stack vf-stack--sm" data-testid="pedidos-shopee-api">
      <div className="vf-fin-mesa-produtos__ferramentas">
        <input
          type="search"
          className="vf-input vf-search vf-fin-mesa-produtos__busca"
          placeholder="Número do pedido"
          aria-label="Buscar pedido"
          value={busca}
          onChange={(e) => mudar(setBusca)(e.target.value)}
        />
        <div className="vf-fin-mesa-filtros" role="group" aria-label="Filtrar pedidos por classe">
          {filtros.map((f) => (
            <button key={f.id} type="button" className="vf-fin-mesa-filtros__item" aria-pressed={filtro === f.id} onClick={() => mudar(setFiltro)(f.id)}>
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
            <th scope="col">Classe</th>
            <th scope="col">Status Shopee</th>
            <th scope="col" className="vf-num">Após cupons</th>
            <th scope="col" className="vf-num">Repasse</th>
            <th scope="col" className="vf-num">CMV</th>
            <th scope="col" className="vf-num">LC</th>
          </tr>
        </thead>
        <tbody>
          {visiveis.length === 0 && (
            <tr><td colSpan={7} className="vf-field__hint">Nenhum pedido neste filtro.</td></tr>
          )}
          {visiveis.map((p) => {
            const id = p["ID do pedido"];
            const expandido = aberto === id;
            return [
              <tr key={id} data-pedido={id}>
                <td>
                  <button type="button" className="vf-btn vf-btn--ghost vf-btn--sm vf-mono" aria-expanded={expandido} onClick={() => setAberto(expandido ? null : id)}>
                    {id}
                  </button>
                </td>
                <td>
                  {p["Classificação"]}
                  {p["Situação da devolução"] && <div className="vf-field__hint">Devolução: {p["Situação da devolução"].toLowerCase()}</div>}
                  {p["Incluído na visão"] === "Não" && <div className="vf-field__hint">Fora da projeção</div>}
                </td>
                <td className="vf-mono">{p["Status Shopee"]}</td>
                <td className="vf-num">{formatarValor(p["Faturamento após cupons"], "moeda")}</td>
                <td className="vf-num" title={p["Situação do repasse"] || undefined}>{formatarValor(p["Repasse usado"], "moeda")}</td>
                <td className="vf-num">{formatarValor(p.CMV, "moeda")}</td>
                <td className="vf-num">{formatarValor(p.LC, "moeda")}</td>
              </tr>,
              expandido && (
                <tr key={`${id}-detalhe`}>
                  <td colSpan={7}>
                    <p className="vf-field__hint">{p["Critério"]}</p>
                    <dl className="vf-fin-mesa-produto__dados">
                      {[
                        ["Criado em", formatarDataHora(p["Criado em"])],
                        ["Pago em", p["Pago em"] ? formatarDataHora(p["Pago em"]) : "—"],
                        ["Repasse", `${p["Situação do repasse"] || "—"}${p["Liberado em"] ? ` em ${formatarDataHora(p["Liberado em"])}` : ""}`],
                        ["Comissão bruta / líquida", `${formatarValor(p["Comissão bruta"], "moeda")} / ${formatarValor(p["Comissão líquida"], "moeda")}`],
                        ["Serviço bruto / líquido", `${formatarValor(p["Serviço bruto"], "moeda")} / ${formatarValor(p["Serviço líquido"], "moeda")}`],
                        ["Frete comprador / subsídio / real", `${formatarValor(p["Frete pago pelo comprador"], "moeda")} / ${formatarValor(p["Subsídio de frete Shopee"], "moeda")} / ${formatarValor(p["Frete real"], "moeda")}`],
                        ["Cupom Shopee / moedas / PIX", `${formatarValor(p["Cupom Shopee"], "moeda")} / ${formatarValor(p.Moedas, "moeda")} / ${formatarValor(p.PIX, "moeda")}`],
                        ["Afiliados / recarga de Ads", `${formatarValor(p["Afiliados (AMS)"], "moeda")} / ${formatarValor(p["Recarga de Ads no repasse"], "moeda")}`],
                        ["Imposto", formatarValor(p.Imposto, "moeda")],
                        ["Cobertura de custo", p["Cobertura de custo"] || "—"],
                        ["Regras de cobrança", p["Regras de cobrança"] || "—"],
                        ...(p["Cancelado por"] ? [["Cancelado por", `${p["Cancelado por"]}${p["Motivo do cancelamento"] ? ` · ${p["Motivo do cancelamento"]}` : ""}`]] : []),
                        ...(p["Devoluções"] ? [["Devoluções", p["Devoluções"]]] : []),
                      ].map(([k, v]) => (
                        <div key={k}>
                          <dt>{k}</dt>
                          <dd>{v}</dd>
                        </div>
                      ))}
                    </dl>
                  </td>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table>
      <div className="vf-cluster" style={{ justifyContent: "space-between" }}>
        <span className="vf-field__hint">
          {filtrados.length.toLocaleString("pt-BR")} pedido(s){filtrados.length > POR_PAGINA ? ` · página ${atual + 1} de ${paginas}` : ""}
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

function RegrasDeCobranca({ regras, projetado }) {
  const linhas = useMemo(() => {
    const ag = new Map();
    for (const r of regras || []) {
      const concl = linhaNaVisaoShopee(r);
      const chave = `${r.Tipo}|${r.Regra}`;
      const a = ag.get(chave) || { tipo: r.Tipo, regra: r.Regra, nome: r.Nome || "", pedidos: 0, valor: 0, pedidosOutros: 0, valorOutros: 0 };
      if (concl) { a.pedidos += 1; a.valor = r2(a.valor + num(r.Valor)); }
      else { a.pedidosOutros += 1; a.valorOutros = r2(a.valorOutros + num(r.Valor)); }
      ag.set(chave, a);
    }
    return [...ag.values()].sort((x, y) => String(x.tipo).localeCompare(String(y.tipo)) || String(x.regra).localeCompare(String(y.regra)));
  }, [regras]);
  if (!linhas.length) return <p className="vf-field__hint">A Shopee não detalhou regras de cobrança nesta extração.</p>;
  return (
    <>
      <table className="vf-table vf-table--compact" data-testid="regras-shopee-api">
        <thead>
          <tr>
            <th scope="col">Regra</th>
            <th scope="col">Tipo</th>
            <th scope="col" className="vf-num">{projetado ? "Vendas válidas" : "Concluídas"}</th>
            <th scope="col" className="vf-num">Valor ({projetado ? "válidas" : "concluídas"})</th>
            <th scope="col" className="vf-num">Demais pedidos</th>
            <th scope="col" className="vf-num">Valor (demais)</th>
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => (
            <tr key={`${l.tipo}-${l.regra}`} data-regra={l.regra}>
              <th scope="row" className="vf-mono">{l.regra}{l.nome ? ` · ${l.nome}` : ""}</th>
              <td>{ROTULO_TIPO_REGRA[l.tipo] || l.tipo}</td>
              <td className="vf-num">{l.pedidos}</td>
              <td className="vf-num">{formatarValor(l.valor, "moeda")}</td>
              <td className="vf-num">{l.pedidosOutros}</td>
              <td className="vf-num">{formatarValor(l.valorOutros, "moeda")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="vf-field__hint">
        Valores como a Shopee cobrou em cada pedido (líquidos de incentivos), já dentro do repasse. O percentual de cada regra não é fixado aqui: vem da própria cobrança. Detalhe por pedido na aba 07 do Excel.
      </p>
    </>
  );
}

// Texto da pendência como a mesa mostra. A mensagem gravada vem do motor e
// faz parte da impressão das versões salvas (não muda no servidor): aqui só a
// leitura — "sem custo na base" é, na verdade, sem custo NESTE fechamento.
export function textoPendenciaShopee(p) {
  const m = String(p?.mensagem || "");
  return p?.codigo === "CUSTO_AUSENTE" ? m.replace("sem custo na base", "sem custo neste fechamento") : m;
}

export function ResultadoShopeeApi({ processamento, periodoLabel, salvoEm = null, outraVisao = null, abaDetalhe = null, onAbaDetalhe = null, simulacao = null, acoesPainel = null }) {
  const s = processamento?.summary || {};
  const x = s.shopee || {};
  const { resultado: c, composicao: k, vendas, projetado } = visaoDoResumoShopee(s);
  const bc = x.faturamentoBrutoComercial || {};
  const provisorio = s.statusResultado === "provisorio";
  const naoRepresentativa = s.coberturaCustos === "nao_representativa";
  const pendencias = processamento?.pendencias || [];
  const bloqueantes = pendencias.filter((p) => p.severidade === "bloqueante");
  const { grupos } = classificarPendenciasShopee(pendencias);
  const cob = s.cobertura || {};
  const ext = processamento?.extracao || null;
  const semVendas = (bc.pedidos ?? 0) === 0 && bloqueantes.length === 0;
  const origem = [
    salvoEm ? `fechamento salvo em ${formatarDataHora(salvoEm)}` : null,
    "vendas: API Shopee",
    processamento?.costsBase ? `custos: base ${processamento.costsBase.nome || processamento.costsBase.slug}${salvoEm ? " (congelada no salvamento)" : ""}` : "custos: sem base vinculada",
    s.extraidoEm ? `extraído em ${formatarDataHora(s.extraidoEm)}` : null,
    s.versaoCalculo,
  ].filter(Boolean).join(" · ");
  const pedidos = processamento?.orderRows || [];
  const [componente, setComponente] = useState(null);
  const [abaInterna, setAbaInterna] = useState("comercial");
  const aba = abaDetalhe ?? abaInterna;
  const composicao = useComposicao();
  const trocarAba = (v) => (onAbaDetalhe ? onAbaDetalhe(v) : setAbaInterna(v));
  const degrauAberto = useMemo(() => (componente ? degrausShopee(s).find((d) => d.chave === componente) || null : null), [componente, s]);

  return (
    <div className="vf-stack" data-testid="resultado-shopee-api">
      {(provisorio || naoRepresentativa) && (
        <div className={`vf-banner ${naoRepresentativa || bloqueantes.length ? "is-danger" : "is-warning"}`} role="alert">
          <div className="vf-banner__content">
            <p className="vf-banner__title">
              {naoRepresentativa
                ? `Margem NÃO representativa: só ${pct(s.calculatedCoveragePercent)} da receita ${projetado ? "das vendas válidas" : "concluída"} tem custo`
                : "Resultado provisório"}
            </p>
            <p className="vf-banner__description">
              {naoRepresentativa
                ? "O LC e a MC abaixo cobrem apenas as vendas com custo cadastrado e não representam a operação do mês. Corrija os custos na base e recalcule. "
                : ""}
              {bloqueantes.length > 0 ? `${bloqueantes.length} pendência(s) bloqueante(s): ${textoPendenciaShopee(bloqueantes[0])}` : ""}
            </p>
          </div>
        </div>
      )}
      {ehMetodologia20(s) && (
        <div className="vf-banner is-info" role="status" data-testid="aviso-metodologia-20">
          <div className="vf-banner__content">
            <p className="vf-banner__title">Versão calculada na metodologia 2.0</p>
            <p className="vf-banner__description">
              Reaberta exatamente como foi salva: a taxa Venforce era descontada e despesa vazia deixava o resultado final pendente. Fechamentos novos
              usam a metodologia vigente — para aplicá-la a este mês, use Recalcular com a base atual (sem consultar a Shopee).
            </p>
          </div>
        </div>
      )}
      {semVendas && (
        <div className="vf-banner is-info" role="status">
          <div className="vf-banner__content">
            <p className="vf-banner__title">Nenhum pedido no mês</p>
            <p className="vf-banner__description">A extração foi integral e a Shopee não devolveu pedidos criados em {periodoLabel}.</p>
          </div>
        </div>
      )}

      <PainelResultado
        modelo={simulacao?.modelo || modeloDoResumo(s, { origemTexto: origem })}
        original={simulacao?.original || null}
        periodoLabel={periodoLabel}
        outraVisao={!simulacao && outraVisao ? { rotulo: projetado ? "concluídas" : "vendas válidas", resultado: outraVisao.finalResult } : null}
        acoes={acoesPainel}
        testId="kpis-shopee-api"
      />

      <CascataShopee summary={s} onAbrir={processamento?.orderRows ? setComponente : null} />
      {componente && (
        <PainelComposicaoShopee
          chave={componente}
          degrau={degrauAberto}
          processamento={processamento}
          periodoLabel={periodoLabel}
          salvoEm={salvoEm}
          onClose={() => setComponente(null)}
        />
      )}

      <section className="vf-card vf-stack vf-stack--sm vf-fin-sv3-detalhamento" id="vf-shopee-api-detalhamento" aria-labelledby="vf-shopee-api-detalhe">
        <header className="vf-fin-mesa-cascata__cabecalho">
          <div>
            <h3 className="vf-fin-mesa__titulo" id="vf-shopee-api-detalhe">Detalhamento</h3>
            <p className="vf-fin-mesa__descricao">Volume comercial, pedido a pedido, regras de cobrança e evidências — o Excel traz tudo, com os componentes crus da API.</p>
          </div>
        </header>
        <VFTabs
          ariaLabel="Detalhamento do fechamento"
          value={aba}
          onValueChange={(v) => trocarAba(String(v))}
          tabs={[
            { value: "comercial", label: "Comercial", panelId: "vf-shopee-aba-comercial" },
            { value: "pedidos", label: `Pedidos (${pedidos.length.toLocaleString("pt-BR")})`, panelId: "vf-shopee-aba-pedidos" },
            { value: "regras", label: "Regras de cobrança", panelId: "vf-shopee-aba-regras" },
            { value: "evidencias", label: "Evidências", panelId: "vf-shopee-aba-evidencias" },
            { value: "cobertura", label: "Cobertura", panelId: "vf-shopee-aba-cobertura" },
            { value: "pendencias", label: `Pendências (${pendencias.length})`, panelId: "pendencias-shopee-api" },
          ]}
        />
        <div role="tabpanel" id="vf-shopee-aba-comercial" hidden={aba !== "comercial"} className="vf-fin-sv3-aba">
          <DesempenhoComercial summary={s} />
          <Populacoes />
        </div>
        <div role="tabpanel" id="vf-shopee-aba-pedidos" hidden={aba !== "pedidos"} className="vf-fin-sv3-aba" data-testid="detalhe-pedidos">
          {composicao
            ? aba === "pedidos" && <ListaPedidos grupoInicial={projetado ? "validas" : "todos"} />
            : <PedidosShopee pedidos={pedidos} projetado={projetado} />}
        </div>
        <div role="tabpanel" id="vf-shopee-aba-regras" hidden={aba !== "regras"} className="vf-fin-sv3-aba">
          <RegrasDeCobranca regras={processamento?.ruleRows} projetado={projetado} />
        </div>
        <div role="tabpanel" id="vf-shopee-aba-evidencias" hidden={aba !== "evidencias"} className="vf-fin-sv3-aba">
          <VerificacoesDeIntegridade ativo={aba === "evidencias"} />
          <p className="vf-field__hint">Evidências do repasse ({vendas}) — componentes do escrow da Shopee.</p>
          <table className="vf-table vf-table--compact">
            <tbody>
              <Linha rotulo="Comissão bruta / líquida" valor={k.comissaoBruta} nota={`líquida ${formatarValor(k.comissao, "moeda")} (após incentivos da Shopee)`} />
              <Linha rotulo="Taxa de serviço bruta / líquida" valor={k.servicoBruto} nota={`líquida ${formatarValor(k.servico, "moeda")}`} />
              <Linha rotulo="Cupom Shopee (pago pela Shopee)" valor={k.cupomShopee} />
              <Linha rotulo="Moedas · PIX · promoção de cartão" valor={r2(num(k.moedas) + num(k.pix) + num(k.promocaoCartao))} nota={`${formatarValor(k.moedas, "moeda")} · ${formatarValor(k.pix, "moeda")} · ${formatarValor(k.promocaoCartao, "moeda")}`} />
              <Linha rotulo="Frete pago pelo comprador" valor={k.freteComprador} nota="entra no repasse" />
              <Linha rotulo="Subsídio de frete Shopee" valor={k.freteRebateShopee} nota="entra no repasse" />
              <Linha rotulo="Frete real (cobrado pela transportadora)" valor={vazio(k.freteReal) ? null : -Math.abs(Number(k.freteReal))} nota="sai do repasse" />
              <Linha
                rotulo="Saldo do frete para o vendedor"
                valor={vazio(k.freteReal) ? null : r2(num(k.freteComprador) + num(k.freteRebateShopee) - Math.abs(num(k.freteReal)))}
                forte
                nota={`comprador + subsídio − frete real. O campo final_shipping_fee da Shopee (${formatarValor(k.freteFinal, "moeda")}) é subsídio − frete real e não inclui o que o comprador pagou.`}
              />
              <Linha rotulo="Afiliados AMS (automático)" valor={k.afiliados} nota="já no repasse — não lançar de novo em Afiliados complementares" />
              <Linha rotulo="Proteção de frete" valor={k.protecaoFrete} nota="seguro do envio, cobrado à parte — já no repasse" />
              <Linha rotulo="Recarga de Ads no repasse" valor={k.recargaAds} nota="já no repasse — não lançar de novo em Ads" />
              <Linha rotulo="Frete reverso" valor={k.freteReverso} nota="devoluções — já no repasse" />
              <Linha rotulo="Reembolsos · compensações" valor={r2(num(k.devolucaoVendedor) + num(k.compensacaoExtravio))} />
              <Linha rotulo="Repasse liquidado" valor={c.repasseLiquidado} nota={`${c.pedidosLiquidados ?? 0} pedidos · payout liberado`} />
              <Linha rotulo="Repasse previsto" valor={c.repassePrevisto} nota={`${c.pedidosPrevistos ?? 0} pedidos · escrow ainda não liberado`} />
            </tbody>
          </table>
        </div>
        <div role="tabpanel" id="vf-shopee-aba-cobertura" hidden={aba !== "cobertura"} className="vf-fin-sv3-aba">
          <p className="vf-field__hint">
            {cob.pedidosListados ?? "—"} pedidos listados · {cob.comDetalhe ?? "—"} com detalhe · {cob.comEscrow ?? "—"} com financeiro · {(cob.pedidosComErro || []).length} com erro ·
            liberações {cob.liberacoesDisponiveis ? "disponíveis" : "INDISPONÍVEIS (todo repasse é previsto)"}
            {ext ? ` · extração #${ext.id} de ${formatarDataHora(ext.extraidoEm)}${ext.integral ? " (integral)" : " (INCOMPLETA)"}` : ""}
          </p>
          <p className="vf-field__hint">Cobertura da extração (pedidos com dados) é independente da cobertura de custos (receita com custo).</p>
        </div>
        <div role="tabpanel" id="pendencias-shopee-api" data-testid="pendencias-shopee-api" hidden={aba !== "pendencias"} className="vf-fin-sv3-aba">
          <div className="vf-stack vf-stack--sm">
            {GRUPOS_PENDENCIA_SHOPEE.map((g) => {
              const itens = grupos[g.id];
              return (
                <div key={g.id} className="vf-fin-shopee-pendgrupo" data-grupo={g.id}>
                  <p className="vf-fin-shopee-pendgrupo__titulo">
                    <span className={`vf-status ${itens.some((x) => x.severidade === "bloqueante") ? "is-danger" : itens.length ? "is-warning" : "is-success"}`}>
                      {itens.length}
                    </span>{" "}
                    {g.rotulo}
                    <span className="vf-field__hint"> · {itens.length ? g.acao : "nada pendente"}</span>
                  </p>
                  {itens.length > 0 && (
                    <ul className="vf-fin-shopee-pendgrupo__lista">
                      {itens.slice(0, 20).map((p, i) => (
                        <li key={`${p.codigo}-${p.pedido || i}`} className="vf-field__hint">
                          {p.severidade === "bloqueante" && <strong>Bloqueante: </strong>}
                          {textoPendenciaShopee(p)}
                          {composicao && p.pedido && <> <IdPedido id={p.pedido} /></>}
                        </li>
                      ))}
                      {itens.length > 20 && <li className="vf-field__hint">E mais {itens.length - 20} — veja a aba 12 do Excel.</li>}
                    </ul>
                  )}
                </div>
              );
            })}
            <div className="vf-fin-shopee-pendgrupo" data-grupo="homologacao">
              <p className="vf-fin-shopee-pendgrupo__titulo">
                <span className="vf-status is-info">!</span> Homologação
                <span className="vf-field__hint"> · o link para o cliente de fechamentos pela API Shopee fica bloqueado até a homologação; salvar como rascunho funciona normalmente</span>
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

export function StatusShopeeApi({ status, aviso = null, admin = false }) {
  if (status.status === "carregando" || status.status === "inativo") {
    return (
      <div className="vf-fin-base is-carregando">
        <span className="vf-spinner vf-spinner--sm" aria-hidden="true" />
        <span className="vf-fin-base__texto">Verificando a conta na API Shopee…</span>
      </div>
    );
  }
  if (status.status === "erro") {
    const codigo = status.erro?.codigo;
    const titulo =
      codigo === "FECHAMENTO_API_FORA_DO_PILOTO"
        ? "Conta fora do piloto da API Shopee"
        : codigo === "FECHAMENTO_API_SO_ADMIN" || codigo === "FECHAMENTO_API_CARTEIRA_DESLIGADA"
          ? "Sem acesso ao fechamento Shopee via API"
          : codigo === "CLIENTE_FORA_DA_CARTEIRA"
            ? "Cliente fora da sua carteira"
            : "Não foi possível verificar a conta";
    return (
      <div className="vf-fin-base is-ausente" role="alert">
        <div className="vf-fin-base__principal">
          <span className="vf-fin-base__marca" aria-hidden="true">!</span>
          <div className="vf-fin-base__corpo">
            <p className="vf-fin-base__titulo">{titulo}</p>
            <p className="vf-fin-base__detalhe">
              {status.erro?.message || "Tente de novo."}
              {codigo === "CLIENTE_FORA_DA_CARTEIRA" ? " O acesso segue o Squad do cliente: peça a um administrador para incluir você no Squad." : ""}
            </p>
          </div>
        </div>
      </div>
    );
  }
  const g = status.grant;
  const base = status.base;
  // Apta = app + grant. Sem base dá para processar (o LC fica pendente).
  const apta = status.appConfigurado && status.autorizada;
  const itens = [
    { ok: status.appConfigurado, texto: status.appConfigurado ? "App ERP da Shopee configurado" : "App ERP da Shopee NÃO configurado no servidor" },
    {
      ok: status.autorizada,
      texto: g
        ? status.autorizada
          ? `Conta autorizada (loja ${g.shopId})${g.vencido ? " · token será renovado na extração" : ""}`
          : `Autorização ${g.status}: reautorize a loja`
        : "Conta sem autorização do app ERP",
    },
    {
      ok: !!base?.vinculada,
      aviso: !base?.vinculada,
      texto: base?.vinculada ? `Base de custos: ${base.nome || base.slug || "vinculada"}` : "Sem base de custos: o LC não será calculado (custo ausente não vira zero)",
    },
  ];
  return (
    <div className={`vf-fin-base ${apta ? "is-encontrada" : "is-ausente"}`}>
      <div className="vf-fin-base__principal">
        <span className="vf-fin-base__marca" aria-hidden="true">{apta ? "✓" : "!"}</span>
        <div className="vf-fin-base__corpo">
          <p className="vf-fin-base__titulo">{apta ? "Conta autorizada e apta ao processamento" : "Conta ainda não está apta a extrair"}</p>
          {itens.map((i) => (
            <p key={i.texto} className="vf-fin-base__detalhe">
              {i.ok ? "✓" : i.aviso ? "!" : "✕"} {i.texto}
            </p>
          ))}
          {!status.autorizada ? (
            <p className="vf-fin-base__nota" data-testid="orientacao-autorizacao">
              {admin ? (
                <>
                  Gere o link unificado de autorização da loja em <a href="shopee-admin.html">Shopee LIVE →</a> e envie ao lojista. Ele autoriza ERP, Marketing e Product
                  em sequência; depois, volte aqui e processe.
                </>
              ) : (
                "Peça a um administrador o link unificado de autorização desta loja (Shopee LIVE). Até lá, dá para usar uma extração já gravada, se houver."
              )}
            </p>
          ) : null}
          <p className="vf-fin-base__nota">Abrir a página não extrai nada. A extração só acontece quando você pede uma nova extração e processa.</p>
          {aviso && <p className="vf-field__hint" role="status">{aviso}</p>}
        </div>
      </div>
    </div>
  );
}

// Extração gravada × nova extração. A gravada não consulta a Shopee (vale para
// mudar Ads/despesas ou recalcular com a base atualizada); a nova consulta a
// Shopee, demora alguns minutos e passa a ser a gravada.
export function OrigemExtracaoShopee({ origem, ultimaExtracao, podeExtrair, onChange }) {
  return (
    <fieldset className="vf-stack vf-stack--sm" data-testid="origem-extracao-shopee" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <legend className="vf-fin-mesa__rotulo-grupo">Pedidos do mês</legend>
      <label className="vf-fin-shopee-origem">
        <input type="radio" name="origem-extracao-shopee" checked={origem === "salva"} disabled={!ultimaExtracao} onChange={() => onChange("salva")} />
        <span>
          <strong>Usar a extração gravada</strong> <span className="vf-field__hint">(recalcular com a base atual)</span>
          <span className="vf-field__hint" style={{ display: "block" }}>
            {ultimaExtracao
              ? `${formatarDataHora(ultimaExtracao.extraidoEm)} · ${ultimaExtracao.pedidosTotal} pedidos · ${ultimaExtracao.integral ? "integral" : "INCOMPLETA"} — não consulta a Shopee`
              : "Nenhuma extração gravada para este mês ainda."}
          </span>
        </span>
      </label>
      <label className="vf-fin-shopee-origem">
        <input type="radio" name="origem-extracao-shopee" checked={origem === "shopee"} disabled={!podeExtrair} onChange={() => onChange("shopee")} />
        <span>
          <strong>Atualizar vendas pela Shopee</strong>
          <span className="vf-field__hint" style={{ display: "block" }}>
            {podeExtrair
              ? "Consulta a Shopee (somente leitura, alguns minutos) e grava a extração nova. Use para pegar pedidos que mudaram de status."
              : "Indisponível: a conta não está autorizada no app ERP."}
          </span>
        </span>
      </label>
    </fieldset>
  );
}
