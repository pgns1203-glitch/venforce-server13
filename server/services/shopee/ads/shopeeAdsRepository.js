// Persistência do Ads diário da Shopee. SEMPRE filtrado por cliente_conta_id e
// pela loja que a Conta representa AGORA: dia lido de outra loja (ou de loja
// desconhecida) fica gravado, mas não é servido.
const { ensureShopeeAdsDiarioSchema } = require("../../schema/schemaEnsure");

async function garantirSchema(db) {
  await ensureShopeeAdsDiarioSchema(db);
}

async function lerDias(db, { clienteContaId, de, ate }) {
  const r = await db.query(
    `SELECT to_char(data, 'YYYY-MM-DD') AS data, investimento::float8 AS investimento, coletado_em
       FROM shopee_ads_diario
      WHERE cliente_conta_id = $1 AND data BETWEEN $2::date AND $3::date
        AND shop_id = (SELECT external_account_id FROM cliente_contas WHERE id = $1)
      ORDER BY data`,
    [clienteContaId, de, ate]
  );
  return r.rows.map((x) => ({ data: x.data, investimento: Number(x.investimento), coletadoEm: new Date(x.coletado_em).toISOString() }));
}

// UPSERT idempotente por (Conta, dia): repetir a gravação não duplica nada.
// `shopId`: a loja do token usado na consulta.
async function gravarDias(db, { clienteContaId, shopId, linhas, em = new Date().toISOString() }) {
  if (!linhas.length) return 0;
  if (!shopId) throw new TypeError("shopId obrigatório");
  const r = await db.query(
    `INSERT INTO shopee_ads_diario (cliente_conta_id, data, investimento, gmv_ads, pedidos_ads, cliques, impressoes, coletado_em, atualizado_em, shop_id)
     SELECT $1, (x->>'data')::date, (x->>'investimento')::numeric, (x->>'gmvAds')::numeric,
            (x->>'pedidosAds')::int, (x->>'cliques')::int, (x->>'impressoes')::int, $3::timestamptz, $3::timestamptz, $4
       FROM jsonb_array_elements($2::jsonb) x
     ON CONFLICT (cliente_conta_id, data) DO UPDATE
        SET investimento = EXCLUDED.investimento, gmv_ads = EXCLUDED.gmv_ads, pedidos_ads = EXCLUDED.pedidos_ads,
            cliques = EXCLUDED.cliques, impressoes = EXCLUDED.impressoes,
            coletado_em = $3::timestamptz, atualizado_em = $3::timestamptz, shop_id = EXCLUDED.shop_id`,
    [clienteContaId, JSON.stringify(linhas), em, String(shopId)]
  );
  return r.rowCount;
}

async function lerColeta(db, { clienteContaId, competencia }) {
  const r = await db.query(
    `SELECT status, codigo, dias_devolvidos, tentado_em, sucesso_em
       FROM shopee_ads_coletas WHERE cliente_conta_id = $1 AND competencia = $2`,
    [clienteContaId, competencia]
  );
  const c = r.rows[0];
  return c ? { status: c.status, codigo: c.codigo, diasDevolvidos: c.dias_devolvidos, tentadoEm: new Date(c.tentado_em).toISOString(), sucessoEm: c.sucesso_em ? new Date(c.sucesso_em).toISOString() : null } : null;
}

async function gravarColeta(db, { clienteContaId, competencia, status, codigo = null, diasDevolvidos = null, em = new Date().toISOString() }) {
  await db.query(
    `INSERT INTO shopee_ads_coletas (cliente_conta_id, competencia, status, codigo, dias_devolvidos, tentado_em, sucesso_em)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz, CASE WHEN $3 = 'ok' THEN $6::timestamptz END)
     ON CONFLICT (cliente_conta_id, competencia) DO UPDATE
        SET status = EXCLUDED.status, codigo = EXCLUDED.codigo, dias_devolvidos = EXCLUDED.dias_devolvidos,
            tentado_em = EXCLUDED.tentado_em, sucesso_em = CASE WHEN EXCLUDED.status = 'ok' THEN EXCLUDED.tentado_em ELSE shopee_ads_coletas.sucesso_em END`,
    [clienteContaId, competencia, status, codigo, diasDevolvidos, em]
  );
}

module.exports = { garantirSchema, lerDias, gravarDias, lerColeta, gravarColeta };
