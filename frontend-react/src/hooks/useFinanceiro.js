// frontend-react/src/hooks/useFinanceiro.js
// Mesmo padrão de useVisao.js: um único fetch por troca de operação/período
// (o backend já compõe resultado+conciliação+relatórios numa chamada),
// guarda de sequência contra resposta antiga sobrescrever contexto novo.
//
// Auditoria 17/12/2026: os dados ficavam no estado ao trocar de conta ou de
// competência e, enquanto o pedido novo não voltava, a mesa mostrava o
// fechamento ANTERIOR com o rótulo do contexto novo. Agora a leitura guarda a
// CHAVE do contexto que a pediu (cliente|conta|competência) e só é devolvida
// se for a do contexto em tela — no MESMO render da troca, sem esperar efeito.

import { useEffect, useRef, useState } from "react";
import { obterFinanceiro } from "../services/financeiroApi.js";
import { ApiError } from "../services/apiClient.js";
import { lerPeriodoDaUrl, escreverPeriodoNaUrl } from "../utils/periodoUrl.js";

function normalizarErro(err) {
  if (err instanceof ApiError) return { codigo: err.codigo, mensagem: err.message, status: err.status };
  return { codigo: "desconhecido", mensagem: err?.message || "Erro inesperado.", status: 0 };
}

export function chaveDoContextoFinanceiro({ clienteSlug, clienteContaId, periodo }) {
  if (!clienteSlug || !clienteContaId || !periodo) return null;
  return `${clienteSlug}|${clienteContaId}|${periodo}`;
}

// A resposta tem de ser do contexto pedido (defesa contra proxy/cache trocado).
function respostaDoContexto(payload, { clienteContaId, periodo }) {
  const ctx = payload?.contexto;
  if (!ctx) return true; // contrato antigo sem eco do contexto
  if (ctx.clienteContaId != null && Number(ctx.clienteContaId) !== Number(clienteContaId)) return false;
  if (ctx.periodo && ctx.periodo !== periodo) return false;
  return true;
}

const LEITURA_VAZIA = { chave: null, dados: null, erro: null, carregando: false };

export function useFinanceiro({ clienteSlug, clienteContaId, pronta }) {
  const [periodo, setPeriodo] = useState(() => lerPeriodoDaUrl());
  const [leitura, setLeitura] = useState(LEITURA_VAZIA);
  // Convergência #3 — depois que o <NovoFechamento> salva uma entrega, esta
  // leitura precisa ser refeita. Bumpar o nonce é um refetch autoritativo do
  // MESMO contexto (os dados dele seguem visíveis enquanto relê).
  const [nonce, setNonce] = useState(0);

  const seqRef = useRef(0);
  const abortRef = useRef(null);
  const chave = pronta ? chaveDoContextoFinanceiro({ clienteSlug, clienteContaId, periodo }) : null;

  useEffect(() => {
    escreverPeriodoNaUrl(periodo);
  }, [periodo]);

  useEffect(() => {
    if (!chave) {
      ++seqRef.current;
      abortRef.current?.abort();
      setLeitura(LEITURA_VAZIA);
      return undefined;
    }

    const seq = ++seqRef.current;
    abortRef.current?.abort();
    const controlador = new AbortController();
    abortRef.current = controlador;

    // Mesmo contexto (recarregar): mantém os dados dele durante a releitura.
    // Contexto novo: começa vazio — nada do anterior é reaproveitado.
    setLeitura((atual) => (atual.chave === chave ? { ...atual, erro: null, carregando: true } : { chave, dados: null, erro: null, carregando: true }));

    obterFinanceiro(clienteSlug, { clienteContaId, periodo, signal: controlador.signal })
      .then((payload) => {
        if (seq !== seqRef.current) return;
        if (!respostaDoContexto(payload, { clienteContaId, periodo })) {
          setLeitura({ chave, dados: null, erro: { codigo: "contexto_divergente", mensagem: "A resposta não corresponde à conta e competência em tela. Recarregue a página.", status: 0 }, carregando: false });
          return;
        }
        setLeitura({ chave, dados: payload, erro: null, carregando: false });
      })
      .catch((err) => {
        if (err?.name === "AbortError" || seq !== seqRef.current) return;
        setLeitura({ chave, dados: null, erro: normalizarErro(err), carregando: false });
      });

    return () => controlador.abort();
    // `chave` resume cliente+conta+período; os valores crus só vão no pedido.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave, nonce]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const doContexto = chave !== null && leitura.chave === chave;
  const dados = doContexto ? leitura.dados : null;
  const erro = doContexto ? leitura.erro : null;
  const carregando = chave !== null && (!doContexto || leitura.carregando);

  return {
    periodo,
    setPeriodo,
    dados,
    carregando,
    erro,
    // A leitura em tela é a do contexto em tela e já voltou do servidor.
    contextoValidado: doContexto && !!leitura.dados && !leitura.carregando,
    recarregar: () => setNonce((n) => n + 1),
  };
}
