// Repositório em memória com o MESMO contrato de
// services/shopee/fechamento/fechamentoShopeeApiRepository.js, para os testes
// unitários do serviço. O SQL real é coberto por
// tests/shopeeFechamentoApiPersistencia.postgres.cjs (PostgreSQL local).
const crypto = require("crypto");

function repoShopeeFechamentoMemoria({ entregas = null } = {}) {
  const extracoes = [];
  const calculos = [];
  const sha = (o) => crypto.createHash("sha256").update(JSON.stringify(o)).digest("hex");
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const meta = (e) => {
    const { snapshot, ...m } = e;
    return { ...m };
  };
  return {
    extracoes,
    calculos,
    async ultimaExtracao(_db, { clienteContaId, competencia }) {
      const l = extracoes.filter((e) => e.clienteContaId === clienteContaId && e.competencia === competencia);
      return l.length ? meta(l[l.length - 1]) : null;
    },
    async gravarExtracao(_db, { clienteContaId, competencia, app, shopId, snapshot }) {
      const e = {
        id: extracoes.length + 1, clienteContaId, competencia, app, shopId: shopId || null,
        extraidoEm: snapshot.extraidoEm || null, integral: true,
        pedidosTotal: (snapshot.pedidos || []).length, pedidosComFinanceiro: (snapshot.pedidos || []).filter((p) => p.escrow).length,
        sha256: sha(snapshot), snapshot: clone(snapshot),
      };
      extracoes.push(e);
      return meta(e);
    },
    async lerExtracao(_db, { id, clienteContaId, competencia }) {
      const e = extracoes.find((x) => x.id === id && x.clienteContaId === clienteContaId && x.competencia === competencia);
      return e ? { meta: meta(e), snapshot: clone(e.snapshot) } : null;
    },
    async gravarCalculo(_db, c) {
      const custosSha256 = c.costRows ? sha(c.costRows) : null;
      const igual = calculos.find((x) => x.extracaoId === c.extracaoId && x.resultadoSha256 === c.resultadoSha256 && x.versaoCalculo === c.versaoCalculo && x.custosSha256 === custosSha256);
      if (igual) return { id: igual.id, criadoEm: igual.criadoEm, reaproveitado: true };
      const row = { ...clone({ ...c, costRows: c.costRows || null }), custosSha256, id: calculos.length + 1, criadoEm: new Date(Date.UTC(2026, 11, 1) + calculos.length * 60000).toISOString() };
      calculos.push(row);
      return { id: row.id, criadoEm: row.criadoEm };
    },
    async lerCalculo(_db, { id, clienteContaId }) {
      const c = calculos.find((x) => x.id === id && x.clienteContaId === clienteContaId);
      return c ? clone(c) : null;
    },
    async listarCalculos(_db, { clienteContaId, competencia }) {
      return calculos
        .filter((c) => c.clienteContaId === clienteContaId && c.competencia === competencia)
        .map((c) => ({
          id: c.id, extracaoId: c.extracaoId, versaoCalculo: c.versaoCalculo, base: c.base || null, custosSha256: c.custosSha256,
          ajustes: clone(c.ajustes || {}), resumo: clone(c.resumo || {}), resultadoSha256: c.resultadoSha256,
          criadoPor: c.criadoPor != null ? { id: c.criadoPor, nome: `Usuário ${c.criadoPor}` } : null, criadoEm: c.criadoEm,
          extracao: { id: c.extracaoId, extraidoEm: null, pedidosTotal: null, integral: true },
        }));
    },
    // Lê as entregas do próprio teste (mesma regra do SQL: a mais recente).
    async entregaDaCompetencia(_db, { clienteContaId, periodo }) {
      const lista = (typeof entregas === "function" ? entregas() : entregas || []).filter((e) => e.cliente_conta_id === clienteContaId && e.periodo === periodo);
      const e = lista[lista.length - 1];
      if (!e) return null;
      const md = (e.payload_json && e.payload_json.metadados) || {};
      const calculoId = md.shopeeApi && md.shopeeApi.calculoId ? Number(md.shopeeApi.calculoId) : null;
      return {
        id: e.id, status: e.status, publicado: !!e.publicado, temToken: !!e.token_publico, criadoEm: null, atualizadoEm: null,
        criadoPor: null, calculoId, legado: !(md.fonteVendas === "api-shopee" && calculoId),
      };
    },
  };
}

module.exports = { repoShopeeFechamentoMemoria };
