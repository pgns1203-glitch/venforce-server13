// server/services/financeiro/bibliotecaFinanceiraService.js
//
// Biblioteca Financeira — os documentos financeiros JÁ SALVOS de um cliente,
// de todos os marketplaces, mais a organização que a equipe dá a eles.
//
// Leitura: fechamentos salvos (entregas_cliente, tipo fechamento_mensal, de
// qualquer conta e marketplace do cliente) e cenários salvos do simulador
// Shopee, com os números GRAVADOS no resumo (nada é recalculado aqui), mais
// as pastas e a posição de cada item.
//
// Escrita: SÓ nas duas tabelas de organização (financeiro_biblioteca_*).
// Nenhuma função daqui altera entregas, cálculos, cenários ou valores.
// Arquivar tira o item das pastas da Biblioteca; não despublica, não apaga.
//
// Isolamento: tudo é chaveado pelo cliente já autorizado pela carteira (o
// controller recebe req.clienteAutorizado). Um item só entra numa pasta se o
// item E a pasta forem desse cliente; a pasta-pai também.

const pool = require("../../config/database");
const { classificarVinculos } = require("../../utils/vinculoFechamento");
const { ensureFinanceiroBibliotecaSchema } = require("../schema/schemaEnsure");
const { normalizarCompetencia } = require("../../utils/competenciaCanonica");

const TIPOS_ITEM = new Set(["entrega", "cenario"]);
const LIMITE_NOME = 120;
const LIMITE_DOCUMENTOS = 1000;
const LIMITE_PASTAS = 500;
const PROFUNDIDADE_MAXIMA = 8;

function criarErro(status, mensagem, codigo) {
  const err = new Error(mensagem);
  err.status = status;
  err.statusCode = status;
  err.codigo = codigo;
  return err;
}

function inteiroPositivo(valor, campo) {
  const n = Number(valor);
  if (!Number.isInteger(n) || n <= 0) throw criarErro(400, `${campo} inválido.`, "PARAMETRO_INVALIDO");
  return n;
}

function nomeValido(raw) {
  const nome = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!nome) throw criarErro(400, "Informe o nome da pasta.", "NOME_OBRIGATORIO");
  if (nome.length > LIMITE_NOME) throw criarErro(400, `O nome da pasta tem no máximo ${LIMITE_NOME} caracteres.`, "NOME_LONGO");
  return nome;
}

const numero = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

async function tabelaExiste(db, nome) {
  const r = await db.query("SELECT to_regclass($1) IS NOT NULL AS existe", [`public.${nome}`]);
  return r.rows[0]?.existe === true;
}

// ── Leitura ──────────────────────────────────────────────────────────────

