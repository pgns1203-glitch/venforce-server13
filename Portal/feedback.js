import { vfApi } from "./vf-api.js";
import { config } from "./vf-config.js";
import { format as fmt } from "./vf-format.js";

const TIPOS = Object.freeze({ sugestao: "Sugestão", bug: "Bug", duvida: "Dúvida", outro: "Outro" });
const STATUS = Object.freeze({ novo: "Novo", em_analise: "Em análise", resolvido: "Resolvido", descartado: "Descartado" });
const STATUS_BADGE = Object.freeze({ novo: "is-info", em_analise: "is-warning", resolvido: "is-success", descartado: "" });
const TIPOS_IMAGEM = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_IMAGENS = 5;
const LADO_MAX = 1600;
const MAX_IMAGEM_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const LIMITE_ANEXOS_PARALELO = 4;
const LIMITE_TITULO = { min: 3, max: 120 };
const LIMITE_DESCRICAO = { min: 10, max: 5000 };
const LIMITE_NOTA = 2000;

function el(tag, className, texto) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (texto !== undefined && texto !== null) node.textContent = String(texto);
  return node;
}

function limpar(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function errorMessage(error, fallback) {
  if (error && typeof error.message === "string" && error.message.trim()) return error.message;
  return fallback;
}

function lerToken() {
  try {
    return localStorage.getItem("vf-token") || "";
  } catch {
    return "";
  }
}

function papelUsuario() {
  try {
    const raw = localStorage.getItem("vf-user");
    const user = raw ? JSON.parse(raw) : null;
    return String((user && user.role) || "").toLowerCase();
  } catch {
    return "";
  }
}

function rotuloTipo(tipo) {
  return TIPOS[tipo] || String(tipo || "Outro");
}

function rotuloStatus(status) {
  return STATUS[status] || String(status || "Novo");
}

function classeBadgeStatus(status) {
  const extra = STATUS_BADGE[status];
  return extra ? `vf-badge ${extra}` : "vf-badge";
}

/* ── Contexto automático ─────────────────────────────────────────────────── */

function origemAtual() {
  let origem = "";
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has("origem")) {
      origem = String(params.get("origem") || "").trim();
    } else if (document.referrer) {
      const refUrl = new URL(document.referrer);
      if (refUrl.origin === window.location.origin) {
        const partes = refUrl.pathname.split("/").filter(Boolean);
        const nome = partes.length ? partes[partes.length - 1] : "";
        if (nome) {
          try {
            origem = decodeURIComponent(nome);
          } catch {
            origem = nome;
          }
        }
      }
    }
  } catch {
    origem = "";
  }
  return Array.from(origem).slice(0, 300).join("");
}

function viewportAtual() {
  return `${window.innerWidth}x${window.innerHeight}`;
}

/* ── Elementos ───────────────────────────────────────────────────────────── */

const form = document.getElementById("feedback-form");
const fieldset = document.getElementById("feedback-fieldset");
const tituloInput = document.getElementById("feedback-titulo");
const descricaoInput = document.getElementById("feedback-descricao");
const descricaoContador = document.getElementById("feedback-descricao-contador");
const botaoEnviar = document.getElementById("feedback-enviar");
const formStatus = document.getElementById("feedback-status");
const formErro = document.getElementById("feedback-erro");
const arquivoInput = document.getElementById("feedback-imagens");
const botaoEscolher = document.getElementById("feedback-escolher-imagens");
const dropzone = document.getElementById("feedback-dropzone");
const miniaturasEl = document.getElementById("feedback-miniaturas");
const imagensContagem = document.getElementById("feedback-imagens-contagem");
const imagensAviso = document.getElementById("feedback-imagens-aviso");
const contextoOrigem = document.getElementById("feedback-contexto-origem");
const contextoViewport = document.getElementById("feedback-contexto-viewport");
const contextoUa = document.getElementById("feedback-contexto-ua");

const abas = {
  enviar: { botao: document.getElementById("feedback-tab-enviar"), painel: document.getElementById("feedback-painel-enviar") },
  meus: { botao: document.getElementById("feedback-tab-meus"), painel: document.getElementById("feedback-painel-meus") },
  todos: { botao: document.getElementById("feedback-tab-todos"), painel: document.getElementById("feedback-painel-todos") },
};
const tablist = document.getElementById("feedback-abas");

const meusLista = document.getElementById("feedback-meus-lista");
const meusEstado = document.getElementById("feedback-meus-estado");
const meusEstadoTexto = document.getElementById("feedback-meus-estado-texto");
const meusTentar = document.getElementById("feedback-meus-tentar");
const meusMais = document.getElementById("feedback-meus-carregar-mais");

const todosLista = document.getElementById("feedback-todos-lista");
const todosEstado = document.getElementById("feedback-todos-estado");
const todosEstadoTexto = document.getElementById("feedback-todos-estado-texto");
const todosTentar = document.getElementById("feedback-todos-tentar");
const todosMais = document.getElementById("feedback-todos-carregar-mais");
const filtroStatus = document.getElementById("feedback-filtro-status");
const filtroTipo = document.getElementById("feedback-filtro-tipo");
const filtroQ = document.getElementById("feedback-filtro-q");

