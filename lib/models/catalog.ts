// Categories, products, bundles, images (media) and stock movements.

// ---------------------------------------------------------------- media
// sha = exact file fingerprint; phash / phash_m = picture fingerprint (and its mirror image)
// made in the browser, so a resized or re-saved copy of the same photo is still recognised.
import { neutralRef, pathKey } from '../services/srcref';
import { q, one, tx, uniqueSlug } from '../db';
import { memo } from '../cache';
import { slugify, int, str, youtubeId, amount, shopPrice, priceProblem, packSizes, weightGrams } from '../util';
import * as imagekit from '../services/imagekit';
import * as $crypto from 'node:crypto';
import type { Param, Tx } from '../pg';
import type { Body, Settings } from '../types';
import type { ActivityLogRow, BrandsRow, BundleItemsRow, CategoriesRow, MediaRow, ProductsRow, StockMovementsRow } from '../data/rows';
import { bnTitle, bnTitleSmart, leftover, fullBangla } from '../services/bntitle';

type Id = number | string | null | undefined;
/** A category row plus what categoryTree() adds. */
/** a category with the number of its own active products */
export type Category = CategoriesRow & { product_count: number };
/** a category in the tree: its sub-categories, how deep it is, the way from the top, and its products with all below it */
export type CategoryNode = Category & { children: CategoryNode[]; depth?: number; path?: CategoryNode[]; total_count?: number };
/** Product list filters (shop and admin). */
export type ProductFilter = {
  hideOut?: boolean; mixSeed?: string; category?: string | null; categoryId?: Id; brandId?: Id; brandIds?: unknown[] | null; damaged?: boolean; supplierId?: Id; q?: string;
  featured?: boolean; sold?: boolean; includeInactive?: boolean; type?: string; lowStock?: boolean; offer?: boolean; maxPrice?: unknown; minPrice?: unknown;
  status?: string; need?: string; outStock?: boolean; inStock?: boolean; stockMode?: 'count' | 'supplier' | null; isNew?: boolean; newDays?: unknown; items?: boolean; ids?: unknown[] | null;
  specs?: Record<string, unknown[]> | null; sort?: string; limit?: number; offset?: number; public?: boolean;
};
export type StockPart = { product_id: number; qty: number };
const HASH_RE = /^[0-9a-f]{64}$/; // 256-bit picture fingerprint
function cleanHash(h: unknown): string | null { const v = String(h ?? '').toLowerCase(); return HASH_RE.test(v) ? v : (v === '' && h !== undefined && h !== null ? '' : null); }
// The picture itself goes to ImageKit (when set up); the database keeps its address and fingerprints.
// keepPrivate: profile / face photos never leave the database.
type NewMedia = { mime: string; data: Buffer; thumb?: Buffer | null; width?: number | null; height?: number | null; ownerType?: string | null; ownerId?: number | null; phash?: unknown; phashM?: unknown; keepPrivate?: boolean };
async function saveMedia({ mime, data, thumb, width, height, ownerType = null, ownerId = null, phash, phashM, keepPrivate = false }: NewMedia): Promise<number> {
  const sha = $crypto.createHash('sha256').update(data).digest('hex');
  let ik: { url: string; fileId: string } | null = null;
  if (!keepPrivate && ownerType !== 'staff' && imagekit.configured()) {
    try { ik = await imagekit.upload(data, mime, sha.slice(0, 16)); } catch (e) { console.error('ImageKit upload failed, kept in database:', (e as Error).message); }
  }
  const row = await one<{ id: number }>(
    `INSERT INTO media(mime, data, thumb, width, height, owner_type, owner_id, sha, phash, phash_m, ik_url, ik_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [mime, ik ? null : data, ik ? null : (thumb || null), width || null, height || null, ownerType, ownerId, sha, cleanHash(phash), cleanHash(phashM), ik ? ik.url : null, ik ? ik.fileId : null]);
  return row!.id;
}
// A picture that has to stay private (staff photo): bring it back from ImageKit into the database.
async function keepPrivate(id?: Id): Promise<void> {
  const m = await one<Pick<MediaRow, 'ik_url' | 'ik_id'>>('SELECT ik_url, ik_id FROM media WHERE id=$1', [int(id)]);
  if (!m || !m.ik_url) return;
  const r = await fetch(m.ik_url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('picture could not be read back');
  await q('UPDATE media SET data=$1, ik_url=NULL, ik_id=NULL WHERE id=$2', [Buffer.from(await r.arrayBuffer()), int(id)]);
  await q('INSERT INTO ik_trash(file_id) VALUES($1) ON CONFLICT DO NOTHING', [m.ik_id]);
}
// Older pictures get their fingerprint later, from the admin's browser.
async function mediaWithoutHash(limit = 40): Promise<Pick<MediaRow, 'id'>[]> {
  return q<Pick<MediaRow, 'id'>>(`SELECT id FROM media WHERE owner_type='product' AND phash IS NULL ORDER BY id DESC LIMIT $1`, [limit]);
}
async function setMediaHash(id: unknown, phash: unknown, phashM: unknown): Promise<void> {
  const h = cleanHash(phash);
  if (h === null) return;
  await q('UPDATE media SET phash=$1, phash_m=$2 WHERE id=$3 AND phash IS NULL', [h, h ? cleanHash(phashM) : '', int(id)]);
}
// ---------------------------------------------------------------- watermark copies
// Product pictures whose marked copy is missing or was made with older watermark settings.
async function mediaNeedingWatermark(ver: string, limit = 6): Promise<Pick<MediaRow, 'id'>[]> {
  return q<Pick<MediaRow, 'id'>>(`SELECT id FROM media WHERE owner_type='product' AND wm_ver IS DISTINCT FROM $1 ORDER BY id DESC LIMIT $2`, [ver, limit]);
}
async function watermarkProgress(ver: string): Promise<{ total: number; done: number } | null> {
  return one<{ total: number; done: number }>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE wm_ver = $1)::int AS done FROM media WHERE owner_type='product'`, [ver]);
}
async function setWatermark(id: Id, ver: string, data: Buffer | null): Promise<void> {
  if (data && imagekit.configured()) {
    try {
      const w = await imagekit.upload(data, 'image/jpeg', `m${int(id)}-wm`, 'wm');
      await q('UPDATE media SET wm=NULL, wm_url=$1, wm_ik_id=$2, wm_ver=$3 WHERE id=$4 AND owner_type=$5', [w.url, w.fileId, ver, int(id), 'product']);
      return;
    } catch (e) { console.error('ImageKit watermark upload failed, kept in database:', (e as Error).message); }
  }
  await q('UPDATE media SET wm=$1, wm_url=NULL, wm_ik_id=NULL, wm_ver=$2 WHERE id=$3 AND owner_type=$4', [data, ver, int(id), 'product']);
}
// The marked copy when it matches the current settings (null → show the normal picture).
async function getWatermarked(id: Id, ver: string): Promise<Pick<MediaRow, 'mime' | 'wm' | 'wm_url' | 'data' | 'ik_url'> | null> {
  return one<Pick<MediaRow, 'mime' | 'wm' | 'wm_url' | 'data' | 'ik_url'>>(`SELECT mime, CASE WHEN wm IS NOT NULL AND wm_ver = $2 THEN wm END AS wm, CASE WHEN wm_url IS NOT NULL AND wm_ver = $2 THEN wm_url END AS wm_url, data, ik_url FROM media WHERE id=$1
    AND (owner_type IS NULL OR owner_type NOT IN ('staff', 'trash:staff', 'return', 'complaint', 'review_wait', 'supplier'))`, [id, ver]);
}
async function getMedia(id?: Id, wantThumb?: boolean): Promise<Pick<MediaRow, 'mime' | 'data' | 'ik_url'> | null> {
  // staff profile pictures are private: only the admin sees them (/admin/avatar/<staff id>)
  return one<Pick<MediaRow, 'mime' | 'data' | 'ik_url'>>(`SELECT mime, ${wantThumb ? 'coalesce(thumb, data)' : 'data'} AS data, ik_url FROM media WHERE id=$1
    AND (owner_type IS NULL OR owner_type NOT IN ('staff', 'trash:staff', 'return', 'complaint', 'review_wait', 'supplier'))`, [id]);
}
/** 🇧🇩 Products still without a Bangla name get one (a safety net beside the migration's data step; at most `limit`). */
const bnTried = new Set<number>();
// ⚡ names the word list can't make Bangla stay empty: remember them, so they aren't worked through again every few minutes
const bnNone = new Set<number>();
async function fillBnNames(limit = 500): Promise<number> {
  const rows = await q<{ id: number; name: string }>(`SELECT id, name FROM products WHERE name_bn='' AND name_bn_auto AND NOT (id = ANY($2::int[])) LIMIT $1`, [limit, [...bnNone].slice(-20000)]);
  const part = rows.map((r) => ({ id: r.id, bn: bnTitle(r.name) })).filter((r) => r.bn || (bnNone.add(r.id), false));
  // names the word list left partly in English: Google's help, a few each time (bnTitleSmart)
  const half = (await q<{ id: number; name: string; name_bn: string }>(`SELECT id, name, name_bn FROM products WHERE name_bn_auto AND name_bn ~ '[A-Za-z]{3,}' ORDER BY id DESC LIMIT 300`))
    .filter((r) => !bnTried.has(r.id) && leftover(r.name_bn).length).slice(0, 25);
  for (const r of half) {
    bnTried.add(r.id);
    const bn = await bnTitleSmart(r.name).catch(() => '');
    if (bn && bn !== r.name_bn) part.push({ id: r.id, bn });
  }
  if (part.length) await q(`UPDATE products p SET name_bn=x.bn FROM jsonb_to_recordset($1::jsonb) AS x(id int, bn text) WHERE p.id=x.id AND p.name_bn_auto`, [JSON.stringify(part)]);
  return part.length;
}
/** 🇧🇩 owner, 2026-11-14: every saved Bangla name fully in Bangla — no English letters or digits (fullBangla), the
 *  owner's own names too. A few hundred at a time, until none is left; new names are made that way already. */
/** 🇧🇩 owner, 2026-11-14: the automatic Bangla names are made again from the English name with today's rules (so a
 *  size inside a model code or "I2C" is never read wrongly), a few dozen each time; ends by itself when all are done. */
