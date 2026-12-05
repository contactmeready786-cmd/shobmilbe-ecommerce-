// Checks for the whitening worker's clean-up rules (run by .github/workflows/whiten-cloud.yml before any picture):
//   npx tsx tools/whiten/test.ts
import sharp from 'sharp';
import { S, cleanPieces, dropGhosts, dropShadow, tiltOf, pureWhite, isContact, type Img, type MBox } from './cloud';
import * as nd from './nd';

let ok = true;
const check = (name: string, cond: boolean) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); ok &&= cond; };
const M = () => new Float32Array(S * S);
const box = (m: Float32Array, y0: number, y1: number, x0: number, x1: number, v = 1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * S + x] = v; return m; };
const kept = (r: Float32Array, y: number, x: number) => r[y * S + x] > 0.5;

async function main() {
  // 1 capacitor body + two detached legs below
  let m = box(M(), 300, 600, 400, 600); box(m, 620, 950, 440, 450); box(m, 620, 950, 550, 560);
  let r = cleanPieces(m);
  check('legs kept', kept(r, 800, 445) && kept(r, 800, 555));
  // 2 five capacitors incl. corners / bottom
  m = M();
  const five: [number, number][] = [[450, 450], [50, 50], [50, 850], [850, 50], [850, 850]];
  for (const [y, x] of five) box(m, y, y + 120, x, x + 100);
  r = cleanPieces(m);
  check('five items kept', five.every(([y, x]) => kept(r, y + 50, x + 50)));
  // 3 tall thin capacitor alone + tiny far dust
  m = box(M(), 100, 950, 500, 540); box(m, 20, 24, 20, 24);
  r = cleanPieces(m);
  check('thin capacitor kept', kept(r, 500, 520));
  // 4 small logo in a far corner, no text info -> removed (small, far, edge)
  m = box(M(), 300, 700, 300, 700); box(m, 20, 60, 900, 1000);
  r = cleanPieces(m);
  check('corner logo removed', !kept(r, 40, 950) && kept(r, 500, 500));
  // 5 text pieces under product, OCR box covers them
  m = box(M(), 200, 600, 300, 700);
  for (const x of [320, 400, 480]) box(m, 700, 730, x, x + 50);
  r = cleanPieces(m, [[310, 690, 560, 740]] as MBox[]);
  check('text under product removed', !kept(r, 715, 340) && kept(r, 400, 500));
  // 6 big text badge at top-left corner (40% of product), OCR covers it
  m = box(M(), 400, 800, 300, 700); box(m, 20, 200, 20, 300);
  r = cleanPieces(m, [[15, 15, 305, 205]] as MBox[]);
  check('big text badge removed', !kept(r, 100, 100) && kept(r, 600, 500));
  // 7 product label printed on the product itself must stay
  m = box(M(), 300, 700, 300, 700);
  r = cleanPieces(m, [[400, 450, 600, 500]] as MBox[]);
  check('product with print kept', kept(r, 475, 500));
  // 8 safety: if cleaning would remove > 20% -> unchanged
  m = box(M(), 400, 600, 400, 600); box(m, 0, 150, 0, 30); box(m, 870, 1024, 994, 1024);
  r = cleanPieces(m);
  console.log('safety case kept-all:', kept(r, 50, 10)); // for information, as before (two thin edge pieces: they go)

  // 9 (2026-11-29) faint far specks go; a broad soft shadow goes; a thin leg stays
  m = box(M(), 300, 600, 300, 700); box(m, 600, 680, 320, 760, 0.35); box(m, 600, 900, 500, 504, 0.45); box(m, 100, 110, 900, 910, 0.07);
  const px = new Uint8Array(S * S * 3).fill(255);
  const paint = (y0: number, y1: number, x0: number, x1: number, c: number[]) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px.set(c, (y * S + x) * 3); };
  paint(300, 600, 300, 700, [30, 60, 200]); paint(600, 680, 320, 760, [150, 150, 150]); paint(600, 900, 500, 504, [160, 160, 160]);
  const g = dropGhosts(m);
  check('speck removed', g[105 * S + 905] === 0);
  const d = dropShadow(g, { data: px, w: S, h: S } as Img);
  check('shadow removed, leg and product kept', d[640 * S + 700] === 0 && d[800 * S + 502] > 0 && d[450 * S + 500] === 1);

  // 10 a slight lean is found and straightening removes it; a purposeful 30° and a round thing are left alone
  const W = 800;
  const rect = async (deg: number) => {
    const b = Buffer.alloc(W * W);
    for (let y = 300; y < 500; y++) for (let x = 200; x < 600; x++) b[y * W + x] = 255;
    // sharp turns clockwise for a positive angle
    const { data, info } = await sharp(b, { raw: { width: W, height: W, channels: 1 } }).rotate(deg, { background: { r: 0, g: 0, b: 0 } }).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
    return { al: Float32Array.from(data, (v) => v / 255), w: info.width, h: info.height, raw: data };
  };
  const leaning = await rect(-6); // leaning 6° the other way
  const t = tiltOf(leaning.al, leaning.w, leaning.h);
  const fixed = await sharp(leaning.raw, { raw: { width: leaning.w, height: leaning.h, channels: 1 } }).rotate(-t, { background: { r: 0, g: 0, b: 0 } }).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  check(`tilt found (${t.toFixed(2)}°) and straightened`, Math.abs(Math.abs(t) - 6) < 0.6 && tiltOf(Float32Array.from(fixed.data, (v) => v / 255), fixed.info.width, fixed.info.height) === 0);
  const r30 = await rect(30);
  check('purposeful 30° left alone', tiltOf(r30.al, r30.w, r30.h) === 0);
  const round = new Float32Array(W * W);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) if ((x - 400) ** 2 + (y - 400) ** 2 < 200 ** 2) round[y * W + x] = 1;
  check('round thing left alone', tiltOf(round, W, W) === 0);

  // 11 the background is exactly #FFFFFF
  const bg = new Uint8Array(10 * 10 * 3).fill(248);
  pureWhite(bg, new Uint8Array(100));
  check('background exactly #FFFFFF', bg.every((v) => v === 255));

  // 12 contact text is recognised, the product's own printing is not
  check('contact text found', isContact('01648475572') && isContact('XYZSHOPCOM') && isContact('www.abc.com'));
  check('product printing kept', !isContact('LM386') && !isContact('RANGS') && !isContact('OK'));

  // 13 picture math matches scipy's: a 3-step grow is a diamond, an opening drops lines thinner than the square
  const one = new Uint8Array(21 * 21); one[10 * 21 + 10] = 1;
  const dd = nd.dilate(one, 21, 21, 3);
  check('grow = diamond', dd[10 * 21 + 13] === 1 && dd[13 * 21 + 10] === 1 && dd[12 * 21 + 12] === 0 && dd[11 * 21 + 12] === 1);
  const line = new Uint8Array(30 * 30);
  for (let y = 0; y < 30; y++) for (let x = 5; x < 8; x++) line[y * 30 + x] = 1;
  for (let y = 10; y < 20; y++) for (let x = 15; x < 25; x++) line[y * 30 + x] = 1;
  const op = nd.openSquare(line, 30, 30, 5);
  check('opening drops thin lines, keeps broad areas', op[15 * 30 + 6] === 0 && op[15 * 30 + 20] === 1);

  process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
