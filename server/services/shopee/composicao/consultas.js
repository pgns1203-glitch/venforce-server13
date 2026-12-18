// Consultas sobre a extração gravada: lista de pedidos, populações, composição
// de produto, mediana e verificações. Só leitura em memória — nenhuma consulta
// SQL por pedido e nenhuma chamada à Shopee.
const { abrirPedido, motorDoPedido } = require("./ajustes");
const { zero, cent } = require("./pedido");
const { COMPONENTES, DO_REPASSE, AGREGADOS, GRUPOS } = require("./componentes");
const { regrasDoPedido } = require("./tarifas");
const { CRITERIO_CLASSE, ROTULO_CLASSE, VISAO_VALIDAS } = require("../fechamento/calculoFinanceiroShopee");

const r = (c) => (c === null || c === undefined ? null : c / 100);
const divisao = (a, b) => (b ? a / b : null);

const SINAL = new Map(COMPONENTES.map((c) => [c.id, c.sinal]));
const somaEfeito = (v, ids) => ids.reduce((t, id) => t + SINAL.get(id) * zero(v[id]), 0);

// Valores de um conjunto de linhas (o pedido inteiro ou a parcela do produto).
function somarLinhas(linhas, estado) {
  const v = {};
  for (const c of COMPONENTES) {
    let tem = false, t = 0;
    for (const l of linhas) { const x = l[estado].v[c.id]; if (x !== null && x !== undefined) { tem = true; t += x; } }
    v[c.id] = tem ? t : null;
  }
  return v;
}

// Custos da linha pelo resultado do motor (original ou ajustado).
function internos(linhasMotor) {
  if (!linhasMotor || !linhasMotor.length) return { cmv: null, imposto: null, extra: 0, lc: null, receitaComCusto: 0, repasseComCusto: 0, completo: false };
  let cmv = 0, imposto = 0, extra = 0, lc = 0, rec = 0, rep = 0, n = 0;
  for (const x of linhasMotor) {
    if (x.LC === null) continue;
    n += 1;
    cmv += cent(x.CMV); imposto += cent(x.Imposto); extra += cent(x["Despesas adicionais"] || 0); lc += cent(x.LC);
    rec += cent(x["Receita após cupons"]); rep += cent(x["Receita líquida"]);
  }
  return n ? { cmv, imposto, extra, lc, receitaComCusto: rec, repasseComCusto: rep, completo: n === linhasMotor.length } : { cmv: null, imposto: null, extra: 0, lc: null, receitaComCusto: 0, repasseComCusto: 0, completo: false };
}

// Índice compacto de um pedido (ou da parcela de um produto nele).
function resumirPedido(w, linhas, linhasMotor, row, estado = "o") {
  const v = linhas.length === w.linhas.length && estado === "o" && !w.decomposto.semFinanceiro ? { ...w.decomposto.valores } : somarLinhas(linhas, estado);
  const i = internos(linhasMotor);
  const sem = w.decomposto.semFinanceiro;
  const comissaoBase = zero(v.receita);
  return {
    id: w.sn,
    criado: row["Criado em"], pago: row.Pago === "Sim", status: row["Status Shopee"], classe: row["Classificação"],
    participa: !!(linhasMotor && linhasMotor.length), criterio: row["Critério"], situacao: w.decomposto.situacao, devolucao: row["Situação da devolução"] || (row["Devoluções"] ? "Sinalizada pela Shopee" : null),
    itens: w.linhas.length, linhas: linhas.map((l) => l.indice), unidades: linhas.reduce((s, l) => s + (l[estado].quantidade || 0), 0),
    produto: linhas[0] ? linhas[0].produto : null, variacao: linhas[0] ? linhas[0].variacao : null,
    skus: linhas.map((l) => l.sku), itemIds: linhas.map((l) => l.itemId), modelIds: linhas.map((l) => l.modelId),
    preco: linhas.length === 1 && linhas[0][estado].quantidade ? zero(linhas[0][estado].v.receita_bruta) / linhas[0][estado].quantidade / 100 : null,
    bruto: r(v.receita_bruta), receita: r(v.receita), repasse: sem ? null : r(v.repasse),
    comissao: r(v.comissao), comissaoPct: v.comissao === null || v.comissao === undefined || !comissaoBase ? null : v.comissao / comissaoBase,
    taxas: sem ? null : r(-somaEfeito(v, AGREGADOS.taxas)), taxasPct: sem || !comissaoBase ? null : -somaEfeito(v, AGREGADOS.taxas) / comissaoBase,
    afiliados: sem ? null : r(-somaEfeito(v, AGREGADOS.afiliados)), frete: sem ? null : r(somaEfeito(v, AGREGADOS.frete)), outros: sem ? null : r(somaEfeito(v, AGREGADOS.outros)),
    residuo: r(v.nao_identificado), reembolso: r(v.reembolso),
    cmv: r(i.cmv), imposto: r(i.imposto), despesas: r(i.extra), lc: r(i.lc), mc: i.lc === null ? null : divisao(i.lc, i.receitaComCusto), custoCompleto: i.completo,
  };
}

