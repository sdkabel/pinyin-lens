// Offline Chinese -> pinyin + English gloss.
// Segmentation and glosses from CC-CEDICT; context-aware pinyin from pinyin-pro.
import { MENU_TERMS } from './menu-terms.js';

const CJK = /[㐀-鿿豈-﫿]/;
const PUNCT = { '，': ',', '。': '.', '：': ':', '；': ';', '！': '!', '？': '?', '（': '(', '）': ')', '、': ',', '“': '"', '”': '"', '　': ' ', '～': '~', '－': '-', '／': '/', '￥': '¥' };
export const PRICE_RE = /^[¥￥]?\s*\d+([.,]\d+)?\s*(元|块|角)?\s*([/／]\s*\S{1,3})?(起)?$/;

export class Lang {
  constructor(pinyinFn, dictText) {
    this.pinyin = pinyinFn;
    this.dict = new Map();
    this.maxLen = 1;
    const add = (k, e) => {
      let a = this.dict.get(k);
      if (!a) this.dict.set(k, (a = []));
      a.push(e);
      if (k.length > this.maxLen) this.maxLen = Math.min(k.length, 12);
    };
    for (const line of dictText.split('\n')) {
      const [s, t, py, defs] = line.split('\t');
      if (!s || !defs) continue;
      const e = { s, py, defs: defs.split('/') };
      add(s, e);
      if (t) add(t, e);
    }
    for (const k of Object.keys(MENU_TERMS)) if (!this.dict.has(k)) add(k, { s: k, py: '', defs: [MENU_TERMS[k]] });
  }

