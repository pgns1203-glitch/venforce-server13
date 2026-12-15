// Ads automático Shopee — regras puras (janelas, cobertura, anomalias, zero ≠ ausência).
const assert = require("assert");
const d = require("../services/shopee/ads/shopeeAdsDominio");

let n = 0;
const ok = (label, fn) => { fn(); n += 1; console.log(`  ok  ${label}`); };

ok("dias da competência: 31 dias em outubro, 28 em fev/2027", () => {
  assert.strictEqual(d.diasDaCompetencia("2026-10").length, 31);
  assert.strictEqual(d.diasDaCompetencia("2027-02").length, 28);
  assert.throws(() => d.diasDaCompetencia("2026-13"));
});
ok("último dia fechado = ontem em Brasília (02:00Z ainda é o dia anterior em BRT)", () => {
  assert.strictEqual(d.ultimoDiaFechado(Date.parse("2026-12-15T15:00:00Z")), "2026-12-14");
  assert.strictEqual(d.ultimoDiaFechado(Date.parse("2026-12-15T02:00:00Z")), "2026-12-13");
});
ok("janelas: mês de 31 dias vira 2 chamadas, nunca >30 dias (31 dias a Shopee recusa)", () => {
  const j = d.janelas(d.diasDaCompetencia("2026-10"));
  assert.deepStrictEqual(j.map((x) => [x.de, x.ate]), [["2026-10-01", "2026-10-30"], ["2026-10-31", "2026-10-31"]]);
  assert.deepStrictEqual(d.janelas([]), []);
  const junto = d.janelas(["2026-10-02", "2026-10-03", "2026-10-25"]);
  assert.deepStrictEqual(junto.map((x) => [x.de, x.ate]), [["2026-10-02", "2026-10-25"]]);
  const salto = d.janelas(["2026-09-01", "2026-10-25"]);
  assert.deepStrictEqual(salto.map((x) => [x.de, x.ate]), [["2026-09-01", "2026-09-01"], ["2026-10-25", "2026-10-25"]]);
});
ok("interpretar: dia com expense 0 é ZERO confirmado; lista vazia é ausência (não zero)", () => {
  const j = { de: "2026-12-01", ate: "2026-12-02" };
  const r = d.interpretarJanela([{ date: "01-12-2026", expense: 0 }, { date: "02-12-2026", expense: 10.456, broad_gmv: 99 }], j);
  assert.deepStrictEqual(r.linhas.map((l) => [l.data, l.investimento]), [["2026-12-01", 0], ["2026-12-02", 10.46]]);
  assert.strictEqual(d.interpretarJanela([], j).linhas, null);
  assert.strictEqual(d.interpretarJanela(null, j).linhas, null);
});
ok("interpretar: duplicado, data fora da janela, expense inválido/negativo invalidam a janela inteira", () => {
  const j = { de: "2026-12-01", ate: "2026-12-02" };
  for (const lista of [
    [{ date: "01-12-2026", expense: 1 }, { date: "01-12-2026", expense: 1 }],
    [{ date: "03-12-2026", expense: 1 }],
    [{ date: "01-12-2026", expense: "abc" }],
    [{ date: "01-12-2026", expense: -5 }],
    [{ date: "31-02-2026", expense: 1 }],
  ]) assert.strictEqual(d.interpretarJanela(lista, j).linhas, null);
});
ok("resumir: só sugere valor com mês fechado e 100% coberto; parcial não vira total", () => {
  const todos = d.diasDaCompetencia("2026-11");
  const linhas = todos.map((x) => ({ data: x, investimento: 10 }));
  const cheio = d.resumir({ competencia: "2026-11", linhas, ultimoFechado: "2026-12-14" });
  assert.strictEqual(cheio.investimentoAds, 300);
  assert.strictEqual(cheio.completo, true);
  const furo = d.resumir({ competencia: "2026-11", linhas: linhas.slice(1), ultimoFechado: "2026-12-14" });
  assert.strictEqual(furo.investimentoAds, null);
  assert.strictEqual(furo.investimentoParcial, 290);
  assert.deepStrictEqual(furo.diasSemDado, ["2026-11-01"]);
  const aberto = d.resumir({ competencia: "2026-12", linhas: d.diasDaCompetencia("2026-12").slice(0, 14).map((x) => ({ data: x, investimento: 5 })), ultimoFechado: "2026-12-14" });
  assert.strictEqual(aberto.completo, true);
  assert.strictEqual(aberto.competenciaFechada, false);
  assert.strictEqual(aberto.investimentoAds, null);
  assert.strictEqual(aberto.investimentoParcial, 70);
  const vazio = d.resumir({ competencia: "2026-11", linhas: [], ultimoFechado: "2026-12-14" });
  assert.strictEqual(vazio.investimentoAds, null);
  assert.strictEqual(vazio.investimentoParcial, null);
});
ok("coleta incremental: dia definitivo não é reconsultado; recente (<3 dias) e ausente são", () => {
  const esperados = d.diasDaCompetencia("2026-12");
  const linhasPorData = new Map([
    ["2026-12-01", { coletadoEm: "2026-12-10T00:00:00Z" }], // coletado 9 dias depois: definitivo
    ["2026-12-12", { coletadoEm: "2026-12-13T10:00:00Z" }], // 1 dia depois: ainda ajusta
  ]);
  const alvo = d.diasParaColetar({ esperados, linhasPorData, ultimoFechado: "2026-12-14" });
  assert.ok(!alvo.includes("2026-12-01"));
  assert.ok(alvo.includes("2026-12-12") && alvo.includes("2026-12-02") && alvo.includes("2026-12-14"));
  assert.ok(!alvo.includes("2026-12-15"), "hoje/futuro nunca");
});
console.log(`${n} verificações ok`);
