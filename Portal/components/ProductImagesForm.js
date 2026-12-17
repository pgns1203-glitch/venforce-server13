// Portal/components/ProductImagesForm.js
// Fotos do anúncio por upload (arrastar-e-soltar) com miniaturas, ordenação e remoção.
// Uso: ProductImagesForm.mount(container, { uploadFn, max, compacto, rotuloVazio, onChange, onError, initial })
(function (global) {
  "use strict";

  var MAX_BYTES = 10 * 1024 * 1024;
  var MAX_PARALLEL = 2;
  var DEFAULT_MAX = 10;
  var ALLOWED_TYPES = { "image/jpeg": true, "image/png": true, "image/webp": true };

  function escapeHtml(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isValidUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch (e) {
      return false;
    }
  }

  function isAllowedType(type) {
    return !!ALLOWED_TYPES[String(type || "").toLowerCase()];
  }

  function normalizePicture(p) {
    if (!p) return null;
    if (typeof p === "string") {
      const s = p.trim();
      return s ? { source: s } : null;
    }
    if (typeof p !== "object") return null;
    if (p.id != null && String(p.id).trim() !== "" && p.url != null && String(p.url).trim() !== "") {
      return { id: p.id, url: p.url };
    }
    if (p.source != null && String(p.source).trim() !== "") {
      return { source: p.source };
    }
    return null;
  }

  function normalizeProgress(p) {
    let v = null;
    if (typeof p === "number" && isFinite(p)) {
      v = p;
    } else if (p && typeof p === "object") {
      if (typeof p.percent === "number" && isFinite(p.percent)) {
        v = p.percent;
      } else if (typeof p.loaded === "number" && typeof p.total === "number" && p.total > 0) {
        v = (p.loaded / p.total) * 100;
      }
    }
    if (v == null) return 0;
    if (v < 0) v = 0;
    if (v > 100) v = 100;
    return Math.round(v);
  }

  function mount(container, options) {
    if (!container) return null;
    const opts = options || {};
    const compacto = !!opts.compacto;
    const canUpload = typeof opts.uploadFn === "function";
    let max = opts.max == null ? DEFAULT_MAX : Math.floor(Number(opts.max));
    if (!isFinite(max) || max < 1) max = DEFAULT_MAX;

    const emptyLabel =
      opts.rotuloVazio != null && String(opts.rotuloVazio) !== ""
        ? String(opts.rotuloVazio)
        : compacto
          ? "Vazio = usa as fotos do anúncio."
          : "Nenhuma imagem adicionada.";

    let entries = [];
    let queue = [];
    let inFlight = 0;
    let generation = 0;
    let uidSeq = 0;
    let destroyed = false;

    container.innerHTML =
      '<div class="pif' + (compacto ? " pif--compact" : "") + '">' +
      '<div class="pif-drop' + (canUpload ? "" : " is-disabled") + '" role="button" tabindex="' + (canUpload ? "0" : "-1") + '"' + (canUpload ? "" : ' aria-disabled="true"') + ">" +
      (canUpload
        ? '<span class="pif-drop-text">Arraste as fotos aqui ou <button type="button" class="pif-choose">Escolher arquivos</button></span>' +
          '<span class="pif-drop-hint">JPG, PNG ou WebP, até 10 MB. A primeira foto é a capa.</span>' +
          '<input type="file" class="pif-input" multiple accept="image/jpeg,image/png,image/webp" hidden>'
        : '<span class="pif-drop-text">Envio de fotos indisponível.</span>') +
      "</div>" +
      '<div class="pif-list"></div>' +
      '<div class="pif-live" aria-live="polite"></div>' +
      "</div>";

    const dropEl = container.querySelector(".pif-drop");
    const listEl = container.querySelector(".pif-list");
    const liveEl = container.querySelector(".pif-live");
    const inputEl = container.querySelector(".pif-input");

    function nextUid() {
      uidSeq += 1;
      return "e" + uidSeq;
    }

    function createPreview(file) {
      try {
        if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
          return URL.createObjectURL(file);
        }
      } catch (e) { /* sem preview local */ }
      return "";
    }

    function revokePreview(entry) {
      if (entry && entry.previewUrl) {
        try {
          if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(entry.previewUrl);
          }
        } catch (e) { /* ignore */ }
        entry.previewUrl = "";
      }
    }

    function revokeAllPreviews() {
      entries.forEach(function (e) {
        if (e.kind === "uploading") revokePreview(e);
      });
      queue.forEach(function (e) {
        if (e.kind === "uploading") revokePreview(e);
      });
    }

    function getPictures() {
      const out = [];
      entries.forEach(function (e) {
        if (e.kind !== "photo") return;
        if (e.source != null) out.push({ source: e.source });
        else out.push({ id: e.id, url: e.url });
      });
      return out;
    }

    function notify() {
      const pictures = getPictures();
      if (typeof opts.onChange === "function") {
        try {
          opts.onChange(pictures);
        } catch (e) { /* não deixa o callback do chamador quebrar o componente */ }
      }
      try {
        container.dispatchEvent(new CustomEvent("pif:change", { detail: { pictures: pictures } }));
      } catch (e) { /* CustomEvent indisponível */ }
    }

    function announce(message) {
      if (!liveEl) return;
      liveEl.textContent = message;
    }

    function countUsed() {
      let n = 0;
      entries.forEach(function (e) {
        if (e.kind === "photo" || e.kind === "uploading") n += 1;
      });
      return n;
    }

    function isBusy() {
      return entries.some(function (e) {
        return e.kind === "uploading";
      });
    }

    function photoEntries() {
      return entries.filter(function (e) {
        return e.kind === "photo";
      });
    }

    function render() {
      if (destroyed || !listEl) return;
      const active = document.activeElement;
      let focusUid = null;
      let focusAction = null;
      if (active && listEl.contains(active)) {
        const focusedItem = active.closest ? active.closest(".pif-item") : null;
        if (focusedItem) focusUid = focusedItem.getAttribute("data-uid");
        focusAction = active.getAttribute ? active.getAttribute("data-action") : null;
      }

      if (!entries.length) {
        listEl.innerHTML = '<div class="pif-empty"><p>' + escapeHtml(emptyLabel) + "</p></div>";
      } else {
        const totalPhotos = photoEntries().length;
        let photoIndex = 0;
        listEl.innerHTML = entries
          .map(function (entry) {
            if (entry.kind === "photo") {
              photoIndex += 1;
              const n = photoIndex;
              const src = entry.source != null ? entry.source : entry.url;
              const caption = entry.name || (entry.source != null ? entry.source : "Imagem " + n);
              const isFirst = n === 1;
              const isLast = n === totalPhotos;
              return (
                '<div class="pif-item pif-item--photo" data-uid="' + escapeHtml(entry.uid) + '" data-kind="photo">' +
                '<div class="pif-thumb">' +
                '<img src="' + escapeHtml(src) + '" alt="Foto ' + n + '" loading="lazy" />' +
                (isFirst ? '<span class="pif-badge">Capa</span>' : "") +
                "</div>" +
                '<div class="pif-meta">' +
                '<div class="pif-item-name" title="' + escapeHtml(src) + '">' + escapeHtml(caption) + "</div>" +
                '<div class="pif-item-sub">' + (isFirst ? "Capa do anúncio" : "Foto " + n) + "</div>" +
                "</div>" +
                '<div class="pif-actions">' +
                '<button type="button" class="pif-btn pif-btn--icon" data-action="left" data-uid="' + escapeHtml(entry.uid) + '" aria-label="Mover para a esquerda"' + (isFirst ? " disabled" : "") + ">←</button>" +
                '<button type="button" class="pif-btn pif-btn--icon" data-action="right" data-uid="' + escapeHtml(entry.uid) + '" aria-label="Mover para a direita"' + (isLast ? " disabled" : "") + ">→</button>" +
                '<button type="button" class="pif-btn pif-btn--danger" data-action="remove" data-uid="' + escapeHtml(entry.uid) + '" aria-label="Remover foto ' + n + '">Remover</button>' +
                "</div>" +
                "</div>"
              );
            }
            if (entry.kind === "uploading") {
              const progressHtml =
                entry.progress == null
                  ? '<span class="pif-progress-text">Enviando…</span>'
                  : '<progress class="pif-progress" max="100" value="' + entry.progress + '" aria-label="Enviando ' + escapeHtml(entry.name || "arquivo") + '"></progress>';
              return (
                '<div class="pif-item pif-item--uploading" data-uid="' + escapeHtml(entry.uid) + '" data-kind="uploading">' +
                '<div class="pif-thumb">' +
                (entry.previewUrl ? '<img src="' + escapeHtml(entry.previewUrl) + '" alt="Prévia de ' + escapeHtml(entry.name || "arquivo") + '" />' : "") +
                "</div>" +
                '<div class="pif-meta">' +
                '<div class="pif-item-name" title="' + escapeHtml(entry.name || "") + '">' + escapeHtml(entry.name || "Arquivo") + "</div>" +
                progressHtml +
                "</div>" +
                "</div>"
              );
            }
            return (
              '<div class="pif-item pif-item--error" data-uid="' + escapeHtml(entry.uid) + '" data-kind="error" role="alert">' +
              '<div class="pif-meta">' +
              '<div class="pif-item-name">' + escapeHtml(entry.name || "Arquivo") + "</div>" +
              '<div class="pif-error-msg">' + escapeHtml(entry.message) + "</div>" +
              "</div>" +
              '<div class="pif-actions">' +
              (entry.retryable ? '<button type="button" class="pif-btn" data-action="retry" data-uid="' + escapeHtml(entry.uid) + '">Tentar de novo</button>' : "") +
              '<button type="button" class="pif-btn pif-btn--danger" data-action="remove" data-uid="' + escapeHtml(entry.uid) + '">Remover</button>' +
              "</div>" +
              "</div>"
            );
          })
          .join("");
      }

      if (focusUid && focusAction) {
        const el = listEl.querySelector('.pif-item[data-uid="' + focusUid + '"] [data-action="' + focusAction + '"]');
        if (el && !el.disabled && typeof el.focus === "function") el.focus();
      }
    }

    function pump() {
      if (destroyed) return;
      while (inFlight < MAX_PARALLEL && queue.length) {
        const entry = queue.shift();
        if (entry.kind !== "uploading" || entry.started) continue;
        if (entries.indexOf(entry) < 0) continue;
        entry.started = true;
        startUpload(entry);
      }
    }

    function failUpload(entry, err) {
      const idx = entries.indexOf(entry);
      if (idx < 0) return;
      const message = err && err.message ? String(err.message) : err != null ? String(err) : "Falha ao enviar.";
      const name = entry.file && entry.file.name ? entry.file.name : "arquivo";
      revokePreview(entry);
      entries[idx] = {
        kind: "error",
        uid: entry.uid,
        file: entry.file || null,
        name: name,
        message: message,
        retryable: !!entry.file,
      };
      announce("Falha ao enviar " + name);
      render();
    }

    function startUpload(entry) {
      inFlight += 1;
      const gen = generation;
      let settled = false;
      entry.progress = null;

      function finish() {
        if (settled) return;
        settled = true;
        inFlight -= 1;
      }

      function onProgress(p) {
        if (settled || destroyed || gen !== generation) return;
        if (entries.indexOf(entry) < 0) return;
        const pct = normalizeProgress(p);
        const first = entry.progress == null;
        entry.progress = pct;
        if (first) {
          render();
          return;
        }
        const bar = listEl ? listEl.querySelector('.pif-item[data-uid="' + entry.uid + '"] progress') : null;
        if (bar) bar.value = pct;
      }

      let promise;
      try {
        promise = opts.uploadFn(entry.file, onProgress);
      } catch (err) {
        promise = Promise.reject(err);
      }

      Promise.resolve(promise).then(
        function (res) {
          finish();
          if (destroyed || gen !== generation) {
            pump();
            return;
          }
          const idx = entries.indexOf(entry);
          if (idx < 0) {
            pump();
            return;
          }
          if (!res || res.id == null || res.id === "" || res.url == null || res.url === "") {
            failUpload(entry, new Error("Resposta inválida do envio."));
            pump();
            return;
          }
          revokePreview(entry);
          entries[idx] = {
            kind: "photo",
            uid: entry.uid,
            id: res.id,
            url: res.url,
            name: entry.file && entry.file.name ? entry.file.name : "Imagem " + (idx + 1),
          };
          announce("Foto enviada");
          render();
          notify();
          pump();
        },
        function (err) {
          finish();
          if (destroyed || gen !== generation) {
            pump();
            return;
          }
          if (entries.indexOf(entry) < 0) {
            pump();
            return;
          }
          failUpload(entry, err);
          pump();
        }
      );
    }

    function pushError(message) {
      if (typeof opts.onError === "function") {
        try {
          opts.onError(message);
        } catch (e) { /* ignore */ }
      }
    }

    function handleFiles(fileList) {
      if (!canUpload || destroyed) return;
      const files = [];
      for (let i = 0; i < (fileList ? fileList.length : 0); i++) files.push(fileList[i]);
      if (!files.length) return;
      let ignored = 0;
      files.forEach(function (file) {
        if (!file) return;
        const name = file.name || "arquivo";
        if (!isAllowedType(file.type)) {
          entries.push({
            kind: "error",
            uid: nextUid(),
            name: name,
            message: "Formato não aceito (use JPG, PNG ou WebP).",
            retryable: false,
          });
          return;
        }
        if (file.size > MAX_BYTES) {
          entries.push({
            kind: "error",
            uid: nextUid(),
            name: name,
            message: "Arquivo maior que 10 MB.",
            retryable: false,
          });
          return;
        }
        if (countUsed() >= max) {
          ignored += 1;
          return;
        }
        const entry = {
          kind: "uploading",
          uid: nextUid(),
          file: file,
          name: name,
          previewUrl: createPreview(file),
          progress: null,
          started: false,
        };
        entries.push(entry);
        queue.push(entry);
      });
      if (ignored > 0) {
        pushError("Limite de " + max + " fotos: " + ignored + " arquivo(s) ignorado(s).");
      }
      render();
      pump();
    }

    function retryEntry(entry) {
      if (!canUpload || destroyed) return;
      const idx = entries.indexOf(entry);
      if (idx < 0 || entry.kind !== "error" || !entry.retryable || !entry.file) return;
      if (countUsed() >= max) {
        pushError("Limite de " + max + " fotos: 1 arquivo(s) ignorado(s).");
        return;
      }
      const upload = {
        kind: "uploading",
        uid: entry.uid,
        file: entry.file,
        name: entry.file.name || entry.name || "arquivo",
        previewUrl: createPreview(entry.file),
        progress: null,
        started: false,
      };
      entries[idx] = upload;
      queue.push(upload);
      render();
      pump();
    }

    function removeEntry(entry) {
      const idx = entries.indexOf(entry);
      if (idx < 0) return;
      const wasPhoto = entry.kind === "photo";
      if (entry.kind === "uploading") {
        revokePreview(entry);
        const qi = queue.indexOf(entry);
        if (qi >= 0) queue.splice(qi, 1);
      }
      entries.splice(idx, 1);
      render();
      if (wasPhoto) notify();
    }

    function movePhoto(entry, dir) {
      const photos = photoEntries();
      const pos = photos.indexOf(entry);
      if (pos < 0) return;
      const target = photos[pos + dir];
      if (!target) return;
      const i = entries.indexOf(entry);
      const j = entries.indexOf(target);
      entries[i] = target;
      entries[j] = entry;
      render();
      notify();
    }

    function loadPictures(pics, silent) {
      generation += 1;
      revokeAllPreviews();
      entries = [];
      queue = [];
      (Array.isArray(pics) ? pics : []).forEach(function (p) {
        const norm = normalizePicture(p);
        if (!norm) return;
        if (norm.source != null) entries.push({ kind: "photo", uid: nextUid(), source: norm.source });
        else entries.push({ kind: "photo", uid: nextUid(), id: norm.id, url: norm.url });
      });
      render();
      if (!silent) notify();
    }

    function onDropClick() {
      if (!canUpload || destroyed || !inputEl) return;
      inputEl.click();
    }

    function onDropKeydown(ev) {
      if (!canUpload || destroyed) return;
      if (ev.target !== dropEl) return;
      const k = ev.key;
      if (k === "Enter" || k === " " || k === "Spacebar" || ev.code === "Space") {
        ev.preventDefault();
        onDropClick();
      }
    }

    function onDragEnter(ev) {
      if (!canUpload || destroyed) return;
      ev.preventDefault();
      if (ev.dataTransfer) {
        try { ev.dataTransfer.dropEffect = "copy"; } catch (e) { /* ignore */ }
      }
      dropEl.classList.add("is-over");
    }

    function onDragOver(ev) {
      if (!canUpload || destroyed) return;
      ev.preventDefault();
      if (ev.dataTransfer) {
        try { ev.dataTransfer.dropEffect = "copy"; } catch (e) { /* ignore */ }
      }
      dropEl.classList.add("is-over");
    }

    function onDragLeave(ev) {
      if (!canUpload || destroyed) return;
      if (ev.relatedTarget && dropEl.contains(ev.relatedTarget)) return;
      dropEl.classList.remove("is-over");
    }

    function onDrop(ev) {
      if (!canUpload || destroyed) return;
      ev.preventDefault();
      dropEl.classList.remove("is-over");
      const dt = ev.dataTransfer;
      if (dt && dt.files) handleFiles(dt.files);
    }

    function onInputChange() {
      if (!canUpload || destroyed || !inputEl) return;
      const files = inputEl.files;
      const copy = [];
      for (let i = 0; i < (files ? files.length : 0); i++) copy.push(files[i]);
      handleFiles(copy);
      try {
        inputEl.value = "";
      } catch (e) { /* ignore */ }
    }

    function findEntryByUid(uid) {
      for (let i = 0; i < entries.length; i++) {
        if (entries[i].uid === uid) return entries[i];
      }
      return null;
    }

    function onListClick(ev) {
      const btn = ev.target && ev.target.closest ? ev.target.closest("button[data-action]") : null;
      if (!btn || !listEl.contains(btn)) return;
      const entry = findEntryByUid(btn.getAttribute("data-uid"));
      if (!entry) return;
      const action = btn.getAttribute("data-action");
      if (action === "remove") removeEntry(entry);
      else if (action === "retry") retryEntry(entry);
      else if (action === "left") movePhoto(entry, -1);
      else if (action === "right") movePhoto(entry, 1);
    }

    function onListError(ev) {
      if (ev.target && ev.target.tagName === "IMG") ev.target.classList.add("is-broken");
    }

    dropEl.addEventListener("click", onDropClick);
    dropEl.addEventListener("keydown", onDropKeydown);
    dropEl.addEventListener("dragenter", onDragEnter);
    dropEl.addEventListener("dragover", onDragOver);
    dropEl.addEventListener("dragleave", onDragLeave);
    dropEl.addEventListener("drop", onDrop);
    if (inputEl) inputEl.addEventListener("change", onInputChange);
    listEl.addEventListener("click", onListClick);
    listEl.addEventListener("error", onListError, true);

    if (opts.initial != null) {
      loadPictures(opts.initial, true);
    } else {
      render();
    }

    return {
      getPictures: getPictures,
      setPictures: function (pics) {
        loadPictures(pics, false);
      },
      isBusy: isBusy,
      validate: function () {
        if (!getPictures().length) {
          return { ok: false, mensagem: "Envie ao menos uma foto." };
        }
        return { ok: true };
      },
      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        generation += 1;
        revokeAllPreviews();
        queue = [];
        entries = [];
        dropEl.removeEventListener("click", onDropClick);
        dropEl.removeEventListener("keydown", onDropKeydown);
        dropEl.removeEventListener("dragenter", onDragEnter);
        dropEl.removeEventListener("dragover", onDragOver);
        dropEl.removeEventListener("dragleave", onDragLeave);
        dropEl.removeEventListener("drop", onDrop);
        if (inputEl) inputEl.removeEventListener("change", onInputChange);
        listEl.removeEventListener("click", onListClick);
        listEl.removeEventListener("error", onListError, true);
        container.innerHTML = "";
      },
    };
  }

  global.ProductImagesForm = { mount: mount, isValidUrl: isValidUrl };
})(typeof window !== "undefined" ? window : global);
