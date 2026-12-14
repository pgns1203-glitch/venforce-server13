// frontend-react/src/hooks/useVersoesShopee.js
//
// Versões do fechamento Shopee via API (GET .../versoes): os cálculos salvos
// da Conta/competência, quem salvou e quando, e o que está salvo hoje
// (incluindo se é um rascunho legado de planilha). Só leitura do PostgreSQL —
// nunca consulta a Shopee.

import { useCallback, useEffect, useState } from "react";
import { listarVersoesShopeeApi } from "../services/fechamentoShopeeApi.js";

const VAZIO = { carregando: false, dados: null, erro: null };

export function useVersoesShopee({ clienteSlug, clienteContaId, periodo, habilitado = true }) {
  const [estado, setEstado] = useState(VAZIO);
  const [rodada, setRodada] = useState(0);
  const ativo = !!(habilitado && clienteSlug && clienteContaId && /^\d{4}-\d{2}$/.test(String(periodo || "")));

  useEffect(() => {
    if (!ativo) {
      setEstado(VAZIO);
      return undefined;
    }
    const controlador = new AbortController();
    setEstado((atual) => ({ carregando: true, dados: atual.dados, erro: null }));
    Promise.resolve(listarVersoesShopeeApi({ clienteSlug, clienteContaId, periodo }, { signal: controlador.signal }))
      .then((dados) => {
        if (controlador.signal.aborted) return;
        setEstado({ carregando: false, dados: dados && Array.isArray(dados.versoes) ? dados : { versoes: [], entregaAtual: null }, erro: null });
      })
      .catch((err) => {
        if (controlador.signal.aborted || err?.name === "AbortError") return;
        setEstado({ carregando: false, dados: null, erro: err });
      });
    return () => controlador.abort();
  }, [ativo, clienteSlug, clienteContaId, periodo, rodada]);

  const recarregar = useCallback(() => setRodada((n) => n + 1), []);
  return { ...estado, recarregar };
}
