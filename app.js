import { buildEntries, buildBlocks } from './js/layout.js';
import { formatPinyin, formatEnglish } from './js/lang.js';
import { PHRASES } from './js/phrases.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem('pl.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('pl.' + k, JSON.stringify(v)); } catch {} },
};

const S = {
  showPy: store.get('py', true),
  showEn: store.get('en', true),
  style: store.get('style', 'words'),
  view: 'photo',
  photo: null, // canvas holding the captured image
  lines: [],
  blocks: [],
  entries: [],
  mtReady: false,
  mtFailed: false,
  mtProgress: 0,
  scanId: 0,
  ready: false,
};

// ---------------- worker ----------------
let worker = null;
const pending = new Map();
function startWorker() {
  worker = new Worker('./worker.js', { type: 'module' });
  worker.onmessage = onWorkerMessage;
  worker.postMessage({ type: 'init' });
}
function onWorkerMessage(ev) {
  const m = ev.data;
  if (m.type === 'progress') {
    $('loadPill').textContent = `Downloading text reader… ${Math.round(m.p * 100)}%`;
  } else if (m.type === 'ready') {
    S.ready = true;
    updatePill();
  } else if (m.type === 'scanProgress') {
    if (m.id === S.scanId) setProgress(0.15 + 0.85 * m.f);
  } else if (m.type === 'result') {
    const p = pending.get(m.id); pending.delete(m.id);
    if (p) p.resolve(m);
  } else if (m.type === 'error') {
    if (m.id && pending.has(m.id)) { pending.get(m.id).reject(new Error(m.message)); pending.delete(m.id); }
    else { $('loadPill').textContent = 'Download failed – reconnect and reopen'; }
  }
}

// ---------------- sentence translator ----------------
let mt = null;
function startMT() {
  mt = new Worker('./mt-worker.js');
  mt.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === 'progress') { S.mtProgress = m.p; updatePill(); refreshPending(); }
    else if (m.type === 'ready') { S.mtReady = true; updatePill(); }
    else if (m.type === 'done') { console.log('mt done'); }
    else if (m.type === 'result') {
      if (m.scanId !== S.scanId) return;
      for (const it of m.items) {
        const b = S.blocks[it.key];
        if (b) { b.mt = cleanMT(b.text, it.en); b.enStr = b.mt; b.enState = 'mt'; }
      }
      scheduleRender();
    } else if (m.type === 'error') {
      S.mtFailed = true; updatePill();
      for (const b of S.blocks) if (b.enState === 'pending') { b.enStr = formatEnglish(b.words); b.enState = 'gloss'; }
      scheduleRender();
    }
  };
  mt.postMessage({ type: 'init' });
}
function cleanMT(src, en) {
  en = (en || '').trim();
  const words = en.split(/\s+/).length;
  if (!/[。！？!?.]$/.test(src.trim()) && words <= 8) en = en.replace(/\.$/, '');
  return en;
}
function requestMT() {
  const items = [];
  S.blocks.forEach((b, i) => { if (b.enState === 'pending') items.push({ key: i, text: b.text }); });
  if (!items.length) return;
  if (S.mtFailed) {
    for (const b of S.blocks) if (b.enState === 'pending') { b.enStr = formatEnglish(b.words); b.enState = 'gloss'; }
    return;
  }
  mt.postMessage({ type: 'translate', scanId: S.scanId, items });
}
function refreshPending() {
  if (S.blocks.some((b) => b.enState === 'pending')) scheduleRender();
}
let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; paint(); renderList(); });
}
function updatePill() {
  const pill = $('loadPill');
  pill.classList.remove('hidden', 'ok');
  if (!S.ready) return;
  if (S.mtFailed) { pill.textContent = 'Ready · sentence translator unavailable'; return; }
  if (!S.mtReady) { pill.textContent = `Ready to scan · translator downloading ${Math.round(S.mtProgress * 100)}%`; return; }
  pill.textContent = 'Ready · works offline';
  pill.classList.add('ok');
  setTimeout(() => pill.classList.add('hidden'), 1800);
}

function scanImage(imgData) {
  const id = ++S.scanId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ type: 'scan', id, width: imgData.width, height: imgData.height, buffer: imgData.data.buffer }, [imgData.data.buffer]);
  });
}

