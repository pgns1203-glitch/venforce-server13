// Gestão de custos a partir do Financeiro Shopee (E4).
//
// Corrige/cadastra o custo de produtos vendidos DIRETO na base oficial que o
// fechamento usa (PostgreSQL, tabela `custos`) — nunca uma base paralela:
//   · a base é resolvida NO SERVIDOR pelo mesmo caminho do fechamento
//     (cliente + Conta Shopee → base vinculada); o Portal nunca escolhe slug;
//   · identidade da linha = Item + Model (FIN-508), pelo upsert de Bases de
//     sempre (upsertCustoBase → upsertVariacaoShopee); só o CUSTO muda —
//     imposto e taxa fixa ficam como estão (linha nova: padrão da base);
//   · lote TRANSACIONAL: tudo ou nada, com a auditoria (valor anterior,
//     valor novo, usuário, horário) gravada na MESMA transação;
//   · conflito: se o custo mudou desde a prévia, recusa (409) sem gravar.
// Fechamentos salvos não mudam: cada versão guarda a base congelada.
// Nada aqui chama a Shopee.
const crypto = require("crypto");
const defaultPool = require("../../../config/database");
const {
  normalizarProdutoIdShopee,
  upsertCustoBase,
  resolverBaseVinculada,
} = require("../../bases/baseCustosService");
const { resolverContexto, contaLiberada } = require("./fechamentoShopeeApiService");
const { resolverClientePorIdOuSlug, obterConta } = require("../../clienteContas/clienteContaService");
const { assertBaseNaCarteira } = require("../../squads/authorizationService");

const MAX_ITENS_LOTE = 500;
const MAX_IDENTIDADES_CONSULTA = 3000;
const CUSTO_MAXIMO = 1e9;

function criarErro(statusCode, message, code, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  err.payload = { ok: false, code, erro: message, ...extra };
  return err;
}

function defaultDeps() {
  return { db: defaultPool, resolverClientePorIdOuSlug, obterConta, contaLiberada, resolverBaseVinculada, upsertCustoBase, assertBaseNaCarteira, now: Date.now };
}

const chave = (item, model) => `${item}|${model || ""}`;

function numeroOuNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Identidade Shopee como o importador grava (aspas, ".0", notação científica).
function identidade(raw) {
  const item = normalizarProdutoIdShopee(raw && raw.item != null ? String(raw.item) : "");
  const modelBruto = normalizarProdutoIdShopee(raw && raw.model != null ? String(raw.model) : "");
  const model = modelBruto && modelBruto !== "0" ? modelBruto : "";
  if (!item || !/^\d+$/.test(item) || (model && !/^\d+$/.test(model))) return null;
  return { item, model };
}

