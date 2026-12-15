// frontend-react/src/hooks/useAdsShopee.js
//
// Campo ADS do Fechamento Shopee: o investimento CONSUMIDO em Shopee Ads da
// conta na competência chega sozinho (histórico diário gravado no servidor).
// Mesmo formato do useAdsMercadoAds, para o campo ser o mesmo.
//
// status:
//   "ok"          mês fechado e 100% dos dias cobertos → preenche o campo;
//   "parcial"     há dias, mas não todos (mês aberto ou falha): NÃO preenche;
//   "indisponivel" nada utilizável (sem grant, sem permissão, histórico expirado…);
//   "erro"        a consulta ao servidor falhou.
// Falha ou ausência nunca viram zero: o campo segue manual.

import { useCallback, useEffect, useRef, useState } from "react";
import { obterAdsShopeeApi } from "../services/fechamentoShopeeApi.js";
import { ApiError } from "../services/apiClient.js";
import { formatarValorCampo } from "./useAdsMercadoAds.js";

const INATIVO = { status: "inativo", dados: null, codigo: null, atualizando: false };

export function useAdsShopee({ clienteSlug, clienteContaId, periodo, habilitado }) {
  const [estado, setEstado] = useState(INATIVO);
  const seqRef = useRef(0);
  const abortRef = useRef(null);
  // O servidor só entende competência YYYY-MM (nada de "últimos 30 dias").
  const ativo = !!(habilitado && clienteSlug && clienteContaId && /^\d{4}-(0[1-9]|1[0-2])$/.test(String(periodo || "")));

  const carregar = useCallback(
    (atualizar = false) => {
      if (!ativo) {
        abortRef.current?.abort();
        setEstado(INATIVO);
        return;
      }
      const seq = ++seqRef.current;
      abortRef.current?.abort();
      const controlador = new AbortController();
      abortRef.current = controlador;
      setEstado((e) => (atualizar && e.status === "ok" ? { ...e, atualizando: true } : { ...INATIVO, status: "carregando" }));

      obterAdsShopeeApi({ clienteSlug, clienteContaId, periodo, atualizar }, { signal: controlador.signal })
        .then((r) => {
          if (seq !== seqRef.current) return;
          if (r?.disponivel === true && Number.isFinite(Number(r.investimentoAds))) {
            setEstado({ status: "ok", dados: r, codigo: null, atualizando: false });
          } else if (Number.isFinite(Number(r?.investimentoParcial)) && r.investimentoParcial !== null && r.diasCobertos > 0) {
            setEstado({ status: "parcial", dados: r, codigo: r.codigo || null, atualizando: false });
          } else {
            setEstado({ status: "indisponivel", dados: r || null, codigo: r?.codigo || "ERRO", atualizando: false });
          }
        })
        .catch((err) => {
          if (err?.name === "AbortError" || seq !== seqRef.current) return;
          setEstado({ status: "erro", dados: null, codigo: err instanceof ApiError ? err.codigo || null : err?.codigo || null, atualizando: false });
        });
    },
    [ativo, clienteSlug, clienteContaId, periodo]
  );

  useEffect(() => {
    carregar(false);
    return () => abortRef.current?.abort();
  }, [carregar]);

  const atualizar = useCallback(() => carregar(true), [carregar]);
  const valorCampo = estado.status === "ok" ? formatarValorCampo(estado.dados.investimentoAds) : null;
  return { ...estado, valorCampo, atualizar, origemApi: "shopee_ads" };
}
