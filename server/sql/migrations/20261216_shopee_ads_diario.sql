-- server/sql/migrations/20261216_shopee_ads_diario.sql
-- Ads automático do Financeiro Shopee (autorizada em 15/12/2026): histórico
-- DIÁRIO do investimento consumido em Shopee Ads, por Conta, gravado a partir
-- de ads.get_all_cpc_ads_daily_performance (campo `expense`, grant Marketing).
--
-- Só tabelas NOVAS (aditivo); nenhuma tabela existente é alterada.
--
-- 1) shopee_ads_diario — uma linha por Conta+dia que a Shopee DEVOLVEU.
--    Dia devolvido com expense 0 = zero confirmado pela Shopee. Dia sem linha
--    = desconhecido (falha, histórico fora da janela da Shopee, ainda não
--    consultado): NUNCA é tratado como zero. Chave (conta, data) torna a
--    gravação idempotente (UPSERT). Chaveada só pela Conta: não há como um
--    valor vazar entre contas, meses ou marketplaces.
-- 2) shopee_ads_coletas — último resultado de consulta por Conta+competência
--    (sucesso, erro, histórico indisponível), para não repetir chamadas à
--    Shopee sem necessidade e para distinguir "falhou" de "zero".
--
-- Aplicada na primeira utilização (schemaEnsure.ensureShopeeAdsDiarioSchema),
-- serializada por advisory lock.
-- Rollback: DROP TABLE shopee_ads_coletas, shopee_ads_diario;

CREATE TABLE IF NOT EXISTS shopee_ads_diario (
  cliente_conta_id  INTEGER NOT NULL,
  data              DATE NOT NULL,
  investimento      NUMERIC(14,2) NOT NULL,
  gmv_ads           NUMERIC(14,2),
  pedidos_ads       INTEGER,
  cliques           INTEGER,
  impressoes        INTEGER,
  coletado_em       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_em     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT shopee_ads_diario_pk PRIMARY KEY (cliente_conta_id, data),
  CONSTRAINT shopee_ads_diario_inv_check CHECK (investimento >= 0)
);

CREATE TABLE IF NOT EXISTS shopee_ads_coletas (
  cliente_conta_id  INTEGER NOT NULL,
  competencia       TEXT NOT NULL,
  status            TEXT NOT NULL,
  codigo            TEXT,
  dias_devolvidos   INTEGER,
  tentado_em        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sucesso_em        TIMESTAMPTZ,
  CONSTRAINT shopee_ads_coletas_pk PRIMARY KEY (cliente_conta_id, competencia),
  CONSTRAINT shopee_ads_coletas_comp_check CHECK (competencia ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT shopee_ads_coletas_status_check CHECK (status IN ('ok', 'erro', 'historico_indisponivel', 'sem_permissao'))
);

DO $$
BEGIN
  IF to_regclass('public.cliente_contas') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'shopee_ads_diario_conta_fk'
  ) THEN
    ALTER TABLE shopee_ads_diario ADD CONSTRAINT shopee_ads_diario_conta_fk
      FOREIGN KEY (cliente_conta_id) REFERENCES cliente_contas(id) ON DELETE CASCADE;
  END IF;
  IF to_regclass('public.cliente_contas') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'shopee_ads_coletas_conta_fk'
  ) THEN
    ALTER TABLE shopee_ads_coletas ADD CONSTRAINT shopee_ads_coletas_conta_fk
      FOREIGN KEY (cliente_conta_id) REFERENCES cliente_contas(id) ON DELETE CASCADE;
  END IF;
END $$;
