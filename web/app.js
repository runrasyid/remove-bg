// BG Remover — Local Rust Studio (Vanilla JS + HTML5 Canvas 2D)

const MAX_HISTORY = 25;

// DOM Elements
const el = {
  modelStatus: document.getElementById("model-status"),
  modelStatusText: document.getElementById("model-status-text"),
  fileInput: document.getElementById("file-input"),
  btnUpload: document.getElementById("btn-upload"),
  btnDropUpload: document.getElementById("btn-drop-upload"),
  btnExport: document.getElementById("btn-export"),
  btnUndo: document.getElementById("btn-undo"),
  btnRedo: document.getElementById("btn-redo"),
  btnResetMask: document.getElementById("btn-reset-mask"),
  toolBtns: document.querySelectorAll(".tool-btn"),
  brushSize: document.getElementById("brush-size"),
  brushSizeVal: document.getElementById("brush-size-val"),
  brushSoftness: document.getElementById("brush-softness"),
  brushSoftnessVal: document.getElementById("brush-softness-val"),
  bgSwatches: document.querySelectorAll(".bg-swatch[data-bg]"),
  previewBgCustom: document.getElementById("preview-bg-custom"),
  metaFilename: document.getElementById("meta-filename"),
  metaDims: document.getElementById("meta-dims"),
  metaTime: document.getElementById("meta-time"),
  stage: document.getElementById("stage"),
  dropzone: document.getElementById("dropzone"),
  viewport: document.getElementById("viewport"),
  brushCursor: document.getElementById("brush-cursor"),
  zoomBar: document.getElementById("zoom-bar"),
  zoomVal: document.getElementById("zoom-val"),
  btnZoomOut: document.getElementById("btn-zoom-out"),
  btnZoomIn: document.getElementById("btn-zoom-in"),
  btnZoomFit: document.getElementById("btn-zoom-fit"),
  btnZoom100: document.getElementById("btn-zoom-100"),
  loadingOverlay: document.getElementById("loading-overlay"),
  loadingText: document.getElementById("loading-text"),
  toast: document.getElementById("toast"),
  exportModal: document.getElementById("export-modal"),
  btnCloseExport: document.getElementById("btn-close-export"),
  btnCancelExport: document.getElementById("btn-cancel-export"),
  btnConfirmExport: document.getElementById("btn-confirm-export"),
  formatTabs: document.querySelectorAll(".format-tab"),
  qualityGroup: document.getElementById("quality-group"),
  exportQuality: document.getElementById("export-quality"),
  exportQualityVal: document.getElementById("export-quality-val"),
  jpgBgGroup: document.getElementById("jpg-bg-group"),
  exportBgColor: document.getElementById("export-bg-color"),
  colorChips: document.querySelectorAll(".color-chip"),
  exportFilename: document.getElementById("export-filename"),
};

// Offscreen & Viewport Canvases
const originalCanvas = document.createElement("canvas");
const originalCtx = originalCanvas.getContext("2d", { willReadFrequently: true });

const maskCanvas = document.createElement("canvas");
const maskCtx = maskCanvas.getContext("2d", { willReadFrequently: true });

const compositeCanvas = document.createElement("canvas");
const compositeCtx = compositeCanvas.getContext("2d");

const viewportCtx = el.viewport.getContext("2d");

// Checkerboard pattern cache
const checkerPatternCanvas = document.createElement("canvas");
checkerPatternCanvas.width = 24;
checkerPatternCanvas.height = 24;
{
  const c = checkerPatternCanvas.getContext("2d");
  c.fillStyle = "#2b303c";
  c.fillRect(0, 0, 24, 24);
  c.fillStyle = "#3a4152";
  c.fillRect(0, 0, 12, 12);
  c.fillRect(12, 12, 12, 12);
}

// Application State
const state = {
  hasImage: false,
  imgW: 0,
  imgH: 0,
  baseFilename: "image",
  tool: "restore", // 'restore' | 'erase' | 'pan'
  spaceDown: false,
  brushSize: 36,
  brushSoftness: 30, // 0..100
  previewBg: "checker", // 'checker' | hex color
  zoom: 1,
  panX: 0,
  panY: 0,
  isPointerDown: false,
  isPanning: false,
  lastPointerX: 0,
  lastPointerY: 0,
  lastImgX: 0,
  lastImgY: 0,
  history: [],
  historyIndex: -1,
  initialMaskData: null,
  exportFormat: "png", // 'png' | 'webp' | 'jpeg'
  toastTimer: null,
};

