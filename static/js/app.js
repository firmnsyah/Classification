/* ═══════════════════════════════════════════════════════════════
   Volunteer Classification — Frontend
   Vanilla JS ES module · communicates with Flask API
═══════════════════════════════════════════════════════════════ */

// ─── Dark mode toggle ─────────────────────────────────────────────────────────
{
  const html = document.documentElement;
  if (localStorage.getItem("theme") === "dark")
    html.setAttribute("data-theme", "dark");
  document.getElementById("darkToggle")?.addEventListener("click", () => {
    const isDark = html.getAttribute("data-theme") === "dark";
    if (isDark) {
      html.removeAttribute("data-theme");
      localStorage.setItem("theme", "light");
    } else {
      html.setAttribute("data-theme", "dark");
      localStorage.setItem("theme", "dark");
    }
  });
}

// ─── Constants ───────────────────────────────────────────────────────────────
const REQUIRED_COLS = [
  "nama",
  "nim",
  "pengalaman kegiatan",
  "pengalaman organisasi",
  "bakat khusus",
];

// Per-category accent colors  (must match notebook label set)
const CAT_COLORS = {
  "Liaison Officer": { bg: "#EFF6FF", fg: "#2563EB" },
  "Graphic Designer": { bg: "#F5F3FF", fg: "#7C3AED" },
  "News Writer": { bg: "#FFFBEB", fg: "#B45309" },
  Photographer: { bg: "#F0FDF4", fg: "#16A34A" },
  Videographer: { bg: "#FFF1F2", fg: "#E11D48" },
  "Tidak Terklasifikasi": { bg: "#F3F4F6", fg: "#6B7280" },
};
const CAT_STAT_COLOR = {
  "Liaison Officer": "oklch(0.62 0.18 25)",
  "Graphic Designer": "oklch(0.55 0.15 280)",
  "News Writer": "oklch(0.65 0.14 85)",
  Photographer: "oklch(0.52 0.18 155)",
  Videographer: "oklch(0.58 0.20 330)",
  "Tidak Terklasifikasi": "var(--fg-muted)",
};

// ─── State ────────────────────────────────────────────────────────────────────
const state = {
  step: "upload", // upload | validating | invalid | preview | processing | result
  files: [], // [{name, rows, columns, preview, fileObj}]
  activeIdx: 0,
  error: "",
  taskId: null,
  progress: 0,
  result: null, // task payload when done
};

// ─── Helpers ─────────────────────────────────────────────────────────────────
function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function set(partial) {
  Object.assign(state, partial);
  render();
}

// ─── API calls ───────────────────────────────────────────────────────────────
// Fetch wrapper: retries network failures with small backoff (handles dev
// server "still warming up" scenario), surfaces error message instead of
// throwing into the void, parses JSON safely.
async function fetchJson(url, options, { retries = 2, backoff = 600 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, options);
      let data = {};
      try {
        data = await res.json();
      } catch {
        return {
          ok: false,
          error: `Respons server tidak valid (HTTP ${res.status}).`,
        };
      }
      return { ok: res.ok, ...data };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, backoff * (attempt + 1)));
      }
    }
  }
  return {
    ok: false,
    error: `Tidak bisa terhubung ke server (${lastErr?.message ?? "network error"}). Pastikan server Flask berjalan.`,
  };
}

async function apiValidate(file) {
  const fd = new FormData();
  fd.append("file", file);
  return fetchJson("/api/validate", { method: "POST", body: fd });
}

async function apiClassify(files) {
  const fd = new FormData();
  files.forEach((f) => fd.append("files[]", f.fileObj));
  return fetchJson("/api/classify", { method: "POST", body: fd });
}

// One-shot warmup: ping /api/health on page load so the first user action
// doesn't pay the cost of model lazy-load / cold connections. Silent on
// success — only logs if it fails.
async function warmupServer() {
  try {
    await fetch("/api/health", { method: "GET", cache: "no-store" });
  } catch (err) {
    console.warn("Server warmup ping failed:", err);
  }
}

// ─── Step Indicator ──────────────────────────────────────────────────────────
const STEP_ORDER = {
  upload: 0,
  validating: 0,
  invalid: 0,
  preview: 1,
  processing: 1,
  result: 2,
};
const STEP_LABELS = ["Upload", "Preview", "Hasil"];

