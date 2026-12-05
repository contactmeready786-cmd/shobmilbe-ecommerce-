// সবমিলবে admin — 🔩 the engraved watermark (Admin → Products → Watermark → "পণ্যের গায়ে খোদাই করা").
// Kept in its own file so it can be checked alone (it needs only a canvas).
export type WmCfg = { type: string; text?: string; logo?: number | null; strength: string; size: string; place: string; ver?: string };

// ---------- 🔩 engraved mark (owner, 2026-11-29) ----------
// "shobmilbe.com" laser-engraved / etched ON the product, not floating over the picture:
//   1. find the product on the white background and the way it leans (its long side);
//   2. find its largest FLAT, plain spot — never over the product's own printing, model number, pins or edges
//      (those are "busy": strong light/dark changes) — fully inside the product;
//   3. cut the letters into that spot along the product's angle: the surface's own colour and texture stay, the
//      letters are a little deeper (darker on light plastic / labels, lighter on dark metal like laser on aluminium),
//      with a thin shadow on the upper inner edge and a thin highlight on the lower one, so they look engraved.
// No spot big enough → the soft mark (the old way) is used for that picture. Free: drawn in the admin's browser.
const ENGRAVE_DEPTH: Record<string, number> = { soft: 0.55, normal: 0.8, clear: 1 };
const ENGRAVE_MAX: Record<string, number> = { s: 0.32, m: 0.46, l: 0.62 };
export function drawEngraved(img: HTMLImageElement, cfg: WmCfg, logo: HTMLImageElement | null): HTMLCanvasElement | null {
  const W = img.naturalWidth || img.width;
  const H = img.naturalHeight || img.height;
  if (!W || !H) return null;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.drawImage(img, 0, 0, W, H);
  // ---- 1) a small copy to study: where the product is and how it leans
  const sc = Math.min(1, 260 / Math.max(W, H));
  const sw = Math.max(1, Math.round(W * sc));
  const sh = Math.max(1, Math.round(H * sc));
  const small = document.createElement('canvas');
  small.width = sw; small.height = sh;
  const sx = small.getContext('2d', { willReadFrequently: true })!;
  sx.drawImage(c, 0, 0, sw, sh);
  const sd = sx.getImageData(0, 0, sw, sh).data;
  const bg = [0, 0, 0];
  for (const k of [0, sw - 1, sw * (sh - 1), sw * sh - 1]) { bg[0] += sd[k * 4] / 4; bg[1] += sd[k * 4 + 1] / 4; bg[2] += sd[k * 4 + 2] / 4; }
  const isProd = (d: Uint8ClampedArray, k: number) => Math.abs(d[k] - bg[0]) + Math.abs(d[k + 1] - bg[1]) + Math.abs(d[k + 2] - bg[2]) > 54;
  let n = 0, mx = 0, my = 0;
  for (let yy = 0; yy < sh; yy++) for (let xx = 0; xx < sw; xx++) if (isProd(sd, (yy * sw + xx) * 4)) { n++; mx += xx; my += yy; }
  if (n < sw * sh * 0.03) return null;
  mx /= n; my /= n;
  let m20 = 0, m02 = 0, m11 = 0;
  for (let yy = 0; yy < sh; yy++) for (let xx = 0; xx < sw; xx++) if (isProd(sd, (yy * sw + xx) * 4)) { const dx = xx - mx, dy = yy - my; m20 += dx * dx; m02 += dy * dy; m11 += dx * dy; }
  const tr = m20 + m02, det = m20 * m02 - m11 * m11;
  const l1 = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det)), l2 = tr / 2 - Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  let th = 0.5 * Math.atan2(2 * m11, m20 - m02); // the long side's angle
  if (l1 < l2 * 1.25) th = 0; // squarish: no clear long side, letters stay level
  if (th > Math.PI / 4) th -= Math.PI / 2; else if (th < -Math.PI / 4) th += Math.PI / 2; // never sideways letters
  if (Math.abs(th) < 0.6 * Math.PI / 180) th = 0;
  // ---- 2) the product turned level, to find the flat spot along its own lines
  const D = Math.ceil(Math.hypot(sw, sh)) + 2;
  const rc = document.createElement('canvas');
  rc.width = D; rc.height = D;
  const rx = rc.getContext('2d', { willReadFrequently: true })!;
  rx.fillStyle = `rgb(${bg[0] | 0},${bg[1] | 0},${bg[2] | 0})`; rx.fillRect(0, 0, D, D);
  rx.translate(D / 2, D / 2); rx.rotate(-th); rx.drawImage(small, -sw / 2, -sh / 2);
  const rd = rx.getImageData(0, 0, D, D).data;
  const N = D * D;
  const lum = new Float32Array(N), prod = new Uint8Array(N);
  for (let i = 0; i < N; i++) { const k = i * 4; lum[i] = rd[k] * 0.299 + rd[k + 1] * 0.587 + rd[k + 2] * 0.114; prod[i] = isProd(rd, k) ? 1 : 0; }
  // busy = printing, edges, holes, pins: strong light/dark change (grown a little so letters keep a gap from them)
  const busy0 = new Uint8Array(N);
  for (let yy = 1; yy < D - 1; yy++) for (let xx = 1; xx < D - 1; xx++) {
    const i = yy * D + xx;
    if (Math.abs(lum[i + 1] - lum[i - 1]) + Math.abs(lum[i + D] - lum[i - D]) > 26) busy0[i] = 1;
  }
  const grow = (src: Uint8Array, r: number, want: number) => { // want 1: grow the 1s; want 0: grow the 0s (shrink)
    let a = src;
    for (let t = 0; t < r; t++) {
      const b = new Uint8Array(a);
      for (let yy = 1; yy < D - 1; yy++) for (let xx = 1; xx < D - 1; xx++) {
        const i = yy * D + xx;
        if (a[i] !== want && (a[i - 1] === want || a[i + 1] === want || a[i - D] === want || a[i + D] === want)) b[i] = want;
      }
      a = b;
    }
    return a;
  };
  const busy = grow(busy0, 2, 1);
  const inside = grow(prod, 3, 0); // the letters stay off the product's outline
  const ok = new Uint8Array(N);
  for (let i = 0; i < N; i++) ok[i] = inside[i] && !busy[i] ? 1 : 0;
  const integ = (a: Uint8Array) => { const s = new Int32Array((D + 1) * (D + 1)); for (let yy = 0; yy < D; yy++) { let run = 0; for (let xx = 0; xx < D; xx++) { run += a[yy * D + xx]; s[(yy + 1) * (D + 1) + xx + 1] = s[yy * (D + 1) + xx + 1] + run; } } return s; };
  const OK = integ(ok), IN = integ(inside);
  const sum = (s: Int32Array, x0: number, y0: number, x1: number, y1: number) => s[y1 * (D + 1) + x1] - s[y0 * (D + 1) + x1] - s[y1 * (D + 1) + x0] + s[y0 * (D + 1) + x0];
  let bx0 = D, by0 = D, bx1 = 0, by1 = 0;
  for (let yy = 0; yy < D; yy++) for (let xx = 0; xx < D; xx++) if (prod[yy * D + xx]) { if (xx < bx0) bx0 = xx; if (xx > bx1) bx1 = xx; if (yy < by0) by0 = yy; if (yy > by1) by1 = yy; }
  if (bx1 <= bx0 || by1 <= by0) return null;
  // ---- the mark's own shape (width : height)
  const useLogo = cfg.type === 'logo' && !!logo;
  const text = String(cfg.text || '').trim() || 'shobmilbe.com';
  const font = (px: number) => `700 ${px}px "Inter", "Segoe UI", "Noto Sans Bengali", system-ui, sans-serif`;
  let aspect: number;
  if (useLogo && logo) aspect = (logo.naturalWidth || logo.width) / Math.max(1, logo.naturalHeight || logo.height);
  else { const t = document.createElement('canvas').getContext('2d')!; t.font = font(100); aspect = (t.measureText(text).width + 12) / 112; }
  const minH = Math.max(3, 13 * sc); // never letters smaller than ~13 px on the real picture (unreadable, looks like dirt)
  const pw = bx1 - bx0;
  let best: { cx: number; cy: number; w: number } | null = null;
  for (let f = ENGRAVE_MAX[cfg.size] || 0.46; f >= 0.14 && !best; f -= 0.04) {
    const w = Math.round(pw * f);
    const hgt = Math.round(w / aspect);
    if (hgt < minH) break;
    const step = Math.max(1, Math.round(hgt / 3));
    const area = w * hgt;
    let score = -Infinity;
    for (let yy = by0; yy + hgt <= by1; yy += step) for (let xx = bx0; xx + w <= bx1; xx += step) {
      if (sum(IN, xx, yy, xx + w, yy + hgt) < area) continue;
      if (sum(OK, xx, yy, xx + w, yy + hgt) < area * 0.97) continue;
      // the most natural place: across the middle, a little below the centre
      const cxx = xx + w / 2, cyy = yy + hgt / 2;
      const sc2 = -Math.abs(cxx - (bx0 + bx1) / 2) / pw - Math.abs(cyy - (by0 + (by1 - by0) * 0.58)) / (by1 - by0);
      if (sc2 > score) { score = sc2; best = { cx: cxx, cy: cyy, w }; }
    }
  }
  if (!best) return null;
  // back to the real picture's pixels
  const dx = best.cx - D / 2, dy = best.cy - D / 2;
  const cxF = (sw / 2 + dx * Math.cos(th) - dy * Math.sin(th)) / sc;
  const cyF = (sh / 2 + dx * Math.sin(th) + dy * Math.cos(th)) / sc;
  const wF = (best.w / sc) * 0.9; // a little room on both sides
  const hF = wF / aspect;
  // ---- 3) the letters' cut: coverage drawn along the product's angle
  const cov = document.createElement('canvas');
  cov.width = W; cov.height = H;
  const cx = cov.getContext('2d', { willReadFrequently: true })!;
  cx.translate(cxF, cyF); cx.rotate(th);
  if (useLogo && logo) cx.drawImage(logo, -wF / 2, -hF / 2, wF, hF);
  else {
    const fs = hF / 1.12;
    cx.font = font(fs); cx.fillStyle = '#fff'; cx.textAlign = 'center'; cx.textBaseline = 'middle';
    const tw = cx.measureText(text).width;
    const k = Math.min(1, (wF - 6) / Math.max(1, tw));
    cx.font = font(fs * k);
    cx.fillText(text, 0, 0);
  }
  cx.setTransform(1, 0, 0, 1, 0, 0);
  const R = Math.ceil(Math.hypot(wF, hF) / 2) + 4;
  const ox = Math.max(0, Math.floor(cxF - R)), oy = Math.max(0, Math.floor(cyF - R));
  const rw = Math.min(W - ox, 2 * R), rh = Math.min(H - oy, 2 * R);
  if (rw < 4 || rh < 4) return null;
  const cd = cx.getImageData(ox, oy, rw, rh).data;
  // a logo on a plain background: only its darker drawing is cut
  const opaque = useLogo && cd.length > 0 && (() => { let full = 0, tot = 0; for (let i = 3; i < cd.length; i += 4) if (cd[i] > 0) { tot++; if (cd[i] > 250) full++; } return tot > 0 && full / tot > 0.95; })();
  const cv = new Float32Array(rw * rh);
  for (let i = 0; i < rw * rh; i++) {
    const k = i * 4;
    cv[i] = opaque ? (cd[k + 3] / 255) * (1 - (cd[k] * 0.3 + cd[k + 1] * 0.59 + cd[k + 2] * 0.11) / 255) : cd[k + 3] / 255;
  }
  const area = x.getImageData(ox, oy, rw, rh);
  const p = area.data;
  const depth = ENGRAVE_DEPTH[cfg.strength] || 0.8;
  const e = Math.max(1, Math.round(hF / 26)); // bevel width grows with the letters
  // light from the top-left, turned with the product
  const lx = Math.round(-Math.cos(th) * e + Math.sin(th) * e), ly = Math.round(-Math.sin(th) * e - Math.cos(th) * e);
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= rw || j >= rh ? 0 : cv[j * rw + i]);
  for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) {
    const v = cv[j * rw + i];
    if (v <= 0.02) continue; // only inside the letters: the product around them is never touched
    const bevel = at(i - lx, j - ly) - at(i + lx, j + ly); // >0: the upper inner wall (in shadow); <0: the lower one (lit)
    const k = (j * rw + i) * 4;
    const r = p[k], g = p[k + 1], b = p[k + 2];
    const L = r * 0.299 + g * 0.587 + b * 0.114;
    let nr = r, ng = g, nb = b;
    if (L > 115) { // light plastic, label, paint: the groove is darker (the surface's colour and grain stay)
      const f = 1 - v * depth * 0.42;
      nr *= f; ng *= f; nb *= f;
    } else { // dark metal / black plastic: laser-etched, a lighter frosted grey
      const f = v * depth * 0.38;
      nr += (175 - nr) * f; ng += (175 - ng) * f; nb += (178 - nb) * f;
    }
    const s = bevel * depth;
    if (s > 0) { const f = 1 - s * 0.35; nr *= f; ng *= f; nb *= f; }
    else if (s < 0) { const f = -s * 0.3; nr += (255 - nr) * f; ng += (255 - ng) * f; nb += (255 - nb) * f; }
    p[k] = nr; p[k + 1] = ng; p[k + 2] = nb;
  }
  x.putImageData(area, ox, oy);
  return c;
}