// --- Initialization ---
checkHealth();
resizeViewport();
window.addEventListener("resize", () => {
  resizeViewport();
  renderViewport();
});

async function checkHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    if (data.model_loaded) {
      el.modelStatus.className = "status-pill status-ok";
      el.modelStatusText.textContent = `RMBG-1.4 siap (${data.threads} threads)`;
    } else {
      el.modelStatus.className = "status-pill status-warn";
      el.modelStatusText.textContent = "Model ONNX belum ditemukan";
      showToast(`Model tidak ditemukan di ${data.model_path}`, true, 6000);
    }
  } catch {
    el.modelStatus.className = "status-pill status-warn";
    el.modelStatusText.textContent = "Server tidak terhubung";
  }
}

function showToast(msg, isError = false, duration = 3200) {
  el.toast.textContent = msg;
  el.toast.className = isError ? "toast error" : "toast";
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    el.toast.classList.add("hidden");
  }, duration);
}

function setLoading(active, text = "Memisahkan objek dengan RMBG-1.4...") {
  el.loadingText.textContent = text;
  el.loadingOverlay.classList.toggle("hidden", !active);
}

// --- Upload / Drag-Drop / Paste ---
el.btnUpload.addEventListener("click", () => el.fileInput.click());
el.btnDropUpload.addEventListener("click", () => el.fileInput.click());

el.fileInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (file) handleImageFile(file);
  el.fileInput.value = "";
});

el.stage.addEventListener("dragover", (e) => {
  e.preventDefault();
  el.stage.classList.add("drag-over");
});

el.stage.addEventListener("dragleave", (e) => {
  if (!el.stage.contains(e.relatedTarget)) {
    el.stage.classList.remove("drag-over");
  }
});

el.stage.addEventListener("drop", (e) => {
  e.preventDefault();
  el.stage.classList.remove("drag-over");
  const file = e.dataTransfer?.files?.[0];
  if (file && file.type.startsWith("image/")) {
    handleImageFile(file);
  } else {
    showToast("Harap masukkan file gambar (PNG, JPG, WebP).", true);
  }
});

window.addEventListener("paste", (e) => {
  if (!el.exportModal.classList.contains("hidden")) return;
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        handleImageFile(file);
        break;
      }
    }
  }
});

async function handleImageFile(file) {
  setLoading(true, "Memproses gambar dengan RMBG-1.4...");
  try {
    const imgBitmap = await createImageBitmap(file);
    const formData = new FormData();
    formData.append("image", file);

    const res = await fetch("/api/remove-bg", {
      method: "POST",
      body: formData,
    });

    if (!res.ok) {
      let errMsg = `Gagal memproses gambar (HTTP ${res.status})`;
      try {
        const errJson = await res.json();
        if (errJson.error) errMsg = errJson.error;
      } catch {}
      throw new Error(errMsg);
    }

    const inferenceMs = res.headers.get("X-Inference-Ms") || "-";
    const maskBlob = await res.blob();
    const maskBitmap = await createImageBitmap(maskBlob);

    loadIntoEditor(imgBitmap, maskBitmap, file.name || "pasted-image.png", inferenceMs);
    showToast(`Background berhasil dihapus dalam ${inferenceMs} ms`);
  } catch (err) {
    showToast(err.message || "Terjadi kesalahan saat memproses gambar.", true, 5000);
  } finally {
    setLoading(false);
  }
}

