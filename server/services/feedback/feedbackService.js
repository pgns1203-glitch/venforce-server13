// server/services/feedback/feedbackService.js
//
// Área de Feedback do Portal — sugestões, bugs, dúvidas e outros, com até 5
// imagens/prints por envio. Contrato completo em CONTRATOS.md (fora do repo)
// e resumido nas rotas (server/routes/feedbackRoutes.js).
//
// Armazenamento em Postgres, em tabelas próprias e aditivas criadas sob
// demanda (CREATE TABLE IF NOT EXISTS memoizado — mesmo padrão de
// server/services/clienteImagens/clienteImagemService.js). As imagens ficam em
// BYTEA: o disco do Render é efêmero, então nada vai para uploads/.
// Não toca nenhuma tabela existente (só referencia users(id)).
//
// Regras de segurança que este módulo sustenta:
// - usuario_id vem sempre do token (req.user.id), nunca do corpo;
// - o tipo da imagem é decidido pela assinatura real dos bytes;
// - listagens nunca selecionam a coluna `bytes`;
// - anexo de outro usuário responde exatamente como anexo inexistente (404);
// - SQL sempre parametrizado.

const pool = require("../../config/database");

const TIPOS = Object.freeze(["sugestao", "bug", "duvida", "outro"]);
const STATUS = Object.freeze(["novo", "em_analise", "resolvido", "descartado"]);
const MIMES = Object.freeze(["image/png", "image/jpeg", "image/webp"]);

const LIMITES = Object.freeze({
  TITULO_MIN: 3,
  TITULO_MAX: 120,
  DESCRICAO_MIN: 10,
  DESCRICAO_MAX: 5000,
  ORIGEM_MAX: 300,
  USER_AGENT_MAX: 500,
  NOTA_MAX: 2000,
  BUSCA_MAX: 100,
  MAX_IMAGENS: 5,
  MAX_BYTES_IMAGEM: 2 * 1024 * 1024,
  MAX_BYTES_TOTAL: 8 * 1024 * 1024,
  LISTA_LIMIT_PADRAO: 20,
  LISTA_LIMIT_MAX: 50,
  LISTA_OFFSET_MAX: 100000,
});

const CODES = Object.freeze({
  TIPO_INVALIDO: "FEEDBACK_TIPO_INVALIDO",
  CAMPO_INVALIDO: "FEEDBACK_CAMPO_INVALIDO",
  IMAGEM_INVALIDA: "FEEDBACK_IMAGEM_INVALIDA",
  LIMITE_IMAGENS: "FEEDBACK_LIMITE_IMAGENS",
  LIMITE_ENVIOS: "FEEDBACK_LIMITE_ENVIOS",
  NAO_ENCONTRADO: "FEEDBACK_NAO_ENCONTRADO",
});

function httpError(statusCode, message, code, extra) {
  return Object.assign(new Error(message), { statusCode, code }, extra || {});
}

// Assinatura real dos bytes — o mime declarado pelo navegador não basta.
// Assinaturas completas: PNG 8 bytes, JPEG SOI + marcador válido, WebP RIFF/WEBP + chunk VP8*.
function mimeDosBytes(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return "image/png";
  if (
    buf.length >= 4 &&
    buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff &&
    buf[3] >= 0xc0 && buf[3] <= 0xfe
  ) return "image/jpeg";
  if (
    buf.length >= 16 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8 " || chunk === "VP8L" || chunk === "VP8X") return "image/webp";
  }
  return null;
}

