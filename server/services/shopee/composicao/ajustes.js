// Motor de ajustes: operações tipadas → extração VIRTUAL em memória → o MESMO
// motor oficial. Não há segunda metodologia: aqui só se decide o que mudou em
// cada componente e o que isso move no repasse (catálogo, `papel`/`sinal`).
//
// Ordem determinística (fase e, dentro dela, ordem de criação):
//   0 pedidos ignorados · 1 preço/quantidade/cupom (e tarifas dependentes) ·
//   2 tarifas, afiliados, logística, recarga · 4 repasse manual · 5 custo e
//   imposto · 6 componentes personalizados · 7 despesas do período ·
//   8 ajuste direto no resultado.
// Tudo em centavos inteiros; rateio pela função do motor (soma exata).
const { calcularFechamentoShopeeApi, ROTULO_CLASSE } = require("../fechamento/calculoFinanceiroShopee");
const { round2 } = require("../../../utils/numberUtils");
const { decompor, ratear, cent, zero } = require("./pedido");
const { componente, COMPONENTES } = require("./componentes");
const { aprenderTarifas, recalcularTarifas } = require("./tarifas");
const { rotuloDoComponente } = require("./operacoes");

const CLASSE_POR_ROTULO = new Map(Object.entries(ROTULO_CLASSE).map(([k, v]) => [v, k]));
const COMERCIAIS = new Set(["preco", "quantidade", "receita_bruta", "cupom_vendedor"]);

// Índices do cálculo original, montados uma vez por base (ver contexto.js).
function prepararBase({ snapshot, costMap, ajustes, metodologia, resultado }) {
  const pedidos = new Map();
  const linhas = []; // { sn, i, item, model, sku }
  for (const p of snapshot.pedidos) {
    pedidos.set(p.orderSn, p);
    const itens = p.escrow && p.escrow.order_income && Array.isArray(p.escrow.order_income.items) ? p.escrow.order_income.items : [];
    itens.forEach((it, i) => linhas.push({
      sn: p.orderSn, i, item: String(it.item_id ?? ""), model: Number(it.model_id) > 0 ? String(it.model_id) : "",
      sku: String(it.model_sku || it.item_sku || "").trim(),
    }));
  }
  const detalhe = new Map();
  for (const r of resultado.detailedRows) {
    const sn = r["ID do pedido"];
    if (!detalhe.has(sn)) detalhe.set(sn, []);
    detalhe.get(sn).push(r);
  }
  const porPedido = new Map(resultado.orderRows.map((r) => [r["ID do pedido"], r]));
  let tarifas = null;
  return {
    snapshot, costMap, ajustes: ajustes || {}, metodologia, resultado, pedidos, linhas, detalhe, porPedido,
    liberacoes: (snapshot.liberacoes && snapshot.liberacoes.liberacoes) || {},
    get tarifas() { return (tarifas ||= aprenderTarifas(snapshot.pedidos)); },
  };
}

// Escopo → Map(pedido → [índices das linhas]). A extração é imutável: o mesmo
// escopo resolve sempre para o mesmo conjunto.
function resolverEscopo(base, escopo) {
  const alvo = new Map();
  const add = (l) => { const a = alvo.get(l.sn); if (a) a.push(l.i); else alvo.set(l.sn, [l.i]); };
  const set = escopo.chaves ? new Set(escopo.chaves) : null;
  for (const l of base.linhas) {
    if (escopo.tipo === "fechamento"
      || (escopo.tipo === "produtos" && set.has(`${l.item}|${l.model}`))
      || (escopo.tipo === "anuncios" && set.has(l.item))
      || (escopo.tipo === "skus" && set.has(l.sku))
      || (escopo.tipo === "pedidos" && set.has(l.sn))
      || (escopo.tipo === "linhas" && set.has(`${l.sn}#${l.i}`))) add(l);
  }
  return alvo;
}