function loadIntoEditor(imgBitmap, maskBitmap, filename, inferenceMs) {
  const w = imgBitmap.width;
  const h = imgBitmap.height;

  state.hasImage = true;
  state.imgW = w;
  state.imgH = h;
  state.baseFilename = filename.replace(/\.[^.]+$/, "") || "image";

  originalCanvas.width = w;
  originalCanvas.height = h;
  originalCtx.clearRect(0, 0, w, h);
  originalCtx.drawImage(imgBitmap, 0, 0);

  // Convert grayscale mask PNG (RGB luminance) into pure alpha mask on maskCanvas
  maskCanvas.width = w;
  maskCanvas.height = h;
  maskCtx.clearRect(0, 0, w, h);
  maskCtx.drawImage(maskBitmap, 0, 0, w, h);

  const maskImg = maskCtx.getImageData(0, 0, w, h);
  const d = maskImg.data;
  for (let i = 0; i < d.length; i += 4) {
    const luma = d[i]; // Grayscale R=G=B
    d[i] = 255;
    d[i + 1] = 255;
    d[i + 2] = 255;
    d[i + 3] = luma;
  }
  maskCtx.putImageData(maskImg, 0, 0);

  compositeCanvas.width = w;
  compositeCanvas.height = h;

  // Reset history & store initial AI mask
  state.initialMaskData = maskCtx.getImageData(0, 0, w, h);
  state.history = [cloneImageData(state.initialMaskData)];
  state.historyIndex = 0;
  updateHistoryButtons();

  // Update UI visibility & metadata
  el.dropzone.classList.add("hidden");
  el.viewport.classList.remove("hidden");
  el.zoomBar.classList.remove("hidden");
  el.btnExport.disabled = false;
  el.btnResetMask.disabled = false;

  el.metaFilename.textContent = filename;
  el.metaFilename.title = filename;
  el.metaDims.textContent = `${w} × ${h} px`;
  el.metaTime.textContent = `${inferenceMs} ms`;

  resizeViewport();
  updateComposite();
  fitToScreen();
}

function cloneImageData(imgData) {
  return new ImageData(new Uint8ClampedArray(imgData.data), imgData.width, imgData.height);
}

