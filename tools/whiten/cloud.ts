// ☁️ ব্যাকগ্রাউন্ড সাদা — অনলাইনে: the cloud AI worker (run by .github/workflows/whiten-cloud.yml on GitHub's computers).
// TypeScript like the rest of the shop (owner, 2026-11-29: one language — the first version was Python).
//
// Asks the shop for waiting pictures (GET /api/whiten-jobs), cuts each product out with BiRefNet (the best free model,
// MIT licence, public/vendor/birefnet), cleans up what isn't the product (a shop's logo in a corner, a line of text,
// small stray pieces, faint specks, the soft shadow), takes the old background's colour out of the edges, optionally
// brightens the product, straightens a slight lean, sharpens a little, puts it on pure white (#FFFFFF) and saves
// results/<token>.jpg + results/index.json on the `whiten-results` branch. The shop reads them from there; nothing is
// ever sent to the shop. A picture the AI can't find a product in is reported, never saved blank.
// The product itself is never redrawn by an AI (that could change pins, model numbers or colours) — only cleaned.
//
//   npx tsx tools/whiten/cloud.ts --shop https://shobmilbe.com --out /path/to/whiten-results-clone --minutes 9
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as ort from 'onnxruntime-node';
import sharp from 'sharp';
import * as nd from './nd';
import { readText, type TextBox } from './ocr';

export const S = 1024;
const MAX_SIDE = 2000;
const MEAN = [0.485, 0.456, 0.406];
const SD = [0.229, 0.224, 0.225];
const UA = { 'User-Agent': 'shobmilbe-whiten-cloud/2.0' };
const WHITE = { r: 255, g: 255, b: 255 };

export type Opts = { bright?: boolean; clean?: boolean; base?: boolean; glare?: boolean; contact?: boolean; shadow?: boolean; straight?: boolean; sharp?: boolean };
/** a picture as plain pixels: w × h × 3, 0–255 */
export type Img = { data: Uint8Array; w: number; h: number };

const log = (...a: unknown[]) => console.log(...a);

export async function loadModel(vendor: string): Promise<ort.InferenceSession> {
  const man = JSON.parse(fs.readFileSync(path.join(vendor, 'model.json'), 'utf8')) as { parts: string[]; size: number };
  const data = Buffer.concat(man.parts.map((p) => fs.readFileSync(path.join(vendor, p))));
  if (data.length !== man.size) throw new Error('model file incomplete');
  // GitHub's machines have only 7 GB of memory: without these the 1024 × 1024 model held ~6.7 GB and the machine
  // stopped the run on the second or third picture (2026-11-17). Same result, only the memory is handed back.
  return ort.InferenceSession.create(data, { executionProviders: ['cpu'], enableCpuMemArena: false, enableMemPattern: false });
}

async function fetchBytes(url: string, limit = 15 * 1024 * 1024): Promise<Buffer> {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(40000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length > limit) throw new Error('ছবিটা খুব বড়');
  return b;
}

/** any picture file → RGB pixels on white (see-through parts become white), at most `max` px on its long side */
export async function decode(data: Buffer, max = MAX_SIDE): Promise<Img> {
  const meta = await sharp(data).metadata();
  const W0 = meta.width || 0, H0 = meta.height || 0;
  if (!W0 || !H0) throw new Error('ছবি পড়া যায়নি');
  const k = Math.min(1, max / Math.max(W0, H0));
  let p = sharp(data).flatten({ background: WHITE }).toColourspace('srgb').removeAlpha();
  if (k < 1) p = p.resize(Math.round(W0 * k), Math.round(H0 * k), { kernel: 'lanczos3', fit: 'fill' });
  const { data: px, info } = await p.raw().toBuffer({ resolveWithObject: true });
  return toRgb(px, info.width, info.height, info.channels);
}
function toRgb(px: Buffer, w: number, h: number, ch: number): Img {
  if (ch === 3) return { data: new Uint8Array(px.buffer, px.byteOffset, px.length), w, h };
  const out = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = px[i * ch + Math.min(c, ch - 1)];
  return { data: out, w, h };
}
/** resize RGB pixels (bicubic, bilinear or lanczos) */
async function resized(img: Img, W: number, H: number, kernel: 'cubic' | 'linear' | 'lanczos3' | 'nearest'): Promise<Img> {
  const { data, info } = await sharp(Buffer.from(img.data), { raw: { width: img.w, height: img.h, channels: 3 } })
    .resize(W, H, { kernel, fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  return toRgb(data, info.width, info.height, info.channels);
}
/** resize a 0–1 mask through 8-bit (as the first version did), bilinear */
async function maskResized(m: Float32Array, w: number, h: number, W: number, H: number): Promise<Float32Array> {
  const u8 = Buffer.alloc(w * h);
  for (let i = 0; i < w * h; i++) u8[i] = Math.max(0, Math.min(255, Math.floor(m[i] * 255)));
  const { data } = await sharp(u8, { raw: { width: w, height: h, channels: 1 } }).resize(W, H, { kernel: 'linear', fit: 'fill' }).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  const out = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = data[i] / 255;
  return out;
}

/** the product cut-out the AI sees, S × S, 0–1 */
export async function maskOf(sess: ort.InferenceSession, img: Img): Promise<Float32Array> {
  const x = await resized(img, S, S, 'cubic');
  const t = new Float32Array(3 * S * S);
  for (let i = 0; i < S * S; i++) for (let c = 0; c < 3; c++) t[c * S * S + i] = (x.data[i * 3 + c] / 255 - MEAN[c]) / SD[c];
  const res = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, S, S]) });
  const raw = res[sess.outputNames[0]].data as Float32Array;
  const out = new Float32Array(raw.subarray(0, S * S));
  let lo = Infinity, hi = -Infinity;
  for (const v of out) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (lo < -0.01 || hi > 1.01) for (let i = 0; i < out.length; i++) out[i] = 1 / (1 + Math.exp(-out[i]));
  return out;
}

