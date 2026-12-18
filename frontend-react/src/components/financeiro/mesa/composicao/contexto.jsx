// Contexto da composição: identidade do fechamento em tela + a ficha aberta.
// Trocar cliente, conta, competência, versão ou visão muda a `chave`: fichas e
// respostas do contexto anterior são descartadas.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { consultarComposicao, origemDaComposicao } from "../../../../services/composicaoShopeeApi.js";
import { FichaPedido } from "./FichaPedido.jsx";

const Contexto = createContext(null);
// Fora do fechamento Shopee pela API (Mercado Livre, planilha) é null.
export const useComposicao = () => useContext(Contexto);

export function ComposicaoProvider({ clienteSlug, clienteContaId, periodo, processamento, children }) {
  const origem = useMemo(() => origemDaComposicao(processamento), [processamento]);
  const sha = processamento?.resultadoSha256 || null;
  const chave = origem && clienteSlug && clienteContaId ? JSON.stringify([clienteSlug, clienteContaId, periodo, origem, sha]) : null;
  const [ficha, setFicha] = useState(null); // { chave, pedido, aba, lista }
  // Camada desligada no servidor (ou servidor anterior a ela): a mesa volta
  // sozinha à lista e à expansão de sempre.
  const [indisponivel, setIndisponivel] = useState(false);
  const consultar = useCallback(
    (acao, corpo, opcoes) =>
      consultarComposicao(acao, { clienteSlug, clienteContaId, periodo, origem, ...(sha ? { resultadoSha256: sha } : {}), ...corpo }, opcoes).catch((err) => {
        if (err?.codigo === "COMPOSICAO_DESLIGADA" || (err?.status === 404 && err?.codigo === "erro_api")) setIndisponivel(true);
        throw err;
      }),
    // `chave` resume todos os campos acima.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chave],
  );
  const abrirFicha = useCallback((pedido, { aba = "composicao", lista = null } = {}) => setFicha({ chave, pedido, aba, lista }), [chave]);
  const valor = useMemo(() => (chave && !indisponivel ? { chave, consultar, abrirFicha } : null), [chave, indisponivel, consultar, abrirFicha]);
  const aberta = ficha && ficha.chave === chave ? ficha : null;
  return (
    <Contexto.Provider value={valor}>
      {children}
      {valor && aberta && (
        <FichaPedido
          key={chave}
          pedido={aberta.pedido}
          abaInicial={aberta.aba}
          lista={aberta.lista}
          onTrocar={(pedido) => setFicha({ ...aberta, pedido })}
          onClose={() => setFicha(null)}
        />
      )}
    </Contexto.Provider>
  );
}

// Uma consulta por vez por componente: a anterior é cancelada e nunca pinta.
export function useConsultaComposicao(acao, corpo, { habilitado = true, atraso = 0 } = {}) {
  const ctx = useComposicao();
  const pedido = JSON.stringify(corpo ?? {});
  const id = ctx && habilitado ? `${ctx.chave}|${acao}|${pedido}` : null;
  const [estado, setEstado] = useState({ id: null, dados: null, erro: null });
  const [tentativa, setTentativa] = useState(0);
  const consultar = ctx?.consultar;
  useEffect(() => {
    if (!id) return undefined;
    const controlador = new AbortController();
    const rodar = () =>
      consultar(acao, JSON.parse(pedido), { signal: controlador.signal })
        .then((dados) => { if (!controlador.signal.aborted) setEstado({ id, dados, erro: null }); })
        .catch((erro) => { if (!controlador.signal.aborted) setEstado({ id, dados: null, erro }); });
    const timer = atraso ? setTimeout(rodar, atraso) : null;
    if (!timer) rodar();
    return () => { clearTimeout(timer); controlador.abort(); };
  }, [id, acao, pedido, consultar, atraso, tentativa]);
  const atual = estado.id === id;
  const mesmoContexto = !!ctx && !!estado.id && estado.id.startsWith(`${ctx.chave}|${acao}|`);
  return {
    dados: atual ? estado.dados : null,
    // Página anterior enquanto a próxima carrega (só dentro do mesmo contexto).
    anterior: mesmoContexto ? estado.dados : null,
    erro: atual ? estado.erro : null,
    carregando: !!id && !atual,
    tentarDeNovo: () => { setEstado({ id: null, dados: null, erro: null }); setTentativa((n) => n + 1); },
  };
}
