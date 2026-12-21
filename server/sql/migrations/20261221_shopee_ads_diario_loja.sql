-- server/sql/migrations/20261221_shopee_ads_diario_loja.sql
-- Loja de origem de cada dia de Shopee Ads. A Conta pode passar a representar
-- outra loja (correção de vínculo): sem a loja gravada na linha, o Ads da loja
-- anterior continuaria entrando nos fechamentos da nova.
--
-- shop_id NULL = loja desconhecida: a linha é preservada, mas não é servida (o
-- dia é consultado de novo). Linhas antigas só recebem loja com procedência
-- comprovada: a loja da Conta é a do grant Marketing que existia quando o dia
-- foi coletado (autorizado antes da coleta). Reaplicar nunca rotula linha
-- antiga com uma loja autorizada depois dela.
--
-- Aditiva e idempotente; aplicada junto com 20261216 (primeira utilização).
-- Rollback: ALTER TABLE shopee_ads_diario DROP COLUMN shop_id;

ALTER TABLE shopee_ads_diario ADD COLUMN IF NOT EXISTS shop_id TEXT;

DO $$
BEGIN
  IF to_regclass('public.shopee_grants') IS NOT NULL AND to_regclass('public.cliente_contas') IS NOT NULL THEN
    UPDATE shopee_ads_diario a
       SET shop_id = g.shop_id::text
      FROM shopee_grants g
      JOIN cliente_contas cc ON cc.id = g.cliente_conta_id AND cc.external_account_id = g.shop_id::text
     WHERE a.shop_id IS NULL
       AND g.cliente_conta_id = a.cliente_conta_id
       AND g.ambiente = 'live' AND g.app = 'marketing'
       AND g.authorized_at <= a.coletado_em;
  END IF;
END $$;
