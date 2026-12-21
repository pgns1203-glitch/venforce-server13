// node --test tests/bases-atualizacao.test.cjs
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");

// Exercita a lógica do script clássico do Portal sem iniciar sessão ou rede.
const src = readFileSync(join(__dirname, "../Portal/bases.js"), "utf8");
const funcoes = ["temImpostoPlanilha", "revisarCustos", "renderPreviewPlanilha",
  "fmtMoedaDrawer", "fmtPercentDrawer"].map(nome => {
  const inicio = src.indexOf("function " + nome + "(");
  assert.ok(inicio >= 0, nome);
  return src.slice(inicio, src.indexOf("\n}", inicio) + 2);
}).join("\n");

function preparar(linhas, atuais = []) {
  const elementos = new Map();
  function obter(id) {
    if (!elementos.has(id)) elementos.set(id, {
      value: "", checked: false, style: {}, querySelector: obter,
    });
    return elementos.get(id);
  }
  const estado = { lote: { linhas }, atuais: new Map(atuais), marketplace: "meli",
    comVariacoes: new Set(), excluidas: new Set(), lidas: linhas.length, ignoradas: 0 };
  const ctx = { PLANILHA_STATE: estado, PLANILHA_PREVIEW_LIMITE: 50,
    document: { getElementById: obter }, confirmarPlanilhaDrawer() {}, escapeHTML: String };
  runInNewContext(funcoes, ctx);
  return { estado, obter, render: ctx.renderPreviewPlanilha };
}

test("imposto vazio preserva, zero explícito altera e ignorar imposto recalcula o lote", () => {
  const { estado, obter, render } = preparar(
    [null, "", 0].map((imposto, chave) => ({ chave, custo: 5, imposto })),
    [0, 1, 2].map(chave => [chave, { custo: "5.00", imposto: 0.05 }]));
  render();
  assert.equal(estado.linhas.length, 1);
  assert.equal(estado.linhas[0].imposto, 0);
  obter("cost-sem-imposto").checked = true;
  render();
  assert.equal(estado.linhas.length, 0);
});

test("Shopee exige Model ID se o item só tem variações", () => {
  const { estado, render } = preparar([{ id: "12", chave: "12|", custo: 15 }]);
  estado.marketplace = "shopee";
  estado.comVariacoes.add("12");
  render();
  assert.equal(estado.linhas.length, 0);
  assert.equal(estado.revisao[0].tipo, "Falta Model ID");
  estado.atuais.set("12|", { custo: 20 });
  render();
  assert.equal(estado.linhas.length, 1);
});

test("seleção atravessa páginas e ações em massa respeitam o filtro", () => {
  const { estado, obter, render } = preparar(
    Array.from({length: 357}, (_, chave) => ({ chave, id: String(chave), custo: 5 })),
    [[0, { custo: 5 }], [1, { custo: 10 }], [2, { custo: 1 }]]);
  render();
  assert.equal(estado.linhas.length, 356);
  const tabela = obter("[data-tabela]");
  const clicar = acao => tabela.onclick({ target: { dataset: { acao } } });
  clicar("limpar");
  for (let i = 0; i < 7; i++) clicar("depois");
  tabela.onchange({ target: { dataset: { indice: "6" }, checked: true } });
  assert.equal(estado.linhas[0].id, "356");
  const filtro = obter("[data-grupo]");
  filtro.value = "Redução";
  filtro.onchange();
  clicar("incluir");
  assert.equal(estado.linhas.length, 2);
  assert.equal(estado.linhas[0].id, "1");
  clicar("retirar");
  assert.equal(estado.linhas.length, 1);
  assert.equal(estado.linhas[0].id, "356");
});