let ensurePromise = null;
const DDL = `
  CREATE TABLE IF NOT EXISTS feedback_envios (
    id SERIAL PRIMARY KEY,
    usuario_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    tipo TEXT NOT NULL CHECK (tipo IN ('sugestao', 'bug', 'duvida', 'outro')),
    titulo TEXT NOT NULL,
    descricao TEXT NOT NULL,
    origem TEXT,
    user_agent TEXT,
    viewport TEXT,
    status TEXT NOT NULL DEFAULT 'novo' CHECK (status IN ('novo', 'em_analise', 'resolvido', 'descartado')),
    nota_admin TEXT,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS feedback_envios_usuario_idx ON feedback_envios (usuario_id, criado_em DESC);
  CREATE INDEX IF NOT EXISTS feedback_envios_status_idx ON feedback_envios (status, criado_em DESC);
  CREATE TABLE IF NOT EXISTS feedback_anexos (
    id SERIAL PRIMARY KEY,
    envio_id INTEGER NOT NULL REFERENCES feedback_envios(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    tamanho INTEGER NOT NULL,
    bytes BYTEA NOT NULL,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS feedback_anexos_envio_idx ON feedback_anexos (envio_id);`;

// Mesmo padrão de clienteImagemService.ensureTabela: com o pool real, roda uma
// vez por processo (e tenta de novo se falhar); com um db injetado (testes),
// roda sempre.
function ensureSchema(db = pool) {
  if (db !== pool) return db.query(DDL);
  if (!ensurePromise) {
    ensurePromise = pool.query(DDL).catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

// ── Helpers internos ─────────────────────────────────────────────────────

// Colunas id são INTEGER (int4): acima disso o Postgres daria 500.
const INT4_MAX = 2147483647;

function erroCampo(message, campo) {
  return httpError(400, message, CODES.CAMPO_INVALIDO, { campo });
}

function contarCaracteres(texto) {
  return Array.from(texto).length;
}

function lerIdPositivo(valor) {
  let n;
  if (typeof valor === "number") n = valor;
  else if (typeof valor === "string" && /^\d+$/.test(valor)) n = Number(valor);
  else return null;
  if (!Number.isSafeInteger(n) || n <= 0 || n > INT4_MAX) return null;
  return n;
}

function lerTextoMultipart(campos, nome, obrigatorio) {
  const valor = campos && Object.prototype.hasOwnProperty.call(campos, nome) ? campos[nome] : undefined;
  if (valor === undefined || valor === null) {
    if (obrigatorio) throw erroCampo(`O campo ${nome} é obrigatório.`, nome);
    return null;
  }
  if (Array.isArray(valor)) throw erroCampo(`O campo ${nome} foi enviado mais de uma vez.`, nome);
  if (typeof valor !== "string") throw erroCampo(`O campo ${nome} deve ser texto.`, nome);
  return valor;
}

function escaparLike(texto) {
  return String(texto).replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function validarFiltrosAdmin(query) {
  const q = query && typeof query === "object" && !Array.isArray(query) ? query : {};
  const filtros = {};
  if (q.tipo !== undefined && q.tipo !== "") {
    if (typeof q.tipo !== "string" || !TIPOS.includes(q.tipo.trim())) {
      throw httpError(400, "Tipo inválido. Use sugestao, bug, duvida ou outro.", CODES.TIPO_INVALIDO);
    }
    filtros.tipo = q.tipo.trim();
  }
  if (q.status !== undefined && q.status !== "") {
    if (typeof q.status !== "string" || !STATUS.includes(q.status.trim())) {
      throw erroCampo("Status inválido. Use novo, em_analise, resolvido ou descartado.", "status");
    }
    filtros.status = q.status.trim();
  }
  if (q.q !== undefined && q.q !== "") {
    if (typeof q.q !== "string") throw erroCampo("Busca inválida.", "q");
    const texto = q.q.trim();
    if (contarCaracteres(texto) > LIMITES.BUSCA_MAX) {
      throw erroCampo(`A busca pode ter no máximo ${LIMITES.BUSCA_MAX} caracteres.`, "q");
    }
    if (texto) filtros.q = texto;
  }
  return filtros;
}

const SELECT_ADMIN = `
  SELECT e.id, e.usuario_id, e.tipo, e.titulo, e.descricao, e.origem, e.user_agent, e.viewport,
         e.status, e.nota_admin, e.criado_em, e.atualizado_em,
         u.id AS autor_id, u.nome AS autor_nome, u.email AS autor_email
    FROM feedback_envios e
    LEFT JOIN users u ON u.id = e.usuario_id`;

function montarItem(row, anexos) {
  return {
    id: row.id,
    tipo: row.tipo,
    titulo: row.titulo,
    descricao: row.descricao,
    origem: row.origem,
    status: row.status,
    nota_admin: row.nota_admin,
    criado_em: row.criado_em,
    atualizado_em: row.atualizado_em,
    anexos,
  };
}

function montarItemAdmin(row, anexos) {
  const autor = row.autor_id === null || row.autor_id === undefined
    ? null
    : { id: row.autor_id, nome: row.autor_nome, email: row.autor_email };
  return {
    ...montarItem(row, anexos),
    user_agent: row.user_agent,
    viewport: row.viewport,
    autor,
  };
}

async function carregarAnexos(ids, db) {
  const mapa = new Map();
  const idsValidos = Array.from(new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n <= INT4_MAX)));
  if (!idsValidos.length) return mapa;
  const { rows } = await db.query(
    "SELECT id, envio_id, mime, tamanho FROM feedback_anexos WHERE envio_id = ANY($1::int[]) ORDER BY id",
    [idsValidos]
  );
  for (const row of rows) {
    const chave = Number(row.envio_id);
    if (!mapa.has(chave)) mapa.set(chave, []);
    mapa.get(chave).push({ id: row.id, mime: row.mime, tamanho: row.tamanho });
  }
  return mapa;
}

// ── Validação (puras, sem banco) ─────────────────────────────────────────

// campos: req.body do multipart (strings). Devolve
// { tipo, titulo, descricao, origem, viewport } normalizado ou lança httpError.
function validarCampos(campos) {
  const dados = campos && typeof campos === "object" && !Array.isArray(campos) ? campos : {};

  const tipoBruto = dados.tipo;
  if (Array.isArray(tipoBruto)) throw erroCampo("O campo tipo foi enviado mais de uma vez.", "tipo");
  if (tipoBruto !== undefined && tipoBruto !== null && typeof tipoBruto !== "string") {
    throw erroCampo("O campo tipo deve ser texto.", "tipo");
  }
  const tipo = typeof tipoBruto === "string" ? tipoBruto.trim() : "";
  if (!tipo || !TIPOS.includes(tipo)) {
    throw httpError(400, "Tipo inválido. Use sugestao, bug, duvida ou outro.", CODES.TIPO_INVALIDO);
  }

  const titulo = lerTextoMultipart(dados, "titulo", true).trim();
  const tamanhoTitulo = contarCaracteres(titulo);
  if (tamanhoTitulo < LIMITES.TITULO_MIN || tamanhoTitulo > LIMITES.TITULO_MAX) {
    throw erroCampo(`O título deve ter entre ${LIMITES.TITULO_MIN} e ${LIMITES.TITULO_MAX} caracteres.`, "titulo");
  }

  const descricao = lerTextoMultipart(dados, "descricao", true).trim();
  const tamanhoDescricao = contarCaracteres(descricao);
  if (tamanhoDescricao < LIMITES.DESCRICAO_MIN || tamanhoDescricao > LIMITES.DESCRICAO_MAX) {
    throw erroCampo(`A descrição deve ter entre ${LIMITES.DESCRICAO_MIN} e ${LIMITES.DESCRICAO_MAX} caracteres.`, "descricao");
  }

  const origemBruta = lerTextoMultipart(dados, "origem", false);
  const origem = origemBruta === null ? null : origemBruta.trim() || null;
  if (origem !== null && contarCaracteres(origem) > LIMITES.ORIGEM_MAX) {
    throw erroCampo(`A origem pode ter no máximo ${LIMITES.ORIGEM_MAX} caracteres.`, "origem");
  }

  const viewportBruto = lerTextoMultipart(dados, "viewport", false);
  const viewport = viewportBruto === null ? null : viewportBruto.trim() || null;
  if (viewport !== null && !/^\d{1,5}x\d{1,5}$/.test(viewport)) {
    throw erroCampo("Viewport inválido. Use o formato LARGURAxALTURA (ex.: 1440x900).", "viewport");
  }

  return { tipo, titulo, descricao, origem, viewport };
}

// arquivos: req.files do multer (array, pode ser vazio/undefined). Devolve
// [{ mime, tamanho, bytes }] com o mime REAL, ou lança httpError.
function validarImagens(arquivos) {
  const lista = arquivos === undefined || arquivos === null
    ? []
    : Array.isArray(arquivos)
      ? arquivos
      : [arquivos];
  if (lista.length > LIMITES.MAX_IMAGENS) {
    throw httpError(400, `Envie no máximo ${LIMITES.MAX_IMAGENS} imagens.`, CODES.LIMITE_IMAGENS);
  }
  let totalBytes = 0;
  const imagens = [];
  for (const arquivo of lista) {
    const bytes = arquivo && arquivo.buffer;
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
      throw httpError(400, "A imagem enviada está vazia ou inválida.", CODES.IMAGEM_INVALIDA);
    }
    if (bytes.length > LIMITES.MAX_BYTES_IMAGEM) {
      throw httpError(413, "Cada imagem pode ter no máximo 2 MB.", CODES.IMAGEM_INVALIDA);
    }
    const real = mimeDosBytes(bytes);
    const declarado = arquivo && typeof arquivo.mimetype === "string" ? arquivo.mimetype.toLowerCase() : "";
    if (!real || !MIMES.includes(real) || real !== declarado) {
      throw httpError(400, "Envie apenas imagens PNG, JPG ou WebP válidas.", CODES.IMAGEM_INVALIDA);
    }
    totalBytes += bytes.length;
    imagens.push({ mime: real, tamanho: bytes.length, bytes });
  }
  if (totalBytes > LIMITES.MAX_BYTES_TOTAL) {
    throw httpError(413, "As imagens somam mais de 8 MB.", CODES.IMAGEM_INVALIDA);
  }
  return imagens;
}

