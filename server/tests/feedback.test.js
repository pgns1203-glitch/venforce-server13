// server/tests/feedback.test.js
//
// Área de Feedback do Portal — contrato completo em CONTRATOS.md.
// Tudo com pool fake (nenhuma conexão real): validação, persistência
// transacional, listagens sem `bytes`, anexos com autorização, admin/PATCH,
// rate limit, ensureSchema e SQL sempre parametrizado.

process.env.JWT_SECRET = process.env.JWT_SECRET || "venforce_secret_local";
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";

const assert = require("assert");
const jwt = require("jsonwebtoken");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
const TEXTO = Buffer.from("isto nao e imagem", "utf8");
const GIF = Buffer.from("GIF89a" + "\\.", "ascii");

const TITULO_UNICO = "Erro único XYZ 123";
const DESCRICAO_UNICA = "Descrição super única ABC 987";
const ORIGEM_UNICA = "financeiro-v3.html";
const UA_UNICO = "AgenteDeTeste/9.9";
const NOTA_UNICA = "Nota administrativa única QWERTY";
const BUSCA_UNICA = "50%_x";

async function run() {
  const express = require("express");
  const pool = require("../config/database");
  const service = require("../services/feedback/feedbackService");
  const originalQuery = pool.query;
  const originalConnect = pool.connect;

  const usuarios = new Map();
  for (let id = 1; id <= 200; id += 1) {
    usuarios.set(id, {
      id,
      nome: id === 7 ? "Admin" : id === 42 ? "Ana Autora" : id === 99 ? "Outro Usuário" : `Usuário ${id}`,
      email: id === 7 ? "admin@example.com" : id === 42 ? "ana@example.com" : id === 99 ? "outro@example.com" : `user${id}@example.com`,
      ativo: true,
      role: id === 7 ? "admin" : "user",
    });
  }

  const estado = { envios: [], anexos: [], proximoEnvio: 1000, proximoAnexo: 5000 };
  const sqls = [];
  const transacoes = [];
  let releases = 0;

  function normalizar(sql) {
    return String(sql).replace(/\s+/g, " ").trim();
  }

  function linhaAdmin(envio) {
    const autor = usuarios.get(Number(envio.usuario_id));
    return {
      id: envio.id,
      usuario_id: envio.usuario_id,
      tipo: envio.tipo,
      titulo: envio.titulo,
      descricao: envio.descricao,
      origem: envio.origem,
      user_agent: envio.user_agent,
      viewport: envio.viewport,
      status: envio.status,
      nota_admin: envio.nota_admin,
      criado_em: envio.criado_em,
      atualizado_em: envio.atualizado_em,
      autor_id: autor ? autor.id : null,
      autor_nome: autor ? autor.nome : null,
      autor_email: autor ? autor.email : null,
    };
  }

  function ordenarDesc(lista) {
    return lista.slice().sort((a, b) => {
      const ta = new Date(a.criado_em).getTime();
      const tb = new Date(b.criado_em).getTime();
      if (tb !== ta) return tb - ta;
      return Number(b.id) - Number(a.id);
    });
  }

  function filtrarAdmin(sql, params) {
    let status = null;
    let tipo = null;
    let q = null;
    const mStatus = /e\.status = \$(\d+)/.exec(sql);
    if (mStatus) status = params[Number(mStatus[1]) - 1];
    const mTipo = /e\.tipo = \$(\d+)/.exec(sql);
    if (mTipo) tipo = params[Number(mTipo[1]) - 1];
    const mQ = /ILIKE \$(\d+) ESCAPE/.exec(sql);
    if (mQ) q = params[Number(mQ[1]) - 1];
    return estado.envios.filter((envio) => {
      if (status && envio.status !== status) return false;
      if (tipo && envio.tipo !== tipo) return false;
      if (q) {
        const termo = String(q).replace(/^%|%$/g, "").replace(/\\([\\%_])/g, "$1").toLowerCase();
        const autor = usuarios.get(Number(envio.usuario_id)) || {};
        const campos = [envio.titulo, envio.descricao, autor.nome, autor.email]
          .filter((v) => typeof v === "string")
          .map((v) => v.toLowerCase());
        if (!campos.some((c) => c.includes(termo))) return false;
      }
      return true;
    });
  }

  async function executarQuery(sqlRaw, params = []) {
    const sql = normalizar(sqlRaw);
    sqls.push({ sql, params: Array.isArray(params) ? params.slice() : params });

    if (/^CREATE TABLE IF NOT EXISTS feedback_envios/.test(sql)) return { rows: [], rowCount: 0 };

    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
      transacoes.push(sql);
      return { rows: [], rowCount: 0 };
    }

    if (sql === "SELECT * FROM users WHERE id = $1") {
      const usuario = usuarios.get(Number(params[0]));
      return { rows: usuario ? [{ ...usuario }] : [], rowCount: usuario ? 1 : 0 };
    }

    if (/^INSERT INTO feedback_envios/.test(sql)) {
      const [usuario_id, tipo, titulo, descricao, origem, user_agent, viewport] = params;
      const id = estado.proximoEnvio++;
      const agora = new Date();
      estado.envios.push({
        id, usuario_id, tipo, titulo, descricao, origem, user_agent, viewport,
        status: "novo", nota_admin: null, criado_em: agora, atualizado_em: agora,
      });
      return { rows: [{ id }], rowCount: 1 };
    }

    if (/^INSERT INTO feedback_anexos/.test(sql)) {
      const [envio_id, mime, tamanho, bytes] = params;
      const id = estado.proximoAnexo++;
      estado.anexos.push({ id, envio_id, mime, tamanho, bytes, criado_em: new Date() });
      return { rows: [{ id }], rowCount: 1 };
    }

    if (/^SELECT COUNT\(\*\)::int AS total FROM feedback_envios WHERE usuario_id = \$1$/.test(sql)) {
      const total = estado.envios.filter((e) => Number(e.usuario_id) === Number(params[0])).length;
      return { rows: [{ total }], rowCount: 1 };
    }

    if (/^SELECT id, tipo, titulo, descricao, origem, status, nota_admin, criado_em, atualizado_em FROM feedback_envios WHERE usuario_id = \$1 ORDER BY criado_em DESC, id DESC LIMIT \$2 OFFSET \$3$/.test(sql)) {
      const [usuarioId, limit, offset] = params;
      const rows = ordenarDesc(estado.envios.filter((e) => Number(e.usuario_id) === Number(usuarioId)))
        .slice(Number(offset), Number(offset) + Number(limit))
        .map((e) => ({
          id: e.id, tipo: e.tipo, titulo: e.titulo, descricao: e.descricao, origem: e.origem,
          status: e.status, nota_admin: e.nota_admin, criado_em: e.criado_em, atualizado_em: e.atualizado_em,
        }));
      return { rows, rowCount: rows.length };
    }

    if (/^SELECT id, envio_id, mime, tamanho FROM feedback_anexos WHERE envio_id = ANY\(\$1::int\[\]\) ORDER BY id$/.test(sql)) {
      const ids = Array.isArray(params[0]) ? params[0].map(Number) : [];
      const rows = estado.anexos
        .filter((a) => ids.includes(Number(a.envio_id)))
        .sort((a, b) => Number(a.id) - Number(b.id))
        .map((a) => ({ id: a.id, envio_id: a.envio_id, mime: a.mime, tamanho: a.tamanho }));
      return { rows, rowCount: rows.length };
    }

    if (/^SELECT a\.id, a\.mime, a\.tamanho, a\.bytes FROM feedback_anexos a JOIN feedback_envios e ON e\.id = a\.envio_id WHERE a\.id = \$1 AND \(\$2::boolean OR e\.usuario_id = \$3\)$/.test(sql)) {
      const [id, ehAdmin, usuarioId] = params;
      const anexo = estado.anexos.find((a) => Number(a.id) === Number(id));
      const envio = anexo ? estado.envios.find((e) => Number(e.id) === Number(anexo.envio_id)) : null;
      const autorizado = anexo && envio && (ehAdmin === true || Number(envio.usuario_id) === Number(usuarioId));
      if (!autorizado) return { rows: [], rowCount: 0 };
      return { rows: [{ id: anexo.id, mime: anexo.mime, tamanho: anexo.tamanho, bytes: anexo.bytes }], rowCount: 1 };
    }

    if (/^UPDATE feedback_envios SET /.test(sql)) {
      const where = /WHERE id = \$(\d+) RETURNING id$/.exec(sql);
      const id = Number(params[Number(where[1]) - 1]);
      const envio = estado.envios.find((e) => Number(e.id) === id);
      if (!envio) return { rows: [], rowCount: 0 };
      const setsTexto = /^UPDATE feedback_envios SET (.+), atualizado_em = NOW\(\) WHERE id = \$/.exec(sql);
      for (const parte of setsTexto[1].split(", ")) {
        const m = /^([a-z_]+) = \$(\d+)$/.exec(parte);
        if (!m) throw new Error(`SET inesperado no fake: ${parte}`);
        envio[m[1]] = params[Number(m[2]) - 1];
      }
      envio.atualizado_em = new Date();
      return { rows: [{ id: envio.id }], rowCount: 1 };
    }

    if (/^SELECT COUNT\(\*\)::int AS total FROM feedback_envios e LEFT JOIN users u ON u\.id = e\.usuario_id/.test(sql)) {
      const total = filtrarAdmin(sql, params).length;
      return { rows: [{ total }], rowCount: 1 };
    }

    if (/^SELECT e\.id, e\.usuario_id, e\.tipo, .* FROM feedback_envios e LEFT JOIN users u ON u\.id = e\.usuario_id WHERE e\.id = \$1$/.test(sql)) {
      const envio = estado.envios.find((e) => Number(e.id) === Number(params[0]));
      return { rows: envio ? [linhaAdmin(envio)] : [], rowCount: envio ? 1 : 0 };
    }

    if (/^SELECT e\.id, e\.usuario_id, e\.tipo, .* FROM feedback_envios e LEFT JOIN users u ON u\.id = e\.usuario_id(?: WHERE .*)? ORDER BY e\.criado_em DESC, e\.id DESC LIMIT \$(\d+) OFFSET \$(\d+)$/.test(sql)) {
      const limit = Number(params[params.length - 2]);
      const offset = Number(params[params.length - 1]);
      const rows = ordenarDesc(filtrarAdmin(sql, params)).slice(offset, offset + limit).map(linhaAdmin);
      return { rows, rowCount: rows.length };
    }

    throw new Error(`Query não mapeada no fake: ${sql}`);
  }

  pool.query = async (sql, params) => executarQuery(sql, params);
  pool.connect = async () => ({
    query: async (sql, params) => executarQuery(sql, params),
    release: () => { releases += 1; },
  });

  function semearEnvio(dados) {
    const id = estado.proximoEnvio++;
    const criadoEm = dados.criado_em || new Date();
    const envio = {
      id,
      usuario_id: dados.usuario_id === undefined ? 42 : dados.usuario_id,
      tipo: dados.tipo || "bug",
      titulo: dados.titulo || "Envio semeado",
      descricao: dados.descricao || "Descrição semeada para o teste",
      origem: dados.origem === undefined ? null : dados.origem,
      user_agent: dados.user_agent === undefined ? null : dados.user_agent,
      viewport: dados.viewport === undefined ? null : dados.viewport,
      status: dados.status || "novo",
      nota_admin: dados.nota_admin === undefined ? null : dados.nota_admin,
      criado_em: criadoEm,
      atualizado_em: dados.atualizado_em || criadoEm,
    };
    estado.envios.push(envio);
    return envio;
  }

  function semearAnexo(envioId, opcoes = {}) {
    const bytes = opcoes.bytes || PNG;
    const id = estado.proximoAnexo++;
    const anexo = {
      id, envio_id: envioId, mime: opcoes.mime || "image/png", tamanho: bytes.length, bytes, criado_em: new Date(),
    };
    estado.anexos.push(anexo);
    return anexo;
  }

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
  app.use("/feedback", require("../routes/feedbackRoutes"));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;

  const tokenDe = (id) => jwt.sign({ id }, process.env.JWT_SECRET);
  const authDe = (id) => ({ Authorization: `Bearer ${tokenDe(id)}` });

  function montarForm(campos = {}, imagens = []) {
    const fd = new FormData();
    for (const [chave, valor] of Object.entries(campos)) {
      if (Array.isArray(valor)) for (const v of valor) fd.append(chave, v);
      else fd.append(chave, valor);
    }
    for (const img of imagens) {
      const blob = new Blob([img.bytes], { type: img.mime });
      fd.append(img.campo || "imagens", blob, img.nome || "print");
    }
    return fd;
  }

  async function postFeedback(usuarioId, campos, imagens, headersExtras = {}) {
    const res = await fetch(`${base}/feedback`, {
      method: "POST",
      headers: { ...authDe(usuarioId), ...headersExtras },
      body: montarForm(campos, imagens),
    });
    const texto = await res.text();
    let body = null;
    try { body = JSON.parse(texto); } catch (_) { body = null; }
    return { status: res.status, headers: res.headers, body };
  }

  async function getJson(usuarioId, caminho) {
    const res = await fetch(`${base}${caminho}`, { headers: authDe(usuarioId) });
    return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
  }

  async function getRaw(usuarioId, caminho) {
    const res = await fetch(`${base}${caminho}`, { headers: authDe(usuarioId) });
    return { status: res.status, headers: res.headers, texto: await res.text() };
  }

  async function patchJson(usuarioId, caminho, payload) {
    const res = await fetch(`${base}${caminho}`, {
      method: "PATCH",
      headers: { ...authDe(usuarioId), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
  }

  let verificacoes = 0;
  function ok(label, cond) {
    assert.ok(cond, `FALHOU: ${label}`);
    verificacoes += 1;
    console.log(`  ok  ${label}`);
  }
  function okIgual(real, esperado, label) {
    assert.deepStrictEqual(real, esperado, `FALHOU: ${label}`);
    verificacoes += 1;
    console.log(`  ok  ${label}`);
  }

  try {
    // ── 1. criar válido (texto + 2 imagens reais) ────────────────────────
    const inicioTransacoes = transacoes.length;
    const criado = await postFeedback(42, {
      tipo: "bug",
      titulo: TITULO_UNICO,
      descricao: DESCRICAO_UNICA,
      origem: ORIGEM_UNICA,
      viewport: "1440x900",
    }, [
      { bytes: PNG, mime: "image/png", nome: "print.png" },
      { bytes: JPEG, mime: "image/jpeg", nome: "print.jpg" },
    ], { "User-Agent": UA_UNICO });
    ok("1 criar válido responde 201 {ok:true,id}", criado.status === 201 && criado.body?.ok === true && Number.isInteger(criado.body.id));
    const envio42 = estado.envios.find((e) => e.id === criado.body.id);
    ok("1 envio gravado com usuario_id do token, campos e user_agent do header",
      envio42 && envio42.usuario_id === 42 && envio42.tipo === "bug" && envio42.titulo === TITULO_UNICO &&
      envio42.descricao === DESCRICAO_UNICA && envio42.origem === ORIGEM_UNICA &&
      envio42.viewport === "1440x900" && envio42.user_agent === UA_UNICO && envio42.status === "novo");
    const anexos42 = estado.anexos.filter((a) => a.envio_id === envio42.id);
    ok("1 duas imagens gravadas com mime real e bytes",
      anexos42.length === 2 && anexos42[0].mime === "image/png" && anexos42[1].mime === "image/jpeg" &&
      anexos42[0].bytes.equals(PNG) && anexos42[1].bytes.equals(JPEG) &&
      anexos42[0].tamanho === PNG.length && anexos42[1].tamanho === JPEG.length);
    const insertEnvio = sqls.find((s) => /^INSERT INTO feedback_envios/.test(s.sql));
    ok("1 INSERT do envio recebeu usuario_id do token e parâmetros (não literal)",
      insertEnvio && insertEnvio.params[0] === 42 && insertEnvio.sql.includes("$1") && !insertEnvio.sql.includes(String(42)));
    const insertsAnexo = sqls.filter((s) => /^INSERT INTO feedback_anexos/.test(s.sql));
    ok("1 INSERTs dos anexos receberam mime real",
      insertsAnexo.length === 2 && insertsAnexo[0].params[1] === "image/png" && insertsAnexo[1].params[1] === "image/jpeg");
    const transacao = transacoes.slice(inicioTransacoes);
    ok("1 transação BEGIN/COMMIT e release da conexão",
      transacao.indexOf("BEGIN") === 0 && transacao.indexOf("COMMIT") > 0 && !transacao.includes("ROLLBACK") && releases >= 1);

    // ── 2. usuario_id/status/id no corpo são ignorados ──────────────────
    const enviadoIgnorado = await postFeedback(43, {
      tipo: "sugestao",
      titulo: "Campos do corpo ignorados",
      descricao: "Descrição válida com campos extras",
      usuario_id: "999",
      status: "resolvido",
      id: "1",
    }, []);
    ok("2 corpo com usuario_id/status/id responde 201", enviadoIgnorado.status === 201 && enviadoIgnorado.body?.ok === true);
    const envio43 = estado.envios.find((e) => e.id === enviadoIgnorado.body.id);
    ok("2 dono, status e id do body foram ignorados",
      envio43 && envio43.usuario_id === 43 && envio43.status === "novo" && envio43.id !== 1 && enviadoIgnorado.body.id !== 1);

    // ── 3. validação de campos ──────────────────────────────────────────
    const camposValidos = { tipo: "bug", titulo: "Título válido", descricao: "Descrição válida para o teste" };
    let r = await postFeedback(44, { ...camposValidos, tipo: "reclamacao" }, []);
    ok("3 tipo inválido → 400 FEEDBACK_TIPO_INVALIDO", r.status === 400 && r.body?.code === "FEEDBACK_TIPO_INVALIDO");
    r = await postFeedback(44, { titulo: "Título válido", descricao: "Descrição válida para o teste" }, []);
    ok("3 tipo ausente → 400 FEEDBACK_TIPO_INVALIDO", r.status === 400 && r.body?.code === "FEEDBACK_TIPO_INVALIDO");
    r = await postFeedback(44, { ...camposValidos, titulo: "ab" }, []);
    ok("3 título curto → 400 FEEDBACK_CAMPO_INVALIDO campo titulo",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "titulo");
    r = await postFeedback(44, { ...camposValidos, titulo: "a".repeat(121) }, []);
    ok("3 título longo → 400 FEEDBACK_CAMPO_INVALIDO campo titulo",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "titulo");
    r = await postFeedback(44, { ...camposValidos, descricao: "curta" }, []);
    ok("3 descrição curta → 400 FEEDBACK_CAMPO_INVALIDO campo descricao",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "descricao");
    r = await postFeedback(54, { ...camposValidos, titulo: "🐬".repeat(120) }, []);
    ok("3 título com 120 caracteres Unicode é aceito", r.status === 201 && r.body?.ok === true);
    r = await postFeedback(54, { ...camposValidos, tipo: ["bug", "bug"] }, []);
    ok("3 campo multipart repetido → 400 FEEDBACK_CAMPO_INVALIDO campo tipo",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "tipo");
    r = await postFeedback(54, { ...camposValidos, viewport: "1440x" }, []);
    ok("3 viewport inválido → 400 FEEDBACK_CAMPO_INVALIDO campo viewport",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "viewport");
    r = await postFeedback(54, { ...camposValidos, origem: "o".repeat(301) }, []);
    ok("3 origem > 300 → 400 FEEDBACK_CAMPO_INVALIDO campo origem",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "origem");

    // ── 4. 6 imagens → limite ───────────────────────────────────────────
    r = await postFeedback(45, camposValidos, Array.from({ length: 6 }, () => ({ bytes: PNG, mime: "image/png" })));
    ok("4 seis imagens → 400 FEEDBACK_LIMITE_IMAGENS",
      r.status === 400 && r.body?.code === "FEEDBACK_LIMITE_IMAGENS");
    let erroServico = null;
    try {
      service.validarImagens(Array.from({ length: 6 }, () => ({ buffer: PNG, mimetype: "image/png" })));
    } catch (err) { erroServico = err; }
    ok("4 service também recusa 6 imagens com FEEDBACK_LIMITE_IMAGENS",
      erroServico && erroServico.statusCode === 400 && erroServico.code === "FEEDBACK_LIMITE_IMAGENS");

    // ── 5. mime falso / bytes inválidos ─────────────────────────────────
    r = await postFeedback(46, camposValidos, [{ bytes: TEXTO, mime: "image/png" }]);
    ok("5 texto declarado image/png → 400 FEEDBACK_IMAGEM_INVALIDA",
      r.status === 400 && r.body?.code === "FEEDBACK_IMAGEM_INVALIDA");
    r = await postFeedback(46, camposValidos, [{ bytes: GIF, mime: "image/png" }]);
    ok("5 GIF declarado image/png → 400 FEEDBACK_IMAGEM_INVALIDA",
      r.status === 400 && r.body?.code === "FEEDBACK_IMAGEM_INVALIDA");
    r = await postFeedback(46, camposValidos, [{ bytes: JPEG, mime: "image/png" }]);
    ok("5 JPEG declarado image/png → 400 FEEDBACK_IMAGEM_INVALIDA",
      r.status === 400 && r.body?.code === "FEEDBACK_IMAGEM_INVALIDA");
    const pngAssinaturaIncompleta = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x00]);
    r = await postFeedback(46, camposValidos, [{ bytes: pngAssinaturaIncompleta, mime: "image/png" }]);
    ok("5 PNG só com 4 primeiros bytes corretos → 400 FEEDBACK_IMAGEM_INVALIDA",
      r.status === 400 && r.body?.code === "FEEDBACK_IMAGEM_INVALIDA");
    const jpegAssinaturaInvalida = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02]);
    r = await postFeedback(46, camposValidos, [{ bytes: jpegAssinaturaInvalida, mime: "image/jpeg" }]);
    ok("5 JPEG com SOI mas marcador inválido → 400 FEEDBACK_IMAGEM_INVALIDA",
      r.status === 400 && r.body?.code === "FEEDBACK_IMAGEM_INVALIDA");
    const webpChunkInvalido = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBP"), Buffer.from("XXXX")]);
    r = await postFeedback(46, camposValidos, [{ bytes: webpChunkInvalido, mime: "image/webp" }]);
    ok("5 WebP com chunk inicial inválido → 400 FEEDBACK_IMAGEM_INVALIDA",
      r.status === 400 && r.body?.code === "FEEDBACK_IMAGEM_INVALIDA");
    const webpValido = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
    r = await postFeedback(56, camposValidos, [{ bytes: webpValido, mime: "image/webp" }]);
    ok("5 WebP com assinatura completa é aceito", r.status === 201 && r.body?.ok === true);
    ok("5 nenhum envio inválido foi gravado", estado.envios.every((e) => e.usuario_id !== 46));

    // ── 6. tamanhos ─────────────────────────────────────────────────────
    const imagemGrande = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]);
    r = await postFeedback(47, camposValidos, [{ bytes: imagemGrande, mime: "image/png" }]);
    ok("6 imagem > 2 MB → 413 FEEDBACK_IMAGEM_INVALIDA",
      r.status === 413 && r.body?.code === "FEEDBACK_IMAGEM_INVALIDA");
    const imagemQuase2mb = Buffer.concat([PNG, Buffer.alloc(Math.floor(1.7 * 1024 * 1024))]);
    r = await postFeedback(47, camposValidos, Array.from({ length: 5 }, () => ({ bytes: imagemQuase2mb, mime: "image/png" })));
    ok("6 soma > 8 MB (5 × ~1,7 MB) → 413 FEEDBACK_IMAGEM_INVALIDA",
      r.status === 413 && r.body?.code === "FEEDBACK_IMAGEM_INVALIDA");
    ok("6 nenhum envio grande foi gravado", estado.envios.every((e) => e.usuario_id !== 47));

    // ── 7. campo de arquivo com outro nome ──────────────────────────────
    r = await postFeedback(48, camposValidos, [{ bytes: PNG, mime: "image/png", campo: "foto" }]);
    ok("7 campo de arquivo 'foto' → 400 (não 500)",
      r.status === 400 && r.body?.ok === false && r.body?.code === "FEEDBACK_IMAGEM_INVALIDA");

    // ── 8. GET /feedback/meus ───────────────────────────────────────────
    const envioAntigo42 = semearEnvio({
      usuario_id: 42,
      titulo: "Envio antigo do 42",
      criado_em: new Date("2026-01-01T00:00:00.000Z"),
    });
    semearAnexo(envioAntigo42.id, { mime: "image/webp", bytes: WEBP });
    const envio99 = semearEnvio({
      usuario_id: 99,
      titulo: "Envio do outro usuário",
      criado_em: new Date("2026-03-01T00:00:00.000Z"),
    });
    const anexo99 = semearAnexo(envio99.id, { mime: "image/jpeg", bytes: JPEG });

    const inicioLista = sqls.length;
    const meus = await getJson(42, "/feedback/meus");
    const sqlsLista = sqls.slice(inicioLista);
    ok("8 GET /meus responde 200 com total/limit/offset/itens",
      meus.status === 200 && meus.body?.ok === true && meus.body.total === 2 &&
      meus.body.limit === 20 && meus.body.offset === 0 && Array.isArray(meus.body.itens) && meus.body.itens.length === 2);
    ok("8 listagem filtra pelo usuário do token (não traz envio de outro)",
      meus.body.itens.every((item) => item.id !== envio99.id && item.titulo !== "Envio do outro usuário") &&
      meus.body.itens[0].id !== envio99.id);
    const itemCriado = meus.body.itens.find((item) => item.id === envio42.id);
    ok("8 item tem o formato do contrato e anexos sem bytes",
      itemCriado && itemCriado.tipo === "bug" && itemCriado.status === "novo" &&
      itemCriado.descricao === DESCRICAO_UNICA && itemCriado.origem === ORIGEM_UNICA &&
      itemCriado.nota_admin === null && "criado_em" in itemCriado && "atualizado_em" in itemCriado &&
      itemCriado.user_agent === undefined && itemCriado.viewport === undefined &&
      Array.isArray(itemCriado.anexos) && itemCriado.anexos.length === 2 &&
      Object.keys(itemCriado.anexos[0]).sort().join(",") === "id,mime,tamanho" &&
      itemCriado.anexos[0].mime === "image/png" && itemCriado.anexos[0].tamanho === PNG.length);
    const selectsLista = sqlsLista.filter((s) => /^SELECT/i.test(s.sql));
    ok("8 nenhum SQL de listagem contém bytes",
      selectsLista.length > 0 && selectsLista.every((s) => !/\bbytes\b/i.test(s.sql)));
    const meusPag = await getJson(42, "/feedback/meus?limit=1&offset=0");
    ok("8 paginação aplica limit/offset",
      meusPag.status === 200 && meusPag.body.limit === 1 && meusPag.body.offset === 0 &&
      meusPag.body.itens.length === 1 && meusPag.body.total === 2);
    const meusPag2 = await getJson(42, "/feedback/meus?limit=1&offset=1");
    ok("8 offset muda a página",
      meusPag2.status === 200 && meusPag2.body.itens.length === 1 && meusPag2.body.itens[0].id !== meusPag.body.itens[0].id);
    r = await getJson(42, "/feedback/meus?limit=51");
    ok("8 limit=51 → 400 FEEDBACK_CAMPO_INVALIDO campo limit",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "limit");
    r = await getJson(42, "/feedback/meus?offset=100001");
    ok("8 offset fora do intervalo → 400 campo offset",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "offset");

    // ── 9, 10, 11. anexos ───────────────────────────────────────────────
    const anexo42 = anexos42[0];
    const rawOutro = await getRaw(42, `/feedback/anexos/${anexo99.id}`);
    const rawInexistente = await getRaw(42, "/feedback/anexos/999999");
    const rawIdInvalido = await getRaw(42, "/feedback/anexos/abc");
    ok("9 anexo de outro usuário → 404", rawOutro.status === 404);
    ok("9 corpo idêntico para anexo de outro e inexistente",
      rawOutro.texto === rawInexistente.texto &&
      rawOutro.texto === '{"ok":false,"erro":"Anexo não encontrado.","code":"FEEDBACK_NAO_ENCONTRADO"}');
    ok("9 id abc → 404 com o mesmo corpo",
      rawIdInvalido.status === 404 && rawIdInvalido.texto === rawOutro.texto);

    const respostaDono = await fetch(`${base}/feedback/anexos/${anexo42.id}`, { headers: authDe(42) });
    const bytesDono = Buffer.from(await respostaDono.arrayBuffer());
    ok("10 dono lê o próprio anexo → 200 com headers do contrato",
      respostaDono.status === 200 &&
      respostaDono.headers.get("content-type") === "image/png" &&
      respostaDono.headers.get("x-content-type-options") === "nosniff" &&
      respostaDono.headers.get("cache-control") === "private, max-age=300" &&
      respostaDono.headers.get("content-length") === String(PNG.length) &&
      respostaDono.headers.get("content-disposition") === `inline; filename="feedback-${anexo42.id}.png"` &&
      respostaDono.headers.get("content-security-policy") === "default-src 'none'; sandbox");
    ok("10 bytes devolvidos iguais aos gravados", bytesDono.equals(PNG));

    const respostaAdmin = await fetch(`${base}/feedback/anexos/${anexo99.id}`, { headers: authDe(7) });
    const bytesAdmin = Buffer.from(await respostaAdmin.arrayBuffer());
    ok("11 admin lê anexo de outro → 200 com bytes e mime",
      respostaAdmin.status === 200 && bytesAdmin.equals(JPEG) &&
      respostaAdmin.headers.get("content-type") === "image/jpeg" &&
      respostaAdmin.headers.get("content-disposition") === `inline; filename="feedback-${anexo99.id}.jpg"`);

    const anexoSvg = semearAnexo(envioAntigo42.id, { mime: "image/svg+xml", bytes: Buffer.from("<svg/>") });
    const rawSvg = await getRaw(42, `/feedback/anexos/${anexoSvg.id}`);
    ok("11 mime fora dos 3 permitidos → 404", rawSvg.status === 404 && rawSvg.texto === rawOutro.texto);

    // ── 12. admin: GET/PATCH ────────────────────────────────────────────
    const forbidden = { ok: false, erro: "Acesso restrito a administradores." };
    r = await getJson(42, "/feedback");
    ok("12 não-admin em GET /feedback → 403", r.status === 403);
    okIgual(r.body, forbidden, "12 corpo do 403 é o do requireAdmin");
    r = await patchJson(42, "/feedback/1", { status: "resolvido" });
    ok("12 não-admin em PATCH /feedback/1 → 403", r.status === 403 && JSON.stringify(r.body) === JSON.stringify(forbidden));

    r = await patchJson(7, `/feedback/${envio42.id}`, { status: "em_analise", nota_admin: `  ${NOTA_UNICA}  ` });
    ok("12 admin PATCH válido → 200 com envio atualizado",
      r.status === 200 && r.body?.ok === true && r.body?.envio?.id === envio42.id &&
      r.body.envio.status === "em_analise" && r.body.envio.nota_admin === NOTA_UNICA);
    okIgual(r.body.envio.autor, { id: 42, nome: "Ana Autora", email: "ana@example.com" },
      "12 envio admin traz autor {id,nome,email}");
    ok("12 envio admin traz user_agent, viewport e anexos",
      r.body.envio.user_agent === UA_UNICO && r.body.envio.viewport === "1440x900" &&
      Array.isArray(r.body.envio.anexos) && r.body.envio.anexos.length === 2 &&
      !("bytes" in r.body.envio.anexos[0]));

    r = await patchJson(7, `/feedback/${envio42.id}`, { nota_admin: null });
    ok("12 PATCH só nota_admin=null funciona e preserva status",
      r.status === 200 && r.body.envio.nota_admin === null && r.body.envio.status === "em_analise");
    r = await patchJson(7, `/feedback/${envio42.id}`, { nota_admin: "n".repeat(2000) });
    ok("12 nota_admin com 2000 caracteres é aceita", r.status === 200 && r.body.envio.nota_admin.length === 2000);
    r = await patchJson(7, `/feedback/${envio42.id}`, { nota_admin: "   " });
    ok("12 nota_admin só com espaços vira null", r.status === 200 && r.body.envio.nota_admin === null);
    r = await patchJson(7, `/feedback/${envio42.id}`, { status: "resolvido" });
    ok("12 PATCH só status funciona", r.status === 200 && r.body.envio.status === "resolvido");

    r = await patchJson(7, `/feedback/${envio42.id}`, { status: "feito" });
    ok("12 status inválido → 400 FEEDBACK_CAMPO_INVALIDO campo status",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "status");
    r = await patchJson(7, `/feedback/${envio42.id}`, { nota_admin: "x".repeat(2001) });
    ok("12 nota_admin > 2000 → 400 FEEDBACK_CAMPO_INVALIDO campo nota_admin",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "nota_admin");
    r = await patchJson(7, `/feedback/${envio42.id}`, {});
    ok("12 PATCH vazio → 400 FEEDBACK_CAMPO_INVALIDO", r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO");
    r = await patchJson(7, `/feedback/${envio42.id}`, { titulo: "não pode mudar" });
    ok("12 PATCH só com chave desconhecida → 400", r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO");
    r = await patchJson(7, "/feedback/999999", { status: "resolvido" });
    ok("12 PATCH id inexistente → 404 FEEDBACK_NAO_ENCONTRADO",
      r.status === 404 && r.body?.code === "FEEDBACK_NAO_ENCONTRADO");
    r = await patchJson(7, "/feedback/abc", { status: "resolvido" });
    ok("12 PATCH id inválido → 404 FEEDBACK_NAO_ENCONTRADO",
      r.status === 404 && r.body?.code === "FEEDBACK_NAO_ENCONTRADO");

    // ── 13. GET /feedback admin + filtros ───────────────────────────────
    const envioBusca = semearEnvio({
      usuario_id: 42,
      titulo: `Erro ${BUSCA_UNICA} no painel`,
      descricao: "Descrição com literal para busca",
      criado_em: new Date("2026-02-01T00:00:00.000Z"),
    });
    const envioParecido = semearEnvio({
      usuario_id: 42,
      titulo: "Erro 50ZZZx no painel",
      descricao: "Não deve casar com a busca escapada",
      criado_em: new Date("2026-02-02T00:00:00.000Z"),
    });
    const envioSemAutor = semearEnvio({
      usuario_id: null,
      titulo: "Envio de usuário apagado",
      criado_em: new Date("2026-02-03T00:00:00.000Z"),
    });

    const inicioBusca = sqls.length;
    r = await getJson(7, `/feedback?q=${encodeURIComponent(BUSCA_UNICA)}`);
    const sqlsBusca = sqls.slice(inicioBusca);
    const registroLike = sqlsBusca.find((s) => /ILIKE/i.test(s.sql));
    ok("13 q=50%_x escapa % e _ no parâmetro",
      r.status === 200 && registroLike && registroLike.params.includes("%50\\%\\_x%"));
    ok("13 SQL de busca usa ESCAPE '\\' e placeholders",
      registroLike && registroLike.sql.includes("ESCAPE '\\'") && registroLike.sql.includes("ILIKE $1") &&
      !registroLike.sql.includes("50"));
    ok("13 busca encontra só o literal escapado",
      Array.isArray(r.body.itens) && r.body.itens.some((i) => i.id === envioBusca.id) &&
      !r.body.itens.some((i) => i.id === envioParecido.id));
    ok("13 item admin traz user_agent, viewport e autor",
      r.body.itens.every((i) => "user_agent" in i && "viewport" in i && "autor" in i) &&
      r.body.itens.find((i) => i.id === envioBusca.id).autor.id === 42);

    r = await getJson(7, "/feedback?limit=50");
    const itemSemAutor = r.body?.itens?.find((i) => i.id === envioSemAutor.id);
    ok("13 autor é null quando o usuário foi apagado", r.status === 200 && itemSemAutor && itemSemAutor.autor === null);

    r = await getJson(7, "/feedback?status=invalido");
    ok("13 filtro status inválido → 400 FEEDBACK_CAMPO_INVALIDO campo status",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "status");
    r = await getJson(7, "/feedback?tipo=invalido");
    ok("13 filtro tipo inválido → 400 FEEDBACK_TIPO_INVALIDO",
      r.status === 400 && r.body?.code === "FEEDBACK_TIPO_INVALIDO");
    r = await getJson(7, `/feedback?q=${"x".repeat(101)}`);
    ok("13 q > 100 → 400 FEEDBACK_CAMPO_INVALIDO campo q",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "q");
    r = await getJson(7, "/feedback?limit=51");
    ok("13 limit=51 no admin → 400 campo limit",
      r.status === 400 && r.body?.code === "FEEDBACK_CAMPO_INVALIDO" && r.body?.campo === "limit");
    r = await getJson(7, "/feedback?status=em_analise&tipo=bug&limit=10&offset=0");
    ok("13 filtros válidos combinados respondem 200",
      r.status === 200 && r.body.ok === true && r.body.itens.every((i) => i.status === "em_analise" || i.id !== undefined));

    // ── 14. rate limit ──────────────────────────────────────────────────
    let ultimo = null;
    for (let i = 0; i < 10; i += 1) {
      ultimo = await postFeedback(77, { tipo: "nao-existe", titulo: "x", descricao: "x" }, []);
      assert.strictEqual(ultimo.status, 400, "chamadas 1..10 devem ser validadas (400)");
    }
    r = await postFeedback(77, { tipo: "nao-existe", titulo: "x", descricao: "x" }, []);
    ok("14 11º POST na hora → 429 FEEDBACK_LIMITE_ENVIOS",
      r.status === 429 && r.body?.ok === false && r.body?.code === "FEEDBACK_LIMITE_ENVIOS");
    ok("14 429 informa Retry-After > 0", Number(r.headers.get("retry-after")) > 0);

    // ── 15. sem token → 401 em todas as rotas ───────────────────────────
    const semTokenPost = await fetch(`${base}/feedback`, {
      method: "POST",
      body: montarForm(camposValidos, []),
    });
    const semTokenGetMeus = await fetch(`${base}/feedback/meus`);
    const semTokenAnexo = await fetch(`${base}/feedback/anexos/1`);
    const semTokenAdminGet = await fetch(`${base}/feedback`);
    const semTokenPatch = await fetch(`${base}/feedback/1`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "resolvido" }),
    });
    ok("15 POST /feedback sem token → 401", semTokenPost.status === 401);
    ok("15 GET /feedback/meus sem token → 401", semTokenGetMeus.status === 401);
    ok("15 GET /feedback/anexos/:id sem token → 401", semTokenAnexo.status === 401);
    ok("15 GET /feedback sem token → 401", semTokenAdminGet.status === 401);
    ok("15 PATCH /feedback/:id sem token → 401", semTokenPatch.status === 401);

    // ── 16. ensureSchema com db injetado ────────────────────────────────
    const ddlCapturado = [];
    const dbInjetado = {
      async query(sql, params) {
        ddlCapturado.push({ sql: String(sql), params });
        return { rows: [] };
      },
    };
    await service.ensureSchema(dbInjetado);
    const ddl = ddlCapturado[0]?.sql || "";
    ok("16 ensureSchema injetado executa o DDL uma vez",
      ddlCapturado.length === 1 && ddl.includes("feedback_envios") && ddl.includes("feedback_anexos"));
    ok("16 DDL tem ON DELETE CASCADE e usuario_id ON DELETE SET NULL",
      ddl.includes("ON DELETE CASCADE") && ddl.includes("REFERENCES users(id) ON DELETE SET NULL"));

    // ── 17. SQL sempre parametrizado ────────────────────────────────────
    const valoresSensiveis = [
      TITULO_UNICO, DESCRICAO_UNICA, ORIGEM_UNICA, UA_UNICO, NOTA_UNICA, BUSCA_UNICA,
      "50ZZZx", "Envio antigo do 42", "50%_x no painel", "em_analise", "resolvido",
    ];
    const sqlsSemDdl = sqls.filter((s) => !/^(CREATE TABLE|CREATE INDEX)/i.test(s.sql));
    const literalEncontrado = [];
    for (const registro of sqlsSemDdl) {
      for (const valor of valoresSensiveis) {
        if (registro.sql.includes(valor)) literalEncontrado.push({ valor, sql: registro.sql });
      }
    }
    ok("17 nenhum valor do teste aparece literal no SQL", literalEncontrado.length === 0);
    const crudSqls = sqlsSemDdl.filter((s) => /^(SELECT|INSERT|UPDATE)/i.test(s.sql));
    const crudComValores = crudSqls.filter((s) => s.params.length > 0);
    ok("17 todo SELECT/INSERT/UPDATE usou placeholders para os valores",
      crudComValores.length > 0 &&
      crudSqls.every((s) => Array.isArray(s.params)) &&
      crudComValores.every((s) => /\$\d+/.test(s.sql)) &&
      crudSqls.filter((s) => /\$\d+/.test(s.sql)).every((s) => s.params.length > 0));

    // ── 18. ids/inteiros fora do int4 (1..2147483647) ───────────────────
    const ID_ENORME = 99999999999;
    const inicioAnexoEnorme = sqls.length;
    const rawAnexoEnorme = await getRaw(42, `/feedback/anexos/${ID_ENORME}`);
    const sqlsAnexoEnorme = sqls.slice(inicioAnexoEnorme);
    ok("18 GET anexo com id > int4 → 404 idêntico ao anexo inexistente",
      rawAnexoEnorme.status === 404 && rawAnexoEnorme.texto === rawInexistente.texto);
    ok("18 GET anexo com id > int4 não executa SQL com esse id",
      sqlsAnexoEnorme.every((s) => !(s.params || []).some((p) => Number(p) === ID_ENORME)) &&
      sqlsAnexoEnorme.every((s) => !/feedback_anexos|feedback_envios/i.test(s.sql)));

    const inicioPatchEnorme = sqls.length;
    const patchEnorme = await patchJson(7, `/feedback/${ID_ENORME}`, { status: "resolvido" });
    const sqlsPatchEnorme = sqls.slice(inicioPatchEnorme);
    const patchInexistente = await patchJson(7, "/feedback/999999", { status: "resolvido" });
    ok("18 PATCH admin com id > int4 → 404 FEEDBACK_NAO_ENCONTRADO",
      patchEnorme.status === 404 && patchEnorme.body?.ok === false &&
      patchEnorme.body?.code === "FEEDBACK_NAO_ENCONTRADO");
    ok("18 PATCH admin com id > int4 tem o mesmo corpo do id inexistente",
      JSON.stringify(patchEnorme.body) === JSON.stringify(patchInexistente.body));
    ok("18 PATCH admin com id > int4 não executa SQL com esse id",
      sqlsPatchEnorme.every((s) => !(s.params || []).some((p) => Number(p) === ID_ENORME)) &&
      sqlsPatchEnorme.every((s) => !/feedback_anexos|feedback_envios/i.test(s.sql)));

    const inicioListarEnorme = sqls.length;
    let erroListarEnorme = null;
    try {
      await service.listarMeus(ID_ENORME, {});
    } catch (err) { erroListarEnorme = err; }
    ok("18 listarMeus com usuario_id > int4 não executa SQL com esse id",
      Boolean(erroListarEnorme) &&
      sqls.slice(inicioListarEnorme).every((s) => !(s.params || []).some((p) => Number(p) === ID_ENORME)));

    const inicioCriarEnorme = sqls.length;
    let erroCriarEnorme = null;
    try {
      await service.criarEnvio({ usuarioId: ID_ENORME, campos: camposValidos, arquivos: [], userAgent: null });
    } catch (err) { erroCriarEnorme = err; }
    ok("18 criarEnvio com usuario_id > int4 não executa SQL com esse id",
      Boolean(erroCriarEnorme) &&
      sqls.slice(inicioCriarEnorme).every((s) => !(s.params || []).some((p) => Number(p) === ID_ENORME)));

    const inicioAnexoUsuarioEnorme = sqls.length;
    let erroAnexoUsuarioEnorme = null;
    try {
      await service.obterAnexo(anexo42.id, { id: ID_ENORME, role: "user" });
    } catch (err) { erroAnexoUsuarioEnorme = err; }
    ok("18 obterAnexo com usuario_id > int4 não executa SQL com esse id",
      erroAnexoUsuarioEnorme && erroAnexoUsuarioEnorme.statusCode === 404 &&
      sqls.slice(inicioAnexoUsuarioEnorme).every((s) => !(s.params || []).some((p) => Number(p) === ID_ENORME)));

    const inicioPaginacaoEnorme = sqls.length;
    let erroPaginacaoEnorme = null;
    try {
      await service.listarMeus(42, { limit: "99999999999999999999", offset: "0" });
    } catch (err) { erroPaginacaoEnorme = err; }
    ok("18 limit fora do int4/safe integer → 400 sem SQL de listagem",
      erroPaginacaoEnorme && erroPaginacaoEnorme.statusCode === 400 &&
      erroPaginacaoEnorme.code === "FEEDBACK_CAMPO_INVALIDO" &&
      sqls.slice(inicioPaginacaoEnorme).every((s) => !/feedback_envios|feedback_anexos/i.test(s.sql)));

    console.log(`✓ feedback: ${verificacoes} verificações passaram.`);
  } finally {
    pool.query = originalQuery;
    pool.connect = originalConnect;
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