async function remakeBnNames(per = 40): Promise<number> {
  const cur = await one<{ value: string }>("SELECT value FROM settings WHERE key='bn_remake2_cursor'");
  if (cur && cur.value === 'done') return 0;
  const from = Number(cur ? cur.value : 0) || 0;
  // every product (owner, 2026-11-14) — names copied in with other shops weren't marked automatic; the old name is kept
  // in seo_auto_log ('name_bn') so it can be brought back
  const rows = await q<{ id: number; name: string; name_bn: string }>(`SELECT id, name, name_bn FROM products WHERE parent_id IS NULL AND id > $1 ORDER BY id LIMIT $2`, [from, per]);
  const part: { id: number; bn: string }[] = [];
  for (const r of rows) {
    const bn = await bnTitleSmart(r.name).catch(() => bnTitle(r.name));
    if (bn && !/[A-Za-z0-9]/.test(bn)) part.push({ id: r.id, bn });
  }
  const changed = part.filter((x) => rows.find((r) => r.id === x.id)?.name_bn !== x.bn);
  if (changed.length) {
    await q(`INSERT INTO seo_auto_log(product_id, field, old_value, new_value) SELECT x.id, 'name_bn', p.name_bn, x.bn
      FROM jsonb_to_recordset($1::jsonb) AS x(id int, bn text) JOIN products p ON p.id=x.id`, [JSON.stringify(changed)]);
    await q(`UPDATE products p SET name_bn=x.bn FROM jsonb_to_recordset($1::jsonb) AS x(id int, bn text) WHERE p.id=x.id`, [JSON.stringify(changed)]);
  }
  const next = rows.length < per ? 'done' : String(rows[rows.length - 1].id);
  await q(`INSERT INTO settings(key, value) VALUES('bn_remake2_cursor', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [next]);
  return changed.length;
}
async function fullBnNames(limit = 3000): Promise<number> {
  // (owner, 2026-11-14: straight away for every name — the saved names were already translated by the word list and
  // Google when they were made; whatever English is left is written in Bangla letters now)
  // (2026-12-05) runs every 5 minutes: names that stay as they are (a model number the word list keeps) were read and
  // re-worked each time — now nothing is read again until a product's name actually changes
  const sig = await one<{ n: number; h: string }>(`SELECT count(*)::int AS n, coalesce(sum(hashtext(id::text || ':' || name_bn)::bigint), 0)::text AS h FROM products WHERE name_bn ~ '[A-Za-z0-9]'`);
  const key = `${sig?.n}|${sig?.h}`;
  const g = globalThis as unknown as { __smBnDone?: string };
  if (g.__smBnDone === key) return 0;
  const rows = await q<{ id: number; name_bn: string }>(`SELECT id, name_bn FROM products WHERE name_bn ~ '[A-Za-z0-9]' ORDER BY id LIMIT $1`, [limit]);
  const part = rows.map((r) => ({ id: r.id, bn: fullBangla(r.name_bn) })).filter((r, i) => r.bn !== rows[i].name_bn);
  if (part.length) await q(`UPDATE products p SET name_bn=x.bn FROM jsonb_to_recordset($1::jsonb) AS x(id int, bn text) WHERE p.id=x.id`, [JSON.stringify(part)]);
  else if (rows.length < limit) g.__smBnDone = key;
  return part.length;
}
/** ⚡ The product page's big picture as the address /media/<id>/w (or /media/<id>) would send the browser to — the
 *  ImageKit file itself — or null when the picture is kept in the database (then the page links /media/… as before). */
async function directPictureUrl(id: Id, settings: Settings): Promise<string | null> {
  const ver = settings.wm_on === '1' ? String(settings.wm_ver || '') : '';
  // (the same choice as lib/api/files.ts mediaWatermarked / media, without reading the picture itself)
  const m = await one<{ ik_url: string | null; wm_url: string | null; has_wm: boolean }>(`SELECT ik_url, CASE WHEN wm_ver = $2 THEN wm_url END AS wm_url,
      (wm IS NOT NULL AND wm_ver = $2) AS has_wm FROM media WHERE id=$1
      AND (owner_type IS NULL OR owner_type NOT IN ('staff', 'trash:staff', 'return', 'complaint', 'review_wait', 'supplier'))`, [int(id), ver]);
  if (!m) return null;
  if (ver && m.wm_url) return m.wm_url;
  if (!(ver && m.has_wm) && m.ik_url) return m.ik_url;
  return null;
}
// Give media rows to an owner in the given order; that owner's other media are removed.
async function attachMedia(t: Tx, ids: unknown[], ownerType: string, ownerId: number): Promise<number[]> {
  const clean = ids.map((x) => int(x)).filter((x) => x > 0);
  await t.query(`DELETE FROM media WHERE owner_type=$1 AND owner_id=$2 AND NOT (id = ANY($3::int[]))`, [ownerType, ownerId, clean]);
  for (const [i, id] of clean.entries()) {
    // (a product form opened before a picture was made white still lists the original: it comes back — the form wins)
    await t.query(`UPDATE media SET owner_type=$1, owner_id=$2, sort=$3 WHERE id=$4 AND (owner_type IS NULL OR (owner_id=$2 AND (owner_type=$1 OR ($1='product' AND owner_type='wb_orig'))))`,
      [ownerType, ownerId, i, id]);
  }
  return clean;
}
// Claim a single uploaded image for a setting/banner etc. (no owner deletion logic).
async function claimMedia(id: Id, ownerType: string, ownerId: number = 0): Promise<number | null> {
  if (!int(id)) return null;
  await q(`UPDATE media SET owner_type=$1, owner_id=$2 WHERE id=$3 AND owner_type IS NULL`, [ownerType, ownerId, int(id)]);
  return int(id);
}
async function cleanupMedia(): Promise<void> {
  await q(`DELETE FROM media WHERE owner_type IS NULL AND created_at < now() - interval '1 day'`);
}

// ---------------------------------------------------------------- categories
// Every category (flat, in display order). product_count = this category's own products;
// total_count (added by categoryTree) = its own + all its sub-categories'.
function listCategories({ includeInactive = true }: { includeInactive?: boolean } = {}): Promise<Category[]> {
  return memo(`categories:${includeInactive}`, () => loadCategories(includeInactive));
}
async function loadCategories(includeInactive: boolean): Promise<Category[]> {
  const rows = await q<Category>(`SELECT c.*, (SELECT count(*)::int FROM products p WHERE p.category_id=c.id AND p.active AND p.parent_id IS NULL) AS product_count
            FROM categories c ${includeInactive ? '' : 'WHERE coalesce(c.active, true)'} ORDER BY sort, id`);
  // a sub-category whose main category is hidden is hidden too
  if (!includeInactive) {
    const ids = new Set(rows.map((r) => r.id));
    type Link = { id: number; parent_id: number | null; active: boolean };
    const all = await q<Link>('SELECT id, parent_id, coalesce(active,true) AS active FROM categories');
    const byId = new Map(all.map((r) => [r.id, r]));
    const visible = (c: Link | undefined) => { let x: Link | null | undefined = c; for (let i = 0; x && i < 20; i++) { if (!x.active) return false; x = x.parent_id ? byId.get(x.parent_id) : null; } return true; };
    return rows.filter((r) => visible(byId.get(r.id)) && (!r.parent_id || ids.has(r.parent_id)));
  }
  return rows;
}
// Flat list → tree. Each node gets: children[], depth, path (main → … → this), total_count.
function categoryTree(list: Category[]): { roots: CategoryNode[]; byId: Map<number, CategoryNode> } {
  const byId = new Map<number, CategoryNode>(list.map((c) => [c.id, { ...c, children: [] }]));
  const roots: CategoryNode[] = [];
  for (const c of byId.values()) {
    const parent = c.parent_id && byId.get(c.parent_id);
    if (parent && parent !== c) parent.children.push(c); else roots.push(c);
  }
  const seen = new Set<number>();
  const walk = (nodes: CategoryNode[], depth: number, path: CategoryNode[]): number => {
    let sum = 0;
    for (const n of nodes) {
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      n.depth = depth; n.path = [...path, n];
      const total = (n.product_count || 0) + walk(n.children, depth + 1, n.path);
      n.total_count = total;
      sum += total;
    }
    return sum;
  };
  walk(roots, 0, []);
  return { roots, byId };
}
// Tree as a flat list in menu order (for selects): [{…, depth}]
function categoryOptions(list: Category[]): CategoryNode[] {
  const { roots } = categoryTree(list);
  const out: CategoryNode[] = [];
  const walk = (nodes: CategoryNode[]): void => nodes.forEach((n) => { out.push(n); walk(n.children); });
  walk(roots);
  return out;
}
// ids of a category and everything inside it
async function categorySubtree(id?: Id): Promise<number[]> {
  return (await q<{ id: number }>(`WITH RECURSIVE t AS (SELECT id FROM categories WHERE id=$1
    UNION SELECT c.id FROM categories c JOIN t ON c.parent_id=t.id) SELECT id FROM t`, [int(id)])).map((r) => r.id);
}
type CategoryInput = { id?: number | null; name: unknown; icon?: unknown; sort?: unknown; active?: boolean; imageId?: unknown; parentId?: unknown; seo?: { title?: unknown; description?: unknown; text?: unknown; bannerId?: unknown; noindex?: boolean }; sizeChart?: unknown; noFreeDelivery?: boolean };
async function saveCategory({ id, name, icon, sort, active, imageId, parentId, seo, sizeChart, noFreeDelivery }: CategoryInput): Promise<number> {
  const vals = [str(name, 60), str(icon, 8) || '📦', int(sort), active !== false, int(imageId) || null];
  // SEO title / description, the text shown above the products, and a wide banner picture (Admin → ক্যাটাগরি → SEO ও ব্যানার)
  const saveSeo = async (cid: number) => {
    if (sizeChart !== undefined) await q('UPDATE categories SET size_chart=$1 WHERE id=$2', [str(sizeChart, 3000), cid]);
    if (noFreeDelivery !== undefined) await q('UPDATE categories SET no_free_delivery=$1 WHERE id=$2', [!!noFreeDelivery, cid]);
    if (!seo) return;
    await q('UPDATE categories SET seo_title=$1, seo_description=$2, description=$3, banner_id=$4, noindex=$5 WHERE id=$6',
      [str(seo.title, 120), str(seo.description, 300), str(seo.text, 3000), int(seo.bannerId) || null, !!seo.noindex, cid]);
  };
  let parent: number | null | undefined = parentId === undefined ? undefined : (int(parentId) || null);
  if (id && parent) {
    // a category can't go inside itself or inside one of its own sub-categories
    const inside = await categorySubtree(id);
    if (inside.includes(parent)) parent = undefined;
  }
  if (id) {
    await q('UPDATE categories SET name=$1, icon=$2, sort=$3, active=$4, image_id=coalesce($5, image_id) WHERE id=$6', [...vals, id]);
    if (parent !== undefined) await q('UPDATE categories SET parent_id=$1 WHERE id=$2', [parent, id]);
    await saveSeo(id);
    return id;
  }
  const slug = await uniqueSlug('categories', slugify(name));
  const nid = (await one<{ id: number }>('INSERT INTO categories(name,icon,sort,active,image_id,slug,parent_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id', [...vals, slug, parent || null]))!.id;
  await saveSeo(nid);
  return nid;
}
// Deleting a category: its sub-categories move up one level, its products become uncategorised.
async function deleteCategory(id: number): Promise<void> {
  await tx(async (t) => {
    await t.query('UPDATE categories SET parent_id=(SELECT parent_id FROM categories WHERE id=$1) WHERE parent_id=$1', [id]);
    await t.query('DELETE FROM categories WHERE id=$1', [id]);
  });
}

// ---------------------------------------------------------------- products
const STOCK_EXPR = `CASE WHEN p.variant_count > 0 THEN
  coalesce((SELECT sum(greatest(v.stock, 0)) FROM products v WHERE v.parent_id=p.id AND v.active), 0)::int
  WHEN p.product_type='bundle' THEN
  coalesce((SELECT min(c2.stock / greatest(bi.qty,1)) FROM bundle_items bi JOIN products c2 ON c2.id=bi.product_id WHERE bi.bundle_id=p.id), 0)
  ELSE p.stock END`;
// 🔎 Google (owner, 2026-11-19): a product copied from another shop (its import reference names that shop) and out of stock
// is a thin copy of a page that already exists elsewhere — it stays in the shop, but is kept out of Google (noindex, no
// sitemap line, no feed line) so Google spends its time on the shop's real products. It comes back by itself when it is in
// stock again. The shop's own old site and the owner's own suppliers ("own-…", services/srcref.ts) always stay.
// (kept out of PUBLIC_COLS on purpose: where a product was copied from is the owner's business, not the visitor's)
// (2026-12-04) …unless its text has been rewritten in the shop's own words (Media & files → Own words): then the page is
// the shop's own and goes to Google like any other, in stock or not.
const COPIED_OUT_SQL = `(${STOCK_EXPR} <= 0 AND coalesce(p.import_ref, '') <> '' AND split_part(p.import_ref, '#', 1) <> 'shobmilbe.com' AND p.import_ref NOT LIKE 'own-%'
  AND NOT EXISTS (SELECT 1 FROM own_words ow WHERE ow.product_id=p.id AND ow.status='applied'))`;
// A running flash sale: the lowest sale price for this product right now (null when there is none).
// A sale item with a piece limit ends for that product once the limit is sold.
// ⚡ Speed (2026-11-19): most of the time no flash sale is running, yet these were worked out for every product of every
// list (three times per product). FLASH_LIVE has nothing to do with the product, so Postgres asks it once per query
// (an "InitPlan"); when no sale runs, the CASE skips the per-product look-ups. Same answers, far less work.
const FLASH_LIVE = `EXISTS (SELECT 1 FROM flash_sales fl WHERE fl.active AND now() >= fl.starts_at AND now() < fl.ends_at)`;
const FLASH_SUB = `(CASE WHEN ${FLASH_LIVE} THEN (SELECT min(fi.price) FROM flash_items fi JOIN flash_sales fs ON fs.id=fi.sale_id
  WHERE fi.product_id=p.id AND fs.active AND now() >= fs.starts_at AND now() < fs.ends_at AND (fi.max_qty = 0 OR fi.sold < fi.max_qty) AND fi.price < p.price) END)`;
const FLASH_END = `(CASE WHEN ${FLASH_LIVE} THEN (SELECT min(fs.ends_at) FROM flash_items fi JOIN flash_sales fs ON fs.id=fi.sale_id
  WHERE fi.product_id=p.id AND fs.active AND now() >= fs.starts_at AND now() < fs.ends_at AND (fi.max_qty = 0 OR fi.sold < fi.max_qty) AND fi.price < p.price) END)`;
// Shop side: the price customers pay now (flash sale price when one runs; the normal price shows crossed out).
const PRICE_COLS = `coalesce(${FLASH_SUB}, p.price) AS price,
  CASE WHEN ${FLASH_SUB} IS NOT NULL THEN greatest(coalesce(p.old_price, 0), p.price) ELSE p.old_price END AS old_price,
  ${FLASH_END} AS flash_ends, p.price AS base_price`;
const PUBLIC_COLS = `p.id, p.name, p.slug, p.category_id, ${PRICE_COLS}, ${STOCK_EXPR} AS stock, p.stock AS own_stock,
  p.name_bn, p.description, p.short_description, p.emoji, p.image_id, (p.image_id IS NOT NULL) AS has_image, p.featured, p.active,
  p.sku, p.youtube_url, p.product_type, p.seo_title, p.seo_description, p.seo_keywords, p.low_stock, p.weight_g, p.unit,
  p.brand, p.brand_id, (SELECT slug FROM brands WHERE id=p.brand_id AND active) AS brand_slug, p.model, p.specs, p.auto_desc, p.is_new, p.noindex, p.warranty, p.warranty_type, p.barcode,
  p.allow_duplicate, (p.preorder OR coalesce((SELECT pp.preorder FROM products pp WHERE pp.id=p.parent_id), false)) AS preorder,
  greatest(p.preorder_days, coalesce((SELECT pp.preorder_days FROM products pp WHERE pp.id=p.parent_id), 0)) AS preorder_days, p.sold_count, p.wish_count, p.rating_avg, p.rating_count, p.created_at, p.updated_at,
  p.parent_id, p.variant_label, p.variant_count, p.variant_title, p.pack_sizes, p.dims,
  CASE WHEN p.variant_count > 0 THEN (SELECT v.id FROM products v WHERE v.parent_id=p.id AND v.active ORDER BY (v.stock > 0) DESC, v.price, v.variant_sort, v.id LIMIT 1) END AS first_variant,
  (SELECT m.ik_url FROM media m WHERE m.id=p.image_id AND m.owner_type IS DISTINCT FROM 'staff') AS image_ik,
  c.name AS category_name, c.slug AS category_slug, c.icon AS category_icon`;
// The admin also sees the buying price, damaged stock and the usual supplier.
// The shop side (customers, robots, feeds) never even loads these — they are not in the public query at all.
// In the admin the price is the saved normal price (so editing never saves a sale price by mistake).
const PRODUCT_COLS = PUBLIC_COLS.replace(PRICE_COLS, `p.price, p.old_price, ${FLASH_SUB} AS flash_price, ${FLASH_END} AS flash_ends, p.price AS base_price`)
  + ', p.cost_price, p.damaged_stock, p.supplier_id, p.location, p.packing_set_id, p.stock_mode, p.supplier_out';
if (/cost|supplier|damaged|location|packing/.test(PUBLIC_COLS)) throw new Error('PUBLIC_COLS must not contain private columns');
const colsFor = (o?: { public?: boolean } | null): string => (o && o.public ? PUBLIC_COLS : PRODUCT_COLS);

// What a product can still be missing (Admin → গ্রোথ গাইড counts these and links to the list with ?need=…).
const NEED_SQL: Record<string, string> = {
  img: 'p.image_id IS NULL',
  imgs: `(SELECT count(*) FROM media m WHERE m.owner_type='product' AND m.owner_id=p.id) < 3`,
  desc: `length(coalesce(p.description,'')) < 150`,
  kw: `coalesce(p.seo_keywords,'') = ''`,
  brand: `coalesce(p.brand,'') = ''`,
  video: `coalesce(p.youtube_url,'') = ''`,
  weight: `coalesce(p.weight_g, 0) <= 0 AND p.product_type <> 'bundle'`,
};
function productWhere({ stockMode, hideOut, category, categoryId, brandId, brandIds, damaged, supplierId, q: search, featured, sold, includeInactive, type, lowStock, offer, maxPrice, minPrice, status, need, outStock, inStock, isNew, newDays, items, ids, specs }: ProductFilter, params: Param[]): string {
  const where: string[] = [];
  // Variants (size / colour / model) are products of their own under a "parent" product.
  // Lists show the parent only; items=true (stock, orders, counter sale) shows each variant instead of its parent.
  where.push(items ? 'p.variant_count = 0' : 'p.parent_id IS NULL');
  if (brandId) { params.push(int(brandId)); where.push(`p.brand_id=$${params.length}`); }
  if (isNew) { params.push(Math.max(0, int(newDays))); where.push(`(p.is_new OR ($${params.length} > 0 AND p.created_at > now() - make_interval(days => $${params.length})))`); }
  // price filters use the price the customer pays now (a running flash-sale price counts)
  if (maxPrice) { params.push(Number(maxPrice)); where.push(`coalesce(${FLASH_SUB}, p.price) <= $${params.length}`); }
  if (minPrice) { params.push(Number(minPrice)); where.push(`coalesce(${FLASH_SUB}, p.price) >= $${params.length}`); }
  if (Array.isArray(brandIds) && brandIds.length) { params.push(brandIds.map(int).filter((x) => x > 0)); where.push(`p.brand_id = ANY($${params.length}::int[])`); }
  if (inStock) where.push(`(${STOCK_EXPR}) > 0`);
  // spec filters: { "voltage": ["12v", "5v"], "watt": ["60w"] } — values of one spec are OR, different specs are AND
  if (specs && typeof specs === 'object') {
    for (const [k, vals] of Object.entries(specs).slice(0, 6)) {
      if (!Array.isArray(vals) || !vals.length) continue;
      params.push(String(k).toLowerCase().trim()); const kn = params.length;
      params.push(vals.slice(0, 20).map((v) => String(v).toLowerCase().trim())); const vn = params.length;
      where.push(`EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.specs)='array' THEN p.specs ELSE '[]'::jsonb END) e
        WHERE lower(trim(e->>0)) = $${kn} AND lower(trim(e->>1)) = ANY($${vn}::text[]))`);
    }
  }
  // smart search (shop side): the matching product ids, already ranked
  if (Array.isArray(ids)) { params.push(ids.map(int)); where.push(`p.id = ANY($${params.length}::int[])`); }
  if (!includeInactive) where.push('p.active');
  if (status === 'on') where.push('p.active');
  if (status === 'off') where.push('NOT p.active');
  if (outStock) where.push(`(${STOCK_EXPR}) <= 0`);
  if (stockMode === 'count' || stockMode === 'supplier') { params.push(stockMode); where.push(`p.stock_mode = $${params.length}`); }
  // গ্রোথ গাইড's "আজকের কাজ" opens the list with exactly the products that still need something (NEED_SQL — fixed text, no input)
  if (need && NEED_SQL[need]) where.push(NEED_SQL[need]);
  // a category shows its own products and those of all its sub-categories
  const SUBTREE = (cond: string) => `p.category_id IN (WITH RECURSIVE t AS (SELECT id FROM categories WHERE ${cond}
    UNION SELECT c3.id FROM categories c3 JOIN t ON c3.parent_id=t.id) SELECT id FROM t)`;
  if (category) { params.push(category); where.push(SUBTREE(`slug=$${params.length}`)); }
  if (categoryId) { params.push(int(categoryId)); where.push(SUBTREE(`id=$${params.length}`)); }
  if (featured) where.push('p.featured');
  // 🏆 best sellers: only products that have really sold (no sales yet → an empty row, which the home page hides)
  if (sold) where.push('p.sold_count > 0');
  if (type) { params.push(type); where.push(`p.product_type=$${params.length}`); }
  if (offer) where.push(`(p.old_price > p.price OR ${FLASH_SUB} IS NOT NULL)`);
  if (lowStock) where.push(`p.stock_mode = 'count' AND (${STOCK_EXPR}) <= p.low_stock`);
  if (hideOut) where.push(`(${STOCK_EXPR}) > 0`);
  if (damaged) where.push('p.damaged_stock > 0');
  if (supplierId) { params.push(int(supplierId)); where.push(`p.supplier_id=$${params.length}`); }
  if (search) {
    params.push(`%${search}%`);
    const n = params.length;
    where.push(`(p.name ILIKE $${n} OR p.name_bn ILIKE $${n} OR p.sku ILIKE $${n} OR p.model ILIKE $${n} OR p.short_description ILIKE $${n} OR c.name ILIKE $${n} OR p.brand ILIKE $${n} OR p.barcode ILIKE $${n})`);
  }
  return where.length ? 'WHERE ' + where.join(' AND ') : '';
}
const SORTS: Record<string, string> = {
  price_asc: 'p.price ASC', price_desc: 'p.price DESC', new: 'p.created_at DESC', popular: 'p.sold_count DESC, p.created_at DESC',
  name: 'p.name ASC', stock_asc: 'stock ASC', offer: '(p.old_price - p.price) DESC NULLS LAST',
  // SKU 1, 2, 3 … in number order (not 1, 10, 100, 2 …); hand-typed codes come after the numbers
  sku: `(CASE WHEN p.sku ~ '^[0-9]{1,15}$' THEN p.sku::bigint END) ASC NULLS LAST, lower(coalesce(p.sku, '')) ASC, p.id ASC`,
  sku_desc: `(CASE WHEN p.sku ~ '^[0-9]{1,15}$' THEN p.sku::bigint END) DESC NULLS LAST, lower(coalesce(p.sku, '')) DESC`,
};
/** A product as the product queries return it (PUBLIC_COLS / PRODUCT_COLS above; checked against Postgres).
 * Shop side: price is what customers pay now (a running flash-sale price), old_price the crossed-out one.
 * The buying price, damaged stock, supplier and shelf place are read only for the admin (PRODUCT_COLS). */
export type Product = {
  id: number; name: string; slug: string; category_id: number | null;
  price: number; old_price: number | null; flash_ends: Date | null; base_price: number;
  /** what can be sold now (variants: their sum; bundles: what the parts allow) */
  stock: number; own_stock: number;
  /** 🇧🇩 the Bangla name (lib/services/bntitle.ts), '' until made */
  name_bn: string;
  description: string; short_description: string; emoji: string; image_id: number | null; has_image: boolean; image_ik: string | null;
  featured: boolean; active: boolean; sku: string; youtube_url: string; product_type: string;
  seo_title: string; seo_description: string; seo_keywords: string; low_stock: number; weight_g: number; unit: string;
  brand: string; brand_id: number | null; brand_slug: string | null; model: string;
  /** [name, value] rows, as cleanSpecs saves them */
  specs: [string, string][] | null;
  is_new: boolean; noindex: boolean; warranty: string; warranty_type: string; barcode: string; allow_duplicate: boolean;
  preorder: boolean; preorder_days: number; sold_count: number; wish_count: number; rating_avg: number; rating_count: number;
  created_at: Date; updated_at: Date;
  parent_id: number | null; variant_label: string; variant_count: number; variant_title: string;
  /** a product with colours/sizes: the variant a card's "কার্টে যোগ করুন" puts in the cart (in stock first, then cheapest) */
  first_variant?: number | null;
  /** 📦 pack sizes the owner ticked ("25,50,100"); empty = sold by the piece */
  pack_sizes: string;
  /** 📐 a variant's own measure, e.g. "30 × 20 × 10 সেমি" (boxes); empty = none */
  dims?: string;
  category_name: string | null; category_slug: string | null; category_icon: string | null;
  // the admin's query only
  flash_price?: number | null; cost_price?: number | null; damaged_stock?: number; supplier_id?: number | null; location?: string;
};
/** One product with its pictures, its bundle parts and its variants (getProduct). */
export type FullProduct = Product & { images: number[]; bundle: BundlePart[]; variants: Product[] };

async function listProducts(opts: ProductFilter = {}): Promise<Product[]> {
  const params: Param[] = [];
  const where = productWhere(opts, params);
  const sortSql = Object.hasOwn(SORTS, String(opts.sort)) ? SORTS[String(opts.sort)] : null;
  let order = sortSql || 'p.featured DESC, (p.stock > 0 OR p.product_type=\'bundle\') DESC, p.created_at DESC';
  // 🔀 shop lists with no sort chosen (lib/services/rotate.ts): in stock first, then a mix that changes every half hour
  if (!sortSql && opts.mixSeed && !Array.isArray(opts.ids)) { params.push(String(opts.mixSeed)); order = `(p.stock > 0 OR p.product_type='bundle') DESC, md5(p.id::text || $${params.length})`; }
  // smart search with no sort chosen: best match first
  if (Array.isArray(opts.ids) && !sortSql) { params.push(opts.ids.map(int)); order = `array_position($${params.length}::int[], p.id)`; }
  // 🔢 typed search (admin lists, owner 2026-12-04): a product whose SKU, barcode or model is exactly what was typed comes
  // first — "305" opens SKU 305 at the top, not every product with 305 somewhere in its name; then codes that start with
  // it, then names that start with it, then the rest in the usual order
  if (opts.q && !Array.isArray(opts.ids)) { // (also under a chosen sort: the admin list is sorted by SKU)
    const t = String(opts.q).trim().toLowerCase();
    params.push(t); const e = params.length;
    params.push(t.replace(/[\\%_]/g, '\\$&') + '%'); const pre = params.length;
    order = `(lower(coalesce(p.sku,''))=$${e} OR lower(coalesce(p.barcode,''))=$${e} OR lower(coalesce(p.model,''))=$${e}) DESC,
      (lower(coalesce(p.sku,'')) LIKE $${pre} OR lower(coalesce(p.barcode,'')) LIKE $${pre}) DESC, ${sortSql ? '' : `(lower(p.name) LIKE $${pre}) DESC, `}${order}`;
  }
  let sql = `SELECT ${colsFor(opts)} FROM products p LEFT JOIN categories c ON c.id=p.category_id ${where} ORDER BY ${order}, p.id DESC`;
  if (opts.limit) { params.push(opts.limit); sql += ` LIMIT $${params.length}`; }
  if (opts.offset) { params.push(opts.offset); sql += ` OFFSET $${params.length}`; }
  return q<Product>(sql, params);
}
/** cheapest and dearest in-stock price of a list (category / brand page intro), same filter as countProducts */
async function priceRange(opts: ProductFilter = {}): Promise<{ min: number; max: number } | null> {
  const params: Param[] = [];
  const where = productWhere({ ...opts, inStock: true }, params);
  const r = await one<{ min: number | null; max: number | null }>(`SELECT min(p.price) FILTER (WHERE p.price > 0) AS min, max(p.price) AS max
    FROM products p LEFT JOIN categories c ON c.id=p.category_id ${where}`, params);
  return r && r.min ? { min: Number(r.min), max: Number(r.max) } : null;
}
async function countProducts(opts: ProductFilter = {}): Promise<number> {
  const params: Param[] = [];
  const where = productWhere(opts, params);
  return (await one<{ n: number }>(`SELECT count(*)::int AS n FROM products p LEFT JOIN categories c ON c.id=p.category_id ${where}`, params))!.n;
}
// Counts for the small summary chips above the admin product list.
export type ProductStats = { total: number; active: number; hidden: number; out: number; low: number; noweight: number };
async function productStats({ type }: { type?: string } = {}): Promise<ProductStats | null> {
  const params: Param[] = [];
  let where = 'WHERE p.parent_id IS NULL';
  if (type) { params.push(type); where += ` AND p.product_type=$1`; }
  return one<ProductStats>(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE p.active)::int AS active,
      count(*) FILTER (WHERE NOT p.active)::int AS hidden,
      count(*) FILTER (WHERE (${STOCK_EXPR}) <= 0)::int AS out,
      count(*) FILTER (WHERE p.stock_mode = 'count' AND (${STOCK_EXPR}) <= p.low_stock)::int AS low,
      count(*) FILTER (WHERE coalesce(p.weight_g, 0) <= 0 AND p.product_type <> 'bundle')::int AS noweight
    FROM products p ${where}`, params);
}
async function getProduct({ id, slug, public: pub = false }: { id?: Id; slug?: string; public?: boolean }): Promise<FullProduct | null> {
  const p = await one<FullProduct>(`SELECT ${colsFor({ public: pub })} FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE ${id ? 'p.id=$1' : 'p.slug=$1'}`, [id || slug]);
  if (!p) return null;
  p.images = (await q<{ id: number }>(`SELECT id FROM media WHERE owner_type='product' AND owner_id=$1 ORDER BY sort, id`, [p.id])).map((r) => r.id);
  if (!p.images.length && p.image_id) p.images = [p.image_id];
  p.bundle = p.product_type === 'bundle' ? await bundleItems(p.id, pub) : [];
  p.variants = p.variant_count > 0 ? await listVariants(p.id, { public: pub }) : [];
  return p;
}
// The variants of a product (size / colour / model …), in the owner's order. Shop side: only the ones switched on.
async function listVariants(parentId?: Id, { public: pub = false }: { public?: boolean } = {}): Promise<Product[]> {
  return q<Product>(`SELECT ${colsFor({ public: pub })} FROM products p LEFT JOIN categories c ON c.id=p.category_id
    WHERE p.parent_id=$1 ${pub ? 'AND p.active' : ''} ORDER BY p.variant_sort, p.id`, [int(parentId)]);
}
async function getProductsByIds(ids: unknown[], { includeInactive = false, public: pub = false }: { includeInactive?: boolean; public?: boolean } = {}): Promise<Product[]> {
  const clean = ids.map((x) => int(x)).filter((x) => x > 0);
  if (!clean.length) return [];
  return q<Product>(`SELECT ${colsFor({ public: pub })} FROM products p LEFT JOIN categories c ON c.id=p.category_id
            WHERE p.id = ANY($1::int[]) ${includeInactive ? '' : 'AND p.active AND (p.parent_id IS NULL OR EXISTS (SELECT 1 FROM products pp WHERE pp.id=p.parent_id AND pp.active))'}`, [clean]);
}
export type BundlePart = Pick<BundleItemsRow, 'product_id' | 'qty'> & Pick<ProductsRow, 'name' | 'sku' | 'stock' | 'price' | 'image_id' | 'emoji'> & { cost_price?: number };
async function bundleItems(bundleId: number, pub = false): Promise<BundlePart[]> {
  return q<BundlePart>(`SELECT bi.product_id, bi.qty, p.name, p.sku, p.stock, p.price, ${pub ? '' : 'p.cost_price, '}p.image_id, p.emoji
            FROM bundle_items bi JOIN products p ON p.id=bi.product_id WHERE bi.bundle_id=$1 ORDER BY bi.id`, [bundleId]);
}