// ---------------- camera ----------------
let stream = null, track = null, torchOn = false;
async function startCamera() {
  if (stream) return;
  $('camMsg').classList.add('hidden');
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    const v = $('video');
    v.srcObject = stream;
    await v.play().catch(() => {});
    track = stream.getVideoTracks()[0];
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    $('torchBtn').classList.toggle('hidden', !caps.torch);
    if (caps.focusMode && caps.focusMode.includes('continuous')) {
      track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    }
  } catch (e) {
    stream = null;
    const msg = $('camMsg');
    msg.textContent = 'Camera unavailable. Allow camera access, or use the photo button to pick or take a picture.';
    msg.classList.remove('hidden');
  }
}
function stopCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null; track = null; torchOn = false;
  $('torchBtn').classList.remove('on');
}
$('torchBtn').onclick = () => {
  if (!track) return;
  torchOn = !torchOn;
  track.applyConstraints({ advanced: [{ torch: torchOn }] }).catch(() => {});
  $('torchBtn').classList.toggle('on', torchOn);
};

const MAX_SIDE = 2560;
function toCanvas(src, w, h) {
  const s = Math.min(1, MAX_SIDE / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * s); c.height = Math.round(h * s);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

$('shutter').onclick = () => {
  const v = $('video');
  if (!stream || !v.videoWidth) { $('fileInput').click(); return; }
  const c = toCanvas(v, v.videoWidth, v.videoHeight);
  process(c);
};
$('fileInput').onchange = async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let bmp;
  try { bmp = await createImageBitmap(f, { imageOrientation: 'from-image' }); }
  catch { bmp = await createImageBitmap(f); }
  process(toCanvas(bmp, bmp.width, bmp.height));
  bmp.close && bmp.close();
};

// ---------------- scan flow ----------------
let restoring = false;
async function process(canvas, saved = null) {
  restoring = !!saved;
  S.photo = canvas;
  S.lines = []; S.blocks = []; S.entries = [];
  stopCamera();
  show('result');
  $('emptyMsg').classList.add('hidden');
  $('list').innerHTML = '';
  setupCanvas();
  paint();
  setProgress(0.08);
  const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
  try {
    const res = saved ? { id: S.scanId, lines: saved, ms: 0, ocrMs: 0 } : await scanImage(data);
    if (res.id !== S.scanId) return;
    S.lines = res.lines;
    S.blocks = buildBlocks(S.lines);
    S.entries = buildEntries(S.blocks);
    console.log(`scan: ${res.lines.length} lines, ocr ${res.ocrMs} ms, total ${res.ms} ms`);
    formatAll(true);
    requestMT();
    setProgress(1);
    setTimeout(() => setProgress(0), 300);
    $('emptyMsg').classList.toggle('hidden', S.lines.length > 0);
    paint();
    renderList();
    if (S.lines.length && !restoring) saveScan(canvas, S.lines);
  } catch (e) {
    setProgress(0);
    $('emptyMsg').textContent = 'Something went wrong: ' + e.message;
    $('emptyMsg').classList.remove('hidden');
  }
}

function formatAll(fresh = false) {
  for (const b of S.blocks) {
    b.pyStr = formatPinyin(b.words, S.style);
    if (!fresh) continue;
    if (b.price) { b.enStr = priceText(b.price); b.enState = 'local'; }
    else if (b.local) { b.enStr = b.local; b.enState = 'local'; }
    else if (!/[\u3400-\u9fff]/.test(b.text)) { b.enStr = b.text; b.enState = 'local'; }
    else { b.enStr = ''; b.enState = 'pending'; }
  }
}
function priceText(p) {
  const m = p.match(/\d+(?:[.,]\d+)?/);
  const per = p.match(/[/／]\s*(\S+)/);
  return m ? `¥${m[0]}${per ? ' / ' + per[1] : ''}${/起$/.test(p) ? ' and up' : ''}` : p;
}

function setProgress(f) { $('progress').firstElementChild.style.width = `${Math.round(f * 100)}%`; }

function show(name) {
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('active', s.id === name);
}
$('backBtn').onclick = () => {
  S.scanId++;
  show('camera');
  startCamera();
};

