// frontend-react/src/hooks/useVersoesShopee.js
//
// Versões do fechamento Shopee via API (GET .../versoes): os cálculos salvos
// da Conta/competência, quem salvou e quando, e o que está salvo hoje
// (incluindo se é um rascunho legado de planilha). Só leitura do PostgreSQL —
// nunca consulta a Shopee.
//
// Auditoria 17/12/2026: a lista da competência anterior seguia no estado
// durante o carregamento da nova, e a mesa pedia o cálculo vigente ANTERIOR
// com a competência nova. A lista agora é guardada com a chave do contexto e
// só é devolvida para ele.

import { useCallback, useEffect, useState } from "react";
import { listarVersoesShopeeApi } from "../services/fechamentoShopeeApi.js";

const VAZIO = { chave: null, carregando: false, dados: null, erro: null };

export function useVersoesShopee({ clienteSlug, clienteContaId, periodo, habilitado = true }) {
  const [estado, setEstado] = useState(VAZIO);
  const [rodada, setRodada] = useState(0);
  const ativo = !!(habilitado && clienteSlug && clienteContaId && /^\d{4}-\d{2}$/.test(String(periodo || "")));
  const chave = ativo ? `${clienteSlug}|${clienteContaId}|${periodo}` : null;

  useEffect(() => {
    if (!chave) {
      setEstado(VAZIO);
      return undefined;
    }
    const controlador = new AbortController();
    // Recarregar o MESMO contexto mantém a lista dele; contexto novo começa vazio.
    setEstado((atual) => (atual.chave === chave ? { ...atual, carregando: true, erro: null } : { chave, carregando: true, dados: null, erro: null }));
    Promise.resolve(listarVersoesShopeeApi({ clienteSlug, clienteContaId, periodo }, { signal: controlador.signal }))
      .then((dados) => {
        if (controlador.signal.aborted) return;
        setEstado({ chave, carregando: false, dados: dados && Array.isArray(dados.versoes) ? dados : { versoes: [], entregaAtual: null }, erro: null });
      })
      .catch((err) => {
        if (controlador.signal.aborted || err?.name === "AbortError") return;
        setEstado({ chave, carregando: false, dados: null, erro: err });
      });
    return () => controlador.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave, rodada]);

  const recarregar = useCallback(() => setRodada((n) => n + 1), []);
  const doContexto = chave !== null && estado.chave === chave;
  return {
    carregando: chave !== null && (!doContexto || estado.carregando),
    dados: doContexto ? estado.dados : null,
    erro: doContexto ? estado.erro : null,
    recarregar,
  };
}
