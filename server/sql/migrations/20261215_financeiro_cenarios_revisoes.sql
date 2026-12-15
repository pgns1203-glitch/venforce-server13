-- server/sql/migrations/20261215_financeiro_cenarios_revisoes.sql
-- E6 do Financeiro (aprovada em 15/12/2026): duas tabelas NOVAS, aditivas.
-- Nenhuma tabela existente é alterada.
--
-- 1) entregas_cliente_revisoes — histórico de uma entrega ANTES de qualquer
--    substituição do conteúdo (payload_json). O rascunho que era atualizado
--    "no lugar" (legado de planilha, rascunho da API) deixa de se perder: a
--    linha anterior inteira é copiada aqui, no MESMO comando SQL que a
--    substitui (CTE), então nunca existe substituição sem revisão.
--    Chaveada pela entrega (sem cliente_id próprio): o cliente/conta vêm da
--    entrega, e a unificação de clientes não deixa cópia desatualizada.
--    Imutável (trigger recusa UPDATE). Cascata com a entrega (o purge de
--    cliente apaga entrega → revisões; nada fica órfão).
--
-- 2) shopee_fechamento_cenarios — cenários do simulador (E3) e, depois, da
--    simulação de preços (E5). Um cenário é a VERSÃO financeira (cálculo
--    salvo, imutável) + parâmetros esparsos: nunca copia pedidos, extração
--    ou base. O resultado é recalculado pelo motor a partir do cálculo; o
--    resumo gravado serve só para listar/comparar sem recalcular.
--    Só nome e arquivamento mudam depois de criado (trigger).
--
-- Aplicada no boot e na primeira utilização (schemaEnsure.
-- ensureFinanceiroCenariosRevisoesSchema), serializada por advisory lock,
-- DEPOIS de 20261211 (FK para shopee_fechamento_calculos).
-- Rollback: DROP TABLE shopee_fechamento_cenarios, entregas_cliente_revisoes;
-- DROP FUNCTION entregas_cliente_revisao_imutavel(), shopee_cenario_imutavel().

CREATE TABLE IF NOT EXISTS entregas_cliente_revisoes (
  id                  BIGSERIAL PRIMARY KEY,
  entrega_id          INTEGER NOT NULL,
  revisao             INTEGER NOT NULL,
  motivo              TEXT NOT NULL DEFAULT 'substituicao',
  -- cópia da linha ANTERIOR da entrega (o que foi substituído)
  tipo                TEXT,
  titulo              TEXT,
  periodo             TEXT,
  status              TEXT,
  publicado           BOOLEAN,
  cliente_conta_id    INTEGER,
  payload_json        JSONB NOT NULL,
  entrega_atualizada_em TIMESTAMPTZ,
  -- quem substituiu e quando
  substituida_por     INTEGER,
  criado_em           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ecr_revisao_check CHECK (revisao >= 1),
  CONSTRAINT ecr_motivo_check CHECK (char_length(motivo) BETWEEN 1 AND 60),
  CONSTRAINT ecr_entrega_revisao_uniq UNIQUE (entrega_id, revisao)
);

CREATE INDEX IF NOT EXISTS idx_ecr_entrega ON entregas_cliente_revisoes (entrega_id, revisao DESC);

CREATE OR REPLACE FUNCTION entregas_cliente_revisao_imutavel() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'entregas_cliente_revisoes: registro imutavel' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ecr_imutavel ON entregas_cliente_revisoes;
CREATE TRIGGER trg_ecr_imutavel BEFORE UPDATE ON entregas_cliente_revisoes
  FOR EACH ROW EXECUTE FUNCTION entregas_cliente_revisao_imutavel();

CREATE TABLE IF NOT EXISTS shopee_fechamento_cenarios (
  id                  BIGSERIAL PRIMARY KEY,
  calculo_id          BIGINT NOT NULL REFERENCES shopee_fechamento_calculos(id) ON DELETE CASCADE,
  cliente_conta_id    INTEGER NOT NULL,
  competencia         TEXT NOT NULL,
  tipo                TEXT NOT NULL DEFAULT 'fechamento',
  nome                TEXT NOT NULL,
  parametros_json     JSONB NOT NULL,
  versao_simulador    TEXT NOT NULL,
  metodologia         TEXT NOT NULL,
  resumo_json         JSONB NOT NULL,
  resultado_sha256    TEXT NOT NULL,
  criado_por          INTEGER,
  criado_em           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_por      INTEGER,
  atualizado_em       TIMESTAMPTZ,
  arquivado_por       INTEGER,
  arquivado_em        TIMESTAMPTZ,
  CONSTRAINT sfcen_competencia_check CHECK (competencia ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT sfcen_tipo_check CHECK (tipo IN ('fechamento', 'precos')),
  CONSTRAINT sfcen_nome_check CHECK (char_length(btrim(nome)) BETWEEN 1 AND 120),
  CONSTRAINT sfcen_sha_check CHECK (resultado_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT sfcen_parametros_check CHECK (jsonb_typeof(parametros_json) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_sfcen_conta_competencia
  ON shopee_fechamento_cenarios (cliente_conta_id, competencia, criado_em DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sfcen_calculo ON shopee_fechamento_cenarios (calculo_id);

-- Depois de criado, só nome e arquivamento mudam. Versão, parâmetros e
-- resultado são o registro do que foi simulado.
CREATE OR REPLACE FUNCTION shopee_cenario_imutavel() RETURNS trigger AS $$
BEGIN
  IF NEW.calculo_id IS DISTINCT FROM OLD.calculo_id
     OR NEW.cliente_conta_id IS DISTINCT FROM OLD.cliente_conta_id
     OR NEW.competencia IS DISTINCT FROM OLD.competencia
     OR NEW.tipo IS DISTINCT FROM OLD.tipo
     OR NEW.parametros_json IS DISTINCT FROM OLD.parametros_json
     OR NEW.versao_simulador IS DISTINCT FROM OLD.versao_simulador
     OR NEW.metodologia IS DISTINCT FROM OLD.metodologia
     OR NEW.resumo_json IS DISTINCT FROM OLD.resumo_json
     OR NEW.resultado_sha256 IS DISTINCT FROM OLD.resultado_sha256
     OR NEW.criado_por IS DISTINCT FROM OLD.criado_por
     OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
    RAISE EXCEPTION 'shopee_fechamento_cenarios: só nome e arquivamento podem mudar' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sfcen_imutavel ON shopee_fechamento_cenarios;
CREATE TRIGGER trg_sfcen_imutavel BEFORE UPDATE ON shopee_fechamento_cenarios
  FOR EACH ROW EXECUTE FUNCTION shopee_cenario_imutavel();

DO $$
BEGIN
  IF to_regclass('public.entregas_cliente') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ecr_entrega_fk'
  ) THEN
    ALTER TABLE entregas_cliente_revisoes
      ADD CONSTRAINT ecr_entrega_fk
      FOREIGN KEY (entrega_id) REFERENCES entregas_cliente(id) ON DELETE CASCADE;
  END IF;
  IF to_regclass('public.cliente_contas') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sfcen_cliente_conta_fk'
  ) THEN
    ALTER TABLE shopee_fechamento_cenarios
      ADD CONSTRAINT sfcen_cliente_conta_fk
      FOREIGN KEY (cliente_conta_id) REFERENCES cliente_contas(id) ON DELETE CASCADE;
  END IF;
END $$;
