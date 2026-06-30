import io
import os
import re
import uuid
import json
import threading
import time
from pathlib import Path
from collections import Counter

import numpy as np
import pandas as pd
import joblib
from flask import Flask, request, jsonify, render_template, Response, send_file

# ─── Sastrawi (Indonesian NLP) ────────────────────────────────────────────────
try:
    from Sastrawi.StopWordRemover.StopWordRemoverFactory import StopWordRemoverFactory
    from Sastrawi.Stemmer.StemmerFactory import StemmerFactory

    _base_stopwords = set(StopWordRemoverFactory().get_stop_words())
    # Mirror notebook stopword set exactly so train-time and inference-time
    # preprocessing are identical.
    _domain_stopwords = {
        'lainnya', 'nan', 'dll', 'dsb', 'etc', 'yg', 'dgn',
        'tsb', 'orang', 'kali', 'tahun', 'bulan', 'waktu',
        'kegiatan', 'acara', 'universitas hasanuddin', 'unhas',
        'mahasiswa', 'hasanuddin', 'universitas',
    }
    STOPWORDS = _base_stopwords | _domain_stopwords
    _stemmer = StemmerFactory().create_stemmer()
    SASTRAWI_OK = True
except ImportError:
    STOPWORDS = set()
    _stemmer = None
    SASTRAWI_OK = False

# ─── App & Paths ──────────────────────────────────────────────────────────────
app = Flask(__name__)
BASE_DIR = Path(__file__).parent
# Prefer a self-contained local models/ dir (used in production / standalone
# deploy). Fall back to the sibling Pipeline/Output used during local dev so
# the app keeps working from the full repo checkout.
_LOCAL_MODELS = BASE_DIR / 'models'
_PIPELINE_MODELS = BASE_DIR.parent / 'Pipeline' / 'Output'
MODEL_DIR = _LOCAL_MODELS if (_LOCAL_MODELS / 'svm_pipeline.joblib').exists() else _PIPELINE_MODELS
RESULTS_DIR = BASE_DIR / 'static' / 'results'
RESULTS_DIR.mkdir(parents=True, exist_ok=True)

# ─── Load Models ──────────────────────────────────────────────────────────────
# svm_pipeline.joblib = TF-IDF + LinearSVC(OvR) dalam satu objek (output notebook
# terbaru). thresholds_optimal.joblib = per-kategori threshold hasil tuning di
# notebook; dipakai bersama decision_function() untuk inference yang konsisten
# dengan evaluasi (bukan model.predict() default).
pipeline = joblib.load(MODEL_DIR / 'svm_pipeline.joblib')
mlb = joblib.load(MODEL_DIR / 'multilabel_binarizer.joblib')
thresholds_optimal: dict[str, float] = joblib.load(MODEL_DIR / 'thresholds_optimal.joblib')

# ─── Constants ────────────────────────────────────────────────────────────────
REQUIRED_COLS = ['nama', 'nim', 'pengalaman kegiatan', 'pengalaman organisasi', 'bakat khusus']

# In-memory task store  {task_id: dict}
_tasks: dict[str, dict] = {}


# ─── Text Preprocessing ───────────────────────────────────────────────────────
_stem_cache: dict[str, str] = {}

def _stem(word: str) -> str:
    if word not in _stem_cache:
        _stem_cache[word] = _stemmer.stem(word)
    return _stem_cache[word]


def preprocess(text: str) -> str:
    """Mirror notebook preprocess_text() exactly: case fold → strip URLs/emails
    → keep only alpha → normalize whitespace → remove stopwords & short tokens
    → stem. Regex patterns identical to notebook cell 32."""
    text = str(text).lower()
    text = re.sub(r'http\S+|www\S+', ' ', text)
    text = re.sub(r'\S+@\S+', ' ', text)
    text = re.sub(r'[^a-z\s]', ' ', text)
    text = re.sub(r'\s+', ' ', text).strip()
    tokens = [t for t in text.split() if t not in STOPWORDS and len(t) > 2]
    if _stemmer:
        tokens = [_stem(t) for t in tokens]
    return ' '.join(tokens)


def predict_with_thresholds(texts: list[str]) -> np.ndarray:
    """Mirror notebook inference: decision_function + per-class tuned threshold."""
    scores = pipeline.decision_function(texts)
    preds = np.zeros_like(scores, dtype=int)
    for i, cat in enumerate(mlb.classes_):
        t = thresholds_optimal.get(cat, 0.0)
        preds[:, i] = (scores[:, i] > t).astype(int)
    return preds