/** text boxes in mask pixels (S × S) */
export type MBox = [number, number, number, number]; // x0, y0, x1, y1

/** Keep the product, drop only what clearly isn't it (owner, 2026-11-17: capacitor legs, the 4 other capacitors of a
 *  5-piece picture and a tall thin capacitor were being cut away because "long and thin" and "near an edge" were taken
 *  for a text line / logo). Now:
 *   • every piece at least a quarter the size of the biggest is product (several items in one picture all stay);
 *   • a piece close to the product stays too (legs, wires, a lid) — whatever its shape — unless printed text covers it;
 *   • far, small pieces go, and a piece that is mostly printed text (OCR) goes wherever it is;
 *   • safety: if cleaning would take away more than a fifth of what the AI found, nothing is taken away at all. */
export function cleanPieces(m: Float32Array, textBoxes: MBox[] | null = null): Float32Array {
  const fg = nd.where(S * S, (i) => m[i] > 0.1);
  const { lab, n } = nd.label(fg, S, S);
  if (n <= 1) return m;
  const { area, boxes } = nd.pieces(lab, n, S, S);
  const big = Math.max(...area);
  const texty = (i: number): number => {
    if (!textBoxes || !textBoxes.length) return 0;
    const b = boxes[i];
    let piece = 0, cov = 0;
    for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) {
      if (lab[y * S + x] !== i + 1) continue;
      piece++;
      // Python cut each box at whole pixels: rows int(y0)…int(y1)-1
      if (textBoxes.some(([x0, y0, x1, y1]) => y >= Math.trunc(y0) && y < Math.trunc(y1) && x >= Math.trunc(x0) && x < Math.trunc(x1))) cov++;
    }
    return cov / Math.max(piece, 1);
  };
  const atEdge = (i: number) => { const b = boxes[i]; return b.y1 <= S * 0.26 || b.y0 >= S * 0.74 || b.x1 <= S * 0.2 || b.x0 >= S * 0.8; };
  let mainI = 0;
  for (let i = 1; i < n; i++) if (area[i] > area[mainI]) mainI = i;
  // printed text: a smaller piece mostly covered by text, or a badge / banner with text at the edge of the picture
  const text = Array.from({ length: n }, (_, i) => i !== mainI && ((area[i] < big * 0.25 && texty(i) >= 0.7) || (atEdge(i) && texty(i) >= 0.35)));
  const keep = new Uint8Array(n + 1);
  for (let i = 0; i < n; i++) if (area[i] >= big * 0.25 && !text[i]) keep[i + 1] = 1;
  keep[mainI + 1] = 1;
  // grow: pieces near the product (within ~2.5 % of the picture) belong to it — legs, wires, small parts
  const near = Math.max(6, Math.round(S * 0.025));
  for (let r = 0; r < 6; r++) {
    const zone = nd.dilate(nd.where(S * S, (i) => keep[lab[i]] === 1 && lab[i] > 0), S, S, near);
    let added = false;
    for (let i = 0; i < n; i++) {
      if (keep[i + 1] || text[i] || area[i] < 12) continue;
      const b = boxes[i];
      let hit = false;
      for (let y = b.y0; y < b.y1 && !hit; y++) for (let x = b.x0; x < b.x1; x++) if (lab[y * S + x] === i + 1 && zone[y * S + x]) { hit = true; break; }
      if (hit) { keep[i + 1] = 1; added = true; }
    }
    if (!added) break;
  }
  // a fair-sized piece away from the edges that isn't text also stays (a second, smaller item)
  for (let i = 0; i < n; i++) {
    if (keep[i + 1] || text[i]) continue;
    const b = boxes[i];
    const edge = b.y1 <= S * 0.2 || b.y0 >= S * 0.8 || b.x1 <= S * 0.12 || b.x0 >= S * 0.88;
    if (area[i] >= big * 0.06 && !edge) keep[i + 1] = 1;
  }
  let removed = 0, total = 0;
  for (let i = 0; i < n; i++) if (!keep[i + 1] && !text[i]) removed += area[i];
  for (let i = 0; i < S * S; i++) total += fg[i];
  if (removed > total * 0.2) {
    log(`clean: would take away ${Math.round((removed / total) * 100)}% of the product — left as the AI cut it`);
    return m;
  }
  const out = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) out[i] = lab[i] && keep[lab[i]] ? m[i] : 0;
  return out;
}

