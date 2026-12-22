// Serviço de desempenho por período (ADENDO 5 §C). Sem rede externa e sem
// banco: mlFetch/resolver/relógio são falsos e os tokens/mensagens abaixo são
// inventados para provar que não vazam.
// Rodar: cd server && node tests/cuponsMlDesempenho.test.js
const assert = require("assert");
const {
  createCuponsMlDesempenho,
  cuponsMlDesempenho,
  validarPeriodo,
  AVISO_PARCIAL,
  AVISO_DEVOLUCAO,
} = require("../services/cupons/cuponsMlDesempenho");
const { CuponsError, ERROS } = require("../services/cupons/cuponsModelo");

const carregados = Object.keys(require.cache)
  .filter((chave) => /mlClient\.js$|clienteContaService\.js$|config[\\/]database\.js$/.test(chave));
assert.deepStrictEqual(carregados, [], "serviço carrega sem mlClient/clienteContaService/database");

const CONTA = Object.freeze({
  id: 11,
  clienteId: 7,
  clienteSlug: "cliente-teste",
  marketplace: "meli",
  externalAccountId: "123",
});
const CONTA_SHOPEE = Object.freeze({
  id: 12,
  clienteId: 7,
  clienteSlug: "cliente-teste",
  marketplace: "shopee",
  externalAccountId: "999",
});
const TOKEN_FALSO = "ACCESS-TOKEN-FALSO-desempenho-1234567890";
const MARCADOR = "CORPO-CRU-DO-ML-NAO-PODE-VAZAR-987654";
const AGORA = Date.UTC(2026, 11, 22, 15, 0, 0); // 22/12/2026 12:00 BRT
const PERIODO = Object.freeze({ de: "2026-12-01", ate: "2026-12-07" });

const ok = (rotulo) => console.log(`  ✓ ${rotulo}`);

function esperadoPath(seller, de, ate, offset) {
  return `/orders/search?seller=${seller}`
    + `&order.date_created.from=${de}T00:00:00.000-03:00`
    + `&order.date_created.to=${ate}T23:59:59.999-03:00`
    + `&sort=date_asc&limit=50&offset=${offset}`;
}

function pagina(results, total) {
  return {
    ok: true,
    status: 200,
    data: {
      results,
      ...(total === undefined ? {} : { paging: { total } }),
    },
  };
}

function pedido(id, cupom, extra = {}) {
  return { id, status: "paid", coupon: cupom, ...extra };
}

function criarRelogio(inicial = AGORA) {
  const relogio = { t: inicial, agora: () => relogio.t };
  return relogio;
}

function criarServico({ responder, relogio = criarRelogio(), resolver, deps = {} } = {}) {
  const registro = { resolver: [], chamadas: [], sleep: [] };
  const resolverPadrao = async (conta) => {
    registro.resolver.push(conta);
    if (resolver) return resolver(conta, registro);
    return { mlUserId: "123" };
  };
  const mlFetch = async (clienteId, path, opcoes) => {
    const chamada = { clienteId, path, opcoes };
    registro.chamadas.push(chamada);
    if (responder) return responder({ clienteId, path, opcoes, n: registro.chamadas.length, registro });
    return pagina([], 0);
  };
  const service = createCuponsMlDesempenho({
    mlFetch,
    resolverContextoMl: resolverPadrao,
    agora: () => relogio.t,
    sleep: async (ms) => { registro.sleep.push(ms); },
    random: () => 0,
    ...deps,
  });
  return { service, registro, relogio };
}

async function capturar(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  return null;
}

function conferirErro(err, code, rotulo) {
  assert.ok(err, `${rotulo}: deveria lançar`);
  assert.ok(err instanceof CuponsError, `${rotulo}: CuponsError`);
  assert.strictEqual(err.name, "CuponsError", `${rotulo}: name`);
  assert.strictEqual(err.code, code, `${rotulo}: code`);
  assert.strictEqual(err.status, ERROS[code][0], `${rotulo}: status`);
  assert.strictEqual(err.message, ERROS[code][1], `${rotulo}: mensagem padrão`);
  const json = JSON.stringify(err.toJSON ? err.toJSON() : err);
  assert.ok(!json.includes(TOKEN_FALSO), `${rotulo}: sem token`);
  assert.ok(!json.includes(MARCADOR), `${rotulo}: sem corpo cru`);
}

function capturarSync(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return null;
}