async function listarBiblioteca({ clienteId }, deps = {}) {
  const db = deps.db || pool;
  const id = inteiroPositivo(clienteId, "cliente");
  await (deps.ensureSchema || ensureFinanceiroBibliotecaSchema)(db);

  const contas = await db.query(
    `SELECT id, marketplace, nome, ativo FROM cliente_contas WHERE cliente_id = $1 ORDER BY ativo DESC, marketplace, nome, id`,
    [id]
  );

  // Números = os GRAVADOS no resumo do fechamento salvo (mesmas chaves nos
  // motores MELI e Shopee). Ausente → null, nunca zero.
  const entregas = await db.query(
    `SELECT e.id, e.cliente_conta_id, e.periodo, e.titulo, e.status, e.publicado,
            e.created_at, e.updated_at, e.published_at,
            u.nome AS criado_por_nome,
            COALESCE(cc.marketplace, e.payload_json->>'marketplace', e.payload_json->'metadados'->>'marketplace') AS marketplace,
            COALESCE(e.payload_json->>'marketplace', e.payload_json->'metadados'->>'marketplace') AS marketplace_payload,
            e.payload_json->'metadados'->>'fonteVendas' AS fonte_vendas,
            CASE WHEN e.publicado THEN e.token_publico END AS token_publico,
            e.payload_json->'metadados'->'shopeeApi'->>'calculoId' AS calculo_id,
            e.payload_json->'summary'->>'finalResult' AS resultado_final,
            e.payload_json->'summary'->>'contributionProfitTotal' AS lc,
            e.payload_json->'summary'->>'contributionMarginCalculated' AS mc,
            e.payload_json->'summary'->>'calculatedCoveragePercent' AS cobertura,
            e.payload_json->'summary'->>'visaoFinanceira' AS visao_financeira
       FROM entregas_cliente e
       LEFT JOIN cliente_contas cc ON cc.id = e.cliente_conta_id AND cc.cliente_id = e.cliente_id
       LEFT JOIN users u ON u.id = e.created_by
      WHERE e.cliente_id = $1 AND e.tipo = 'fechamento_mensal'
      ORDER BY e.periodo DESC NULLS LAST, e.updated_at DESC NULLS LAST, e.id DESC
      LIMIT ${LIMITE_DOCUMENTOS}`,
    [id]
  );

  let cenarios = { rows: [] };
  if (await tabelaExiste(db, "shopee_fechamento_cenarios")) {
    cenarios = await db.query(
      `SELECT c.id, c.calculo_id, c.cliente_conta_id, c.competencia, c.tipo, c.nome, c.criado_em, c.atualizado_em,
              c.arquivado_em IS NOT NULL AS arquivado_no_simulador,
              u.nome AS criado_por_nome,
              c.resumo_json->>'resultadoFinal' AS resultado_final,
              c.resumo_json->>'lc' AS lc,
              c.resumo_json->>'mc' AS mc
         FROM shopee_fechamento_cenarios c
         JOIN cliente_contas cc ON cc.id = c.cliente_conta_id
         LEFT JOIN users u ON u.id = c.criado_por
        WHERE cc.cliente_id = $1
        ORDER BY c.competencia DESC, c.criado_em DESC, c.id DESC
        LIMIT ${LIMITE_DOCUMENTOS}`,
      [id]
    );
  }

  const pastas = await db.query(
    `SELECT p.id, p.pai_id, p.nome, p.arquivada, p.criado_em, p.atualizado_em, u.nome AS criado_por_nome
       FROM financeiro_biblioteca_pastas p
       LEFT JOIN users u ON u.id = p.criado_por
      WHERE p.cliente_id = $1
      ORDER BY lower(p.nome), p.id
      LIMIT ${LIMITE_PASTAS}`,
    [id]
  );
  const itens = await db.query(
    `SELECT item_tipo, item_id, pasta_id, arquivado, atualizado_em FROM financeiro_biblioteca_itens WHERE cliente_id = $1`,
    [id]
  );

  // Identidade de cada fechamento (utils/vinculoFechamento — a MESMA regra da
  // mesa): da conta, legado associado sem ambiguidade, sem vínculo ou
  // incompatível (documento de outro marketplace gravado na conta).
  const vinculos = classificarVinculos({
    entregas: entregas.rows,
    contas: contas.rows.map((c) => ({ id: c.id, marketplace: c.marketplace })),
  });

  return {
    ok: true,
    contas: contas.rows.map((c) => ({ id: c.id, marketplace: c.marketplace, nome: c.nome, ativo: c.ativo !== false })),
    documentos: [
      ...entregas.rows.map((e) => ({
        tipo: "entrega",
        id: e.id,
        contaId: e.cliente_conta_id,
        // Documento incompatível mostra o marketplace DELE, não o da conta.
        marketplace: (vinculos.get(e.id)?.tipo === "incompativel" ? vinculos.get(e.id).marketplaceDocumento : null)
          || (e.marketplace ? String(e.marketplace).toLowerCase() : null),
        vinculo: (() => {
          const v = vinculos.get(e.id);
          return v ? { tipo: v.tipo, contaId: v.contaId ?? null, motivo: v.motivo || null } : null;
        })(),
        // Mesmo critério do Histórico (normalizarCompetencia do periodo): o
        // legado em texto livre ("Maio 2026") entra no mês; o que não for
        // reconhecível fica "sem competência", como já aparece no Histórico.
        competencia: normalizarCompetencia(e.periodo),
        periodoOriginal: e.periodo || null,
        titulo: e.titulo,
        status: e.status,
        publicado: e.publicado === true,
        // Link do cliente: só quando publicado (o mesmo que a mesa já mostra).
        tokenPublico: e.publicado === true && e.token_publico ? e.token_publico : null,
        fonteVendas: e.fonte_vendas || null,
        calculoId: numero(e.calculo_id),
        visaoFinanceira: e.visao_financeira || null,
        criadoPor: e.criado_por_nome || null,
        criadoEm: e.created_at,
        atualizadoEm: e.updated_at,
        publicadoEm: e.published_at,
        resumo: { resultadoFinal: numero(e.resultado_final), lc: numero(e.lc), mc: numero(e.mc), cobertura: numero(e.cobertura) },
      })),
      ...cenarios.rows.map((c) => ({
        tipo: "cenario",
        id: Number(c.id),
        contaId: c.cliente_conta_id,
        marketplace: "shopee",
        competencia: c.competencia,
        titulo: c.nome,
        cenarioTipo: c.tipo,
        calculoId: Number(c.calculo_id),
        arquivadoNoSimulador: c.arquivado_no_simulador === true,
        criadoPor: c.criado_por_nome || null,
        criadoEm: c.criado_em,
        atualizadoEm: c.atualizado_em,
        resumo: { resultadoFinal: numero(c.resultado_final), lc: numero(c.lc), mc: numero(c.mc), cobertura: null },
      })),
    ],
    pastas: pastas.rows.map((p) => ({
      id: p.id,
      paiId: p.pai_id,
      nome: p.nome,
      arquivada: p.arquivada === true,
      criadoPor: p.criado_por_nome || null,
      criadoEm: p.criado_em,
      atualizadoEm: p.atualizado_em,
    })),
    itens: itens.rows.map((i) => ({ tipo: i.item_tipo, id: Number(i.item_id), pastaId: i.pasta_id, arquivado: i.arquivado === true, atualizadoEm: i.atualizado_em })),
  };
}