// ---------------------------------------------------------------- automatic SKU (1, 2, 3 …)
// Every new product gets the next number by itself. A number is never handed out twice,
// even if that product is deleted later, and numbers typed by hand are skipped.
const SKU_LOCK = 726301;
async function takeSku(t: Tx): Promise<string> {
  await t.query<{ pg_advisory_xact_lock: string | null }>('SELECT pg_advisory_xact_lock($1)', [SKU_LOCK]);
  const r = (await t.query<{ n: number }>(`SELECT greatest(
      coalesce((SELECT value::bigint FROM settings WHERE key='sku_counter' AND value ~ '^[0-9]{1,15}$'), 0),
      coalesce((SELECT max(sku::bigint) FROM products WHERE sku ~ '^[0-9]{1,15}$'), 0)) + 1 AS n`)).rows[0];
  const n = String(r.n);
  await t.query(`INSERT INTO settings(key, value) VALUES('sku_counter', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [n]);
  return n;
}
// The number the next new product will get (shown on the "new product" form).
async function nextSku(): Promise<string> {
  const r = await one(`SELECT greatest(
      coalesce((SELECT value::bigint FROM settings WHERE key='sku_counter' AND value ~ '^[0-9]{1,15}$'), 0),
      coalesce((SELECT max(sku::bigint) FROM products WHERE sku ~ '^[0-9]{1,15}$'), 0)) + 1 AS n`);
  return String(r ? r.n : 1);
}

async function skuTaken(sku: string, exceptId?: Id): Promise<boolean> {
  if (!sku) return false;
  const r = await one('SELECT id FROM products WHERE lower(sku)=lower($1) AND id<>$2', [sku, exceptId || 0]);
  return !!r;
}

const MAX_PRODUCT_IMAGES = 6;
// Warranty choices (owner: from 7 days up to 5 years). Stored as the key; a typed one is kept as "c:<text>".
const WARRANTY: Record<string, string> = { '7d': '৭ দিন', '15d': '১৫ দিন', '1m': '১ মাস', '3m': '৩ মাস', '6m': '৬ মাস', '1y': '১ বছর', '2y': '২ বছর', '3y': '৩ বছর', '4y': '৪ বছর', '5y': '৫ বছর' };
const WARRANTY_TYPES: Record<string, string> = { replace: 'রিপ্লেসমেন্ট', service: 'সার্ভিস', brand: 'ব্র্যান্ড/কোম্পানি' };
function warrantyText(p: { warranty?: string | null; warranty_type?: string | null } | null | undefined): string {
  const w = String((p && p.warranty) || '');
  if (!w) return '';
  const len = w.startsWith('c:') ? w.slice(2) : WARRANTY[w];
  if (!len) return '';
  const t = WARRANTY_TYPES[String(p!.warranty_type)];
  return t ? `${len} ${t} ওয়ারেন্টি` : `${len} ওয়ারেন্টি`;
} // owner: at most 6 pictures per product (2026-10-10)
// "a, b ,, c" -> "a, b, c" (no empty or repeated words)
function cleanKeywords(v: unknown): string {
  const seen = new Set<string>();
  return String(v || '').split(/[,،\n]+/).map((k) => k.replace(/\s+/g, ' ').trim()).filter((k) => {
    const key = k.toLowerCase();
    if (!k || seen.has(key)) return false;
    seen.add(key); return true;
  }).join(', ').slice(0, 300);
}

// ---------------------------------------------------------------- price history
// Every change of the selling price / old price is written to the activity log ("price_change"),
// and every change of the buying price separately ("cost_change", shown only to the owner).
const n2 = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Math.round(Number(v) * 100) / 100);
function moneyTxt(v: number | null): string { return v === null ? 'নেই' : '৳' + (Number.isInteger(v) ? v : v.toFixed(2)); }
type PriceFields = { price?: unknown; old_price?: unknown; cost_price?: unknown; name?: unknown };
async function logPriceChange(t: Tx, productId: number, before: PriceFields, after: PriceFields, staffId?: Id, via = ''): Promise<void> {
  const parts: string[] = [];
  if (after.price !== undefined && n2(before.price) !== n2(after.price)) parts.push(`বিক্রির দাম ${moneyTxt(n2(before.price))} → ${moneyTxt(n2(after.price))}`);
  if (after.old_price !== undefined && n2(before.old_price) !== n2(after.old_price)) parts.push(`আগের দাম ${moneyTxt(n2(before.old_price))} → ${moneyTxt(n2(after.old_price))}`);
  const tag = via ? ` (${via})` : '';
  const name = String(before.name || after.name || '').slice(0, 80);
  if (parts.length) {
    await t.query(`INSERT INTO activity_log(staff_id, action, entity, entity_id, detail) VALUES($1,'price_change','product',$2,$3)`,
      [staffId || null, productId, `${name}: ${parts.join(' · ')}${tag}`.slice(0, 500)]);
  }
  if (after.cost_price !== undefined && n2(before.cost_price || 0) !== n2(after.cost_price || 0)) {
    await t.query(`INSERT INTO activity_log(staff_id, action, entity, entity_id, detail) VALUES($1,'cost_change','product',$2,$3)`,
      [staffId || null, productId, `${name}: কেনা দাম ${moneyTxt(n2(before.cost_price || 0))} → ${moneyTxt(n2(after.cost_price || 0))}${tag}`.slice(0, 500)]);
  }
}
type PriceChange = Pick<ActivityLogRow, 'action' | 'detail' | 'created_at'> & { staff_name: string | null };
async function priceHistory(productId: number, { withCost = false, limit = 30 }: { withCost?: boolean; limit?: number } = {}): Promise<PriceChange[]> {
  return q<PriceChange>(`SELECT a.action, a.detail, a.created_at, s.name AS staff_name FROM activity_log a LEFT JOIN staff s ON s.id=a.staff_id
    WHERE a.entity='product' AND a.entity_id=$1 AND a.action = ANY($2::text[]) ORDER BY a.created_at DESC, a.id DESC LIMIT $3`,
  [productId, withCost ? ['price_change', 'cost_change'] : ['price_change'], limit]);
}

// 📒 One product's own book: every time stock came in (when, how many, at what price, from whom), every stock change,
// and what its sales earned. Sales and profit come from the orders themselves (price and buying price are saved on
// each order line when it is sold) — nobody types the profit. Cancelled / returned orders don't count.
export type LedgerBuy = Pick<StockMovementsRow, 'id' | 'created_at' | 'change' | 'reason' | 'unit_cost' | 'note' | 'ref_type' | 'ref_id'>
  & { purchase_code: string | null; purchase_date: string | null; purchase_status: string | null; supplier_id: number | null; supplier_name: string | null; staff_name: string | null };
export type LedgerSales = { qty: number; orders: number; revenue: number; cost: number; no_cost_qty: number; delivered_qty: number; profit: number };
async function productLedger(productId?: Id, { limit = 200 }: { limit?: number } = {}) {
  const id = int(productId);
  const [buys, moves, sales] = await Promise.all([
    q<LedgerBuy>(`SELECT m.id, m.created_at, m.change, m.reason, m.unit_cost, m.note, m.ref_type, m.ref_id,
         pu.code AS purchase_code, pu.purchase_date, pu.status AS purchase_status, su.id AS supplier_id, su.name AS supplier_name, st.name AS staff_name
       FROM stock_movements m
       LEFT JOIN purchases pu ON m.ref_type='purchase' AND pu.id=m.ref_id
       LEFT JOIN suppliers su ON su.id=pu.supplier_id
       LEFT JOIN staff st ON st.id=m.staff_id
       WHERE m.product_id=$1 AND m.reason IN ('opening','purchase') AND m.change > 0
         AND NOT (m.ref_type='purchase' AND pu.id IS NULL) -- (a purchase deleted to the recycle bin is not a buy; 2026-12-05)
       ORDER BY coalesce(pu.purchase_date, (m.created_at AT TIME ZONE 'Asia/Dhaka')::date) DESC, m.id DESC LIMIT $2`, [id, limit]),
    q<StockMovementsRow & { staff_name: string | null }>(`SELECT m.*, s.name AS staff_name FROM stock_movements m LEFT JOIN staff s ON s.id=m.staff_id
       WHERE m.product_id=$1 ORDER BY m.created_at DESC, m.id DESC LIMIT $2`, [id, limit]),
    one<LedgerSales>(`SELECT coalesce(sum(i.qty),0)::int AS qty, count(DISTINCT o.id)::int AS orders,
         coalesce(sum(i.qty*i.price),0)::numeric(14,2) AS revenue, coalesce(sum(i.qty*i.cost),0)::numeric(14,2) AS cost,
         coalesce(sum(i.qty) FILTER (WHERE coalesce(i.cost,0) = 0),0)::int AS no_cost_qty,
         coalesce(sum(i.qty) FILTER (WHERE o.status='delivered'),0)::int AS delivered_qty
       FROM order_items i JOIN orders o ON o.id=i.order_id
       WHERE i.product_id=$1 AND o.status NOT IN ('cancelled','returned')`, [id]),
  ]);
  sales!.profit = Number(sales!.revenue) - Number(sales!.cost);
  // totals over all the buys (not only the rows shown): cancelled purchases don't count
  const tot = await one<{ qty: number; priced_qty: number; spent: number }>(`SELECT coalesce(sum(m.change),0)::int AS qty,
      coalesce(sum(m.change) FILTER (WHERE m.unit_cost IS NOT NULL),0)::int AS priced_qty,
      coalesce(sum(m.change * m.unit_cost),0)::numeric(14,2) AS spent
    FROM stock_movements m LEFT JOIN purchases pu ON m.ref_type='purchase' AND pu.id=m.ref_id
    WHERE m.product_id=$1 AND m.reason IN ('opening','purchase') AND m.change > 0 AND coalesce(pu.status,'') <> 'cancelled'
      AND NOT (m.ref_type='purchase' AND pu.id IS NULL)`, [id]);
  return {
    buys, moves, sales: sales!, boughtQty: tot!.qty, spent: Number(tot!.spent), pricedQty: tot!.priced_qty,
    avgBuy: tot!.priced_qty ? Number(tot!.spent) / tot!.priced_qty : null,
  };
}

// The buying price was wrong (typed by mistake, or never given): put it right, with a reason. It is written in the price
// history with who, when and why, and only changes what future sales count as cost — sales already made keep theirs.
// (owner, 2026-12-04) "Also put it right in the sales already made" — when the old buying price was simply a typing
// mistake, the owner can have every sale of this product (not cancelled / returned) take the corrected price too, so
// the profit of those orders is right. It is written in the price history like every correction.
async function correctCost(productId: Id, cost: unknown, reason: unknown, staffId?: Id, { pastSales = false }: { pastSales?: boolean } = {}): Promise<boolean> {
  const why = str(reason, 150);
  if (!why) throw new Error('কেন বদলাচ্ছেন লিখুন (যেমন: ভুল দাম বসানো ছিল)।');
  const c = amount(cost);
  return tx(async (t) => {
    const before = (await t.query<Pick<ProductsRow, 'id' | 'name' | 'price' | 'old_price' | 'cost_price' | 'product_type' | 'variant_count'>>('SELECT id, name, price, old_price, cost_price, product_type, variant_count FROM products WHERE id=$1 FOR UPDATE', [int(productId)])).rows[0];
    if (!before) throw new Error('পণ্য পাওয়া যায়নি।');
    if (before.variant_count > 0) throw new Error('এই পণ্যে ভ্যারিয়েন্ট আছে — প্রতিটা ভ্যারিয়েন্টের কেনা দাম আলাদা ঠিক করুন।');
    const same = Number(before.cost_price || 0) === c;
    if (same && !pastSales) return false;
    if (!same) {
      await logPriceChange(t, before.id, before, { cost_price: c, name: before.name }, staffId, `সংশোধন: ${why}`);
      await t.query('UPDATE products SET cost_price=$1, updated_at=now() WHERE id=$2', [c, before.id]);
    }
    await fillMissingSaleCost(t, before.id);
    if (pastSales) {
      // each order's total buying cost moves by exactly what its lines of this product change
      const r = await t.query<{ n: number }>(`WITH fixed AS (
          UPDATE order_items i SET cost = $1 FROM order_items old, orders o
            WHERE i.product_id=$2 AND old.id=i.id AND o.id=i.order_id AND o.status NOT IN ('cancelled','returned') AND coalesce(old.cost,0) <> $1
            RETURNING i.order_id, round(($1 - coalesce(old.cost,0)) * i.qty, 2) AS diff),
        upd AS (UPDATE orders o SET cost_total = coalesce(o.cost_total,0) + f.diff
          FROM (SELECT order_id, sum(diff) AS diff FROM fixed GROUP BY order_id) f WHERE o.id=f.order_id RETURNING o.id)
        SELECT (SELECT count(*) FROM fixed)::int AS n`, [c, before.id]);
      const n = r.rows[0]?.n || 0;
      if (n) await t.query(`INSERT INTO activity_log(staff_id, action, entity, entity_id, detail) VALUES($1,'cost_change','product',$2,$3)`,
        [staffId || null, before.id, `${String(before.name).slice(0, 80)}: আগের ${n}টি বিক্রিতেও কেনা দাম ${c} করা হলো (${why})`.slice(0, 500)]);
      if (same && !n) return false;
    }
    return true;
  });
}

// 💰 (owner, 2026-12-04) A sale made while the product had NO buying price counted its whole price as profit. As soon as
// the product gets a buying price (a correction or a purchase), those sales get it too, so the profit is right.
// Only lines saved with no cost (0 / empty) are filled — a sale that already has a buying price never changes.
// Cancelled / returned orders are left alone (they are not in any profit). Returns how many order lines were filled.
async function fillMissingSaleCost(t: Tx, productId: number): Promise<number> {
  // (one statement: the order's total buying cost grows by exactly what the filled lines add)
  const r = await t.query<{ n: number }>(`WITH filled AS (
      UPDATE order_items i SET cost = p.cost_price FROM products p, orders o
        WHERE i.product_id=$1 AND p.id=i.product_id AND coalesce(p.cost_price,0) > 0 AND coalesce(i.cost,0) = 0
          AND o.id=i.order_id AND o.status NOT IN ('cancelled','returned')
        RETURNING i.order_id, round(p.cost_price * i.qty, 2) AS added),
    upd AS (UPDATE orders o SET cost_total = coalesce(o.cost_total,0) + f.added
      FROM (SELECT order_id, sum(added) AS added FROM filled GROUP BY order_id) f WHERE o.id=f.order_id RETURNING o.id)
    SELECT (SELECT count(*) FROM filled)::int AS n`, [productId]);
  return r.rows[0]?.n || 0;
}

// ---------------------------------------------------------------- brands
// 🔧 Spec filters for a shop list: the specifications that many of its products share (e.g. ভোল্টেজ: 5V / 12V / 24V).
// A spec shows when ≥2 products have it with 2–15 different short values. Spelling of the name/value: the most common one.
export type SpecFacet = { key: string; label: string; total: number; values: { value: string; label: string; n: number }[] };
async function specFacets(opts: ProductFilter = {}): Promise<SpecFacet[]> {
  const params: Param[] = [];
  const where = productWhere({ ...opts, specs: null }, params);
  const rows = await q<{ k: string; v: string; kl: string; vl: string; n: number }>(`SELECT lower(trim(e->>0)) AS k, lower(trim(e->>1)) AS v, mode() WITHIN GROUP (ORDER BY trim(e->>0)) AS kl,
      mode() WITHIN GROUP (ORDER BY trim(e->>1)) AS vl, count(DISTINCT p.id)::int AS n
    FROM products p LEFT JOIN categories c ON c.id=p.category_id,
      jsonb_array_elements(CASE WHEN jsonb_typeof(p.specs)='array' THEN p.specs ELSE '[]'::jsonb END) e
    ${where}${where ? ' AND' : ' WHERE'} length(trim(e->>1)) BETWEEN 1 AND 30 AND length(trim(e->>0)) BETWEEN 1 AND 40
    GROUP BY 1, 2`, params);
  const byKey = new Map<string, SpecFacet>();
  for (const r of rows) {
    if (!byKey.has(r.k)) byKey.set(r.k, { key: r.k, label: r.kl, total: 0, values: [] });
    const f = byKey.get(r.k)!;
    f.total += r.n;
    f.values.push({ value: r.v, label: r.vl, n: r.n });
  }
  const num = (x: unknown): number | null => { const m = String(x).match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : null; };
  return [...byKey.values()].filter((f) => f.total >= 2 && f.values.length >= 2 && f.values.length <= 15)
    .sort((a, b) => b.total - a.total).slice(0, 5)
    .map((f) => ({ ...f, values: f.values.sort((a, b) => (num(a.label) !== null && num(b.label) !== null ? num(a.label)! - num(b.label)! : b.n - a.n)) }));
}

// Brands among the products a shop list shows (for the brand filter), with how many products each has.
export type BrandCount = Pick<BrandsRow, 'id' | 'name' | 'slug'> & { n: number };
async function brandsIn(opts: ProductFilter = {}): Promise<BrandCount[]> {
  const params: Param[] = [];
  const where = productWhere({ ...opts, brandIds: null, brandId: null }, params);
  return q<BrandCount>(`SELECT b.id, b.name, b.slug, count(*)::int AS n FROM products p LEFT JOIN categories c ON c.id=p.category_id
    JOIN brands b ON b.id=p.brand_id AND b.active ${where} GROUP BY b.id ORDER BY count(*) DESC, b.name LIMIT 40`, params);
}
export type BrandListed = BrandsRow & { product_count: number; active_count: number };
async function listBrands({ activeOnly = false }: { activeOnly?: boolean } = {}): Promise<BrandListed[]> {
  return q<BrandListed>(`SELECT b.*, (SELECT count(*)::int FROM products p WHERE p.brand_id=b.id) AS product_count,
      (SELECT count(*)::int FROM products p WHERE p.brand_id=b.id AND p.active) AS active_count
    FROM brands b ${activeOnly ? 'WHERE b.active' : ''} ORDER BY b.sort, lower(b.name)`);
}
async function getBrand({ id, slug }: { id?: Id; slug?: string }): Promise<BrandsRow | null> {
  return one<BrandsRow>(`SELECT * FROM brands WHERE ${id ? 'id=$1' : 'slug=$1'}`, [id || slug]);
}
type BrandInput = { id?: Id; name: unknown; logoId?: unknown; description?: unknown; seoTitle?: unknown; seoDescription?: unknown; active?: boolean; sort?: unknown; noindex?: boolean };
async function saveBrand({ id, name, logoId, description, seoTitle, seoDescription, active, sort, noindex = false }: BrandInput): Promise<number> {
  const n = str(name, 60);
  if (!n) throw new Error('ব্র্যান্ডের নাম লিখুন।');
  const clash = await one('SELECT id FROM brands WHERE lower(name)=lower($1) AND id<>$2', [n, int(id)]);
  if (clash) throw new Error('এই নামে ব্র্যান্ড আগে থেকেই আছে।');
  const vals = [n, int(logoId) || null, str(description, 3000), str(seoTitle, 120), str(seoDescription, 300), active !== false, int(sort)];
  if (id) {
    await tx(async (t) => {
      await t.query('UPDATE brands SET name=$1, logo_id=$2, description=$3, seo_title=$4, seo_description=$5, active=$6, sort=$7, noindex=$9 WHERE id=$8', [...vals, int(id), !!noindex]);
      await t.query('UPDATE products SET brand=$1 WHERE brand_id=$2 AND brand<>$1', [n, int(id)]); // renamed: products follow
    });
    return int(id);
  }
  const slug = await uniqueSlug('brands', slugify(n) === 'item' ? 'brand' : slugify(n));
  return (await one<{ id: number }>('INSERT INTO brands(name, logo_id, description, seo_title, seo_description, active, sort, slug, noindex) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id', [...vals, slug, !!noindex]))!.id;
}
// The brand with this name (any letter case) — made on the spot when it doesn't exist yet.
async function brandIdFor(t: Tx, name: unknown): Promise<number | null> {
  const n = str(name, 60);
  if (!n) return null;
  const found = (await t.query<Pick<BrandsRow, 'id'>>('SELECT id FROM brands WHERE lower(name)=lower($1)', [n])).rows[0];
  if (found) return found.id;
  let slug = slugify(n) === 'item' ? 'brand' : slugify(n);
  for (let i = 2; (await t.query<{ "?column?": number | null }>('SELECT 1 FROM brands WHERE slug=$1', [slug])).rows.length; i++) slug = `${slugify(n)}-${i}`;
  const r = (await t.query<Pick<BrandsRow, 'id'>>('INSERT INTO brands(name, slug) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id', [n, slug])).rows[0];
  return r ? r.id : (await t.query<Pick<BrandsRow, 'id'>>('SELECT id FROM brands WHERE lower(name)=lower($1)', [n])).rows[0].id;
}

// Specifications: [["Voltage", "5V"], ["Power", "3W"]] — from the admin form's two columns.
function cleanSpecs(keys: unknown, vals: unknown): [string, string][] {
  const k = ([] as unknown[]).concat(keys ?? []);
  const v = ([] as unknown[]).concat(vals ?? []);
  const out: [string, string][] = [];
  for (let i = 0; i < k.length && out.length < 40; i++) {
    const a = str(k[i], 60); const b = str(v[i], 300);
    if (a && b) out.push([a, b]);
  }
  return out;
}

// ---------------------------------------------------------------- linked products
// related = "একই রকম আরও পণ্য" (replaces the automatic same-category list), cross = "এর সাথে যা লাগবে"
// (also suggested in the cart), upsell = "আরও ভালো বিকল্প".
const LINK_KINDS: Record<string, string> = { related: 'একই রকম পণ্য', cross: 'এর সাথে যা লাগবে (ক্রস-সেল)', upsell: 'আরও ভালো বিকল্প (আপসেল)' };
async function linkedSkus(productId?: Id): Promise<Record<string, string[]>> {
  const rows = await q<{ kind: string; sku: string }>(`SELECT l.kind, p.sku FROM product_links l JOIN products p ON p.id=l.linked_id WHERE l.product_id=$1 ORDER BY l.kind, l.sort`, [int(productId)]);
  const out: Record<string, string[]> = { related: [], cross: [], upsell: [] };
  rows.forEach((r) => { if (out[r.kind]) out[r.kind].push(r.sku); });
  return out;
}
// skus: "12, 45 , 7" — unknown SKUs and the product itself are skipped. Returns the SKUs that were not found.
async function setLinks(t: Tx, productId: number, kind: string, skus: unknown): Promise<string[]> {
  if (!Object.hasOwn(LINK_KINDS, String(kind))) return [];
  const want = [...new Set(String(skus || '').split(/[\s,،;]+/).map((x) => x.trim()).filter(Boolean))].slice(0, 24);
  await t.query('DELETE FROM product_links WHERE product_id=$1 AND kind=$2', [productId, kind]);
  const missing: string[] = [];
  let sort = 0;
  for (const sku of want) {
    const r = (await t.query<Pick<ProductsRow, 'id'>>('SELECT id FROM products WHERE sku=$1', [sku])).rows[0];
    if (!r || r.id === productId) { if (!r) missing.push(sku); continue; }
    await t.query('INSERT INTO product_links(product_id, linked_id, kind, sort) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [productId, r.id, kind, sort++]);
  }
  return missing;
}
async function linkedProducts(productId: Id, kind: string, limit = 8): Promise<Product[]> {
  return q<Product>(`SELECT ${PUBLIC_COLS} FROM product_links l JOIN products p ON p.id=l.linked_id LEFT JOIN categories c ON c.id=p.category_id
    WHERE l.product_id=$1 AND l.kind=$2 AND p.active ORDER BY l.sort LIMIT $3`, [int(productId), kind, limit]);
}
// Cart suggestions: what the cart's products list as "goes with", minus what is already in the cart.
async function crossFor(ids: unknown[] | null | undefined, limit = 6): Promise<Product[]> {
  const clean = (ids || []).map((x) => int(x)).filter((x) => x > 0);
  if (!clean.length) return [];
  return q<Product>(`SELECT DISTINCT ON (p.id) ${PUBLIC_COLS} FROM product_links l JOIN products p ON p.id=l.linked_id LEFT JOIN categories c ON c.id=p.category_id
    WHERE l.product_id = ANY($1::int[]) AND l.kind='cross' AND p.active AND p.stock > 0 AND NOT (p.id = ANY($1::int[])) ORDER BY p.id LIMIT $2`, [clean, limit]);
}

// 🛒 "একসাথে কেনা হয়" (owner, 2026-11-23 — Amazon's "frequently bought together"):
// the products that real orders bought together with this one (at least FBT_MIN_ORDERS orders, not cancelled or
// returned, gifts left out, a variant counted as its main product), most often first; while the shop has too few
// orders for that, the owner's own "এর সাথে যা লাগবে" (cross) picks fill the places. Only active, in-stock products.
// Kept in memory for 6 hours per product, so a product page costs the database one small query at most 4 times a day.
const FBT_MIN_ORDERS = 2;
const FBT_TTL = 6 * 3600 * 1000;
const fbtCache = new Map<string, { at: number; ids: number[] }>();
async function boughtTogetherIds(productId: number, limit: number): Promise<number[]> {
  const key = `${productId}:${limit}`;
  const hit = fbtCache.get(key);
  if (hit && Date.now() - hit.at < FBT_TTL) return hit.ids;
  const rows = await q<{ id: number }>(`
    WITH mine AS (
      SELECT DISTINCT oi.order_id FROM order_items oi JOIN products pr ON pr.id = oi.product_id
      JOIN orders o ON o.id = oi.order_id
      WHERE coalesce(pr.parent_id, pr.id) = $1 AND oi.kind <> 'gift' AND o.status NOT IN ('cancelled', 'returned')
    ), together AS (
      SELECT coalesce(pr.parent_id, pr.id) AS id, count(DISTINCT oi.order_id)::int AS n
      FROM order_items oi JOIN mine m ON m.order_id = oi.order_id JOIN products pr ON pr.id = oi.product_id
      WHERE oi.kind <> 'gift' AND coalesce(pr.parent_id, pr.id) <> $1
      GROUP BY 1 HAVING count(DISTINCT oi.order_id) >= $2
    ), picked AS (
      SELECT t.id, t.n, 0 AS src, 0 AS sort FROM together t
      UNION ALL
      SELECT l.linked_id, 0, 1, l.sort FROM product_links l WHERE l.product_id = $1 AND l.kind = 'cross'
    )
    SELECT x.id FROM (SELECT DISTINCT ON (pk.id) pk.id, pk.n, pk.src, pk.sort FROM picked pk ORDER BY pk.id, pk.src) x
    JOIN products p ON p.id = x.id
    WHERE p.active AND p.parent_id IS NULL AND (${STOCK_EXPR}) > 0
    ORDER BY x.src, x.n DESC, x.sort, x.id LIMIT $3`, [productId, FBT_MIN_ORDERS, limit]);
  const ids = rows.map((r) => r.id);
  if (fbtCache.size > 5000) fbtCache.clear(); // never grows without end
  fbtCache.set(key, { at: Date.now(), ids });
  return ids;
}
async function boughtTogether(productId: Id, limit = 2): Promise<Product[]> {
  const id = int(productId);
  if (!(id > 0)) return [];
  const ids = await boughtTogetherIds(id, limit);
  if (!ids.length) return [];
  const list = await q<Product>(`SELECT ${PUBLIC_COLS} FROM products p LEFT JOIN categories c ON c.id=p.category_id
    WHERE p.id = ANY($1::int[]) AND p.active`, [ids]);
  const byId = new Map(list.map((p) => [Number(p.id), p]));
  return ids.map((x) => byId.get(x)).filter((p): p is Product => !!p && Number(p.stock) > 0);
}

/** True when this product is a copied, out-of-stock one that stays out of Google (COPIED_OUT_SQL). */
async function copiedOut(id: Id): Promise<boolean> {
  const r = await one<{ out: boolean }>(`SELECT ${COPIED_OUT_SQL} AS out FROM products p WHERE p.id=$1`, [id]);
  return !!(r && r.out);
}

// ---------------------------------------------------------------- old links keep working
async function addRedirect(t: Tx, from: string, to: string): Promise<void> {
  if (!from || from === to) return;
  await t.query('DELETE FROM redirects WHERE from_path=$1', [to]); // a link that is used again by a product
  await t.query('UPDATE redirects SET to_path=$2 WHERE to_path=$1', [from, to]); // no chains: a → b → c becomes a → c
  await t.query(`INSERT INTO redirects(from_path, to_path) VALUES($1,$2) ON CONFLICT (from_path) DO UPDATE SET to_path=EXCLUDED.to_path`, [from, to]);
}
async function findRedirect(path: string): Promise<string | null> {
  // an old link may be kept only as a code (services/srcref.ts pathKey) — it works the same
  const r = await one<{ to_path: string; from_path: string }>('SELECT to_path, from_path FROM redirects WHERE from_path = ANY($1::text[]) ORDER BY from_path = $2 DESC LIMIT 1', [[path, pathKey(path)], path]);
  if (r) q('UPDATE redirects SET hits=hits+1 WHERE from_path=$1', [r.from_path]).catch(() => {});
  return r ? r.to_path : null;
}

// Create or update a product with its images and bundle parts. Returns the id.
async function saveProduct(data: Body & { bundle?: { product_id: unknown; qty: unknown }[] }, staffId?: Id): Promise<number> {
  const type = data.product_type === 'bundle' ? 'bundle' : 'single';
  const hasVariants = int(data.id) ? !!(await one('SELECT 1 AS x FROM products WHERE id=$1 AND variant_count > 0', [int(data.id)])) : false;
  if (!hasVariants) { const pp = priceProblem(shopPrice(amount(data.price)), 'বিক্রির দাম'); if (pp) throw new Error(pp); }
  const f: Record<string, unknown> = {
    name: str(data.name, 140),
    category_id: int(data.category_id) || null,
    price: shopPrice(amount(data.price)),
    old_price: amount(data.old_price) > 0 ? shopPrice(amount(data.old_price)) : null,
    cost_price: amount(data.cost_price),
    short_description: str(data.short_description, 1000),
    description: str(data.description, 20000),
    emoji: str(data.emoji, 8) || '📦',
    featured: !!data.featured,
    active: !!data.active,
    sku: str(data.sku, 60),
    youtube_url: youtubeId(data.youtube_url) ? `https://www.youtube.com/watch?v=${youtubeId(data.youtube_url)}` : '',
    product_type: type,
    seo_title: str(data.seo_title, 120),
    seo_description: str(data.seo_description, 300),
    seo_keywords: cleanKeywords(data.seo_keywords),
    low_stock: Math.max(0, int(data.low_stock, 3)),
    weight_g: weightGrams(data.weight_g, data.weight_unit),
    unit: str(data.unit, 20) || 'পিস',
    brand: str(data.brand, 60),
    model: str(data.model, 80),
    is_new: !!data.is_new,
    noindex: !!data.noindex,
    allow_duplicate: !!data.allow_duplicate,
  };
  // ⏳ pre-order: only when the form sends it (copies / imports / bulk edits never change it)
  if (data.preorder_form !== undefined) {
    f.preorder = !!data.preorder && type !== 'bundle';
    f.preorder_days = Math.max(0, Math.min(180, int(data.preorder_days)));
  }
  // 📦 প্যাক / বান্ডেল: only when the form sends it (copies / imports / bulk edits never change it).
  // A package (bundle) is not sold in packs. A product with variants: the packs ticked here go to every variant
  // (syncVariants) — e.g. a poly in White / Silver × Small / Large, each sold in 25 / 50 / 100 pieces at its own price.
  if (data.pack_form !== undefined) {
    const ticked = ([] as unknown[]).concat(data.pack ?? [], String(data.pack_custom ?? '').split(/[^0-9]+/));
    f.pack_sizes = type === 'bundle' ? '' : packSizes(ticked).join(',');
  }
  // specifications: from the form (spec_key[] / spec_val[]) or already as a list (copy, import)
  if (data.spec_key !== undefined) f.specs = JSON.stringify(cleanSpecs(data.spec_key, data.spec_val));
  else if (Array.isArray(data.specs)) f.specs = JSON.stringify(cleanSpecs(data.specs.map((x: unknown[]) => x[0]), data.specs.map((x: unknown[]) => x[1])));
  if (data.supplier_id !== undefined) f.supplier_id = int(data.supplier_id) || null;
  // 📦 the packing set (owner only, only when the form sends it)
  if (data.packing_form !== undefined) f.packing_set_id = int(data.packing_set_id) || null;
  // 📍 where it is kept at home / in the store (বক্স ৩, তাক ২…) — only when the form sends it
  if (data.location !== undefined) f.location = cleanLocation(data.location);
  // barcode: typed by the owner (e.g. the maker's EAN) or left empty → the shop's own SB000123
  if (data.barcode !== undefined) {
    f.barcode = String(data.barcode || '').toUpperCase().replace(/[^\x21-\x7e]/g, '').slice(0, 40);
    if (f.barcode) {
      const clash = await one('SELECT id, name FROM products WHERE barcode=$1 AND id<>coalesce($2,0)', [f.barcode, int(data.id) || null]);
      if (clash) throw new Error(`এই বারকোড (${f.barcode}) আগে থেকেই "${clash.name}" পণ্যে আছে — প্রতিটা পণ্যের বারকোড আলাদা হতে হবে।`);
    }
  }
  // warranty: only when the form sends it, so copies / imports / bulk edits never wipe it
  if (data.warranty !== undefined) {
    const w = String(data.warranty || '');
    f.warranty = w === 'custom' ? (str(data.warranty_custom, 60) ? 'c:' + str(data.warranty_custom, 60) : '') : (WARRANTY[w] ? w : '');
    f.warranty_type = f.warranty && WARRANTY_TYPES[String(data.warranty_type)] ? data.warranty_type : '';
  }
  const given: unknown[] = Array.isArray(data.images) ? data.images : String(data.images || '').split(',');
  const images = given
    .map((x) => int(x)).filter((x) => x > 0).filter((x, i, a) => a.indexOf(x) === i).slice(0, MAX_PRODUCT_IMAGES);
  const parts: StockPart[] = (data.bundle || []).map((b) => ({ product_id: int(b.product_id), qty: Math.max(1, int(b.qty, 1)) }))
    .filter((b: StockPart) => b.product_id > 0);
  const newStock = type === 'bundle' ? 0 : Math.max(0, int(data.stock));
  const id = int(data.id) || null;
  // 🇧🇩 the Bangla name made from the English one (asked before the database work starts: it may go to Google)
  const autoBn = await bnTitleSmart(String(f.name)).catch(() => bnTitle(String(f.name)));

  return tx(async (t) => {
    let pid = id as number;
    let prevOld: number | null = null;
    // brand typed as a name: linked to that brand (made on the spot if it's new)
    f.brand_id = f.brand ? await brandIdFor(t, f.brand) : null;
    if (f.brand_id) f.brand = (await t.query<Pick<BrandsRow, 'name'>>('SELECT name FROM brands WHERE id=$1', [f.brand_id])).rows[0].name;
    const cols = Object.keys(f);
    if (pid) {
      const before = (await t.query<Pick<ProductsRow, 'stock' | 'sku' | 'slug' | 'name' | 'price' | 'old_price' | 'cost_price'>>('SELECT stock, sku, slug, name, price, old_price, cost_price FROM products WHERE id=$1 FOR UPDATE', [pid])).rows[0];
      if (!before) throw new Error('Product not found');
      // the link (/p/…) was changed by hand: the old link keeps working and sends people (and Google) to the new one
      const wanted = data.slug !== undefined ? slugify(String(data.slug).trim()) : '';
      if (wanted && wanted !== 'item' && wanted !== before.slug) {
        const slug = await uniqueSlug('products', wanted, pid);
        if (slug !== before.slug) {
          await t.query('UPDATE products SET slug=$1 WHERE id=$2', [slug, pid]);
          await addRedirect(t, '/p/' + before.slug, '/p/' + slug);
        }
      }
      // 📒 The buying price and the stock are not typed over here: the cost comes from purchases (weighted average) or a
      // "কেনা দাম সংশোধন" with a reason, the stock from purchases, orders and stock adjustments — each one a dated entry.
      f.cost_price = before.cost_price;
      prevOld = before.old_price === null || before.old_price === undefined ? null : Number(before.old_price);
      await logPriceChange(t, pid, before, { price: f.price, old_price: f.old_price, name: f.name }, staffId);
      // A product never stays without a SKU: an emptied box gets the next number.
      if (!f.sku) f.sku = before.sku || await takeSku(t);
      await t.query(`UPDATE products SET ${cols.map((c, i) => `${c}=$${i + 1}`).join(', ')}, updated_at=now() WHERE id=$${cols.length + 1}`,
        [...cols.map((c) => f[c]), pid]);
    } else {
      if (!f.sku) f.sku = await takeSku(t);
      const slug = await uniqueSlug('products', slugify(f.name) === 'item' ? 'product' : slugify(f.name));
      // 📦 a new product's stock way (the form's "Stock" choice; from supplier when not given — how the shop works)
      // (imports and copies give no choice: a number of pieces = buyable from the supplier, 0 = out of stock, as before)
      const asked = ['supplier', 'out', 'count'].includes(String(data.stock_choice)) ? String(data.stock_choice) : newStock > 0 ? 'supplier' : 'out';
      const choice = stockChoiceOf({ stock_mode: asked === 'count' ? 'count' : 'supplier', supplier_out: asked === 'out', product_type: type });
      pid = (await t.query<{ id: number }>(`INSERT INTO products(${cols.join(',')}, slug, stock, stock_mode, supplier_out) VALUES(${cols.map((_, i) => `$${i + 1}`).join(',')}, $${cols.length + 1}, 0, $${cols.length + 2}, $${cols.length + 3}) RETURNING id`,
        [...cols.map((c) => f[c]), slug, choice === 'count' ? 'count' : 'supplier', choice === 'out'])).rows[0].id;
      if (data.import_ref) await t.query('UPDATE products SET import_ref=$1 WHERE id=$2', [neutralRef(str(data.import_ref, 300)), pid]);
      if (type === 'single' && newStock > 0 && choice === 'count') await moveStock(t, pid, newStock, 'opening', 'product', pid, 'শুরুর স্টক', staffId, false, f.cost_price || null);
    }
    // 🇧🇩 the Bangla name: typed on the form (kept as written), or made from the English name — and made again when
    // the English name changes, unless the owner wrote his own
    const auto = autoBn;
    if (data.name_bn !== undefined) {
      const typed = str(data.name_bn, 200).trim();
      const own = !!typed && typed !== auto;
      await t.query('UPDATE products SET name_bn=$1, name_bn_auto=$2 WHERE id=$3', [own ? typed : auto, !own, pid]);
    } else await t.query(`UPDATE products SET name_bn=$1, name_bn_auto=true WHERE id=$2 AND (name_bn_auto OR name_bn='')`, [auto, pid]);
    const kept = await attachMedia(t, images, 'product', pid);
    const main = (await t.query<Pick<MediaRow, 'id'>>(`SELECT id FROM media WHERE owner_type='product' AND owner_id=$1 ORDER BY sort, id LIMIT 1`, [pid])).rows[0];
    await t.query('UPDATE products SET image_id=$1 WHERE id=$2', [main ? main.id : null, pid]);
    void kept;
    // a variant's picture that was taken off the main product is cleared; then names / price follow the main product
    await t.query(`UPDATE products SET image_id=NULL WHERE parent_id=$1 AND image_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM media m WHERE m.id=products.image_id AND m.owner_type='product' AND m.owner_id=$1)`, [pid]);
    if ((await t.query<{ "?column?": number | null }>('SELECT 1 FROM products WHERE parent_id=$1 LIMIT 1', [pid])).rows.length) await syncVariants(t, pid);
    await t.query('DELETE FROM bundle_items WHERE bundle_id=$1', [pid]);
    if (type === 'bundle') {
      for (const part of parts) {
        if (part.product_id === pid) continue;
        const ok = (await t.query<Pick<ProductsRow, 'id'>>(`SELECT id FROM products WHERE id=$1 AND product_type='single'`, [part.product_id])).rows[0];
        if (ok) await t.query('INSERT INTO bundle_items(bundle_id, product_id, qty) VALUES($1,$2,$3)', [pid, part.product_id, part.qty]);
      }
    }
    // 🏷️ the crossed-out price left as the shop made it stays automatic (it follows the price); one typed by hand is the owner's
    // (the box left as it was → still the shop's, so it follows a new selling price; changed by hand → the owner's)
    await t.query(`UPDATE products SET old_price = CASE WHEN old_price_auto AND old_price IS NOT DISTINCT FROM $2::numeric AND price > 0 THEN ${AUTO_OLD_PRICE} ELSE old_price END,
        old_price_auto = CASE WHEN old_price IS NOT DISTINCT FROM $2::numeric THEN old_price_auto
        ELSE (old_price IS NOT NULL AND old_price = ${AUTO_OLD_PRICE}) END WHERE id=$1`, [pid, prevOld]);
    return pid;
  });
}

