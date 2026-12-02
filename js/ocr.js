// On-device Chinese OCR (PaddleOCR det + rec via ONNX Runtime).
// Environment-agnostic: works in a browser worker or Node. Images are
// plain {data: Uint8ClampedArray RGBA, width, height} objects.

const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];

export class OCR {
  constructor(ort, det, rec, chars, opts = {}) {
    this.ort = ort;
    this.det = det;
    this.rec = rec;
    this.chars = chars;
    this.opts = Object.assign(
      { maxSide: 1280, thresh: 0.3, boxThresh: 0.55, unclip: 1.6, minSize: 4, minScore: 0.45 },
      opts
    );
  }

  static async create(ort, { det, rec, dict }, opts) {
    const so = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    const detS = await ort.InferenceSession.create(det, so);
    const recS = await ort.InferenceSession.create(rec, so);
    // One symbol per line; blank lines are artifacts (a literal space is kept).
    const lines = dict.replace(/\r/g, '').split('\n').filter((l) => l !== '');
    const chars = ['', ...lines, ' '];
    return new OCR(ort, detS, recS, chars, opts);
  }

  async run(img, onProgress) {
    const boxes = await this.detect(img);
    if (onProgress) onProgress(0.4);
    // Build crops (tall boxes get two candidate readings).
    const jobs = [];
    boxes.forEach((b, i) => {
      if (b.h / b.w >= 1.5) {
        // Character count is uncertain (box padding), so try two splits.
        const n = Math.max(1, Math.round(b.h / b.w));
        jobs.push({ i, vertical: true, crop: cropVerticalAsRow(img, b, n, 48) });
        jobs.push({ i, vertical: true, crop: cropVerticalAsRow(img, b, n + 1, 48) });
        jobs.push({ i, vertical: false, crop: cropRect(img, { ...b, w: b.h, h: b.w, angle: b.angle - Math.PI / 2 }, 48) });
      } else {
        jobs.push({ i, vertical: false, crop: cropRect(img, b, 48) });
      }
    });
    const results = await this.recognizeMany(jobs.map((j) => j.crop), (f) => onProgress && onProgress(0.4 + 0.6 * f));
    const best = new Map();
    jobs.forEach((j, k) => {
      const r = { ...results[k], vertical: j.vertical };
      const cur = best.get(j.i);
      if (!cur || r.score > cur.score) best.set(j.i, r);
    });
    const out = [];
    boxes.forEach((b, i) => {
      const r = best.get(i);
      if (!r || !r.text.trim() || r.score < this.opts.minScore) return;
      out.push({ ...b, text: r.text.trim(), score: r.score, vertical: r.vertical, ...sampleColors(img, b) });
    });
    return out;
  }

  // ---------- detection ----------
  async detect(img) {
    const { width: W, height: H } = img;
    const s = Math.min(1, this.opts.maxSide / Math.max(W, H));
    const tw = Math.max(32, Math.round((W * s) / 32) * 32);
    const th = Math.max(32, Math.round((H * s) / 32) * 32);
    const small = resample(img, tw, th);
    const input = new Float32Array(3 * tw * th);
    const plane = tw * th;
    for (let i = 0; i < plane; i++) {
      const r = small[i * 4] / 255, g = small[i * 4 + 1] / 255, b = small[i * 4 + 2] / 255;
      // PaddleOCR feeds BGR
      input[i] = (b - DET_MEAN[0]) / DET_STD[0];
      input[plane + i] = (g - DET_MEAN[1]) / DET_STD[1];
      input[2 * plane + i] = (r - DET_MEAN[2]) / DET_STD[2];
    }
    const t = new this.ort.Tensor('float32', input, [1, 3, th, tw]);
    const res = await this.det.run({ [this.det.inputNames[0]]: t });
    const prob = res[this.det.outputNames[0]].data;
    const rects = dbPostprocess(prob, tw, th, this.opts);
    const sx = W / tw, sy = H / th;
    const boxes = rects
      .map((r) => scaleRect(r, sx, sy))
      .filter((r) => Math.min(r.w, r.h) >= this.opts.minSize);
    return mergeVerticalColumns(boxes);
  }