function renderSteps() {
  const cur = STEP_ORDER[state.step] ?? 0;
  return STEP_LABELS.map((label, i) => {
    const done = i < cur;
    const active = i === cur;
    const dotCls = done ? "done" : active ? "active" : "";
    const lblCls = done ? "done" : active ? "active" : "";
    return `
      ${i > 0 ? `<div class="step-line${i <= cur ? " done" : ""}"></div>` : ""}
      <div class="step">
        <div class="step-dot ${dotCls}">${i + 1}</div>
        <span class="step-label ${lblCls}">${label}</span>
      </div>`;
  }).join("");
}

// ─── Upload Step ─────────────────────────────────────────────────────────────
function renderUpload() {
  return `
    <div class="upload-step">
      <h1 class="upload-title">Upload Data Volunteer</h1>
      <p class="upload-desc">
        Upload file <span class="code-pill">.csv</span> atau
        <span class="code-pill">.xlsx</span> yang berisi data volunteer.
        File akan divalidasi, dibersihkan, lalu diklasifikasikan menggunakan model SVM yang telah dilatih.
      </p>
      <div class="drop-zone" id="dz">
        <input type="file" id="file-inp" accept=".csv,.xlsx,.xls" style="display:none" />
        <div class="dz-icon">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none"
               stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
          </svg>
        </div>
        <p class="dz-title">Drag &amp; drop file di sini</p>
        <p class="dz-sub">atau klik untuk memilih file</p>
      </div>
      <div class="required-info">
        <strong>Kolom yang diperlukan:</strong>
        ${REQUIRED_COLS.map((c) => `<span class="col-tag">${c}</span>`).join("")}
      </div>
    </div>`;
}

// ─── Validating Step ─────────────────────────────────────────────────────────
function renderValidating() {
  return `
    <div class="center-panel">
      <div class="spinner"></div>
      <h2>Memeriksa file…</h2>
      <p>Memvalidasi <strong>${esc(state.validatingName)}</strong></p>
    </div>`;
}

// ─── Invalid Step ─────────────────────────────────────────────────────────────
function renderInvalid() {
  return `
    <div class="error-panel">
      <div class="error-icon">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none"
             stroke="var(--error)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"/>
          <line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>
        </svg>
      </div>
      <h2 class="error-title">Validasi Gagal</h2>
      <p class="error-msg">${esc(state.error)}</p>
      <button class="btn btn-primary" onclick="doReset()">Upload Ulang</button>
    </div>`;
}

// ─── Preview Step ────────────────────────────────────────────────────────────
function renderPreview() {
  const f = state.files[state.activeIdx];
  const total = state.files.reduce((s, x) => s + x.rows, 0);

  const tabs = state.files
    .map((file, i) => {
      const active = i === state.activeIdx;
      return `
      <div class="file-tab${active ? " active" : ""}" onclick="selectTab(${i})">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none"
             stroke="${active ? "var(--accent)" : "var(--fg-muted)"}"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
          <polyline points="14 2 14 8 20 8"/>
        </svg>
        <div class="tab-info">
          <p class="tab-name" title="${esc(file.name)}">${esc(file.name)}</p>
          <p class="tab-rows">${file.rows} baris</p>
        </div>
        <button class="tab-remove" onclick="removeTab(event,${i})">×</button>
      </div>`;
    })
    .join("");

  const toast = state.error
    ? `
    <div class="toast toast-error">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none"
           stroke="var(--error)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="10"/>
        <line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
      </svg>
      <span class="toast-msg">${esc(state.error)}</span>
      <button class="toast-close" onclick="clearError()">×</button>
    </div>`
    : "";

  return `
    <div class="preview-step">
      <div class="preview-header">
        <div>
          <h2>${esc(state.files.length)} file · ${total} total baris</h2>
          <p>Periksa data sebelum diproses</p>
        </div>
        <label class="btn btn-primary btn-sm" style="cursor:pointer">
          + Tambah File
          <input type="file" accept=".csv,.xlsx,.xls" style="display:none"
                 onchange="handleAddFile(this)" />
        </label>
      </div>
      ${toast}
      <div class="file-tabs">${tabs}</div>
      ${f ? renderTable(f.columns, f.preview) : ""}
      <button class="btn btn-primary gradient full" style="margin-top:24px"
              onclick="doProcess()">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
             stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"/><polyline points="12 8 16 12 12 16"/>
          <line x1="8" y1="12" x2="16" y2="12"/>
        </svg>
        Proses Klasifikasi ${total} data
      </button>
    </div>`;
}