// --- Compositing & Rendering ---
function resizeViewport() {
  const rect = el.stage.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  el.viewport.width = Math.max(1, Math.floor(rect.width * dpr));
  el.viewport.height = Math.max(1, Math.floor(rect.height * dpr));
  viewportCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function updateComposite() {
  if (!state.hasImage) return;
  compositeCtx.globalCompositeOperation = "source-over";
  compositeCtx.clearRect(0, 0, state.imgW, state.imgH);
  compositeCtx.drawImage(originalCanvas, 0, 0);
  compositeCtx.globalCompositeOperation = "destination-in";
  compositeCtx.drawImage(maskCanvas, 0, 0);
  compositeCtx.globalCompositeOperation = "source-over";
}

function renderViewport() {
  if (!state.hasImage) return;
  const rect = el.stage.getBoundingClientRect();
  const vw = rect.width;
  const vh = rect.height;

  viewportCtx.clearRect(0, 0, vw, vh);

  const drawX = state.panX;
  const drawY = state.panY;
  const drawW = state.imgW * state.zoom;
  const drawH = state.imgH * state.zoom;

  viewportCtx.save();

  // Draw preview background strictly inside the image bounds
  if (state.previewBg === "checker") {
    const pattern = viewportCtx.createPattern(checkerPatternCanvas, "repeat");
    viewportCtx.fillStyle = pattern;
  } else {
    viewportCtx.fillStyle = state.previewBg;
  }
  viewportCtx.fillRect(drawX, drawY, drawW, drawH);

  // Draw composited object
  viewportCtx.imageSmoothingEnabled = state.zoom < 3;
  viewportCtx.drawImage(compositeCanvas, drawX, drawY, drawW, drawH);

  // Subtle frame border around image
  viewportCtx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  viewportCtx.lineWidth = 1;
  viewportCtx.strokeRect(drawX + 0.5, drawY + 0.5, drawW, drawH);

  viewportCtx.restore();

  el.zoomVal.textContent = `${Math.round(state.zoom * 100)}%`;
}

// --- Zoom & Pan ---
function fitToScreen() {
  if (!state.hasImage) return;
  const rect = el.stage.getBoundingClientRect();
  const padding = 48;
  const availW = Math.max(100, rect.width - padding * 2);
  const availH = Math.max(100, rect.height - padding * 2);
  const scale = Math.min(availW / state.imgW, availH / state.imgH, 1);
  state.zoom = Math.max(0.05, scale);
  state.panX = (rect.width - state.imgW * state.zoom) / 2;
  state.panY = (rect.height - state.imgH * state.zoom) / 2;
  renderViewport();
  updateBrushCursorSize();
}

function setZoomAtPoint(newZoom, screenX, screenY) {
  const clamped = Math.min(12, Math.max(0.05, newZoom));
  const imgX = (screenX - state.panX) / state.zoom;
  const imgY = (screenY - state.panY) / state.zoom;
  state.zoom = clamped;
  state.panX = screenX - imgX * state.zoom;
  state.panY = screenY - imgY * state.zoom;
  renderViewport();
  updateBrushCursorSize();
}

el.viewport.addEventListener("wheel", (e) => {
  if (!state.hasImage) return;
  e.preventDefault();
  const rect = el.viewport.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
  setZoomAtPoint(state.zoom * factor, mx, my);
}, { passive: false });

el.btnZoomIn.addEventListener("click", () => {
  const rect = el.viewport.getBoundingClientRect();
  setZoomAtPoint(state.zoom * 1.25, rect.width / 2, rect.height / 2);
});

el.btnZoomOut.addEventListener("click", () => {
  const rect = el.viewport.getBoundingClientRect();
  setZoomAtPoint(state.zoom / 1.25, rect.width / 2, rect.height / 2);
});

el.btnZoomFit.addEventListener("click", fitToScreen);
el.btnZoom100.addEventListener("click", () => {
  const rect = el.viewport.getBoundingClientRect();
  setZoomAtPoint(1, rect.width / 2, rect.height / 2);
});

// --- Brush & Pointer Interaction ---
function screenToImage(clientX, clientY) {
  const rect = el.viewport.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  return {
    sx,
    sy,
    ix: (sx - state.panX) / state.zoom,
    iy: (sy - state.panY) / state.zoom,
  };
}

function activeToolMode() {
  if (state.spaceDown) return "pan";
  return state.tool;
}

function updateBrushCursorSize() {
  const diameter = Math.max(4, state.brushSize * state.zoom);
  el.brushCursor.style.width = `${diameter}px`;
  el.brushCursor.style.height = `${diameter}px`;
  el.brushCursor.classList.toggle("erase", state.tool === "erase");
}

function updateCursorAppearance() {
  const mode = activeToolMode();
  if (!state.hasImage || mode === "pan") {
    el.brushCursor.classList.add("hidden");
    el.viewport.style.cursor = state.isPanning ? "grabbing" : "grab";
  } else {
    el.viewport.style.cursor = "none";
    updateBrushCursorSize();
  }
}

function stampBrush(ix, iy) {
  const radius = state.brushSize / 2;
  const softness = state.brushSoftness / 100;

  maskCtx.save();
  maskCtx.globalCompositeOperation =
    state.tool === "restore" ? "source-over" : "destination-out";

  if (softness <= 0.01 || radius <= 1) {
    maskCtx.fillStyle = "rgba(255, 255, 255, 1)";
    maskCtx.beginPath();
    maskCtx.arc(ix, iy, Math.max(0.5, radius), 0, Math.PI * 2);
    maskCtx.fill();
  } else {
    const innerR = radius * (1 - softness);
    const grad = maskCtx.createRadialGradient(ix, iy, innerR, ix, iy, radius);
    grad.addColorStop(0, "rgba(255, 255, 255, 1)");
    grad.addColorStop(1, "rgba(255, 255, 255, 0)");
    maskCtx.fillStyle = grad;
    maskCtx.beginPath();
    maskCtx.arc(ix, iy, radius, 0, Math.PI * 2);
    maskCtx.fill();
  }

  maskCtx.restore();
}

function strokeLine(x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const step = Math.max(1, (state.brushSize / 2) * 0.25);

  if (dist < step) {
    stampBrush(x1, y1);
    return;
  }

  const steps = Math.ceil(dist / step);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    stampBrush(x0 + dx * t, y0 + dy * t);
  }
}

el.viewport.addEventListener("pointerdown", (e) => {
  if (!state.hasImage) return;
  el.viewport.setPointerCapture(e.pointerId);

  const mode = activeToolMode();
  const isMiddleClick = e.button === 1;

  if (mode === "pan" || isMiddleClick) {
    state.isPanning = true;
    state.lastPointerX = e.clientX;
    state.lastPointerY = e.clientY;
    updateCursorAppearance();
    return;
  }

  if (e.button !== 0) return;

  const { ix, iy } = screenToImage(e.clientX, e.clientY);
  state.isPointerDown = true;
  state.lastImgX = ix;
  state.lastImgY = iy;

  stampBrush(ix, iy);
  updateComposite();
  renderViewport();
});