// ---------------- toggles ----------------
function applyToggles() {
  document.body.classList.toggle('show-py', S.showPy);
  document.body.classList.toggle('show-en', S.showEn);
  $('tPy').classList.toggle('on', S.showPy);
  $('tEn').classList.toggle('on', S.showEn);
}
$('tPy').onclick = () => { S.showPy = !S.showPy; store.set('py', S.showPy); applyToggles(); paint(); };
$('tEn').onclick = () => { S.showEn = !S.showEn; store.set('en', S.showEn); applyToggles(); paint(); };
applyToggles();

function setView(v) {
  S.view = v;
  $('vPhoto').classList.toggle('on', v === 'photo');
  $('vList').classList.toggle('on', v === 'list');
  $('photoView').classList.toggle('active', v === 'photo');
  $('listView').classList.toggle('active', v === 'list');
  if (v === 'photo') fitStage();
}
$('vPhoto').onclick = () => setView('photo');
$('vList').onclick = () => setView('list');

const peek = $('peekBtn');
const peekOn = (e) => { e.preventDefault(); paint(true); };
const peekOff = () => paint();
peek.addEventListener('pointerdown', peekOn);
peek.addEventListener('pointerup', peekOff);
peek.addEventListener('pointercancel', peekOff);
peek.addEventListener('pointerleave', peekOff);
peek.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------------- overlay painting ----------------
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

function setupCanvas() {
  canvas.width = S.photo.width;
  canvas.height = S.photo.height;
  canvas.style.width = S.photo.width + 'px';
  canvas.style.height = S.photo.height + 'px';
  fitStage();
}

function paint(original = false, flashId = -1) {
  if (!S.photo) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(S.photo, 0, 0);
  if (!original && (S.showPy || S.showEn)) for (const l of S.blocks) paintLine(l);
  if (flashId >= 0 && S.blocks[flashId]) {
    const l = S.blocks[flashId];
    ctx.save(); ctx.translate(l.cx, l.cy); ctx.rotate(l.vertical ? 0 : l.angle);
    ctx.strokeStyle = '#f5c518'; ctx.lineWidth = Math.max(4, l.h * 0.08);
    const w = l.vertical ? l.w : l.w, h = l.h;
    ctx.strokeRect(-w / 2 - 6, -h / 2 - 6, w + 12, h + 12);
    ctx.restore();
  }
}

function wrap(text, maxW) {
  const words = text.split(' ');
  const out = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (cur && ctx.measureText(t).width > maxW) { out.push(cur); cur = w; } else cur = t;
  }
  if (cur) out.push(cur);
  return out;
}

function paintLine(l) {
  const texts = [];
  if (l.price) {
    // Prices: one compact label.
    texts.push({ t: S.showPy && !S.showEn ? l.pyStr : l.enStr, rel: 1, weight: 600 });
  } else {
    if (S.showPy && l.pyStr) texts.push({ t: l.pyStr, rel: 1, weight: 600 });
    if (S.showEn && l.enStr) texts.push({ t: l.enStr, rel: S.showPy ? 0.78 : 1, weight: S.showPy ? 400 : 600 });
  }
  if (!texts.length) return;
  const lineH = l.lineH || (l.vertical ? l.w : l.h); // size of one character
  const multi = l.ids && l.ids.length > 1;
  const labelW = l.vertical ? Math.max(l.h, l.w * 3) : l.w;
  const maxW = labelW * 0.96;
  const bg = rgb(l.bg), fg = rgb(inkFor(l.bg, l.fg));

  ctx.save();
  ctx.translate(l.cx, l.cy);
  if (!l.vertical) ctx.rotate(l.angle);
  if (l.vertical) softRect(-l.w / 2, -l.h / 2, l.w, l.h, bg, lineH);

  const fit = (f) => {
    const rows = [];
    let W = 0;
    for (const t of texts) {
      const size = f * t.rel;
      ctx.font = `${t.weight} ${size}px ${FONT}`;
      for (const r of wrap(t.t, maxW)) {
        const w = ctx.measureText(r).width;
        W = Math.max(W, w);
        rows.push({ r, size, weight: t.weight });
      }
    }
    return { rows, W, H: rows.reduce((s, x) => s + x.size * 1.16, 0) };
  };
  const roomH = l.vertical ? lineH * 2.4 : multi ? l.h * 1.1 : lineH * 1.3;
  let lo = lineH * 0.34, hi = lineH * (texts.length > 1 ? 0.62 : 0.86) * (multi ? 1.3 : 1), best = null;
  for (let i = 0; i < 7; i++) {
    const mid = (lo + hi) / 2;
    const r = fit(mid);
    if (r.H <= roomH && r.W <= maxW * 1.001) { best = r; lo = mid; } else hi = mid;
  }
  if (!best) best = fit(lineH * 0.34);
  const bw = Math.max(l.vertical ? 0 : labelW, best.W + lineH * 0.3);
  const bh = Math.max(l.vertical ? 0 : multi ? l.h : lineH, best.H + lineH * 0.18);
  softRect(-bw / 2, -bh / 2, bw, bh, bg, lineH);

  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let y = -best.H / 2;
  for (const row of best.rows) {
    ctx.font = `${row.weight} ${row.size}px ${FONT}`;
    ctx.globalAlpha = row.weight === 400 ? 0.9 : 1;
    ctx.fillText(row.r, 0, y + (row.size * 1.16) / 2);
    y += row.size * 1.16;
  }
  ctx.restore();
}

