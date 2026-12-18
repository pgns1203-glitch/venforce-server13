// frontend-react/src/hooks/useResumoSalvo.js
//
// O fechamento SALVO da competência, lido da própria entrega
// (GET /entregas-cliente/:id → payload_json). O payload nativo grava o
// `summary` do motor e as `detailedRows` (todas desde 18/11/2026; antes, amostra de 50) — é com eles que a mesa
// mostra o mesmo destaque e a mesma cascata de um processamento em memória,
// sem recalcular nada. Entrega legada sem `summary` → `summary: null` (a
// tela cai na composição gravada em `cards`).

import { useEffect, useState } from "react";
import { buscarEntrega } from "../services/entregasApi.js";

const VAZIO = { carregando: false, summary: null, detailedRows: [], detailedRowsCompletas: false, unmatchedIds: [], metadados: null, cards: [], erro: null };

// `versao` (ex.: updated_at da entrega) relê quando a MESMA entrega muda.
export function useResumoSalvo({ entregaId, habilitado = true, versao = null }) {
  const [estado, setEstado] = useState(VAZIO);
  // Auditoria 17/12/2026: o resumo é guardado com a entrega que o pediu e só
  // é devolvido para ela — trocar de entrega não mostra o anterior nem por
  // um render.
  const chave = habilitado && entregaId != null ? `${entregaId}|${versao ?? ""}` : null;

  useEffect(() => {
    if (!habilitado || entregaId == null) {
      setEstado(VAZIO);
      return undefined;
    }
    const controlador = new AbortController();
    setEstado({ ...VAZIO, chave, carregando: true });
    buscarEntrega(entregaId, { signal: controlador.signal })
      .then((resposta) => {
        if (controlador.signal.aborted) return;
        const payload = resposta?.entrega?.payload_json || {};
        const summary = payload.summary && typeof payload.summary === "object" ? payload.summary : null;
        setEstado({
          chave,
          carregando: false,
          summary,
          detailedRows: Array.isArray(payload.detailedRows) ? payload.detailedRows : [],
          detailedRowsCompletas: payload.detailedRowsCompletas === true,
          unmatchedIds: Array.isArray(payload.unmatchedIds) ? payload.unmatchedIds : [],
          // Documento antigo sem summary: os cards gravados são a composição.
          cards: Array.isArray(payload.cards) ? payload.cards : [],
          // De onde saiu o fechamento (ex.: API Shopee → metadados.shopeeApi.calculoId).
          metadados: payload.metadados && typeof payload.metadados === "object" ? payload.metadados : null,
          erro: null,
        });
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;
        setEstado({ ...VAZIO, chave, erro: err?.message || "Não foi possível ler o fechamento salvo." });
      });
    return () => controlador.abort();
  }, [entregaId, habilitado, versao]);

  if (chave === null) return VAZIO;
  if (estado.chave !== chave) return { ...VAZIO, carregando: true };
  return estado;
}