el.viewport.addEventListener("pointermove", (e) => {
  if (!state.hasImage) return;

  const rect = el.stage.getBoundingClientRect();
  const cx = e.clientX - rect.left;
  const cy = e.clientY - rect.top;

  if (activeToolMode() !== "pan" && !state.isPanning) {
    el.brushCursor.classList.remove("hidden");
    el.brushCursor.style.left = `${cx}px`;
    el.brushCursor.style.top = `${cy}px`;
    updateBrushCursorSize();
  } else {
    el.brushCursor.classList.add("hidden");
  }

  if (state.isPanning) {
    const dx = e.clientX - state.lastPointerX;
    const dy = e.clientY - state.lastPointerY;
    state.panX += dx;
    state.panY += dy;
    state.lastPointerX = e.clientX;
    state.lastPointerY = e.clientY;
    renderViewport();
    return;
  }

  if (!state.isPointerDown) return;

  const { ix, iy } = screenToImage(e.clientX, e.clientY);
  strokeLine(state.lastImgX, state.lastImgY, ix, iy);
  state.lastImgX = ix;
  state.lastImgY = iy;

  updateComposite();
  renderViewport();
});

function finishPointerAction() {
  if (state.isPanning) {
    state.isPanning = false;
    updateCursorAppearance();
  }
  if (state.isPointerDown) {
    state.isPointerDown = false;
    pushHistory();
  }
}

el.viewport.addEventListener("pointerup", finishPointerAction);
el.viewport.addEventListener("pointercancel", finishPointerAction);
el.viewport.addEventListener("pointerleave", () => {
  el.brushCursor.classList.add("hidden");
});

// --- History (Undo / Redo / Reset) ---
function pushHistory() {
  if (!state.hasImage) return;
  const snap = maskCtx.getImageData(0, 0, state.imgW, state.imgH);
  // Drop redo branch
  state.history = state.history.slice(0, state.historyIndex + 1);
  state.history.push(snap);
  if (state.history.length > MAX_HISTORY) {
    state.history.shift();
  }
  state.historyIndex = state.history.length - 1;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  el.btnUndo.disabled = state.historyIndex <= 0;
  el.btnRedo.disabled = state.historyIndex < 0 || state.historyIndex >= state.history.length - 1;
}

function undo() {
  if (state.historyIndex <= 0) return;
  state.historyIndex -= 1;
  maskCtx.putImageData(state.history[state.historyIndex], 0, 0);
  updateComposite();
  renderViewport();
  updateHistoryButtons();
}

function redo() {
  if (state.historyIndex >= state.history.length - 1) return;
  state.historyIndex += 1;
  maskCtx.putImageData(state.history[state.historyIndex], 0, 0);
  updateComposite();
  renderViewport();
  updateHistoryButtons();
}

function resetMask() {
  if (!state.initialMaskData) return;
  maskCtx.putImageData(cloneImageData(state.initialMaskData), 0, 0);
  updateComposite();
  renderViewport();
  pushHistory();
  showToast("Mask dikembalikan ke hasil awal AI.");
}

el.btnUndo.addEventListener("click", undo);
el.btnRedo.addEventListener("click", redo);
el.btnResetMask.addEventListener("click", resetMask);

// --- Tool & Control Listeners ---
function selectTool(tool) {
  state.tool = tool;
  el.toolBtns.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tool === tool);
  });
  updateCursorAppearance();
}

el.toolBtns.forEach((btn) => {
  btn.addEventListener("click", () => selectTool(btn.dataset.tool));
});

el.brushSize.addEventListener("input", () => {
  state.brushSize = Number(el.brushSize.value);
  el.brushSizeVal.textContent = `${state.brushSize} px`;
  updateBrushCursorSize();
});

el.brushSoftness.addEventListener("input", () => {
  state.brushSoftness = Number(el.brushSoftness.value);
  el.brushSoftnessVal.textContent = `${state.brushSoftness}%`;
});

el.bgSwatches.forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".bg-swatch").forEach((s) => s.classList.remove("active"));
    btn.classList.add("active");
    state.previewBg = btn.dataset.bg;
    renderViewport();
  });
});

el.previewBgCustom.addEventListener("input", () => {
  document.querySelectorAll(".bg-swatch").forEach((s) => s.classList.remove("active"));
  el.previewBgCustom.parentElement.classList.add("active");
  state.previewBg = el.previewBgCustom.value;
  renderViewport();
});

