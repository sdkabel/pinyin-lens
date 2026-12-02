// Offline sentence translation (Chinese -> English) with Firefox's
// Bergamot engine and Mozilla's zh->en model. Classic worker.
/* global loadBergamot */
importScripts('vendor/bergamot-translator.js');

const FILES = {
  wasm: 'vendor/bergamot-translator.wasm',
  model: 'models/mt/model.zhen.bin',
  lex: 'models/mt/lex.zhen.bin',
  vocab: 'models/mt/vocab.zhen.spm',
};
let bergamot = null, model = null, service = null, readyP = null;
const prog = {};

async function fetchBytes(key, url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download ${url} (${res.status})`);
  const total = +res.headers.get('content-length') || 0;
  if (!res.body || !total) { prog[key] = 1; return new Uint8Array(await res.arrayBuffer()); }
  const reader = res.body.getReader();
  const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    prog[key] = Math.min(0.99, got / total); report();
  }
  const out = new Uint8Array(got); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  prog[key] = 1;
  return out;
}
let last = 0;
function report() {
  const now = Date.now(); if (now - last < 200) return; last = now;
  const keys = Object.keys(FILES);
  postMessage({ type: 'progress', p: keys.reduce((s, k) => s + (prog[k] || 0), 0) / keys.length });
}

function init() {
  if (readyP) return readyP;
  readyP = (async () => {
    const [wasm, mb, lb, vb] = await Promise.all(Object.entries(FILES).map(([k, u]) => fetchBytes(k, u)));
    bergamot = await new Promise((resolve, reject) => {
      const b = loadBergamot({
        INITIAL_MEMORY: 234291200, wasmBinary: wasm, print: () => {}, printErr: () => {},
        onAbort: () => reject(new Error('Translation engine failed to start')),
        onRuntimeInitialized: async () => { await Promise.resolve(); resolve(b); },
      });
    });
    const aligned = (buf, a) => { const m = new bergamot.AlignedMemory(buf.byteLength, a); m.getByteArrayView().set(buf); return m; };
    const vocabs = new bergamot.AlignedMemoryList();
    vocabs.push_back(aligned(vb, 64));
    const cfg = '\n' + Object.entries({
      'beam-size': '1', normalize: '1.0', 'word-penalty': '0', 'max-length-break': '128', 'mini-batch-words': '1024',
      workspace: '128', 'max-length-factor': '2.0', 'skip-cost': 'true', 'cpu-threads': '0', quiet: 'true',
      'quiet-translation': 'true', 'gemm-precision': 'int8shiftAlphaAll', alignment: 'soft',
    }).map(([k, v]) => `            ${k}: ${v}\n`).join('') + '            ';
    model = new bergamot.TranslationModel('zh', 'en', cfg, aligned(mb, 256), aligned(lb, 64), vocabs, null);
    service = new bergamot.BlockingService({ cacheSize: 0 });
    translate(['你好']); // warm up
    postMessage({ type: 'ready' });
  })().catch((e) => { readyP = null; postMessage({ type: 'error', message: String(e && e.message || e) }); });
  return readyP;
}

function translate(texts) {
  const msgs = new bergamot.VectorString();
  const opts = new bergamot.VectorResponseOptions();
  for (const t of texts) { msgs.push_back(t); opts.push_back({ qualityScores: false, alignment: false, html: false }); }
  let res;
  try {
    res = service.translate(model, msgs, opts);
    const out = [];
    for (let i = 0; i < res.size(); i++) out.push(res.get(i).getTranslatedText());
    return out;
  } finally { msgs.delete(); opts.delete(); res && res.delete && res.delete(); }
}

onmessage = async (ev) => {
  const m = ev.data;
  if (m.type === 'init') init();
  if (m.type === 'translate') {
    try {
      await init();
      // Small batches so results stream back to the screen.
      for (let i = 0; i < m.items.length; i += 6) {
        const batch = m.items.slice(i, i + 6);
        const out = translate(batch.map((x) => x.text));
        postMessage({ type: 'result', scanId: m.scanId, items: batch.map((x, k) => ({ key: x.key, en: out[k] })) });
      }
      postMessage({ type: 'done', scanId: m.scanId });
    } catch (e) {
      postMessage({ type: 'error', scanId: m.scanId, message: String(e && e.message || e) });
    }
  }
};