# ─── File Reading ─────────────────────────────────────────────────────────────
def read_upload(file_storage) -> pd.DataFrame:
    name = file_storage.filename.lower()
    if name.endswith('.csv'):
        return pd.read_csv(file_storage, dtype=str).fillna('')
    return pd.read_excel(file_storage, dtype=str).fillna('')


def _fast_preview(raw: bytes, filename: str, nrows: int = 8):
    """Preview first nrows + accurate row count without full pandas parse."""
    import openpyxl

    if filename.endswith('.csv'):
        # Preview: read only first nrows
        df = pd.read_csv(io.BytesIO(raw), dtype=str, nrows=nrows).fillna('')
        # Accurate count: read first column only (pandas skips all other cols)
        row_count = len(pd.read_csv(io.BytesIO(raw), dtype=str, usecols=[0]))
    else:
        # Preview: read only first nrows
        df = pd.read_excel(io.BytesIO(raw), dtype=str, nrows=nrows).fillna('')
        # Accurate count: stream rows via openpyxl read_only (no cell value parsing)
        wb = openpyxl.load_workbook(io.BytesIO(raw), read_only=True)
        ws = wb.active
        row_count = max(0, sum(1 for _ in ws.iter_rows()) - 1) if ws else 0
        wb.close()
    return df, row_count


# ─── Routes ───────────────────────────────────────────────────────────────────
@app.route('/')
def landing():
    return render_template('landing.html')


@app.route('/classify')
def index():
    return render_template('index.html', sastrawi=SASTRAWI_OK)


@app.route('/api/validate', methods=['POST'])
def validate():
    if 'file' not in request.files:
        return jsonify({'error': 'Tidak ada file yang dikirim.'}), 400

    f = request.files['file']
    try:
        df, row_count = _fast_preview(f.read(), (f.filename or '').lower())
    except Exception as exc:
        return jsonify({'error': f'Gagal membaca file: {exc}'}), 400

    cols_norm = [c.lower().strip() for c in df.columns]
    missing = [c for c in REQUIRED_COLS if c not in cols_norm]
    if missing:
        return jsonify({'error': f'Kolom tidak ditemukan: {", ".join(missing)}'}), 422

    return jsonify({
        'columns': list(df.columns),
        'rows': row_count,
        'preview': df.to_dict('records'),
    })


@app.route('/api/classify', methods=['POST'])
def classify():
    uploaded = request.files.getlist('files[]')
    if not uploaded:
        return jsonify({'error': 'Tidak ada file yang dikirim.'}), 400

    try:
        frames = [read_upload(f) for f in uploaded]
        df = pd.concat(frames, ignore_index=True)
    except Exception as exc:
        return jsonify({'error': f'Gagal membaca file: {exc}'}), 400

    task_id = str(uuid.uuid4())
    _tasks[task_id] = {'progress': 0, 'status': 'running', 'error': None}
    threading.Thread(target=_run_classification, args=(task_id, df), daemon=True).start()
    return jsonify({'task_id': task_id})