function lerInteiroQuery(valor, campo, padrao, min, max) {
  if (valor === undefined || valor === null || valor === "") return padrao;
  if (typeof valor !== "string" && typeof valor !== "number") {
    throw erroCampo(`Parâmetro ${campo} inválido.`, campo);
  }
  const texto = typeof valor === "number" ? String(valor) : valor;
  if (!/^\d+$/.test(texto)) throw erroCampo(`Parâmetro ${campo} inválido.`, campo);
  const n = Number(texto);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw erroCampo(`Parâmetro ${campo} fora do intervalo permitido.`, campo);
  }
  return n;
}

// query: req.query. Devolve { limit, offset } ou lança httpError.
function validarPaginacao(query) {
  const q = query && typeof query === "object" && !Array.isArray(query) ? query : {};
  const limit = lerInteiroQuery(q.limit, "limit", LIMITES.LISTA_LIMIT_PADRAO, 1, LIMITES.LISTA_LIMIT_MAX);
  const offset = lerInteiroQuery(q.offset, "offset", 0, 0, LIMITES.LISTA_OFFSET_MAX);
  return { limit, offset };
}

// ── Persistência ─────────────────────────────────────────────────────────

// { usuarioId, campos, arquivos, userAgent } → { id }. Transação única.
async function criarEnvio(dados, db = pool) {
  await ensureSchema(db);
  const info = dados && typeof dados === "object" ? dados : {};
  const usuarioId = lerIdPositivo(info.usuarioId);
  if (!usuarioId) {
    throw httpError(500, "Não foi possível concluir a operação.");
  }
  const campos = validarCampos(info.campos || {});
  const imagens = validarImagens(info.arquivos);
  const userAgentBruto = typeof info.userAgent === "string" ? info.userAgent.trim() : "";
  const userAgent = userAgentBruto
    ? Array.from(userAgentBruto).slice(0, LIMITES.USER_AGENT_MAX).join("")
    : null;

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const inserido = await client.query(
      `INSERT INTO feedback_envios (usuario_id, tipo, titulo, descricao, origem, user_agent, viewport)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [usuarioId, campos.tipo, campos.titulo, campos.descricao, campos.origem, userAgent, campos.viewport]
    );
    const id = inserido.rows[0].id;
    for (const imagem of imagens) {
      await client.query(
        "INSERT INTO feedback_anexos (envio_id, mime, tamanho, bytes) VALUES ($1, $2, $3, $4)",
        [id, imagem.mime, imagem.tamanho, imagem.bytes]
      );
    }
    await client.query("COMMIT");
    return { id };
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (_) {
      // falha ao desfazer não esconde o erro original
    }
    throw err;
  } finally {
    client.release();
  }
}

// → { itens, total, limit, offset } — só do usuário; sem bytes.
async function listarMeus(usuarioId, query, db = pool) {
  await ensureSchema(db);
  const idUsuario = lerIdPositivo(usuarioId);
  if (!idUsuario) throw httpError(500, "Não foi possível concluir a operação.");
  const { limit, offset } = validarPaginacao(query);
  const totalRes = await db.query(
    "SELECT COUNT(*)::int AS total FROM feedback_envios WHERE usuario_id = $1",
    [idUsuario]
  );
  const total = Number(totalRes.rows[0] ? totalRes.rows[0].total : 0) || 0;
  const { rows } = await db.query(
    `SELECT id, tipo, titulo, descricao, origem, status, nota_admin, criado_em, atualizado_em
       FROM feedback_envios
      WHERE usuario_id = $1
      ORDER BY criado_em DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [idUsuario, limit, offset]
  );
  const anexosPorEnvio = await carregarAnexos(rows.map((row) => row.id), db);
  const itens = rows.map((row) => montarItem(row, anexosPorEnvio.get(Number(row.id)) || []));
  return { itens, total, limit, offset };
}