// Estado de trabalho de um pedido: original (o) e atual (a) por linha.
function abrirPedido(base, sn) {
  const p = base.pedidos.get(sn);
  const det = base.detalhe.get(sn) || null;
  const row = base.porPedido.get(sn) || {};
  const d = decompor(p, { liberacao: base.liberacoes[sn] || null, repasseMotor: row["Repasse usado"], linhasMotor: det ? det.map((r) => r["Receita líquida"]) : null });
  const linhas = d.linhas.map((l, i) => {
    const r = det ? det[i] : null;
    const custo = r && r["Custo unitário"] != null ? Number(r["Custo unitário"]) : null;
    const aliquota = r && r["Alíquota (%)"] != null && !(custo === null && !r["Alíquota (%)"]) ? Number(r["Alíquota (%)"]) : null;
    const estado = { v: { ...l.valores }, quantidade: l.quantidade, custo, aliquota, baseImposto: "receita_bruta", extra: 0 };
    return { ...l, o: estado, a: { ...estado, v: { ...estado.v } }, noResultado: !!r, calculavel: !!r && r.LC !== null, personalizados: [] };
  });
  return { sn, pedido: p, decomposto: d, linhas, participa: !!det, tocado: false, custosTocados: false };
}

function mudar(linha, id, novo) {
  const c = componente(id);
  const atual = zero(linha.a.v[id]);
  linha.a.v[id] = novo;
  if (c.papel === "repasse") linha.a.v.repasse = zero(linha.a.v.repasse) + c.sinal * (novo - atual);
  if (id === "receita_bruta" || id === "cupom_vendedor") linha.a.v.receita = zero(linha.a.v.receita_bruta) - zero(linha.a.v.cupom_vendedor);
}

const soma = (linhas, f) => linhas.reduce((s, l) => s + zero(f(l)), 0);

function novoValor(op, atual) {
  switch (op.operacao) {
    case "definir": return op.valorCent;
    case "somar": return atual + op.valorCent;
    case "subtrair": return atual - op.valorCent;
    case "aumentar_pct": return Math.round(atual * (1 + op.valor / 100));
    case "reduzir_pct": return Math.round(atual * (1 - op.valor / 100));
    default: return 0; // zerar, ignorar
  }
}

// Preço, cupom ou quantidade mudou: no modo "recalcular", as cobranças que
// dependem do preço seguem as regras OBSERVADAS nesta extração.
function recalcularDependentes(base, w, l, avisos) {
  const oi = w.decomposto.oi;
  const q = l.a.quantidade || 0;
  const baseNova = zero(l.a.v.receita);
  const baseAntiga = zero(l.o.v.receita);
  const aviso = (motivo) => avisos.push({ codigo: "TARIFA_MANTIDA", pedido: w.sn, motivo });
  if (!(q > 0) || !(baseNova > 0) || !(baseAntiga > 0)) { aviso("sem base para recalcular"); return; }
  const fator = baseNova / baseAntiga;
  if (w.linhas.length > 1) aviso("pedido com vários itens: a Shopee não separa as tarifas por item; comissão e serviço foram mantidos");
  else {
    const confere = recalcularTarifas(base.tarifas, oi, baseAntiga / l.o.quantidade, l.o.quantidade);
    const reproduz = confere.estado === "observada" && Math.abs(confere.comissao - zero(l.o.v.comissao)) <= 3 && Math.abs(confere.servico - zero(l.o.v.servico)) <= 5;
    const nova = reproduz ? recalcularTarifas(base.tarifas, oi, baseNova / q, q) : { estado: "indeterminada", motivo: confere.motivo || "a regra observada não reproduz a cobrança original deste pedido" };
    if (nova.estado === "observada") {
      mudar(l, "comissao", nova.comissao);
      mudar(l, "servico", nova.servico);
      l.tarifa = { assinatura: nova.assinatura, amostra: nova.amostra, mudouFaixa: nova.mudouFaixa };
    } else aviso(nova.motivo);
  }
  // Afiliados: o percentual efetivo do próprio pedido.
  for (const id of ["afiliados_comissao", "afiliados_servico"]) if (l.o.v[id]) mudar(l, id, Math.round(l.o.v[id] * fator));
  // Recarga/serviço técnico: só quando a extração mostra um percentual único.
  const pct = base.tarifas.recargaPct;
  if (l.o.v.recarga_ads && pct !== null && Math.abs(l.o.v.recarga_ads - Math.round(baseAntiga * pct)) <= 1) mudar(l, "recarga_ads", Math.round(baseNova * pct));
}

function fatiar(total, linhas) {
  if (total === 0) return linhas.map(() => 0);
  const pesos = linhas.map((l) => ({ quantidade: l.a.quantidade, bruto: zero(l.a.v.receita_bruta) }));
  return ratear(total, pesos);
}

