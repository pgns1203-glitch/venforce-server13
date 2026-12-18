// server/services/meliAnuncios/meliPedidosSellerService.js
// -----------------------------------------------------------------------------
// Pedido ao seller: link publico temporario para o vendedor informar custo,
// estoque, codigo de barras e medidas da caixa dos rascunhos da upagem.
// Nunca escreve no Mercado Livre; aplicar so mexe nos rascunhos locais.
// -----------------------------------------------------------------------------

const crypto = require("crypto");
const rascunhosService = require("./meliRascunhosService");
const anunciosService = require("./meliAnunciosService");

const _dbModule = require("../../config/database");
const db =
  _dbModule && typeof _dbModule.query === "function"
    ? _dbModule
    : _dbModule.pool || _dbModule.default || _dbModule;

const STATUS = Object.freeze({
  ABERTO: "aberto",
  RESPONDIDO: "respondido",
  APLICADO: "aplicado",
  CANCELADO: "cancelado",
  EXPIRADO: "expirado",
});

const TOKEN_RE = /^[0-9a-f]{64}$/;
const LIMITE_LISTA = 50;
const LIMITE_PRODUTOS = 200;
const LIMITE_CAMPOS_POR_PRODUTO = 20;
const MOTIVO_NAO_ENCONTRADO = "Link inválido ou expirado.";
const MOTIVO_PEDIDO_FECHADO = "Este pedido já foi fechado.";
const MOTIVO_RESPOSTAS_ENVIADAS = "Estas respostas já foram enviadas.";

const CAMPOS_DO_SELLER = {
  custo: {
    tipo: "moeda",
    unidade: "R$",
    rotulo: "Quanto você paga por unidade (custo)",
  },
  estoque: {
    tipo: "inteiro",
    unidade: "un",
    rotulo: "Quantas unidades você tem em estoque",
  },
  "atributo:GTIN": {
    tipo: "gtin",
    unidade: null,
    rotulo: "Código de barras (EAN)",
  },
  "atributo:SELLER_PACKAGE_LENGTH": {
    tipo: "cm",
    unidade: "cm",
    rotulo: "Comprimento da caixa",
  },
  "atributo:SELLER_PACKAGE_WIDTH": {
    tipo: "cm",
    unidade: "cm",
    rotulo: "Largura da caixa",
  },
  "atributo:SELLER_PACKAGE_HEIGHT": {
    tipo: "cm",
    unidade: "cm",
    rotulo: "Altura da caixa",
  },
  "atributo:SELLER_PACKAGE_WEIGHT": {
    tipo: "kg",
    unidade: "kg",
    rotulo: "Peso da caixa com o produto",
  },
};

const ATRIBUTOS_EMBALAGEM = {
  "atributo:SELLER_PACKAGE_LENGTH": "SELLER_PACKAGE_LENGTH",
  "atributo:SELLER_PACKAGE_WIDTH": "SELLER_PACKAGE_WIDTH",
  "atributo:SELLER_PACKAGE_HEIGHT": "SELLER_PACKAGE_HEIGHT",
  "atributo:SELLER_PACKAGE_WEIGHT": "SELLER_PACKAGE_WEIGHT",
};

let _schemaPronto = false;