// ---------------------------------------------------------------- 🏷️ আগের দাম (crossed-out price), made by the shop
// owner, 2026-11-15: every product shows a crossed-out "regular" price above the selling price, which never changes here.
// A discount people believe (owner: "+৳20 up to ৳100, a fitting % where that looks odd"):
//   under ৳10 (parts): +50 % (৳1 → ৳1.50), whole taka once it reaches ৳10
//   ৳10 – ৳99: +৳20, but at most +50 % (৳15 → ৳23, ৳60 → ৳80) — never a 90 % "discount" on a cheap part
//   ৳100 and up: +25 %, rounded up to the next ৳10 (৳1450 → ৳1820)
const AUTO_OLD_PRICE = `(CASE WHEN price < 10 THEN (CASE WHEN price * 1.5 >= 10 THEN ceil(price * 1.5) ELSE ceil(price * 1.5 * 20) / 20 END)
  WHEN price < 100 THEN ceil(price + least(20, price * 0.5)) ELSE ceil(price * 1.25 / 10) * 10 END)`;
export function autoOldPrice(price: number): number {
  if (price < 10) return price * 1.5 >= 10 ? Math.ceil(price * 1.5) : Math.ceil(price * 1.5 * 20) / 20;
  if (price < 100) return Math.ceil(price + Math.min(20, price * 0.5));
  return Math.ceil((price * 1.25) / 10) * 10;
}
/** Fill / follow the automatic crossed-out prices (switch ui_auto_old: missing = on); off → the shop's own ones are removed. */
export async function syncAutoOldPrices(settings: Record<string, unknown>): Promise<number> {
  if (String(settings.ui_auto_old ?? '1') === '0') {
    return (await q('UPDATE products SET old_price=NULL, old_price_auto=false WHERE old_price_auto RETURNING id')).length;
  }
  // a product with no crossed-out price (or one not above its price any more), or an automatic one whose price changed
  return (await q(`UPDATE products SET old_price = ${AUTO_OLD_PRICE}, old_price_auto = true
    WHERE price > 0 AND (old_price IS NULL OR old_price <= price OR (old_price_auto AND old_price <> ${AUTO_OLD_PRICE})) RETURNING id`)).length;
}

