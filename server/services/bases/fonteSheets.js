"use strict";

// Fonte somente leitura. Nenhuma linha da planilha é usada como SQL ou como URL.
function falha(message) {
  const err = new Error(message);
  err.fonteInvalida = true;
  throw err;
}

function fonteDaBase(base, json = process.env.BASES_SHEETS_FONTES) {
  if (!json) return null;
  const fontes = JSON.parse(json);
  const fonte = fontes[String(base.id)];
  if (!fonte || fonte.slug !== base.slug || fonte.marketplace !== base.marketplace) return null;
  if (!/^[\w-]+$/.test(fonte.planilha || "") || !fonte.aba || typeof fonte.aba !== "string") {
    falha("Confira a configuração da fonte desta base.");
  }
  return fonte;
}

function identificador(valor) {
  if (typeof valor === "number") return Number.isSafeInteger(valor) && valor >= 0 ? String(valor) : "";
  if (typeof valor !== "string") return "";
  const texto = valor.trim();
  return /^[0-9]+(?:[.,][0-9]+)?e[+-]?\d+$/i.test(texto) ? "" : texto;
}

function centavos(valor) {
  if (typeof valor === "string" && !/^\d+([,.]\d{1,2})?$/.test(valor.trim())) return null;
  if (!["string", "number"].includes(typeof valor)) return null;
  const n = Number(String(valor).replace(",", ".")) * 100;
  const inteiro = Math.round(n);
  return inteiro > 0 && Number.isSafeInteger(inteiro) && Math.abs(n - inteiro) < 1e-6 ? inteiro : null;
}

function normalizarFonte(rows, fonte, custos) {
  if (!Array.isArray(rows) || rows.length < 2) falha("A aba não contém dados.");
  if (rows.length > 10001) falha("O piloto aceita até 10 mil linhas. Divida a aba.");
  const mp = fonte.marketplace;
  const porSku = !!fonte.sku;
  const campos = porSku ? ["sku"] : mp === "tiktok" ? ["sku_id"] :
    mp === "shopee" && fonte.id_model ? ["id", "id_model"] : ["id"];
  campos.push("custo");
  if (fonte.embalagem) campos.push("embalagem");
  const cab = rows[0].map(v => String(v).trim());
  const pos = {};
  for (const campo of campos) {
    const nome = fonte[campo];
    const i = cab.indexOf(nome);
    if (!nome || i < 0 || cab.lastIndexOf(nome) !== i || Object.values(pos).includes(i))
      falha("Cabeçalho ausente, duplicado ou reutilizado para " + campo + ". Revise o mapeamento.");
    pos[campo] = i;
  }
  function chave(id, model, skuId, sku) {
    if (porSku) return identificador(sku);
    if (mp === "tiktok") return identificador(skuId);
    const valor = identificador(id).toUpperCase();
    if (mp === "meli") return /^(MLBU?)?\d+$/.test(valor) ? valor.replace(/^(\d+)$/, "MLB$1") : "";
    if (mp !== "shopee" || !/^\d+$/.test(valor)) return "";
    const mod = identificador(model);
    if (model != null && String(model).trim() && !/^\d+$/.test(mod)) return "";
    return valor + "|" + mod;
  }
  const indice = new Map();
  for (const c of custos) {
    const k = chave(c.produto_id, c.id_model, c.sku_id, c.sku);
    if (k) indice.set(k, indice.has(k) ? null : c);
  }
  const candidatos = new Map();
  const pendencias = [];
  const vistos = new Map();
  rows.slice(1).forEach((row, i) => {
    if (!row.some(v => String(v ?? "").trim())) return;
    const linha = i + 2;
    const rejeitar = motivo => pendencias.push({ linha, motivo });
    if (porSku && typeof row[pos.sku] !== "string") return rejeitar("Formate o SKU como texto");
    const k = chave(row[pos.id], row[pos.id_model], row[pos.sku_id], row[pos.sku]);
    if (!k) return rejeitar("Identificador ausente ou impreciso");
    if (vistos.has(k)) {
      if (candidatos.delete(k)) pendencias.push({ linha: vistos.get(k), motivo: "Duplicado" });
      return rejeitar("Duplicado");
    }
    vistos.set(k, linha);
    const item = indice.get(k);
    if (!item) return rejeitar(item === null ? "Correspondência ambígua" : "Sem vínculo na base");
    if (mp === "meli" && !/^MLBU?\d+$/.test(item.produto_id)) return rejeitar("ID legado na base");
    if (mp === "tiktok" ? !item.sku_id : !item.produto_id) return rejeitar("Cadastro incompleto");
    const preco = centavos(row[pos.custo]);
    const extra = row[pos.embalagem];
    const embalagem = !fonte.embalagem || /^0([.,]0{1,2})?$/.test(String(extra)) ? 0 : centavos(extra);
    if (preco == null || embalagem == null || !Number.isSafeInteger(preco + embalagem))
      return rejeitar("Custo ou embalagem inválido");
    candidatos.set(k, { id: item.produto_id, id_model: item.id_model, sku_id: item.sku_id,
      custo: (preco + embalagem) / 100, imposto: null });
  });
  return { ok: true, marketplace: mp, dados_importacao: [...candidatos.values()],
    resumo: { linhas_lidas: rows.length - 1, linhas_ignoradas: pendencias.length }, pendencias };
}

async function lerFonte(fonte) {
  const { google } = require("googleapis");
  const auth = new google.auth.GoogleAuth({
    credentials: JSON.parse(process.env.BASES_SHEETS_CREDENCIAIS),
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });
  const sheets = google.sheets({ version: "v4", auth });
  const { data } = await sheets.spreadsheets.values.get({
    spreadsheetId: fonte.planilha,
    range: "'" + fonte.aba.replace(/'/g, "''") + "'!A:AZ",
    valueRenderOption: "UNFORMATTED_VALUE",
  }, { maxContentLength: 8000000, timeout: 15000, retry: false });
  return data.values;
}

module.exports = { fonteDaBase, normalizarFonte, lerFonte };
