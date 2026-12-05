// 📞 Reading the text printed on a picture, for the whitening worker (cloud.ts): a shop's phone number, website or
// a text badge is found and cut out. The same free models the first version used (PaddleOCR PP-OCRv4 through
// RapidOCR 1.4.4, Apache-2.0): one finds where text is, the other reads it. Only what cloud.ts needs is kept —
// a straight box around each piece of text and what it says.
// The models are not kept in this repository: the workflow downloads them (RAPIDOCR_MODELS = their folder).
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ort from 'onnxruntime-node';
import { dilate, label, pieces } from './nd';

export type TextBox = { x0: number; y0: number; x1: number; y1: number; text: string };
type Ocr = { det: ort.InferenceSession; rec: ort.InferenceSession; chars: string[] };

let engine: Promise<Ocr | null> | null = null;

/** the reading model's alphabet, kept inside the .onnx file (metadata "character") — read from its bytes */
function characters(buf: Buffer): string[] {
  let p = 0;
  const varint = () => { let v = 0, m = 1, b; do { b = buf[p++]; v += (b & 0x7f) * m; m *= 128; } while (b & 0x80); return v; };
  const entry = (end: number) => {
    let key = '', value = '';
    while (p < end) {
      const tag = varint(), f = tag >> 3, wt = tag & 7;
      if (wt !== 2) throw new Error('bad metadata');
      const len = varint();
      const s = buf.toString('utf8', p, p + len);
      p += len;
      if (f === 1) key = s; else if (f === 2) value = s;
    }
    return { key, value };
  };
  while (p < buf.length) {
    const tag = varint(), f = tag >> 3, wt = tag & 7;
    if (wt === 0) varint();
    else if (wt === 1) p += 8;
    else if (wt === 5) p += 4;
    else if (wt === 2) {
      const len = varint();
      if (f === 14) { const e = entry(p + len); if (e.key === 'character') return e.value.split('\n'); }
      p += len;
    } else throw new Error('bad model file');
  }
  throw new Error('the reading model has no alphabet');
}

function load(): Promise<Ocr | null> {
  if (!engine) engine = (async () => {
    const dir = process.env.RAPIDOCR_MODELS || path.join(__dirname, 'ocr-models');
    try {
      const opt: ort.InferenceSession.SessionOptions = { executionProviders: ['cpu'], enableCpuMemArena: false, enableMemPattern: false };
      const recBuf = fs.readFileSync(path.join(dir, 'ch_PP-OCRv4_rec_infer.onnx'));
      const det = await ort.InferenceSession.create(fs.readFileSync(path.join(dir, 'ch_PP-OCRv4_det_infer.onnx')), opt);
      const rec = await ort.InferenceSession.create(recBuf, opt);
      // CTC: 0 = "blank", the alphabet, then a space at the end (as RapidOCR does)
      return { det, rec, chars: ['blank', ...characters(recBuf), ' '] };
    } catch (e) {
      console.log('OCR not available:', (e as Error).message); // never stop a picture for this
      return null;
    }
  })();
  return engine;
}

/** a picture as plain pixels: width × height × 3 (red, green, blue), 0–255 */
export type Rgb = { data: Uint8Array | Uint8ClampedArray | Float32Array; w: number; h: number };

/** bilinear resize of RGB pixels (to feed the models) */
function resize(src: Rgb, W: number, H: number, x0 = 0, y0 = 0, cw = src.w, ch = src.h): Float32Array {
  const out = new Float32Array(W * H * 3);
  const sx = cw / W, sy = ch / H;
  for (let y = 0; y < H; y++) {
    const fy = Math.min(ch - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const ya = Math.floor(fy), yb = Math.min(ch - 1, ya + 1), ty = fy - ya;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(cw - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const xa = Math.floor(fx), xb = Math.min(cw - 1, xa + 1), tx = fx - xa;
      for (let c = 0; c < 3; c++) {
        const g = (xx: number, yy: number) => src.data[((y0 + yy) * src.w + x0 + xx) * 3 + c];
        out[(y * W + x) * 3 + c] = (g(xa, ya) * (1 - tx) + g(xb, ya) * tx) * (1 - ty) + (g(xa, yb) * (1 - tx) + g(xb, yb) * tx) * ty;
      }
    }
  }
  return out;
}

/** pixels → the models' input: blue-green-red order (the models were trained on OpenCV pictures), −1 … 1 */
function tensor(px: Float32Array, W: number, H: number, padW = W): ort.Tensor {
  const t = new Float32Array(3 * H * padW);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
    t[c * H * padW + y * padW + x] = (px[(y * W + x) * 3 + (2 - c)] / 255 - 0.5) / 0.5;
  }
  return new ort.Tensor('float32', t, [1, 3, H, padW]);
}