  // ---------- recognition ----------
  // Batched recognition: crops sorted by width, padded to the widest in each batch.
  async recognizeMany(crops, onProgress) {
    const order = crops.map((c, i) => i).sort((a, b) => crops[a].width - crops[b].width);
    const results = new Array(crops.length);
    let k = 0;
    while (k < order.length) {
      const batch = [order[k]];
      const w0 = crops[order[k]].width;
      while (batch.length < 8 && k + batch.length < order.length &&
        crops[order[k + batch.length]].width <= Math.max(w0 * 1.6, w0 + 64)) batch.push(order[k + batch.length]);
      const res = await this.recognizeBatch(batch.map((i) => crops[i]));
      batch.forEach((i, j) => (results[i] = res[j]));
      k += batch.length;
      if (onProgress) onProgress(k / order.length);
    }
    return results;
  }

  async recognize(crop) {
    return (await this.recognizeBatch([crop]))[0];
  }

  async recognizeBatch(crops) {
    const height = 48;
    const pw = Math.max(48, Math.ceil(Math.max(...crops.map((c) => c.width)) / 8) * 8);
    const plane = pw * height, N = crops.length;
    const input = new Float32Array(N * 3 * plane);
    crops.forEach((crop, n) => {
      const { data, width } = crop;
      const base = n * 3 * plane;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4, o = base + y * pw + x;
          input[o] = data[i + 2] / 127.5 - 1;
          input[plane + o] = data[i + 1] / 127.5 - 1;
          input[2 * plane + o] = data[i] / 127.5 - 1;
        }
      }
    });
    const t = new this.ort.Tensor('float32', input, [N, 3, height, pw]);
    const res = await this.rec.run({ [this.rec.inputNames[0]]: t });
    const out = res[this.rec.outputNames[0]];
    const [, T, C] = out.dims;
    const p = out.data;
    const results = [];
    for (let n = 0; n < N; n++) {
      let text = '', prev = -1, sum = 0, cnt = 0;
      for (let t2 = 0; t2 < T; t2++) {
        let best = 0, bv = -Infinity;
        const off = (n * T + t2) * C;
        for (let c = 0; c < C; c++) if (p[off + c] > bv) { bv = p[off + c]; best = c; }
        if (best !== 0 && best !== prev) { text += this.chars[best] ?? ''; sum += bv; cnt++; }
        prev = best;
      }
      results.push({ text, score: cnt ? sum / cnt : 0 });
    }
    return results;
  }
}

// ---------- image helpers ----------

// Area-averaging resample (good for big downscales), RGBA in/out.
export function resample(img, tw, th) {
  const { data, width: W, height: H } = img;
  const out = new Uint8ClampedArray(tw * th * 4);
  const fx = W / tw, fy = H / th;
  for (let y = 0; y < th; y++) {
    const y0 = y * fy, y1 = Math.min(H, (y + 1) * fy);
    const ya = Math.floor(y0), yb = Math.max(ya + 1, Math.ceil(y1));
    for (let x = 0; x < tw; x++) {
      const x0 = x * fx, x1 = Math.min(W, (x + 1) * fx);
      const xa = Math.floor(x0), xb = Math.max(xa + 1, Math.ceil(x1));
      let r = 0, g = 0, b = 0, cnt = 0;
      for (let yy = ya; yy < yb && yy < H; yy++) {
        let i = (yy * W + xa) * 4;
        for (let xx = xa; xx < xb && xx < W; xx++, i += 4) {
          r += data[i]; g += data[i + 1]; b += data[i + 2]; cnt++;
        }
      }
      const o = (y * tw + x) * 4;
      out[o] = r / cnt; out[o + 1] = g / cnt; out[o + 2] = b / cnt; out[o + 3] = 255;
    }
  }
  return out;
}