function aplicarOperacoes({ base, operacoes, calcular = true }) {
  const ops = operacoes.map((op, i) => ({ ...op, ordem: i, valorCent: typeof op.valor === "number" ? cent(op.valor) : null }))
    .sort((a, b) => a.fase - b.fase || a.ordem - b.ordem);
  const abertos = new Map();
  const abrir = (sn) => { let w = abertos.get(sn); if (!w) abertos.set(sn, (w = abrirPedido(base, sn))); return w; };
  const ignorados = new Set();
  const periodo = { ...base.ajustes };
  const extrasPeriodo = []; // { op, nome, valor(cent, + despesa) }
  const avisos = [];
  const tocadoPor = new Map(); // `${sn}#${i}|comp` → op.id
  const porOperacao = new Map();
  let resultadoAlvo = null;

  for (const op of ops) {
    const st = { id: op.id, componente: rotuloDoComponente(op), pedidos: 0, linhas: 0, unidades: 0, produtos: 0, antes: 0, depois: 0, foraDoResultado: 0, naoAlteraveis: [], conflitos: [] };
    porOperacao.set(op.id, st);
    const naoAlteravel = new Map();
    const recusar = (motivo, sn) => { const x = naoAlteravel.get(motivo) || { motivo, quantidade: 0, exemplos: [] }; x.quantidade += 1; if (x.exemplos.length < 5) x.exemplos.push(sn); naoAlteravel.set(motivo, x); };

    if (op.tipo === "periodo") {
      const original = base.ajustes[op.componente] ?? null;
      const atual = periodo[op.componente] ?? null;
      st.antes = cent(atual); st.semValorAntes = atual === null;
      const n = op.operacao === "restaurar" ? cent(original) : op.operacao === "ignorar" ? null : novoValor(op, zero(cent(atual)));
      if (n !== null && n < 0) { recusar("o valor ficaria negativo", "—"); st.depois = st.antes; }
      else { periodo[op.componente] = n === null ? null : n / 100; st.depois = n; }
      st.naoAlteraveis = [...naoAlteravel.values()];
      continue;
    }
    if (op.tipo === "resultado") { resultadoAlvo = { op, st }; continue; }
    if (op.tipo === "personalizado" && op.base === "periodo") {
      const v = (op.natureza === "credito" ? -1 : 1) * op.valorCent;
      extrasPeriodo.push({ op: op.id, nome: op.nome, valor: v });
      st.depois = v;
      continue;
    }

    const alvo = resolverEscopo(base, op.escopo);
    const produtos = new Set();
    const pendentesDeRateio = [];
    for (const [sn, indices] of alvo) {
      if (op.tipo === "participacao") {
        const w = abrir(sn);
        if (!w.participa) { recusar("o pedido já não participa do resultado desta visão", sn); st.foraDoResultado += 1; continue; }
        if (ignorados.has(sn)) { recusar("já ignorado por outra alteração", sn); continue; }
        ignorados.add(sn); w.tocado = true;
        st.pedidos += 1; st.linhas += w.linhas.length; st.antes += soma(w.linhas, (l) => l.o.v.repasse);
        for (const l of w.linhas) { st.unidades += l.quantidade || 0; produtos.add(`${l.itemId}|${l.modelId}`); }
        continue;
      }
      const w = abrir(sn);
      if (w.decomposto.semFinanceiro || !w.linhas.length) { recusar("pedido sem dados financeiros na extração", sn); continue; }
      if (!w.participa || ignorados.has(sn)) { st.foraDoResultado += 1; recusar(ignorados.has(sn) ? "pedido ignorado nesta versão" : "fora do resultado desta visão: não altera LC nem resultado", sn); continue; }
      const linhas = indices.map((i) => w.linhas[i]);

      if (op.tipo === "personalizado") {
        const validas = linhas.filter((l) => l.calculavel || l.a.custo !== null);
        if (!validas.length) { recusar("linha sem custo: o LC não é calculado", sn); continue; }
        for (const l of validas) { pendentesDeRateio.push({ w, l }); produtos.add(`${l.itemId}|${l.modelId}`); st.unidades += l.a.quantidade || 0; st.linhas += 1; }
        st.pedidos += 1;
        continue;
      }

      // ── componente ──
      const id = op.componente;
      let alterou = 0;
      const marcar = (l) => {
        const k = `${sn}#${l.indice}|${id}`;
        if (tocadoPor.has(k) && tocadoPor.get(k) !== op.id) st.sobrepostas = (st.sobrepostas || 0) + 1;
        tocadoPor.set(k, op.id);
        alterou += 1; st.linhas += 1; st.unidades += l.a.quantidade || 0; produtos.add(`${l.itemId}|${l.modelId}`);
      };

      if (COMERCIAIS.has(id)) {
        for (const l of linhas) {
          if (!(l.o.quantidade > 0) || !(l.o.v.receita_bruta > 0)) { recusar("sem preço ou quantidade na extração", sn); continue; }
          const antes = { bruto: l.a.v.receita_bruta, cupom: zero(l.a.v.cupom_vendedor), q: l.a.quantidade };
          let bruto = antes.bruto, cupom = antes.cupom, q = antes.q;
          if (op.operacao === "restaurar") {
            if (id === "cupom_vendedor") cupom = zero(l.o.v.cupom_vendedor); else { bruto = l.o.v.receita_bruta; q = l.o.quantidade; }
          } else if (id === "quantidade") {
            q = Math.round(op.operacao === "definir" ? op.valor : op.operacao === "somar" ? antes.q + op.valor : op.operacao === "subtrair" ? antes.q - op.valor
              : antes.q * (1 + (op.operacao === "aumentar_pct" ? 1 : -1) * (op.valor / 100)));
            bruto = Math.round((antes.bruto / antes.q) * q);
          } else if (id === "cupom_vendedor") {
            cupom = op.operacao === "definir_pct" ? Math.round(antes.bruto * (op.valor / 100)) : novoValor(op, antes.cupom);
          } else {
            const unitario = id === "preco" && ["definir", "somar", "subtrair"].includes(op.operacao);
            bruto = unitario ? (op.operacao === "definir" ? op.valorCent * q : antes.bruto + (op.operacao === "somar" ? 1 : -1) * op.valorCent * q) : novoValor(op, antes.bruto);
          }
          if (!(q >= 1) || !(bruto > 0) || cupom < 0 || cupom > bruto) { recusar("o preço, o cupom ou a quantidade ficariam inválidos", sn); continue; }
          st.antes += id === "quantidade" ? antes.q * 100 : id === "cupom_vendedor" ? antes.cupom : antes.bruto;
          st.depois += id === "quantidade" ? q * 100 : id === "cupom_vendedor" ? cupom : bruto;
          l.a.quantidade = q;
          mudar(l, "receita_bruta", bruto);
          mudar(l, "cupom_vendedor", cupom);
          if (op.operacao === "restaurar") { for (const c of ["comissao", "servico", "afiliados_comissao", "afiliados_servico", "recarga_ads"]) mudar(l, c, l.o.v[c]); }
          else if (op.modoPreco === "recalcular") recalcularDependentes(base, w, l, avisos);
          if (q !== l.o.quantidade) w.custosTocados = true;
          marcar(l);
        }
      } else if (["custo_unitario", "cmv", "aliquota", "imposto", "base_imposto"].includes(id)) {
        for (const l of linhas) {
          const a = l.a;
          const q = a.quantidade;
          if (!(q > 0)) { recusar("sem quantidade na extração", sn); continue; }
          const bruto = zero(a.v.receita_bruta);
          if (id === "base_imposto") { a.baseImposto = op.operacao === "restaurar" ? "receita_bruta" : op.valor; marcar(l); w.custosTocados = true; continue; }
          if (id === "aliquota") {
            const atual = a.aliquota;
            if (atual === null && !["definir", "zerar", "ignorar", "restaurar"].includes(op.operacao)) { recusar("sem alíquota na base: defina um valor", sn); continue; }
            const n = op.operacao === "restaurar" ? l.o.aliquota : op.operacao === "definir" ? op.valor : op.operacao === "somar" ? atual + op.valor : op.operacao === "subtrair" ? atual - op.valor
              : op.operacao === "aumentar_pct" ? atual * (1 + op.valor / 100) : op.operacao === "reduzir_pct" ? atual * (1 - op.valor / 100) : 0;
            if (n !== null && (n < 0 || n > 100)) { recusar("a alíquota ficaria fora de 0% a 100%", sn); continue; }
            st.antes += impostoDa(l, atual); a.aliquota = n; st.depois += impostoDa(l, n); marcar(l); w.custosTocados = true; continue;
          }
          if (id === "imposto") {
            if (!(bruto > 0)) { recusar("sem receita para o imposto", sn); continue; }
            const atual = impostoDa(l, a.aliquota);
            const n = op.operacao === "restaurar" ? impostoDa(l, l.o.aliquota) : novoValor(op.por === "unidade" ? { ...op, valorCent: op.valorCent * q } : op, atual);
            if (n < 0) { recusar("o imposto ficaria negativo", sn); continue; }
            a.aliquota = op.operacao === "restaurar" ? l.o.aliquota : (n / bruto) * 100; a.baseImposto = "receita_bruta";
            st.antes += atual; st.depois += n; marcar(l); w.custosTocados = true; continue;
          }
          const atual = a.custo;
          if (atual === null && !["definir", "restaurar", "definir_pct"].includes(op.operacao)) { recusar("sem custo na base: defina um valor", sn); continue; }
          let n;
          if (op.operacao === "restaurar") n = l.o.custo;
          else if (op.operacao === "definir_pct") n = (zero(a.v.receita) * (op.valor / 100)) / 100 / q;
          else {
            const k = id === "cmv" && op.por !== "unidade" ? 1 / q : 1;
            n = op.operacao === "definir" ? op.valor * k : op.operacao === "somar" ? atual + op.valor * k : op.operacao === "subtrair" ? atual - op.valor * k
              : op.operacao === "aumentar_pct" ? atual * (1 + op.valor / 100) : op.operacao === "reduzir_pct" ? atual * (1 - op.valor / 100) : 0;
          }
          if (n !== null && n < 0) { recusar("o custo ficaria negativo", sn); continue; }
          st.antes += atual === null ? 0 : cent(round2(atual * q)); st.depois += n === null ? 0 : cent(round2(n * q));
          a.custo = n; marcar(l); w.custosTocados = true;
        }
      } else if (id === "repasse" || id === "ajuste_repasse") {
        const atual = soma(linhas, (l) => l.a.v.repasse);
        const original = soma(linhas, (l) => l.o.v.repasse);
        const mexeu = linhas.some((l) => COMPONENTES.some((c) => c.papel === "repasse" && c.id !== "ajuste_repasse" && zero(l.a.v[c.id]) !== zero(l.o.v[c.id])));
        const q = soma(linhas, (l) => l.a.quantidade);
        const n = op.operacao === "restaurar" ? original : novoValor(op.por === "unidade" ? { ...op, valorCent: op.valorCent * q } : op, atual);
        if (op.operacao === "definir" && mexeu) st.conflitos.push({ codigo: "REPASSE_SUBSTITUI_COMPONENTES", pedido: sn });
        const partes = fatiar(n, linhas);
        linhas.forEach((l, i) => { mudar(l, "ajuste_repasse", zero(l.a.v.ajuste_repasse) + partes[i] - zero(l.a.v.repasse)); marcar(l); });
        st.antes += atual; st.depois += n;
      } else {
        // Tarifas, afiliados, frete, recarga: componente já dentro do repasse.
        if (linhas.every((l) => l.a.v[id] === null || l.a.v[id] === undefined) && !["definir", "definir_pct"].includes(op.operacao)) { recusar("valor não informado pela Shopee neste pedido", sn); continue; }
        const atual = soma(linhas, (l) => l.a.v[id]);
        let partes;
        if (op.operacao === "restaurar") partes = linhas.map((l) => l.o.v[id]);
        else if (op.operacao === "definir_pct") partes = linhas.map((l) => Math.round(zero(l.a.v.receita) * (op.valor / 100)));
        else if (op.operacao.endsWith("_pct")) partes = linhas.map((l) => novoValor(op, zero(l.a.v[id])));
        else {
          const q = soma(linhas, (l) => l.a.quantidade);
          const n = novoValor(op.por === "unidade" && op.valorCent !== null ? { ...op, valorCent: op.valorCent * q } : op, atual);
          if (n < 0 && atual >= 0) { recusar("o valor ficaria negativo", sn); continue; }
          partes = op.por === "unidade" && op.operacao === "definir" ? linhas.map((l) => op.valorCent * (l.a.quantidade || 0)) : fatiar(n, linhas);
        }
        linhas.forEach((l, i) => { mudar(l, id, partes[i]); marcar(l); });
        st.antes += atual; st.depois += partes.reduce((s, x) => s + zero(x), 0);
      }
      if (alterou) { st.pedidos += 1; w.tocado = true; }
    }

    if (op.tipo === "personalizado" && pendentesDeRateio.length) {
      const sinal = op.natureza === "credito" ? -1 : 1;
      const grupos = new Map();
      const chave = { total: () => "t", produto: ({ l }) => `${l.itemId}|${l.modelId}`, pedido: ({ w }) => w.sn }[op.base];
      const lancar = (x, v) => {
        if (op.incidencia === "resultado") return;
        x.l.a.extra += v; x.l.personalizados.push({ op: op.id, nome: op.nome, valor: v }); x.w.tocado = true;
      };
      let total = 0;
      if (chave) {
        for (const x of pendentesDeRateio) { const k = chave(x); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(x); }
        for (const g of grupos.values()) {
          const partes = fatiar(op.valorCent, g.map((x) => x.l));
          g.forEach((x, i) => { lancar(x, sinal * partes[i]); total += sinal * partes[i]; });
        }
      } else {
        for (const x of pendentesDeRateio) {
          const a = x.l.a;
          const v = op.base === "unidade" ? op.valorCent * (a.quantidade || 0) : op.base === "linha" ? op.valorCent
            : Math.round(zero(op.base === "pct_receita" ? a.v.receita : a.v.repasse) * (op.valor / 100));
          lancar(x, sinal * v); total += sinal * v;
        }
      }
      if (op.incidencia === "resultado") extrasPeriodo.push({ op: op.id, nome: op.nome, valor: total });
      st.depois = total;
    }
    st.produtos = produtos.size;
    st.naoAlteraveis = [...naoAlteravel.values()];
    if (st.sobrepostas) st.conflitos.push({ codigo: "SOBREPOE_ALTERACAO", linhas: st.sobrepostas });
  }

  const tocados = new Map([...abertos].filter(([, w]) => w.tocado));
  const despesasDoPeriodo = () => extrasPeriodo.reduce((s, x) => s + x.valor, 0) / 100;
  const rodar = (pedidos) => calcularComTrabalho(base, { tocados, ignorados, periodo, despesasDoPeriodo: despesasDoPeriodo(), pedidos });
  let resultado = calcular ? rodar(null) : null;
  if (resultadoAlvo && calcular) {
    const { op, st } = resultadoAlvo;
    const atual = cent(resultado.summary.finalResult);
    if (atual === null) st.naoAlteraveis = [{ motivo: "o resultado final não está calculado", quantidade: 1, exemplos: [] }];
    else {
      extrasPeriodo.push({ op: op.id, nome: op.rotulo || "Ajuste direto no resultado", valor: atual - op.valorCent, ajusteDireto: true });
      st.antes = atual; st.depois = op.valorCent;
      resultado = rodar(null);
    }
  }
  return { resultado, tocados, ignorados, periodo, extrasPeriodo, avisos, porOperacao, rodar };
}