// ─── Data Table ───────────────────────────────────────────────────────────────
function renderTable(columns, rows, highlight = null) {
  const headers = columns.map((c) => `<th>${esc(c)}</th>`).join("");
  const body = rows
    .map(
      (row) => `
    <tr>${columns
      .map((c) => {
        const val = String(row[c] ?? "");
        if (c === highlight || c === "PREDIKSI_SVM") {
          const cats = val
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          if (cats.length) {
            const badges = cats
              .map((cat) => {
                const col =
                  CAT_COLORS[cat] ?? CAT_COLORS["Tidak Terklasifikasi"];
                return `<span class="badge" style="background:${col.bg};color:${col.fg}">${esc(cat)}</span>`;
              })
              .join("");
            return `<td>${badges}</td>`;
          }
        }
        return `<td title="${esc(val)}">${esc(val)}</td>`;
      })
      .join("")}</tr>`,
    )
    .join("");

  return `
    <div class="table-card">
      <div class="table-scroll">
        <table>
          <thead><tr>${headers}</tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    </div>`;
}

// ─── Processing Step ──────────────────────────────────────────────────────────
function renderProcessing() {
  return `
    <div class="center-panel processing-step">
      <div class="processing-icon">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none"
             stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             style="animation:spin 2s linear infinite">
          <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
        </svg>
      </div>
      <h2>Sedang memproses file, tunggu sebentar…</h2>
      <p>Cleaning teks → TF-IDF → SVM Classification</p>
      <div class="progress-track">
        <div class="progress-bg">
          <div class="progress-fill" id="prog-fill" style="width:${state.progress}%"></div>
        </div>
        <div class="progress-meta">
          <span class="progress-label">Mengklasifikasikan data volunteer…</span>
          <span class="progress-pct" id="prog-pct">${state.progress}%</span>
        </div>
      </div>
    </div>`;
}

// ─── EDA Section ──────────────────────────────────────────────────────────────
function renderEDA(r) {
  const dupCount = r.dup_count ?? 0;
  const rawTotal = r.raw_total ?? r.total ?? 0;
  const emptyCount = r.empty_count ?? 0;
  const total = r.total ?? 0;

  // Duplicate NIM chip list
  const dupNims = r.dup_nims ?? [];
  const dupNimHtml =
    dupCount > 0
      ? `
    <div class="dup-list">
      <strong>${dupCount} baris duplikat dihapus</strong> berdasarkan kolom NIM.
      ${
        dupNims.length
          ? `NIM: ${dupNims.map((n) => `<span class="dup-nim">${esc(n)}</span>`).join("")}
      ${dupCount > dupNims.length ? `<span style="color:var(--warn);font-size:11px">+${dupCount - dupNims.length} lainnya</span>` : ""}`
          : ""
      }
    </div>`
      : "";

  // Category distribution bars
  const allStats = { ...(r.stats ?? {}) };
  if (r.unclassified > 0) allStats["Tidak Terklasifikasi"] = r.unclassified;

  const bars = Object.entries(allStats)
    .map(([cat, count]) => {
      const pct = total > 0 ? Math.round((count / total) * 100) : 0;
      const color = CAT_STAT_COLOR[cat] ?? "var(--accent)";
      return `
      <div class="dist-row">
        <span class="dist-cat" title="${esc(cat)}">${esc(cat)}</span>
        <div class="dist-track">
          <div class="dist-fill" style="width:${pct}%;background:${color}"></div>
        </div>
        <span class="dist-count">${count} <span class="dist-pct">(${pct}%)</span></span>
      </div>`;
    })
    .join("");

  return `
    <div class="eda-section">
      <p class="section-title">Ringkasan Pembersihan Data</p>
      <div class="eda-cards">
        <div class="eda-card primary">
          <div class="eda-icon blue">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="var(--accent)"
                 stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
              <circle cx="9" cy="7" r="4"/>
              <path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>
            </svg>
          </div>
          <div class="eda-info">
            <p class="eda-num blue">${rawTotal}</p>
            <p class="eda-label">Total Data Masuk</p>
          </div>
        </div>
        <div class="eda-card warn">
          <div class="eda-icon orange">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="var(--warn)"
                 stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/>
              <path d="M10 11v6"/><path d="M14 11v6"/>
              <path d="M9 6V4h6v2"/>
            </svg>
          </div>
          <div class="eda-info">
            <p class="eda-num orange">${dupCount}</p>
            <p class="eda-label">Duplikat NIM Dihapus</p>
          </div>
        </div>
        <div class="eda-card success">
          <div class="eda-icon green">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="var(--success)"
                 stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"/>
            </svg>
          </div>
          <div class="eda-info">
            <p class="eda-num green">${total}</p>
            <p class="eda-label">Data Diproses</p>
          </div>
        </div>
        <div class="eda-card muted">
          <div class="eda-icon gray">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="var(--fg-muted)"
                 stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10"/>
              <line x1="12" y1="8" x2="12" y2="12"/>
              <line x1="12" y1="16" x2="12.01" y2="16"/>
            </svg>
          </div>
          <div class="eda-info">
            <p class="eda-num gray">${emptyCount}</p>
            <p class="eda-label">Baris Teks Kosong</p>
          </div>
        </div>
      </div>
      ${dupNimHtml}

      <p class="section-title" style="margin-top:24px">Distribusi Prediksi Kategori</p>
      <div class="dist-bars">${bars}</div>
    </div>`;
}