function bilinear(img, x, y, out, o) {
  const { data, width: W, height: H } = img;
  if (x < 0) x = 0; if (y < 0) y = 0;
  if (x > W - 1) x = W - 1; if (y > H - 1) y = H - 1;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
  const ax = x - x0, ay = y - y0;
  const i00 = (y0 * W + x0) * 4, i10 = (y0 * W + x1) * 4, i01 = (y1 * W + x0) * 4, i11 = (y1 * W + x1) * 4;
  for (let c = 0; c < 3; c++) {
    out[o + c] += (data[i00 + c] * (1 - ax) + data[i10 + c] * ax) * (1 - ay) +
      (data[i01 + c] * (1 - ax) + data[i11 + c] * ax) * ay;
  }
}

// Crop a rotated rectangle {cx,cy,w,h,angle} to height `oh`, keeping aspect.
export function cropRect(img, r, oh) {
  const ow = Math.max(8, Math.min(2000, Math.round((oh * r.w) / Math.max(1, r.h))));
  return sampleRect(img, r.cx, r.cy, r.w, r.h, r.angle, ow, oh);
}

function sampleRect(img, cx, cy, w, h, angle, ow, oh) {
  const out = new Float32Array(ow * oh * 4);
  const ux = Math.cos(angle), uy = Math.sin(angle);
  const vx = -uy, vy = ux;
  const k = Math.max(1, Math.min(4, Math.round(h / oh)));
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const o = (y * ow + x) * 4;
      for (let sy = 0; sy < k; sy++) {
        for (let sx = 0; sx < k; sx++) {
          const a = ((x + (sx + 0.5) / k) / ow - 0.5) * w;
          const b = ((y + (sy + 0.5) / k) / oh - 0.5) * h;
          bilinear(img, cx + ux * a + vx * b, cy + uy * a + vy * b, out, o);
        }
      }
      const kk = k * k;
      out[o] /= kk; out[o + 1] /= kk; out[o + 2] /= kk; out[o + 3] = 255;
    }
  }
  return { data: Uint8ClampedArray.from(out), width: ow, height: oh };
}

// Vertical column of n characters -> one horizontal row of n squares.
function cropVerticalAsRow(img, r, n, oh) {
  const ch = r.h / n;
  const cw = Math.max(8, Math.round((oh * r.w) / ch));
  const ow = cw * n;
  const data = new Uint8ClampedArray(ow * oh * 4);
  const vx = -Math.sin(r.angle), vy = Math.cos(r.angle);
  for (let i = 0; i < n; i++) {
    const off = (i + 0.5) * ch - r.h / 2;
    const piece = sampleRect(img, r.cx + vx * off, r.cy + vy * off, r.w, ch, r.angle, cw, oh);
    for (let y = 0; y < oh; y++) {
      data.set(piece.data.subarray(y * cw * 4, (y + 1) * cw * 4), (y * ow + i * cw) * 4);
    }
  }
  return { data, width: ow, height: oh };
}