  // Split text into tokens: CJK words (bidirectional max-match) and other runs.
  segment(text) {
    const runs = text.match(/[㐀-鿿豈-﫿]+|[^㐀-鿿豈-﫿]+/g) || [];
    const out = [];
    for (const r of runs) {
      if (!CJK.test(r)) { out.push(r); continue; }
      const f = this.#fmm(r), b = this.#bmm(r);
      const singles = (a) => a.filter((w) => w.length === 1).length;
      const pick = f.length < b.length ? f : b.length < f.length ? b : singles(f) < singles(b) ? f : b;
      out.push(...pick);
    }
    return out;
  }
  // Natural sub-words of a long word, e.g. 西红柿炒鸡蛋 -> [3,3].
  #subParts(s) {
    const lim = (f) => { const m = this.maxLen; this.maxLen = Math.min(m, s.length - 1); const r = f(s); this.maxLen = m; return r; };
    const cands = [lim((x) => this.#fmm(x)), lim((x) => this.#bmm(x))];
    const pr = []; for (let i = 0; i < s.length; i += 2) pr.push(s.substr(i, 2));
    cands.push(pr);
    const score = (c) => c.reduce((t, w) => t + (w.length > 1 && this.dict.has(w) ? 2 : 0) - (w.length === 1 ? 1.5 : 0) - 0.5, 0);
    let best = cands[0];
    for (const c of cands) if (score(c) > score(best)) best = c;
    return best.map((w) => w.length);
  }
  // 3-syllable words read easier as 2+1 when the pair is itself a word (口水|鸡).
  #split3(s) {
    if (this.dict.has(s.slice(0, 2))) return [2, 1];
    if (this.dict.has(s.slice(1))) return [1, 2];
    return [3];
  }
  #fmm(s) {
    const out = [];
    for (let i = 0; i < s.length;) {
      let L = Math.min(this.maxLen, s.length - i);
      while (L > 1 && !this.dict.has(s.substr(i, L))) L--;
      out.push(s.substr(i, L)); i += L;
    }
    return out;
  }
  #bmm(s) {
    const out = [];
    for (let j = s.length; j > 0;) {
      let L = Math.min(this.maxLen, j);
      while (L > 1 && !this.dict.has(s.substr(j - L, L))) L--;
      out.unshift(s.substr(j - L, L)); j -= L;
    }
    return out;
  }

  // Full analysis of one OCR line.
  analyze(text) {
    text = text.trim();
    const tokens = this.segment(text);
    // Simplified form of every token (for pinyin + menu terms).
    const simp = tokens.map((t) => {
      if (!CJK.test(t)) return t;
      const es = this.dict.get(t);
      if (es) return es[0].s.length === t.length ? es[0].s : t;
      return [...t].map((c) => { const e = this.dict.get(c); return e && e[0].s.length === 1 ? e[0].s : c; }).join('');
    });
    const line = simp.join('');
    const marks = this.pinyin(line, { type: 'array', toneType: 'symbol', nonZh: 'consecutive' });
    const nums = this.pinyin(line, { type: 'array', toneType: 'num', nonZh: 'consecutive' });
    // pinyin-pro returns one item per CJK char and one per consecutive non-CJK run.
    const charPy = []; // per character of `line`
    {
      let k = 0;
      for (let i = 0; i < line.length;) {
        if (CJK.test(line[i])) { charPy.push({ m: marks[k], n: nums[k] }); i++; k++; }
        else { let j = i; while (j < line.length && !CJK.test(line[j])) { charPy.push(null); j++; } i = j; k++; }
      }
    }
    const words = [];
    let pos = 0;
    tokens.forEach((tok, i) => {
      const s = simp[i];
      const len = tok.length;
      if (!CJK.test(tok)) {
        const t = [...tok].map((c) => PUNCT[c] ?? c).join('');
        words.push({ text: tok, simp: t, cjk: false, py: [], gloss: t.trim(), defs: [] });
      } else {
        const py = charPy.slice(pos, pos + len).map((p) => (p ? p.m : ''));
        const pyNum = charPy.slice(pos, pos + len).map((p) => (p ? p.n : '')).join(' ');
        const { gloss, defs } = this.#gloss(tok, s, pyNum);
        const parts = len >= 4 ? this.#subParts(s) : len === 3 ? this.#split3(s) : [len];
        words.push({ text: tok, simp: s, cjk: true, py, parts, gloss, defs });
      }
      pos += len;
    });
    // Chinese numerals -> digits; "十点" -> "10 o'clock"
    words.forEach((w, i) => {
      if (w.cjk && /^[零〇一二两三四五六七八九十百千万]+$/.test(w.simp)) {
        const n = cnNum(w.simp);
        if (n !== null) w.gloss = String(n);
        const nx = words[i + 1];
        if (nx && nx.simp === '点') nx.gloss = "o'clock";
        if (nx && /^(元|块)$/.test(nx.simp)) nx.gloss = 'yuan';
      }
    });
    const price = PRICE_RE.test(text.replace(/\s/g, '')) ? text.replace(/\s/g, '') : null;
    return { text, words, price, local: price ? null : this.#localEnglish(text, words) };
  }

  // English that can be trusted without the translation model: known dish
  // names, short lines built entirely from menu words, single dictionary words.
  // Returns null when the line should go to the sentence translator.
  #localEnglish(text, words) {
    const simpAll = words.map((w) => w.simp).join('').replace(/\s+/g, '');
    if (MENU_TERMS[simpAll]) return MENU_TERMS[simpAll];
    const cjk = words.filter((w) => w.cjk);
    const nCjk = cjk.reduce((n, w) => n + w.text.length, 0);
    if (!nCjk) return null;
    if (/[，。！？；：、,!?;:]/.test(text)) return null;
    const other = words.filter((w) => !w.cjk).map((w) => w.simp.trim()).filter(Boolean);
    if (other.some((t) => !/^[\w\-+.()/¥$%#&]+$/.test(t))) return null;
    const covered = cjk.filter((w) => MENU_TERMS[w.simp]).reduce((n, w) => n + w.text.length, 0);
    // Short menu-like lines: compose from menu words (dictionary for the rest).
    const okRest = cjk.every((w) => MENU_TERMS[w.simp] || (w.text.length >= 2 && w.gloss.length <= 24 && this.dict.has(w.text)));
    if ((nCjk <= 8 && covered === nCjk) || (nCjk <= 6 && covered * 2 >= nCjk && cjk.length > 1 && okRest)) {
      const out = [];
      for (const w of words) {
        const g = w.cjk ? MENU_TERMS[w.simp] || w.gloss : w.simp.trim();
        if (g && out[out.length - 1] !== g) out.push(g);
      }
      return out.join(' ');
    }
    if (cjk.length === 1 && nCjk >= 2 && !other.length) {
      const es = this.dict.get(cjk[0].text);
      if (es) return cjk[0].gloss;
    }
    return null;
  }

  #gloss(tok, simp, pyNum) {
    const menu = MENU_TERMS[simp];
    let entries = (this.dict.get(tok) || []).concat(tok !== simp ? this.dict.get(simp) || [] : []);
    entries = entries.filter((e, i, a) => a.indexOf(e) === i && e.py);
    const norm = (p) => p.toLowerCase().replace(/ü/g, 'v').replace(/5/g, '').replace(/\s+/g, ' ').trim();
    const noTone = (p) => norm(p).replace(/\d/g, '');
    const want = norm(pyNum);
    const bad = (e) => /^(surname |variant of|old variant|used in |see )/i.test(e.defs[0]);
    let ranked = entries.slice().sort((a, b) => {
      const sa = (norm(a.py) === want ? 4 : noTone(a.py) === noTone(want) ? 2 : 0) - (bad(a) ? 3 : 0) - (/^[A-Z]/.test(a.py) ? 1 : 0);
      const sb = (norm(b.py) === want ? 4 : noTone(b.py) === noTone(want) ? 2 : 0) - (bad(b) ? 3 : 0) - (/^[A-Z]/.test(b.py) ? 1 : 0);
      return sb - sa;
    });
    const defs = [];
    for (const e of ranked) for (const d of e.defs) if (!defs.some((x) => x.toLowerCase() === d.toLowerCase()) && defs.length < 6) defs.push(d);
    let gloss = menu || '';
    if (!gloss && ranked.length) gloss = shortGloss(ranked[0].defs);
    if (!gloss && tok.length > 1) {
      // Unknown word: gloss character by character.
      gloss = [...simp].map((c) => MENU_TERMS[c] || shortGloss((this.dict.get(c) || [{ defs: [] }])[0].defs) || c).join(' ');
    }
    return { gloss: gloss || tok, defs: menu && !defs.some((x) => x.toLowerCase() === menu.toLowerCase()) ? [menu, ...defs] : defs };
  }
}

function cnNum(s) {
  const D = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const U = { 十: 10, 百: 100, 千: 1000 };
  if (/^[零〇一二三四五六七八九]{2,}$/.test(s)) return Number([...s].map((c) => D[c]).join(''));
  let total = 0, sec = 0, num = 0;
  for (const c of s) {
    if (c in D) num = D[c];
    else if (c in U) { sec += (num || 1) * U[c]; num = 0; }
    else if (c === '万') { total += (sec + num) * 10000; sec = 0; num = 0; }
    else return null;
  }
  return total + sec + num;
}

export function shortGloss(defs) {
  for (let d of defs) {
    if (/^(surname |variant of|old variant|used in |see |CL:)/i.test(d)) continue;
    d = d.replace(/[\u3400-\u9fff|]+\[[^\]]*\]/g, '').replace(/^(short name for|abbr\. for|abbr\. to|abbr\.) /i, '').replace(/\s+/g, ' ');
    d = d.replace(/\((bound form|literary|coll\.|colloquial|dialect|archaic|formal|old|onom\.|Tw|Internet slang)\)\s*/gi, '');
    d = d.split(';')[0].trim();
    if (d.length > 34 && d.includes(',')) d = d.split(',')[0].trim();
    d = d.replace(/^to /, '').replace(/\s*\([^)]*\)$/, '').trim();
    if (d) return d;
  }
  return '';
}

