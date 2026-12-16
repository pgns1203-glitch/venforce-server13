// server/tests/financeiroBibliotecaRotas.test.js
// Trava os portões da Biblioteca Financeira: toda rota passa por autenticação,
// acesso às automações e cliente NA CARTEIRA (o mesmo da leitura de entregas
// e contas). Sem eles, uma rota nova ampliaria o acesso.
const assert = require("assert");
const router = require("../routes/financeiroBibliotecaRoutes");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");

const rotas = router.stack.filter((l) => l.route).map((l) => ({
  caminho: l.route.path,
  metodos: Object.keys(l.route.methods),
  pilha: l.route.stack.map((s) => s.handle),
}));
const esperadas = [
  "get /financeiro/biblioteca/:cliente",
  "post /financeiro/biblioteca/:cliente/pastas",
  "patch /financeiro/biblioteca/:cliente/pastas/:pastaId",
  "put /financeiro/biblioteca/:cliente/itens",
];
assert.deepStrictEqual(rotas.map((r) => `${r.metodos.join(",")} ${r.caminho}`).sort(), [...esperadas].sort(), "rotas da Biblioteca");
for (const r of rotas) {
  assert.strictEqual(r.pilha[0], authMiddleware, `${r.caminho}: authMiddleware primeiro`);
  assert.strictEqual(r.pilha[1], requireAutomacoesAccess, `${r.caminho}: requireAutomacoesAccess`);
  assert.strictEqual(r.pilha[2].name, "carteiraClienteGuard", `${r.caminho}: cliente na carteira`);
  assert.ok(r.caminho.startsWith("/financeiro/biblioteca/:cliente"), `${r.caminho}: cliente na rota (o guard lê dela)`);
}
console.log(`financeiroBibliotecaRotas.test.js: ${rotas.length} rotas com os 3 portões OK`);