// Background / ink colors for repainting a line on the photo.
export function sampleColors(img, r) {
  const { data, width: W, height: H } = img;
  const ux = Math.cos(r.angle), uy = Math.sin(r.angle), vx = -uy, vy = ux;
  const px = [];
  const N = 24;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N * 3; i++) {
      const a = ((i + 0.5) / (N * 3) - 0.5) * r.w, b = ((j + 0.5) / N - 0.5) * r.h;
      const x = Math.round(r.cx + ux * a + vx * b), y = Math.round(r.cy + uy * a + vy * b);
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const k = (y * W + x) * 4;
      px.push([data[k], data[k + 1], data[k + 2]]);
    }
  }
  // Border ring (just outside the box) is almost always background.
  const ring = [];
  for (let i = 0; i < 60; i++) {
    const t = i / 60;
    for (const [a, b] of [[(t - 0.5) * r.w, -r.h * 0.58], [(t - 0.5) * r.w, r.h * 0.58]]) {
      const x = Math.round(r.cx + ux * a + vx * b), y = Math.round(r.cy + uy * a + vy * b);
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const k = (y * W + x) * 4;
      ring.push([data[k], data[k + 1], data[k + 2]]);
    }
  }
  if (!px.length) return { bg: [255, 255, 255], fg: [0, 0, 0] };
  // 2-means on luminance inside the box.
  const lum = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
  const ls = px.map(lum);
  let lo = Math.min(...ls), hi = Math.max(...ls);
  for (let it = 0; it < 8; it++) {
    let sl = 0, nl = 0, sh = 0, nh = 0;
    for (const l of ls) { if (Math.abs(l - lo) < Math.abs(l - hi)) { sl += l; nl++; } else { sh += l; nh++; } }
    if (nl) lo = sl / nl; if (nh) hi = sh / nh;
  }
  const A = [], B = [];
  px.forEach((p, i) => (Math.abs(ls[i] - lo) < Math.abs(ls[i] - hi) ? A : B).push(p));
  const mean = (arr) => arr.length ? [0, 1, 2].map((c) => arr.reduce((s, p) => s + p[c], 0) / arr.length) : null;
  const median = (arr) => [0, 1, 2].map((c) => { const v = arr.map((p) => p[c]).sort((a, b) => a - b); return v[v.length >> 1]; });
  let bg, fg;
  const ringC = ring.length >= 10 ? median(ring) : null;
  const mA = mean(A), mB = mean(B);
  if (ringC && mA && mB) {
    const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    if (d(mA, ringC) < d(mB, ringC)) { bg = mA; fg = mB; } else { bg = mB; fg = mA; }
  } else {
    if (A.length >= B.length) { bg = mA; fg = mB || [0, 0, 0]; } else { bg = mB; fg = mA || [0, 0, 0]; }
  }
  // Make sure the ink has enough contrast to read.
  if (Math.abs(lum(bg) - lum(fg)) < 90) fg = lum(bg) > 128 ? [20, 20, 20] : [250, 250, 250];
  return { bg: bg.map(Math.round), fg: fg.map(Math.round) };
}

// Detectors sometimes split a vertical sign column into separate
// characters. Re-join near-square boxes stacked in the same column.
function mergeVerticalColumns(boxes) {
  const isCol = (b) => Math.abs(b.angle) < 0.15 && b.h / b.w > 0.7;
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < boxes.length; i++) {
      const a = boxes[i];
      if (!isCol(a)) continue;
      for (let j = 0; j < boxes.length; j++) {
        if (i === j) continue;
        const b = boxes[j];
        if (!isCol(b)) continue;
        const w = Math.max(a.w, b.w);
        if (Math.abs(a.cx - b.cx) > 0.25 * w) continue;
        if (Math.min(a.w, b.w) / w < 0.7) continue;
        if (a.h / a.w > 1.3 && b.h / b.w > 1.3 && a.w < a.h && b.w < b.h) { /* two columns: fine */ }
        else if (a.h / a.w < 1.3 && b.h / b.w < 1.3) { /* two single chars */ }
        else if (!(a.h / a.w >= 1.3 || b.h / b.w >= 1.3)) continue;
        const top = Math.min(a.cy - a.h / 2, b.cy - b.h / 2);
        const bot = Math.max(a.cy + a.h / 2, b.cy + b.h / 2);
        const gap = (bot - top) - a.h - b.h;
        if (gap > 0.35 * w) continue;
        // Only merge when the result is a column (taller than wide).
        if ((bot - top) < 1.6 * w) continue;
        const m = { cx: (a.cx * a.w + b.cx * b.w) / (a.w + b.w), cy: (top + bot) / 2, w, h: bot - top, angle: 0, score: Math.min(a.score, b.score) };
        boxes = boxes.filter((_, k) => k !== i && k !== j).concat([m]);
        changed = true;
        break outer;
      }
    }
  }
  return boxes;
}