/** faint specks the AI half-saw far from the product (dust, paper texture) — they made grey spots on the white */
export function dropGhosts(m: Float32Array): Float32Array {
  const core = nd.where(S * S, (i) => m[i] > 0.1);
  if (!core.some((v) => v)) return m;
  const zone = nd.dilate(core, S, S, Math.max(4, Math.round(S * 0.012)));
  return m.map((v, i) => (zone[i] ? v : 0));
}

/** 🌑 the soft grey shadow the AI keeps half-see-through under / beside a product: broad, colourless, faint parts of
 *  the cut-out away from its solid body. Thin things (legs, wires, cables) are too narrow to count and always stay;
 *  if it would take away more than 40 % of the product's size, nothing is taken. */
export function dropShadow(m: Float32Array, x: Img): Float32Array {
  const solid = nd.where(S * S, (i) => m[i] > 0.8);
  let ns = 0, half = 0;
  for (let i = 0; i < S * S; i++) { ns += solid[i]; if (m[i] > 0.5) half++; }
  if (ns < 300) return m;
  const ring = nd.dilate(solid, S, S, Math.max(2, Math.round(S * 0.004)));
  const cand = nd.where(S * S, (i) => {
    const r = x.data[i * 3], g = x.data[i * 3 + 1], b = x.data[i * 3 + 2];
    return m[i] > 0.02 && m[i] < 0.6 && Math.max(r, g, b) - Math.min(r, g, b) < 28 && !ring[i];
  });
  const broad = nd.openSquare(cand, S, S, 5);
  if (!broad.some((v) => v)) return m;
  const grown = nd.dilate(broad, S, S, 1);
  let gone = 0;
  for (let i = 0; i < S * S; i++) if (grown[i] && cand[i]) gone++;
  if (gone > half * 0.4) { log('shadow: too much would go — left as it was'); return m; }
  return m.map((v, i) => (grown[i] && cand[i] ? 0 : v));
}

function brighten(o: Float32Array, al: Float32Array): Float32Array {
  const lum: number[] = [];
  for (let i = 0; i < al.length; i++) if (al[i] >= 0.6) lum.push(0.299 * o[i * 3] + 0.587 * o[i * 3 + 1] + 0.114 * o[i * 3 + 2]);
  if (lum.length < 500) return o;
  const lo = Math.min(nd.percentile(lum, 0.5), 28);
  const hi = Math.max(nd.percentile(lum, 99.5), 200);
  const gain = Math.min(255 / Math.max(1, hi - lo), 1.3);
  const out = new Float32Array(o);
  for (let i = 0; i < al.length; i++) {
    if (!(al[i] > 0)) continue;
    const t = [0, 1, 2].map((c) => Math.pow(Math.min(1, Math.max(0, ((o[i * 3 + c] - lo) * gain) / 255)), 0.93) * 255);
    const y = 0.299 * t[0] + 0.587 * t[1] + 0.114 * t[2];
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.min(255, Math.max(0, y + (t[c] - y) * 1.08));
  }
  return out;
}