// ---------------------------------------------------------------- variants (size / colour / model)
// Each variant is a product row of its own (parent_id = the main product): its own price, stock, SKU and barcode,
// so cart, orders, stock, counter sale (POS) and courier scanning all work for it unchanged.
// The main product shows a picker; its price is the cheapest variant and its stock the sum of all variants.
const MAX_VARIANTS = 40;
// Keep the variants in line with their main product (name, category, brand …) and the main product's price/stock line.
async function syncVariants(t: Tx, parentId: number): Promise<void> {
  const p = (await t.query<Pick<ProductsRow, 'id' | 'name' | 'category_id' | 'brand' | 'brand_id' | 'emoji' | 'unit' | 'weight_g' | 'warranty' | 'warranty_type' | 'image_id' | 'pack_sizes'>>('SELECT id, name, category_id, brand, brand_id, emoji, unit, weight_g, warranty, warranty_type, image_id, pack_sizes FROM products WHERE id=$1', [parentId])).rows[0];
  if (!p) return;
  // 📦 the main product's packs (25 / 50 / 100 …) are every variant's packs — the cart and the order check read them per variant
  await t.query(`UPDATE products SET name = left($2 || ' — ' || variant_label, 200), category_id=$3, brand=$4, brand_id=$5, emoji=$6, unit=$7,
      weight_g = CASE WHEN weight_g > 0 THEN weight_g ELSE $8 END, warranty = $9, warranty_type = $10, noindex = true,
      image_id = coalesce(image_id, $11), pack_sizes = $12, updated_at = now()
    WHERE parent_id=$1`, [p.id, p.name, p.category_id, p.brand, p.brand_id, p.emoji, p.unit, p.weight_g || 0, p.warranty || '', p.warranty_type || '', p.image_id, p.pack_sizes || '']);
  const agg = (await t.query<{ n: number; lo: number | null; old: number | null }>(`SELECT count(*) FILTER (WHERE active)::int AS n, min(price) FILTER (WHERE active) AS lo,
      (array_agg(old_price ORDER BY price) FILTER (WHERE active))[1] AS old FROM products WHERE parent_id=$1`, [p.id])).rows[0];
  await t.query(`UPDATE products SET variant_count=$2, price = coalesce($3, price), old_price = CASE WHEN $2 > 0 THEN $4 ELSE old_price END WHERE id=$1`,
    [p.id, agg.n, agg.lo, agg.old && Number(agg.old) > Number(agg.lo) ? agg.old : null]);
  // 📦 a "from supplier" main product is buyable while any of its colours / sizes is
  await t.query(`UPDATE products p SET supplier_out = NOT EXISTS (SELECT 1 FROM products v WHERE v.parent_id=p.id AND v.active AND NOT v.supplier_out AND v.stock_mode='supplier')
    WHERE p.id=$1 AND p.stock_mode='supplier' AND p.variant_count > 0`, [p.id]);
}
// rows: [{ id?, label, price, old_price, cost_price?, stock, sku, image_id, active, remove }] — from the variants page.
// withCost: only the owner may set buying prices.
async function saveVariants(parentId: Id, { title, rows }: { title: unknown; rows: Body[] }, staffId?: Id, { withCost = false }: { withCost?: boolean } = {}): Promise<{ removed: number[] }> {
  return tx(async (t) => {
    const parent = (await t.query<ProductsRow>('SELECT * FROM products WHERE id=$1 FOR UPDATE', [int(parentId)])).rows[0];
    if (!parent) throw new Error('পণ্য পাওয়া যায়নি।');
    if (parent.parent_id) throw new Error('এটা নিজেই একটা ভ্যারিয়েন্ট — মূল পণ্যে গিয়ে ভ্যারিয়েন্ট যোগ করুন।');
    if (parent.product_type === 'bundle') throw new Error('বান্ডেল/প্যাকেজে ভ্যারিয়েন্ট দেওয়া যায় না।');
    await t.query('UPDATE products SET variant_title=$1 WHERE id=$2', [str(title, 40), parent.id]);
    const existing = new Map((await t.query<ProductsRow>('SELECT * FROM products WHERE parent_id=$1', [parent.id])).rows.map((r) => [r.id, r]));
    const images = new Set((await t.query<Pick<MediaRow, 'id'>>(`SELECT id FROM media WHERE owner_type='product' AND owner_id=$1`, [parent.id])).rows.map((r) => r.id));
    const seen = new Set<string>();
    let sort = 0;
    let kept = [...existing.values()].length;
    const removed: number[] = [];
    for (const r of rows.slice(0, MAX_VARIANTS + 10)) {
      const id = int(r.id);
      const old = id ? existing.get(id) : null;
      if (id && !old) continue; // not this product's variant
      if (old && r.remove) { removed.push(old.id); kept -= 1; continue; }
      const label = str(r.label, 60);
      if (!label) { if (old) throw new Error('প্রতিটা ভ্যারিয়েন্টের নাম দিন (যেমন: লাল / XL)।'); continue; }
      const key = label.toLowerCase();
      if (seen.has(key)) throw new Error(`"${label}" নামে দুইটা ভ্যারিয়েন্ট আছে — নামগুলো আলাদা দিন।`);
      seen.add(key);
      const price = shopPrice(amount(r.price));
      const vp = priceProblem(price, `"${label}" এর বিক্রির দাম`);
      if (vp) throw new Error(vp);
      const oldPrice = shopPrice(amount(r.old_price)) > price ? shopPrice(amount(r.old_price)) : null;
      const img = images.has(int(r.image_id)) ? int(r.image_id) : null;
      const stock = Math.max(0, int(r.stock));
      let sku = str(r.sku, 60);
      if (sku && (await t.query<Pick<ProductsRow, 'id'>>('SELECT id FROM products WHERE lower(sku)=lower($1) AND id<>$2', [sku, old ? old.id : 0])).rows[0]) {
        throw new Error(`SKU "${sku}" অন্য একটা পণ্যে আছে — আলাদা SKU দিন বা খালি রাখুন (নিজে থেকে বসবে)।`);
      }
      sort += 1;
      if (old) {
        if (!sku) sku = old.sku || await takeSku(t);
        // an existing variant's buying price and stock change only through purchases / adjustments / a cost correction
        const cost = old.cost_price;
        await logPriceChange(t, old.id, old, { price, old_price: oldPrice, name: old.name }, staffId, 'ভ্যারিয়েন্ট');
        await t.query(`UPDATE products SET variant_label=$1, price=$2, old_price=$3, cost_price=$4, sku=$5, image_id=$6, active=$7, variant_sort=$8,
            dims = CASE WHEN $10::text IS NULL THEN dims ELSE $10 END, updated_at=now() WHERE id=$9`,
          [label, price, oldPrice, cost, sku, img, !!r.active, sort, old.id, r.dims === undefined ? null : str(r.dims, 60)]);
      } else {
        if (kept >= MAX_VARIANTS) throw new Error(`একটা পণ্যে সর্বোচ্চ ${MAX_VARIANTS}টা ভ্যারিয়েন্ট রাখা যায়।`);
        if (!sku) sku = await takeSku(t);
        const slug = await uniqueSlug('products', `${parent.slug}-v`.slice(0, 80) + '-' + slugify(label).slice(0, 30));
        const cost = withCost ? amount(r.cost_price) : Number(parent.cost_price) || 0;
        const vid = (await t.query<Pick<ProductsRow, 'id'>>(`INSERT INTO products(name, slug, category_id, price, old_price, cost_price, stock, description, short_description, emoji,
            active, sku, product_type, parent_id, variant_label, variant_sort, image_id, brand, brand_id, unit, weight_g, noindex, low_stock, supplier_id, stock_mode, supplier_out)
          VALUES($1,$2,$3,$4,$5,$6,0,'','',$7,$8,$9,'single',$10,$11,$12,$13,$14,$15,$16,$17,true,$18,$19,
            (SELECT coalesce(nullif(pp.stock_mode,''),'count') FROM products pp WHERE pp.id=$10), (SELECT pp.supplier_out FROM products pp WHERE pp.id=$10)) RETURNING id`,
        [`${parent.name} — ${label}`.slice(0, 200), slug, parent.category_id, price, oldPrice, cost, parent.emoji, !!r.active, sku, parent.id, label, sort,
          img, parent.brand, parent.brand_id, parent.unit, parent.weight_g || 0, parent.low_stock, parent.supplier_id])).rows[0].id;
        kept += 1;
        if (r.dims !== undefined && str(r.dims, 60)) await t.query('UPDATE products SET dims=$1 WHERE id=$2', [str(r.dims, 60), vid]);
        if (stock > 0) await moveStock(t, vid, stock, 'opening', 'product', vid, 'ভ্যারিয়েন্টের শুরুর স্টক', staffId, false, cost || null);
      }
    }
    // The main product's own pieces (from before it had variants) can't be sold any more: put them on the first variant.
    if (parent.stock > 0 && kept - removed.length > 0) {
      const first = (await t.query<Pick<ProductsRow, 'id'>>('SELECT id FROM products WHERE parent_id=$1 AND NOT (id = ANY($2::int[])) ORDER BY variant_sort, id LIMIT 1', [parent.id, removed])).rows[0];
      if (first) {
        await moveStock(t, parent.id, -parent.stock, 'adjust', 'product', parent.id, 'ভ্যারিয়েন্টে সরানো হয়েছে', staffId);
        await moveStock(t, first.id, parent.stock, 'adjust', 'product', parent.id, 'মূল পণ্যের স্টক এই ভ্যারিয়েন্টে এলো', staffId);
      }
    }
    await syncVariants(t, parent.id);
    return { removed };
  });
}