// ── Pastas ───────────────────────────────────────────────────────────────

async function pastaDoCliente(db, clienteId, pastaId) {
  const r = await db.query(`SELECT id, pai_id, arquivada FROM financeiro_biblioteca_pastas WHERE id = $1 AND cliente_id = $2`, [pastaId, clienteId]);
  if (!r.rows.length) throw criarErro(404, "Pasta não encontrada neste cliente.", "PASTA_NAO_ENCONTRADA");
  return r.rows[0];
}

// Mover `pastaId` para dentro de `novoPaiId` não pode criar ciclo (pai dentro
// do próprio descendente) nem passar da profundidade máxima.
async function conferirDestino(db, clienteId, pastaId, novoPaiId) {
  let atual = novoPaiId;
  let nivel = 1;
  while (atual) {
    if (pastaId && atual === pastaId) throw criarErro(409, "Uma pasta não pode ficar dentro dela mesma.", "PASTA_CICLO");
    const p = await pastaDoCliente(db, clienteId, atual);
    atual = p.pai_id;
    nivel += 1;
    if (nivel > PROFUNDIDADE_MAXIMA) throw criarErro(409, `No máximo ${PROFUNDIDADE_MAXIMA} níveis de pastas.`, "PASTA_PROFUNDA");
  }
}

async function criarPasta({ clienteId, nome, paiId = null, userId = null }, deps = {}) {
  const db = deps.db || pool;
  const cliente = inteiroPositivo(clienteId, "cliente");
  const n = nomeValido(nome);
  const pai = paiId === null || paiId === undefined || paiId === "" ? null : inteiroPositivo(paiId, "pasta-pai");
  await (deps.ensureSchema || ensureFinanceiroBibliotecaSchema)(db);
  if (pai) await conferirDestino(db, cliente, null, pai);
  const r = await db.query(
    `INSERT INTO financeiro_biblioteca_pastas (cliente_id, pai_id, nome, criado_por) VALUES ($1, $2, $3, $4)
     RETURNING id, pai_id, nome, arquivada, criado_em, atualizado_em`,
    [cliente, pai, n, userId]
  );
  const p = r.rows[0];
  return { ok: true, pasta: { id: p.id, paiId: p.pai_id, nome: p.nome, arquivada: p.arquivada, criadoEm: p.criado_em, atualizadoEm: p.atualizado_em } };
}