// 📞 shop contact text printed on a picture (phone number, website, WhatsApp, Facebook page) is cut out of the product,
// even where it touches the product or its stand (owner, 2026-10-24: "01648475572" under a remote stayed). The
// product's own printing (OK, RANGS, LM386) stays: only text that looks like contact details goes.
let textFor: { img: Img | null; boxes: TextBox[] } = { img: null, boxes: [] };
async function readTextOnce(img: Img): Promise<TextBox[]> {
  if (textFor.img === img) return textFor.boxes;
  const k = Math.min(1, 1280 / Math.max(img.w, img.h));
  const small = k < 1 ? await resized(img, Math.round(img.w * k), Math.round(img.h * k), 'linear') : img;
  const found = await readText(small);
  if (found.length) log('OCR read:', found.slice(0, 12).map((b) => b.text));
  textFor = { img, boxes: found.map((b) => ({ ...b, x0: b.x0 / k, y0: b.y0 / k, x1: b.x1 / k, y1: b.y1 / k })) };
  return textFor.boxes;
}
export function isContact(t: string): boolean {
  const digits = t.replace(/[^0-9০-৯]/g, '');
  const low = t.toLowerCase();
  const flat = low.replace(/ /g, '');
  // a web address OCR read without its dot ("XYZSHOPCOM", "HOP COM") still counts (SKU 1374, 2026-11-15)
  return digits.length >= 8 || /www|http|\.com|\.bd|\.net|@|whats|facebook|fb\.|call|hotline|phone|imo|বিকাশ|অর্ডার|কল/.test(low)
    || /[a-z]{2,}[ .,]?(com|net|org|shop|store)$/.test(flat) || /(shop|store|sale|mart|bazar|bd)\w*(com|bd)/.test(low);
}
async function textBoxesInMask(img: Img): Promise<MBox[]> {
  return (await readTextOnce(img)).map((b) => [(b.x0 * S) / img.w, (b.y0 * S) / img.h, (b.x1 * S) / img.w, (b.y1 * S) / img.h]);
}
/** take the contact text (and the icon just before it) out of the mask */
function eraseBoxes(m: Float32Array, boxes: TextBox[], W: number, H: number): Float32Array {
  if (!boxes.length) return m;
  const rects = boxes.map((b) => { const hh = b.y1 - b.y0; return [b.x0 - hh * 1.8, b.y0 - hh * 0.35, b.x1 + hh * 0.35, b.y1 + hh * 0.35]; }); // a WhatsApp / phone icon sits before the number
  const out = new Float32Array(m);
  for (let y = 0; y < S; y++) {
    const py = Math.floor(((y + 0.5) * H) / S);
    for (let x = 0; x < S; x++) {
      const px = Math.floor(((x + 0.5) * W) / S);
      if (rects.some(([x0, y0, x1, y1]) => px >= x0 && px <= x1 && py >= y0 && py <= y1)) out[y * S + x] = 0;
    }
  }
  return out;
}

/** 🧹 a white / grey stand or podium under the product (opt-in: a white product would look like one): bright,
 *  colourless parts of the cut-out in the lower part of it, wider than the rest of the product, go. */
function dropStand(m: Float32Array, x: Img): Float32Array {
  const lum = (i: number) => 0.299 * x.data[i * 3] + 0.587 * x.data[i * 3 + 1] + 0.114 * x.data[i * 3 + 2];
  const chroma = (i: number) => Math.max(x.data[i * 3], x.data[i * 3 + 1], x.data[i * 3 + 2]) - Math.min(x.data[i * 3], x.data[i * 3 + 1], x.data[i * 3 + 2]);
  const fg = nd.where(S * S, (i) => m[i] > 0.5);
  let nfg = 0, top = S, bot = 0;
  for (let i = 0; i < S * S; i++) if (fg[i]) { nfg++; const y = Math.floor(i / S); if (y < top) top = y; if (y > bot) bot = y; }
  if (nfg < 500) return m;
  const pale = nd.where(S * S, (i) => !!fg[i] && lum(i) > 135 && chroma(i) < 30);
  let core = 0;
  for (let i = 0; i < S * S; i++) if (fg[i] && !pale[i]) core++;
  if (core < 300) return m;
  // only the lower part of the cut-out can be a stand; the product's width is measured above it
  const cut = Math.trunc(top + (bot - top) * 0.45);
  let up = 0, cx0 = S, cx1 = -1;
  for (let y = 0; y < cut; y++) for (let x2 = 0; x2 < S; x2++) { const i = y * S + x2; if (fg[i] && !pale[i]) { up++; if (x2 < cx0) cx0 = x2; if (x2 > cx1) cx1 = x2; } }
  if (up < 100) return m;
  for (let i = 0; i < cut * S; i++) pale[i] = 0;
  const { lab, n } = nd.label(nd.close(pale, S, S, 2), S, S);
  const { boxes } = nd.pieces(lab, n, S, S);
  const out = new Float32Array(m);
  for (let k = 0; k < n; k++) {
    const b = boxes[k];
    const wide = b.x1 - b.x0 >= (cx1 - cx0) * 1.15 || b.x1 - b.x0 > (b.y1 - b.y0) * 2.2;
    if (wide && b.y1 >= bot - (bot - top) * 0.15) for (let i = 0; i < S * S; i++) if (lab[i] === k + 1 && fg[i]) out[i] = 0;
  }
  return out;
}