function impostoDa(l, aliquota) {
  if (aliquota === null || aliquota === undefined) return 0;
  return cent(round2((zero(l.a.v.receita_bruta) / 100) * (aliquotaEfetiva(l, aliquota) / 100)));
}
// O motor incide sobre o preço praticado: outra base vira alíquota equivalente.
function aliquotaEfetiva(l, aliquota = l.a.aliquota) {
  if (aliquota === null || l.a.baseImposto === "receita_bruta") return aliquota;
  const bruto = zero(l.a.v.receita_bruta);
  return bruto > 0 ? aliquota * (zero(l.a.v[l.a.baseImposto]) / bruto) : aliquota;
}

// Pedido virtual: só os campos que mudaram, deslocados pela diferença.
function pedidoVirtual(w) {
  const oi = w.decomposto.oi;
  const dif = (id) => soma(w.linhas, (l) => zero(l.a.v[id]) - zero(l.o.v[id]));
  const campo = (k, d) => (d ? { [k]: round2((Number(oi[k]) || 0) + d / 100) } : {});
  const dServ = dif("servico") + dif("afiliados_servico");
  const dRep = dif("repasse");
  const novo = {
    ...oi,
    items: oi.items.map((it, i) => {
      const l = w.linhas[i];
      return {
        ...it,
        ...(l.a.v.receita_bruta !== l.o.v.receita_bruta ? { discounted_price: l.a.v.receita_bruta / 100 } : {}),
        ...(zero(l.a.v.cupom_vendedor) !== zero(l.o.v.cupom_vendedor) ? { discount_from_voucher_seller: l.a.v.cupom_vendedor / 100 } : {}),
        ...(l.a.quantidade !== l.o.quantidade ? { quantity_purchased: l.a.quantidade } : {}),
      };
    }),
    ...campo("order_discounted_price", dif("receita_bruta")), ...campo("voucher_from_seller", dif("cupom_vendedor")),
    ...campo("commission_fee", dif("comissao")), ...campo("net_commission_fee", dif("comissao")),
    ...campo("service_fee", dServ), ...campo("net_service_fee", dServ),
    ...campo("seller_transaction_fee", dif("transacao")), ...campo("seller_order_processing_fee", dif("processamento")),
    ...campo("order_ams_commission_fee", dif("afiliados_comissao")),
    ...campo("buyer_paid_shipping_fee", dif("frete_comprador")), ...campo("shopee_shipping_rebate", dif("frete_subsidio")),
    ...campo("actual_shipping_fee", dif("frete_real")), ...campo("reverse_shipping_fee", dif("frete_reverso")),
    ...campo("shipping_seller_protection_fee_amount", dif("protecao_frete")),
    ...campo("ads_escrow_top_up_fee_or_technical_support_fee", dif("recarga_ads")), ...campo("seller_coin_cash_back", dif("cashback_vendedor")),
    ...(oi.escrow_amount === null || oi.escrow_amount === undefined ? {} : campo("escrow_amount", dRep)),
    ...(oi.escrow_amount_after_adjustment === null || oi.escrow_amount_after_adjustment === undefined ? {} : campo("escrow_amount_after_adjustment", dRep)),
  };
  return { pedido: { ...w.pedido, escrow: { ...w.pedido.escrow, order_income: novo } }, dRep };
}