// Todas as linhas do índice, uma vez por base (memorizado na própria base).
function indicePedidos(base) {
  if (!base.indice) {
    base.indice = base.snapshot.pedidos.filter((p) => base.porPedido.has(p.orderSn)).map((p) => {
      const w = abrirPedido(base, p.orderSn);
      return resumirPedido(w, w.linhas, base.detalhe.get(p.orderSn), base.porPedido.get(p.orderSn));
    });
    base.indicePorId = new Map(base.indice.map((x) => [x.id, x]));
  }
  return base.indice;
}

function detalhePorPedido(resultado) {
  const m = new Map();
  for (const x of resultado.detailedRows) { const k = x["ID do pedido"]; if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}

// Índice da visão ajustada: só os pedidos tocados são refeitos.
function indiceAjustado(base, ajuste) {
  if (!ajuste || !ajuste.tocados.size) return indicePedidos(base);
  const det = (ajuste.detalhe ||= detalhePorPedido(ajuste.resultado));
  const rows = (ajuste.porPedido ||= new Map(ajuste.resultado.orderRows.map((x) => [x["ID do pedido"], x])));
  return indicePedidos(base).map((x) => {
    const w = ajuste.tocados.get(x.id);
    return w ? { ...resumirPedido(w, w.linhas, det.get(x.id), rows.get(x.id), "a"), alterado: true, original: { receita: x.receita, repasse: x.repasse, lc: x.lc, mc: x.mc } } : x;
  });
}

// Parcela do produto em cada pedido.
function parcelasDoProduto(base, ajuste, filtroLinha) {
  const det = ajuste ? (ajuste.detalhe ||= detalhePorPedido(ajuste.resultado)) : null;
  const rows = ajuste ? (ajuste.porPedido ||= new Map(ajuste.resultado.orderRows.map((x) => [x["ID do pedido"], x]))) : null;
  const porPedido = new Map();
  for (const l of base.linhas) if (filtroLinha(l)) { if (!porPedido.has(l.sn)) porPedido.set(l.sn, []); porPedido.get(l.sn).push(l.i); }
  const out = [];
  for (const [sn, idx] of porPedido) {
    if (!base.porPedido.has(sn)) continue;
    const orig = abrirPedido(base, sn);
    if (!orig.linhas.length) continue;
    const motorO = base.detalhe.get(sn);
    const linhasO = idx.map((i) => orig.linhas[i]);
    const o = resumirPedido(orig, linhasO, motorO && idx.map((i) => motorO[i]), base.porPedido.get(sn));
    const w = ajuste && ajuste.tocados.get(sn);
    if (w) {
      const m = det.get(sn);
      const linhasA = idx.map((i) => w.linhas[i]);
      out.push({ resumo: { ...resumirPedido(w, linhasA, m && idx.map((i) => m[i]), rows.get(sn), "a"), alterado: true, original: { receita: o.receita, repasse: o.repasse, lc: o.lc, mc: o.mc } }, original: o, linhas: linhasA, w });
    } else out.push({ resumo: o, original: o, linhas: linhasO, w: orig });
  }
  return out;
}

// ── Grupos (recortes clicáveis) ─────────────────────────────────────────────
const VALIDOS = new Set(["READY_TO_SHIP", "PROCESSED", "RETRY_SHIP", "INVOICE_PENDING", "SHIPPED", "TO_CONFIRM_RECEIVE"]);
const naProjecao = (x) => x.classe === ROTULO_CLASSE.concluida || (x.classe === ROTULO_CLASSE.emAndamento && x.pago && VALIDOS.has(String(x.status || "").toUpperCase()));
const GRUPO = {
  todos: () => true,
  participantes: (x) => x.participa,
  fora: (x) => !x.participa,
  concluidas: (x) => x.classe === ROTULO_CLASSE.concluida,
  validas: naProjecao,
  diferenca_visoes: (x) => naProjecao(x) && x.classe !== ROTULO_CLASSE.concluida,
  em_andamento: (x) => x.classe === ROTULO_CLASSE.emAndamento,
  pagos: (x) => x.pago,
  nao_pagos: (x) => !x.pago,
  canceladas: (x) => /^Cancelada/.test(x.classe),
  canceladas_pagas: (x) => x.classe === ROTULO_CLASSE.canceladaPaga,
  canceladas_nao_pagas: (x) => x.classe === ROTULO_CLASSE.canceladaNaoPaga,
  devolucoes: (x) => /^Devolu/.test(x.classe) || !!x.devolucao,
  devolucao_integral: (x) => x.classe === ROTULO_CLASSE.devolucaoIntegral,
  mediacao: (x) => x.classe === ROTULO_CLASSE.devolucaoEmAndamento,
  reembolsos: (x) => !!x.reembolso,
  liquidados: (x) => x.participa && x.situacao === "liquidado",
  previstos: (x) => x.participa && x.situacao === "previsto",
  sem_custo: (x) => x.participa && !x.custoCompleto,
  com_afiliados: (x) => !!x.afiliados,
  com_recarga: (x, ctx) => ctx.recarga.has(x.id),
  residuo: (x) => !!x.residuo,
  alterados: (x) => !!x.alterado,
  margem_negativa: (x) => x.mc !== null && x.mc < 0,
  margem_baixa: (x) => x.mc !== null && x.mc >= 0 && x.mc < 0.05,
  margem_intermediaria: (x) => x.mc !== null && x.mc >= 0.05 && x.mc < 0.2,
  margem_alta: (x) => x.mc !== null && x.mc >= 0.2 && x.mc < 0.4,
  margem_excepcional: (x) => x.mc !== null && x.mc >= 0.4,
  comissao_zero: (x) => x.participa && x.comissao === 0,
  comissao_maxima: (x, ctx) => x.participa && x.comissaoPct !== null && ctx.maxComissao !== null && Math.round(x.comissaoPct * 1000) === ctx.maxComissao,
  comissao_atipica: (x, ctx) => x.participa && x.comissaoPct !== null && !ctx.comissoesComuns.has(Math.round(x.comissaoPct * 100)),
  amostra: (x, ctx) => ctx.amostra.has(x.id),
};

// Percentuais de comissão observados: "atípico" é o que aparece em menos de 2%
// dos pedidos. Não conclui que é erro.
function contextoDosGrupos(base, linhas, semente = 1) {
  const freq = new Map();
  let max = null, n = 0;
  for (const x of linhas) {
    if (!x.participa || x.comissaoPct === null) continue;
    n += 1;
    const k = Math.round(x.comissaoPct * 100);
    freq.set(k, (freq.get(k) || 0) + 1);
    const m = Math.round(x.comissaoPct * 1000);
    if (max === null || m > max) max = m;
  }
  const hash = (s) => { let h = (2166136261 ^ Number(semente || 1)) >>> 0; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; return h; };
  const amostra = new Set(linhas.filter((x) => x.participa).map((x) => [hash(x.id), x.id]).sort((a, b) => a[0] - b[0]).slice(0, 20).map((x) => x[1]));
  return {
    maxComissao: max,
    comissoesComuns: new Set([...freq].filter(([, q]) => q >= Math.max(2, n * 0.02)).map(([k]) => k)),
    amostra,
    recarga: new Set(base.snapshot.pedidos.filter((p) => Number(p.escrow?.order_income?.ads_escrow_top_up_fee_or_technical_support_fee) > 0).map((p) => p.orderSn)),
    distribuicao: [...freq].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, q]) => ({ percentual: k / 100, pedidos: q })),
  };
}