/** 💡 a camera flash's white glare on a darker product (opt-in): broad, colourless, very bright spots on a darker
 *  surface are filled in from around them. Thin bright printing (white "OK", a logo) is too narrow to count. */
function softenGlare(o: Float32Array, al: Float32Array, W: number, H: number): Float32Array {
  const N = W * H;
  const lum = (i: number) => 0.299 * o[i * 3] + 0.587 * o[i * 3 + 1] + 0.114 * o[i * 3 + 2];
  const glare = nd.where(N, (i) => lum(i) > 215 && Math.max(o[i * 3], o[i * 3 + 1], o[i * 3 + 2]) - Math.min(o[i * 3], o[i * 3 + 1], o[i * 3 + 2]) < 35 && al[i] > 0.95);
  const r = Math.max(3, Math.round(Math.max(W, H) / 140));
  const broad = nd.openSquare(glare, W, H, r);
  const { lab, n } = nd.label(broad, W, H);
  if (!n) return o;
  const { area, boxes } = nd.pieces(lab, n, W, H);
  let prod = 0;
  for (let i = 0; i < N; i++) if (al[i] > 0.5) prod++;
  prod = Math.max(1, prod);
  const fill = new Uint8Array(N);
  for (let k = 0; k < n; k++) {
    if (area[k] < prod * 0.001 || area[k] > prod * 0.25) continue;
    const b = boxes[k];
    const y0 = Math.max(0, b.y0 - 2 * r), y1 = Math.min(H, b.y1 + 2 * r), x0 = Math.max(0, b.x0 - 2 * r), x1 = Math.min(W, b.x1 + 2 * r);
    const w2 = x1 - x0, h2 = y1 - y0;
    const blob = new Uint8Array(w2 * h2);
    for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) blob[y * w2 + x] = lab[(y0 + y) * W + x0 + x] === k + 1 ? 1 : 0;
    const ringD = nd.dilate(blob, w2, h2, r), nearD = nd.dilate(blob, w2, h2, 2);
    let ringS = 0, ringN = 0, nearS = 0, nearN = 0;
    for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
      const j = y * w2 + x, i = (y0 + y) * W + x0 + x;
      if (blob[j]) continue;
      if (ringD[j] && al[i] > 0.95) { ringS += lum(i); ringN++; }
      if (nearD[j]) { nearS += lum(i); nearN++; }
    }
    // glare fades out softly (still bright just outside it); a white button or label stops sharply (dark right outside)
    if (nearN && nearS / nearN > 165 && ringN && ringS / ringN < 150) {
      for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) if (nearD[y * w2 + x]) fill[(y0 + y) * W + x0 + x] = 1;
    }
  }
  if (!fill.some((v) => v)) return o;
  const painted = nd.inpaint(o, W, H, fill);
  const wgt = nd.blur(Float32Array.from(fill), W, H, r);
  const out = new Float32Array(o);
  for (let i = 0; i < N; i++) { const t = wgt[i] * 0.9; for (let c = 0; c < 3; c++) out[i * 3 + c] = o[i * 3 + c] * (1 - t) + painted[i * 3 + c] * t; }
  return out;
}

/** degrees a squarish / long product (a module, a board, a box, a bottle) leans, measured the way the picture's
 *  rows go (y down); 0 when it doesn't clearly lean, is round / irregular, or is set at a purposeful angle (> 10°) */
export function tiltOf(al: Float32Array, W: number, H: number): number {
  let count = 0;
  for (let i = 0; i < W * H; i++) if (al[i] > 0.5) count++;
  if (count < 2000) return 0;
  const step = Math.max(1, Math.floor(count / 60000));
  const xs: number[] = [], ys: number[] = [];
  let k = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (al[y * W + x] > 0.5 && k++ % step === 0) { xs.push(x); ys.push(y); }
  const r = nd.minAreaRect(xs, ys);
  if (!r || r.w * r.h <= 0 || count / (r.w * r.h) < 0.82) return 0; // not box-shaped enough to know what "straight" is
  const d = ((((r.angle + 45) % 90) + 90) % 90) - 45;
  return Math.abs(d) >= 1 && Math.abs(d) <= 10 ? d : 0;
}

