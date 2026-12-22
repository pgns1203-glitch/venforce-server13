const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizarFonte, fonteDaBase } = require("../server/services/bases/fonteSheets");
const fonte = { marketplace: "meli", id: "ID", custo: "Custo", embalagem: "Emb" };
const item = { produto_id: "MLB123", sku: "Azul" };
const cab = ["ID", "Custo", "Emb"];
const ler = (...linhas) => normalizarFonte([cab, ...linhas], fonte, [item]);

test("configuração separada por base, slug e marketplace", () => {
  const json = JSON.stringify({ 3: { ...fonte, slug: "teste", planilha: "abc", aba: "A" } });
  const base = { id: 3, slug: "teste", marketplace: "meli" };
  assert.ok(fonteDaBase(base, json));
  for (const campo of ["id", "slug", "marketplace"])
    assert.equal(fonteDaBase({ ...base, [campo]: "outra" }, json), null);
});
test("ML soma embalagem por cabeçalho e não fornece imposto", () => {
  const result = normalizarFonte([["Emb","ID","Custo"], [0.1,123,"19,90"]], fonte, [item]);
  assert.deepEqual(result.dados_importacao[0], { id:"MLB123", custo:20, imposto:null, sku_id:undefined, id_model:undefined });
});
test("IDs duplicados, custos inválidos, ausentes e desconhecidos não entram", () => {
  const result = ler([123,10,0],["MLB123",12,0],[999,10,0]);
  assert.equal(result.dados_importacao.length, 0);
  assert.equal(result.pendencias.length, 3);
  for (const valor of [0,-1,"","1.222",true,"#REF!",null]) assert.equal(ler([123,valor,0]).dados_importacao.length,0);
  assert.throws(() => normalizarFonte([["ID","Custo","Custo"], [123,1,2]], fonte, [item]), /Cabeçalho/);
});
test("Shopee distingue modelos e recusa notação científica", () => {
  const config = { marketplace:"shopee", id:"Item", id_model:"Modelo", custo:"Preço" };
  const itens = ["11","12"].map(id_model => ({ produto_id:"123", id_model }));
  const result = normalizarFonte([["Item","Modelo","Preço"],[123,11,2],[123,12,3],[123,"1E10",9]],config,itens);
  assert.deepEqual(result.dados_importacao.map(l=>l.id_model), ["11","12"]);
  assert.equal(result.pendencias.length,1);
});
test("TikTok usa SKU ID textual longo e rejeita número impreciso", () => {
  const config = { marketplace:"tiktok", sku_id:"SKU", custo:"C" };
  const sku_id = "1234567890123456789";
  const result = normalizarFonte([["SKU","C"],[sku_id,2],[Number(sku_id),5]], config, [{sku_id,produto_id:"9"}]);
  assert.equal(result.dados_importacao.length,1);
  assert.equal(result.dados_importacao[0].sku_id,sku_id);
});
test("SKU textual só vincula um único cadastro", () => {
  const config = { marketplace:"meli", sku:"Código", custo:"C" };
  const rows = [["Código","C"],["Azul",20]];
  assert.equal(normalizarFonte(rows,config,[item]).dados_importacao.length,1);
  assert.equal(normalizarFonte(rows,config,[item,item]).dados_importacao.length,0);
});
