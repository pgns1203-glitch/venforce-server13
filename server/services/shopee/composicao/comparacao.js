// Comparação e conferência: aritmética sobre os componentes. Nenhuma causa é
// "deduzida": a explicação é a lista das diferenças, que somam o total.
const { zero, cent } = require("./pedido");
const { AGREGADOS, componente } = require("./componentes");

const r = (c) => (c === null || c === undefined ? null : c / 100);

// Lados no formato { componentes: [{ id, rotulo, efeito, valor, papel, sinal }], ... }.
// `divisorA/B`: normaliza por unidade quando as quantidades diferem.
function compararComponentes(a, b, { divisorA = 1, divisorB = 1 } = {}) {
  const mb = new Map(b.map((c) => [c.id, c]));
  const linhas = [];
  for (const ca of a) {
    const cb = mb.get(ca.id);
    if (!cb || ca.papel === "informativo") continue;
    const va = ca.valor === null ? null : Math.round(cent(ca.valor) / divisorA), vb = cb.valor === null ? null : Math.round(cent(cb.valor) / divisorB);
    if (va === null && vb === null) continue;
    const s = ca.papel === "subtotal" ? 1 : ca.sinal;
    linhas.push({ id: ca.id, grupo: ca.grupo, rotulo: ca.rotulo, papel: ca.papel, a: r(va), b: r(vb), diferenca: r(zero(va) - zero(vb)), efeito: r(s * (zero(va) - zero(vb))) });
  }
  const causas = linhas.filter((l) => l.papel === "repasse" && l.efeito && !["receita_bruta", "cupom_vendedor"].includes(l.id)).sort((x, y) => Math.abs(y.efeito) - Math.abs(x.efeito));
  const de = (id) => linhas.find((l) => l.id === id);
  const rep = de("repasse"), rec = de("receita"), lc = de("lc");
  const somaRep = zero(cent(rec && rec.diferenca)) + causas.reduce((t, c) => t + cent(c.efeito), 0);
  const internas = linhas.filter((l) => l.papel === "deducao" && l.efeito);
  return {
    linhas,
    explicacaoRepasse: { diferenca: rep ? rep.diferenca : null, receita: rec ? rec.diferenca : null, causas, residual: rep ? r(cent(rep.diferenca) - somaRep) : null },
    explicacaoLc: lc && lc.a !== null && lc.b !== null ? { diferenca: lc.diferenca, repasse: rep ? rep.diferenca : null, causas: internas, residual: r(cent(lc.diferenca) - zero(cent(rep && rep.diferenca)) - internas.reduce((t, c) => t + cent(c.efeito), 0)) } : null,
  };
}

function alertasDeComparacao(a, b) {
  const out = [];
  const dif = (campo, rotulo, x, y) => { if (String(x ?? "") !== String(y ?? "")) out.push({ campo, rotulo, a: x ?? null, b: y ?? null }); };
  dif("competencia", "Competências diferentes", a.competencia, b.competencia);
  dif("variacao", "Variações diferentes", a.variacao, b.variacao);
  dif("sku", "SKUs diferentes", a.sku, b.sku);
  dif("quantidade", "Quantidades diferentes: valores por unidade", a.quantidade, b.quantidade);
  dif("status", "Status diferentes", a.status, b.status);
  dif("situacao", "Situação do repasse diferente", a.situacao, b.situacao);
  dif("afiliado", "Canal diferente: só um dos dois veio de afiliado", a.afiliado ? "com afiliado" : "sem afiliado", b.afiliado ? "com afiliado" : "sem afiliado");
  if (a.itens > 1 || b.itens > 1) out.push({ campo: "multi_item", rotulo: "Pedido com vários itens: compare por item ou pelo total", a: a.itens, b: b.itens });
  return out;
}

// ── Conferir cálculo ────────────────────────────────────────────────────────
// Linhas da conta do gestor. `ids`: componentes do Portal somados em cada uma.
const LINHAS = Object.freeze([
  { id: "receita", rotulo: "Receita", ids: ["receita"], sinal: 1 },
  { id: "comissao", rotulo: "Comissões", ids: ["comissao"], sinal: -1 },
  { id: "taxas", rotulo: "Taxas", ids: ["servico", "transacao", "processamento"], sinal: -1 },
  { id: "frete", rotulo: "Frete (saldo)", ids: AGREGADOS.frete, sinal: -1 },
  { id: "afiliados", rotulo: "Afiliados", ids: AGREGADOS.afiliados, sinal: -1 },
  { id: "outros", rotulo: "Outros no repasse", ids: AGREGADOS.outros, sinal: -1 },
  { id: "imposto", rotulo: "Impostos", ids: ["imposto"], sinal: -1 },
  { id: "cmv", rotulo: "CMV", ids: ["cmv"], sinal: -1 },
  { id: "despesas", rotulo: "Outras despesas", ids: ["despesas_adicionais"], sinal: -1 },
]);