// ─── Result Step ──────────────────────────────────────────────────────────────
function renderResult() {
  const r = state.result;
  const allStats = { ...(r.stats ?? {}) };
  if (r.unclassified > 0) allStats["Tidak Terklasifikasi"] = r.unclassified;

  const statsCards = Object.entries(allStats)
    .map(
      ([cat, count]) => `
    <div class="stat-card">
      <p class="stat-count" style="color:${CAT_STAT_COLOR[cat] ?? "var(--accent)"}">${count}</p>
      <p class="stat-label">${esc(cat)}</p>
    </div>`,
    )
    .join("");

  const moreRows =
    (r.total ?? 0) > 10
      ? `<div class="table-more">dan ${r.total - 10} baris lainnya…</div>`
      : "";

  return `
    <div class="result-step">
      <div class="result-header">
        </div>
        <h2 font-size="20px" font-weight="600">Klasifikasi Selesai</h2>
      </div>
      <p class="result-sub">${r.total ?? 0} volunteer telah diklasifikasikan menggunakan model SVM</p>

      ${renderEDA(r)}

      <p class="section-title">Hasil Klasifikasi (Preview 10 baris)</p>
      <div class="stats-grid">${statsCards}</div>

      <div class="table-card" style="margin-bottom:28px">
        <div class="table-scroll">
          <table>
            <thead><tr>${(r.columns ?? []).map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
            <tbody>
              ${(r.preview ?? [])
                .map(
                  (row) => `
                <tr>${(r.columns ?? [])
                  .map((c) => {
                    const val = String(row[c] ?? "");
                    if (c === "PREDIKSI_SVM") {
                      const cats = val
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean);
                      const badges = (
                        cats.length ? cats : ["Tidak Terklasifikasi"]
                      )
                        .map((cat) => {
                          const col =
                            CAT_COLORS[cat] ??
                            CAT_COLORS["Tidak Terklasifikasi"];
                          return `<span class="badge" style="background:${col.bg};color:${col.fg}">${esc(cat)}</span>`;
                        })
                        .join("");
                      return `<td style="white-space:normal;min-width:160px">${badges}</td>`;
                    }
                    return `<td title="${esc(val)}">${esc(val)}</td>`;
                  })
                  .join("")}</tr>`,
                )
                .join("")}
            </tbody>
          </table>
        </div>
        ${moreRows}
      </div>

      <div class="result-actions">
        <a href="/api/download/${esc(state.taskId)}" class="btn btn-primary gradient" download>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
          Download Hasil (.xlsx)
        </a>
        <button class="btn btn-secondary" onclick="doReset()">Upload Baru</button>
      </div>
    </div>`;
}

// ─── Main Render ──────────────────────────────────────────────────────────────
function render() {
  const app = document.getElementById("app");
  if (!app) return;

  let content;
  switch (state.step) {
    case "upload":
      content = renderUpload();
      break;
    case "validating":
      content = renderValidating();
      break;
    case "invalid":
      content = renderInvalid();
      break;
    case "preview":
      content = renderPreview();
      break;
    case "processing":
      content = renderProcessing();
      break;
    case "result":
      content = renderResult();
      break;
    default:
      content = renderUpload();
  }

  app.innerHTML = `
    <div class="steps">${renderSteps()}</div>
    ${content}
  `;

  attachUploadEvents();
}

// ─── Event wiring ────────────────────────────────────────────────────────────
function attachUploadEvents() {
  const dz = document.getElementById("dz");
  const inp = document.getElementById("file-inp");
  if (!dz) return;

  dz.addEventListener("dragover", (e) => {
    e.preventDefault();
    dz.classList.add("drag-over");
  });
  dz.addEventListener("dragleave", () => dz.classList.remove("drag-over"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("drag-over");
    handleFile(e.dataTransfer.files[0]);
  });
  dz.addEventListener("click", () => inp?.click());
  inp?.addEventListener("change", (e) => {
    handleFile(e.target.files[0]);
    inp.value = "";
  });
}