// Roda o motor oficial sobre a extração virtual. `pedidos` (Set) restringe o
// cálculo a um subconjunto — usado para atribuir impacto por alteração.
function calcularComTrabalho(base, { tocados, ignorados, periodo, despesasDoPeriodo, pedidos }) {
  const liberacoes = { ...base.liberacoes };
  const lista = [];
  for (const p of base.snapshot.pedidos) {
    if (pedidos && !pedidos.has(p.orderSn)) continue;
    const w = tocados.get(p.orderSn);
    if (!w || w.decomposto.semFinanceiro) { lista.push(p); continue; }
    const v = pedidoVirtual(w);
    lista.push(v.pedido);
    const lib = liberacoes[p.orderSn];
    if (lib && v.dRep && lib.payoutAmount !== null && lib.payoutAmount !== undefined) liberacoes[p.orderSn] = { ...lib, payoutAmount: round2(Number(lib.payoutAmount) + v.dRep / 100) };
  }
  const contador = new Map(); // o motor percorre as linhas do pedido em ordem
  return calcularFechamentoShopeeApi({
    snapshot: { ...base.snapshot, pedidos: lista, liberacoes: { ...(base.snapshot.liberacoes || { disponivel: false }), liberacoes }, ...(pedidos ? { cobertura: null } : {}) },
    costMap: base.costMap,
    ajustes: periodo,
    metodologia: base.metodologia,
    custoDaLinha(line, costRow) {
      const w = tocados.get(line.id);
      if (!w) return costRow;
      const i = contador.get(line.id) || 0;
      contador.set(line.id, i + 1);
      if (!w.custosTocados) return costRow;
      const l = w.linhas[i];
      if (l.a.custo === l.o.custo && l.a.aliquota === l.o.aliquota && l.a.baseImposto === "receita_bruta") return costRow;
      if (l.a.custo === null) return null;
      const aliq = aliquotaEfetiva(l);
      // Custo zero é decisão explícita do gestor; o motor exige > 0.
      return { ...(costRow || {}), cost: l.a.custo > 0 ? l.a.custo : 1e-9, taxPercent: aliq === null ? 0 : aliq, taxPercentKnown: aliq !== null };
    },
    ganchos: {
      classeOriginal: (sn) => (tocados.has(sn) && base.porPedido.get(sn) ? CLASSE_POR_ROTULO.get(base.porPedido.get(sn).Classificação) : null),
      participa: (sn) => !ignorados.has(sn),
      repasseDasLinhas(sn, nets) {
        const w = tocados.get(sn);
        return w ? w.linhas.map((l) => l.a.v.repasse / 100) : nets;
      },
      despesaDaLinha(sn, i) { const w = tocados.get(sn); return w ? w.linhas[i].a.extra / 100 : 0; },
      despesasDoPeriodo,
    },
  });
}