function erro(message, code) { const e = new Error(message); e.statusCode = 400; e.code = code; return e; }
function numeroOuNull(v, rotulo) {
  if (v === null || v === undefined || (typeof v === "string" && !v.trim())) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > 1e9) throw erro(`${rotulo}: valor inválido.`, "VALOR_INVALIDO");
  return n;
}

// entrada: { linhas: { [id]: { valor?, percentual?, base?, naoConsiderado? } }, resultado?, pedidoInformado? }
// Campo vazio = DESCONHECIDO (nunca zero). "Não considerado" é omissão explícita.
function conferir({ componentes, pedido = null, repasseSituacao = null, custoCompleto = true }, entrada = {}) {
  const por = new Map(componentes.map((c) => [c.id, c]));
  const portal = {};
  for (const l of LINHAS) {
    const cs = l.ids.map((id) => por.get(id)).filter((c) => c && c.efeito !== null && c.valor !== null);
    const ef = cs.reduce((t, c) => t + cent(c.efeito), 0);
    portal[l.id] = cs.length ? (l.id === "receita" ? cent(por.get("receita").valor) : l.sinal * ef) : l.id === "despesas" ? 0 : null;
  }
  const lcPortal = por.get("lc").valor === null ? null : cent(por.get("lc").valor);
  const raw = entrada.linhas && typeof entrada.linhas === "object" ? entrada.linhas : {};
  const bases = { receita: null, receita_bruta: cent(por.get("receita_bruta").valor), repasse: cent(por.get("repasse").valor) };
  const informado = {};
  const ordem = [...LINHAS].sort((a, b) => (a.id === "receita" ? -1 : b.id === "receita" ? 1 : 0));
  for (const l of ordem) {
    const x = raw[l.id] || {};
    const valor = numeroOuNull(x.valor, l.rotulo), pct = numeroOuNull(x.percentual, `${l.rotulo} (%)`);
    if (x.naoConsiderado === true) informado[l.id] = { estado: "nao_considerado", valor: 0 };
    else if (valor !== null) informado[l.id] = { estado: "informado", valor: cent(valor) };
    else if (pct !== null && l.id !== "receita") {
      if (pct < 0 || pct > 100) throw erro(`${l.rotulo}: percentual entre 0 e 100.`, "VALOR_FORA_DO_INTERVALO");
      const base = ["receita", "receita_bruta", "repasse"].includes(x.base) ? x.base : "receita";
      const sobre = base === "receita" ? informado.receita.valor ?? portal.receita : bases[base];
      informado[l.id] = sobre === null ? { estado: "desconhecido", valor: null } : { estado: "informado", valor: Math.round(sobre * (pct / 100)), percentual: pct, base };
    } else informado[l.id] = { estado: "desconhecido", valor: null };
  }
  const resultadoInformado = numeroOuNull(entrada.resultado, "Resultado esperado");
  const conhecidas = LINHAS.filter((l) => informado[l.id].estado !== "desconhecido" && portal[l.id] !== null);
  const desconhecidas = LINHAS.filter((l) => informado[l.id].estado === "desconhecido" && portal[l.id]);
  const linhas = LINHAS.map((l) => {
    const i = informado[l.id], p = portal[l.id];
    const sabe = i.estado !== "desconhecido" && p !== null;
    return { id: l.id, rotulo: l.rotulo, sinal: l.id === "receita" ? 1 : -1, portal: r(p), informado: i.estado === "nao_considerado" ? null : r(i.valor), estado: i.estado, percentual: i.percentual ?? null, base: i.base ?? null, diferenca: sabe ? r(i.valor - p) : null, contribuicao: sabe ? r((l.id === "receita" ? 1 : -1) * (i.valor - p)) : null };
  });
  const somaInformada = linhas.every((l) => l.estado !== "desconhecido" || !l.portal) ? LINHAS.reduce((t, l) => t + (l.id === "receita" ? 1 : -1) * zero(informado[l.id].valor), 0) : null;
  const esperado = resultadoInformado !== null ? cent(resultadoInformado) : somaInformada;
  const diferenca = esperado === null || lcPortal === null ? null : esperado - lcPortal;
  const explicada = conhecidas.reduce((t, l) => t + (l.id === "receita" ? 1 : -1) * (informado[l.id].valor - portal[l.id]), 0);
  const residual = diferenca === null ? null : diferenca - explicada;

  const outroRegistro = !!(entrada.pedidoInformado && pedido && String(entrada.pedidoInformado).trim().toUpperCase() !== String(pedido).toUpperCase());
  let estado;
  if (lcPortal === null || diferenca === null) estado = "dados_insuficientes";
  else if (outroRegistro) estado = "registros_diferentes";
  else if (diferenca === 0 && residual === 0) estado = "sem_divergencia";
  else if (Math.abs(residual) <= 1) estado = "explicada";
  else if (!conhecidas.length) estado = "dados_insuficientes";
  else if (desconhecidas.length) estado = "parcialmente_explicada";
  else estado = "diferenca_identificada";

  // Pista puramente aritmética: combinação única dos campos em branco cuja soma
  // é exatamente a diferença que falta.
  let pista = null;
  if (residual && desconhecidas.length) {
    const alvo = residual, achadas = [];
    const n = desconhecidas.length;
    for (let m = 1; m < 1 << n && achadas.length < 2; m++) {
      let t = 0; const ids = [];
      for (let k = 0; k < n; k++) if (m & (1 << k)) { const l = desconhecidas[k]; t += (l.id === "receita" ? -1 : 1) * portal[l.id]; ids.push(l.id); }
      if (Math.abs(t - alvo) <= 1) achadas.push(ids);
    }
    if (achadas.length === 1) pista = { linhas: achadas[0], valor: r(alvo), texto: `Os componentes em branco ${achadas[0].map((id) => LINHAS.find((l) => l.id === id).rotulo).join(" + ")} somam exatamente a diferença que falta. Se eles ficaram de fora da sua conta, marque "não considerado".` };
  }
  const somaPortal = LINHAS.reduce((t, l) => t + (l.id === "receita" ? 1 : -1) * zero(portal[l.id]), 0);
  return {
    linhas, resultadoPortal: r(lcPortal), resultadoInformado: r(esperado), origemDoInformado: resultadoInformado !== null ? "digitado" : somaInformada !== null ? "soma dos componentes" : null,
    diferenca: r(diferenca), explicada: diferenca === null ? null : r(explicada), residual: r(residual), estado, pista,
    divergentes: linhas.filter((l) => l.estado === "informado" && l.diferenca).map((l) => l.id),
    omitidos: linhas.filter((l) => l.estado === "nao_considerado" && l.portal).map((l) => l.id),
    desconhecidos: desconhecidas.map((l) => l.id),
    somaInformadaFecha: resultadoInformado === null || somaInformada === null ? null : somaInformada === cent(resultadoInformado), somaInformada: r(somaInformada),
    eixos: {
      consistencia: { ok: lcPortal !== null && somaPortal === lcPortal, texto: lcPortal === null ? "O Portal não calculou o LC deste registro." : somaPortal === lcPortal ? "A conta do Portal fecha com os próprios componentes. Isso não prova que cada premissa está certa." : "A soma das linhas não é o LC do Portal: há itens sem custo no pedido." },
      repasse: { ok: repasseSituacao === "liquidado", texto: repasseSituacao === "liquidado" ? "Repasse liberado pela Shopee." : "Repasse ainda previsto: pode mudar até a liberação." },
      premissas: { ok: null, texto: custoCompleto ? "Custo e alíquota vêm da base da conta. Valide com o cliente: a Shopee não confirma estes valores." : "Há item sem custo na base." },
      comparabilidade: { ok: !outroRegistro, texto: outroRegistro ? "Os valores informados são de outro pedido." : "Mesmo registro." },
    },
  };
}