// Push the ink color further from the background so small text stays legible.
function inkFor(bg, fg) {
  const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  const light = lum(bg) > lum(fg);
  return fg.map((v) => Math.round(light ? v * 0.55 : v + (255 - v) * 0.45));
}

function softRect(x, y, w, h, color, lineH) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = lineH * 0.35;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, lineH * 0.12); else ctx.rect(x, y, w, h);
  ctx.fill();
  ctx.restore();
}

// ---------------- zoom / pan / tap ----------------
const stage = $('stage'), zoomEl = $('zoom');
const Z = { s: 1, x: 0, y: 0, base: 1 };
function fitStage() {
  if (!S.photo) return;
  const r = stage.getBoundingClientRect();
  if (!r.width) return;
  Z.base = Math.min(r.width / S.photo.width, r.height / S.photo.height);
  Z.s = Z.base;
  Z.x = (r.width - S.photo.width * Z.s) / 2;
  Z.y = (r.height - S.photo.height * Z.s) / 2;
  applyZoom();
}
function clampZoom() {
  const r = stage.getBoundingClientRect();
  Z.s = Math.min(Math.max(Z.s, Z.base), Z.base * 8);
  const w = S.photo.width * Z.s, h = S.photo.height * Z.s;
  Z.x = w <= r.width ? (r.width - w) / 2 : Math.min(0, Math.max(r.width - w, Z.x));
  Z.y = h <= r.height ? (r.height - h) / 2 : Math.min(0, Math.max(r.height - h, Z.y));
}
function applyZoom() { zoomEl.style.transform = `translate(${Z.x}px,${Z.y}px) scale(${Z.s})`; }
function zoomAt(px, py, ns) {
  const k = ns / Z.s;
  Z.x = px - (px - Z.x) * k; Z.y = py - (py - Z.y) * k; Z.s = ns;
  clampZoom(); applyZoom();
}
window.addEventListener('resize', () => fitStage());

