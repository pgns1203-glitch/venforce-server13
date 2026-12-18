// server/utils/vinculoFechamento.js
//
// IDENTIDADE de um fechamento salvo (entregas_cliente, tipo fechamento_mensal):
// a que conta e marketplace ele pertence. Regra ÚNICA, usada pela leitura do
// Financeiro (financeiroVisaoService) e pela Biblioteca — as duas telas nunca
// podem discordar sobre de quem é um documento.
//
// Auditoria de 17/12/2026: entregas legadas (sem `cliente_conta_id`) eram
// oferecidas a QUALQUER conta do cliente e a escolha entre elas era por
// publicado > mais recente > maior id, sem olhar o marketplace. Resultado: a
// conta Mercado Livre exibia o fechamento Shopee do mesmo mês (e vice-versa),
// e duas contas Shopee do mesmo cliente exibiam o mesmo documento.
//
// Regras (nenhuma usa publicação, data ou id para decidir IDENTIDADE):
//
//   conta         → a entrega registra esta conta E o marketplace do documento
//                   é o da conta (ou o documento não declara marketplace).
//   incompativel  → a entrega registra uma conta, mas o documento é de OUTRO
//                   marketplace (ex.: fechamento Shopee gravado na conta ML).
//                   Nunca é exibido como resultado da conta.
//   legado_associado → entrega sem conta que só pode ser de UMA conta: o
//                   documento declara o marketplace, a competência é
//                   reconhecida, o cliente tem exatamente UMA conta (ativa ou
//                   não) daquele marketplace e é o ÚNICO legado daquele
//                   marketplace na competência.
//   sem_vinculo   → entrega sem conta que não cumpre tudo acima. Não é
//                   atribuída a ninguém; fica consultável na Biblioteca.
//
// Nada aqui escreve: é classificação de leitura sobre o que está gravado.

const { normalizarCompetencia } = require("./competenciaCanonica");

const ALIAS_MARKETPLACE = new Map([
  ["meli", "meli"],
  ["ml", "meli"],
  ["mercadolivre", "meli"],
  ["mercado_livre", "meli"],
  ["mercado livre", "meli"],
  ["shopee", "shopee"],
  ["tiktok", "tiktok"],
  ["tiktok_shop", "tiktok"],
]);

function normalizarMarketplace(valor) {
  const texto = String(valor ?? "").trim().toLowerCase();
  if (!texto) return null;
  return ALIAS_MARKETPLACE.get(texto) || texto;
}

// O marketplace que o DOCUMENTO declara (nunca o da conta a que foi ligado).
function marketplaceDoPayload(payload) {
  if (!payload || typeof payload !== "object") return null;
  return normalizarMarketplace(payload.marketplace)
    || normalizarMarketplace(payload.metadados && payload.metadados.marketplace)
    || normalizarMarketplace(payload.summary && payload.summary.marketplace)
    || null;
}

// Marketplace do documento a partir de uma linha: aceita a linha crua
// (payload_json) ou já com a coluna calculada (marketplace_payload).
function marketplaceDaEntrega(e) {
  if (!e) return null;
  if (e.marketplace_payload !== undefined) return normalizarMarketplace(e.marketplace_payload);
  if (e.marketplaceDocumento !== undefined) return normalizarMarketplace(e.marketplaceDocumento);
  return marketplaceDoPayload(e.payload_json);
}

const contaIdDe = (e) => (e?.cliente_conta_id ?? e?.clienteContaId ?? null);

/**
 * Classifica cada entrega do cliente.
 * @param {object} p
 * @param {Array} p.entregas  linhas de entregas_cliente do cliente (todas as
 *                            legadas do cliente precisam estar aqui para a
 *                            unicidade ser avaliada)
 * @param {Array} p.contas    TODAS as contas do cliente: [{ id, marketplace }]
 * @returns {Map<number|string, object>} id da entrega → vínculo
 */
