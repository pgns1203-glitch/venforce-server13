// "Conferir cálculo": a conta do gestor ao lado da do Portal. Campo em branco é
// desconhecido (nunca zero); "não considerei" é uma omissão dita. Nada é salvo.
import { useState } from "react";
import { VFButton } from "../../../ui/VFButton/index.js";
import { useComposicao } from "./contexto.jsx";
import { comSinal, moeda, tomDe } from "./partes.jsx";

const ESTADO = {
  sem_divergencia: ["is-success", "Sem divergência"],
  explicada: ["is-success", "Divergência explicada"],
  parcialmente_explicada: ["is-warning", "Parcialmente explicada"],
  dados_insuficientes: ["is-info", "Dados insuficientes"],
  registros_diferentes: ["is-warning", "São registros diferentes"],
  diferenca_identificada: ["is-danger", "Diferença sem explicação"],
};
const LINHAS = [["receita", "Receita"], ["comissao", "Comissões"], ["taxas", "Taxas"], ["frete", "Frete (saldo)"], ["afiliados", "Afiliados"], ["outros", "Outros no repasse"], ["imposto", "Impostos"], ["cmv", "CMV"], ["despesas", "Outras despesas"]];
const numero = (s) => {
  const t = String(s ?? "").replace(/r\$/i, "").trim();
  if (!t) return null;
  const n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) ? n : NaN;
};

export function Conferencia({ alvo }) {
  const ctx = useComposicao();
  const [campos, setCampos] = useState({});
  const [resultado, setResultado] = useState("");
  const [resposta, setResposta] = useState(null);
  const [erro, setErro] = useState(null);
  const [enviando, setEnviando] = useState(false);
  const mudar = (id, novo) => { setCampos((c) => ({ ...c, [id]: { ...c[id], ...novo } })); setResposta(null); };
  const entradas = Object.entries(campos).flatMap(([id, c]) => {
    if (c.omitido) return [[id, { naoConsiderado: true }]];
    const texto = String(c.texto || "").trim();
    const ehPct = texto.endsWith("%");
    const n = numero(ehPct ? texto.slice(0, -1) : texto);
    return n === null ? [] : [[id, ehPct ? { percentual: n, base: "receita" } : { valor: n }]];
  });
  const invalido = Number.isNaN(numero(resultado)) || entradas.some(([, e]) => Number.isNaN(e.valor) || Number.isNaN(e.percentual));
  const vazio = !entradas.length && numero(resultado) === null;

  async function conferir(e) {
    e.preventDefault();
    setEnviando(true);
    setErro(null);
    try {
      const r = await ctx.consultar("conferir", { ...alvo, entrada: { linhas: Object.fromEntries(entradas), resultado: numero(resultado) } });
      setResposta(r.conferencia);
    } catch (err) {
      setErro(err?.message || "Não foi possível conferir.");
    } finally {
      setEnviando(false);
    }
  }
  const por = new Map((resposta?.linhas || []).map((l) => [l.id, l]));
  return (
    <form className="vf-stack vf-stack--sm" onSubmit={conferir} data-testid="conferencia">
      <p className="vf-field__hint">Digite os valores da sua conta (em R$ ou em %, como <code>8%</code> da receita). Deixe em branco o que não souber.</p>
      <div className="vf-table-wrap">
        <table className="vf-table vf-table--compact">
          <thead><tr><th scope="col">Componente</th><th scope="col">Sua conta</th><th scope="col">Não considerei</th><th scope="col" className="vf-num">Portal</th><th scope="col" className="vf-num">Efeito no LC</th></tr></thead>
          <tbody>
            {LINHAS.map(([id, rotulo]) => {
              const l = por.get(id);
              return (
                <tr key={id}>
                  <th scope="row">{rotulo}</th>
                  <td><input className="vf-input vf-input--sm" inputMode="decimal" aria-label={`${rotulo} na sua conta`} value={campos[id]?.texto || ""} disabled={!!campos[id]?.omitido} onChange={(e) => mudar(id, { texto: e.target.value })} /></td>
                  <td>{id !== "receita" && <input type="checkbox" aria-label={`${rotulo}: não considerei`} checked={!!campos[id]?.omitido} onChange={(e) => mudar(id, { omitido: e.target.checked })} />}</td>
                  <td className="vf-num">{l ? moeda(l.portal) : "—"}</td>
                  <td className={`vf-num${tomDe(l?.contribuicao)}`}>{l?.contribuicao ? comSinal(l.contribuicao) : "—"}</td>
                </tr>
              );
            })}
            <tr className="is-total">
              <th scope="row">LC esperado</th>
              <td><input className="vf-input vf-input--sm" inputMode="decimal" aria-label="LC esperado na sua conta" value={resultado} onChange={(e) => { setResultado(e.target.value); setResposta(null); }} /></td>
              <td />
              <td className="vf-num">{resposta ? moeda(resposta.resultadoPortal) : "—"}</td>
              <td className="vf-num">{resposta ? comSinal(resposta.diferenca) : "—"}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="vf-cluster">
        <VFButton type="submit" variant="primary" size="sm" disabled={vazio || invalido || enviando}>{enviando ? "Conferindo…" : "Conferir cálculo"}</VFButton>
        {invalido && <span className="vf-status is-danger">Há um valor inválido.</span>}
        {erro && <span className="vf-status is-danger" role="alert">{erro}</span>}
      </div>
      {resposta && (
        <div className="vf-stack vf-stack--sm" role="status" data-estado={resposta.estado}>
          <p><span className={`vf-status ${ESTADO[resposta.estado][0]}`}>{ESTADO[resposta.estado][1]}</span>{" "}
            {resposta.diferenca !== null && <>Diferença {comSinal(resposta.diferenca)} · explicada {comSinal(resposta.explicada)} · falta explicar {moeda(resposta.residual)}</>}</p>
          {resposta.pista && <p className="vf-field__hint">{resposta.pista.texto}</p>}
          <ul className="vf-fin-comp-eixos">
            {Object.entries(resposta.eixos).map(([k, e]) => <li key={k}><span className={`vf-status ${e.ok === null ? "is-info" : e.ok ? "is-success" : "is-warning"}`}>{{ consistencia: "Soma do Portal", repasse: "Repasse", premissas: "Custo e imposto", comparabilidade: "Registro" }[k]}</span> {e.texto}</li>)}
          </ul>
        </div>
      )}
    </form>
  );
}