const ptrs = new Map();
let gesture = null, lastTap = 0, tapTimer = null;
stage.addEventListener('pointerdown', (e) => {
  stage.setPointerCapture(e.pointerId);
  const r = stage.getBoundingClientRect();
  ptrs.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
  const pts = [...ptrs.values()];
  if (pts.length === 1) gesture = { type: 'pan', sx: pts[0].x, sy: pts[0].y, ox: Z.x, oy: Z.y, t: Date.now(), moved: false };
  else if (pts.length === 2) {
    const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    gesture = { type: 'pinch', d, s: Z.s, mx: (pts[0].x + pts[1].x) / 2, my: (pts[0].y + pts[1].y) / 2, ox: Z.x, oy: Z.y, moved: true };
  }
});
stage.addEventListener('pointermove', (e) => {
  if (!ptrs.has(e.pointerId) || !gesture) return;
  const r = stage.getBoundingClientRect();
  ptrs.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
  const pts = [...ptrs.values()];
  if (gesture.type === 'pan' && pts.length === 1) {
    const dx = pts[0].x - gesture.sx, dy = pts[0].y - gesture.sy;
    if (Math.hypot(dx, dy) > 8) gesture.moved = true;
    Z.x = gesture.ox + dx; Z.y = gesture.oy + dy; clampZoom(); applyZoom();
  } else if (gesture.type === 'pinch' && pts.length >= 2) {
    const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    const mx = (pts[0].x + pts[1].x) / 2, my = (pts[0].y + pts[1].y) / 2;
    const ns = gesture.s * (d / gesture.d);
    const k = ns / gesture.s;
    Z.s = ns;
    Z.x = mx - (gesture.mx - gesture.ox) * k;
    Z.y = my - (gesture.my - gesture.oy) * k;
    clampZoom(); applyZoom();
  }
});
const endPtr = (e) => {
  if (!ptrs.has(e.pointerId)) return;
  const p = ptrs.get(e.pointerId);
  ptrs.delete(e.pointerId);
  if (gesture && gesture.type === 'pan' && !gesture.moved && Date.now() - gesture.t < 350 && e.type === 'pointerup') {
    const now = Date.now();
    if (now - lastTap < 300) {
      clearTimeout(tapTimer); lastTap = 0;
      zoomAt(p.x, p.y, Z.s > Z.base * 1.5 ? Z.base : Z.base * 2.6);
    } else {
      lastTap = now;
      tapTimer = setTimeout(() => tapAt(p.x, p.y), 260);
    }
  }
  if (ptrs.size === 1) {
    const q = [...ptrs.values()][0];
    gesture = { type: 'pan', sx: q.x, sy: q.y, ox: Z.x, oy: Z.y, t: 0, moved: true };
  } else if (!ptrs.size) gesture = null;
};
stage.addEventListener('pointerup', endPtr);
stage.addEventListener('pointercancel', endPtr);

function tapAt(sx, sy) {
  const x = (sx - Z.x) / Z.s, y = (sy - Z.y) / Z.s;
  let hit = -1, bestD = Infinity;
  S.blocks.forEach((l, i) => {
    const c = Math.cos(-l.angle), s = Math.sin(-l.angle);
    const dx = x - l.cx, dy = y - l.cy;
    const u = dx * c - dy * s, v = dx * s + dy * c;
    const pad = (l.lineH || l.h) * 0.4;
    if (Math.abs(u) <= l.w / 2 + pad && Math.abs(v) <= l.h / 2 + pad) {
      const d = Math.hypot(u / l.w, v / l.h);
      if (d < bestD) { bestD = d; hit = i; }
    }
  });
  if (hit >= 0) openSheet(hit);
}

