// Small picture-math helpers for the whitening worker (tools/whiten/cloud.ts): masks are Float32Array / Uint8Array of
// w × h, row by row. Same results as the scipy.ndimage calls the first (Python) version used: pieces are joined by
// their 4 neighbours (up, down, left, right), and n "iterations" of growing reach n steps that way (a diamond).

export type Box = { y0: number; y1: number; x0: number; x1: number }; // y1 / x1 one past the last row / column

/** number every separate piece of `on` 1, 2, 3 … (4-neighbour). Returns the labels and the count. */
export function label(on: Uint8Array, w: number, h: number): { lab: Int32Array; n: number } {
  const lab = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    if (!on[i] || lab[i]) continue;
    n++;
    let top = 0;
    stack[top++] = i;
    lab[i] = n;
    while (top) {
      const k = stack[--top];
      const x = k % w;
      if (x > 0 && on[k - 1] && !lab[k - 1]) { lab[k - 1] = n; stack[top++] = k - 1; }
      if (x < w - 1 && on[k + 1] && !lab[k + 1]) { lab[k + 1] = n; stack[top++] = k + 1; }
      if (k >= w && on[k - w] && !lab[k - w]) { lab[k - w] = n; stack[top++] = k - w; }
      if (k < w * (h - 1) && on[k + w] && !lab[k + w]) { lab[k + w] = n; stack[top++] = k + w; }
    }
  }
  return { lab, n };
}

/** each piece's size (index 0 = piece 1) and the box around it */
export function pieces(lab: Int32Array, n: number, w: number, h: number): { area: Float64Array; boxes: Box[] } {
  const area = new Float64Array(n);
  const boxes: Box[] = Array.from({ length: n }, () => ({ y0: h, y1: 0, x0: w, x1: 0 }));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const l = lab[y * w + x];
    if (!l) continue;
    area[l - 1]++;
    const b = boxes[l - 1];
    if (y < b.y0) b.y0 = y;
    if (y + 1 > b.y1) b.y1 = y + 1;
    if (x < b.x0) b.x0 = x;
    if (x + 1 > b.x1) b.x1 = x + 1;
  }
  return { area, boxes };
}

/** steps (4-neighbour) from every pixel to the nearest `on` one, counted up to `cap` (faster: two sweeps) */
function stepsTo(on: Uint8Array, w: number, h: number, cap: number): Int32Array {
  const big = cap + 1;
  const d = new Int32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = on[i] ? 0 : big;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    let v = d[i];
    if (x > 0 && d[i - 1] + 1 < v) v = d[i - 1] + 1;
    if (y > 0 && d[i - w] + 1 < v) v = d[i - w] + 1;
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    let v = d[i];
    if (x < w - 1 && d[i + 1] + 1 < v) v = d[i + 1] + 1;
    if (y < h - 1 && d[i + w] + 1 < v) v = d[i + w] + 1;
    d[i] = v;
  }
  return d;
}

/** grow `on` by `it` steps (scipy binary_dilation with iterations=it) */
export function dilate(on: Uint8Array, w: number, h: number, it: number): Uint8Array {
  if (it <= 0) return new Uint8Array(on);
  const d = stepsTo(on, w, h, it);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = d[i] <= it ? 1 : 0;
  return out;
}

/** shrink `on` by `it` steps (scipy binary_erosion with iterations=it; outside the picture counts as off) */
export function erode(on: Uint8Array, w: number, h: number, it: number): Uint8Array {
  const off = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) off[i] = on[i] ? 0 : 1;
  // the picture's border counts as "off" just outside it
  const d = stepsTo(off, w, h, it);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const edge = Math.min(x + 1, y + 1, w - x, h - y);
    out[i] = on[i] && d[i] > it && edge > it ? 1 : 0;
  }
  return out;
}