const semAcento = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function valorDigitado(q) {
  const s = q.replace(/r\$\s?/i, "").trim();
  if (!/^-?\d{1,3}(\.\d{3})*(,\d{1,2})$|^-?\d+([.,]\d{1,2})$/.test(s)) return null;
  const n = Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
  return Number.isFinite(n) ? cent(n) : null;
}

const ORDENAVEIS = new Set(["criado", "receita", "bruto", "repasse", "taxas", "comissaoPct", "afiliados", "frete", "cmv", "imposto", "lc", "mc", "unidades", "preco"]);

// Lista filtrada. Nunca escolhe um pedido pelo preço: devolve todos os que batem.
function filtrarPedidos(base, linhas, f = {}) {
  const ctx = contextoDosGrupos(base, linhas, f.semente);
  const grupo = GRUPO[f.grupo] || GRUPO.todos;
  const q = String(f.busca || "").trim().slice(0, 120);
  const alvo = semAcento(q);
  const valor = q ? valorDigitado(q) : null;
  const min = Number.isFinite(f.valorMin) ? f.valorMin : null, max = Number.isFinite(f.valorMax) ? f.valorMax : null;
  const campo = ORDENAVEIS.has(f.campoValor) ? f.campoValor : "receita";
  const achou = (x) => {
    if (!q) return true;
    if (valor !== null) return [x.bruto, x.receita, x.repasse, x.preco, x.lc].some((v) => v !== null && v !== undefined && cent(v) === valor);
    return semAcento(x.id).includes(alvo) || x.skus.some((s) => semAcento(s).includes(alvo)) || x.itemIds.some((s) => s === q) || x.modelIds.some((s) => s && s === q)
      || (alvo.length >= 3 && (semAcento(x.produto).includes(alvo) || semAcento(x.variacao) === alvo || x.itemIds.some((s) => s.startsWith(q)) || x.modelIds.some((s) => s.startsWith(q))));
  };
  const lista = linhas.filter((x) => grupo(x, ctx) && achou(x) && (min === null || (x[campo] !== null && x[campo] >= min)) && (max === null || (x[campo] !== null && x[campo] <= max)));
  const ord = ORDENAVEIS.has(f.ordem) ? f.ordem : "criado";
  const dir = f.direcao === "asc" ? 1 : -1;
  lista.sort((a, b) => {
    const va = a[ord], vb = b[ord];
    if (va === vb) return a.id < b.id ? -1 : 1;
    if (va === null || va === undefined) return 1;
    if (vb === null || vb === undefined) return -1;
    return (va < vb ? -1 : 1) * dir;
  });
  return { lista, ctx };
}

