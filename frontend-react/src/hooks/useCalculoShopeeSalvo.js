// frontend-react/src/hooks/useCalculoShopeeSalvo.js
//
// Fechamento Shopee via API SALVO: reabre o cálculo gravado
// (GET .../shopee/fechamento-api/calculos/:id). O servidor recalcula da
// extração gravada com a base CONGELADA e confere a impressão — a tela mostra
// os mesmos números que foram salvos, com o Excel junto, sem consultar a
// Shopee. Falha (motor que não reproduz, conta fora do piloto) → `erro`, e a
// mesa cai no resumo gravado na própria entrega.

import { useEffect, useState } from "react";
import { obterCalculoShopeeApi } from "../services/fechamentoShopeeApi.js";

const VAZIO = { carregando: false, dados: null, erro: null };

export function useCalculoShopeeSalvo({ clienteSlug, clienteContaId, periodo, calculoId, habilitado = true }) {
  const [estado, setEstado] = useState(VAZIO);
  const ativo = !!(habilitado && clienteSlug && clienteContaId && periodo && calculoId);
  // Guardado com o contexto que o pediu (auditoria 17/12/2026).
  const chave = ativo ? `${clienteSlug}|${clienteContaId}|${periodo}|${calculoId}` : null;

  useEffect(() => {
    if (!ativo) {
      setEstado(VAZIO);
      return undefined;
    }
    const controlador = new AbortController();
    setEstado({ chave, carregando: true, dados: null, erro: null });
    obterCalculoShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId }, { signal: controlador.signal })
      .then((dados) => {
        if (!controlador.signal.aborted) setEstado({ chave, carregando: false, dados, erro: null });
      })
      .catch((err) => {
        if (controlador.signal.aborted || err?.name === "AbortError") return;
        setEstado({ chave, carregando: false, dados: null, erro: err });
      });
    return () => controlador.abort();
  }, [ativo, clienteSlug, clienteContaId, periodo, calculoId]);

  if (chave === null) return VAZIO;
  if (estado.chave !== chave) return { carregando: true, dados: null, erro: null };
  return { carregando: estado.carregando, dados: estado.dados, erro: estado.erro };
}