/** a square r × r min (erode) or max (dilate) filter — for openings with a square structure */
function square(on: Uint8Array, w: number, h: number, r: number, max: boolean): Uint8Array {
  const a = Math.floor((r - 1) / 2), b = r - 1 - a; // scipy's centre for an even size
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = max ? 0 : 1;
    for (let k = x - a; k <= x + b; k++) {
      const p = k < 0 || k >= w ? 0 : on[y * w + k];
      if (max ? p : !p) { v = max ? 1 : 0; break; }
    }
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = max ? 0 : 1;
    for (let k = y - a; k <= y + b; k++) {
      const p = k < 0 || k >= h ? 0 : tmp[k * w + x];
      if (max ? p : !p) { v = max ? 1 : 0; break; }
    }
    out[y * w + x] = v;
  }
  return out;
}
/** opening with an r × r square: thin things (narrower than r) go, broad areas stay */
export function openSquare(on: Uint8Array, w: number, h: number, r: number): Uint8Array {
  return square(square(on, w, h, r, false), w, h, r, true);
}
/** closing with the 4-neighbour cross, `it` times (scipy binary_closing iterations=it) */
export function close(on: Uint8Array, w: number, h: number, it: number): Uint8Array {
  return erode(dilate(on, w, h, it), w, h, it);
}

/** where `f(i)` holds, as 0/1 */
export function where(n: number, f: (i: number) => boolean): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = f(i) ? 1 : 0;
  return out;
}

/** a value at the given percentile (0–100) of a list, the way numpy.percentile does it (linear) */
export function percentile(v: Float32Array | number[], p: number): number {
  const s = Float64Array.from(v).sort();
  if (!s.length) return 0;
  const k = (s.length - 1) * (p / 100);
  const lo = Math.floor(k), hi = Math.ceil(k);
  return s[lo] + (s[hi] - s[lo]) * (k - lo);
}

/** a Gaussian blur of one channel (sigma in pixels), edges continued — three box blurs, close to a true Gaussian */
export function blur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0) return new Float32Array(src);
  const n = 3;
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  const sizes = Array.from({ length: n }, (_, i) => (i < m ? wl : wu));
  let a = new Float32Array(src);
  let b = new Float32Array(w * h);
  for (const s of sizes) {
    const r = (s - 1) / 2;
    boxH(a, b, w, h, r);
    boxV(b, a, w, h, r);
  }
  return a;
}
function boxH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let acc = 0;
    for (let x = -r - 1; x < r; x++) acc += src[o + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      acc += src[o + Math.min(w - 1, x + r)] - src[o + Math.max(0, x - r - 1)];
      dst[o + x] = acc * k;
    }
  }
}
function boxV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  const k = 1 / (2 * r + 1);
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r - 1; y < r; y++) acc += src[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      acc += src[Math.min(h - 1, y + r) * w + x] - src[Math.max(0, y - r - 1) * w + x];
      dst[y * w + x] = acc * k;
    }
  }
}

/** the smallest turned rectangle around some points (rotating callipers on their convex hull):
 *  its long … short side lengths and the angle of one side in degrees (y going down, like the picture) */
export function minAreaRect(xs: number[], ys: number[]): { w: number; h: number; angle: number } | null {
  const pts = xs.map((x, i) => [x, ys[i]] as [number, number]).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  if (pts.length < 3) return null;
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  const upper: [number, number][] = [];
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  if (hull.length < 3) return null;
  let best: { w: number; h: number; angle: number; area: number } | null = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const phi = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const c = Math.cos(phi), s = Math.sin(phi);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of hull) {
      const u = p[0] * c + p[1] * s, v = -p[0] * s + p[1] * c;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { w: u1 - u0, h: v1 - v0, angle: (phi * 180) / Math.PI, area };
  }
  return best && { w: best.w, h: best.h, angle: best.angle };
}

/** fill the `hole` pixels from the colours around them, inward (a simple stand-in for OpenCV's inpaint) */
export function inpaint(rgb: Float32Array, w: number, h: number, hole: Uint8Array): Float32Array {
  const out = new Float32Array(rgb);
  const todo = new Uint8Array(hole);
  let left = 0, X0 = w, X1 = 0, Y0 = h, Y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (todo[y * w + x]) { left++; if (x < X0) X0 = x; if (x > X1) X1 = x; if (y < Y0) Y0 = y; if (y > Y1) Y1 = y; }
  let guard = 0;
  while (left > 0 && guard++ < 4000) {
    const next: number[] = [];
    for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) {
      const i = y * w + x;
      if (!todo[i]) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (todo[j]) continue;
        const wt = dx && dy ? 0.7 : 1;
        r += out[j * 3] * wt; g += out[j * 3 + 1] * wt; b += out[j * 3 + 2] * wt; n += wt;
      }
      if (n) { out[i * 3] = r / n; out[i * 3 + 1] = g / n; out[i * 3 + 2] = b / n; next.push(i); }
    }
    if (!next.length) break;
    for (const i of next) todo[i] = 0;
    left -= next.length;
  }
  return out;
}
