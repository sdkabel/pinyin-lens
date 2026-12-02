// Group OCR lines into reading-order entries (dish + price on one entry,
// headings flagged), using the photo's dominant text angle.

export function buildEntries(lines) {
  if (!lines.length) return [];
  const horiz = lines.filter((l) => !l.vertical).map((l) => l.angle).sort((a, b) => a - b);
  const theta = horiz.length ? horiz[horiz.length >> 1] : 0;
  const c = Math.cos(-theta), s = Math.sin(-theta);
  const items = lines.map((l, id) => {
    const u = l.cx * c - l.cy * s, v = l.cx * s + l.cy * c;
    const w = l.vertical ? l.w : l.w, h = l.h;
    return { id, l, u0: u - w / 2, u1: u + w / 2, v0: v - h / 2, v1: v + h / 2, h: l.vertical ? l.w : h };
  });
  const hs = items.filter((i) => !i.l.vertical).map((i) => i.h).sort((a, b) => a - b);
  const medH = hs.length ? hs[hs.length >> 1] : 1;

  // Rows by vertical overlap.
  const sorted = items.slice().sort((a, b) => (a.v0 + a.v1) - (b.v0 + b.v1));
  const rows = [];
  for (const it of sorted) {
    if (it.l.vertical) { rows.push({ v0: it.v0, v1: it.v1, items: [it] }); continue; }
    let row = null;
    for (const r of rows) {
      if (r.items[0].l.vertical) continue;
      const ov = Math.min(r.v1, it.v1) - Math.max(r.v0, it.v0);
      if (ov >= 0.5 * Math.min(it.v1 - it.v0, r.v1 - r.v0)) { row = r; break; }
    }
    if (!row) rows.push((row = { v0: it.v0, v1: it.v1, items: [] }));
    row.items.push(it);
    row.v0 = Math.min(row.v0, it.v0); row.v1 = Math.max(row.v1, it.v1);
  }
  rows.sort((a, b) => (a.v0 + a.v1) - (b.v0 + b.v1));

  const entries = [];
  for (const r of rows) {
    r.items.sort((a, b) => a.u0 - b.u0);
    let cur = null;
    for (const it of r.items) {
      const isPrice = !!it.l.price;
      if (isPrice && cur && !cur.price && it.u0 - cur.u1 < 14 * medH) {
        cur.price = it.l.price; cur.ids.push(it.id); cur.u1 = it.u1;
        continue;
      }
      cur = { ids: [it.id], main: it.id, price: isPrice ? it.l.price : null, u1: it.u1, priceOnly: isPrice, vertical: it.l.vertical };
      cur.heading = !isPrice && !it.l.vertical && it.h >= 1.3 * medH;
      entries.push(cur);
    }
  }
  return entries.map(({ u1, ...e }) => e);
}

// Join wrapped lines of the same paragraph so sentences are translated whole.
// Menu-style short lines are never joined.
export function buildBlocks(lines) {
  const horiz = lines.filter((l) => !l.vertical).map((l) => l.angle).sort((a, b) => a - b);
  const theta = horiz.length ? horiz[horiz.length >> 1] : 0;
  const c = Math.cos(-theta), s = Math.sin(-theta);
  const cjkLen = (t) => (t.match(/[㐀-鿿豈-﫿]/g) || []).length;
  const P = lines.map((l) => {
    const u = l.cx * c - l.cy * s, v = l.cx * s + l.cy * c;
    return { u0: u - l.w / 2, u1: u + l.w / 2, v0: v - l.h / 2, v1: v + l.h / 2, h: l.h };
  });
  const joinable = (l) => !l.vertical && !l.price && cjkLen(l.text) > 0;
  const next = new Array(lines.length).fill(-1), hasPrev = new Array(lines.length).fill(false);
  const order = lines.map((_, i) => i).sort((a, b) => P[a].v0 - P[b].v0);
  for (const a of order) {
    const A = P[a], la = lines[a];
    if (!joinable(la) || cjkLen(la.text) < 8 || /[：:]$/.test(la.text)) continue;
    let best = -1, bestGap = Infinity;
    for (const b of order) {
      if (b === a || hasPrev[b] || !joinable(lines[b])) continue;
      const B = P[b], h = Math.max(A.h, B.h);
      const gap = B.v0 - A.v1;
      if (gap < -0.3 * h || gap > 0.9 * h) continue;
      if (Math.max(A.h, B.h) / Math.min(A.h, B.h) > 1.35) continue;
      const ov = Math.min(A.u1, B.u1) - Math.max(A.u0, B.u0);
      if (ov < 0.5 * (B.u1 - B.u0)) continue;
      const aligned = Math.abs(A.u0 - B.u0) < 1.2 * h || Math.abs((A.u0 + A.u1) - (B.u0 + B.u1)) / 2 < 1.2 * h;
      if (!aligned || (A.u1 - A.u0) < 0.6 * (B.u1 - B.u0)) continue;
      if (gap < bestGap) { bestGap = gap; best = b; }
    }
    if (best >= 0) { next[a] = best; hasPrev[best] = true; }
  }
  const blocks = [];
  for (const a of order) {
    if (hasPrev[a]) continue;
    const ids = [a];
    while (next[ids[ids.length - 1]] >= 0) ids.push(next[ids[ids.length - 1]]);
    if (ids.length === 1) {
      const l = lines[a];
      blocks.push({ ...l, ids, lineH: l.vertical ? l.w : l.h, words: l.words });
      continue;
    }
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const i of ids) { u0 = Math.min(u0, P[i].u0); u1 = Math.max(u1, P[i].u1); v0 = Math.min(v0, P[i].v0); v1 = Math.max(v1, P[i].v1); }
    const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
    const hs = ids.map((i) => lines[i].h).sort((x, y) => x - y);
    let text = '';
    for (const i of ids) {
      const t = lines[i].text;
      text += (/[A-Za-z0-9]$/.test(text) && /^[A-Za-z0-9]/.test(t)) ? ' ' + t : t;
    }
    const first = lines[ids[0]];
    blocks.push({
      ids, text, words: ids.flatMap((i) => lines[i].words), price: null, local: null, vertical: false,
      cx: uc * Math.cos(theta) - vc * Math.sin(theta), cy: uc * Math.sin(theta) + vc * Math.cos(theta),
      w: u1 - u0, h: v1 - v0, angle: theta, lineH: hs[hs.length >> 1], bg: first.bg, fg: first.fg,
    });
  }
  return blocks;
}