// Impacto de cada alteração, na ordem de aplicação: a soma dos impactos é
// exatamente a diferença entre o ajustado e o original.
function impactoPorOperacao({ base, operacoes }) {
  const ordenadas = operacoes.map((op, i) => ({ op, i })).sort((a, b) => a.op.fase - b.op.fase || a.i - b.i).map((x) => x.op);
  const completo = aplicarOperacoes({ base, operacoes });
  const alvo = new Set([...completo.tocados.keys()]);
  const b = base.resultado.summary;
  const medir = (prefixo) => {
    const r = aplicarOperacoes({ base, operacoes: prefixo, calcular: false });
    const s = r.rodar(alvo).summary;
    return { lc: zero(cent(s.contributionProfitTotal)), receita: zero(cent(s.revenueWithCost)), despesas: zero(cent(s.adsTotal)) + zero(cent(s.affiliatesTotal)) + zero(cent(s.fullCostTotal)) + zero(cent(s.outrasDespesasTotal)), st: r.porOperacao };
  };
  let ant = medir([]);
  const zeroBase = ant;
  const mc = (m) => { const rec = zero(cent(b.revenueWithCost)) + m.receita - zeroBase.receita; return rec ? (zero(cent(b.contributionProfitTotal)) + m.lc - zeroBase.lc) / rec : null; };
  return ordenadas.map((op, k) => {
    const m = medir(ordenadas.slice(0, k + 1));
    // Ajuste direto: o valor absoluto só existe no total; o impacto é o resto.
    const lc = (m.lc - ant.lc) / 100;
    const out = { id: op.id, impactoLc: lc, impactoResultado: op.tipo === "resultado" ? null : round2(lc - (m.despesas - ant.despesas) / 100), impactoMc: mc(m) === null || mc(ant) === null ? null : mc(m) - mc(ant), ...resumoDaOperacao(completo.porOperacao.get(op.id)) };
    if (op.tipo === "resultado") { const x = completo.extrasPeriodo.find((e) => e.op === op.id); out.impactoResultado = x ? -x.valor / 100 : 0; }
    else ant = m;
    return out;
  });
}