const dialogo = document.getElementById("feedback-dialogo");
const dialogoImg = document.getElementById("feedback-dialogo-img");
const dialogoFechar = document.getElementById("feedback-dialogo-fechar");

const ehAdmin = papelUsuario() === "admin";
let abaAtiva = "enviar";

/* ── Object URLs dos anexos (miniaturas carregadas da API) ───────────────── */

const urlsAnexos = new Set();
const filaAnexos = [];
let anexosAtivos = 0;
let geracaoAnexos = 0;

function registrarUrlAnexo(url, dono) {
  urlsAnexos.add(url);
  if (dono) dono.add(url);
  return url;
}

function revogarConjunto(conjunto) {
  if (!conjunto) return;
  conjunto.revogado = true;
  for (const url of Array.from(conjunto)) {
    if (!urlsAnexos.has(url)) continue;
    urlsAnexos.delete(url);
    URL.revokeObjectURL(url);
  }
  conjunto.clear();
}

function revogarTodosAnexos() {
  geracaoAnexos += 1;
  filaAnexos.length = 0;
  fecharDialogoSeAberto();
  for (const url of Array.from(urlsAnexos)) {
    urlsAnexos.delete(url);
    URL.revokeObjectURL(url);
  }
}

function enfileirarAnexo(tarefa) {
  if (tarefa.dono) tarefa.dono.revogado = false;
  tarefa.geracao = geracaoAnexos;
  filaAnexos.push(tarefa);
  bombearFilaAnexos();
}

function bombearFilaAnexos() {
  while (anexosAtivos < LIMITE_ANEXOS_PARALELO && filaAnexos.length) {
    const tarefa = filaAnexos.shift();
    if (tarefa.geracao !== geracaoAnexos) continue;
    if (tarefa.dono && tarefa.dono.revogado) continue;
    anexosAtivos += 1;
    executarAnexo(tarefa)
      .catch(() => {})
      .finally(() => {
        anexosAtivos -= 1;
        bombearFilaAnexos();
      });
  }
}

