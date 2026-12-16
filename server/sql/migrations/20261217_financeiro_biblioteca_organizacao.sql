-- server/sql/migrations/20261217_financeiro_biblioteca_organizacao.sql
-- Biblioteca Financeira (autorizada em 16/12/2026): ORGANIZAÇÃO dos documentos
-- financeiros já salvos, para todos os marketplaces. Guarda só metadados de
-- organização — nunca pedidos, cálculos, snapshots ou valores.
--
-- Só tabelas NOVAS (aditivo); nenhuma tabela existente é alterada. Apagar ou
-- arquivar aqui não toca em entregas_cliente, nos cálculos salvos nem nos
-- cenários: arquivar só tira o item das pastas da Biblioteca.
--
-- 1) financeiro_biblioteca_pastas — pastas criadas pela equipe para um
--    cliente (aninháveis). Sempre de UM cliente: pasta e pasta-pai do mesmo
--    cliente (garantido no serviço; a FK composta abaixo reforça no banco).
-- 2) financeiro_biblioteca_itens — onde um documento salvo está organizado
--    (pasta do cliente ou nenhuma) e se foi arquivado na Biblioteca.
--    `item_tipo` é genérico para servir a qualquer marketplace:
--      'entrega' → fechamento salvo (entregas_cliente.id; MELI, Shopee, ...)
--      'cenario' → cenário salvo do simulador (shopee_fechamento_cenarios.id)
--    Sem linha = item na organização automática (conta › ano › competência).
--
-- Aplicada na primeira utilização (schemaEnsure.ensureFinanceiroBibliotecaSchema),
-- serializada por advisory lock.
-- Rollback: DROP TABLE financeiro_biblioteca_itens, financeiro_biblioteca_pastas;

CREATE TABLE IF NOT EXISTS financeiro_biblioteca_pastas (
  id              SERIAL PRIMARY KEY,
  cliente_id      INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  pai_id          INTEGER,
  nome            VARCHAR(120) NOT NULL CHECK (length(btrim(nome)) > 0),
  arquivada       BOOLEAN NOT NULL DEFAULT FALSE,
  criado_por      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  criado_em       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_por  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  atualizado_em   TIMESTAMPTZ,
  CONSTRAINT financeiro_biblioteca_pastas_cliente_id_key UNIQUE (cliente_id, id),
  CONSTRAINT financeiro_biblioteca_pastas_pai_mesmo_cliente
    FOREIGN KEY (cliente_id, pai_id) REFERENCES financeiro_biblioteca_pastas (cliente_id, id) ON DELETE CASCADE,
  CONSTRAINT financeiro_biblioteca_pastas_pai_nao_eh_ela CHECK (pai_id IS NULL OR pai_id <> id)
);

CREATE INDEX IF NOT EXISTS idx_financeiro_biblioteca_pastas_cliente
  ON financeiro_biblioteca_pastas (cliente_id, pai_id);

CREATE TABLE IF NOT EXISTS financeiro_biblioteca_itens (
  id              SERIAL PRIMARY KEY,
  cliente_id      INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  item_tipo       VARCHAR(30) NOT NULL CHECK (item_tipo IN ('entrega', 'cenario')),
  item_id         BIGINT NOT NULL,
  pasta_id        INTEGER,
  arquivado       BOOLEAN NOT NULL DEFAULT FALSE,
  atualizado_por  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  atualizado_em   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT financeiro_biblioteca_itens_unico UNIQUE (cliente_id, item_tipo, item_id),
  -- A pasta do item é sempre do MESMO cliente. A aplicação nunca apaga pasta
  -- (só arquiva); se uma pasta for removida (ex.: exclusão permanente do
  -- cliente), a linha de organização vai junto e o documento volta à
  -- organização automática — o documento financeiro em si não é tocado.
  CONSTRAINT financeiro_biblioteca_itens_pasta_mesmo_cliente
    FOREIGN KEY (cliente_id, pasta_id) REFERENCES financeiro_biblioteca_pastas (cliente_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_financeiro_biblioteca_itens_pasta
  ON financeiro_biblioteca_itens (cliente_id, pasta_id);