// ─── Actions ─────────────────────────────────────────────────────────────────
async function handleFile(file) {
  if (!file) return;
  set({ step: "validating", validatingName: file.name, error: "" });

  const data = await apiValidate(file);

  if (!data.ok) {
    // If files already in preview — stay there, show error toast
    if (state.files.length > 0) {
      set({ step: "preview", error: data.error });
    } else {
      set({ step: "invalid", error: data.error });
    }
    return;
  }

  const entry = {
    name: file.name,
    rows: data.rows,
    columns: data.columns,
    preview: data.preview,
    fileObj: file,
  };
  set({
    step: "preview",
    files: [...state.files, entry],
    activeIdx: state.files.length,
    error: "",
  });
}

// Called from inline onchange on "+ Tambah File" input
window.handleAddFile = function (input) {
  const file = input.files[0];
  input.value = "";
  if (file) handleFile(file);
};

window.selectTab = function (idx) {
  set({ activeIdx: idx });
};
window.clearError = function () {
  set({ error: "" });
};

window.removeTab = function (e, idx) {
  e.stopPropagation();
  const next = state.files.filter((_, i) => i !== idx);
  if (!next.length) {
    doReset();
    return;
  }
  const nextIdx = Math.min(state.activeIdx, next.length - 1);
  set({ files: next, activeIdx: nextIdx });
};

async function doProcess() {
  if (!state.files.length) return;
  set({ step: "processing", progress: 0 });

  const data = await apiClassify(state.files);
  if (!data.ok) {
    set({ step: "preview", error: data.error || "Gagal memulai klasifikasi." });
    return;
  }

  state.taskId = data.task_id;
  streamProgress(data.task_id);
}

function streamProgress(taskId) {
  const es = new EventSource(`/api/progress/${taskId}`);

  es.onmessage = (event) => {
    const payload = JSON.parse(event.data);

    // Update progress bar in-place without full re-render (avoids flicker)
    const fill = document.getElementById("prog-fill");
    const pct = document.getElementById("prog-pct");
    if (fill) fill.style.width = payload.progress + "%";
    if (pct) pct.textContent = payload.progress + "%";
    state.progress = payload.progress;

    if (payload.status === "done") {
      es.close();
      set({ step: "result", result: payload, progress: 100 });
    } else if (payload.status === "error") {
      es.close();
      set({
        step: "preview",
        error: payload.error || "Terjadi kesalahan saat memproses.",
      });
    }
  };

  es.onerror = () => {
    // Browser auto-reconnects on transient EventSource errors; only treat
    // the connection as truly broken when it has reached CLOSED state.
    if (es.readyState !== EventSource.CLOSED) return;
    set({
      step: "preview",
      error: "Koneksi ke server terputus saat memproses. Silakan coba lagi.",
    });
  };
}

function doReset() {
  Object.assign(state, {
    step: "upload",
    files: [],
    activeIdx: 0,
    error: "",
    taskId: null,
    progress: 0,
    result: null,
  });
  render();
}

// Expose actions used in inline onclick attributes
window.doProcess = doProcess;
window.doReset = doReset;

// ─── Pending file from landing page ──────────────────────────────────────────
// Landing page validates a file then stores it in sessionStorage and redirects
// here. If we find one, restore it as state.files[0] and jump straight to preview.
function maybeLoadPendingFile() {
  const stored = sessionStorage.getItem("pendingFile");
  if (!stored) return;

  // Always remove first so a stale entry can't trap us in a loop on errors
  sessionStorage.removeItem("pendingFile");

  let data;
  try {
    data = JSON.parse(stored);
  } catch {
    return;
  }
  if (!data || !data.base64 || !data.name) return;

  try {
    const bin = atob(data.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const fileObj = new File([bytes], data.name, {
      type: data.type || "application/octet-stream",
    });

    state.files = [
      {
        name: data.name,
        rows: data.rows,
        columns: data.columns,
        preview: data.preview,
        fileObj,
      },
    ];
    state.activeIdx = 0;
    state.step = "preview";
    state.error = "";
  } catch (err) {
    console.error("Failed to restore pending file:", err);
  }
}

// ─── Boot ─────────────────────────────────────────────────────────────────────
warmupServer(); // fire-and-forget — warms model/Sastrawi before first user action
maybeLoadPendingFile();
render();