async function executarAnexo(tarefa) {
  const { anexo, img, botao, dono } = tarefa;
  const cancelado = () => tarefa.geracao !== geracaoAnexos || (dono && dono.revogado);
  try {
    const token = lerToken();
    const resposta = await fetch(`${config.apiBase}/feedback/anexos/${anexo.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (cancelado()) return;
    if (!resposta || !resposta.ok) throw new Error("Anexo indisponível.");
    const blob = await resposta.blob();
    if (cancelado()) return;
    const url = registrarUrlAnexo(URL.createObjectURL(blob), dono);
    img.src = url;
    img.alt = tarefa.alt || "Imagem do anexo";
    img.hidden = false;
    botao.disabled = false;
    botao.dataset.url = url;
    botao.setAttribute("aria-label", `${tarefa.alt || "Imagem"} — ampliar`);
  } catch {
    if (cancelado()) return;
    botao.disabled = true;
    botao.classList.add("is-indisponivel");
    limpar(botao);
    botao.appendChild(el("span", "fb-anexo__indisponivel", "Imagem indisponível"));
  }
}

function criarAnexo(anexo, indice, dono) {
  const botao = el("button", "fb-anexo");
  botao.type = "button";
  botao.disabled = true;
  botao.setAttribute("aria-label", `Carregando imagem ${indice + 1}`);
  const img = el("img");
  img.alt = "";
  img.hidden = true;
  botao.appendChild(img);
  botao.addEventListener("click", () => {
    const url = botao.dataset.url;
    if (url) abrirDialogo(url, botao);
  });
  enfileirarAnexo({ anexo, img, botao, dono, alt: `Anexo ${indice + 1}` });
  return botao;
}

function criarAnexos(item, dono) {
  const anexos = Array.isArray(item.anexos) ? item.anexos : [];
  if (!anexos.length) return null;
  const wrap = el("div", "fb-anexos");
  anexos.forEach((anexo, indice) => {
    if (!anexo || anexo.id === undefined || anexo.id === null) return;
    wrap.appendChild(criarAnexo(anexo, indice, dono));
  });
  return wrap.childNodes.length ? wrap : null;
}

/* ── Diálogo da imagem ampliada ──────────────────────────────────────────── */

let focoAntesDialogo = null;

function dialogoAberto() {
  return !!dialogo && (dialogo.hasAttribute("open") || dialogo.open === true);
}

function abrirDialogo(url, origem) {
  if (!dialogo || !dialogoImg) return;
  focoAntesDialogo = origem || document.activeElement;
  dialogoImg.src = url;
  dialogoImg.alt = "Imagem ampliada do anexo";
  if (typeof dialogo.showModal === "function") {
    if (!dialogo.open) dialogo.showModal();
  } else {
    dialogo.setAttribute("open", "");
  }
  if (dialogoFechar) dialogoFechar.focus();
}

function fecharDialogo() {
  if (!dialogo || !dialogoAberto()) return;
  if (typeof dialogo.close === "function") dialogo.close();
  else {
    dialogo.removeAttribute("open");
    restaurarFocoDialogo();
  }
}

function restaurarFocoDialogo() {
  const alvo = focoAntesDialogo;
  focoAntesDialogo = null;
  if (alvo && document.contains(alvo) && typeof alvo.focus === "function") alvo.focus();
}

function fecharDialogoSeAberto() {
  if (dialogoAberto()) fecharDialogo();
}

if (dialogo) {
  dialogo.addEventListener("close", () => {
    if (dialogoImg) {
      dialogoImg.removeAttribute("src");
      dialogoImg.alt = "";
    }
    restaurarFocoDialogo();
  });
  dialogo.addEventListener("cancel", (event) => {
    event.preventDefault();
    fecharDialogo();
  });
  dialogo.addEventListener("click", (event) => {
    if (event.target === dialogo) fecharDialogo();
  });
  if (dialogoFechar) dialogoFechar.addEventListener("click", fecharDialogo);
}

/* ── Abas ────────────────────────────────────────────────────────────────── */

function abasVisiveis() {
  return Object.keys(abas).filter((nome) => abas[nome].botao && !abas[nome].botao.hidden);
}

function ativarAba(nome) {
  if (!abas[nome] || !abas[nome].botao || abas[nome].botao.hidden) return;
  if (abaAtiva !== nome) revogarTodosAnexos();
  abaAtiva = nome;
  for (const chave of Object.keys(abas)) {
    const { botao, painel } = abas[chave];
    if (!botao || !painel) continue;
    const ativa = chave === nome;
    botao.classList.toggle("is-active", ativa);
    botao.setAttribute("aria-selected", ativa ? "true" : "false");
    botao.tabIndex = ativa ? 0 : -1;
    painel.hidden = !ativa;
  }
  if (nome === "meus") carregarMeus(true);
  if (nome === "todos") carregarTodos(true);
}

if (tablist) {
  tablist.addEventListener("click", (event) => {
    const botao = event.target && event.target.closest ? event.target.closest('[role="tab"]') : null;
    if (!botao || botao.hidden) return;
    const nome = botao.id.replace("feedback-tab-", "");
    ativarAba(nome);
  });
  tablist.addEventListener("keydown", (event) => {
    const chaves = ["ArrowRight", "ArrowLeft", "Home", "End"];
    if (!chaves.includes(event.key)) return;
    const visiveis = abasVisiveis();
    if (!visiveis.length) return;
    const atual = visiveis.indexOf(abaAtiva);
    let proximo = atual;
    if (event.key === "ArrowRight") proximo = (atual + 1) % visiveis.length;
    if (event.key === "ArrowLeft") proximo = (atual - 1 + visiveis.length) % visiveis.length;
    if (event.key === "Home") proximo = 0;
    if (event.key === "End") proximo = visiveis.length - 1;
    event.preventDefault();
    const nome = visiveis[proximo];
    ativarAba(nome);
    if (abas[nome].botao) abas[nome].botao.focus();
  });
}

/* ── Formulário: contador, contexto, validação ───────────────────────────── */

function atualizarContadorDescricao() {
  if (!descricaoContador) return;
  const total = Array.from(descricaoInput.value).length;
  descricaoContador.textContent = `${total} / ${LIMITE_DESCRICAO.max}`;
}

function atualizarContextoExibicao() {
  if (contextoOrigem) contextoOrigem.textContent = origemAtual() || "(nenhuma)";
  if (contextoViewport) contextoViewport.textContent = viewportAtual();
  if (contextoUa) contextoUa.textContent = navigator.userAgent || "(indisponível)";
}

function validarFormulario() {
  const selecionado = form.querySelector('input[name="tipo"]:checked');
  const tipo = selecionado ? selecionado.value : "";
  const titulo = tituloInput.value.trim();
  const descricao = descricaoInput.value.trim();
  if (!TIPOS[tipo]) {
    return { erro: "Selecione o tipo do feedback.", foco: form.querySelector('input[name="tipo"]') };
  }
  const nTitulo = Array.from(titulo).length;
  if (nTitulo < LIMITE_TITULO.min || nTitulo > LIMITE_TITULO.max) {
    return {
      erro: `O título deve ter de ${LIMITE_TITULO.min} a ${LIMITE_TITULO.max} caracteres.`,
      foco: tituloInput,
    };
  }
  const nDescricao = Array.from(descricao).length;
  if (nDescricao < LIMITE_DESCRICAO.min || nDescricao > LIMITE_DESCRICAO.max) {
    return {
      erro: `A descrição deve ter de ${LIMITE_DESCRICAO.min} a ${LIMITE_DESCRICAO.max} caracteres.`,
      foco: descricaoInput,
    };
  }
  return { tipo, titulo, descricao };
}

function definirStatusForm(texto, kind = "info") {
  if (!formStatus) return;
  formStatus.textContent = texto || "";
  formStatus.dataset.kind = texto ? kind : "";
}

function definirErroForm(texto) {
  if (!formErro) return;
  formErro.textContent = texto || "";
}

/* ── Imagens: seleção, redução, miniaturas ───────────────────────────────── */

const imagensSelecionadas = [];
let filaImagens = Promise.resolve();
let imagensProcessando = 0;

function avisarImagens(texto) {
  if (imagensAviso) imagensAviso.textContent = texto || "";
}

function atualizarContagemImagens() {
  if (imagensContagem) {
    imagensContagem.textContent = `${imagensSelecionadas.length} de ${MAX_IMAGENS} imagens`;
  }
}

function renderizarMiniaturas() {
  if (!miniaturasEl) return;
  limpar(miniaturasEl);
  imagensSelecionadas.forEach((item, indice) => {
    const figura = el("div", "fb-miniatura");
    const img = el("img");
    img.src = item.url;
    img.alt = `Imagem ${indice + 1} selecionada`;
    const remover = el("button", "fb-miniatura__remover", "×");
    remover.type = "button";
    remover.setAttribute("aria-label", `Remover imagem ${indice + 1}`);
    remover.addEventListener("click", () => removerImagem(indice));
    figura.append(img, remover);
    miniaturasEl.appendChild(figura);
  });
  atualizarContagemImagens();
}

function removerImagem(indice) {
  const [item] = imagensSelecionadas.splice(indice, 1);
  if (item) URL.revokeObjectURL(item.url);
  renderizarMiniaturas();
}

function revogarPreviewsFormulario() {
  while (imagensSelecionadas.length) {
    const item = imagensSelecionadas.pop();
    if (item && item.url) URL.revokeObjectURL(item.url);
  }
  renderizarMiniaturas();
}

async function carregarBitmap(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return { fonte: bitmap, largura: bitmap.width, altura: bitmap.height, fechar: () => { if (typeof bitmap.close === "function") bitmap.close(); } };
    } catch {
      /* tenta pelo elemento Image */
    }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ fonte: img, largura: img.naturalWidth || img.width, altura: img.naturalHeight || img.height, fechar: null });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Não foi possível ler esta imagem."));
    };
    img.src = url;
  });
}

function canvasParaBlob(canvas, tipo, qualidade) {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), tipo, qualidade);
    } catch {
      resolve(null);
    }
  });
}

async function gerarBlob(imagem, largura, altura, tipo, qualidade) {
  const canvas = document.createElement("canvas");
  canvas.width = largura;
  canvas.height = altura;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Não foi possível processar a imagem.");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  if (tipo === "image/jpeg") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, largura, altura);
  }
  ctx.drawImage(imagem.fonte, 0, 0, largura, altura);
  let blob = await canvasParaBlob(canvas, tipo, qualidade);
  if (tipo === "image/webp" && (!blob || blob.type !== "image/webp")) {
    return gerarBlob(imagem, largura, altura, "image/jpeg", qualidade);
  }
  if (blob && blob.type !== tipo) blob = new Blob([blob], { type: tipo });
  return blob;
}

async function reduzirImagem(file, limiteBytes) {
  const imagem = await carregarBitmap(file);
  try {
    if (!imagem.largura || !imagem.altura) throw new Error("A imagem não tem dimensões válidas.");
    const maiorLado = Math.max(imagem.largura, imagem.altura);
    const escala = maiorLado > LADO_MAX ? LADO_MAX / maiorLado : 1;
    let largura = Math.max(1, Math.round(imagem.largura * escala));
    let altura = Math.max(1, Math.round(imagem.altura * escala));
    let tipo = "image/webp";
    let qualidade = 0.85;
    let blob = await gerarBlob(imagem, largura, altura, tipo, qualidade);
    if (!blob) throw new Error("Não foi possível processar a imagem.");
    if (blob.type !== "image/webp") tipo = "image/jpeg";
    const limite = Math.min(MAX_IMAGEM_BYTES, limiteBytes);
    let tentativas = 0;
    while (blob.size > limite && tentativas < 14) {
      tentativas += 1;
      if (qualidade > 0.4) {
        qualidade = Math.max(0.35, Number((qualidade - 0.1).toFixed(2)));
      } else {
        largura = Math.max(1, Math.round(largura * 0.8));
        altura = Math.max(1, Math.round(altura * 0.8));
        qualidade = 0.7;
      }
      blob = await gerarBlob(imagem, largura, altura, tipo, qualidade);
      if (!blob) break;
    }
    if (!blob || blob.size > limite) {
      throw new Error("A imagem ficou grande demais mesmo após a redução. Escolha uma imagem menor.");
    }
    return { blob, tipo, largura, altura };
  } finally {
    if (imagem.fechar) imagem.fechar();
  }
}

async function processarArquivos(arquivos) {
  const avisos = [];
  for (const arquivo of arquivos) {
    const tipoArquivo = String((arquivo && arquivo.type) || "").toLowerCase();
    if (!TIPOS_IMAGEM.has(tipoArquivo)) {
      avisos.push("Tipo de arquivo não suportado. Anexe apenas imagens PNG, JPEG ou WebP.");
      continue;
    }
    if (imagensSelecionadas.length >= MAX_IMAGENS) {
      avisos.push(`Você pode anexar no máximo ${MAX_IMAGENS} imagens.`);
      continue;
    }
    if (!arquivo.size) {
      avisos.push("A imagem está vazia e não pode ser anexada.");
      continue;
    }
    const usados = imagensSelecionadas.reduce((soma, item) => soma + item.blob.size, 0);
    const restante = MAX_TOTAL_BYTES - usados;
    if (restante <= 0) {
      avisos.push("As imagens somam mais de 8 MB. Remova alguma ou envie uma imagem menor.");
      continue;
    }
    try {
      const reduzida = await reduzirImagem(arquivo, Math.min(MAX_IMAGEM_BYTES, restante));
      imagensSelecionadas.push({
        blob: reduzida.blob,
        tipo: reduzida.tipo,
        url: URL.createObjectURL(reduzida.blob),
        largura: reduzida.largura,
        altura: reduzida.altura,
      });
      renderizarMiniaturas();
    } catch (erro) {
      avisos.push(errorMessage(erro, "Não foi possível processar esta imagem."));
    }
  }
  if (avisos.length) avisarImagens(Array.from(new Set(avisos)).join(" "));
}

function adicionarArquivos(lista) {
  const arquivos = Array.from(lista || []).filter(Boolean);
  if (!arquivos.length) return filaImagens;
  avisarImagens("");
  imagensProcessando += 1;
  filaImagens = filaImagens
    .then(() => processarArquivos(arquivos))
    .catch(() => {})
    .finally(() => {
      imagensProcessando -= 1;
    });
  return filaImagens;
}

if (botaoEscolher && arquivoInput) {
  botaoEscolher.addEventListener("click", () => arquivoInput.click());
}
if (dropzone && arquivoInput) {
  dropzone.addEventListener("click", (event) => {
    if (event.target && event.target.closest && event.target.closest("button")) return;
    arquivoInput.click();
  });
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropzone.classList.add("is-dragging");
    try {
      event.dataTransfer.dropEffect = "copy";
    } catch {
      /* sem DataTransfer em eventos sintéticos */
    }
  });
  dropzone.addEventListener("dragleave", (event) => {
    if (!event.relatedTarget || !dropzone.contains(event.relatedTarget)) dropzone.classList.remove("is-dragging");
  });
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropzone.classList.remove("is-dragging");
    const arquivos = event.dataTransfer && event.dataTransfer.files;
    if (arquivos && arquivos.length) adicionarArquivos(arquivos);
  });
}
if (arquivoInput) {
  arquivoInput.addEventListener("change", () => {
    const arquivos = Array.from(arquivoInput.files || []);
    arquivoInput.value = "";
    if (arquivos.length) adicionarArquivos(arquivos);
  });
}

document.addEventListener("paste", (event) => {
  if (abaAtiva !== "enviar") return;
  const itens = event.clipboardData && event.clipboardData.items;
  if (!itens) return;
  const arquivos = [];
  for (const item of Array.from(itens)) {
    if (!item || item.kind !== "file") continue;
    if (!String(item.type || "").toLowerCase().startsWith("image/")) continue;
    const arquivo = item.getAsFile ? item.getAsFile() : null;
    if (arquivo) arquivos.push(arquivo);
  }
  if (!arquivos.length) return;
  event.preventDefault();
  adicionarArquivos(arquivos);
});

/* ── Envio ───────────────────────────────────────────────────────────────── */

let enviando = false;

function limparFormulario() {
  form.reset();
  revogarPreviewsFormulario();
  if (arquivoInput) arquivoInput.value = "";
  avisarImagens("");
  atualizarContadorDescricao();
  atualizarContextoExibicao();
}

async function enviarFeedback(event) {
  event.preventDefault();
  if (enviando) return;
  definirErroForm("");
  definirStatusForm("");
  const valido = validarFormulario();
  if (valido.erro) {
    definirErroForm(valido.erro);
    if (valido.foco && typeof valido.foco.focus === "function") valido.foco.focus();
    return;
  }
  enviando = true;
  botaoEnviar.disabled = true;
  botaoEnviar.textContent = "Enviando…";
  try {
    if (imagensProcessando > 0) await filaImagens;
    const formData = new FormData();
    formData.append("tipo", valido.tipo);
    formData.append("titulo", valido.titulo);
    formData.append("descricao", valido.descricao);
    formData.append("origem", origemAtual());
    formData.append("viewport", viewportAtual());
    imagensSelecionadas.forEach((item, indice) => {
      const ext = item.tipo === "image/webp" ? "webp" : "jpg";
      formData.append("imagens", item.blob, `print-${indice + 1}.${ext}`);
    });
    const resposta = await vfApi.post("/feedback", { body: formData, timeoutMs: 60000 });
    if (!resposta || resposta.ok !== true) {
      throw new Error("Não foi possível enviar seu feedback. Tente novamente.");
    }
    limparFormulario();
    definirStatusForm("Enviado! Obrigado.", "success");
    meusDados.carregado = false;
  } catch (erro) {
    definirErroForm(errorMessage(erro, "Não foi possível enviar seu feedback. Tente novamente."));
  } finally {
    enviando = false;
    botaoEnviar.disabled = false;
    botaoEnviar.textContent = "Enviar feedback";
  }
}

/* ── "Meus envios" ───────────────────────────────────────────────────────── */

const meusDados = { itens: [], total: 0, offset: 0, sequencia: 0, carregando: false, carregado: false };

function mostrarEstado(estadoEl, textoEl, texto, mostrarTentar) {
  if (!estadoEl) return;
  estadoEl.hidden = !texto;
  if (textoEl) textoEl.textContent = texto || "";
  const tentar = estadoEl.querySelector("button");
  if (tentar) tentar.hidden = !mostrarTentar;
}

function criarTopoEnvio(item) {
  const topo = el("div", "fb-envio__topo");
  topo.appendChild(el("span", "vf-tag", rotuloTipo(item.tipo)));
  topo.appendChild(el("span", classeBadgeStatus(item.status), rotuloStatus(item.status)));
  topo.appendChild(el("span", "fb-envio__data", fmt.data(item.criado_em)));
  return topo;
}

function criarNotaEnvio(item) {
  if (!item.nota_admin) return null;
  const nota = el("p", "fb-envio__nota");
  nota.appendChild(el("strong", null, "Nota da equipe: "));
  nota.appendChild(document.createTextNode(String(item.nota_admin)));
  return nota;
}

function criarArtigoMeus(item) {
  const dono = new Set();
  const artigo = el("article", "fb-envio");
  artigo.dataset.id = String(item.id);
  artigo._urlsAnexo = dono;
  artigo.appendChild(criarTopoEnvio(item));
  artigo.appendChild(el("h3", "fb-envio__titulo", item.titulo || "(sem título)"));
  if (item.descricao) artigo.appendChild(el("p", "fb-envio__desc", item.descricao));
  const nota = criarNotaEnvio(item);
  if (nota) artigo.appendChild(nota);
  const anexos = criarAnexos(item, dono);
  if (anexos) artigo.appendChild(anexos);
  return artigo;
}

async function carregarMeus(reiniciar) {
  if (abaAtiva !== "meus") return;
  if (reiniciar) {
    meusDados.sequencia += 1;
    meusDados.carregando = true;
    meusDados.carregado = false;
    revogarTodosAnexos();
    meusDados.itens = [];
    meusDados.total = 0;
    meusDados.offset = 0;
    limpar(meusLista);
    if (meusMais) meusMais.hidden = true;
    mostrarEstado(meusEstado, meusEstadoTexto, "Carregando…", false);
  } else if (meusDados.carregando) {
    return;
  } else {
    meusDados.carregando = true;
  }
  const sequencia = meusDados.sequencia;
  if (meusMais) meusMais.disabled = true;
  try {
    const dados = await vfApi.get("/feedback/meus", { params: { limit: 20, offset: meusDados.offset } });
    if (sequencia !== meusDados.sequencia) return;
    if (!dados || dados.ok !== true || !Array.isArray(dados.itens)) {
      throw new Error("Não foi possível carregar seus envios.");
    }
    const itens = dados.itens;
    meusDados.itens.push(...itens);
    meusDados.total = Number(dados.total) || 0;
    const inicio = Number.isFinite(Number(dados.offset)) ? Number(dados.offset) : meusDados.offset;
    meusDados.offset = inicio + itens.length;
    meusDados.carregado = true;
    if (!meusDados.itens.length) {
      mostrarEstado(meusEstado, meusEstadoTexto, "Você ainda não enviou nada.", false);
    } else {
      for (const item of itens) meusLista.appendChild(criarArtigoMeus(item));
      mostrarEstado(meusEstado, meusEstadoTexto, "", false);
    }
    if (meusMais) meusMais.hidden = !(meusDados.offset < meusDados.total);
  } catch (erro) {
    if (sequencia !== meusDados.sequencia) return;
    meusDados.carregado = false;
    mostrarEstado(
      meusEstado,
      meusEstadoTexto,
      errorMessage(erro, "Não foi possível carregar seus envios. Tente novamente."),
      true
    );
  } finally {
    if (sequencia === meusDados.sequencia) {
      meusDados.carregando = false;
      if (meusMais) meusMais.disabled = false;
    }
  }
}

/* ── "Todos os envios" (admin) ───────────────────────────────────────────── */

const todosDados = { itens: [], total: 0, offset: 0, sequencia: 0, carregando: false };
let debounceBusca = null;

function filtrosAtuais() {
  const params = {};
  if (filtroStatus && filtroStatus.value) params.status = filtroStatus.value;
  if (filtroTipo && filtroTipo.value) params.tipo = filtroTipo.value;
  if (filtroQ) {
    const q = filtroQ.value.trim();
    if (q) params.q = q;
  }
  return params;
}

function criarControlesAdmin(item) {
  const wrap = el("div", "fb-admin-controles");
  const linha = el("div", "fb-admin-linha");

  const campoStatus = el("div", "vf-field");
  const labelStatus = el("label", "vf-field__label", "Status");
  const select = el("select", "vf-select fb-admin-status");
  select.id = `fb-admin-status-${item.id}`;
  labelStatus.htmlFor = select.id;
  for (const [valor, rotulo] of Object.entries(STATUS)) {
    const option = el("option", null, rotulo);
    option.value = valor;
    select.appendChild(option);
  }
  select.value = STATUS[item.status] ? item.status : "novo";
  campoStatus.append(labelStatus, select);

  const campoNota = el("div", "vf-field fb-admin-nota");
  const labelNota = el("label", "vf-field__label", "Nota interna");
  const textarea = el("textarea", "vf-textarea fb-admin-nota-texto");
  textarea.rows = 3;
  textarea.id = `fb-admin-nota-${item.id}`;
  textarea.placeholder = "Visível para o autor do envio";
  textarea.value = typeof item.nota_admin === "string" ? item.nota_admin : "";
  labelNota.htmlFor = textarea.id;
  const contador = el("p", "fb-contador");
  const atualizarContador = () => {
    contador.textContent = `${Array.from(textarea.value).length} / ${LIMITE_NOTA}`;
  };
  atualizarContador();
  textarea.addEventListener("input", atualizarContador);
  campoNota.append(labelNota, textarea, contador);

  linha.append(campoStatus, campoNota);

  const acoes = el("div", "fb-admin-acoes");
  const salvar = el("button", "vf-btn vf-btn--primary", "Salvar");
  salvar.type = "button";
  const mensagem = el("p", "fb-status");
  mensagem.setAttribute("role", "status");
  const erro = el("p", "fb-erro");
  erro.setAttribute("role", "alert");
  acoes.append(salvar, mensagem, erro);

  let salvando = false;
  salvar.addEventListener("click", async () => {
    if (salvando) return;
    erro.textContent = "";
    mensagem.textContent = "";
    const nota = textarea.value;
    if (Array.from(nota.trim()).length > LIMITE_NOTA) {
      erro.textContent = `A nota deve ter no máximo ${LIMITE_NOTA} caracteres.`;
      textarea.focus();
      return;
    }
    salvando = true;
    salvar.disabled = true;
    salvar.textContent = "Salvando…";
    try {
      const resposta = await vfApi.patch(`/feedback/${item.id}`, {
        body: { status: select.value, nota_admin: nota },
      });
      if (!resposta || resposta.ok !== true || !resposta.envio) {
        throw new Error("Não foi possível salvar as alterações.");
      }
      substituirItemTodos(item.id, resposta.envio);
    } catch (e) {
      erro.textContent = errorMessage(e, "Não foi possível salvar as alterações.");
      salvando = false;
      salvar.disabled = false;
      salvar.textContent = "Salvar";
    }
  });

  wrap.append(linha, acoes);
  return wrap;
}

function criarArtigoAdmin(item) {
  const dono = new Set();
  const artigo = el("article", "fb-envio fb-envio--admin");
  artigo.dataset.id = String(item.id);
  artigo._urlsAnexo = dono;
  artigo.appendChild(criarTopoEnvio(item));
  artigo.appendChild(el("h3", "fb-envio__titulo", item.titulo || "(sem título)"));
  if (item.descricao) artigo.appendChild(el("p", "fb-envio__desc", item.descricao));

  const autor = item.autor && typeof item.autor === "object" ? item.autor : null;
  const nome = autor && autor.nome ? String(autor.nome) : "Usuário removido";
  const email = autor && autor.email ? ` <${autor.email}>` : "";
  artigo.appendChild(el("p", "fb-envio__meta", `Autor: ${nome}${email}`));

  const metas = [];
  if (item.origem) metas.push(`Origem: ${item.origem}`);
  if (item.viewport) metas.push(`Janela: ${item.viewport}`);
  if (metas.length) artigo.appendChild(el("p", "fb-envio__meta", metas.join(" · ")));

  if (item.user_agent) {
    const detalhes = el("details", "fb-envio__ua");
    detalhes.appendChild(el("summary", null, "Detalhes técnicos (navegador)"));
    detalhes.appendChild(el("p", "fb-envio__meta", item.user_agent));
    artigo.appendChild(detalhes);
  }

  const anexos = criarAnexos(item, dono);
  if (anexos) artigo.appendChild(anexos);

  artigo.appendChild(criarControlesAdmin(item));
  return artigo;
}

function substituirItemTodos(id, envioAtualizado) {
  const indice = todosDados.itens.findIndex((x) => String(x && x.id) === String(id));
  if (indice < 0) return;
  todosDados.itens[indice] = envioAtualizado;
  const atual = Array.from(todosLista.children).find((filho) => filho.dataset && filho.dataset.id === String(id));
  const novo = criarArtigoAdmin(envioAtualizado);
  if (atual) {
    revogarConjunto(atual._urlsAnexo);
    atual.replaceWith(novo);
  } else {
    todosLista.appendChild(novo);
  }
}

function mostrarEstadoTodos(texto, mostrarTentar) {
  mostrarEstado(todosEstado, todosEstadoTexto, texto, mostrarTentar);
}

async function carregarTodos(reiniciar) {
  if (!ehAdmin || abaAtiva !== "todos") return;
  if (reiniciar) {
    todosDados.sequencia += 1;
    todosDados.carregando = true;
    revogarTodosAnexos();
    todosDados.itens = [];
    todosDados.total = 0;
    todosDados.offset = 0;
    limpar(todosLista);
    if (todosMais) todosMais.hidden = true;
    mostrarEstadoTodos("Carregando…", false);
  } else if (todosDados.carregando) {
    return;
  } else {
    todosDados.carregando = true;
  }
  const sequencia = todosDados.sequencia;
  if (todosMais) todosMais.disabled = true;
  try {
    const params = { ...filtrosAtuais(), limit: 20, offset: todosDados.offset };
    const dados = await vfApi.get("/feedback", { params });
    if (sequencia !== todosDados.sequencia) return;
    if (!dados || dados.ok !== true || !Array.isArray(dados.itens)) {
      throw new Error("Não foi possível carregar os envios.");
    }
    const itens = dados.itens;
    todosDados.itens.push(...itens);
    todosDados.total = Number(dados.total) || 0;
    const inicio = Number.isFinite(Number(dados.offset)) ? Number(dados.offset) : todosDados.offset;
    todosDados.offset = inicio + itens.length;
    if (!todosDados.itens.length) {
      mostrarEstadoTodos("Nenhum envio encontrado.", false);
    } else {
      for (const item of itens) todosLista.appendChild(criarArtigoAdmin(item));
      mostrarEstadoTodos("", false);
    }
    if (todosMais) todosMais.hidden = !(todosDados.offset < todosDados.total);
  } catch (erro) {
    if (sequencia !== todosDados.sequencia) return;
    mostrarEstadoTodos(errorMessage(erro, "Não foi possível carregar os envios. Tente novamente."), true);
  } finally {
    if (sequencia === todosDados.sequencia) {
      todosDados.carregando = false;
      if (todosMais) todosMais.disabled = false;
    }
  }
}

/* ── Listeners de lista / filtros ────────────────────────────────────────── */

if (meusTentar) {
  meusTentar.addEventListener("click", () => {
    if (meusDados.itens.length) carregarMeus(false);
    else carregarMeus(true);
  });
}
if (meusMais) {
  meusMais.addEventListener("click", () => carregarMeus(false));
}

if (todosTentar) {
  todosTentar.addEventListener("click", () => {
    if (todosDados.itens.length) carregarTodos(false);
    else carregarTodos(true);
  });
}
if (todosMais) {
  todosMais.addEventListener("click", () => carregarTodos(false));
}
if (filtroStatus) filtroStatus.addEventListener("change", () => carregarTodos(true));
if (filtroTipo) filtroTipo.addEventListener("change", () => carregarTodos(true));
if (filtroQ) {
  filtroQ.addEventListener("input", () => {
    if (debounceBusca) clearTimeout(debounceBusca);
    debounceBusca = setTimeout(() => {
      debounceBusca = null;
      carregarTodos(true);
    }, 300);
  });
}

/* ── Descrição, contexto e unload ────────────────────────────────────────── */

if (descricaoInput) descricaoInput.addEventListener("input", atualizarContadorDescricao);
window.addEventListener("resize", () => {
  if (contextoViewport) contextoViewport.textContent = viewportAtual();
});

function limparAoSair() {
  revogarTodosAnexos();
  revogarPreviewsFormulario();
}
window.addEventListener("pagehide", limparAoSair);

/* ── Boot ────────────────────────────────────────────────────────────────── */

if (!ehAdmin) {
  if (abas.todos.botao) abas.todos.botao.hidden = true;
  if (abas.todos.painel) abas.todos.painel.hidden = true;
} else if (abas.todos.botao) {
  abas.todos.botao.hidden = false;
}

atualizarContadorDescricao();
atualizarContextoExibicao();
renderizarMiniaturas();
form.addEventListener("submit", enviarFeedback);
// Libera o formulário só depois que todos os handlers acima estão registrados.
fieldset.disabled = false;
botaoEnviar.disabled = false;
