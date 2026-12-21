// Cenários do simulador Shopee (E3/E6) — shopee_fechamento_cenarios.
// Um cenário = versão salva (calculo_id) + parâmetros esparsos. Nunca copia
// pedidos, extração ou base: o resultado é recalculado da versão; o resumo
// gravado serve só para listar/comparar sem recalcular.
//
// Leituras sem a tabela (antes do primeiro uso) devolvem vazio, sem DDL.
const { calculoDaLojaAtual } = require("./fechamentoShopeeApiRepository");
const { ensureFinanceiroCenariosRevisoesSchema } = require("../../schema/schemaEnsure");

function iso(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function tabelaAusente(err) {
  return err && err.code === "42P01";
}

function mapear(row) {
  return {
    id: Number(row.id),
    calculoId: Number(row.calculo_id),
    clienteContaId: Number(row.cliente_conta_id),
    competencia: row.competencia,
    tipo: row.tipo,
    nome: row.nome,
    parametros: row.parametros_json || {},
    versaoSimulador: row.versao_simulador,
    metodologia: row.metodologia,
    resumo: row.resumo_json || {},
    resultadoSha256: row.resultado_sha256,
    criadoPor: row.criado_por != null ? { id: Number(row.criado_por), nome: row.criado_por_nome || null } : null,
    criadoEm: iso(row.criado_em),
    atualizadoPor: row.atualizado_por != null ? { id: Number(row.atualizado_por), nome: row.atualizado_por_nome || null } : null,
    atualizadoEm: iso(row.atualizado_em),
    arquivado: !!row.arquivado_em,
    arquivadoEm: iso(row.arquivado_em),
  };
}

// Só cenário cujo cálculo é da loja atual da Conta (mesma regra das extrações).
const daLojaAtual = (conta) => `EXISTS (SELECT 1 FROM shopee_fechamento_calculos k WHERE k.id = c.calculo_id AND ${calculoDaLojaAtual("k", conta)})`;

const SELECT = `SELECT c.*, uc.nome AS criado_por_nome, ua.nome AS atualizado_por_nome
                  FROM shopee_fechamento_cenarios c
                  LEFT JOIN users uc ON uc.id = c.criado_por
                  LEFT JOIN users ua ON ua.id = c.atualizado_por`;

async function gravarCenario(db, { calculoId, clienteContaId, competencia, tipo = "fechamento", nome, parametros, versaoSimulador, metodologia, resumo, resultadoSha256, criadoPor }) {
  await ensureFinanceiroCenariosRevisoesSchema(db);
  const r = await db.query(
    `INSERT INTO shopee_fechamento_cenarios
       (calculo_id, cliente_conta_id, competencia, tipo, nome, parametros_json, versao_simulador, metodologia, resumo_json, resultado_sha256, criado_por)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING id`,
    [calculoId, clienteContaId, competencia, tipo, nome, JSON.stringify(parametros), versaoSimulador, metodologia, JSON.stringify(resumo), resultadoSha256, criadoPor ?? null]
  );
  return lerCenario(db, { id: Number(r.rows[0].id), clienteContaId });
}

async function lerCenario(db, { id, clienteContaId }) {
  try {
    const r = await db.query(`${SELECT} WHERE c.id = $1 AND c.cliente_conta_id = $2 AND ${daLojaAtual("$2")}`, [id, clienteContaId]);
    return r.rows[0] ? mapear(r.rows[0]) : null;
  } catch (err) {
    if (tabelaAusente(err)) return null;
    throw err;
  }
}

async function listarCenarios(db, { clienteContaId, competencia, incluirArquivados = false, tipo = null }) {
  try {
    const r = await db.query(
      `${SELECT}
        WHERE c.cliente_conta_id = $1 AND c.competencia = $2 ${incluirArquivados ? "" : "AND c.arquivado_em IS NULL"}
          AND ($3::text IS NULL OR c.tipo = $3) AND ${daLojaAtual("$1")}
        ORDER BY c.criado_em DESC, c.id DESC
        LIMIT 200`,
      [clienteContaId, competencia, tipo]
    );
    return r.rows.map(mapear);
  } catch (err) {
    if (tabelaAusente(err)) return [];
    throw err;
  }
}

// Só nome e arquivamento mudam (o trigger recusa o resto).
async function atualizarCenario(db, { id, clienteContaId, nome, arquivado, userId }) {
  const sets = [];
  const params = [];
  if (nome !== undefined) {
    params.push(nome);
    sets.push(`nome = $${params.length}`);
  }
  if (arquivado !== undefined) {
    if (arquivado) {
      params.push(userId ?? null);
      sets.push(`arquivado_em = COALESCE(arquivado_em, NOW()), arquivado_por = COALESCE(arquivado_por, $${params.length})`);
    } else {
      sets.push("arquivado_em = NULL, arquivado_por = NULL");
    }
  }
  if (!sets.length) return lerCenario(db, { id, clienteContaId });
  params.push(userId ?? null);
  sets.push(`atualizado_em = NOW(), atualizado_por = $${params.length}`);
  params.push(id, clienteContaId);
  const r = await db.query(
    `UPDATE shopee_fechamento_cenarios SET ${sets.join(", ")} WHERE id = $${params.length - 1} AND cliente_conta_id = $${params.length} RETURNING id`,
    params
  ).catch((err) => {
    if (tabelaAusente(err)) return { rows: [] };
    throw err;
  });
  if (!r.rows.length) return null;
  return lerCenario(db, { id, clienteContaId });
}

module.exports = { gravarCenario, lerCenario, listarCenarios, atualizarCenario };