function totais(lista) {
  const s = (k, so = null) => { let t = 0, n = 0; for (const x of lista) if (x[k] !== null && x[k] !== undefined && (!so || so(x))) { t += cent(x[k]); n += 1; } return n ? t / 100 : null; };
  const part = (x) => x.participa;
  return { pedidos: lista.length, unidades: lista.reduce((t, x) => t + x.unidades, 0), participantes: lista.filter(part).length, bruto: s("bruto"), receita: s("receita", part), repasse: s("repasse", part), taxas: s("taxas", part), afiliados: s("afiliados", part), frete: s("frete", part), cmv: s("cmv"), imposto: s("imposto"), lc: s("lc") };
}

// ── Populações (seção comercial) ────────────────────────────────────────────
// `exclusivas` particiona os pedidos (soma = total). `eventos` se sobrepõem a
// elas e por isso ficam à parte, nunca somados.
function populacoes(base, linhas) {
  const ORDEM = ["concluida", "emAndamento", "canceladaPaga", "canceladaNaoPaga", "naoPaga", "devolucaoIntegral", "devolucaoEmAndamento"];
  const GRUPO_DA_CLASSE = { concluida: "concluidas", emAndamento: "em_andamento", canceladaPaga: "canceladas_pagas", canceladaNaoPaga: "canceladas_nao_pagas", naoPaga: "nao_pagos_classe", devolucaoIntegral: "devolucao_integral", devolucaoEmAndamento: "mediacao" };
  const ctx = contextoDosGrupos(base, linhas);
  const conta = (f) => { const l = linhas.filter((x) => f(x, ctx)); const t = totais(l); return { pedidos: t.pedidos, unidades: t.unidades, bruto: t.bruto, receita: l.length ? l.reduce((s, x) => s + zero(cent(x.receita)), 0) / 100 : null, lc: t.lc, semFinanceiro: l.filter((x) => x.bruto === null).length }; };
  const exclusivas = ORDEM.map((k) => ({ id: GRUPO_DA_CLASSE[k], classe: k, rotulo: ROTULO_CLASSE[k], criterio: CRITERIO_CLASSE[k], naConcluidas: k === "concluida", naProjecao: k === "concluida" || k === "emAndamento", ...conta((x) => x.classe === ROTULO_CLASSE[k]) })).filter((x) => x.pedidos > 0);
  const eventos = [["pagos", "Pagos"], ["nao_pagos", "Sem pagamento"], ["reembolsos", "Com reembolso"], ["devolucoes", "Com devolução sinalizada"], ["com_afiliados", "Com afiliados"]].map(([id, rotulo]) => ({ id, rotulo, ...conta(GRUPO[id]) }));
  const total = conta(() => true);
  return {
    total, exclusivas, eventos,
    concluidas: conta(GRUPO.concluidas), validas: conta(GRUPO.validas), diferencaVisoes: conta(GRUPO.diferenca_visoes),
    confere: exclusivas.reduce((s, x) => s + x.pedidos, 0) === total.pedidos && exclusivas.reduce((s, x) => s + zero(cent(x.bruto)), 0) === zero(cent(total.bruto)),
    nota: "Devolução e mediação em andamento chegam juntas da Shopee (TO_RETURN): a API de pedidos não separa as duas.",
  };
}
GRUPO.nao_pagos_classe = (x) => x.classe === ROTULO_CLASSE.naoPaga;