def _run_classification(task_id: str, df: pd.DataFrame):
    t = _tasks[task_id]
    try:
        raw_total = len(df)
        t['progress'] = 3

        # Step 1 — deduplicate by NIM (case-insensitive, whitespace-stripped)
        col_map = {c.lower().strip(): c for c in df.columns}
        dup_count = 0
        dup_nims: list[str] = []
        nim_col = col_map.get('nim')
        if nim_col:
            nim_key = df[nim_col].astype(str).str.strip().str.lower()
            duplicated_mask = nim_key.duplicated(keep='first')
            dup_nims = df.loc[duplicated_mask, nim_col].astype(str).tolist()
            dup_count = int(duplicated_mask.sum())
            df = df[~duplicated_mask].reset_index(drop=True)

        n = len(df)
        t['progress'] = 8

        # Rebuild col_map after dedup
        col_map = {c.lower().strip(): c for c in df.columns}

        def get_col(name: str) -> pd.Series:
            return df[col_map[name]].astype(str) if name in col_map else pd.Series([''] * n)

        # Step 2 — combine text fields (mirrors notebook TEXT_GABUNGAN)
        raw_text = (
            get_col('pengalaman kegiatan') + ' | ' +
            get_col('pengalaman organisasi') + ' | ' +
            get_col('bakat khusus')
        )

        # Step 3 — clean / preprocess each row
        cleaned: list[str] = []
        for i, txt in enumerate(raw_text):
            cleaned.append(preprocess(txt))
            if i % max(1, n // 50) == 0:
                t['progress'] = 8 + int(i / n * 52)   # 8 → 60

        empty_count = sum(1 for c in cleaned if not c.strip())
        t['progress'] = 60

        # Step 4 — Pipeline (TF-IDF + SVM) predict dengan tuned threshold per kelas
        y_pred = predict_with_thresholds(cleaned)
        t['progress'] = 88

        # Step 5 — decode multi-labels
        label_tuples = mlb.inverse_transform(y_pred)
        pred_strings = [', '.join(lb) if lb else 'Tidak Terklasifikasi' for lb in label_tuples]

        # Step 7 — build result DataFrame
        result_df = df.copy()
        result_df['TEXT_GABUNGAN'] = raw_text.values
        result_df['TEXT_CLEAN'] = cleaned
        result_df['PREDIKSI_SVM'] = pred_strings
        t['progress'] = 95

        # Step 8 — persist as XLSX
        out_path = RESULTS_DIR / f'{task_id}.xlsx'
        result_df.to_excel(out_path, index=False, sheet_name='Hasil Klasifikasi')

        flat_labels = [lb for tup in label_tuples for lb in tup]
        stats = dict(Counter(flat_labels))
        unclassified = sum(1 for lb in label_tuples if not lb)

        t.update({
            'progress': 100,
            'status': 'done',
            'raw_total': raw_total,
            'dup_count': dup_count,
            'dup_nims': dup_nims[:20],   # cap at 20 for payload size
            'empty_count': empty_count,
            'total': n,
            'stats': stats,
            'unclassified': unclassified,
            'columns': list(result_df.columns),
            'preview': result_df.head(10).to_dict('records'),
            '_file': f'{task_id}.xlsx',
        })

    except Exception as exc:
        t.update({'status': 'error', 'error': str(exc)})


@app.route('/api/progress/<task_id>')
def progress(task_id: str):
    """Server-Sent Events stream — emits task state until done or error."""
    def stream():
        while True:
            task = _tasks.get(task_id)
            if not task:
                yield f'data: {json.dumps({"status": "error", "error": "Task not found"})}\n\n'
                return
            # Never send the internal file path to the client
            payload = {k: v for k, v in task.items() if k != '_file'}
            yield f'data: {json.dumps(payload)}\n\n'
            if task['status'] in ('done', 'error'):
                return
            time.sleep(0.25)

    return Response(
        stream(),
        mimetype='text/event-stream',
        headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'},
    )


@app.route('/api/download/<task_id>')
def download(task_id: str):
    task = _tasks.get(task_id)
    if not task or task['status'] != 'done':
        return jsonify({'error': 'Hasil tidak tersedia.'}), 404
    return send_file(
        RESULTS_DIR / task['_file'],
        as_attachment=True,
        download_name='hasil_klasifikasi_volunteer.xlsx',
        mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )


@app.route('/api/health')
def health():
    """Cheap readiness check — frontend pings this once on page load to
    confirm the server is fully up before user attempts an upload."""
    return jsonify({
        'ok': True,
        'sastrawi': SASTRAWI_OK,
        'classes': list(mlb.classes_),
    })


# ─── Cleanup old result files (older than 2 hours) ───────────────────────────
def _cleanup_results():
    while True:
        time.sleep(3600)
        cutoff = time.time() - 7200
        for p in RESULTS_DIR.glob('*.xlsx'):
            if p.stat().st_mtime < cutoff:
                p.unlink(missing_ok=True)


if __name__ == '__main__':
    DEBUG = True
    # Skip background thread in the reloader's PARENT process (Werkzeug spawns
    # a child where WERKZEUG_RUN_MAIN='true' to actually serve requests).
    # Otherwise the cleanup thread starts twice and logs get noisy.
    is_reloader_parent = DEBUG and os.environ.get('WERKZEUG_RUN_MAIN') != 'true'
    if not is_reloader_parent:
        threading.Thread(target=_cleanup_results, daemon=True).start()
    # threaded=True so SSE progress stream doesn't block other requests.
    app.run(debug=DEBUG, threaded=True)