// Format pinyin for a list of analyzed words.
// style 'words': syllables joined within words (long words split in pairs);
// style 'syllables': every syllable separated.
export function formatPinyin(words, style = 'words') {
  const parts = [];
  for (const w of words) {
    if (!w.cjk) { const t = w.simp.trim(); if (t) parts.push(t); continue; }
    const py = w.py.filter(Boolean);
    if (style === 'syllables' || py.length === 0) { parts.push(...py); continue; }
    let chunks;
    if (w.parts && w.parts.length > 1 && w.parts.reduce((a, b) => a + b, 0) === py.length) {
      chunks = []; let k = 0;
      for (const n of w.parts) { chunks.push(py.slice(k, k + n)); k += n; }
    } else chunks = py.length <= 3 ? [py] : pairs(py);
    for (const c of chunks) parts.push(joinSyl(c));
  }
  return parts.join(' ').replace(/\s+([,.:;!?)])/g, '$1').replace(/([(])\s+/g, '$1');
}
function pairs(a) { const o = []; for (let i = 0; i < a.length; i += 2) o.push(a.slice(i, i + 2)); if (o.length > 1 && o[o.length - 1].length === 1) o[o.length - 2].push(...o.pop()); return o; }
function joinSyl(syls) {
  return syls.reduce((acc, s, i) => acc + (i > 0 && /^[aeoāáǎàēéěèōóǒò]/.test(s) ? "'" : '') + s, '');
}

export function formatEnglish(words) {
  const out = [];
  for (const w of words) {
    if (!w.cjk) {
      const t = w.gloss.trim();
      if (!t || /^[,.:;!?()"~\-/]+$/.test(t)) continue;
      out.push(t);
    } else out.push(w.gloss);
  }
  // Merge price-ish tokens: "38" + "yuan" -> "¥38"
  const s = out.join(' · ').replace(/(\d+(?:\.\d+)?) · yuan(?: \/ piece)?/g, '¥$1');
  return s;
}