// Remove every product (with its pictures and stock history). SKU numbers go on from where they were.
// Old orders keep the product name and price they were placed with.
async function duplicateProduct(id: number, staffId?: Id): Promise<number | null> {
  const p = await getProduct({ id });
  if (!p) return null;
  return saveProduct({ ...p, id: null, name: p.name + ' (কপি)', sku: '', active: false, images: [], stock: 0, allow_duplicate: false,
    bundle: p.bundle }, staffId);
}

// ---------------------------------------------------------------- stock
// Change a product's stock by `change` and record why. With mustHave=true the
// call fails (returns null) instead of going below zero.
// unitCost: what one piece cost when stock comes in (opening / purchase) — kept as the buying-price history.
async function moveStock(t: Tx, productId: number, change: number, reason: string, refType = '', refId: Id = null, note = '', staffId: Id = null, mustHave = false, unitCost: unknown = null): Promise<true | null> {
  if (!change) return true;
  const res = await t.query(
    // (adding pieces always adds — also while pre-orders are owed pieces (stock below 0): −5 + 3 = −2, never 0, or the
    //  3 owed pieces left would be forgotten and sold twice; audit 2026-11-13. Taking pieces without "must have"
    //  stops at 0 as before, and leaves a stock that is already below 0 where it is.)
    `UPDATE products SET stock = ${mustHave ? 'stock + $1' : 'CASE WHEN $1 >= 0 THEN stock + $1 ELSE greatest(least(stock, 0), stock + $1) END'}, updated_at=now()
     WHERE id=$2 ${mustHave ? 'AND stock + $1 >= 0' : ''} RETURNING stock, stock_mode, product_type`, [change, productId]);
  if (!res.rows.length) return null;
  // (a "from supplier" product has no count — its stock stays as the trigger keeps it, and the book shows no balance)
  const counted = res.rows[0].stock_mode === 'count' || res.rows[0].product_type === 'bundle';
  await t.query(`INSERT INTO stock_movements(product_id, change, balance, reason, ref_type, ref_id, note, staff_id, unit_cost)
                 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [productId, change, counted ? res.rows[0].stock : null, reason, refType, refId, note, staffId,
    unitCost === null || unitCost === undefined || unitCost === '' ? null : Number(unitCost)]);
  return true;
}

// 📦 (owner, 2026-12-04) How a product's stock works (see the migration in lib/db.ts):
//   supplier       — bought from the supplier / market when an order comes: always buyable, no number
//   supplier + out — the market has none now: not buyable
//   count          — pieces really kept at home, counted by purchases, orders and stock counts
// For a supplier product the stock column holds SUPPLIER_STOCK (or 0 when out), kept there by a database trigger.
export const SUPPLIER_STOCK = 100000;
export type StockChoice = 'supplier' | 'out' | 'count';
export function stockChoiceOf(p: { stock_mode?: string | null; supplier_out?: boolean | null; product_type?: string | null }): StockChoice {
  if (p.product_type === 'bundle') return 'count';
  return p.stock_mode === 'count' ? 'count' : p.supplier_out ? 'out' : 'supplier';
}
/** what the admin shows for a product's stock: the real count, or "From supplier" / "Out of stock" */
export function stockText(p: { stock?: number | null; stock_mode?: string | null; supplier_out?: boolean | null; product_type?: string | null }): string {
  const c = stockChoiceOf(p);
  return c === 'supplier' ? 'From supplier' : c === 'out' ? 'Out of stock' : String(Math.max(0, Number(p.stock) || 0));
}
export const STOCK_CHOICES: [StockChoice, string][] = [
  ['supplier', 'From supplier — always buyable (bought when an order comes)'],
  ['out', 'Out of stock — the market has none now'],
  ['count', 'Count my stock — pieces kept at home'],
];
/** set a product's stock way. Turning on "count" starts from 0 pieces (purchases and stock counts add the real ones);
 *  turning it off forgets the count. Every change is written in the stock book. Variants follow their main product. */
export async function setStockChoice(t: Tx, productId: number, choice: unknown, staffId: Id = null): Promise<boolean> {
  const want = (['supplier', 'out', 'count'] as const).find((x) => x === choice);
  if (!want) return false;
  const rows = (await t.query<{ id: number; stock: number; stock_mode: string; supplier_out: boolean; product_type: string }>(
    `SELECT id, stock, stock_mode, supplier_out, product_type FROM products WHERE (id=$1 OR parent_id=$1) AND product_type <> 'bundle' FOR UPDATE`, [productId])).rows;
  let changed = false;
  for (const r of rows) {
    const now = stockChoiceOf(r);
    if (now === want) continue;
    changed = true;
    if (want === 'count') {
      await t.query(`UPDATE products SET stock_mode='count', supplier_out=false, stock=0, updated_at=now() WHERE id=$1`, [r.id]);
    } else {
      await t.query(`UPDATE products SET stock_mode='supplier', supplier_out=$2, updated_at=now() WHERE id=$1`, [r.id, want === 'out']);
    }
    const label = want === 'supplier' ? 'From supplier' : want === 'out' ? 'Out of stock (market)' : 'Counting own stock from 0';
    await t.query(`INSERT INTO stock_movements(product_id, change, balance, reason, ref_type, ref_id, note, staff_id) VALUES($1,0,$2,'mode','product',$1,$3,$4)`,
      [r.id, want === 'count' ? 0 : null, label, staffId]);
  }
  return changed;
}

// ⏳ Pre-order: take `qty` even when the shelf has less — the stock goes below 0 (= pieces owed to pre-orders).
// Returns how many of them were not on the shelf. A purchase later adds stock as usual, which pays the debt first.
async function oweStock(t: Tx, productId: number, qty: number, refId: Id = null, staffId: Id = null): Promise<number> {
  const before = (await t.query<Pick<ProductsRow, 'stock'>>('SELECT stock FROM products WHERE id=$1 FOR UPDATE', [productId])).rows[0];
  if (!before) return 0;
  const r = (await t.query<Pick<ProductsRow, 'stock'>>('UPDATE products SET stock = stock - $1, updated_at=now() WHERE id=$2 RETURNING stock', [qty, productId])).rows[0];
  await t.query(`INSERT INTO stock_movements(product_id, change, balance, reason, ref_type, ref_id, note, staff_id)
                 VALUES($1,$2,$3,'order','order',$4,$5,$6)`, [productId, -qty, r.stock, refId, 'প্রি-অর্ডার', staffId]);
  return Math.min(qty, qty - Math.max(0, Number(before.stock) || 0));
}

// The real stock parts a cart line uses: a bundle uses its components.
async function stockParts(t: Tx, productId: number, qty: number): Promise<StockPart[]> {
  const p = (await t.query<Pick<ProductsRow, 'id' | 'product_type'>>('SELECT id, product_type FROM products WHERE id=$1', [productId])).rows[0];
  if (!p) return [];
  if (p.product_type !== 'bundle') return [{ product_id: productId, qty }];
  const parts = (await t.query<Pick<BundleItemsRow, 'product_id' | 'qty'>>('SELECT product_id, qty FROM bundle_items WHERE bundle_id=$1', [productId])).rows;
  return parts.map((x) => ({ product_id: x.product_id as number, qty: (x.qty as number) * qty }));
}

// 📍 "বক্স ৩" / "box 3" / "B3" all look the same in lists: trimmed, single spaces, at most 40 letters
function cleanLocation(v: unknown): string { return String(v || '').replace(/\s+/g, ' ').trim().slice(0, 40); }
// every box / shelf name already used, with how many products sit there (for the suggestions and the box list)
export type LocationCount = { location: string; products: number; units: number };
async function listLocations(): Promise<LocationCount[]> {
  return q<LocationCount>(`SELECT location, count(*)::int AS products, coalesce(sum(greatest(stock, 0)), 0)::int AS units FROM products
    WHERE location <> '' AND variant_count = 0 GROUP BY location ORDER BY length(location), location`);
}

const STOCK_REASONS: Record<string, string> = {
  opening: 'শুরুর স্টক', order: 'অর্ডার', cancel: 'অর্ডার বাতিল/ফেরত', edit: 'অর্ডার এডিট', purchase: 'পারচেজ (কেনা)',
  purchase_cancel: 'পারচেজ বাতিল', purchase_edit: 'পারচেজ সংশোধন', packing: 'অর্ডারের প্যাকিংয়ে ব্যবহার', packing_back: 'ফেরত আসা প্যাকিং আবার ব্যবহারযোগ্য', adjust: 'হাতে বদল', mode: 'স্টকের ধরন বদল', damage: 'নষ্ট/ভাঙা → নষ্ট স্টকে', lost: 'হারানো', count: 'গণনা ঠিক করা', return: 'কাস্টমার ফেরত',
  return_damaged: 'ফেরত আসা নষ্ট মাল → নষ্ট স্টকে', damage_out: 'নষ্ট মাল ফেলে দেওয়া', repair: 'মেরামত হয়ে আবার বিক্রিযোগ্য',
};
// Damaged goods are kept apart from the stock that can be sold: a change can move pieces between the two.
// stock / damaged = how much each one changes (e.g. { stock: -2, damaged: 2 } = 2 pieces broke). Null if not enough.
async function changeDamaged(t: Tx, productId: number, { stock = 0, damaged = 0 }: { stock?: number; damaged?: number }, reason: string, refType = '', refId: Id = null, note = '', staffId: Id = null): Promise<true | null> {
  if (!stock && !damaged) return true;
  const res = await t.query<Pick<ProductsRow, 'stock'>>(`UPDATE products SET stock = stock + $1, damaged_stock = damaged_stock + $2, updated_at=now()
    WHERE id=$3 AND stock + $1 >= 0 AND damaged_stock + $2 >= 0 RETURNING stock`, [stock, damaged, productId]);
  if (!res.rows.length) return null;
  await t.query(`INSERT INTO stock_movements(product_id, change, damaged_change, balance, reason, ref_type, ref_id, note, staff_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [productId, stock, damaged, res.rows[0].stock, reason, refType, refId, note, staffId]);
  return true;
}
// Pieces taken by orders that are not shipped yet (new, confirmed, packing, on hold) — still on the shelf.
const OPEN_STATUSES = ['pending', 'confirmed', 'processing', 'hold'];
async function reservedFor(ids: unknown[] | null | undefined): Promise<Map<number, number>> {
  const clean = (ids || []).map((x) => int(x)).filter((x) => x > 0);
  if (!clean.length) return new Map<number, number>();
  const rows = await q<{ pid: number; qty: number }>(`SELECT pid, sum(qty)::int AS qty FROM (
      SELECT CASE WHEN c.value IS NULL THEN oi.product_id ELSE (c.value->>'product_id')::int END AS pid,
             CASE WHEN c.value IS NULL THEN oi.qty ELSE (c.value->>'qty')::int END AS qty
      FROM order_items oi JOIN orders o ON o.id=oi.order_id
      LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(oi.components)='array' THEN oi.components ELSE '[]'::jsonb END) c ON true
      WHERE o.status = ANY($2::text[])) x
    WHERE pid = ANY($1::int[]) GROUP BY pid`, [clean, OPEN_STATUSES]);
  return new Map(rows.map((r): [number, number] => [r.pid, r.qty]));
}
export type StockMove = StockMovementsRow & { product_name: string | null; sku: string | null; staff_name: string | null };
async function stockMovements({ productId, limit = 100 }: { productId?: Id; limit?: number } = {}): Promise<StockMove[]> {
  const params: Param[] = [];
  let where = '';
  if (productId) { params.push(productId); where = 'WHERE m.product_id=$1'; }
  params.push(limit);
  return q<StockMove>(`SELECT m.*, p.name AS product_name, p.sku, s.name AS staff_name FROM stock_movements m
            LEFT JOIN products p ON p.id=m.product_id LEFT JOIN staff s ON s.id=m.staff_id
            ${where} ORDER BY m.created_at DESC, m.id DESC LIMIT $${params.length}`, params);
}

export type InventorySummary = { products: number; units: number; damaged: number; damaged_products: number; damaged_value: number; cost_value: number; sale_value: number; low: number; out: number };
async function inventorySummary(): Promise<InventorySummary | null> {
  return one<InventorySummary>(`SELECT count(*)::int AS products,
      coalesce(sum(stock),0)::int AS units,
      coalesce(sum(damaged_stock),0)::int AS damaged,
      count(*) FILTER (WHERE damaged_stock > 0)::int AS damaged_products,
      coalesce(sum(damaged_stock * cost_price),0)::numeric(14,2) AS damaged_value,
      coalesce(sum(stock * cost_price),0)::numeric(14,2) AS cost_value,
      coalesce(sum(stock * price),0)::numeric(14,2) AS sale_value,
      count(*) FILTER (WHERE stock <= low_stock)::int AS low,
      count(*) FILTER (WHERE stock = 0)::int AS out
    FROM products WHERE active AND product_type='single' AND variant_count = 0 AND stock_mode='count'`);
}

export { NEED_SQL, COPIED_OUT_SQL, copiedOut, brandsIn, oweStock, specFacets, directPictureUrl, fillBnNames, fullBnNames, remakeBnNames, saveMedia, keepPrivate, mediaWithoutHash, setMediaHash, getMedia, mediaNeedingWatermark, watermarkProgress, setWatermark, getWatermarked, attachMedia, claimMedia, cleanupMedia, listCategories, categoryTree, categoryOptions, categorySubtree, saveCategory, deleteCategory, listBrands, getBrand, saveBrand, brandIdFor, cleanSpecs, addRedirect, findRedirect, linkedSkus, setLinks, linkedProducts, crossFor, boughtTogether, listProducts, countProducts, priceRange, productStats, getProduct, getProductsByIds, listVariants, saveVariants, syncVariants, MAX_VARIANTS, saveProduct, duplicateProduct, skuTaken, nextSku, takeSku, moveStock, changeDamaged, cleanLocation, listLocations, reservedFor, stockParts, stockMovements, inventorySummary, STOCK_REASONS, MAX_PRODUCT_IMAGES, WARRANTY, WARRANTY_TYPES, warrantyText, logPriceChange, priceHistory, productLedger, correctCost, fillMissingSaleCost };