// ---------------- list ----------------
function esc(s) { return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function renderList() {
  const html = S.entries.map((e, k) => {
    const l = S.blocks[e.main];
    const en = l.enState === 'pending' ? `<span class="wait">${S.mtReady ? 'translating…' : `translator downloading ${Math.round(S.mtProgress * 100)}%…`}</span>` : esc(l.enStr);
    const price = e.price && !e.priceOnly ? `<span class="price">${esc(priceText(e.price))}</span>` : '';
    return `<div class="entry${e.heading ? ' heading' : ''}" data-k="${k}">
      <div class="r1"><span class="py">${esc(l.pyStr)}</span>${price}</div>
      <div class="en">${en}</div>
      <div class="zh">${esc(l.text)}</div></div>`;
  }).join('');
  $('list').innerHTML = html;
}
$('list').onclick = (ev) => {
  const el = ev.target.closest('.entry');
  if (!el) return;
  openSheet(S.entries[+el.dataset.k].main);
};

// ---------------- word sheet ----------------
function openSheet(i) {
  const l = S.blocks[i];
  const words = l.words.filter((w) => w.cjk);
  const rows = words.map((w) => `<div class="word"><div class="hz">${esc(w.text)}</div><div>
      <div class="wpy">${esc(formatPinyin([w], S.style))}</div>
      <div class="defs">${esc((w.defs.length ? w.defs.slice(0, 4) : [w.gloss]).join('; '))}</div></div></div>`).join('');
  $('sheetBody').innerHTML = `<div class="src">${esc(l.text)}</div>
    <div class="wpy" style="font-size:22px;font-weight:600;margin-bottom:4px">${esc(l.pyStr)}</div>
    <p class="full">${esc(l.enStr || '…')}</p>
    <div class="act-row"><button class="act" id="sayBtn">🔊 Say it</button><button class="act" id="cardBtn">Show this</button></div>${l.enState === 'mt' ? '<div class="src">Sentence translation · tap words below for meanings</div>' : ''}${rows}
    ${S.view === 'list' ? `<button class="wide-btn" id="showOnPhoto">Show on photo</button>` : ''}`;
  $('sheet').classList.remove('hidden');
  $('sheetBack').classList.remove('hidden');
  $('sayBtn').onclick = () => say(l.text);
  $('cardBtn').onclick = () => showCard(l.text, l.pyStr, l.enStr);
  const b = $('showOnPhoto');
  if (b) b.onclick = () => { closeSheets(); setView('photo'); flash(i); };
  if (S.view === 'photo') { paint(false, i); }
}
function flash(i) {
  paint(false, i);
  setTimeout(() => paint(), 1600);
}
function closeSheets() {
  $('sheet').classList.add('hidden');
  $('book').classList.add('hidden');
  $('settings').classList.add('hidden');
  $('sheetBack').classList.add('hidden');
  if (S.view === 'photo') paint();
}
$('sheetBack').onclick = closeSheets;

// ---------------- settings ----------------
$('settingsBtn').onclick = async () => {
  $('settings').classList.remove('hidden');
  $('sheetBack').classList.remove('hidden');
  $('offlineStatus').textContent = (await offlineReady()) ? 'Ready ✓' : (S.ready ? 'Loaded (finishing save)' : 'Downloading…');
};
$('closeSettings').onclick = closeSheets;
for (const b of document.querySelectorAll('[data-style]')) {
  b.classList.toggle('on', b.dataset.style === S.style);
  b.onclick = () => {
    S.style = b.dataset.style; store.set('style', S.style);
    for (const x of document.querySelectorAll('[data-style]')) x.classList.toggle('on', x === b);
    formatAll(false); paint(); renderList();
  };
}
async function offlineReady() {
  if (!('caches' in window)) return false;
  const need = ['models/det.onnx', 'models/rec.onnx', 'models/rec_dict.txt', 'data/cedict.tsv', 'vendor/ort-wasm-simd-threaded.wasm', 'index.html',
    'models/mt/model.zhen.bin', 'models/mt/lex.zhen.bin', 'models/mt/vocab.zhen.spm', 'vendor/bergamot-translator.wasm'];
  for (const n of need) if (!(await caches.match(new URL(n, location.href).href, { ignoreSearch: true }))) return false;
  return true;
}

// ---------------- speak / show ----------------
let zhVoice = null;
function pickVoice() {
  if (!('speechSynthesis' in window)) return;
  const vs = speechSynthesis.getVoices();
  zhVoice = vs.find((v) => /^zh[-_]CN/i.test(v.lang)) || vs.find((v) => /^(zh|cmn)/i.test(v.lang)) || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.addEventListener('voiceschanged', pickVoice); }
function say(text) {
  if (!('speechSynthesis' in window)) { toast('This phone cannot speak text'); return; }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'zh-CN'; u.rate = 0.85;
  if (zhVoice) u.voice = zhVoice;
  speechSynthesis.speak(u);
  if (!zhVoice && speechSynthesis.getVoices().length) toast('No Chinese voice installed; it may sound wrong');
}
function showCard(zh, py, en) {
  $('cardZh').textContent = zh;
  $('cardPy').textContent = py || '';
  $('cardEn').textContent = en || '';
  const n = [...zh].length;
  $('cardZh').style.fontSize = `min(${n <= 4 ? 30 : n <= 8 ? 18 : n <= 16 ? 11 : 7}vw, ${n <= 4 ? 22 : n <= 8 ? 14 : 9}vh)`;
  $('card').classList.remove('hidden');
}
$('card').onclick = (e) => { if (e.target.id === 'cardSay') say($('cardZh').textContent); else $('card').classList.add('hidden'); };
let toastT = 0;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), 2600);
}