// Base da Conta pelo MESMO caminho do fechamento Shopee (buildCostRowsFromBase
// → resolverBaseVinculada com cliente + conta). Mesmas checagens de conta:
// pertence ao cliente, ativa, Shopee, liberada para o fechamento via API.
// A base também passa pela MESMA guarda de carteira do upsert de Bases
// (requireBaseNaCarteira): quem não pode editar a base aqui não edita.
async function resolverBase({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, user }, deps) {
  const ctx = await resolverContexto({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  let base;
  try {
    base = await deps.resolverBaseVinculada({ baseId: null, clienteSlug: ctx.cliente.slug, marketplace: "shopee", clienteContaId: ctx.conta.id });
  } catch (err) {
    throw criarErro(409, `Base de custos Shopee não resolvida para esta conta: ${(err && (err.payload?.erro || err.message)) || "—"}`, "BASE_NAO_RESOLVIDA");
  }
  if (!base || !Number.isInteger(Number(base.id))) throw criarErro(409, "Sem base de custos Shopee vinculada a esta conta.", "BASE_NAO_RESOLVIDA");
  await deps.assertBaseNaCarteira(user || {}, String(base.id), { bySlug: false, estrita: true });
  return { ctx, base: { id: Number(base.id), slug: base.slug || null, nome: base.nome || null } };
}

// Outras contas/clientes que usam a MESMA base (o custo muda para todas).
async function contasQueUsamABase(db, baseId) {
  const r = await db.query(
    `SELECT DISTINCT v.cliente_id, c.nome AS cliente_nome, v.cliente_conta_id, cc.nome AS conta_nome, v.marketplace
       FROM base_cliente_vinculos v
       JOIN clientes c ON c.id = v.cliente_id
       LEFT JOIN cliente_contas cc ON cc.id = v.cliente_conta_id
      WHERE v.base_id = $1 AND v.ativo = true
      ORDER BY c.nome, cc.nome`,
    [baseId]
  );
  return r.rows.map((x) => ({
    clienteId: Number(x.cliente_id),
    cliente: x.cliente_nome,
    contaId: x.cliente_conta_id == null ? null : Number(x.cliente_conta_id),
    conta: x.conta_nome || null,
    marketplace: x.marketplace,
  }));
}

// Custos atuais da base para as identidades pedidas (uma consulta só).
async function custosAtuais(db, baseId, ids, { travar = false } = {}) {
  if (!ids.length) return new Map();
  const r = await db.query(
    `SELECT produto_id, COALESCE(id_model, '') AS id_model, custo_produto, imposto_percentual, taxa_fixa, produto_nome, variacao_nome, updated_at
       FROM custos
      WHERE base_id = $1 AND sku_id = '' AND sku = ''
        AND (produto_id, COALESCE(id_model, '')) IN (SELECT * FROM unnest($2::text[], $3::text[]))
      ${travar ? "FOR UPDATE" : ""}`,
    [baseId, ids.map((i) => i.item), ids.map((i) => i.model)]
  );
  const m = new Map();
  for (const row of r.rows) {
    m.set(chave(row.produto_id, row.id_model), {
      custo: numeroOuNull(row.custo_produto),
      imposto: numeroOuNull(row.imposto_percentual),
      taxaFixa: numeroOuNull(row.taxa_fixa),
      atualizadoEm: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
    });
  }
  return m;
}

// Variações (Model ≠ vazio) que a base tem para cada item pedido sem Model.
// O motor procura a venda sem Model pelo ID do item — e o ID do item também é
// chave da linha de variação. Então: item com UMA variação na base → o motor
// usa essa linha, e é ela que se corrige (alvo = Item + Model dela). Com mais
// de uma, o custo precisa de Model (uma linha "pai" nova seria recusada pelo
// upsert com SHOPEE_MODEL_OBRIGATORIO).
async function variacoesDosItens(db, baseId, itens) {
  const m = new Map();
  if (!itens.length) return m;
  const r = await db.query(
    `SELECT produto_id, id_model, custo_produto, imposto_percentual, taxa_fixa, updated_at FROM custos
      WHERE base_id = $1 AND sku_id = '' AND sku = '' AND COALESCE(id_model, '') <> '' AND produto_id = ANY($2::text[])
      ORDER BY id`,
    [baseId, itens]
  );
  for (const row of r.rows) {
    if (!m.has(row.produto_id)) m.set(row.produto_id, []);
    m.get(row.produto_id).push({
      model: row.id_model,
      atual: {
        custo: numeroOuNull(row.custo_produto),
        imposto: numeroOuNull(row.imposto_percentual),
        taxaFixa: numeroOuNull(row.taxa_fixa),
        atualizadoEm: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
      },
    });
  }
  return m;
}

function lerIdentidades(lista, limite) {
  if (!Array.isArray(lista) || !lista.length) throw criarErro(400, "Informe ao menos um produto.", "ITENS_OBRIGATORIOS");
  if (lista.length > limite) throw criarErro(400, `No máximo ${limite} produtos por vez.`, "LIMITE_ITENS");
  const vistos = new Set();
  const ids = [];
  for (const raw of lista) {
    const id = identidade(raw);
    if (!id) throw criarErro(400, `Produto inválido: Item ${raw && raw.item} · Model ${raw && raw.model}.`, "IDENTIDADE_INVALIDA");
    const k = chave(id.item, id.model);
    if (vistos.has(k)) throw criarErro(400, `Produto repetido no lote: Item ${id.item}${id.model ? ` · Model ${id.model}` : ""}.`, "ITEM_DUPLICADO");
    vistos.add(k);
    ids.push({ ...id, raw });
  }
  return ids;
}

// POST .../custos/consultar — base, quem mais usa a base e o custo ATUAL de
// cada produto pedido. Só leitura.
async function consultarCustosShopee({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, itens, user = null }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const { ctx, base } = await resolverBase({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, user }, deps);
  const ids = lerIdentidades(itens, MAX_IDENTIDADES_CONSULTA);
  const atuais = await custosAtuais(deps.db, base.id, ids);
  const variacoes = await variacoesDosItens(deps.db, base.id, [...new Set(ids.filter((i) => !i.model && !atuais.has(chave(i.item, ""))).map((i) => i.item))]);
  return {
    ok: true,
    conta: ctx.conta,
    base,
    contas: await contasQueUsamABase(deps.db, base.id),
    custos: ids.map(({ item, model }) => {
      const a = atuais.get(chave(item, model)) || null;
      const vars = !a && !model ? variacoes.get(item) || [] : [];
      // Venda sem Model, item com uma única linha (de variação) na base: é a
      // linha que o fechamento usa — mostrar e corrigir ELA.
      if (vars.length === 1) return { item, model, alvo: { item, model: vars[0].model }, atual: vars[0].atual, conflito: null };
      return {
        item,
        model,
        alvo: { item, model },
        atual: a,
        conflito: vars.length > 1 ? "SHOPEE_MODEL_OBRIGATORIO" : null,
        variacoesNaBase: vars.length > 1 ? vars.length : undefined,
      };
    }),
  };
}

// POST .../custos/aplicar — grava o lote na base oficial, numa transação.
// Cada item: { item, model, custo, custoAnterior } — custoAnterior é o valor
// que a tela mostrou (null = não havia custo); divergiu → 409, nada gravado.
async function aplicarCustosShopee({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, itens, user = null, usuario = {}, ip = null }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const { ctx, base } = await resolverBase({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, user }, deps);
  const ids = lerIdentidades(itens, MAX_ITENS_LOTE);
  for (const i of ids) {
    const custo = numeroOuNull(i.raw.custo);
    if (custo === null || custo <= 0 || custo > CUSTO_MAXIMO) {
      throw criarErro(400, `Custo inválido para o Item ${i.item}${i.model ? ` · Model ${i.model}` : ""}: informe um valor maior que zero.`, "CUSTO_INVALIDO");
    }
    i.custo = Math.round(custo * 100) / 100;
    i.custoAnteriorVisto = i.raw.custoAnterior === undefined ? undefined : numeroOuNull(i.raw.custoAnterior);
  }

  const lote = crypto.randomUUID();
  const cliente = await (deps.db.connect ? deps.db.connect() : deps.db);
  const liberar = () => (cliente.release ? cliente.release() : undefined);
  const aplicados = [];
  try {
    await cliente.query("BEGIN");
    const atuais = await custosAtuais(cliente, base.id, ids, { travar: true });
    const divergentes = ids
      .filter((i) => i.custoAnteriorVisto !== undefined)
      .filter((i) => {
        const a = atuais.get(chave(i.item, i.model));
        return (a ? a.custo : null) !== i.custoAnteriorVisto;
      });
    if (divergentes.length) {
      throw criarErro(409, `O custo de ${divergentes.length} produto(s) mudou na base desde que a tela foi aberta. Revise e confirme de novo.`, "CUSTO_MUDOU", {
        itens: divergentes.map((i) => ({ item: i.item, model: i.model, custoAtual: atuais.get(chave(i.item, i.model))?.custo ?? null, custoVisto: i.custoAnteriorVisto })),
      });
    }
    for (const i of ids) {
      const anterior = atuais.get(chave(i.item, i.model)) || null;
      let resultado;
      try {
        resultado = await deps.upsertCustoBase({
          baseId: base.id,
          produtoIdNorm: i.item,
          skuIdNorm: "",
          custoProduto: i.custo,
          impostoPercentualOpt: { tem: false, numero: null },
          taxaFixaOpt: { tem: false, numero: null },
          idModel: i.model || null,
          produtoNome: i.raw.produtoNome,
          variacaoNome: i.raw.variacaoNome,
          marketplace: "shopee",
          db: cliente,
        });
      } catch (err) {
        const payload = err && err.payload;
        throw criarErro(
          err && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500,
          `Item ${i.item}${i.model ? ` · Model ${i.model}` : ""}: ${(payload && payload.erro) || (err && err.message) || "falha ao gravar"}. Nenhum custo do lote foi gravado.`,
          (payload && payload.code) || (err && err.code) || "FALHA_AO_GRAVAR",
          { item: i.item, model: i.model }
        );
      }
      const novo = resultado.custo || {};
      const registro = {
        item: i.item,
        model: i.model,
        acao: resultado.acao,
        custoAnterior: anterior ? anterior.custo : null,
        custoNovo: numeroOuNull(novo.custo_produto),
        impostoAnterior: anterior ? anterior.imposto : null,
        impostoNovo: numeroOuNull(novo.imposto_percentual),
        taxaFixa: numeroOuNull(novo.taxa_fixa),
      };
      aplicados.push(registro);
      // Auditoria na MESMA transação (activity_logs, a mesma ação do upsert
      // de Bases) — com o valor anterior, que o upsert avulso não registra.
      await cliente.query(
        "INSERT INTO activity_logs (user_id, user_email, user_nome, acao, detalhes, ip, status) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [
          usuario.userId ?? null, usuario.userEmail ?? null, usuario.userNome ?? null,
          "base.custo.upsert",
          JSON.stringify({
            origem: "financeiro-shopee",
            lote,
            itens_no_lote: ids.length,
            base_id: base.id,
            base_slug: base.slug,
            cliente_conta_id: ctx.conta.id,
            produto_id: i.item,
            id_model: i.model || null,
            acao: registro.acao,
            custo_anterior: registro.custoAnterior,
            custo_produto: registro.custoNovo,
            imposto_anterior: registro.impostoAnterior,
            imposto_percentual: registro.impostoNovo,
            taxa_fixa: registro.taxaFixa,
          }),
          ip,
          "sucesso",
        ]
      );
    }
    await cliente.query("COMMIT");
  } catch (err) {
    try {
      await cliente.query("ROLLBACK");
    } catch (_) {
      // conexão perdida: o PostgreSQL já descarta a transação
    }
    throw err;
  } finally {
    liberar();
  }
  return { ok: true, lote, base, conta: ctx.conta, aplicados };
}

module.exports = { consultarCustosShopee, aplicarCustosShopee, MAX_ITENS_LOTE, identidade };