function classificarVinculos({ entregas = [], contas = [] } = {}) {
  const mkDaConta = new Map((contas || []).map((c) => [String(c.id), normalizarMarketplace(c.marketplace)]));
  const contasPorMk = new Map();
  for (const c of contas || []) {
    const mk = normalizarMarketplace(c.marketplace);
    if (!mk) continue;
    if (!contasPorMk.has(mk)) contasPorMk.set(mk, []);
    contasPorMk.get(mk).push(c.id);
  }

  // Legados por marketplace+competência, para saber se o documento é o ÚNICO.
  const legadosPorChave = new Map();
  for (const e of entregas || []) {
    if (contaIdDe(e) != null) continue;
    const mk = marketplaceDaEntrega(e);
    const comp = normalizarCompetencia(e.periodo);
    if (!mk || !comp) continue;
    const k = `${mk}|${comp}`;
    legadosPorChave.set(k, (legadosPorChave.get(k) || 0) + 1);
  }

  const out = new Map();
  for (const e of entregas || []) {
    const contaId = contaIdDe(e);
    const mkDoc = marketplaceDaEntrega(e);
    const competencia = normalizarCompetencia(e.periodo);

    if (contaId != null) {
      const mkConta = mkDaConta.get(String(contaId)) ?? null;
      if (mkDoc && mkConta && mkDoc !== mkConta) {
        out.set(e.id, {
          tipo: "incompativel",
          contaId: Number(contaId),
          marketplaceDocumento: mkDoc,
          marketplaceConta: mkConta,
          competencia,
          motivo: `Documento ${mkDoc} gravado numa conta ${mkConta}.`,
        });
      } else {
        out.set(e.id, { tipo: "conta", contaId: Number(contaId), marketplaceDocumento: mkDoc, marketplaceConta: mkConta, competencia });
      }
      continue;
    }

    let motivo = null;
    let contaAssociada = null;
    if (!mkDoc) motivo = "O documento não registra o marketplace.";
    else if (!competencia) motivo = "A competência gravada não é reconhecível.";
    else {
      const candidatas = contasPorMk.get(mkDoc) || [];
      const legados = legadosPorChave.get(`${mkDoc}|${competencia}`) || 0;
      if (candidatas.length === 0) motivo = `O cliente não tem conta ${mkDoc}.`;
      else if (candidatas.length > 1) motivo = `O cliente tem ${candidatas.length} contas ${mkDoc}; o documento não diz de qual é.`;
      else if (legados > 1) motivo = `Há ${legados} fechamentos ${mkDoc} sem conta nesta competência.`;
      else contaAssociada = Number(candidatas[0]);
    }
    out.set(
      e.id,
      contaAssociada != null
        ? { tipo: "legado_associado", contaId: contaAssociada, marketplaceDocumento: mkDoc, marketplaceConta: mkDoc, competencia }
        : { tipo: "sem_vinculo", contaId: null, marketplaceDocumento: mkDoc, marketplaceConta: null, competencia, motivo }
    );
  }
  return out;
}

// Fechamentos que podem ser exibidos como sendo DESTA conta: os dela e, na falta
// deles, o legado que só pode ser dela. Legado ambíguo e documento de outro
// marketplace ficam de fora.
function fechamentosDaConta({ entregas = [], contas = [], conta } = {}) {
  const todas = contas.some((c) => Number(c.id) === Number(conta.id)) ? contas : [...contas, { id: conta.id, marketplace: conta.marketplace }];
  const v = classificarVinculos({ entregas, contas: todas });
  const desta = (e, tipo) => v.get(e.id)?.tipo === tipo && Number(v.get(e.id).contaId) === Number(conta.id);
  const proprias = entregas.filter((e) => desta(e, "conta"));
  return proprias.length ? proprias : entregas.filter((e) => desta(e, "legado_associado"));
}

module.exports = {
  fechamentosDaConta,
  normalizarMarketplace,
  marketplaceDoPayload,
  marketplaceDaEntrega,
  classificarVinculos,
};