function conferirPeriodo(err, campo, rotulo) {
  assert.ok(err, `${rotulo}: deveria lançar`);
  assert.ok(err instanceof CuponsError, `${rotulo}: CuponsError`);
  assert.strictEqual(err.code, "PERIODO_INVALIDO", `${rotulo}: code`);
  assert.strictEqual(err.status, 400, `${rotulo}: status 400`);
  assert.strictEqual(err.campo, campo, `${rotulo}: campo`);
  assert.deepStrictEqual(err.toJSON(), {
    ok: false,
    code: "PERIODO_INVALIDO",
    erro: "Período inválido.",
    campo,
  }, `${rotulo}: corpo do erro`);
}

(async () => {
  // ── 1. validarPeriodo ──
  console.log("\n▸ 1. validarPeriodo (BRT, formato estrito, data real, limites)");
  {
    const valido = validarPeriodo({ de: "2026-12-01", ate: "2026-12-07" }, AGORA);
    assert.deepStrictEqual(valido, { de: "2026-12-01", ate: "2026-12-07", fuso: "America/Sao_Paulo" });
    console.log("  ✓ período válido devolve {de, ate, fuso}");

    const formatosRuins = [
      ["2026-12-1", "2026-12-07", "de"],
      ["2026-12-01", "2026-12-7", "ate"],
      ["01/12/2026", "2026-12-07", "de"],
      ["2026-12-01", "07/12/2026", "ate"],
      ["2026/12/01", "2026-12-07", "de"],
      ["2026-12-01T00:00:00Z", "2026-12-07", "de"],
      ["", "2026-12-07", "de"],
      ["2026-12-01", "", "ate"],
      [undefined, "2026-12-07", "de"],
      ["2026-12-01", undefined, "ate"],
      [null, "2026-12-07", "de"],
      ["2026-12-01", null, "ate"],
      [20261201, "2026-12-07", "de"],
      [["2026-12-01"], "2026-12-07", "de"],
      ["2026-12-01", ["2026-12-07"], "ate"],
    ];
    for (const [de, ate, campo] of formatosRuins) {
      conferirPeriodo(capturarSync(() => validarPeriodo({ de, ate }, AGORA)), campo, `formato ${String(de)}/${String(ate)}`);
    }
    conferirPeriodo(capturarSync(() => validarPeriodo(null, AGORA)), "de", "objeto nulo");
    console.log(`  ✓ ${formatosRuins.length + 1} formatos errados → PERIODO_INVALIDO com campo`);

    const datasInexistentes = [
      ["2026-02-30", "2026-03-01", "de"],
      ["2026-02-28", "2026-02-29", "ate"],
      ["2026-13-01", "2026-13-02", "de"],
      ["2026-00-10", "2026-01-10", "de"],
      ["2026-04-31", "2026-05-01", "de"],
      ["0000-01-01", "2026-01-01", "de"],
    ];
    for (const [de, ate, campo] of datasInexistentes) {
      conferirPeriodo(capturarSync(() => validarPeriodo({ de, ate }, AGORA)), campo, `data inexistente ${de}/${ate}`);
    }
    assert.deepStrictEqual(
      validarPeriodo({ de: "2024-02-29", ate: "2024-02-29" }, Date.UTC(2026, 11, 22, 15, 0, 0)),
      { de: "2024-02-29", ate: "2024-02-29", fuso: "America/Sao_Paulo" },
      "29/02 bissexto é data real"
    );
    console.log("  ✓ datas inexistentes → PERIODO_INVALIDO (29/02 de ano bissexto é real)");

    conferirPeriodo(capturarSync(() => validarPeriodo({ de: "2026-12-10", ate: "2026-12-09" }, AGORA)), "de", "de > ate");
    conferirPeriodo(capturarSync(() => validarPeriodo({ de: "2026-12-23", ate: "2026-12-22" }, AGORA)), "de", "de > ate invertido");
    conferirPeriodo(capturarSync(() => validarPeriodo({ de: "2026-12-01", ate: "2026-12-23" }, AGORA)), "ate", "ate > hoje");
    console.log("  ✓ de > ate e ate > hoje BRT → PERIODO_INVALIDO com campo");

    // Fronteira 23:30 BRT (= 02:30 UTC do dia seguinte): hoje BRT ainda é 22/12.
    const agora2330Brt = Date.UTC(2026, 11, 23, 2, 30, 0);
    assert.deepStrictEqual(
      validarPeriodo({ de: "2026-12-22", ate: "2026-12-22" }, agora2330Brt),
      { de: "2026-12-22", ate: "2026-12-22", fuso: "America/Sao_Paulo" },
      "23:30 BRT ainda é 22/12"
    );
    conferirPeriodo(capturarSync(() => validarPeriodo({ de: "2026-12-22", ate: "2026-12-23" }, agora2330Brt)), "ate", "ate 23/12 às 23:30 BRT do 22");
    const agora0000Brt = Date.UTC(2026, 11, 23, 3, 0, 0);
    assert.deepStrictEqual(
      validarPeriodo({ de: "2026-12-23", ate: "2026-12-23" }, agora0000Brt),
      { de: "2026-12-23", ate: "2026-12-23", fuso: "America/Sao_Paulo" },
      "00:00 BRT do 23 já é 23/12"
    );
    console.log("  ✓ fronteira 23:30 BRT = dia seguinte UTC respeitada");

    conferirPeriodo(capturarSync(() => validarPeriodo({ de: "2026-09-23", ate: "2026-12-22" }, AGORA)), "ate", "91 dias inclusivos");
    assert.deepStrictEqual(
      validarPeriodo({ de: "2026-09-24", ate: "2026-12-22" }, AGORA),
      { de: "2026-09-24", ate: "2026-12-22", fuso: "America/Sao_Paulo" },
      "90 dias inclusivos ok"
    );
    assert.deepStrictEqual(
      validarPeriodo({ de: "2026-12-22", ate: "2026-12-22" }, AGORA),
      { de: "2026-12-22", ate: "2026-12-22", fuso: "America/Sao_Paulo" },
      "1 dia ok"
    );
    console.log("  ✓ 91 dias → PERIODO_INVALIDO; 90 dias inclusivos e 1 dia ok");
  }

  // ── 2. Soma / agregação ──
  console.log("\n▸ 2. soma por cupom: 2 ids, cancelados/inválidos, amount/id inválidos, vendas null, centavos");
  {
    const pedidos = [
      { id: 1, status: "paid", coupon: { id: 111, amount: 10 }, total_amount: 100.5 },
      { id: 2, status: "paid", coupon: { id: "111", amount: 5.25 }, total_amount: 50 },
      { id: 3, status: "cancelled", coupon: { id: 111, amount: 99 }, total_amount: 1000 },
      { id: 4, status: "invalid", coupon: { id: 222, amount: 50 }, total_amount: 1000 },
      { id: 5, status: "paid", coupon: { id: 111, amount: 0 }, total_amount: 10 },
      { id: 6, status: "paid", coupon: { id: 111, amount: null }, total_amount: 10 },
      { id: 7, status: "paid", coupon: { id: 111, amount: "abc" }, total_amount: 10 },
      { id: 8, status: "paid", coupon: { id: 111, amount: "10" }, total_amount: 10 },
      { id: 9, status: "paid", coupon: { id: null, amount: 10 }, total_amount: 10 },
      { id: 10, status: "partially_refunded", coupon: { id: 222, amount: 7.5 } },
      { id: 11, status: "paid", coupon: { id: 333, amount: 1 }, total_amount: 1.1 },
    ];
    const { service, registro } = criarServico({
      responder: () => pagina(pedidos, pedidos.length),
    });
    const r = await service.desempenho(CONTA, PERIODO);
    assert.deepStrictEqual(r, {
      ok: true,
      marketplace: "meli",
      disponivel: true,
      periodo: { de: "2026-12-01", ate: "2026-12-07", fuso: "America/Sao_Paulo" },
      por_cupom: {
        111: { desconto_periodo: 15.25, pedidos_periodo: 2, vendas_periodo: 150.5 },
        222: { desconto_periodo: 7.5, pedidos_periodo: 1, vendas_periodo: null },
        333: { desconto_periodo: 1, pedidos_periodo: 1, vendas_periodo: 1.1 },
      },
      total: { desconto_periodo: 23.75, pedidos_periodo: 4, vendas_periodo: 151.6 },
      parcial: false,
      avisos: [AVISO_DEVOLUCAO],
      regra_cancelados: "exclui_cancelados",
    }, "agregação completa");
    assert.strictEqual(registro.chamadas.length, 1, "1 página");
    ok("2 ids (111 número/string), canceled/invalid ignorados, amount 0/null/'abc'/'10' e id null ignorados, vendas null por bucket sem total");
  }

  {
    const { service } = criarServico({
      responder: () => pagina([pedido(1, { id: "77", amount: 2 })], 1),
    });
    const r = await service.desempenho(CONTA, PERIODO);
    assert.deepStrictEqual(r.por_cupom, {
      77: { desconto_periodo: 2, pedidos_periodo: 1, vendas_periodo: null },
    });
    assert.deepStrictEqual(r.total, { desconto_periodo: 2, pedidos_periodo: 1, vendas_periodo: null });
    ok("total_amount ausente em todos os pedidos → vendas_periodo null (nenhum numérico)");
  }

  {
    const { service } = criarServico({
      responder: () => pagina([
        pedido(1, { id: 9, amount: 0.1 }),
        pedido(2, { id: 9, amount: 0.2 }),
      ], 2),
    });
    const r = await service.desempenho(CONTA, PERIODO);
    assert.strictEqual(r.por_cupom["9"].desconto_periodo, 0.3, "bucket em centavos");
    assert.strictEqual(r.total.desconto_periodo, 0.3, "total em centavos");
    assert.notStrictEqual(r.total.desconto_periodo, 0.1 + 0.2, "não é a soma float ingênua");
    assert.deepStrictEqual(r.por_cupom["9"], { desconto_periodo: 0.3, pedidos_periodo: 2, vendas_periodo: null });
    ok("centavos: 0.1 + 0.2 = 0.3 exato");
  }

  {
    const { service, registro } = criarServico({ responder: () => pagina([], 0) });
    const r = await service.desempenho(CONTA, PERIODO);
    assert.deepStrictEqual(r, {
      ok: true,
      marketplace: "meli",
      disponivel: true,
      periodo: { de: "2026-12-01", ate: "2026-12-07", fuso: "America/Sao_Paulo" },
      por_cupom: {},
      total: { desconto_periodo: 0, pedidos_periodo: 0, vendas_periodo: 0 },
      parcial: false,
      avisos: [AVISO_DEVOLUCAO],
      regra_cancelados: "exclui_cancelados",
    });
    assert.strictEqual(registro.chamadas.length, 1);
    ok("sem pedidos com cupom → por_cupom {} e totais 0 (fato medido)");
  }

  // ── 3. Paginação ──
  console.log("\n▸ 3. paginação: paging.total, teto 40 páginas, deadline de tempo e query exata");
  {
    const de = "2026-12-01";
    const ate = "2026-12-07";
    const itens = (marca, qtd) => Array.from({ length: qtd }, (_, i) => pedido(`${marca}-${i}`, { id: 55, amount: 1 }, { total_amount: 10 }));
    const { service, registro } = criarServico({
      responder: ({ path }) => {
        if (path === esperadoPath("123", de, ate, 0)) return pagina(itens("p1", 50), 120);
        if (path === esperadoPath("123", de, ate, 50)) return pagina(itens("p2", 50), 120);
        if (path === esperadoPath("123", de, ate, 100)) return pagina(itens("p3", 20), 120);
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const r = await service.desempenho(CONTA, { de, ate });
    assert.strictEqual(registro.chamadas.length, 3, "3 páginas param pelo paging.total");
    assert.deepStrictEqual(registro.chamadas.map((c) => c.path), [
      esperadoPath("123", de, ate, 0),
      esperadoPath("123", de, ate, 50),
      esperadoPath("123", de, ate, 100),
    ], "query string exata (from/to -03:00, seller, sort, limit 50, offset)");
    for (const chamada of registro.chamadas) {
      assert.strictEqual(chamada.clienteId, 7, "clienteId");
      assert.deepStrictEqual(Object.keys(chamada.opcoes).sort(), ["mlUserId", "timeoutMs"], "opções mlUserId/timeoutMs");
      assert.strictEqual(chamada.opcoes.mlUserId, "123", "mlUserId");
      assert.strictEqual(chamada.opcoes.timeoutMs, 15000, "timeout padrão 15s");
    }
    assert.strictEqual(r.parcial, false, "3 páginas completas");
    assert.deepStrictEqual(r.avisos, [AVISO_DEVOLUCAO], "só aviso fixo");
    assert.deepStrictEqual(r.por_cupom["55"], { desconto_periodo: 120, pedidos_periodo: 120, vendas_periodo: 1200 });
    assert.strictEqual(r.total.desconto_periodo, 120, "todas as páginas somadas");
    assert.strictEqual(r.total.pedidos_periodo, 120);
    assert.strictEqual(r.total.vendas_periodo, 1200);
    ok("3 páginas param pelo paging.total; query string exata; opções mlUserId/timeoutMs");
  }

  {
    const itens = (marca) => Array.from({ length: 50 }, (_, i) => pedido(`${marca}-${i}`, { id: 55, amount: 1 }));
    const { service, registro } = criarServico({
      responder: ({ n }) => pagina(itens(`p${n}`), 5000),
    });
    const r = await service.desempenho(CONTA, PERIODO);
    assert.strictEqual(registro.chamadas.length, 40, "para no teto de 40 páginas");
    assert.strictEqual(registro.chamadas[0].path, esperadoPath("123", PERIODO.de, PERIODO.ate, 0));
    assert.strictEqual(registro.chamadas[39].path, esperadoPath("123", PERIODO.de, PERIODO.ate, 1950));
    assert.strictEqual(r.parcial, true, "teto de páginas → parcial");
    assert.deepStrictEqual(r.avisos, [AVISO_DEVOLUCAO, AVISO_PARCIAL], "aviso de parcial somado ao fixo");
    assert.deepStrictEqual(r.por_cupom["55"], { desconto_periodo: 2000, pedidos_periodo: 2000, vendas_periodo: null });
    assert.deepStrictEqual(r.total, { desconto_periodo: 2000, pedidos_periodo: 2000, vendas_periodo: null });
    ok("teto 40 páginas → parcial:true + aviso exato, valores parciais");
  }

  {
    const itens = (marca) => Array.from({ length: 50 }, (_, i) => pedido(`${marca}-${i}`, { id: 55, amount: 1 }));
    const { service, registro } = criarServico({
      responder: ({ n }) => pagina(itens(`p${n}`), 2000),
    });
    const r = await service.desempenho(CONTA, PERIODO);
    assert.strictEqual(registro.chamadas.length, 40, "exatamente 40 páginas");
    assert.strictEqual(r.parcial, false, "40ª página fechou o total → não parcial");
    assert.deepStrictEqual(r.avisos, [AVISO_DEVOLUCAO], "sem aviso de parcial");
    ok("teto de 40 páginas fechando o paging.total → parcial:false");
  }

  {
    const itens = (marca) => Array.from({ length: 50 }, (_, i) => pedido(`${marca}-${i}`, { id: 55, amount: 1 }));
    const relogio = criarRelogio();
    const { service, registro } = criarServico({
      relogio,
      responder: ({ n }) => {
        relogio.t += 10000;
        return pagina(itens(`p${n}`), 1000);
      },
    });
    const r = await service.desempenho(CONTA, PERIODO);
    assert.strictEqual(registro.chamadas.length, 3, "deadline de 25s interrompe após 3 páginas (10s cada)");
    assert.strictEqual(r.parcial, true, "deadline → parcial");
    assert.deepStrictEqual(r.avisos, [AVISO_DEVOLUCAO, AVISO_PARCIAL]);
    assert.strictEqual(r.total.pedidos_periodo, 150, "pedidos das 3 páginas coletadas");
    assert.strictEqual(r.total.desconto_periodo, 150);
    ok("deadline de tempo (relógio injetado) → parcial:true + aviso");
  }

  {
    // Deadline total (25 s) efetivo DENTRO do retry: antes de cada tentativa e
    // antes de cada sleep de backoff; timeout da tentativa = min(15 s, restante).
    const relogio = criarRelogio();
    const { service, registro } = criarServico({
      relogio,
      responder: ({ n }) => {
        if (n === 1) {
          relogio.t += 20000;
          return { ok: false, status: 503, data: { message: MARCADOR, access_token: TOKEN_FALSO } };
        }
        relogio.t += 4000;
        return { ok: false, status: 503, data: { message: MARCADOR, access_token: TOKEN_FALSO } };
      },
      deps: {
        sleep: async (ms) => {
          registro.sleep.push(ms);
          relogio.t += ms;
        },
      },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "deadline dentro do retry sem página lida");
    assert.strictEqual(registro.chamadas.length, 2, "parou no deadline antes de nova tentativa");
    assert.deepStrictEqual(
      registro.chamadas.map((c) => c.opcoes.timeoutMs),
      [15000, 4000],
      "timeout por tentativa = min(15 s, tempo restante até o deadline)"
    );
    assert.deepStrictEqual(registro.sleep, [1000], "só dormiu o backoff que cabia no deadline");
    assert.strictEqual(relogio.t - AGORA, 25000, "nenhum tempo gasto além dos 25 s");
    ok("deadline dentro do retry (sem página lida): 15 s + backoff 1 s + tentativa limitada a 4 s → erro padronizado");
  }

  {
    const relogio = criarRelogio();
    let chamada = 0;
    const { service, registro } = criarServico({
      relogio,
      responder: () => {
        chamada += 1;
        if (chamada === 1) {
          relogio.t += 10000;
          return pagina([pedido(1, { id: 99, amount: 5 }, { total_amount: 50 })], 1000);
        }
        relogio.t += 14500;
        return { ok: false, status: 503, data: { message: MARCADOR, access_token: TOKEN_FALSO } };
      },
      deps: {
        sleep: async (ms) => {
          registro.sleep.push(ms);
          relogio.t += ms;
        },
      },
    });
    const r = await service.desempenho(CONTA, PERIODO);
    assert.strictEqual(registro.chamadas.length, 2, "página 2 tentou 1x e parou no deadline");
    assert.deepStrictEqual(registro.chamadas.map((c) => c.opcoes.timeoutMs), [15000, 15000], "1ª e 2ª tentativas com 15 s");
    assert.deepStrictEqual(registro.sleep, [], "backoff de 1 s não cabe nos 500 ms restantes: para antes de dormir");
    assert.strictEqual(r.parcial, true, "deadline com página lida → parcial");
    assert.deepStrictEqual(r.avisos, [AVISO_DEVOLUCAO, AVISO_PARCIAL]);
    assert.deepStrictEqual(r.por_cupom["99"], { desconto_periodo: 5, pedidos_periodo: 1, vendas_periodo: 50 });
    assert.strictEqual(r.total.desconto_periodo, 5);
    assert.ok(relogio.t - AGORA <= 25000, "relógio não passou dos 25 s");
    ok("deadline dentro do retry com página lida → parcial:true + aviso, sem dormir além do prazo");
  }

  {
    const relogio = criarRelogio();
    const { service, registro } = criarServico({
      relogio,
      resolver: async () => {
        relogio.t += 25000;
        return { mlUserId: "123" };
      },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "deadline estourado antes da 1ª tentativa");
    assert.strictEqual(registro.chamadas.length, 0, "nenhuma chamada ao ML depois do deadline");
    ok("deadline estourado antes da 1ª tentativa e sem página → erro padronizado sem chamar o ML");
  }

  // ── 4. Cache ──
  console.log("\n▸ 4. cache 5 min / 200 entradas (LRU), por (clienteId, conta.id, de, ate), falha não cacheia");
  {
    const relogio = criarRelogio();
    const { service, registro } = criarServico({
      relogio,
      responder: () => pagina([pedido(1, { id: 5, amount: 1 }, { total_amount: 2 })], 1),
    });
    const r1 = await service.desempenho(CONTA, PERIODO);
    const r2 = await service.desempenho(CONTA, PERIODO);
    assert.deepStrictEqual(r2, r1, "2ª chamada devolve o mesmo resultado");
    assert.strictEqual(registro.chamadas.length, 1, "2ª chamada igual NÃO chama mlFetch");
    assert.strictEqual(registro.resolver.length, 1, "2ª chamada igual nem resolve a conta");
    await service.desempenho(CONTA, { de: "2026-12-02", ate: "2026-12-07" });
    assert.strictEqual(registro.chamadas.length, 2, "período diferente chama mlFetch");
    await service.desempenho({ ...CONTA, id: 12 }, PERIODO);
    assert.strictEqual(registro.chamadas.length, 3, "conta diferente chama mlFetch");
    await service.desempenho({ ...CONTA, clienteId: 8 }, PERIODO);
    assert.strictEqual(registro.chamadas.length, 4, "clienteId diferente chama mlFetch (clienteId+conta.id na chave)");
    ok("cache por (clienteId, conta.id, de, ate); 2ª igual não chama; período/conta/cliente diferentes chamam");
  }

  {
    const relogio = criarRelogio();
    let falhar = true;
    const { service, registro } = criarServico({
      relogio,
      responder: () => {
        if (falhar) return { ok: false, status: 400, data: { message: MARCADOR, access_token: TOKEN_FALSO } };
        return pagina([], 0);
      },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO));
    conferirErro(err, "ML_RECUSOU", "falha 400");
    assert.strictEqual(registro.chamadas.length, 1, "400 não retenta");
    falhar = false;
    const r = await service.desempenho(CONTA, PERIODO);
    assert.strictEqual(r.ok, true, "depois da falha, sucesso");
    assert.strictEqual(registro.chamadas.length, 2, "falha não foi cacheada");
    ok("erro (400) não é cacheado");
  }

  {
    const relogio = criarRelogio();
    const { service, registro } = criarServico({
      relogio,
      responder: () => pagina([], 0),
    });
    await service.desempenho(CONTA, PERIODO);
    assert.strictEqual(registro.chamadas.length, 1);
    relogio.t = AGORA + 5 * 60 * 1000 - 1;
    await service.desempenho(CONTA, PERIODO);
    assert.strictEqual(registro.chamadas.length, 1, "ainda válido antes de 5 min");
    relogio.t = AGORA + 5 * 60 * 1000;
    await service.desempenho(CONTA, PERIODO);
    assert.strictEqual(registro.chamadas.length, 2, "expira após 5 min (relógio injetado)");
    ok("cache expira aos 5 min (fronteira exata)");
  }

  {
    const relogio = criarRelogio();
    const { service, registro } = criarServico({
      relogio,
      responder: () => pagina([], 0),
    });
    for (let i = 1; i <= 200; i += 1) {
      await service.desempenho({ ...CONTA, id: i }, PERIODO);
    }
    assert.strictEqual(registro.chamadas.length, 200, "200 entradas distintas");
    await service.desempenho({ ...CONTA, id: 1 }, PERIODO);
    assert.strictEqual(registro.chamadas.length, 200, "id 1 ainda em cache (hit toca LRU)");
    await service.desempenho({ ...CONTA, id: 201 }, PERIODO);
    assert.strictEqual(registro.chamadas.length, 201, "201ª entrada nova");
    await service.desempenho({ ...CONTA, id: 1 }, PERIODO);
    assert.strictEqual(registro.chamadas.length, 201, "id 1 foi tocado e ficou (MRU)");
    await service.desempenho({ ...CONTA, id: 2 }, PERIODO);
    assert.strictEqual(registro.chamadas.length, 202, "id 2 foi o mais antigo e saiu (LRU)");
    await service.desempenho({ ...CONTA, id: 201 }, PERIODO);
    assert.strictEqual(registro.chamadas.length, 202, "id 201 continua em cache");
    ok("limite 200 entradas com LRU simples");
  }

  // ── 5. Erros ──
  console.log("\n▸ 5. erros: 401 → ML_SEM_GRANT; 5xx/timeout → MARKETPLACE_INDISPONIVEL; sem corpo cru/token");
  {
    const { service, registro } = criarServico({
      responder: () => ({ ok: false, status: 401, data: { message: MARCADOR, access_token: TOKEN_FALSO } }),
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO));
    conferirErro(err, "ML_SEM_GRANT", "401");
    assert.strictEqual(registro.chamadas.length, 1, "401 não retenta");
    assert.ok(!String(err.stack || "").includes(TOKEN_FALSO), "stack sem token");
    ok("401 → ML_SEM_GRANT (424) em 1 chamada, sem token/corpo cru");
  }

  {
    const { service, registro } = criarServico({
      responder: () => ({ ok: false, status: 503, data: { message: MARCADOR, access_token: TOKEN_FALSO } }),
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "503");
    assert.strictEqual(registro.chamadas.length, 4, "5xx tenta 4 vezes");
    assert.deepStrictEqual(registro.sleep, [1000, 2000, 4000], "backoff 1s/2s/4s com jitter 0");
    assert.ok(!String(err.stack || "").includes(MARCADOR), "stack sem corpo cru");
    ok("5xx → 4 tentativas com backoff e MARKETPLACE_INDISPONIVEL sem vazar corpo/token");
  }

  {
    function fakeTimeout() {
      return Object.assign(new Error(`timeout ${MARCADOR} ${TOKEN_FALSO}`), { name: "MlTimeoutError", code: "ML_TIMEOUT" });
    }
    const { service, registro } = criarServico({
      responder: () => { throw fakeTimeout(); },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "timeout");
    assert.strictEqual(registro.chamadas.length, 4, "timeout transitório tenta 4 vezes");
    assert.deepStrictEqual(registro.sleep, [1000, 2000, 4000]);
    assert.ok(!String(err.stack || "").includes(MARCADOR), "stack sem mensagem original");
    ok("timeout (MlTimeoutError) → retry limitado e MARKETPLACE_INDISPONIVEL sem vazar token");
  }

  {
    // Timeout POR CHAMADA imposto pelo serviço mesmo com mlFetch pendurado.
    let penduradas = 0;
    const mlFetch = () => { penduradas += 1; return new Promise(() => {}); };
    const service = createCuponsMlDesempenho({
      mlFetch,
      resolverContextoMl: async () => ({ mlUserId: "123" }),
      agora: () => AGORA,
      timeoutMs: 15,
      tentativasMax: 2,
      sleep: async () => {},
    });
    const inicio = Date.now();
    const err = await capturar(() => service.desempenho(CONTA, PERIODO));
    const decorrido = Date.now() - inicio;
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "timeout por chamada");
    assert.strictEqual(penduradas, 2, "2 tentativas, cada uma cortada pelo timeoutMs");
    assert.ok(decorrido < 2000, `timeout por chamada corta rápido (${decorrido}ms)`);
    ok("timeout por chamada corta mlFetch pendurado (não pendura a requisição)");
  }

  {
    const { service, registro } = criarServico({
      responder: () => ({ ok: false, status: 403, data: { message: MARCADOR } }),
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO));
    conferirErro(err, "ML_RECUSOU", "403");
    assert.strictEqual(registro.chamadas.length, 1, "4xx (não 401) não retenta");
    ok("403/4xx (≠401) → ML_RECUSOU em 1 chamada");
  }

  {
    let tentativa = 0;
    const { service, registro } = criarServico({
      responder: () => {
        tentativa += 1;
        if (tentativa === 1) return { ok: false, status: 429, data: null, retryAfter: 2 };
        return pagina([], 0);
      },
    });
    const r = await service.desempenho(CONTA, PERIODO);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(registro.chamadas.length, 2, "429 tenta de novo 1x");
    assert.deepStrictEqual(registro.sleep, [2000], "respeita retryAfter");
    ok("429 respeita retryAfter e tenta de novo (limitado)");
  }

  {
    const { service, registro } = criarServico({
      resolver: async () => {
        throw Object.assign(new Error(`grant ${MARCADOR} ${TOKEN_FALSO}`), { code: "ML_GRANT_REVOKED", status: 424 });
      },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO));
    conferirErro(err, "ML_SEM_GRANT", "resolver grant revogado");
    assert.strictEqual(registro.chamadas.length, 0, "sem chamar mlFetch sem grant");
    ok("grant revogado/ausente no resolvedor → ML_SEM_GRANT sem chamar ML");
  }

  {
    const { service, registro } = criarServico({ resolver: async () => ({}) });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO));
    conferirErro(err, "ML_SEM_GRANT", "resolver sem mlUserId");
    assert.strictEqual(registro.chamadas.length, 0);
    ok("resolvedor sem mlUserId → ML_SEM_GRANT");
  }

  {
    const { service, registro } = criarServico({
      resolver: async () => {
        throw new CuponsError("ERRO_INTERNO", { message: `vazou ${MARCADOR} ${TOKEN_FALSO}`, status: 500 });
      },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "resolver CuponsError com texto cru");
    assert.strictEqual(registro.chamadas.length, 0);
    assert.ok(!String(err.message).includes(MARCADOR), "mensagem padronizada, nunca a do erro original");
    ok("erro inesperado do resolvedor é traduzido sem texto cru/token");
  }

  {
    const { service, registro } = criarServico();
    const err = await capturar(() => service.desempenho(CONTA_SHOPEE, PERIODO));
    conferirErro(err, "MARKETPLACE_INCORRETO", "conta shopee");
    assert.strictEqual(registro.resolver.length, 0);
    assert.strictEqual(registro.chamadas.length, 0);
    ok("conta não-ML → MARKETPLACE_INCORRETO sem chamadas");
  }

  {
    const { service, registro } = criarServico();
    const err = await capturar(() => service.desempenho(CONTA, { de: "2026-02-30", ate: "2026-12-07" }));
    conferirPeriodo(err, "de", "serviço valida período");
    assert.strictEqual(registro.resolver.length, 0, "período inválido não resolve conta");
    assert.strictEqual(registro.chamadas.length, 0, "período inválido não chama ML");
    ok("serviço valida o período antes de qualquer chamada");
  }

  {
    const registro = { chamadas: [] };
    const service = createCuponsMlDesempenho({
      mlFetch: async (clienteId, path, opcoes) => {
        registro.chamadas.push({ clienteId, path, opcoes });
        return pagina([], 0);
      },
      obterToken: async () => ({ mlUserId: "123", accessToken: TOKEN_FALSO }),
      agora: () => AGORA,
    });
    const r = await service.desempenho(CONTA, PERIODO);
    assert.strictEqual(r.ok, true, "obterToken como alias do resolvedor");
    assert.strictEqual(registro.chamadas.length, 1);
    assert.ok(!JSON.stringify(r).includes(TOKEN_FALSO), "resposta sem token");
    assert.strictEqual(typeof cuponsMlDesempenho.desempenho, "function", "instância padrão preguiçosa exportada");
    ok("obterToken injetável + instância padrão exportada; resposta sem token");
  }

  console.log("\n✓ cuponsMlDesempenho: todos os testes passaram");
})().catch((err) => {
  console.error("\nFALHOU:", (err && err.stack) || err);
  process.exit(1);
});