// Renomear, mover (paiId; null = raiz) e arquivar/recuperar.
async function atualizarPasta({ clienteId, pastaId, nome, paiId, arquivada, userId = null }, deps = {}) {
  const db = deps.db || pool;
  const cliente = inteiroPositivo(clienteId, "cliente");
  const id = inteiroPositivo(pastaId, "pasta");
  await (deps.ensureSchema || ensureFinanceiroBibliotecaSchema)(db);
  await pastaDoCliente(db, cliente, id);
  const sets = [];
  const params = [id, cliente];
  if (nome !== undefined) {
    params.push(nomeValido(nome));
    sets.push(`nome = $${params.length}`);
  }
  if (paiId !== undefined) {
    const pai = paiId === null || paiId === "" ? null : inteiroPositivo(paiId, "pasta-pai");
    if (pai) await conferirDestino(db, cliente, id, pai);
    params.push(pai);
    sets.push(`pai_id = $${params.length}`);
  }
  if (arquivada !== undefined) {
    if (typeof arquivada !== "boolean") throw criarErro(400, "arquivada deve ser verdadeiro ou falso.", "PARAMETRO_INVALIDO");
    params.push(arquivada);
    sets.push(`arquivada = $${params.length}`);
  }
  if (!sets.length) throw criarErro(400, "Nada para alterar.", "NADA_PARA_ALTERAR");
  params.push(userId);
  sets.push(`atualizado_por = $${params.length}`, "atualizado_em = NOW()");
  const r = await db.query(
    `UPDATE financeiro_biblioteca_pastas SET ${sets.join(", ")} WHERE id = $1 AND cliente_id = $2
     RETURNING id, pai_id, nome, arquivada, criado_em, atualizado_em`,
    params
  );
  const p = r.rows[0];
  return { ok: true, pasta: { id: p.id, paiId: p.pai_id, nome: p.nome, arquivada: p.arquivada, criadoEm: p.criado_em, atualizadoEm: p.atualizado_em } };
}

// ── Itens ────────────────────────────────────────────────────────────────

async function itemDoCliente(db, clienteId, tipo, itemId) {
  if (tipo === "entrega") {
    const r = await db.query(`SELECT 1 FROM entregas_cliente WHERE id = $1 AND cliente_id = $2 AND tipo = 'fechamento_mensal'`, [itemId, clienteId]);
    return r.rows.length > 0;
  }
  if (!(await tabelaExiste(db, "shopee_fechamento_cenarios"))) return false;
  const r = await db.query(
    `SELECT 1 FROM shopee_fechamento_cenarios c JOIN cliente_contas cc ON cc.id = c.cliente_conta_id WHERE c.id = $1 AND cc.cliente_id = $2`,
    [itemId, clienteId]
  );
  return r.rows.length > 0;
}

// Mover para uma pasta (pastaId; null = só a organização automática) e/ou
// arquivar/recuperar na Biblioteca. Só a linha de organização muda.
async function organizarItem({ clienteId, tipo, itemId, pastaId, arquivado, userId = null }, deps = {}) {
  const db = deps.db || pool;
  const cliente = inteiroPositivo(clienteId, "cliente");
  if (!TIPOS_ITEM.has(tipo)) throw criarErro(400, "Tipo de item inválido.", "PARAMETRO_INVALIDO");
  const id = inteiroPositivo(itemId, "item");
  if (pastaId === undefined && arquivado === undefined) throw criarErro(400, "Nada para alterar.", "NADA_PARA_ALTERAR");
  if (arquivado !== undefined && typeof arquivado !== "boolean") throw criarErro(400, "arquivado deve ser verdadeiro ou falso.", "PARAMETRO_INVALIDO");
  await (deps.ensureSchema || ensureFinanceiroBibliotecaSchema)(db);
  if (!(await itemDoCliente(db, cliente, tipo, id))) throw criarErro(404, "Documento não encontrado neste cliente.", "ITEM_NAO_ENCONTRADO");
  const pasta = pastaId === undefined ? undefined : pastaId === null || pastaId === "" ? null : inteiroPositivo(pastaId, "pasta");
  if (pasta) await pastaDoCliente(db, cliente, pasta);

  const r = await db.query(
    `INSERT INTO financeiro_biblioteca_itens (cliente_id, item_tipo, item_id, pasta_id, arquivado, atualizado_por, atualizado_em)
     VALUES ($1, $2, $3, $4, COALESCE($5, FALSE), $6, NOW())
     ON CONFLICT (cliente_id, item_tipo, item_id) DO UPDATE SET
       pasta_id = CASE WHEN $7 THEN EXCLUDED.pasta_id ELSE financeiro_biblioteca_itens.pasta_id END,
       arquivado = COALESCE($5, financeiro_biblioteca_itens.arquivado),
       atualizado_por = EXCLUDED.atualizado_por,
       atualizado_em = NOW()
     RETURNING item_tipo, item_id, pasta_id, arquivado, atualizado_em`,
    [cliente, tipo, id, pasta === undefined ? null : pasta, arquivado === undefined ? null : arquivado, userId, pasta !== undefined]
  );
  const i = r.rows[0];
  return { ok: true, item: { tipo: i.item_tipo, id: Number(i.item_id), pastaId: i.pasta_id, arquivado: i.arquivado, atualizadoEm: i.atualizado_em } };
}

module.exports = { listarBiblioteca, criarPasta, atualizarPasta, organizarItem, PROFUNDIDADE_MAXIMA };