// Contribuição de cada pedido para a diferença entre concluídas e válidas.
function diferencaEntreVisoes(base) {
  const linhas = indicePedidos(base).filter(GRUPO.diferenca_visoes).map((x) => {
    const m = motorDoPedido(base, x.id, VISAO_VALIDAS);
    return { ...x, participa: !!(m && m.participa), repasse: m ? m.row["Repasse usado"] : x.repasse, cmv: m ? m.row.CMV : null, imposto: m ? m.row.Imposto : null, lc: m ? m.row.LC : null, mc: m && m.row["MC (%)"] !== null ? m.row["MC (%)"] / 100 : null };
  });
  return linhas;
}

// ── Componentes para a tela ─────────────────────────────────────────────────
function maturidade(c, w, { rateado, alterado }) {
  if (alterado || c.origem === "gestor") return "manual";
  if (c.id === "imposto") return "estimado";
  if (c.papel === "subtotal" && c.id !== "repasse") return "calculado";
  if (c.origem === "base") return "calculado";
  if (rateado && c.rateio === "receita") return "rateado";
  if (c.origem === "motor") return "calculado";
  return w === "liquidado" ? "confirmado" : "previsto";
}

// `vo`/`va`: valores (centavos) original e atual; `io`/`ia`: custos do motor.
function listarComponentes({ vo, va, io, ia, situacao, rateado = false, ajustado = false, semFinanceiro = false, custo = null }) {
  const internosDe = (v, i) => ({ ...v, cmv: i.cmv, imposto: i.imposto, lc: i.lc, despesas_adicionais: i.extra || (ajustado ? 0 : null) });
  const o = internosDe(vo, io), a = internosDe(va, ia);
  const receita = zero(a.receita);
  return COMPONENTES.filter((c) => !["custo_unitario", "aliquota"].includes(c.id)).map((c) => {
    const x = o[c.id], y = a[c.id];
    const alterado = ajustado && zero(x) !== zero(y);
    const disponibilidade = c.campo === null ? "nao_identificado" : semFinanceiro && c.origem === "marketplace" ? "nao_coletado" : y === null || y === undefined ? "indisponivel" : y === 0 ? "zero_confirmado" : "disponivel";
    return {
      id: c.id, grupo: c.grupo, rotulo: c.rotulo, papel: c.papel, natureza: c.natureza, origem: alterado ? "gestor" : c.origem, campo: c.campo, quem: c.quem, descricao: c.descricao,
      editavel: c.editavel, sinal: c.sinal, original: r(x), valor: r(y), efeito: y === null || y === undefined ? null : r(c.sinal * y),
      percentual: y === null || y === undefined || !receita || c.papel === "informativo" && !y ? null : y / receita,
      maturidade: maturidade(c, situacao, { rateado, alterado }), disponibilidade, alterado, rateado: rateado && c.rateio === "receita" && c.papel !== "deducao",
      relevante: c.essencial || (y !== null && y !== undefined && y !== 0) || alterado,
    };
  });
}