// --- Keyboard Shortcuts ---
window.addEventListener("keydown", (e) => {
  if (!el.exportModal.classList.contains("hidden")) {
    if (e.key === "Escape") closeExportModal();
    return;
  }
  if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
    e.preventDefault();
    redo();
    return;
  }

  if (e.code === "Space" && !state.spaceDown) {
    e.preventDefault();
    state.spaceDown = true;
    updateCursorAppearance();
    return;
  }

  const key = e.key.toLowerCase();
  if (key === "r") selectTool("restore");
  else if (key === "e") selectTool("erase");
  else if (key === "h") selectTool("pan");
  else if (key === "[") {
    state.brushSize = Math.max(1, state.brushSize - 5);
    el.brushSize.value = state.brushSize;
    el.brushSizeVal.textContent = `${state.brushSize} px`;
    updateBrushCursorSize();
  } else if (key === "]") {
    state.brushSize = Math.min(200, state.brushSize + 5);
    el.brushSize.value = state.brushSize;
    el.brushSizeVal.textContent = `${state.brushSize} px`;
    updateBrushCursorSize();
  } else if (key === "0") {
    fitToScreen();
  } else if (key === "1") {
    const rect = el.viewport.getBoundingClientRect();
    setZoomAtPoint(1, rect.width / 2, rect.height / 2);
  } else if (key === "+" || key === "=") {
    const rect = el.viewport.getBoundingClientRect();
    setZoomAtPoint(state.zoom * 1.25, rect.width / 2, rect.height / 2);
  } else if (key === "-") {
    const rect = el.viewport.getBoundingClientRect();
    setZoomAtPoint(state.zoom / 1.25, rect.width / 2, rect.height / 2);
  }
});

window.addEventListener("keyup", (e) => {
  if (e.code === "Space") {
    state.spaceDown = false;
    updateCursorAppearance();
  }
});

// --- Export Modal ---
function openExportModal() {
  if (!state.hasImage) return;
  updateExportFilename();
  el.exportModal.classList.remove("hidden");
}

function closeExportModal() {
  el.exportModal.classList.add("hidden");
}

function updateExportFilename() {
  const ext = state.exportFormat === "jpeg" ? "jpg" : state.exportFormat;
  el.exportFilename.value = `${state.baseFilename}-nobg.${ext}`;
}

el.btnExport.addEventListener("click", openExportModal);
el.btnCloseExport.addEventListener("click", closeExportModal);
el.btnCancelExport.addEventListener("click", closeExportModal);
el.exportModal.addEventListener("click", (e) => {
  if (e.target === el.exportModal) closeExportModal();
});

el.formatTabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    el.formatTabs.forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    state.exportFormat = tab.dataset.format;

    el.qualityGroup.classList.toggle("hidden", state.exportFormat === "png");
    el.jpgBgGroup.classList.toggle("hidden", state.exportFormat !== "jpeg");
    updateExportFilename();
  });
});

el.exportQuality.addEventListener("input", () => {
  el.exportQualityVal.textContent = `${el.exportQuality.value}%`;
});

el.colorChips.forEach((chip) => {
  chip.addEventListener("click", () => {
    el.exportBgColor.value = chip.dataset.color;
  });
});

el.btnConfirmExport.addEventListener("click", () => {
  if (!state.hasImage) return;

  const outCanvas = document.createElement("canvas");
  outCanvas.width = state.imgW;
  outCanvas.height = state.imgH;
  const outCtx = outCanvas.getContext("2d");

  if (state.exportFormat === "jpeg") {
    outCtx.fillStyle = el.exportBgColor.value || "#ffffff";
    outCtx.fillRect(0, 0, state.imgW, state.imgH);
  }
  outCtx.drawImage(compositeCanvas, 0, 0);

  const mime = `image/${state.exportFormat}`;
  const quality = Number(el.exportQuality.value) / 100;
  const filename = el.exportFilename.value.trim() || `${state.baseFilename}-nobg.${state.exportFormat === "jpeg" ? "jpg" : state.exportFormat}`;

  outCanvas.toBlob(
    (blob) => {
      if (!blob) {
        showToast("Gagal membuat file export.", true);
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      closeExportModal();
      showToast(`Berhasil mengunduh ${filename}`);
    },
    mime,
    state.exportFormat === "png" ? undefined : quality
  );
});
