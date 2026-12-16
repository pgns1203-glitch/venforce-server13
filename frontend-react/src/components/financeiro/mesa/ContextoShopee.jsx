// frontend-react/src/components/financeiro/mesa/ContextoShopee.jsx
//
// Entrada do fechamento Shopee via API em UMA faixa: conta, conexão, última
// extração, base de custos, fechamento salvo (versões + visão) e a próxima
// ação. Só lê o status — abrir a página nunca inicia uma extração.

import { useEffect, useRef, useState } from "react";
import { formatarDataHora } from "../../../utils/dates.js";

function Fato({ rotulo, valor, tom = null, dica = null, testId }) {
  return (
    <div className={`vf-fin-ctx__fato${tom ? ` is-${tom}` : ""}`} title={dica || undefined} data-testid={testId}>
      <dt>{rotulo}</dt>
      <dd>{valor}</dd>
    </div>
  );
}

export function fatosDoContextoShopee({ statusShopee, ultimaExtracao, processamento }) {
  const st = statusShopee || {};
  const carregando = st.status === "carregando" || st.status === "inativo";
  const conexao = carregando
    ? { valor: "verificando…", tom: null }
    : st.status === "erro"
      ? { valor: "sem acesso", tom: "danger", dica: st.erro?.message }
      : st.appConfigurado && st.autorizada
        ? { valor: `autorizada${st.grant?.shopId ? ` · loja ${st.grant.shopId}` : ""}`, tom: "success" }
        : { valor: !st.appConfigurado ? "app ERP não configurado" : "loja sem autorização", tom: "warning" };
  const ext = processamento?.extracao || ultimaExtracao || null;
  const extracao = ext
    ? {
        valor: `${formatarDataHora(ext.extraidoEm)}${ext.pedidosTotal !== undefined && ext.pedidosTotal !== null ? ` · ${ext.pedidosTotal} pedidos` : ""}`,
        tom: ext.integral === false ? "warning" : null,
        dica: ext.integral === false ? "Extração incompleta" : "Extração gravada: recalcular não consulta a Shopee",
      }
    : { valor: carregando ? "—" : "nenhuma neste mês", tom: null };
  const b = st.base;
  const base = !b
    ? { valor: carregando ? "—" : "—", tom: null }
    : b.vinculada
      ? { valor: b.nome || b.slug || "vinculada", tom: null }
      : { valor: "sem base vinculada", tom: "warning", dica: "Sem base o LC não é calculado (custo ausente não vira zero)" };
  return { conexao, extracao, base };
}

export function ContextoShopee({ conta, fatos, versao = null, principal = null, acoes = [] }) {
  const [menu, setMenu] = useState(false);
  const raiz = useRef(null);
  useEffect(() => {
    if (!menu) return undefined;
    const fora = (e) => {
      if (!raiz.current?.contains(e.target)) setMenu(false);
    };
    const esc = (e) => {
      if (e.key === "Escape") setMenu(false);
    };
    document.addEventListener("mousedown", fora);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", fora);
      document.removeEventListener("keydown", esc);
    };
  }, [menu]);
  const lista = acoes.filter(Boolean);
  return (
    <section className="vf-fin-ctx" aria-label="Contexto do fechamento" data-testid="contexto-shopee">
      <dl className="vf-fin-ctx__fatos">
        <Fato rotulo="Conta" valor={conta || "—"} testId="ctx-conta" />
        <Fato rotulo="Conexão" {...fatos.conexao} testId="ctx-conexao" />
        <Fato rotulo="Última extração" {...fatos.extracao} testId="ctx-extracao" />
        <Fato rotulo="Base de custos" {...fatos.base} testId="ctx-base" />
      </dl>
      {versao ? <div className="vf-fin-ctx__versao">{versao}</div> : null}
      <div className="vf-fin-ctx__acoes" ref={raiz}>
        {principal ? (
          <button type="button" className="vf-btn vf-btn--primary vf-btn--sm" onClick={principal.onClick} disabled={principal.disabled} title={principal.dica || undefined} data-testid="ctx-proxima">
            {principal.rotulo}
          </button>
        ) : null}
        {lista.length ? (
          <>
            <button type="button" className="vf-btn vf-btn--ghost vf-btn--sm vf-btn--icon" aria-haspopup="menu" aria-expanded={menu} aria-label="Mais ações do fechamento" onClick={() => setMenu((v) => !v)}>
              ⋯
            </button>
            {menu ? (
              <ul className="vf-fin-ctx__menu" role="menu">
                {lista.map((a) => (
                  <li key={a.id} role="none">
                    <button
                      type="button"
                      role="menuitem"
                      disabled={a.disabled}
                      title={a.disabled ? a.motivo : a.dica}
                      onClick={() => {
                        setMenu(false);
                        a.onClick();
                      }}
                    >
                      <strong>{a.rotulo}</strong>
                      {a.dica ? <span>{a.disabled && a.motivo ? a.motivo : a.dica}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