// Equações geradas dos próprios componentes: se não fecharem, dizem que não.
function equacoes(comps, i, { partes = null } = {}) {
  const por = new Map(comps.map((c) => [c.id, c]));
  const termo = (c) => ({ id: c.id, rotulo: c.rotulo, efeito: c.efeito });
  const eq = (id, titulo, termos, resultado, formato = "moeda") => {
    const s = termos.reduce((t, x) => t + cent(x.efeito), 0);
    return { id, titulo, termos, resultado, formato, confere: resultado !== null && s === cent(resultado) };
  };
  const out = [];
  const rec = por.get("receita").valor;
  if (rec !== null) out.push(eq("receita", "Receita comercial", ["receita_bruta", "cupom_vendedor"].map((id) => por.get(id)).filter((c) => c.efeito !== null && (c.efeito || c.id === "receita_bruta")).map(termo), rec));
  const rep = por.get("repasse").valor;
  if (rec !== null && rep !== null) {
    out.push(eq("repasse", "Repasse", [{ id: "receita", rotulo: "Receita comercial", efeito: rec }, ...DO_REPASSE.filter((c) => !["receita_bruta", "cupom_vendedor"].includes(c.id)).map((c) => por.get(c.id)).filter((c) => c.efeito).map(termo)], rep));
  }
  if (i.lc !== null) {
    const parcial = i.repasseComCusto !== cent(rep);
    out.push(eq("lc", "Lucro de contribuição", [
      { id: "repasse", rotulo: parcial ? "Repasse dos itens com custo" : "Repasse", efeito: r(i.repasseComCusto) },
      { id: "cmv", rotulo: "CMV", efeito: -r(i.cmv) }, { id: "imposto", rotulo: "Imposto", efeito: -r(i.imposto) },
      ...(i.extra ? [{ id: "despesas_adicionais", rotulo: "Despesas adicionais", efeito: -r(i.extra) }] : []),
    ], r(i.lc)));
    out.push({ id: "mc", titulo: "Margem de contribuição", termos: [{ id: "lc", rotulo: "LC", efeito: r(i.lc) }, { id: "receita", rotulo: i.receitaComCusto !== cent(rec) ? "Receita dos itens com custo" : "Receita", efeito: r(i.receitaComCusto) }], operador: "/", resultado: divisao(i.lc, i.receitaComCusto), formato: "percentual", confere: i.receitaComCusto > 0 });
  }
  return partes ? [...out, ...partes] : out;
}

function regrasParaTela(oi, receitaCent, unidades) {
  return regrasDoPedido(oi || {}).map((x) => ({ regra: x.chave.slice(1), tipo: x.tipo === "c" ? "comissao" : "servico", nome: x.nome, valor: r(x.valor), percentual: receitaCent ? x.valor / receitaCent : null, porUnidade: unidades ? r(Math.round(x.valor / unidades)) : null }));
}

