// Runs OCR + language analysis off the main thread.
import * as ort from './vendor/ort.wasm.min.mjs';
import { OCR } from './js/ocr.js';
import { Lang } from './js/lang.js';
import { pinyin } from './vendor/pinyin-pro.mjs';

const base = new URL('./', import.meta.url).href;
ort.env.wasm.wasmPaths = base + 'vendor/';
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;

export const ASSETS = {
  det: 'models/det.onnx',
  rec: 'models/rec.onnx',
  dict: 'models/rec_dict.txt',
  cedict: 'data/cedict.tsv',
};

let ocr = null, lang = null, readyP = null;
const progress = {};

async function fetchWithProgress(key, url, as) {
  const res = await fetch(base + url);
  if (!res.ok) throw new Error(`Could not download ${url} (${res.status})`);
  const total = +res.headers.get('content-length') || 0;
  if (!res.body || !total) {
    const out = as === 'text' ? await res.text() : new Uint8Array(await res.arrayBuffer());
    progress[key] = 1; report(); return out;
  }
  const reader = res.body.getReader();
  const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    progress[key] = Math.min(0.99, got / total); report();
  }
  const buf = new Uint8Array(got);
  let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
  progress[key] = 1; report();
  return as === 'text' ? new TextDecoder().decode(buf) : buf;
}

let lastReport = 0;
function report() {
  const now = Date.now();
  if (now - lastReport < 120) return;
  lastReport = now;
  const keys = Object.keys(ASSETS);
  const p = keys.reduce((s, k) => s + (progress[k] || 0), 0) / keys.length;
  postMessage({ type: 'progress', p });
}

function init() {
  if (readyP) return readyP;
  readyP = (async () => {
    const [det, rec, dict, cedict] = await Promise.all([
      fetchWithProgress('det', ASSETS.det, 'bin'),
      fetchWithProgress('rec', ASSETS.rec, 'bin'),
      fetchWithProgress('dict', ASSETS.dict, 'text'),
      fetchWithProgress('cedict', ASSETS.cedict, 'text'),
    ]);
    ocr = await OCR.create(ort, { det, rec, dict });
    lang = new Lang(pinyin, cedict);
    // Warm up so the first real scan is fast.
    const blank = { data: new Uint8ClampedArray(96 * 64 * 4).fill(255), width: 96, height: 64 };
    await ocr.detect(blank);
    await ocr.recognize({ data: new Uint8ClampedArray(96 * 48 * 4).fill(255), width: 96, height: 48 });
    postMessage({ type: 'ready' });
  })().catch((e) => {
    readyP = null;
    postMessage({ type: 'error', message: String(e && e.message || e) });
  });
  return readyP;
}

onmessage = async (ev) => {
  const m = ev.data;
  if (m.type === 'init') init();
  if (m.type === 'scan') {
    try {
      await init();
      const t0 = performance.now();
      const img = { data: new Uint8ClampedArray(m.buffer), width: m.width, height: m.height };
      const lines = await ocr.run(img, (f) => postMessage({ type: 'scanProgress', id: m.id, f }));
      const t1 = performance.now();
      for (const l of lines) Object.assign(l, lang.analyze(l.text));
      postMessage({ type: 'result', id: m.id, lines, ms: Math.round(performance.now() - t0), ocrMs: Math.round(t1 - t0) });
    } catch (e) {
      postMessage({ type: 'error', id: m.id, message: String(e && e.message || e) });
    }
  }
};