function resumoDaOperacao(st) {
  return { componente: st.componente, pedidos: st.pedidos, linhas: st.linhas, unidades: st.unidades, produtos: st.produtos, antes: st.antes === null ? null : st.antes / 100, depois: st.depois === null ? null : st.depois / 100, foraDoResultado: st.foraDoResultado, naoAlteraveis: st.naoAlteraveis, conflitos: st.conflitos.length > 20 ? [...st.conflitos.slice(0, 20), { codigo: "MAIS", linhas: st.conflitos.length - 20 }] : st.conflitos };
}

// Um pedido sozinho no motor oficial, em qualquer visão (explica a participação).
function motorDoPedido(base, sn, visao) {
  const ajustes = { ...base.ajustes };
  delete ajustes.visaoFinanceira;
  if (visao === "vendas_validas") ajustes.visaoFinanceira = visao;
  const p = base.pedidos.get(sn);
  const r = calcularFechamentoShopeeApi({ snapshot: { ...base.snapshot, pedidos: [p], cobertura: null, erros: [], avisos: [] }, costMap: base.costMap, ajustes });
  return r.orderRows[0] ? { row: r.orderRows[0], participa: r.detailedRows.length > 0 } : null;
}

module.exports = { motorDoPedido, prepararBase, resolverEscopo, abrirPedido, aplicarOperacoes, impactoPorOperacao, resumoDaOperacao, aliquotaEfetiva };