// ── Produto ─────────────────────────────────────────────────────────────────
function composicaoDoProduto(base, ajuste, { itemId, modelId = undefined }) {
  const parcelas = parcelasDoProduto(base, ajuste, (l) => l.item === String(itemId) && (modelId === undefined || modelId === null || l.model === String(modelId)));
  const part = parcelas.filter((p) => p.resumo.participa || p.original.participa);
  if (!parcelas.length) return null;
  const acumula = (estado, ativo) => {
    const t = {};
    for (const p of part) {
      if (!ativo(p)) continue;
      const v = somarLinhas(p.linhas, estado);
      for (const [k, x] of Object.entries(v)) if (x !== null) t[k] = (t[k] || 0) + x;
    }
    return t;
  };
  const vo = acumula("o", (p) => p.original.participa), va = acumula("a", (p) => p.resumo.participa);
  // Custos exatos pelas linhas do motor (não pela margem arredondada).
  const exatos = (resultado) => internos(resultado.detailedRows.filter((x) => x["ID do item"] === String(itemId) && (modelId === undefined || modelId === null || x["ID do model"] === String(modelId)) && participaDaVisao(base, x)));
  const io = exatos(base.resultado), ia = ajuste ? exatos(ajuste.resultado) : io;
  const comps = listarComponentes({ vo, va, io, ia, situacao: part.every((p) => p.resumo.situacao === "liquidado") ? "liquidado" : "previsto", rateado: part.some((p) => p.w.linhas.length > p.linhas.length), ajustado: !!ajuste });
  const s = (ajuste ? ajuste.resultado : base.resultado).summary;
  const despesas = zero(cent(s.adsTotal)) + zero(cent(s.affiliatesTotal)) + zero(cent(s.fullCostTotal)) + zero(cent(s.outrasDespesasTotal));
  const recTotal = cent(s.revenueWithCost);
  const atribuido = ia.lc === null || !recTotal ? null : ia.lc - Math.round(despesas * (ia.receitaComCusto / recTotal));
  const ativos = part.filter((p) => p.resumo.participa);
  return {
    componentes: comps, equacoes: equacoes(comps, ia),
    resumo: {
      pedidos: ativos.length, unidades: ativos.reduce((t, p) => t + p.resumo.unidades, 0), receita: r(va.receita ?? 0), repasse: r(va.repasse ?? 0), cmv: r(ia.cmv), imposto: r(ia.imposto), despesas: r(ia.extra), lc: r(ia.lc), mc: ia.lc === null ? null : divisao(ia.lc, ia.receitaComCusto),
      original: { receita: r(vo.receita ?? 0), repasse: r(vo.repasse ?? 0), lc: r(io.lc), mc: io.lc === null ? null : divisao(io.lc, io.receitaComCusto) },
      resultadoAtribuido: r(atribuido), despesasAtribuidas: atribuido === null ? null : r(ia.lc - atribuido),
    },
    foraDoResultado: parcelas.length - ativos.length,
  };
}

// Produtos da visão por concluídas não incluem em andamento (como productRows).
function participaDaVisao(base, x) {
  return base.ajustes.visaoFinanceira === VISAO_VALIDAS || x.Classificação === ROTULO_CLASSE.concluida;
}

function variacoesDoAnuncio(base, ajuste, itemId) {
  const original = new Map(base.resultado.productRows.map((x) => [`${x["ID do item"]}|${x["ID do model"]}`, x]));
  return (ajuste ? ajuste.resultado : base.resultado).productRows.filter((x) => x["ID do item"] === String(itemId)).map((x) => {
    const o = original.get(`${x["ID do item"]}|${x["ID do model"]}`) || {};
    return { modelId: x["ID do model"], sku: x.SKU, variacao: x.Variação, unidades: x.Quantidade, receita: x["Receita após cupons"], repasse: x["Receita líquida"], cmv: x.CMV, imposto: x.Imposto, lc: x.LC, mc: x["MC (%)"] === null ? null : x["MC (%)"] / 100, repassePct: x["Receita após cupons"] ? x["Receita líquida"] / x["Receita após cupons"] : null, original: { lc: o.LC ?? null, repasse: o["Receita líquida"] ?? null } };
  });
}