/** where the text is: straight boxes around each piece (RapidOCR's settings: thresh 0.3, box 0.5, unclip 1.6) */
async function detect(o: Ocr, img: Rgb): Promise<{ x0: number; y0: number; x1: number; y1: number }[]> {
  const lim = 736;
  const r = Math.min(img.w, img.h) < lim ? lim / Math.min(img.w, img.h) : 1;
  const W = Math.max(32, Math.round(Math.floor(img.w * r) / 32) * 32), H = Math.max(32, Math.round(Math.floor(img.h * r) / 32) * 32);
  const res = await o.det.run({ [o.det.inputNames[0]]: tensor(resize(img, W, H), W, H) });
  const pred = res[o.det.outputNames[0]].data as Float32Array;
  let bit: Uint8Array = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) bit[i] = pred[i] > 0.3 ? 1 : 0;
  bit = dilate(bit, W, H, 1);
  const { lab, n } = label(bit, W, H);
  const { area, boxes } = pieces(lab, n, W, H);
  const score = new Float64Array(n);
  for (let i = 0; i < W * H; i++) if (lab[i]) score[lab[i] - 1] += pred[i];
  const out: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (let k = 0; k < Math.min(n, 1000); k++) {
    const b = boxes[k];
    const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
    if (Math.min(bw, bh) < 3 || score[k] / area[k] < 0.5) continue;
    const d = (bw * bh * 1.6) / (2 * (bw + bh)); // "unclip": the found text is a little bigger than its core
    const x0 = Math.max(0, Math.round(((b.x0 - d) / W) * img.w)), x1 = Math.min(img.w, Math.round(((b.x1 + d) / W) * img.w));
    const y0 = Math.max(0, Math.round(((b.y0 - d) / H) * img.h)), y1 = Math.min(img.h, Math.round(((b.y1 + d) / H) * img.h));
    if (x1 - x0 > 3 && y1 - y0 > 3) out.push({ x0, y0, x1, y1 });
  }
  return out;
}

/** what one box says, and how sure the model is */
async function read(o: Ocr, img: Rgb, b: { x0: number; y0: number; x1: number; y1: number }): Promise<[string, number]> {
  let cw = b.x1 - b.x0, ch = b.y1 - b.y0;
  let crop: Rgb = { data: resize(img, cw, ch, b.x0, b.y0, cw, ch), w: cw, h: ch };
  if (ch / cw >= 1.5) { // standing text: turned on its side first, as RapidOCR does
    const t = new Float32Array(cw * ch * 3);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) for (let c = 0; c < 3; c++) t[((cw - 1 - x) * ch + y) * 3 + c] = crop.data[(y * cw + x) * 3 + c];
    crop = { data: t, w: ch, h: cw };
    [cw, ch] = [ch, cw];
  }
  const H = 48;
  const ratio = cw / ch;
  const padW = Math.floor(H * Math.max(320 / 48, ratio));
  const W = Math.min(padW, Math.ceil(H * ratio));
  const res = await o.rec.run({ [o.rec.inputNames[0]]: tensor(resize(crop, W, H), W, H, padW) });
  const out = res[o.rec.outputNames[0]];
  const [, T, C] = out.dims as number[];
  const p = out.data as Float32Array;
  let text = '', sum = 0, cnt = 0, prev = -1;
  for (let t = 0; t < T; t++) {
    let bi = 0, bv = -Infinity;
    for (let c = 0; c < C; c++) if (p[t * C + c] > bv) { bv = p[t * C + c]; bi = c; }
    if (bi !== prev && bi !== 0) { text += o.chars[bi] || ''; sum += bv; cnt++; }
    prev = bi;
  }
  return [text, cnt ? sum / cnt : 0];
}

/** every readable piece of text on the picture (picture pixels) — text the model is less than half sure of is left out */
export async function readText(img: Rgb): Promise<TextBox[]> {
  const o = await load();
  if (!o) return [];
  try {
    const out: TextBox[] = [];
    for (const b of await detect(o, img)) {
      const [text, score] = await read(o, img, b);
      if (text && score >= 0.5) out.push({ ...b, text });
    }
    return out;
  } catch (e) {
    console.log('OCR failed:', (e as Error).message);
    return [];
  }
}
