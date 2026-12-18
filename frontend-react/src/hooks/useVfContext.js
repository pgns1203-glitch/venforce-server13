// frontend-react/src/hooks/useVfContext.js
//
// Ponte React ↔ Shell V3 (Portal/vf-context.js). A Visão (F3.2) e o
// Financeiro (F4.1) são as primeiras ilhas React que precisam do contexto
// operacional — Cliente 360 React (2025) não tinha isso, escolhia cliente
// por um <select> próprio na URL (`?slug=`).
//
// NÃO usa `window.VF.context.subscribe()` diretamente. `window.VF` só passa
// a existir depois que vf-shell.js (script módulo, carregado DEPOIS do
// bundle React nesta página — ver visao.html) termina sua própria execução
// síncrona. Entre a execução do bundle React e a de vf-shell.js o motor JS
// processa a fila de microtasks — e é exatamente aí que o primeiro
// `useEffect` de um componente já montado dispara. Provado nesta unidade:
// num smoke test headless, a MESMA página, na MESMA sessão, ora tinha
// `window.VF.context` disponível a tempo do efeito (contexto chegava a
// READY normalmente), ora não (o efeito rodava com `window.VF` ainda
// `undefined`, nunca se inscrevia, e a Visão ficava travada em BOOT para
// sempre — nenhum erro de console, nenhuma pista visível). Depender da
// ordem de dois `<script type="module">` para isso não é seguro.
//
// A ponte real (MASTER_SPEC §6.5/§15.3, mesmo mecanismo que
// diagnostico-inicial.js e fechamentos-api.js já usam) é o evento DOM
// `vf:context`, que vf-context.js dispara a cada emit() — inclusive o
// primeiro, síncrono, dentro de init(). `document.addEventListener` não
// precisa que `window.VF.context` exista: só precisa que `document` exista,
// o que é sempre verdade. Registrando o listener no CARREGAMENTO do módulo
// (fora de qualquer componente/efeito — ver o `document.addEventListener`
// abaixo, fora de `useVfContext`), a inscrição acontece de forma síncrona,
// como parte da MESMA execução de script que monta o React — antes de
// vf-shell.js sequer começar a rodar. Nenhum emit é perdido.

import { useSyncExternalStore } from "react";

const BOOT_SNAPSHOT = { state: "BOOT", context: null, meta: null, integration: { grant: null, base: null }, error: null };

let ultimoSnapshot = BOOT_SNAPSHOT;
const assinantes = new Set();

if (typeof document !== "undefined") {
  document.addEventListener("vf:context", (event) => {
    ultimoSnapshot = event.detail;
    assinantes.forEach((fn) => fn(ultimoSnapshot));
  });
}

// useSyncExternalStore (auditoria 17/12/2026): a troca de conta/cliente no
// Shell muda o cabeçalho (DOM puro) na hora; com setState em lote o React só
// re-renderizava no quadro seguinte — 1–2 quadros com o cabeçalho na conta
// nova e os números da conta anterior. Atualização de store externo é
// renderizada de forma síncrona, antes da próxima pintura. O snapshot lido é
// sempre o último emitido (listener do módulo, acima), como antes.
const assinar = (fn) => {
  assinantes.add(fn);
  return () => assinantes.delete(fn);
};
const lerSnapshot = () => ultimoSnapshot;

export function useVfContext() {
  return useSyncExternalStore(assinar, lerSnapshot, lerSnapshot);
}

// Açúcar para o caso comum: "estou pronto pra buscar dado desta conta?"
// clienteContaId null enquanto não READY — nunca um id de uma conta que já
// deixou de ser a atual (o snapshot inteiro troca atomicamente).
export function useOperacaoAtual() {
  const snapshot = useVfContext();
  const pronta = snapshot.state === "READY" && !!snapshot.context?.clienteContaId;
  return {
    snapshot,
    pronta,
    clienteId: snapshot.context?.clienteId ?? null,
    clienteSlug: snapshot.context?.clienteSlug ?? null,
    clienteNome: nomeDoCliente(snapshot),
    clienteContaId: snapshot.context?.clienteContaId ?? null,
    marketplace: snapshot.meta?.marketplace ?? null,
  };
}

// Nome amigável do cliente — `snapshot.cliente` (getClienteMeta() em
// vf-context.js, da carteira do Shell). Só vale se for do MESMO cliente do
// contexto; nunca derivado do slug. Ausente → null (a tela mostra "—").
export function nomeDoCliente(snapshot) {
  const cliente = snapshot?.cliente;
  const id = snapshot?.context?.clienteId;
  if (!cliente || id == null || String(cliente.id) !== String(id)) return null;
  return typeof cliente.nome === "string" && cliente.nome.trim() ? cliente.nome.trim() : null;
}
