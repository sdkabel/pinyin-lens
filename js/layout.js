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