async function ensureSchema() {
  if (_schemaPronto) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS meli_pedidos_seller (
      id             SERIAL PRIMARY KEY,
      token          TEXT NOT NULL UNIQUE,
      cliente_id     INTEGER NOT NULL,
      cliente_slug   TEXT NOT NULL,
      rascunho_ids   INTEGER[] NOT NULL DEFAULT '{}',
      status         TEXT NOT NULL DEFAULT 'aberto',
      campos_json    JSONB NOT NULL DEFAULT '[]'::jsonb,
      respostas_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      criado_por     INTEGER,
      criado_em      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      atualizado_em  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expira_em      TIMESTAMPTZ NOT NULL,
      respondido_em  TIMESTAMPTZ,
      aplicado_em    TIMESTAMPTZ
    );
  `);
  await db.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_meli_pedidos_seller_aberto ON meli_pedidos_seller (cliente_id) WHERE status = 'aberto';`
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS idx_meli_pedidos_seller_cliente ON meli_pedidos_seller (cliente_id, criado_em DESC);`
  );
  _schemaPronto = true;
}

function erroHttp(status, codigo, motivo) {
  const err = new Error(motivo);
  err.statusCode = status;
  err.codigo = codigo;
  return err;
}

function erroNaoEncontrado() {
  return erroHttp(404, "NAO_ENCONTRADO", MOTIVO_NAO_ENCONTRADO);
}

function texto(v) {
  return v == null ? "" : String(v).trim();
}

function temChave(obj, chave) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, chave);
}

function gerarToken() {
  return crypto.randomBytes(32).toString("hex");
}

function tokenValido(token) {
  return typeof token === "string" && TOKEN_RE.test(token);
}

function camposDasPendencias(rascunhoId, itensPendencia) {
  const ridBruto = Number(rascunhoId);
  const rid = Number.isInteger(ridBruto) ? ridBruto : rascunhoId;
  const out = [];
  const vistos = new Set();
  for (const item of Array.isArray(itensPendencia) ? itensPendencia : []) {
    if (!item || item.quem !== "seller") continue;
    const id = String(item.id || "");
    if (!temChave(CAMPOS_DO_SELLER, id) || vistos.has(id)) continue;
    vistos.add(id);
    const def = CAMPOS_DO_SELLER[id];
    out.push({
      rascunhoId: rid,
      id,
      rotulo: def.rotulo,
      tipo: def.tipo,
      unidade: def.unidade,
      obrigatorio: !!item.bloqueia,
    });
  }
  return out;
}

function normalizarRespostasJson(valor) {
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) return {};
  return valor;
}

function paraPedido(row) {
  if (!row) return null;
  const rascunhoIds = Array.isArray(row.rascunho_ids)
    ? row.rascunho_ids.map((n) => Number(n))
    : [];
  const campos = Array.isArray(row.campos_json) ? row.campos_json : [];
  const respostas = normalizarRespostasJson(row.respostas_json);
  const token = row.token;
  return {
    id: row.id,
    status: row.status,
    token,
    caminho: `/pedido-seller.html?token=${token}`,
    clienteSlug: row.cliente_slug,
    rascunhoIds,
    campos,
    respostas,
    criadoEm: row.criado_em,
    expiraEm: row.expira_em,
    respondidoEm: row.respondido_em || null,
    aplicadoEm: row.aplicado_em || null,
    criadoPor: row.criado_por == null ? null : row.criado_por,
  };
}

function pedidoVencido(row) {
  if (!row || row.status !== STATUS.ABERTO) return false;
  const t = new Date(row.expira_em).getTime();
  return Number.isFinite(t) && t < Date.now();
}

async function expirarPorCliente(clienteId) {
  await db.query(
    `UPDATE meli_pedidos_seller
        SET status = 'expirado', atualizado_em = NOW()
      WHERE cliente_id = $1 AND status = 'aberto' AND expira_em < NOW() -- PEDIDOS_SELLER_EXPIRAR_CLIENTE`,
    [clienteId]
  );
}

async function expirarPorId(id, clienteId) {
  await db.query(
    `UPDATE meli_pedidos_seller
        SET status = 'expirado', atualizado_em = NOW()
      WHERE id = $1 AND cliente_id = $2 AND status = 'aberto' AND expira_em < NOW() -- PEDIDOS_SELLER_EXPIRAR_ID`,
    [id, clienteId]
  );
}

async function expirarPorToken(token) {
  await db.query(
    `UPDATE meli_pedidos_seller
        SET status = 'expirado', atualizado_em = NOW()
      WHERE token = $1 AND status = 'aberto' AND expira_em < NOW() -- PEDIDOS_SELLER_EXPIRAR_TOKEN`,
    [token]
  );
}

async function buscarAberto(clienteId) {
  const { rows } = await db.query(
    `SELECT * FROM meli_pedidos_seller
      WHERE cliente_id = $1 AND status = 'aberto'
      ORDER BY criado_em DESC LIMIT 1 -- PEDIDOS_SELLER_ABERTO`,
    [clienteId]
  );
  return rows[0] || null;
}

function normalizarEntradas(entradas) {
  const lista = Array.isArray(entradas) ? entradas : [];
  const porRascunho = new Map();
  for (const e of lista) {
    if (!e) continue;
    const rid = Number(e.rascunhoId);
    if (!Number.isInteger(rid) || rid <= 0) continue;
    if (!porRascunho.has(rid)) porRascunho.set(rid, []);
    const arr = porRascunho.get(rid);
    const vistos = new Set(arr.map((c) => c.id));
    for (const c of Array.isArray(e.campos) ? e.campos : []) {
      if (!c || !c.id || vistos.has(c.id)) continue;
      vistos.add(c.id);
      arr.push({
        rascunhoId: rid,
        id: c.id,
        rotulo: c.rotulo,
        tipo: c.tipo,
        unidade: c.unidade === undefined ? null : c.unidade,
        obrigatorio: !!c.obrigatorio,
      });
    }
  }
  const out = [];
  for (const [rascunhoId, campos] of porRascunho) {
    if (campos.length) out.push({ rascunhoId, campos });
  }
  return out;
}

async function inserirPedido({ clienteId, clienteSlug, entradas, userId }) {
  const token = gerarToken();
  const rascunhoIds = entradas.map((e) => e.rascunhoId);
  const campos = [];
  for (const e of entradas) for (const c of e.campos) campos.push({ ...c, rascunhoId: e.rascunhoId });
  const { rows } = await db.query(
    `INSERT INTO meli_pedidos_seller
       (token, cliente_id, cliente_slug, rascunho_ids, campos_json, criado_por, expira_em, atualizado_em)
     VALUES ($1, $2, $3, $4::integer[], $5::jsonb, $6, NOW() + INTERVAL '14 days', date_trunc('milliseconds', clock_timestamp()))
     RETURNING * -- PEDIDOS_SELLER_INSERIR`,
    [token, clienteId, clienteSlug, rascunhoIds, JSON.stringify(campos), userId == null ? null : userId]
  );
  const row = rows[0];
  return { criado: true, pedido: paraPedido(row), incluidos: rascunhoIds.slice() };
}

async function ampliarPedido({ aberto, entradas }) {
  let atual = aberto;
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const existentes = Array.isArray(atual.rascunho_ids) ? atual.rascunho_ids.map(Number) : [];
    const rascunhoIds = existentes.slice();
    const incluidos = [];
    for (const e of entradas) {
      if (!rascunhoIds.includes(e.rascunhoId)) {
        rascunhoIds.push(e.rascunhoId);
        incluidos.push(e.rascunhoId);
      }
    }
    const campos = Array.isArray(atual.campos_json) ? atual.campos_json.map((c) => ({ ...c })) : [];
    const chaves = new Set(campos.map((c) => `${Number(c.rascunhoId)}:${c.id}`));
    for (const e of entradas) {
      for (const c of e.campos) {
        const chave = `${e.rascunhoId}:${c.id}`;
        if (chaves.has(chave)) continue;
        chaves.add(chave);
        campos.push({ ...c, rascunhoId: e.rascunhoId });
      }
    }
    const { rows } = await db.query(
      `UPDATE meli_pedidos_seller
          SET rascunho_ids = $1::integer[], campos_json = $2::jsonb,
              expira_em = NOW() + INTERVAL '14 days',
              atualizado_em = GREATEST(date_trunc('milliseconds', clock_timestamp()), atualizado_em + INTERVAL '1 millisecond')
        WHERE id = $3 AND status = 'aberto' AND atualizado_em = $4::timestamptz
        RETURNING * -- PEDIDOS_SELLER_AMPLIAR`,
      [rascunhoIds, JSON.stringify(campos), atual.id, atual.atualizado_em]
    );
    if (rows.length) return { criado: false, pedido: paraPedido(rows[0]), incluidos };
    if (tentativa === 3) break;
    const clienteId = Number(atual.cliente_id);
    await expirarPorCliente(clienteId);
    const proximo = await buscarAberto(clienteId);
    if (!proximo) throw erroHttp(409, "PEDIDO_FECHADO", MOTIVO_PEDIDO_FECHADO);
    atual = proximo;
  }
  throw erroHttp(409, "PEDIDO_OCUPADO", "Tente salvar de novo.");
}

async function criarOuAmpliarPedido({ clienteId, clienteSlug, entradas, userId = null }) {
  await ensureSchema();
  const cid = Number(clienteId);
  const lista = normalizarEntradas(entradas);
  if (!lista.length) {
    throw erroHttp(400, "SEM_CAMPOS_DO_SELLER", "Nenhum dos rascunhos tem campos para o seller.");
  }
  await expirarPorCliente(cid);
  const aberto = await buscarAberto(cid);
  if (aberto) return ampliarPedido({ aberto, entradas: lista });
  try {
    return await inserirPedido({ clienteId: cid, clienteSlug, entradas: lista, userId });
  } catch (err) {
    if (err && err.code === "23505") {
      const concorrente = await buscarAberto(cid);
      if (concorrente) return ampliarPedido({ aberto: concorrente, entradas: lista });
    }
    throw err;
  }
}

async function listarPedidos({ clienteId, status }) {
  await ensureSchema();
  const cid = Number(clienteId);
  await expirarPorCliente(cid);
  let rows;
  if (status && status !== "todos") {
    ({ rows } = await db.query(
      `SELECT * FROM meli_pedidos_seller
        WHERE cliente_id = $1 AND status = $2
        ORDER BY criado_em DESC LIMIT ${LIMITE_LISTA} -- PEDIDOS_SELLER_LISTAR_STATUS`,
      [cid, String(status)]
    ));
  } else {
    ({ rows } = await db.query(
      `SELECT * FROM meli_pedidos_seller
        WHERE cliente_id = $1 AND status <> 'cancelado'
        ORDER BY criado_em DESC LIMIT ${LIMITE_LISTA} -- PEDIDOS_SELLER_LISTAR`,
      [cid]
    ));
  }
  return rows.map(paraPedido);
}

function normalizarIdPedido(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) {
    throw erroHttp(400, "ID_INVALIDO", "Pedido inválido.");
  }
  return n;
}

async function lerLinhaPedido({ id, clienteId }) {
  await ensureSchema();
  const n = normalizarIdPedido(id);
  const cid = Number(clienteId);
  await expirarPorId(n, cid);
  const { rows } = await db.query(
    `SELECT * FROM meli_pedidos_seller WHERE id = $1 AND cliente_id = $2 -- PEDIDOS_SELLER_LER`,
    [n, cid]
  );
  if (!rows.length) throw erroHttp(404, "PEDIDO_NAO_ENCONTRADO", "Pedido não encontrado.");
  return rows[0];
}

async function lerPedido({ id, clienteId }) {
  return paraPedido(await lerLinhaPedido({ id, clienteId }));
}

async function cancelarPedido({ id, clienteId }) {
  const row = await lerLinhaPedido({ id, clienteId });
  if (row.status !== STATUS.ABERTO && row.status !== STATUS.RESPONDIDO) {
    throw erroHttp(409, "PEDIDO_FECHADO", MOTIVO_PEDIDO_FECHADO);
  }
  const cid = Number(clienteId);
  const { rows } = await db.query(
    `UPDATE meli_pedidos_seller
        SET status = 'cancelado', atualizado_em = NOW()
      WHERE id = $1 AND cliente_id = $2 AND status IN ('aberto', 'respondido')
      RETURNING * -- PEDIDOS_SELLER_CANCELAR`,
    [row.id, cid]
  );
  if (!rows.length) throw erroHttp(409, "PEDIDO_FECHADO", MOTIVO_PEDIDO_FECHADO);
  return paraPedido(rows[0]);
}

function parseDecimal(v, casas) {
  let n;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    n = v;
  } else if (typeof v === "string") {
    const s = v.trim();
    if (!/^\d+(?:[.,]\d+)?$/.test(s)) return null;
    n = Number(s.replace(",", "."));
  } else {
    return null;
  }
  if (!Number.isFinite(n)) return null;
  const fator = Math.pow(10, casas);
  return Math.round((n + Number.EPSILON) * fator) / fator;
}

function parseInteiro(v) {
  if (typeof v === "number") {
    if (!Number.isFinite(v) || !Number.isInteger(v)) return null;
    return v;
  }
  if (typeof v === "string") {
    const s = v.trim();
    if (!/^\d+$/.test(s)) return null;
    const n = Number(s);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

const GTIN_TAMANHOS = new Set([8, 12, 13, 14]);

function gtinValido(codigo) {
  if (typeof codigo !== "string" || !/^\d+$/.test(codigo)) return false;
  if (!GTIN_TAMANHOS.has(codigo.length)) return false;
  let soma = 0;
  let peso = 3;
  for (let i = codigo.length - 2; i >= 0; i--) {
    soma += Number(codigo[i]) * peso;
    peso = peso === 3 ? 1 : 3;
  }
  const dv = (10 - (soma % 10)) % 10;
  return dv === Number(codigo[codigo.length - 1]);
}

function validarGtin(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { ok: false, motivo: "Informe o código de barras ou marque sem código." };
  }
  const chaves = Object.keys(v);
  const temSem = temChave(v, "semCodigo");
  const temCodigo = temChave(v, "codigo");
  if (temSem && !temCodigo) {
    if (chaves.length !== 1 || v.semCodigo !== true) {
      return { ok: false, motivo: "Marque sem código como true." };
    }
    return { ok: true, valor: { semCodigo: true } };
  }
  if (temCodigo && !temSem) {
    if (chaves.length !== 1 || typeof v.codigo !== "string") {
      return { ok: false, motivo: "Informe o código de barras como texto numérico." };
    }
    const codigo = v.codigo.trim();
    if (!/^\d+$/.test(codigo)) {
      return { ok: false, motivo: "O código de barras deve conter só números." };
    }
    if (!GTIN_TAMANHOS.has(codigo.length)) {
      return { ok: false, motivo: "O código de barras deve ter 8, 12, 13 ou 14 dígitos." };
    }
    if (!gtinValido(codigo)) {
      return { ok: false, motivo: "Código de barras inválido (dígito verificador não confere)." };
    }
    return { ok: true, valor: { codigo } };
  }
  return { ok: false, motivo: "Informe o código de barras ou marque sem código." };
}

function validarValorCampo(tipo, v) {
  if (tipo === "moeda") {
    const n = parseDecimal(v, 2);
    if (n === null) return { ok: false, motivo: "Informe um valor em reais (ex.: 12,50)." };
    if (!(n > 0)) return { ok: false, motivo: "O valor deve ser maior que zero." };
    if (n > 1000000) return { ok: false, motivo: "O valor deve ser no máximo 1.000.000." };
    return { ok: true, valor: n };
  }
  if (tipo === "inteiro") {
    const n = parseInteiro(v);
    if (n === null) return { ok: false, motivo: "Informe um número inteiro (ex.: 10)." };
    if (n < 0 || n > 99999) return { ok: false, motivo: "Informe um inteiro entre 0 e 99999." };
    return { ok: true, valor: n };
  }
  if (tipo === "cm") {
    const n = parseDecimal(v, 2);
    if (n === null) return { ok: false, motivo: "Informe a medida em centímetros (ex.: 12,5)." };
    if (!(n > 0)) return { ok: false, motivo: "A medida deve ser maior que zero." };
    if (n > 300) return { ok: false, motivo: "A medida deve ser no máximo 300 cm." };
    return { ok: true, valor: n };
  }
  if (tipo === "kg") {
    const n = parseDecimal(v, 3);
    if (n === null) return { ok: false, motivo: "Informe o peso em quilos (ex.: 0,35)." };
    if (!(n > 0)) return { ok: false, motivo: "O peso deve ser maior que zero." };
    if (n > 150) return { ok: false, motivo: "O peso deve ser no máximo 150 kg." };
    return { ok: true, valor: n };
  }
  if (tipo === "gtin") return validarGtin(v);
  return { ok: false, motivo: "Tipo de campo desconhecido." };
}

function validarRespostas(campos, respostasPorRascunho) {
  const lista = Array.isArray(campos) ? campos : [];
  const porRascunho = new Map();
  for (const c of lista) {
    if (!c || !c.id) continue;
    const rid = String(c.rascunhoId);
    if (!porRascunho.has(rid)) porRascunho.set(rid, new Map());
    porRascunho.get(rid).set(String(c.id), c);
  }
  if (respostasPorRascunho != null && (typeof respostasPorRascunho !== "object" || Array.isArray(respostasPorRascunho))) {
    return {
      ok: false,
      respostas: {},
      erros: [{ rascunhoId: null, campo: null, motivo: "Respostas inválidas." }],
    };
  }
  const obj = respostasPorRascunho || {};
  const chavesProduto = Object.keys(obj);
  if (chavesProduto.length > LIMITE_PRODUTOS) {
    return {
      ok: false,
      respostas: {},
      erros: [{ rascunhoId: null, campo: null, motivo: "Muitos produtos na resposta." }],
    };
  }
  const erros = [];
  const respostas = {};
  for (const rid of chavesProduto) {
    const camposProduto = porRascunho.get(String(rid));
    if (!camposProduto) {
      erros.push({ rascunhoId: String(rid), campo: null, motivo: "Produto desconhecido." });
      continue;
    }
    const valores = obj[rid];
    if (!valores || typeof valores !== "object" || Array.isArray(valores)) {
      erros.push({ rascunhoId: String(rid), campo: null, motivo: "Respostas do produto inválidas." });
      continue;
    }
    const ids = Object.keys(valores);
    if (ids.length > LIMITE_CAMPOS_POR_PRODUTO) {
      erros.push({ rascunhoId: String(rid), campo: null, motivo: "Muitos campos na resposta." });
      continue;
    }
    const norm = {};
    for (const campoId of ids) {
      const def = camposProduto.get(String(campoId));
      if (!def) {
        erros.push({ rascunhoId: String(rid), campo: campoId, motivo: "Campo desconhecido." });
        continue;
      }
      const v = valores[campoId];
      if (v === null || (typeof v === "string" && v.trim() === "")) {
        norm[campoId] = null;
        continue;
      }
      const res = validarValorCampo(def.tipo, v);
      if (!res.ok) {
        erros.push({ rascunhoId: String(rid), campo: campoId, motivo: res.motivo });
        continue;
      }
      norm[campoId] = res.valor;
    }
    if (Object.keys(norm).length) respostas[String(rid)] = norm;
  }
  return { ok: erros.length === 0, respostas, erros };
}

function clonarJson(valor) {
  return JSON.parse(JSON.stringify(valor == null ? null : valor));
}

async function montarPedidoPublico(row) {
  const rascunhoIds = Array.isArray(row.rascunho_ids) ? row.rascunho_ids.map(Number) : [];
  const campos = Array.isArray(row.campos_json) ? row.campos_json : [];
  const respostasJson = normalizarRespostasJson(row.respostas_json);
  let loja = "";
  try {
    const cliente = await anunciosService.resolverCliente(row.cliente_slug);
    if (cliente && cliente.nome != null) loja = String(cliente.nome);
  } catch (_) {
    loja = "";
  }
  const produtos = [];
  for (let i = 0; i < rascunhoIds.length; i++) {
    const rid = rascunhoIds[i];
    let rascunho = null;
    try {
      rascunho = await rascunhosService.lerRascunho({ id: rid, clienteId: row.cliente_id });
    } catch (_) {
      rascunho = null;
    }
    const sumiu = !rascunho || rascunho.status === "arquivado";
    const titulo = sumiu || !texto(rascunho.titulo) ? `Produto ${i + 1}` : texto(rascunho.titulo);
    const capa = sumiu ? null : rascunho.capa || null;
    const camposProduto = campos
      .filter((c) => c && Number(c.rascunhoId) === rid)
      .map((c) => ({
        id: c.id,
        rotulo: c.rotulo,
        tipo: c.tipo,
        unidade: c.unidade === undefined ? null : c.unidade,
        obrigatorio: !!c.obrigatorio,
      }));
    const resp = respostasJson[String(rid)];
    produtos.push({
      chave: `p${i + 1}`,
      titulo,
      capa,
      campos: camposProduto,
      respostas: resp && typeof resp === "object" && !Array.isArray(resp) ? clonarJson(resp) : {},
    });
  }
  return {
    loja,
    status: row.status,
    expiraEm: row.expira_em,
    respondidoEm: row.respondido_em || null,
    produtos,
  };
}

async function buscarPorToken(token) {
  const { rows } = await db.query(
    `SELECT * FROM meli_pedidos_seller WHERE token = $1 -- PEDIDOS_SELLER_POR_TOKEN`,
    [token]
  );
  return rows[0] || null;
}

async function lerPublico(token) {
  if (!tokenValido(token)) throw erroNaoEncontrado();
  await ensureSchema();
  await expirarPorToken(token);
  const row = await buscarPorToken(token);
  if (!row) throw erroNaoEncontrado();
  const permitido =
    row.status === STATUS.ABERTO || row.status === STATUS.RESPONDIDO || row.status === STATUS.APLICADO;
  if (!permitido) throw erroNaoEncontrado();
  if (pedidoVencido(row)) {
    await expirarPorId(row.id, row.cliente_id);
    throw erroNaoEncontrado();
  }
  return montarPedidoPublico(row);
}

function clonarRespostas(respostasJson) {
  const base = normalizarRespostasJson(respostasJson);
  return JSON.parse(JSON.stringify(base));
}

function prepararRespostaPublica(row, respostas, enviar) {
  if (respostas != null && (typeof respostas !== "object" || Array.isArray(respostas))) {
    const err = erroHttp(400, "RESPOSTA_INVALIDA", "Respostas inválidas.");
    err.erros = [{ chave: null, campo: null, motivo: "Respostas inválidas." }];
    throw err;
  }

  const rascunhoIds = Array.isArray(row.rascunho_ids) ? row.rascunho_ids.map(Number) : [];
  const chavePorRascunho = new Map(rascunhoIds.map((rid, i) => [String(rid), `p${i + 1}`]));
  const bruto = respostas || {};
  const chaves = Object.keys(bruto);
  const errosMapeamento = [];
  const porRascunho = {};

  if (chaves.length > LIMITE_PRODUTOS) {
    errosMapeamento.push({ chave: null, campo: null, motivo: "Muitos produtos na resposta." });
  } else {
    for (const chave of chaves) {
      const m = /^p([1-9]\d*)$/.exec(chave);
      const idx = m ? Number(m[1]) : NaN;
      if (!m || !Number.isInteger(idx) || idx < 1 || idx > rascunhoIds.length) {
        errosMapeamento.push({ chave, campo: null, motivo: "Produto desconhecido." });
        continue;
      }
      const rid = rascunhoIds[idx - 1];
      const valores = bruto[chave];
      if (!valores || typeof valores !== "object" || Array.isArray(valores)) {
        errosMapeamento.push({ chave, campo: null, motivo: "Respostas do produto inválidas." });
        continue;
      }
      if (Object.keys(valores).length > LIMITE_CAMPOS_POR_PRODUTO) {
        errosMapeamento.push({ chave, campo: null, motivo: "Muitos campos na resposta." });
        continue;
      }
      porRascunho[String(rid)] = valores;
    }
  }

  const validacao = validarRespostas(row.campos_json, porRascunho);
  const erros = errosMapeamento.concat(
    validacao.erros.map((e) => ({
      chave: chavePorRascunho.get(String(e.rascunhoId)) || null,
      campo: e.campo,
      motivo: e.motivo,
    }))
  );
  if (erros.length) {
    const err = erroHttp(400, "RESPOSTA_INVALIDA", "Algumas respostas estão inválidas.");
    err.erros = erros;
    throw err;
  }

  const mesclado = clonarRespostas(row.respostas_json);
  for (const [rid, valores] of Object.entries(validacao.respostas)) {
    const alvo = { ...(mesclado[rid] || {}) };
    for (const [campoId, valor] of Object.entries(valores)) {
      if (valor === null) delete alvo[campoId];
      else alvo[campoId] = valor;
    }
    if (Object.keys(alvo).length) mesclado[rid] = alvo;
    else delete mesclado[rid];
  }

  if (enviar === true) {
    const faltando = [];
    for (const c of Array.isArray(row.campos_json) ? row.campos_json : []) {
      if (!c || !c.obrigatorio) continue;
      const resp = mesclado[String(c.rascunhoId)];
      if (!resp || !temChave(resp, c.id) || resp[c.id] == null) {
        faltando.push({
          chave: chavePorRascunho.get(String(c.rascunhoId)) || null,
          campo: c.id,
          motivo: "Campo obrigatório não respondido.",
        });
      }
    }
    if (faltando.length) {
      const err = erroHttp(400, "RESPOSTA_INCOMPLETA", "Ainda faltam respostas obrigatórias.");
      err.erros = faltando;
      throw err;
    }
  }

  return JSON.stringify(mesclado);
}

async function responderPublico(token, opcoes) {
  const { respostas, enviar } = opcoes || {};
  if (!tokenValido(token)) throw erroNaoEncontrado();
  await ensureSchema();
  await expirarPorToken(token);
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const row = await buscarPorToken(token);
    if (!row) throw erroNaoEncontrado();
    if (row.status === STATUS.CANCELADO || row.status === STATUS.EXPIRADO) throw erroNaoEncontrado();
    if (row.status === STATUS.RESPONDIDO || row.status === STATUS.APLICADO) {
      throw erroHttp(409, "PEDIDO_FECHADO", MOTIVO_RESPOSTAS_ENVIADAS);
    }
    if (row.status !== STATUS.ABERTO) throw erroNaoEncontrado();
    if (pedidoVencido(row)) {
      await expirarPorId(row.id, row.cliente_id);
      throw erroNaoEncontrado();
    }
    const json = prepararRespostaPublica(row, respostas, enviar);
    let rows;
    if (enviar === true) {
      ({ rows } = await db.query(
        `UPDATE meli_pedidos_seller
            SET respostas_json = $1::jsonb, status = 'respondido', respondido_em = NOW(),
                atualizado_em = GREATEST(date_trunc('milliseconds', clock_timestamp()), atualizado_em + INTERVAL '1 millisecond')
          WHERE id = $2 AND status = 'aberto' AND atualizado_em = $3::timestamptz
          RETURNING * -- PEDIDOS_SELLER_RESPONDER`,
        [json, row.id, row.atualizado_em]
      ));
    } else {
      ({ rows } = await db.query(
        `UPDATE meli_pedidos_seller
            SET respostas_json = $1::jsonb,
                atualizado_em = GREATEST(date_trunc('milliseconds', clock_timestamp()), atualizado_em + INTERVAL '1 millisecond')
          WHERE id = $2 AND status = 'aberto' AND atualizado_em = $3::timestamptz
          RETURNING * -- PEDIDOS_SELLER_SALVAR`,
        [json, row.id, row.atualizado_em]
      ));
    }
    if (rows.length) return montarPedidoPublico(rows[0]);
  }
  throw erroHttp(409, "PEDIDO_OCUPADO", "Tente salvar de novo.");
}

function upsertAtributo(attributes, novo) {
  const lista = Array.isArray(attributes) ? attributes : [];
  const idx = lista.findIndex((a) => a && String(a.id) === String(novo.id));
  if (idx < 0) return [...lista, novo];
  const out = [];
  for (let i = 0; i < lista.length; i++) {
    const a = lista[i];
    if (a && String(a.id) === String(novo.id)) {
      if (i === idx) out.push(novo);
      continue;
    }
    out.push(a);
  }
  return out;
}

function removerAtributos(attributes, ids) {
  const set = new Set(ids.map(String));
  return (Array.isArray(attributes) ? attributes : []).filter((a) => !(a && set.has(String(a.id))));
}

function numeroLimpo(n, casas) {
  if (n == null || !Number.isFinite(Number(n))) return "";
  return String(Number(Number(n).toFixed(casas == null ? 3 : casas)));
}

function montarDadosAplicados(dadosOriginais, respostas, ordem) {
  const base =
    dadosOriginais && typeof dadosOriginais === "object" && !Array.isArray(dadosOriginais)
      ? dadosOriginais
      : {};
  const dados = { ...base };
  let attributes = Array.isArray(dados.attributes)
    ? dados.attributes.map((a) => (a && typeof a === "object" ? { ...a } : a))
    : [];
  let mudouAtributos = false;
  const idsAplicados = [];

  for (const campoId of ordem) {
    const v = respostas[campoId];
    if (v == null) continue;
    if (campoId === "custo") {
      dados.custo = Number(v);
      idsAplicados.push(campoId);
    } else if (campoId === "estoque") {
      dados.available_quantity = Number(v);
      idsAplicados.push(campoId);
    } else if (campoId === "atributo:GTIN") {
      if (v && v.codigo) {
        attributes = removerAtributos(attributes, ["EMPTY_GTIN_REASON"]);
        attributes = upsertAtributo(attributes, { id: "GTIN", value_name: String(v.codigo) });
      } else if (v && v.semCodigo === true) {
        attributes = removerAtributos(attributes, ["GTIN"]);
        attributes = upsertAtributo(attributes, {
          id: "EMPTY_GTIN_REASON",
          value_name: "O produto não tem código cadastrado",
        });
      }
      mudouAtributos = true;
      idsAplicados.push(campoId);
    } else if (temChave(ATRIBUTOS_EMBALAGEM, campoId)) {
      const attrId = ATRIBUTOS_EMBALAGEM[campoId];
      if (campoId === "atributo:SELLER_PACKAGE_WEIGHT") {
        const g = Math.round(Number(v) * 1000);
        attributes = upsertAtributo(attributes, {
          id: attrId,
          value_name: `${g} g`,
          value_struct: { number: g, unit: "g" },
        });
      } else {
        const cm = Math.round(Number(v) * 100) / 100;
        attributes = upsertAtributo(attributes, {
          id: attrId,
          value_name: `${numeroLimpo(cm, 2)} cm`,
          value_struct: { number: cm, unit: "cm" },
        });
      }
      mudouAtributos = true;
      idsAplicados.push(campoId);
    }
  }
  if (mudouAtributos) dados.attributes = attributes;
  return { dados, idsAplicados };
}

function camposDoRascunho(camposJson, rid) {
  return (Array.isArray(camposJson) ? camposJson : []).filter(
    (c) => c && Number(c.rascunhoId) === Number(rid)
  );
}

async function aplicarPedidoTx(client, { pedidoId, clienteId, versoes, userId }) {
  const { rows: pedidoRows } = await client.query(
    `SELECT * FROM meli_pedidos_seller
      WHERE id = $1 AND cliente_id = $2 AND status = 'respondido'
      FOR UPDATE -- PEDIDOS_SELLER_LER_APLICAR`,
    [pedidoId, clienteId]
  );
  if (!pedidoRows.length) {
    throw erroHttp(409, "PEDIDO_NAO_RESPONDIDO", "Este pedido não está respondido.");
  }
  const row = pedidoRows[0];
  // Dois pedidos podem citar os mesmos rascunhos em ordens opostas: adquirir
  // os locks (SELECT ... FOR UPDATE) e gravar os UPDATEs em ordem crescente
  // de id evita deadlock. A resposta aplicados/ignorados sai nessa mesma
  // ordem crescente processada (o rascunho_ids do pedido nao e reordenado).
  const rascunhoIds = Array.isArray(row.rascunho_ids)
    ? row.rascunho_ids.map(Number).sort((a, b) => a - b)
    : [];
  const respostasJson = normalizarRespostasJson(row.respostas_json);
  const versoesObj =
    versoes && typeof versoes === "object" && !Array.isArray(versoes) ? versoes : {};
  const planos = [];
  const ignorados = [];
  const conflitos = [];

  for (const rid of rascunhoIds) {
    const resp = respostasJson[String(rid)];
    if (!resp || typeof resp !== "object" || Array.isArray(resp) || !Object.keys(resp).length) continue;
    let atual;
    try {
      atual = await rascunhosService.lerRascunho({
        id: rid,
        clienteId,
        executor: client,
        bloquear: true,
      });
    } catch (err) {
      if (err && err.statusCode === 404) {
        ignorados.push({ rascunhoId: rid, motivo: "Rascunho não encontrado." });
        continue;
      }
      throw err;
    }
    if (!atual || atual.status !== "rascunho") {
      ignorados.push({ rascunhoId: rid, motivo: "Rascunho não está em edição." });
      continue;
    }
    const informada = temChave(versoesObj, String(rid)) ? versoesObj[String(rid)] : versoesObj[rid];
    const versaoInformada = Number(informada);
    if (!Number.isInteger(versaoInformada) || versaoInformada !== Number(atual.versao)) {
      conflitos.push(rid);
    }
    planos.push({ rid, atual, resp });
  }

  if (conflitos.length) {
    const err = erroHttp(
      409,
      "CONFLITO_VERSAO",
      "Um ou mais rascunhos foram alterados. Recarregue antes de aplicar."
    );
    err.conflitos = conflitos;
    throw err;
  }

  const aplicados = [];
  for (const plano of planos) {
    const { rid, atual, resp } = plano;
    const ordem = [];
    const vistos = new Set();
    for (const c of camposDoRascunho(row.campos_json, rid)) {
      if (temChave(resp, c.id) && !vistos.has(c.id)) {
        ordem.push(c.id);
        vistos.add(c.id);
      }
    }
    for (const k of Object.keys(resp)) {
      if (!vistos.has(k)) {
        ordem.push(k);
        vistos.add(k);
      }
    }
    const { dados, idsAplicados } = montarDadosAplicados(atual.dados || {}, resp, ordem);
    const atualizado = await rascunhosService.atualizarRascunho({
      id: rid,
      clienteId,
      dados,
      versao: atual.versao,
      userId: userId == null ? null : userId,
      executor: client,
    });
    const versaoNova =
      atualizado && atualizado.versao != null ? atualizado.versao : Number(atual.versao) + 1;
    aplicados.push({ rascunhoId: rid, versao: versaoNova, campos: idsAplicados });
  }

  const { rows } = await client.query(
    `UPDATE meli_pedidos_seller
        SET status = 'aplicado', aplicado_em = NOW(),
            atualizado_em = GREATEST(date_trunc('milliseconds', clock_timestamp()), atualizado_em + INTERVAL '1 millisecond')
      WHERE id = $1 AND cliente_id = $2 AND status = 'respondido'
      RETURNING * -- PEDIDOS_SELLER_APLICAR`,
    [row.id, clienteId]
  );
  if (!rows.length) throw erroHttp(409, "PEDIDO_NAO_RESPONDIDO", "Este pedido não está respondido.");
  return { pedido: paraPedido(rows[0]), aplicados, ignorados };
}

async function aplicarPedido({ id, clienteId, versoes, userId = null }) {
  await ensureSchema();
  const cid = Number(clienteId);
  const nId = normalizarIdPedido(id);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const resultado = await aplicarPedidoTx(client, {
      pedidoId: nId,
      clienteId: cid,
      versoes,
      userId,
    });
    await client.query("COMMIT");
    return resultado;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

function mapaDeRascunhos(rascunhos) {
  const mapa = new Map();
  if (Array.isArray(rascunhos)) {
    for (const r of rascunhos) if (r && r.id != null) mapa.set(String(r.id), r);
  } else if (rascunhos && typeof rascunhos === "object") {
    for (const [k, r] of Object.entries(rascunhos)) {
      if (r && typeof r === "object") mapa.set(String(r.id != null ? r.id : k), r);
    }
  }
  return mapa;
}

function numeroDe(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function fmtNumero(n, casas) {
  const num = Number(n);
  if (!Number.isFinite(num)) return "";
  if (casas === 0) return String(Math.round(num));
  const fixo = num.toFixed(casas);
  const limpo = fixo.replace(/0+$/, "").replace(/\.$/, "");
  return (limpo === "-0" ? "0" : limpo).replace(".", ",");
}

function formatarMoeda(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return "—";
  return "R$ " + num.toFixed(2).replace(".", ",");
}

function normalizarUnidadeMedida(v) {
  return String(v == null ? "" : v).toLowerCase().replace(/[^a-z]/g, "");
}

function lerMedidaAtributo(attr, unidadePadrao) {
  if (!attr) return null;
  let num = null;
  let unit = "";
  if (attr.value_struct && attr.value_struct.number != null) {
    num = Number(attr.value_struct.number);
    unit = normalizarUnidadeMedida(attr.value_struct.unit);
  }
  if (num == null || !Number.isFinite(num)) {
    const m = texto(attr.value_name).match(/^\s*(-?\d+(?:[.,]\d+)?)\s*([a-zA-Z]*)/);
    if (!m) return null;
    num = Number(m[1].replace(",", "."));
    unit = normalizarUnidadeMedida(m[2]);
  }
  if (!Number.isFinite(num)) return null;
  if (!unit) unit = normalizarUnidadeMedida(unidadePadrao);
  return { number: num, unit };
}

function medidaEmCm(attr) {
  const md = lerMedidaAtributo(attr, "cm");
  if (!md) return null;
  let n = md.number;
  if (md.unit === "mm") n = n / 10;
  else if (md.unit === "m") n = n * 100;
  return Number.isFinite(n) ? n : null;
}

function medidaEmG(attr) {
  const md = lerMedidaAtributo(attr, "g");
  if (!md) return null;
  let n = md.number;
  if (md.unit === "kg") n = n * 1000;
  return Number.isFinite(n) ? n : null;
}

function atributoPreenchido(attr) {
  return !!attr && (texto(attr.value_id) !== "" || texto(attr.value_name) !== "");
}

function buscarAtributo(dados, attrId) {
  const attrs = Array.isArray(dados && dados.attributes) ? dados.attributes : [];
  return attrs.find((a) => a && String(a.id) === String(attrId)) || null;
}

function textoAtualDoCampo(dados, campoId) {
  const d = dados || {};
  if (campoId === "custo") {
    const n = numeroDe(d.custo);
    return n === null ? "—" : formatarMoeda(n);
  }
  if (campoId === "estoque") {
    const n = numeroDe(d.available_quantity);
    return n === null ? "—" : `${fmtNumero(n, 0)} un`;
  }
  if (campoId === "atributo:GTIN") {
    const attr = buscarAtributo(d, "GTIN");
    if (atributoPreenchido(attr)) return texto(attr.value_name) || texto(attr.value_id);
    const sem = buscarAtributo(d, "EMPTY_GTIN_REASON");
    if (atributoPreenchido(sem)) return "Sem código de barras";
    return "—";
  }
  if (campoId === "atributo:SELLER_PACKAGE_WEIGHT") {
    const g = medidaEmG(buscarAtributo(d, "SELLER_PACKAGE_WEIGHT"));
    if (g === null) return "—";
    return `${fmtNumero(g / 1000, 3)} kg`;
  }
  if (temChave(ATRIBUTOS_EMBALAGEM, campoId)) {
    const cm = medidaEmCm(buscarAtributo(d, ATRIBUTOS_EMBALAGEM[campoId]));
    if (cm === null) return "—";
    return `${fmtNumero(cm, 2)} cm`;
  }
  return "—";
}

function textoDaResposta(tipo, valor) {
  if (valor === null || valor === undefined) return "—";
  if (tipo === "moeda") return formatarMoeda(valor);
  if (tipo === "inteiro") return `${fmtNumero(valor, 0)} un`;
  if (tipo === "cm") return `${fmtNumero(valor, 2)} cm`;
  if (tipo === "kg") return `${fmtNumero(valor, 3)} kg`;
  if (tipo === "gtin") {
    if (valor && valor.semCodigo === true) return "Sem código de barras";
    if (valor && valor.codigo != null) return String(valor.codigo);
    return "—";
  }
  return "—";
}

function tituloDoProduto(rascunho, posicao) {
  const sumiu = !rascunho || rascunho.status === "arquivado";
  if (sumiu || !texto(rascunho.titulo)) return `Produto ${posicao + 1}`;
  return texto(rascunho.titulo);
}

function montarRevisao(pedido, rascunhos) {
  const p = pedido || {};
  const mapa = mapaDeRascunhos(rascunhos);
  const rids = Array.isArray(p.rascunhoIds) ? p.rascunhoIds.map(Number) : [];
  const campos = Array.isArray(p.campos) ? p.campos : [];
  const respostas = p.respostas && typeof p.respostas === "object" ? p.respostas : {};
  const revisao = [];
  for (let i = 0; i < rids.length; i++) {
    const rid = rids[i];
    const atual = mapa.get(String(rid)) || null;
    const resp = respostas[String(rid)] && typeof respostas[String(rid)] === "object" ? respostas[String(rid)] : {};
    const itens = camposDoRascunho(campos, rid).map((c) => ({
      id: c.id,
      rotulo: c.rotulo,
      de: textoAtualDoCampo(atual && atual.dados, c.id),
      para: temChave(resp, c.id) ? textoDaResposta(c.tipo, resp[c.id]) : "—",
    }));
    revisao.push({
      rascunhoId: rid,
      titulo: tituloDoProduto(atual, i),
      versao: atual && atual.versao != null ? atual.versao : null,
      statusRascunho: atual && atual.status != null ? atual.status : null,
      itens,
    });
  }
  return revisao;
}

function normalizarBase(base) {
  const bruto = texto(base);
  if (!bruto) return null;
  let url;
  try {
    url = new URL(bruto);
  } catch (_) {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.pathname && url.pathname !== "/") return null;
  if (url.search || url.hash) return null;
  return bruto.replace(/\/+$/, "");
}

function rotuloCurtoDoCampo(campoId) {
  if (campoId === "custo") return { rotulo: "custo", chave: "custo" };
  if (campoId === "estoque") return { rotulo: "estoque", chave: "estoque" };
  if (campoId === "atributo:GTIN") return { rotulo: "código de barras", chave: "gtin" };
  if (temChave(ATRIBUTOS_EMBALAGEM, campoId)) {
    return { rotulo: "medidas e peso da caixa", chave: "medidas" };
  }
  return null;
}

function dataEmSaoPaulo(valor) {
  const d = valor instanceof Date ? valor : new Date(valor);
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "";
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const pegar = (tipo) => {
    const p = partes.find((x) => x.type === tipo);
    return p ? p.value : "";
  };
  return `${pegar("day")}/${pegar("month")}/${pegar("year")}`;
}

function montarMensagem({ pedido, rascunhos, base }) {
  const baseNormalizada = normalizarBase(base);
  if (!baseNormalizada) {
    throw erroHttp(400, "BASE_INVALIDA", "Informe a URL do Portal (http ou https, sem caminho).");
  }
  const p = pedido || {};
  if (p.status !== STATUS.ABERTO) {
    throw erroHttp(409, "PEDIDO_FECHADO", MOTIVO_PEDIDO_FECHADO);
  }
  const mapa = mapaDeRascunhos(rascunhos);
  const rids = Array.isArray(p.rascunhoIds) ? p.rascunhoIds.map(Number) : [];
  const campos = Array.isArray(p.campos) ? p.campos : [];
  const linhasProdutos = [];
  for (let i = 0; i < rids.length; i++) {
    const rid = rids[i];
    const rascunho = mapa.get(String(rid)) || null;
    const titulo = tituloDoProduto(rascunho, i);
    const rotulos = [];
    const vistos = new Set();
    for (const c of camposDoRascunho(campos, rid)) {
      const item = rotuloCurtoDoCampo(c.id);
      if (!item || vistos.has(item.chave)) continue;
      vistos.add(item.chave);
      rotulos.push(item.rotulo);
    }
    linhasProdutos.push(`• ${titulo}: ${rotulos.join(", ")}`);
  }
  const token = p.token;
  const link = `${baseNormalizada}/pedido-seller.html?token=${token}`;
  const mensagem = [
    "Olá! Para colocar seus produtos à venda no Mercado Livre, precisamos de algumas informações que só você tem:",
    "",
    ...linhasProdutos,
    "",
    `É só preencher por este link (vale até ${dataEmSaoPaulo(p.expiraEm)}):`,
    link,
    "",
    "Obrigado!",
  ].join("\n");
  return { link, mensagem };
}

module.exports = {
  ensureSchema,
  gerarToken,
  tokenValido,
  camposDasPendencias,
  criarOuAmpliarPedido,
  listarPedidos,
  lerPedido,
  cancelarPedido,
  validarRespostas,
  lerPublico,
  responderPublico,
  aplicarPedido,
  montarRevisao,
  montarMensagem,
};