// Admin. query: { status, tipo, q, limit, offset } → { itens, total, limit, offset }.
async function listarTodos(query, db = pool) {
  await ensureSchema(db);
  const filtros = validarFiltrosAdmin(query);
  const { limit, offset } = validarPaginacao(query);
  const params = [];
  const condicoes = [];
  if (filtros.status) {
    params.push(filtros.status);
    condicoes.push(`e.status = $${params.length}`);
  }
  if (filtros.tipo) {
    params.push(filtros.tipo);
    condicoes.push(`e.tipo = $${params.length}`);
  }
  if (filtros.q) {
    params.push(`%${escaparLike(filtros.q)}%`);
    const ph = `$${params.length}`;
    condicoes.push(
      `(e.titulo ILIKE ${ph} ESCAPE '\\' OR e.descricao ILIKE ${ph} ESCAPE '\\' OR u.nome ILIKE ${ph} ESCAPE '\\' OR u.email ILIKE ${ph} ESCAPE '\\')`
    );
  }
  const where = condicoes.length ? ` WHERE ${condicoes.join(" AND ")}` : "";
  const totalRes = await db.query(
    `SELECT COUNT(*)::int AS total FROM feedback_envios e LEFT JOIN users u ON u.id = e.usuario_id${where}`,
    params.slice()
  );
  const total = Number(totalRes.rows[0] ? totalRes.rows[0].total : 0) || 0;
  const paramsLista = params.concat([limit, offset]);
  const { rows } = await db.query(
    `${SELECT_ADMIN}${where}
      ORDER BY e.criado_em DESC, e.id DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    paramsLista
  );
  const anexosPorEnvio = await carregarAnexos(rows.map((row) => row.id), db);
  const itens = rows.map((row) => montarItemAdmin(row, anexosPorEnvio.get(Number(row.id)) || []));
  return { itens, total, limit, offset };
}

// user = req.user. → { id, mime, tamanho, bytes } ou lança 404 NAO_ENCONTRADO
// (igual para inexistente e para anexo de outro usuário).
async function obterAnexo(anexoId, user, db = pool) {
  await ensureSchema(db);
  const id = lerIdPositivo(anexoId);
  if (!id) throw httpError(404, "Anexo não encontrado.", CODES.NAO_ENCONTRADO);
  const ehAdmin = Boolean(user && user.role === "admin");
  const usuarioId = lerIdPositivo(user && user.id);
  const { rows } = await db.query(
    `SELECT a.id, a.mime, a.tamanho, a.bytes
       FROM feedback_anexos a
       JOIN feedback_envios e ON e.id = a.envio_id
      WHERE a.id = $1 AND ($2::boolean OR e.usuario_id = $3)`,
    [id, ehAdmin, usuarioId]
  );
  const row = rows[0];
  if (!row || !MIMES.includes(row.mime)) {
    throw httpError(404, "Anexo não encontrado.", CODES.NAO_ENCONTRADO);
  }
  return { id: row.id, mime: row.mime, tamanho: row.tamanho, bytes: row.bytes };
}

// Admin. body: { status?, nota_admin? } → item no formato admin.
async function atualizarEnvio(envioId, body, db = pool) {
  await ensureSchema(db);
  const id = lerIdPositivo(envioId);
  if (!id) throw httpError(404, "Envio não encontrado.", CODES.NAO_ENCONTRADO);
  const dados = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const temStatus = Object.prototype.hasOwnProperty.call(dados, "status");
  const temNota = Object.prototype.hasOwnProperty.call(dados, "nota_admin");
  if (!temStatus && !temNota) {
    throw httpError(400, "Informe status ou nota_admin para atualizar.", CODES.CAMPO_INVALIDO);
  }
  const sets = [];
  const params = [];
  if (temStatus) {
    const status = dados.status;
    if (typeof status !== "string" || !STATUS.includes(status)) {
      throw erroCampo("Status inválido. Use novo, em_analise, resolvido ou descartado.", "status");
    }
    params.push(status);
    sets.push(`status = $${params.length}`);
  }
  if (temNota) {
    let nota = null;
    if (dados.nota_admin === null) {
      nota = null;
    } else if (typeof dados.nota_admin === "string") {
      const texto = dados.nota_admin.trim();
      if (contarCaracteres(texto) > LIMITES.NOTA_MAX) {
        throw erroCampo(`A nota administrativa pode ter no máximo ${LIMITES.NOTA_MAX} caracteres.`, "nota_admin");
      }
      nota = texto || null;
    } else {
      throw erroCampo("A nota administrativa deve ser texto.", "nota_admin");
    }
    params.push(nota);
    sets.push(`nota_admin = $${params.length}`);
  }
  params.push(id);
  const atualizado = await db.query(
    `UPDATE feedback_envios SET ${sets.join(", ")}, atualizado_em = NOW() WHERE id = $${params.length} RETURNING id`,
    params
  );
  if (!atualizado.rows.length) throw httpError(404, "Envio não encontrado.", CODES.NAO_ENCONTRADO);
  const itemRes = await db.query(`${SELECT_ADMIN} WHERE e.id = $1`, [id]);
  const row = itemRes.rows[0];
  if (!row) throw httpError(404, "Envio não encontrado.", CODES.NAO_ENCONTRADO);
  const anexosPorEnvio = await carregarAnexos([id], db);
  return montarItemAdmin(row, anexosPorEnvio.get(Number(id)) || []);
}

module.exports = {
  TIPOS,
  STATUS,
  MIMES,
  LIMITES,
  CODES,
  DDL,
  httpError,
  mimeDosBytes,
  ensureSchema,
  validarCampos,
  validarImagens,
  validarPaginacao,
  criarEnvio,
  listarMeus,
  listarTodos,
  obterAnexo,
  atualizarEnvio,
};