/** ✨ a gentle unsharp mask on the product only (PIL's UnsharpMask: radius, 55 %, threshold 3) — camera blur goes */
function sharpen(o: Float32Array, al: Float32Array, W: number, H: number): Float32Array {
  const rad = Math.max(1, Math.max(W, H) / 900);
  const out = new Float32Array(o);
  const ch = new Float32Array(W * H);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < W * H; i++) ch[i] = Math.round(Math.min(255, Math.max(0, o[i * 3 + c])));
    const b = nd.blur(ch, W, H, rad);
    for (let i = 0; i < W * H; i++) {
      const diff = ch[i] - b[i];
      const s = Math.abs(diff) >= 3 ? Math.min(255, Math.max(0, ch[i] + diff * 0.55)) : ch[i];
      out[i * 3 + c] = o[i * 3 + c] * (1 - al[i]) + s * al[i];
    }
  }
  return out;
}

/** the background is exactly #FFFFFF: near-white pixels outside the product (edge haze) become pure white */
export function pureWhite(px: Uint8Array, alpha: Uint8Array): void {
  for (let i = 0; i < alpha.length; i++) {
    const a = alpha[i] / 255;
    const k = i * 3;
    if (a <= 0.004 || (a < 0.35 && Math.min(px[k], px[k + 1], px[k + 2]) >= 243)) { px[k] = 255; px[k + 1] = 255; px[k + 2] = 255; }
  }
}

export async function whiten(sess: ort.InferenceSession, data: Buffer, opts: Opts): Promise<Buffer> {
  const img = await decode(data);
  const { w: W, h: H } = img;
  let m = await maskOf(sess, img);
  if (opts.contact) m = eraseBoxes(m, (await readTextOnce(img)).filter((b) => isContact(b.text)), W, H); // 📤 own pictures
  const small = opts.base || opts.shadow !== false ? await resized(img, S, S, 'linear') : null;
  if (opts.base) m = dropStand(m, small!);
  if (opts.clean !== false) {
    const several = nd.label(nd.where(S * S, (i) => m[i] > 0.1), S, S).n > 1;
    m = cleanPieces(m, several ? await textBoxesInMask(img) : null);
  }
  m = dropGhosts(m);
  if (opts.shadow !== false) m = dropShadow(m, small!);
  let solid = 0;
  for (let i = 0; i < S * S; i++) if (m[i] > 0.5) solid++;
  if (solid / (S * S) < 0.01) throw new Error('ছবিতে পণ্য চেনা যায়নি');
  const a = await maskResized(m, S, S, W, H);
  const al = a.map((v) => Math.min(1, Math.max(0, (v - 0.04) / 0.92)));
  let o: Float32Array = Float32Array.from(img.data);
  // clean edges: the old background's colour around each spot, taken out of the part-product edge pixels
  const rad = Math.max(8, Math.round(Math.max(W, H) / 60));
  const bgw = al.map((v) => 1 - v);
  const num = [0, 1, 2].map((c) => nd.blur(Float32Array.from({ length: W * H }, (_, i) => Math.floor(Math.min(255, o[i * 3 + c] * bgw[i]))), W, H, rad));
  const den = nd.blur(bgw.map((v) => Math.floor(v * 255)), W, H, rad);
  for (let i = 0; i < W * H; i++) {
    if (!(al[i] > 0.15 && al[i] < 0.98)) continue;
    const dd = den[i] / 255;
    for (let c = 0; c < 3; c++) {
      const lb = dd > 0.02 ? num[c][i] / Math.max(dd, 1e-3) : 255;
      o[i * 3 + c] = Math.min(255, Math.max(0, (o[i * 3 + c] - (1 - al[i]) * lb) / Math.max(al[i], 1e-3)));
    }
  }
  if (opts.glare) o = softenGlare(o, al, W, H);
  if (opts.bright) o = brighten(o, al);
  if (opts.sharp !== false) o = sharpen(o, al, W, H);
  let px: Uint8Array = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) px[i * 3 + c] = Math.min(255, Math.max(0, Math.floor(255 + (o[i * 3 + c] - 255) * al[i])));
  let alpha: Uint8Array = Uint8Array.from(al, (v) => Math.floor(v * 255));
  let w = W, h = H;
  const tilt = opts.straight !== false ? tiltOf(al, W, H) : 0;
  if (tilt) {
    log(`straightened ${tilt > 0 ? '+' : ''}${tilt.toFixed(1)}°`);
    const r1 = await sharp(Buffer.from(px), { raw: { width: W, height: H, channels: 3 } }).rotate(-tilt, { background: WHITE }).raw().toBuffer({ resolveWithObject: true });
    const r2 = await sharp(Buffer.from(alpha), { raw: { width: W, height: H, channels: 1 } }).rotate(-tilt, { background: { r: 0, g: 0, b: 0 } }).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
    px = toRgb(r1.data, r1.info.width, r1.info.height, r1.info.channels).data;
    alpha = new Uint8Array(r2.data);
    w = r1.info.width; h = r1.info.height;
  }
  pureWhite(px, alpha);
  let out = Buffer.alloc(0);
  for (const q of [92, 86, 80]) {
    // 4:4:4 colour: no coloured / grey fringe at the product's edge on the white
    out = await sharp(Buffer.from(px), { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: q, progressive: true, optimiseCoding: true, chromaSubsampling: '4:4:4' }).toBuffer();
    if (out.length <= 2.6 * 1024 * 1024) break;
  }
  return out;
}