// ── Mediana da variação ─────────────────────────────────────────────────────
// População comparável: mesma variação, mesma quantidade, um item só, dentro do
// resultado. Cada componente tem a própria mediana (não somam entre si).
function medianaDaVariacao(base, w) {
  const l = w.linhas[0];
  const q = l.o.quantidade;
  const candidatos = parcelasDoProduto(base, null, (x) => x.item === l.itemId && x.model === l.modelId).filter((p) => p.resumo.participa && p.resumo.id !== w.sn);
  const pop = candidatos.filter((p) => p.w.linhas.length === 1 && p.linhas[0].o.quantidade === q);
  if (!pop.length) return { amostra: 0, excluidos: candidatos.length, valores: null };
  const med = (xs) => { const s = xs.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
  const valores = {};
  for (const c of COMPONENTES) if (!["cmv", "imposto", "lc"].includes(c.id)) valores[c.id] = med(pop.map((p) => p.linhas[0].o.v[c.id]));
  for (const k of ["cmv", "imposto", "lc"]) valores[k] = med(pop.map((p) => cent(p.resumo[k])));
  return { amostra: pop.length, excluidos: candidatos.length - pop.length, quantidade: q, valores };
}

// ── Verificações de integridade (leves, sobre o que já está gravado) ────────
function verificacoes(base, meta) {
  const linhas = indicePedidos(base);
  const s = base.resultado.summary;
  const vistos = new Set(), repetidos = [];
  for (const p of base.snapshot.pedidos) { if (vistos.has(p.orderSn)) repetidos.push(p.orderSn); vistos.add(p.orderSn); }
  const somaLinhas = new Map();
  for (const x of base.resultado.detailedRows) if (x["Receita líquida"] !== null) somaLinhas.set(x["ID do pedido"], (somaLinhas.get(x["ID do pedido"]) || 0) + cent(x["Receita líquida"]));
  const rateio = [...somaLinhas].filter(([sn, t]) => t !== cent(base.porPedido.get(sn)["Repasse usado"])).map(([sn]) => sn);
  const residuo = linhas.filter((x) => x.residuo);
  const payout = linhas.filter((x) => { const row = base.porPedido.get(x.id); const e = row["Escrow após ajustes"] ?? row.Escrow; return row["Payout liberado"] !== null && e !== null && cent(row["Payout liberado"]) !== cent(e); });
  const prod = base.resultado.productRows.reduce((t, x) => t + zero(cent(x.LC)), 0);
  const ped = linhas.filter((x) => x.participa && (base.ajustes.visaoFinanceira === VISAO_VALIDAS || x.classe === ROTULO_CLASSE.concluida)).reduce((t, x) => t + zero(cent(x.lc)), 0);
  const lc = zero(cent(s.contributionProfitTotal));
  const semFin = linhas.filter((x) => x.repasse === null);
  const it = (id, rotulo, ok, detalhe, pedidos = [], tipo = "processamento") => ({ id, rotulo, ok, tipo, detalhe, pedidos: pedidos.slice(0, 50), quantidade: pedidos.length });
  return [
    it("contexto", "Conta e competência da extração", !base.snapshot.competencia || base.snapshot.competencia === meta.competencia, `extração de ${base.snapshot.competencia || "—"}`),
    it("duplicidade", "Pedidos repetidos na extração", repetidos.length === 0, repetidos.length ? `${repetidos.length} repetido(s)` : "nenhum", repetidos),
    it("componentes", "Componentes somam o repasse da Shopee", residuo.length === 0, residuo.length ? `${residuo.length} pedido(s) com componente ainda não identificado, no total de R$ ${(residuo.reduce((t, x) => t + cent(x.residuo), 0) / 100).toFixed(2)}` : `${linhas.length - semFin.length} pedido(s) fecham ao centavo`, residuo.map((x) => x.id), "metodologia"),
    it("liberado", "Repasse informado × liberado", payout.length === 0, payout.length ? `${payout.length} pedido(s) com valor liberado diferente` : "iguais em todos os pedidos liberados", payout.map((x) => x.id), "metodologia"),
    it("rateio", "Rateio entre itens soma o pedido", rateio.length === 0, rateio.length ? `${rateio.length} pedido(s)` : "soma exata", rateio),
    it("produtos", "Soma dos produtos = LC do fechamento", prod === lc, `produtos R$ ${(prod / 100).toFixed(2)} · fechamento R$ ${(lc / 100).toFixed(2)}`),
    it("pedidos", "Soma dos pedidos = LC do fechamento", ped === lc, `pedidos R$ ${(ped / 100).toFixed(2)} · fechamento R$ ${(lc / 100).toFixed(2)}`),
    it("coleta", "Pedidos sem dados financeiros", semFin.length === 0, semFin.length ? `${semFin.length} pedido(s) não coletados` : "todos coletados", semFin.map((x) => x.id), "coleta"),
  ];
}

module.exports = {
  GRUPO, GRUPOS, somaEfeito, somarLinhas, internos, resumirPedido, indicePedidos, indiceAjustado, parcelasDoProduto, detalhePorPedido,
  filtrarPedidos, totais, populacoes, diferencaEntreVisoes, listarComponentes, equacoes, regrasParaTela, composicaoDoProduto, variacoesDoAnuncio, medianaDaVariacao, verificacoes, contextoDosGrupos,
};