// ---------------- saved scans (IndexedDB, last 12) ----------------
const KEEP = 12;
let dbP = null;
function db() {
  if (!dbP) dbP = new Promise((res, rej) => {
    const r = indexedDB.open('pinyin-lens', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('scans', { keyPath: 't' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbP;
}
function tx(mode, fn) {
  return db().then((d) => new Promise((res, rej) => {
    const t = d.transaction('scans', mode); const st = t.objectStore('scans');
    const out = fn(st); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error);
  }));
}
function jpeg(canvas, side) {
  const s = Math.min(1, side / Math.max(canvas.width, canvas.height));
  const c = document.createElement('canvas');
  c.width = Math.round(canvas.width * s); c.height = Math.round(canvas.height * s);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', side > 400 ? 0.85 : 0.7));
}
async function saveScan(canvas, lines) {
  try {
    // Lines are in the coordinates of the full photo, so keep it at full size.
    const [img, thumb] = await Promise.all([jpeg(canvas, Math.max(canvas.width, canvas.height)), jpeg(canvas, 240)]);
    const label = lines.map((l) => l.text).filter((t) => /[㐀-鿿]/.test(t)).slice(0, 2).join(' · ').slice(0, 40);
    await tx('readwrite', (st) => st.put({ t: Date.now(), img, thumb, lines, label, w: canvas.width, h: canvas.height }));
    const keys = await tx('readonly', (st) => st.getAllKeys());
    if (keys.length > KEEP) await tx('readwrite', (st) => { for (const k of keys.slice(0, keys.length - KEEP)) st.delete(k); });
  } catch (e) { console.warn('save scan failed', e); }
}
async function openScan(t) {
  const rec = await tx('readonly', (st) => st.get(t));
  if (!rec) return;
  closeSheets();
  const bmp = await createImageBitmap(rec.img);
  const c = document.createElement('canvas');
  c.width = rec.w; c.height = rec.h;
  c.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close && bmp.close();
  S.scanId++;
  process(c, rec.lines);
}
const thumbUrls = [];
async function renderBook() {
  let scans = [];
  try { scans = (await tx('readonly', (st) => st.getAll())) || []; } catch {}
  scans.reverse();
  thumbUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const saved = scans.length ? `<div class="scans">${scans.map((r) => {
    const u = URL.createObjectURL(r.thumb); thumbUrls.push(u);
    return `<button class="scan" data-t="${r.t}"><img src="${u}" alt=""><span>${esc(r.label || 'Scan')}</span><small>${when(r.t)}</small></button>`;
  }).join('')}</div><button class="link-btn" id="clearScans">Clear saved scans</button>`
    : '<p class="note">Your last 12 scans are kept here so you can look again without the camera.</p>';
  const phr = PHRASES.map((g) => `<h3>${esc(g.group)}</h3>${g.items.map(([zh, py, en], i) =>
    `<div class="phrase" data-zh="${esc(zh)}" data-py="${esc(py)}" data-en="${esc(en)}"><div><div class="en">${esc(en)}</div>
      <div class="zh">${esc(zh)} <span class="py">${esc(py)}</span></div></div><button class="say" aria-label="Say it">🔊</button></div>`).join('')}`).join('');
  $('bookBody').innerHTML = `<h2>Saved scans</h2>${saved}<h2 style="margin-top:20px">Phrases</h2><p class="note">Tap a phrase to show it big. 🔊 says it out loud.</p>${phr}`;
}
$('bookBtn').onclick = () => {
  renderBook();
  $('book').classList.remove('hidden');
  $('sheetBack').classList.remove('hidden');
};
$('bookBody').onclick = async (e) => {
  const sc = e.target.closest('.scan');
  if (sc) { openScan(+sc.dataset.t); return; }
  if (e.target.id === 'clearScans') { await tx('readwrite', (st) => st.clear()); renderBook(); return; }
  const ph = e.target.closest('.phrase');
  if (!ph) return;
  if (e.target.closest('.say')) say(ph.dataset.zh);
  else showCard(ph.dataset.zh, ph.dataset.py, ph.dataset.en);
};

// ---------------- boot ----------------
// The worker must start after the service worker controls the page,
// otherwise its downloads bypass the offline cache.
async function swReady() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('./sw.js');
    if (navigator.serviceWorker.controller) return;
    await Promise.race([
      new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true })),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
  } catch {}
}
swReady().then(() => { startWorker(); startMT(); });
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
startCamera();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
  else if ($('camera').classList.contains('active')) startCamera();
});
