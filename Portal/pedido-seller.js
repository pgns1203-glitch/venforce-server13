/* pedido-seller.js — VenForce: tela pública do seller (sem login, sem shell) */
(function () {
  "use strict";

  var API_BASE = "https://venforce-server.onrender.com";
  var MSG_LINK_INVALIDO = "Link inválido ou expirado.";
  var MSG_MUITAS_TENTATIVAS = "Muitas tentativas. Tente de novo em alguns minutos.";
  var MSG_CONFIRMACAO = "Respostas enviadas. Obrigado! A equipe vai conferir e seguir com os anúncios.";
  var MSG_EMBALAGEM = "Caixa em que o produto é enviado";
  var MSG_REDE = "Não foi possível conectar. Verifique sua internet e tente de novo.";
  var GRUPO_EMBALAGEM = {
    "atributo:SELLER_PACKAGE_LENGTH": true,
    "atributo:SELLER_PACKAGE_WIDTH": true,
    "atributo:SELLER_PACKAGE_HEIGHT": true,
    "atributo:SELLER_PACKAGE_WEIGHT": true
  };

  var state = {
    token: "",
    pedido: null,
    nos: {},
    ordemNos: [],
    lendo: false,
    enviando: false,
    retryAviso: null
  };

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === "text") { node.textContent = String(v); return; }
        if (k === "className") { node.className = String(v); return; }
        if (v === true) { node.setAttribute(k, ""); return; }
        node.setAttribute(k, String(v));
      });
    }
    if (children !== null && children !== undefined) {
      var lista = Array.isArray(children) ? children : [children];
      lista.forEach(function (c) {
        if (c === null || c === undefined || c === false) return;
        if (typeof c === "string" || typeof c === "number") node.appendChild(document.createTextNode(String(c)));
        else node.appendChild(c);
      });
    }
    return node;
  }

  function limpar(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function rootEl() { return document.getElementById("ps-root"); }

  function substitutoRaiz(node) {
    var root = rootEl();
    if (!root) return;
    limpar(root);
    root.appendChild(node);
  }

  function slugId(s) {
    var out = String(s == null ? "" : s).replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    return out || "x";
  }

  function chaveDoNo(chave, campo) {
    return String(chave) + "\u0000" + String(campo);
  }

  function acharNo(chave, campo) {
    return state.nos[chaveDoNo(chave, campo)] || null;
  }

  function urlGet() {
    return API_BASE + "/public/pedidos-seller/" + encodeURIComponent(state.token);
  }

  function urlResponder() {
    return urlGet() + "/responder";
  }

  function dataBR(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    try {
      return d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" });
    } catch (_) {
      return d.toLocaleDateString("pt-BR");
    }
  }

  function gtinValido(codigo) {
    if (!/^\d+$/.test(codigo)) return false;
    if ([8, 12, 13, 14].indexOf(codigo.length) < 0) return false;
    var soma = 0;
    var peso = 3;
    for (var i = codigo.length - 2; i >= 0; i--) {
      soma += Number(codigo.charAt(i)) * peso;
      peso = peso === 3 ? 1 : 3;
    }
    var dv = (10 - (soma % 10)) % 10;
    return dv === Number(codigo.charAt(codigo.length - 1));
  }

  function validarGtinTexto(raw) {
    if (!raw) return { vazio: true };
    if (!/^\d+$/.test(raw)) return { erro: "Digite apenas números, sem espaços ou traços." };
    if ([8, 12, 13, 14].indexOf(raw.length) < 0) return { erro: "O código de barras deve ter 8, 12, 13 ou 14 números." };
    if (!gtinValido(raw)) return { erro: "Código de barras inválido. Confira os números." };
    return { codigo: raw };
  }

  function lerCampo(node) {
    var tipo = node.tipo;
    if (tipo === "gtin") {
      if (node.checkbox && node.checkbox.checked) return { valor: { semCodigo: true } };
      var raw = String(node.input.value == null ? "" : node.input.value).trim();
      var g = validarGtinTexto(raw);
      if (g.erro) return { erro: g.erro };
      if (g.vazio) return { vazio: true };
      return { valor: { codigo: g.codigo } };
    }
    var s = String(node.input.value == null ? "" : node.input.value).trim();
    if (!s) return { vazio: true };
    if (tipo === "inteiro") {
      if (!/^\d+$/.test(s)) return { erro: "Digite um número inteiro, sem vírgula. Ex.: 10." };
      var n = Number(s);
      if (!isFinite(n) || n < 0 || n > 99999) return { erro: "O estoque deve estar entre 0 e 99.999." };
      return { valor: n };
    }
    if (tipo === "moeda" || tipo === "cm" || tipo === "kg") {
      if (!/^\d+(?:[.,]\d+)?$/.test(s)) return { erro: "Digite só números. Ex.: " + (tipo === "kg" ? "0,35" : tipo === "cm" ? "20" : "12,50") + "." };
      var v = Number(s.replace(",", "."));
      if (!isFinite(v) || !(v > 0)) return { erro: "Informe um valor maior que zero." };
      if (tipo === "moeda") {
        if (v > 1000000) return { erro: "O valor máximo é R$ 1.000.000,00." };
        return { valor: Math.round(v * 100) / 100 };
      }
      if (tipo === "cm") {
        if (v > 300) return { erro: "A medida máxima é 300 cm." };
        return { valor: Math.round(v * 100) / 100 };
      }
      if (v > 150) return { erro: "O peso máximo é 150 kg." };
      return { valor: Math.round(v * 1000) / 1000 };
    }
    return { erro: "Tipo de campo não suportado." };
  }

  function canonicoDeLeitura(leitura) {
    if (leitura.vazio) return "";
    return JSON.stringify(leitura.valor);
  }

  function valorParaEnvio(leitura) {
    return leitura.vazio ? "" : leitura.valor;
  }

  function arredondarPorTipo(tipo, n) {
    if (tipo === "inteiro") return Math.round(n);
    if (tipo === "moeda" || tipo === "cm") return Math.round(n * 100) / 100;
    if (tipo === "kg") return Math.round(n * 1000) / 1000;
    return n;
  }

  function formatarParaInput(tipo, n) {
    if (tipo === "inteiro") return String(Math.round(n));
    if (tipo === "moeda") return Number(n).toFixed(2).replace(".", ",");
    var dec = tipo === "kg" ? 3 : 2;
    return String(Number(Number(n).toFixed(dec))).replace(".", ",");
  }

  function valorDeResposta(tipo, resposta) {
    var vazio = { valor: undefined, inputValue: "", semCodigo: false, canonico: "" };
    if (resposta === null || resposta === undefined || resposta === "") return vazio;
    if (tipo === "gtin") {
      if (typeof resposta === "object") {
        if (resposta.semCodigo === true) {
          return { valor: { semCodigo: true }, inputValue: "", semCodigo: true, canonico: JSON.stringify({ semCodigo: true }) };
        }
        if (resposta.codigo !== null && resposta.codigo !== undefined && String(resposta.codigo) !== "") {
          var cod = String(resposta.codigo);
          return { valor: { codigo: cod }, inputValue: cod, semCodigo: false, canonico: JSON.stringify({ codigo: cod }) };
        }
        return vazio;
      }
      if (typeof resposta === "string") {
        var c2 = resposta.trim();
        if (!c2) return vazio;
        return { valor: { codigo: c2 }, inputValue: c2, semCodigo: false, canonico: JSON.stringify({ codigo: c2 }) };
      }
      return vazio;
    }
    var n = typeof resposta === "number" ? resposta : Number(String(resposta).replace(",", "."));
    if (!isFinite(n)) return vazio;
    var arred = arredondarPorTipo(tipo, n);
    return { valor: arred, inputValue: formatarParaInput(tipo, arred), semCodigo: false, canonico: JSON.stringify(arred) };
  }

  function atualizarAria(node) {
    var temErro = !!(node.erroEl && node.erroEl.textContent);
    var ids = [];
    if (node.dicaId) ids.push(node.dicaId);
    if (temErro && node.erroEl.id) ids.push(node.erroEl.id);
    if (temErro) node.input.setAttribute("aria-invalid", "true");
    else node.input.removeAttribute("aria-invalid");
    if (ids.length) node.input.setAttribute("aria-describedby", ids.join(" "));
    else node.input.removeAttribute("aria-describedby");
  }

  function mostrarErroCampo(node, msg) {
    if (!node) return;
    node.erroEl.textContent = typeof msg === "string" && msg ? msg : "Valor inválido.";
    if (node.statusEl) node.statusEl.textContent = "";
    node.input.setAttribute("aria-invalid", "true");
    atualizarAria(node);
  }

  function limparErroCampo(node) {
    if (!node) return;
    if (node.erroEl.textContent) node.erroEl.textContent = "";
    atualizarAria(node);
  }

  function focarNode(node) {
    if (!node || !node.input) return;
    try { node.input.scrollIntoView({ block: "center", behavior: "auto" }); } catch (_) { /* ignora */ }
    try { node.input.focus({ preventScroll: true }); } catch (_) { node.input.focus(); }
  }

  function podeEditar() {
    return !!(state.pedido && state.pedido.status === "aberto");
  }

  function mostrarCarregando() {
    var box = el("div", { className: "ps-loading", role: "status", "aria-live": "polite" }, [
      el("div", { className: "ps-spinner", "aria-hidden": "true" }),
      el("span", { text: "Carregando…" })
    ]);
    substitutoRaiz(box);
  }

  function renderErroTela(msg, opts) {
    var sub = document.getElementById("ps-subtitulo");
    if (sub) sub.textContent = "Informações para anunciar seus produtos";
    var caixa = el("div", { className: "ps-erro-tela" }, [
      el("p", { className: "ps-erro-msg", role: "alert", text: msg })
    ]);
    if (opts && typeof opts.retry === "function") {
      var botao = el("button", { type: "button", className: "ps-btn ps-btn-tentar", text: "Tentar de novo" });
      botao.addEventListener("click", function () {
        if (state.lendo) return;
        mostrarCarregando();
        opts.retry();
      });
      caixa.appendChild(botao);
    }
    substitutoRaiz(caixa);
  }

  function limparAviso() {
    var aviso = document.getElementById("ps-aviso");
    var texto = document.getElementById("ps-aviso-texto");
    var botao = document.getElementById("ps-aviso-retry");
    if (texto) texto.textContent = "";
    if (botao) botao.hidden = true;
    if (aviso) aviso.hidden = true;
    state.retryAviso = null;
  }

  function mostrarAvisoCampo(node, msg, retryFn) {
    if (!node || !node.avisoCampoEl) return;
    node.avisoCampoTexto.textContent = typeof msg === "string" && msg ? msg : "Tente salvar de novo.";
    node.retryCampo = typeof retryFn === "function" ? retryFn : null;
    if (node.statusEl) node.statusEl.textContent = "";
    node.avisoCampoEl.hidden = false;
    try { node.avisoCampoEl.scrollIntoView({ block: "nearest", behavior: "auto" }); } catch (_) { /* ignora */ }
  }

  function limparAvisoCampo(node) {
    if (!node || !node.avisoCampoEl) return;
    if (node.avisoCampoEl.hidden && !node.retryCampo && !node.avisoCampoTexto.textContent) return;
    node.avisoCampoEl.hidden = true;
    node.avisoCampoTexto.textContent = "";
    node.retryCampo = null;
  }

  function mostrarAviso(msg, retryFn) {
    var aviso = document.getElementById("ps-aviso");
    var texto = document.getElementById("ps-aviso-texto");
    var botao = document.getElementById("ps-aviso-retry");
    if (!aviso || !texto) return;
    texto.textContent = typeof msg === "string" && msg ? msg : "Não foi possível concluir. Tente de novo.";
    state.retryAviso = typeof retryFn === "function" ? retryFn : null;
    if (botao) botao.hidden = !state.retryAviso;
    aviso.hidden = false;
    try { aviso.scrollIntoView({ block: "nearest", behavior: "auto" }); } catch (_) { /* ignora */ }
  }

  function criarAviso() {
    var texto = el("span", { className: "ps-aviso-texto", id: "ps-aviso-texto" });
    var botao = el("button", { type: "button", className: "ps-btn ps-btn-tentar", id: "ps-aviso-retry", text: "Tentar de novo" });
    botao.hidden = true;
    botao.addEventListener("click", function () {
      var fn = state.retryAviso;
      if (!fn) return;
      limparAviso();
      fn();
    });
    var aviso = el("div", { className: "ps-aviso", id: "ps-aviso", role: "alert", hidden: true }, [texto, botao]);
    return aviso;
  }

  function svgIconeCapa() {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "24");
    svg.setAttribute("height", "24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    var rect = document.createElementNS(ns, "rect");
    rect.setAttribute("x", "3"); rect.setAttribute("y", "3");
    rect.setAttribute("width", "18"); rect.setAttribute("height", "18"); rect.setAttribute("rx", "3");
    var circ = document.createElementNS(ns, "circle");
    circ.setAttribute("cx", "8.5"); circ.setAttribute("cy", "8.5"); circ.setAttribute("r", "1.5");
    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M21 15l-5-5L5 21");
    svg.appendChild(rect); svg.appendChild(circ); svg.appendChild(path);
    return svg;
  }

  function criarPlaceholderCapa() {
    var div = el("div", { className: "ps-capa ps-capa--vazia", "aria-hidden": "true" });
    div.appendChild(svgIconeCapa());
    return div;
  }

  function capaSegura(url) {
    if (typeof url !== "string") return "";
    var s = url.trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s) || /^data:image\//i.test(s)) return s;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return "";
    return s;
  }

  function criarCapa(capa) {
    var url = capaSegura(capa);
    if (!url) return criarPlaceholderCapa();
    var img = document.createElement("img");
    img.className = "ps-capa";
    img.alt = "";
    img.width = 64;
    img.height = 64;
    img.decoding = "async";
    img.addEventListener("error", function () {
      if (img.parentNode) img.parentNode.replaceChild(criarPlaceholderCapa(), img);
    });
    img.src = url;
    return img;
  }

  function criarCampo(produto, campo, respostas, somenteLeitura) {
    var chave = String(produto.chave === null || produto.chave === undefined ? "" : produto.chave);
    var campoId = String(campo.id === null || campo.id === undefined ? "" : campo.id);
    var tipo = typeof campo.tipo === "string" ? campo.tipo : "";
    var sufixo = slugId(chave) + "-" + slugId(campoId);
    var inputId = "ps-f-" + sufixo;
    var erroId = "ps-e-" + sufixo;
    var statusId = "ps-s-" + sufixo;
    var dicaId = tipo === "gtin" ? "ps-d-" + sufixo : "";
    var wrap = el("div", { className: "ps-campo", "data-chave": chave, "data-campo": campoId, "data-tipo": tipo });
    var rotulo = typeof campo.rotulo === "string" && campo.rotulo ? campo.rotulo : campoId;
    var label = el("label", { className: "ps-label", for: inputId }, rotulo);
    if (campo.obrigatorio) {
      label.appendChild(document.createTextNode(" "));
      label.appendChild(el("span", { className: "ps-req", text: "obrigatório" }));
    }
    wrap.appendChild(label);
    if (dicaId) wrap.appendChild(el("p", { className: "ps-dica", id: dicaId, text: "Digite os números embaixo das barras." }));

    var input = el("input", { id: inputId, className: "ps-input", type: "text", autocomplete: "off", spellcheck: "false" });
    input.setAttribute("inputmode", (tipo === "inteiro" || tipo === "gtin") ? "numeric" : "decimal");
    var placeholder = tipo === "moeda" ? "0,00" : tipo === "inteiro" ? "10" : tipo === "cm" ? "20" : tipo === "kg" ? "0,35" : tipo === "gtin" ? "7891234567895" : "";
    if (placeholder) input.setAttribute("placeholder", placeholder);
    if (tipo === "gtin") input.setAttribute("maxlength", "14");

    var unidade = typeof campo.unidade === "string" ? campo.unidade : "";
    var prefixo = tipo === "moeda" && !!unidade;
    if (unidade) input.classList.add(prefixo ? "ps-input--com-prefixo" : "ps-input--com-sufixo");
    var inputWrap = el("div", { className: "ps-input-wrap" });
    if (unidade && prefixo) inputWrap.appendChild(el("span", { className: "ps-unidade ps-unidade--prefixo", "aria-hidden": "true", text: unidade }));
    inputWrap.appendChild(input);
    if (unidade && !prefixo) inputWrap.appendChild(el("span", { className: "ps-unidade ps-unidade--sufixo", "aria-hidden": "true", text: unidade }));
    wrap.appendChild(inputWrap);

    var checkbox = null;
    if (tipo === "gtin") {
      var cbId = "ps-c-" + sufixo;
      checkbox = el("input", { id: cbId, type: "checkbox" });
      var cbLabel = el("label", { className: "ps-sem-codigo", for: cbId }, [checkbox, "Este produto não tem código de barras"]);
      wrap.appendChild(cbLabel);
    }

    var erroEl = el("p", { className: "ps-erro", id: erroId, role: "alert" });
    var statusEl = el("p", { className: "ps-status", id: statusId, role: "status", "aria-live": "polite" });
    var avisoCampoTexto = el("span", { className: "ps-aviso-campo-texto" });
    var avisoCampoBotao = el("button", { type: "button", className: "ps-btn ps-btn-tentar", text: "Tentar de novo" });
    var avisoCampoEl = el("div", { className: "ps-aviso-campo", role: "alert", hidden: true }, [avisoCampoTexto, avisoCampoBotao]);
    wrap.appendChild(erroEl);
    wrap.appendChild(statusEl);
    wrap.appendChild(avisoCampoEl);

    var resposta = respostas && Object.prototype.hasOwnProperty.call(respostas, campoId) ? respostas[campoId] : undefined;
    var inicial = valorDeResposta(tipo, resposta);
    if (tipo === "gtin" && inicial.semCodigo) {
      if (checkbox) checkbox.checked = true;
      input.value = "";
      input.disabled = true;
    } else {
      input.value = inicial.inputValue || "";
    }

    var node = {
      chave: chave,
      campoId: campoId,
      tipo: tipo,
      obrigatorio: !!campo.obrigatorio,
      input: input,
      checkbox: checkbox,
      erroEl: erroEl,
      statusEl: statusEl,
      wrap: wrap,
      dicaId: dicaId,
      salvo: inicial.canonico,
      enviandoDraft: false,
      pendenteDraft: false,
      avisoCampoEl: avisoCampoEl,
      avisoCampoTexto: avisoCampoTexto,
      retryCampo: null
    };
    state.nos[chaveDoNo(chave, campoId)] = node;
    state.ordemNos.push(node);
    atualizarAria(node);
    avisoCampoBotao.addEventListener("click", function () {
      var fn = node.retryCampo;
      limparAvisoCampo(node);
      if (typeof fn === "function") fn();
    });

    if (somenteLeitura) {
      input.disabled = true;
      input.readOnly = true;
      if (checkbox) checkbox.disabled = true;
    } else {
      input.addEventListener("input", function () {
        limparErroCampo(node);
        limparAvisoCampo(node);
        node.statusEl.textContent = "";
      });
      input.addEventListener("change", function () { salvarCampo(node); });
      input.addEventListener("blur", function () { salvarCampo(node); });
      if (checkbox) {
        checkbox.addEventListener("change", function () {
          limparErroCampo(node);
          limparAvisoCampo(node);
          node.statusEl.textContent = "";
          if (checkbox.checked) {
            input.value = "";
            input.disabled = true;
          } else {
            input.disabled = false;
          }
          salvarCampo(node);
        });
      }
    }
    return wrap;
  }

  function criarCardProduto(produto, somenteLeitura) {
    var p = produto && typeof produto === "object" ? produto : {};
    var chave = String(p.chave === null || p.chave === undefined ? "" : p.chave);
    var titulo = typeof p.titulo === "string" ? p.titulo : (p.titulo === null || p.titulo === undefined ? "" : String(p.titulo));
    if (!titulo.trim()) titulo = "Produto";
    var tituloId = "ps-titulo-" + slugId(chave);
    var card = el("section", { className: "ps-produto", "data-chave": chave, "aria-labelledby": tituloId });
    var cab = el("div", { className: "ps-produto-cab" });
    cab.appendChild(criarCapa(p.capa));
    cab.appendChild(el("h2", { className: "ps-titulo", id: tituloId, text: titulo }));
    card.appendChild(cab);

    var corpo = el("div", { className: "ps-campos" });
    var campos = Array.isArray(p.campos) ? p.campos : [];
    var respostas = (p.respostas && typeof p.respostas === "object" && !Array.isArray(p.respostas)) ? p.respostas : {};
    var comuns = [];
    var embalagem = [];
    campos.forEach(function (campo) {
      if (!campo || typeof campo !== "object" || campo.id === null || campo.id === undefined) return;
      if (GRUPO_EMBALAGEM[String(campo.id)]) embalagem.push(campo);
      else comuns.push(campo);
    });
    comuns.forEach(function (campo) {
      corpo.appendChild(criarCampo(produto, campo, respostas, somenteLeitura));
    });
    if (embalagem.length) {
      var fs = el("fieldset", { className: "ps-grupo-embalagem" }, [
        el("legend", { className: "ps-legend", text: MSG_EMBALAGEM })
      ]);
      embalagem.forEach(function (campo) {
        fs.appendChild(criarCampo(produto, campo, respostas, somenteLeitura));
      });
      corpo.appendChild(fs);
    }
    card.appendChild(corpo);
    return card;
  }

  function renderPedido() {
    state.nos = {};
    state.ordemNos = [];
    state.retryAviso = null;
    var pedido = state.pedido && typeof state.pedido === "object" ? state.pedido : {};
    var status = typeof pedido.status === "string" ? pedido.status : "aberto";
    var somenteLeitura = status !== "aberto";

    var sub = document.getElementById("ps-subtitulo");
    var loja = typeof pedido.loja === "string" ? pedido.loja : (pedido.loja === null || pedido.loja === undefined ? "" : String(pedido.loja));
    if (sub) sub.textContent = loja ? "Informações para anunciar seus produtos — " + loja : "Informações para anunciar seus produtos";

    var conteudo = el("div", { className: "ps-conteudo" });
    conteudo.appendChild(criarAviso());
    if (somenteLeitura) {
      conteudo.appendChild(el("div", { className: "ps-confirmacao", role: "status" }, [
        el("p", { className: "ps-confirmacao-texto", text: MSG_CONFIRMACAO })
      ]));
    }
    var validade = dataBR(pedido.expiraEm);
    if (validade) {
      conteudo.appendChild(el("p", { className: "ps-validade", text: "Este link vale até " + validade }));
    }

    if (!somenteLeitura) {
      var form = el("form", { className: "ps-form", novalidate: true });
      var produtos = Array.isArray(pedido.produtos) ? pedido.produtos : [];
      produtos.forEach(function (produto) {
        form.appendChild(criarCardProduto(produto, false));
      });
      var botao = el("button", { id: "ps-enviar", type: "submit", className: "ps-btn ps-btn-enviar", text: "Enviar respostas" });
      form.appendChild(el("div", { className: "ps-acoes" }, [botao]));
      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        enviarTudo();
      });
      conteudo.appendChild(form);
    } else {
      var produtosRo = Array.isArray(pedido.produtos) ? pedido.produtos : [];
      var listaRo = el("div", { className: "ps-form" });
      produtosRo.forEach(function (produto) {
        listaRo.appendChild(criarCardProduto(produto, true));
      });
      conteudo.appendChild(listaRo);
    }
    substitutoRaiz(conteudo);
  }

  async function chamarPedido() {
    var resp = await fetch(urlGet(), { method: "GET", headers: { "Accept": "application/json" } });
    var status = resp.status;
    var data = null;
    try { data = await resp.json(); } catch (_) { data = null; }
    return { status: status, data: data || {} };
  }

  async function chamarResponder(respostas, enviar) {
    var resp = await fetch(urlResponder(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ respostas: respostas, enviar: !!enviar })
    });
    var status = resp.status;
    var data = null;
    try { data = await resp.json(); } catch (_) { data = null; }
    return { status: status, data: data || {} };
  }

  async function carregar(opts) {
    if (state.lendo) return;
    state.lendo = true;
    var forcarLeitura = !!(opts && opts.forcarLeitura);
    try {
      var res;
      try { res = await chamarPedido(); }
      catch (errRede) {
        renderErroTela(MSG_REDE, { retry: function () { return carregar(); } });
        return;
      }
      var status = res.status;
      var data = res.data || {};
      if (status === 404 || data.codigo === "NAO_ENCONTRADO") { renderErroTela(MSG_LINK_INVALIDO); return; }
      if (status === 429 || data.codigo === "LIMITE_TENTATIVAS") { renderErroTela(MSG_MUITAS_TENTATIVAS); return; }
      if (status !== 200 || !data.ok || !data.pedido) {
        renderErroTela("Não foi possível carregar o pedido. Verifique sua internet e tente de novo.", { retry: function () { return carregar(); } });
        return;
      }
      var pedido = data.pedido;
      if (forcarLeitura && pedido && pedido.status === "aberto") {
        pedido = Object.assign({}, pedido, { status: "respondido" });
      }
      state.pedido = pedido;
      renderPedido();
    } finally {
      state.lendo = false;
    }
  }

  function aplicarErrosServidor(data) {
    var erros = Array.isArray(data && data.erros) ? data.erros : [];
    var total = 0;
    var primeiro = null;
    erros.forEach(function (e) {
      if (!e) return;
      var node = acharNo(e.chave, e.campo);
      if (!node) return;
      total += 1;
      mostrarErroCampo(node, typeof e.motivo === "string" && e.motivo ? e.motivo : "Valor inválido.");
      if (!primeiro || state.ordemNos.indexOf(node) < state.ordemNos.indexOf(primeiro)) primeiro = node;
    });
    return { total: total, primeiro: primeiro };
  }

  async function tratarFalhaPost(res, opts) {
    var data = res.data || {};
    if (res.status === 404 || data.codigo === "NAO_ENCONTRADO") {
      renderErroTela(MSG_LINK_INVALIDO);
      return;
    }
    if (data.codigo === "PEDIDO_FECHADO") {
      await carregar({ forcarLeitura: true });
      return;
    }
    if (data.codigo === "PEDIDO_OCUPADO") {
      var msgOcupado = typeof data.motivo === "string" && data.motivo ? data.motivo : "Tente salvar de novo.";
      if (opts && opts.node && typeof opts.retry === "function") {
        mostrarAvisoCampo(opts.node, msgOcupado, opts.retry);
      } else {
        mostrarAviso(msgOcupado, opts && opts.retry);
      }
      return;
    }
    if (res.status === 429 || data.codigo === "LIMITE_TENTATIVAS") {
      mostrarAviso(MSG_MUITAS_TENTATIVAS, null);
      return;
    }
    if (res.status === 400 || data.codigo === "RESPOSTA_INVALIDA" || data.codigo === "RESPOSTA_INCOMPLETA") {
      var aplicados = aplicarErrosServidor(data);
      if (opts && opts.focar && aplicados.primeiro) focarNode(aplicados.primeiro);
      if (!aplicados.total) mostrarAviso(typeof data.motivo === "string" && data.motivo ? data.motivo : "Confira os campos e tente de novo.", null);
      return;
    }
    if (res.status === 413 || data.codigo === "CORPO_GRANDE") {
      mostrarAviso(typeof data.motivo === "string" && data.motivo ? data.motivo : "Respostas grandes demais.", null);
      return;
    }
    if (opts && typeof opts.retry === "function") {
      mostrarAviso(typeof data.motivo === "string" && data.motivo ? data.motivo : "Não foi possível salvar. Tente de novo.", opts.retry);
    } else {
      mostrarAviso("Não foi possível salvar. Tente de novo.", null);
    }
  }

  function salvarCampo(node) {
    if (!node || !podeEditar()) return Promise.resolve();
    var leitura = lerCampo(node);
    if (leitura.erro) {
      limparAvisoCampo(node);
      mostrarErroCampo(node, leitura.erro);
      return Promise.resolve();
    }
    var canon = canonicoDeLeitura(leitura);
    if (canon === node.salvo) return Promise.resolve();
    if (node.enviandoDraft) {
      node.pendenteDraft = true;
      return Promise.resolve();
    }
    limparAvisoCampo(node);
    node.enviandoDraft = true;
    node.pendenteDraft = false;
    var enviado = canon;
    var payload = {};
    payload[node.chave] = {};
    payload[node.chave][node.campoId] = valorParaEnvio(leitura);
    var sucesso = false;
    return (async function () {
      try {
        var res = await chamarResponder(payload, false);
        if (res.status === 200 && res.data && res.data.ok) {
          sucesso = true;
          node.salvo = enviado;
          if (podeEditar()) node.statusEl.textContent = "Salvo";
        } else {
          await tratarFalhaPost(res, { focar: false, node: node, retry: function () { return salvarCampo(node); } });
        }
      } catch (errRede) {
        mostrarAviso("Não foi possível salvar. Verifique sua internet e tente de novo.", function () { return salvarCampo(node); });
      } finally {
        node.enviandoDraft = false;
        if (node.pendenteDraft) {
          node.pendenteDraft = false;
          if (sucesso && podeEditar()) {
            var agora = lerCampo(node);
            if (!agora.erro && canonicoDeLeitura(agora) !== node.salvo) salvarCampo(node);
          }
        }
      }
    })();
  }

  async function enviarTudo() {
    if (!podeEditar() || state.enviando) return;
    limparAviso();
    state.ordemNos.forEach(function (node) { limparAvisoCampo(node); });
    var erros = [];
    state.ordemNos.forEach(function (node) {
      var leitura = lerCampo(node);
      if (leitura.erro) {
        mostrarErroCampo(node, leitura.erro);
        erros.push(node);
      } else if (leitura.vazio) {
        if (node.obrigatorio) {
          mostrarErroCampo(node, "Este campo é obrigatório.");
          erros.push(node);
        }
      }
    });
    state.ordemNos.forEach(function (node) {
      if (erros.indexOf(node) < 0) limparErroCampo(node);
    });
    if (erros.length) {
      focarNode(erros[0]);
      return;
    }

    var produtos = (state.pedido && Array.isArray(state.pedido.produtos)) ? state.pedido.produtos : [];
    var respostas = {};
    produtos.forEach(function (produto) {
      var p = produto && typeof produto === "object" ? produto : {};
      var chave = String(p.chave === null || p.chave === undefined ? "" : p.chave);
      var campos = Array.isArray(p.campos) ? p.campos : [];
      var obj = {};
      campos.forEach(function (campo) {
        if (!campo || typeof campo !== "object" || campo.id === null || campo.id === undefined) return;
        var node = acharNo(chave, campo.id);
        if (!node) return;
        var leitura = lerCampo(node);
        obj[String(campo.id)] = valorParaEnvio(leitura);
      });
      respostas[chave] = obj;
    });

    state.enviando = true;
    var botao = document.getElementById("ps-enviar");
    if (botao) { botao.disabled = true; botao.textContent = "Enviando..."; }
    try {
      var res = await chamarResponder(respostas, true);
      if (res.status === 200 && res.data && res.data.ok && res.data.pedido) {
        var novo = res.data.pedido;
        if (!novo.status || novo.status === "aberto") novo = Object.assign({}, novo, { status: "respondido" });
        state.pedido = novo;
        renderPedido();
        return;
      }
      await tratarFalhaPost(res, { focar: true, retry: function () { return enviarTudo(); } });
      var b2 = document.getElementById("ps-enviar");
      if (b2) { b2.disabled = false; b2.textContent = "Enviar respostas"; }
    } catch (errRede) {
      mostrarAviso("Não foi possível enviar. Verifique sua internet e tente de novo.", function () { return enviarTudo(); });
      var b3 = document.getElementById("ps-enviar");
      if (b3) { b3.disabled = false; b3.textContent = "Enviar respostas"; }
    } finally {
      state.enviando = false;
    }
  }

  function lerToken() {
    try { return String(new URLSearchParams(window.location.search).get("token") || "").trim(); }
    catch (_) { return ""; }
  }

  function iniciar() {
    state.token = lerToken();
    if (!state.token) {
      renderErroTela(MSG_LINK_INVALIDO);
      return;
    }
    carregar();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
