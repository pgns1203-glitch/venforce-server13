#!/usr/bin/env node
// VERIFICAÇÃO SOMENTE LEITURA — versões salvas do fechamento Shopee via API.
// Recalcula cada cálculo salvo (shopee_fechamento_calculos) a partir da
// extração gravada, com a base CONGELADA, os ajustes gravados e a metodologia
// em que foi calculado, e confere a impressão sha256. Não grava nada e não
// chama a Shopee.
//
// Uso (Shell do serviço no Render, dentro de server/):
//   node scripts/shopeeVerificarVersoesSalvas.js [--conta <id>] [--limite 200]
// Saída: uma linha por cálculo (id, conta, competência, metodologia, ok/falha)
// e o total. Código de saída 1 se algum cálculo não reproduzir.
const pool = require("../config/database");
const repo = require("../services/shopee/fechamento/fechamentoShopeeApiRepository");
const { reproduzirCalculoSalvo } = require("../services/shopee/fechamento/fechamentoShopeeApiService");

function arg(nome, padrao) {
  const i = process.argv.indexOf(`--${nome}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : padrao;
}
const conta = arg("conta", null);
const limite = Math.min(2000, Math.max(1, Number(arg("limite", 200))));

(async () => {
  const r = await pool.query(
    `SELECT id, cliente_conta_id FROM shopee_fechamento_calculos
      WHERE ($1::int IS NULL OR cliente_conta_id = $1::int)
      ORDER BY id LIMIT $2`,
    [conta === null ? null : Number(conta), limite]
  );
  let ok = 0;
  let falhas = 0;
  for (const { id, cliente_conta_id: contaId } of r.rows) {
    const c = await repo.lerCalculo(pool, { id, clienteContaId: contaId });
    const lida = c && (await repo.lerExtracao(pool, { id: c.extracaoId, clienteContaId: contaId, competencia: c.competencia }));
    let situacao;
    if (!c) situacao = "FALHA cálculo ilegível";
    else if (!lida) situacao = "FALHA extração não gravada";
    else {
      try {
        const { sha } = reproduzirCalculoSalvo(c, lida.snapshot);
        situacao = sha === c.resultadoSha256 ? "ok" : "FALHA impressão diferente";
      } catch (err) {
        situacao = `FALHA ${err.code || ""} ${err.message}`;
      }
    }
    situacao === "ok" ? ok++ : falhas++;
    console.log(`calculo ${id} · conta ${contaId} · ${c ? c.competencia : "?"} · ${c ? c.versaoCalculo : "?"} · ${situacao}`);
  }
  console.log(`\n${ok} reproduzido(s), ${falhas} falha(s), de ${r.rows.length}.`);
  await pool.end();
  process.exit(falhas ? 1 : 0);
})().catch(async (err) => {
  console.error("erro:", err.message);
  await pool.end().catch(() => {});
  process.exit(2);
});