// Conta do gestor → operações para abrir como simulação.
function operacoesDaConferencia(conf, escopo, prefixo) {
  const ops = [];
  const add = (o) => ops.push({ id: `${prefixo}-${ops.length + 1}`, lote: prefixo, escopo, rotulo: "Da conferência de cálculo", ...o });
  for (const l of conf.linhas) {
    if (l.estado === "desconhecido" || !l.diferenca) continue;
    const v = l.estado === "nao_considerado" ? 0 : l.informado;
    const def = (c) => add(v === 0 ? { tipo: "componente", componente: c, operacao: "ignorar" } : { tipo: "componente", componente: c, operacao: "definir", valor: v });
    if (l.id === "receita" && v > 0) add({ tipo: "componente", componente: "receita_bruta", operacao: l.diferenca > 0 ? "somar" : "subtrair", valor: Math.abs(l.diferenca), modoPreco: "manter" });
    else if (l.id === "comissao") def("comissao");
    else if (l.id === "taxas") def("servico");
    else if (l.id === "afiliados") { def("afiliados_comissao"); add({ tipo: "componente", componente: "afiliados_servico", operacao: "ignorar" }); }
    else if (l.id === "imposto") def("imposto");
    else if (l.id === "cmv") def("cmv");
    else if (l.id === "frete" || l.id === "outros") add({ tipo: "componente", componente: "ajuste_repasse", operacao: l.contribuicao > 0 ? "somar" : "subtrair", valor: Math.abs(l.contribuicao) });
    else if (l.id === "despesas" && v > 0) add({ tipo: "personalizado", nome: "Outras despesas (conferência)", natureza: "despesa", base: "total", valor: v });
  }
  return ops;
}

module.exports = { compararComponentes, alertasDeComparacao, conferir, operacoesDaConferencia, LINHAS, componente };