// ---- the picture-recognition AI's description (DINOv2), exactly as client/admin/recognize.ts makes it in a browser:
// the whole picture on a white 224 × 224 square, the first token, scaled to ±127, one byte each, base64.
const E = 224;
const roundHalfEven = (v: number) => { const f = Math.floor(v), d = v - f; return d > 0.5 ? f + 1 : d < 0.5 ? f : f % 2 === 0 ? f : f + 1; };
export async function describe(sess: ort.InferenceSession, data: Buffer): Promise<string> {
  const img = await decode(data, Infinity);
  const k = E / Math.max(img.w, img.h);
  const w = Math.max(1, Math.round(img.w * k)), h = Math.max(1, Math.round(img.h * k));
  const small = await resized(img, w, h, 'lanczos3');
  const ox = Math.floor((E - w) / 2), oy = Math.floor((E - h) / 2);
  const t = new Float32Array(3 * E * E);
  for (let y = 0; y < E; y++) for (let x = 0; x < E; x++) for (let c = 0; c < 3; c++) {
    const inside = x >= ox && x < ox + w && y >= oy && y < oy + h;
    const v = inside ? small.data[((y - oy) * w + (x - ox)) * 3 + c] : 255;
    t[c * E * E + y * E + x] = (v / 255 - MEAN[c]) / SD[c];
  }
  const res = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, E, E]) });
  const v = (res[sess.outputNames[0]].data as Float32Array).subarray(0, 384);
  let mx = 0;
  for (const x of v) mx = Math.max(mx, Math.abs(x));
  mx = mx || 1;
  const b = Uint8Array.from(v, (x) => roundHalfEven(x * (127 / mx)) & 0xff);
  return Buffer.from(b).toString('base64');
}

function mem(): string { return `${Math.round(process.resourceUsage().maxRSS / 1024)} MB`; }
function git(out: string, ...args: string[]) { execFileSync('git', ['-C', out, ...args], { stdio: 'inherit' }); }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Index = Record<string, { ok: boolean; error?: string }>;
async function publish(out: string, index: Index, idxPath: string, msg: string) {
  fs.writeFileSync(idxPath, JSON.stringify(index));
  git(out, 'add', '-A');
  git(out, 'commit', '-qm', msg);
  for (let attempt = 0; attempt < 4; attempt++) {
    try { git(out, 'push', '-q', 'origin', 'HEAD:whiten-results'); return; } catch { await sleep(3000 + attempt * 3000); }
  }
  throw new Error('could not save the results');
}

function args(argv: string[]) {
  const a: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) continue;
    const name = k.slice(2);
    if (name === 'redo') a.redo = true;
    else a[name] = argv[++i];
  }
  return {
    shop: String(a.shop || ''), out: String(a.out || ''), vendor: String(a.vendor || 'public/vendor/birefnet'), dino: String(a.dino || 'public/vendor/dinov2'),
    minutes: Number(a.minutes || 9), hard: Number(a.hard || 44), moreFlag: String(a['more-flag'] || ''), redo: !!a.redo, tryDir: a.try ? String(a.try) : '',
  };
}