// ---------- DB post-processing ----------

function dbPostprocess(prob, W, H, opts) {
  const n = W * H;
  const label = new Int32Array(n);
  const queue = new Int32Array(n);
  const rects = [];
  let id = 0;
  for (let s = 0; s < n; s++) {
    if (label[s] || prob[s] <= opts.thresh) continue;
    id++;
    let qh = 0, qt = 0;
    queue[qt++] = s; label[s] = id;
    let sum = 0, cnt = 0;
    const rowMin = new Map(), rowMax = new Map();
    while (qh < qt) {
      const p = queue[qh++];
      const x = p % W, y = (p / W) | 0;
      sum += prob[p]; cnt++;
      const mn = rowMin.get(y);
      if (mn === undefined || x < mn) rowMin.set(y, x);
      const mx = rowMax.get(y);
      if (mx === undefined || x > mx) rowMax.set(y, x);
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const q = yy * W + xx;
          if (!label[q] && prob[q] > opts.thresh) { label[q] = id; queue[qt++] = q; }
        }
      }
    }
    if (cnt < 6) continue;
    const score = sum / cnt;
    if (score < opts.boxThresh) continue;
    const pts = [];
    for (const [y, x0] of rowMin) {
      const x1 = rowMax.get(y);
      pts.push([x0, y], [x1 + 1, y], [x0, y + 1], [x1 + 1, y + 1]);
    }
    const r = minAreaRect(convexHull(pts));
    if (Math.min(r.w, r.h) < 2) continue;
    const d = (r.w * r.h * opts.unclip) / (2 * (r.w + r.h));
    r.w += 2 * d; r.h += 2 * d;
    r.score = score;
    rects.push(r);
  }
  return rects;
}

function convexHull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

// Minimum-area bounding rectangle; returned with angle in (-45°, 45°].
function minAreaRect(hull) {
  let best = null;
  const m = hull.length;
  for (let i = 0; i < m; i++) {
    const a = hull[i], b = hull[(i + 1) % m];
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const c = Math.cos(ang), s = Math.sin(ang);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of hull) {
      const u = p[0] * c + p[1] * s, v = -p[0] * s + p[1] * c;
      if (u < minU) minU = u; if (u > maxU) maxU = u;
      if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area) best = { area, ang, minU, maxU, minV, maxV };
  }
  if (!best) return { cx: 0, cy: 0, w: 0, h: 0, angle: 0 };
  const { ang, minU, maxU, minV, maxV } = best;
  const cu = (minU + maxU) / 2, cv = (minV + maxV) / 2;
  const c = Math.cos(ang), s = Math.sin(ang);
  let w = maxU - minU, h = maxV - minV, angle = ang;
  // normalize angle into (-pi/4, pi/4]
  while (angle > Math.PI / 4) { angle -= Math.PI / 2; [w, h] = [h, w]; }
  while (angle <= -Math.PI / 4) { angle += Math.PI / 2; [w, h] = [h, w]; }
  return { cx: cu * c - cv * s, cy: cu * s + cv * c, w, h, angle };
}

function scaleRect(r, sx, sy) {
  // Scale a rotated rect anisotropically (sx ≈ sy in practice).
  const c = Math.cos(r.angle), s = Math.sin(r.angle);
  const ux = c * sx, uy = s * sy, vx = -s * sx, vy = c * sy;
  return {
    cx: r.cx * sx, cy: r.cy * sy,
    w: r.w * Math.hypot(ux, uy), h: r.h * Math.hypot(vx, vy),
    angle: Math.atan2(uy, ux), score: r.score,
  };
}

export function rectCorners(r) {
  const c = Math.cos(r.angle), s = Math.sin(r.angle);
  const hw = r.w / 2, hh = r.h / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([a, b]) => [r.cx + a * c - b * s, r.cy + a * s + b * c]);
}