async function main(): Promise<number> {
  const A = args(process.argv.slice(2));
  if (!A.out || (!A.shop && !A.tryDir && !A.redo)) { console.error('usage: cloud.ts --shop URL --out DIR [--minutes N] [--hard N] [--more-flag FILE] | --try DIR --out DIR | --redo --out DIR'); return 2; }
  if (A.tryDir) { // test: make every picture in a folder white into --out (no shop, no git)
    const sess = await loadModel(A.vendor);
    fs.mkdirSync(A.out, { recursive: true });
    for (const f of fs.readdirSync(A.tryDir).sort()) {
      for (const bright of [false, true]) {
        const t0 = Date.now();
        try {
          const jpg = await whiten(sess, fs.readFileSync(path.join(A.tryDir, f)), { clean: true, bright, base: true, glare: true, contact: true });
          fs.writeFileSync(path.join(A.out, f.replace(/\.[^.]+$/, '') + (bright ? '-b' : '') + '.jpg'), jpg);
          log(f, bright ? 'bright' : '', `${((Date.now() - t0) / 1000).toFixed(1)}s`);
        } catch (e) { log(f, 'failed:', (e as Error).message); }
      }
    }
    return 0;
  }
  const idxPath = path.join(A.out, 'results', 'index.json');
  if (A.redo) { // clean up the pictures already made again (the newest clean-up rule), in place
    const index = JSON.parse(fs.readFileSync(idxPath, 'utf8')) as Index;
    const sess = await loadModel(A.vendor);
    for (const [tok, v] of Object.entries(index)) {
      const f = path.join(A.out, 'results', tok + '.jpg');
      if (!(v.ok && fs.existsSync(f))) continue;
      try { fs.writeFileSync(f, await whiten(sess, fs.readFileSync(f), { clean: true })); log('redone', tok); } // never brightened twice
      catch (e) { log(`::warning::${tok}: ${(e as Error).message}`); }
    }
    await publish(A.out, index, idxPath, 'whiten: cleaned again');
    return 0;
  }
  fs.mkdirSync(path.join(A.out, 'results'), { recursive: true });
  const index: Index = fs.existsSync(idxPath) ? JSON.parse(fs.readFileSync(idxPath, 'utf8')) : {};
  const embPath = path.join(A.out, 'results', 'emb.json');
  const embs: Record<string, string> = fs.existsSync(embPath) ? JSON.parse(fs.readFileSync(embPath, 'utf8')) : {};
  let sess: ort.InferenceSession | null = null;
  let dino: ort.InferenceSession | null = null;
  let stopAt = Date.now() + A.minutes * 60000;
  const hardAt = Date.now() + A.hard * 60000;
  while (Date.now() < Math.min(stopAt, hardAt)) {
    let got: { jobs?: { id: number; token: string; src: string; opts?: Opts }[]; emb?: { id: number; src: string }[] } = {};
    try { got = JSON.parse((await fetchBytes(A.shop.replace(/\/+$/, '') + '/api/whiten-jobs')).toString('utf8')); }
    catch (e) { log('jobs list failed:', (e as Error).message); }
    const jobs = (got.jobs || []).filter((j) => !(j.token in index));
    const pics = (got.emb || []).filter((p) => !(String(p.id) in embs));
    // the owner's pictures always go first (owner, 2026-11-17); recognition runs only while nothing waits, in small
    // batches, so a picture sent meanwhile is picked up within a minute
    if (pics.length && !jobs.length) {
      dino ||= await loadModel(A.dino);
      const t0 = Date.now();
      let n = 0;
      for (const p of pics.slice(0, 40)) {
        try { embs[String(p.id)] = await describe(dino, await fetchBytes(p.src)); n++; }
        catch (e) { embs[String(p.id)] = ''; log(`pic ${p.id}: ${(e as Error).message}`); } // unreadable: never asked again
      }
      fs.writeFileSync(embPath, JSON.stringify(embs));
      await publish(A.out, index, idxPath, `recognize: ${n} picture(s)`);
      log(`described ${n}/${pics.length} pictures in ${Math.round((Date.now() - t0) / 1000)}s (${mem()})`);
      stopAt = Math.max(stopAt, Date.now() + 4 * 60000);
      continue;
    }
    if (!jobs.length) { await sleep(30000); continue; } // every half minute is quick enough, and light on the shop
    if (!sess) { const t0 = Date.now(); sess = await loadModel(A.vendor); log(`AI ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`); }
    for (const j of jobs) {
      if (Date.now() > hardAt) {
        // stop cleanly before GitHub's limit cuts the run off mid-picture; a fresh run takes over (owner, 2026-11-17)
        log('time is up with pictures still waiting: a fresh run continues');
        if (A.moreFlag) fs.writeFileSync(A.moreFlag, 'more');
        return 0;
      }
      const t0 = Date.now();
      try {
        const jpg = await whiten(sess, await fetchBytes(j.src), j.opts || {});
        fs.writeFileSync(path.join(A.out, 'results', j.token + '.jpg'), jpg);
        index[j.token] = { ok: true };
        log(`job ${j.id}: done in ${((Date.now() - t0) / 1000).toFixed(1)}s (${Math.round(jpg.length / 1024)} KB, ${mem()})`);
      } catch (e) {
        index[j.token] = { ok: false, error: String((e as Error).message).slice(0, 200) };
        log(`::warning::job ${j.id}: failed: ${(e as Error).message}`);
      }
      await publish(A.out, index, idxPath, `whiten: job ${j.id}`); // each picture goes out as soon as it is ready
    }
    stopAt = Math.max(stopAt, Date.now() + 6 * 60000); // more may come: keep watching a little longer
  }
  if (Date.now() >= hardAt && A.moreFlag) fs.writeFileSync(A.moreFlag, 'more');
  return 0;
}

if (require.main === module) main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });
