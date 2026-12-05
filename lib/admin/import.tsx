// Product import (পণ্য আমদানি): copy products from another website, a product feed link,
// or a CSV / Excel file into this shop — every product goes through the duplicate guard,
// gets the next automatic SKU, and its pictures are copied here (resized + fingerprinted).
//
// The browser drives the work one product at a time, so even 500+ products never hit the
// server's time limit, and the admin sees live progress:
//   1. POST /admin/api/import/read   — read a link or a file → list of products (nothing saved yet)
//   2. GET  /admin/api/import/image  — bring one picture from the other site (safely) so the
//                                       browser can resize it and make its fingerprint, then upload it
//   3. POST /admin/api/import/save   — duplicate check + save one product
import { attrValue } from '../react/html';
import { fields, int, str, amount, csv, youtubeId, shopPrice, priceProblem, arr } from '../util';
import * as catalog from '../models/catalog';
import * as dupes from '../models/duplicates';
import { clean as cleanDesc } from '../models/descclean';
import * as security from '../security';
import * as db from '../db';
import * as ui from './ui';
import * as importer from '../services/importer';
import { neutralRef } from '../services/srcref';
import { stripShopName } from '../services/ownwords';
import { safeFetch, FetchError } from '../services/safefetch';
import * as $services_autocat from '../services/autocat';
import type { AdminCtx, Caught } from '../types';
import type { ProductsRow } from '../data/rows';

const FILE_MAX = 3 * 1024 * 1024; // what fits in one request

// ---------------------------------------------------------------- page
async function page(ctx: AdminCtx) {
  const categories = await catalog.listCategories();
  const may = ctx.can('dup_override');
  const guard = ctx.settings.dup_guard !== '0';
  const back = String(ctx.query.get('back') || '');
  const fromResearch = /^\/admin\/research(\?|$)/.test(back) && back.length < 300;
  const body = <><p className="crumbs">{(fromResearch ? <a href={attrValue(back)} className="btn btn-sm">← মার্কেট রিসার্চের সার্চে ফিরে যান</a> : <a href="/admin/products">← সব পণ্য</a>)}</p><div className="title-row"><h1>📥 পণ্য আমদানি{' '}<small>অন্য জায়গা থেকে পণ্য কপি করে আনুন</small></h1><div className="row-actions"><a className="btn btn-ghost btn-sm" href="/admin/products/import/template.csv">⬇️ খালি নমুনা ফাইল (Excel/CSV)</a></div></div>{ui.importTabs('import')}<div className="note-line"><p className="muted">পুরোনো ওয়েবসাইট, Facebook/Google প্রোডাক্ট ফিড লিংক, অথবা CSV / Excel ফাইল থেকে পণ্যের{' '}<b>নাম, ব্র্যান্ড, ছবি, দাম</b>, বিবরণ, স্টক — সব একসাথে এই দোকানে চলে আসবে। প্রতিটা পণ্য আসার আগে{' '}<b>ডুপ্লিকেট যাচাই</b>{' '}হবে, আর প্রতিটা পণ্য নিজে থেকে{' '}<b>SKU নম্বর</b>{' '}(১, ২, ৩…) পাবে।</p></div>{(guard ? null : <p className="flash flash-error">⚠️ ডুপ্লিকেট যাচাই এখন বন্ধ আছে — একই পণ্য দুইবার চলে আসতে পারে।{' '}<a href="/admin/products/duplicates">চালু করুন</a></p>)}<div data-import="" data-can-override={may ? '1' : ''}><section className="panel" data-imp-step="1"><h2>ধাপ ১ — কোথা থেকে আনবেন?</h2><div className="imp-tabs" role="tablist"><button type="button" className="imp-tab on" data-imp-tab="link">🔗 লিংক দিয়ে</button>{' '}<button type="button" className="imp-tab" data-imp-tab="file">📄 ফাইল দিয়ে (CSV / Excel)</button>{' '}<button type="button" className="imp-tab" data-imp-tab="many">📋 অনেকগুলো পণ্যের লিংক</button></div><div className="imp-pane" data-imp-pane="link">{ui.field('লিংক', ui.input('imp_url', '', { type: 'text', inputmode: 'url', placeholder: 'দোকানের ঠিকানা (যেমন shop.com.bd) / ফিড লিংক / একটা পণ্যের পেজ', 'data-imp-url': true, autocomplete: 'off' }))}<ul className="small muted imp-hints"><li><b>Facebook / Google প্রোডাক্ট ফিড লিংক</b>{' '}(সবচেয়ে ভালো) — পুরোনো সাইটের সব পণ্য একবারে আসবে।</li><li><b>একটা পণ্যের পেজের লিংক</b>{' '}— শুধু সেই পণ্যটা আসবে।</li><li><b>শুধু দোকানের ঠিকানা</b>{' '}(যেমন shop.com.bd), ক্যাটাগরি / শপ পেজ বা sitemap.xml — সেই দোকানের যত পণ্য পাওয়া যাবে, একে একে সব পড়া হবে। যেগুলো আগে থেকেই আছে সেগুলো বাদ যাবে।</li><li><b>শুধু কয়েকটা নতুন পণ্য লাগলে</b>{' '}— উপরে "📋 অনেকগুলো পণ্যের লিংক" ট্যাবে প্রতি লাইনে একটা করে লিংক দিন।</li></ul><button type="button" className="btn" data-imp-read="link">পণ্য খুঁজুন</button></div><div className="imp-pane" data-imp-pane="file" hidden><label className="imp-drop" data-imp-drop="">{' '}<input type="file" accept=".csv,.tsv,.txt,.xlsx,.xml,.json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden data-imp-file="" />{' '}<span className="imp-drop-icon">📄</span>{' '}<b>ফাইল বাছুন বা এখানে টেনে আনুন</b>{' '}<span className="small muted">CSV, Excel (.xlsx), TSV, XML ফিড বা JSON — সর্বোচ্চ ৩ MB</span>{' '}<span className="small" data-imp-filename=""></span>{' '}</label><div className="note-line"><p className="small muted">কলামের নাম ইংরেজি বা বাংলা যেকোনোটা হতে পারে — যেমন{' '}<b>title / name / পণ্যের নাম</b>,{' '}<b>price / দাম</b>,{' '}<b>image_link / ছবি</b>,{' '}<b>brand / ব্র্যান্ড</b>। WooCommerce, Shopify, Facebook ক্যাটালগের এক্সপোর্ট ফাইল সরাসরি দেওয়া যাবে। নিজে বানাতে চাইলে উপরের "খালি নমুনা ফাইল" নামিয়ে Excel-এ ভরুন।</p></div><button type="button" className="btn" data-imp-read="file" disabled>ফাইল পড়ুন</button></div><div className="imp-pane" data-imp-pane="many" hidden>{ui.field('প্রতি লাইনে একটা পণ্যের লিংক', ui.textarea('imp_links', '', { rows: 6, placeholder: 'https://oldshop.com/product/abc\nhttps://oldshop.com/product/xyz', 'data-imp-links': true }))}{' '}<button type="button" className="btn" data-imp-read="many">পণ্য খুঁজুন</button></div><p className="imp-status" data-imp-read-status="" hidden></p></section><section className="panel" data-imp-step="2" hidden><h2>ধাপ ২ — যা পাওয়া গেল{' '}<small data-imp-found=""></small></h2><div data-imp-notes=""></div><div className="imp-check" data-imp-check=""></div><div className="table-wrap imp-preview"><table className="table"><thead><tr><th></th><th>পণ্য</th><th>ব্র্যান্ড</th><th className="num">দাম</th><th className="num">ছবি</th><th>ক্যাটাগরি</th><th className="num">স্টক</th><th>অবস্থা</th></tr></thead><tbody data-imp-rows=""></tbody></table></div><p className="small muted" data-imp-more=""></p><h2>আমদানির নিয়ম</h2><div className="form imp-options"><div className="field-row">{ui.field('ক্যাটাগরি', ui.select('imp_cat_mode', [['auto', 'স্বয়ংক্রিয় — পণ্যের নাম দেখে ঠিক সাব-ক্যাটাগরিতে (প্রস্তাবিত)'], ['match', 'ফাইল/সাইটের ক্যাটাগরির নাম মিলিয়ে বসান'], ['one', 'সব পণ্য নিচের একটা ক্যাটাগরিতে'], ['none', 'ক্যাটাগরি ছাড়া']], 'auto', { 'data-imp-opt': 'cat_mode' }),
    'স্বয়ংক্রিয় হলে নাম চেনা না গেলে ফাইলের ক্যাটাগরি, তারপর পাশের ক্যাটাগরি নেওয়া হবে।')}{' '}{ui.field('না মিললে / একটা ক্যাটাগরি', ui.select('imp_cat_id', [['', 'কোনোটি না'], ...ui.catOpts(categories)], '', { 'data-imp-opt': 'category_id' }))}</div>{ui.check('imp_create_cat', false, 'ক্যাটাগরির নাম না মিললে সেই নামে নতুন ক্যাটাগরি তৈরি করুন')}<div className="field-row">{ui.field('স্টকের সংখ্যা না থাকলে কয়টা ধরবেন', ui.input('imp_stock', 10, { type: 'number', min: 0, 'data-imp-opt': 'default_stock' }), '"স্টকে নেই" লেখা পণ্য ০ ধরা হবে।')}{' '}{ui.field('আগে একবার আনা পণ্য আবার পেলে', ui.select('imp_existing', [['skip', 'বাদ দিন (আবার আনবে না)'], ['update', 'বিক্রির দাম আপডেট করুন (স্টক বদলাবে না)']], 'skip', { 'data-imp-opt': 'existing' }))}</div>{ui.check('imp_active', true, 'আমদানি করা পণ্য সাথে সাথে দোকানে দেখাও')}{' '}{ui.check('imp_hide_noimg', true, 'ছবি নেই এমন পণ্য লুকিয়ে রাখুন (পরে ছবি দিয়ে দেখাতে পারবেন)')}</div><div className="form-actions"><button type="button" className="btn btn-lg" data-imp-start="">📥 আমদানি শুরু করুন</button>{' '}<button type="button" className="btn btn-ghost" data-imp-reset="">আবার শুরু থেকে</button></div></section><section className="panel" data-imp-step="3" hidden><h2>ধাপ ৩ — আমদানি হচ্ছে</h2><p className="imp-warn" data-imp-warn="">⏳ কাজ চলার সময় এই পেজটা বন্ধ করবেন না। মাঝপথে বন্ধ হয়ে গেলে আবার একই লিংক/ফাইল দিন — আগে আনা পণ্যগুলো বাদ দিয়ে বাকিগুলো আনবে।</p><div className="imp-bar"><span data-imp-bar=""></span></div><p className="imp-count" data-imp-count=""></p><div className="imp-kpis"><div className="kpi kpi-green"><span className="kpi-label">নতুন যোগ হয়েছে</span><b className="kpi-value" data-imp-k="added">০</b></div><div className="kpi kpi-blue"><span className="kpi-label">আপডেট হয়েছে</span><b className="kpi-value" data-imp-k="updated">০</b></div><div className="kpi"><span className="kpi-label">আগেই আছে — বাদ</span><b className="kpi-value" data-imp-k="exists">০</b></div><div className="kpi kpi-alert"><span className="kpi-label">ডুপ্লিকেট — আটকানো</span><b className="kpi-value" data-imp-k="duplicate">০</b></div><div className="kpi kpi-red"><span className="kpi-label">সমস্যা</span><b className="kpi-value" data-imp-k="error">০</b></div></div><div className="form-actions"><button type="button" className="btn btn-ghost" data-imp-pause="">⏸ থামান</button>{' '}<a className="btn" href="/admin/products" data-imp-done="" hidden>সব পণ্য দেখুন</a></div><h3 data-imp-log-title="" hidden>ডুপ্লিকেট আর সমস্যার তালিকা</h3><ul className="dup-list imp-log" data-imp-log=""></ul></section></div>{ui.helpBox('পুরোনো ওয়েবসাইটের ৫০০+ পণ্য কীভাবে আনবেন?', <><ol className="steps-list"><li>পুরোনো সাইটের{' '}<b>Facebook প্রোডাক্ট ফিড লিংক</b>টা কপি করুন (যেটা Facebook ক্যাটালগে দেওয়া আছে)।</li><li>উপরে "🔗 লিংক দিয়ে" ঘরে লিংকটা বসিয়ে{' '}<b>পণ্য খুঁজুন</b>{' '}চাপুন। কয়টা পণ্য পাওয়া গেল আর কোনগুলোতে নাম/দাম/ছবি নেই — সব দেখাবে।</li><li>নিয়মগুলো দেখে{' '}<b>আমদানি শুরু করুন</b>{' '}চাপুন। প্রতিটা পণ্যের ছবি এই সাইটে কপি হবে, ছোট করা হবে, তারপর ডুপ্লিকেট যাচাই করে সেভ হবে।</li><li>৫০০ পণ্যে সাধারণত ১৫-৩০ মিনিট লাগে (ইন্টারনেটের গতির উপর)। পেজটা খোলা রাখুন।</li><li>শেষে "ডুপ্লিকেট" তালিকায় যেগুলো আটকেছে, সেগুলো সত্যিই আলাদা পণ্য হলে পাশের{' '}<b>"তবুও যোগ করুন"</b>{' '}চাপুন।</li></ol><p className="small muted">ফিড লিংক না থাকলে পুরোনো সাইটের হোমপেজ বা{' '}<b>/sitemap.xml</b>{' '}লিংক দিয়ে চেষ্টা করুন। কোনো সাইট নিজের পণ্য পড়তে না দিলে (লগইন লাগলে বা আটকে রাখলে) সেখান থেকে আনা যাবে না — তখন CSV/Excel ফাইল ব্যবহার করুন।</p></>)}</>;
  return ctx.page('পণ্য আমদানি', body, 'product-import');
}

function template(ctx: AdminCtx) {
  const rows = [importer.TEMPLATE_HEADER,
    ['', 'PAM8403 Mini Amplifier Board', 'Generic', '150', '120', '70', '25', 'সার্কিট', 'https://example.com/pam8403.jpg', 'https://example.com/pam8403-2.jpg, https://example.com/pam8403-3.jpg',
      '৫ ভোল্টের ছোট স্টেরিও অ্যামপ্লিফায়ার', 'বিস্তারিত বিবরণ এখানে লিখুন', '', '20 g']];
  return ctx.send(200, csv(rows), 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="product-import-template.csv"' });
}

// ---------------------------------------------------------------- 1. read
function nextPageUrl(u: string | URL, count: number) {
  try {
    const url = new URL(u);
    if (/\/products\.json$/.test(url.pathname) && count >= int(url.searchParams.get('limit'), 30)) {
      url.searchParams.set('page', String(int(url.searchParams.get('page'), 1) + 1)); return url.toString();
    }
    if (/\/wp-json\/wc\/store(\/v1)?\/products$/.test(url.pathname) && count >= int(url.searchParams.get('per_page'), 10)) {
      url.searchParams.set('page', String(int(url.searchParams.get('page'), 1) + 1)); return url.toString();
    }
  } catch (_) { /* ignore */ }
  return null;
}
const PAGE_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,text/csv;q=0.8,*/*;q=0.5';

type ReadUrlProps = {
  follow?: boolean;
};
/** a read page, with where it ended up and the next page of a list */
type ReadResult = Partial<importer.Parsed> & { items: importer.ReadItem[]; finalUrl?: string; next?: string | null };
async function readUrl(u: string, { follow = true }: ReadUrlProps = {}): Promise<ReadResult> {
  const r = await safeFetch(u, { maxBytes: 20 * 1024 * 1024, timeoutMs: follow ? 10000 : 9000, accept: PAGE_ACCEPT });
  if (!r.ok) {
    const why = r.status === 404 ? 'পেজটি পাওয়া যায়নি (404)' : r.status === 403 || r.status === 401 ? 'ওয়েবসাইটটি পড়তে দিচ্ছে না (অনুমতি নেই)' : `ওয়েবসাইট ভুল উত্তর দিয়েছে (${r.status})`;
    return { items: [], error: why + '।' };
  }
  const out: ReadResult = importer.parseContent(r.body, { contentType: r.contentType, baseUrl: r.finalUrl });
  out.finalUrl = r.finalUrl;
  if (out.items.length) {
    out.next = nextPageUrl(r.finalUrl, out.items.length);
    return out;
  }
  // a shop / category page split into pages ("পরের পেজ →"): the next page is read too (owner, 2026-10-23: only the
  // first 25 products of a 300-product shop came)
  if (out.format === 'html' && out.links && out.links.length) out.next = htmlNextPage(r.body.toString('utf8'), r.finalUrl);
  // A whole shop (its home page shows only a few products, or none): the shop's own full product list, else its
  // sitemap — used when it has more than the page itself.
  const home = new URL(r.finalUrl).pathname.replace(/\/+$/, '') === '';
  if (follow && out.format === 'html' && (out.links!.length < 2 || home)) {
    const origin = new URL(r.finalUrl).origin;
    const wc = `${origin}/wp-json/wc/store/v1/products?per_page=100&page=1`;
    const sp = `${origin}/products.json?limit=250&page=1`;
    const maps = [`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`, `${origin}/product-sitemap.xml`];
    const tries = out.shop === 'shopify' ? [sp, ...maps] : out.shop === 'woocommerce' ? [wc, ...maps] : [...maps, wc, sp];
    const have = out.links!.length;
    for (const t of tries) {
      try {
        const sub = await readUrl(t, { follow: false });
        if (sub.items.length || (sub.links && sub.links.length && (sub.links.length > have || sub.format === 'sitemap'))) {
          if (have) sub.notes = [...(sub.notes || []), `হোমপেজে মাত্র ${have}টা পণ্য দেখা যায় — তাই দোকানের পুরো পণ্যের তালিকা থেকে আনা হচ্ছে।`];
          return sub;
        }
      } catch (_) { /* try next */ }
    }
  }
  return out;
}
/** The "next page" of a list page (rel="next", or a link marked "next"), on the same site. */
function htmlNextPage(html: string, base: string): string | null {
  const pats = [/<link[^>]+rel=["']next["'][^>]*href=["']([^"']+)["']/i, /<link[^>]+href=["']([^"']+)["'][^>]*rel=["']next["']/i,
    /<a[^>]+rel=["']next["'][^>]*href=["']([^"']+)["']/i, /<a[^>]+href=["']([^"']+)["'][^>]*rel=["']next["']/i,
    /<a[^>]+class=["'][^"']*\bnext\b[^"']*["'][^>]*href=["']([^"']+)["']/i, /<a[^>]+href=["']([^"']+)["'][^>]*class=["'][^"']*\bnext\b[^"']*["']/i];
  for (const re of pats) {
    const m = re.exec(html);
    if (!m) continue;
    try {
      const u = new URL(m[1].replace(/&amp;/g, '&'), base);
      if (u.origin === new URL(base).origin && u.toString() !== base) return u.toString();
    } catch (_) { /* not a link */ }
  }
  return null;
}
export { htmlNextPage };

async function readApi(ctx: AdminCtx) {
  if (!(await security.hit(db, 'impread:' + ctx.user.id, 4000, 3600))) return ctx.json(429, { error: 'এক ঘণ্টায় অনেক বেশি পড়া হয়েছে, একটু পরে চেষ্টা করুন।' });
  const b = await ctx.body();
  let out: ReadResult;
  let source = '';
  try {
    const file = fields(b.file);
    if (file) {
      const name = str(file.name, 200);
      let buf;
      if (typeof file.base64 === 'string') buf = Buffer.from(file.base64, 'base64');
      else if (typeof file.text === 'string') buf = Buffer.from(file.text, 'utf8');
      if (!buf || !buf.length) return ctx.json(400, { error: 'ফাইলটি খালি।' });
      if (buf.length > FILE_MAX) return ctx.json(400, { error: 'ফাইলটি ৩ MB-এর বেশি বড়। দুই ভাগ করে দিন।' });
      out = importer.parseContent(buf, { name });
      source = '';
    } else {
      const u = str(b.url, 2000);
      if (!u) return ctx.json(400, { error: 'লিংক দিন।' });
      out = await readUrl(/^https?:\/\//i.test(u) ? u : 'https://' + u, { follow: !b.single });
      source = out.finalUrl || u;
    }
  } catch (e) {
    return ctx.json(e instanceof FetchError ? 400 : 500, { error: e instanceof FetchError ? e.message : 'পড়তে গিয়ে সমস্যা হয়েছে।' });
  }
  if (out.error) return ctx.json(400, { error: out.error });
  const items = importer.finish(out.items || [], source);
  // which of these were imported before
  const refs = items.map((i) => neutralRef(i.ref));
  if (refs.length) {
    const have = await db.q<Pick<ProductsRow, 'id' | 'name' | 'sku' | 'import_ref'>>('SELECT id, name, sku, import_ref FROM products WHERE import_ref = ANY($1::text[])', [refs]);
    const map = new Map(have.map((h) => [h.import_ref, h]));
    for (const it of items) { const h = map.get(neutralRef(it.ref)); if (h) it.exists = { id: h.id, name: h.name, sku: h.sku }; }
  }
  return ctx.json(200, {
    format: out.format, items, links: out.links || [], next: out.next || null, notes: out.notes || [],
    columns: out.columns || [], unknownColumns: !!out.unknownColumns,
  });
}

// ---------------------------------------------------------------- 2. picture from the other site
async function imageApi(ctx: AdminCtx) {
  if (!(await security.hit(db, 'impimg:' + ctx.user.id, 10000, 3600))) return ctx.json(429, { error: 'অনেক বেশি ছবি, একটু পরে চেষ্টা করুন।' });
  const u = str(ctx.query.get('u'), 2000);
  try {
    const r = await safeFetch(u, { maxBytes: 12 * 1024 * 1024, timeoutMs: 12000, accept: 'image/webp,image/png,image/jpeg,image/gif;q=0.8,*/*;q=0.3' });
    if (!r.ok) return ctx.json(400, { error: `ছবি পাওয়া যায়নি (${r.status})` });
    // The real first bytes decide: only true pictures pass, never scripts or pages.
    const mime = security.imageKind(r.body);
    if (!mime || mime === 'image/x-icon') return ctx.json(400, { error: 'এটা ছবি না, বা এই ধরনের ছবি চলে না।' });
    return ctx.send(200, r.body, mime, { 'Content-Disposition': 'inline', 'Content-Security-Policy': "default-src 'none'; sandbox" });
  } catch (e) {
    return ctx.json(400, { error: e instanceof FetchError ? e.message : 'ছবি আনা যায়নি।' });
  }
}

// ---------------------------------------------------------------- 3. save one product
function categoryFinder(categories: db.pg.DbRow[]) {
  const byName = new Map<string, unknown>();
  for (const c of categories) {
    byName.set(String(c.name).toLowerCase().trim(), c.id);
    if (c.slug) byName.set(String(c.slug).toLowerCase(), c.id);
  }
  return (text?: unknown) => {
    const first = String(text || '').split(/[,|;]/)[0];
    const parts = first.split(/>|»|\//).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      const id = byName.get(parts[i].toLowerCase());
      if (id) return { id };
    }
    return { name: parts.length ? parts[parts.length - 1].slice(0, 60) : '' };
  };
}

async function saveApi(ctx: AdminCtx) {
  if (!(await security.hit(db, 'impsave:' + ctx.user.id, 8000, 3600))) return ctx.json(429, { error: 'এক ঘণ্টায় অনেক বেশি পণ্য, একটু পরে চেষ্টা করুন।' });
  const b = await ctx.body();
  const it = fields(b.item) || {};
  const opt = fields(b.options) || {};
  // the source as read (used here only to leave its own name and text behind); the shop keeps just a neutral code
  const rawRef = str(it.ref, 300).toLowerCase();
  const ref = neutralRef(rawRef);
  const name = str(stripShopName(str(it.title, 140), rawRef), 140);
  const price = shopPrice(amount(it.price));
  if (!name) return ctx.json(200, { result: 'error', message: 'পণ্যের নাম নেই' });
  if (!(price > 0)) return ctx.json(200, { result: 'error', message: 'দাম নেই' });
  if (priceProblem(price)) return ctx.json(200, { result: 'error', message: `দাম ৳${price} — দোকানে ৳০.৫০ থেকে ৳২০০০ পর্যন্ত পণ্যই রাখা হয়` });
  const images = arr(b.images).map((x) => int(x)).filter((x) => x > 0).slice(0, catalog.MAX_PRODUCT_IMAGES);
  const oldPrice = shopPrice(amount(it.old_price)) > price ? shopPrice(amount(it.old_price)) : null;
  const hasStock = it.stock !== null && it.stock !== undefined && it.stock !== '';
  const stock = hasStock ? Math.max(0, int(it.stock)) : it.in_stock === false ? 0 : Math.max(0, int(opt.default_stock, 10));

  // imported before?
  if (ref) {
    const old = await db.one<Pick<ProductsRow, 'id' | 'name' | 'sku' | 'stock' | 'product_type' | 'price' | 'old_price'>>('SELECT id, name, sku, stock, product_type, price, old_price FROM products WHERE import_ref=$1', [ref]);
    if (old) {
      if (opt.existing !== 'update') return ctx.json(200, { result: 'exists', id: old.id, sku: old.sku, name: old.name });
      await db.tx(async (t) => {
        await catalog.logPriceChange(t, old.id, old, { price, old_price: oldPrice }, ctx.user.id, 'আমদানি');
        await t.query('UPDATE products SET price=$1, old_price=$2, brand=CASE WHEN $3 <> \'\' THEN $3 ELSE brand END, updated_at=now() WHERE id=$4',
          [price, oldPrice, str(it.brand, 60), old.id]);
        if (str(it.brand, 60)) {
          const bid = await catalog.brandIdFor(t, it.brand);
          await t.query('UPDATE products SET brand_id=$1, brand=(SELECT name FROM brands WHERE id=$1) WHERE id=$2', [bid, old.id]);
        }
        // 📒 the stock of a product already in the shop is not overwritten by an import: it changes only through
        // purchases, orders and stock adjustments, so every piece stays accounted for
      });
      await ctx.log('product_edit', 'product', old.id, `আমদানি থেকে দাম আপডেট: ${name}`);
      return ctx.json(200, { result: 'updated', id: old.id, sku: old.sku, name: old.name });
    }
  }

  // 🧹 the copied shop's own text (its FAQ, delivery rules, web address, phone) is left behind (owner, 2026-10-24);
  // a file the owner made himself is taken as written
  const srcHost = rawRef.split('#')[0];
  const fromShop = !!srcHost && srcHost !== 'file';
  const description = fromShop ? cleanDesc(str(it.description, 20000), srcHost).text : str(it.description, 20000);
  const shortDescription = fromShop ? cleanDesc(str(it.short_description, 1000), srcHost).text : str(it.short_description, 1000);
  const youtube = youtubeId(it.youtube) ? str(it.youtube, 300) : '';
  // duplicate guard (same rules as adding a product by hand)
  const allow = !!b.allow_duplicate && ctx.can('dup_override');
  if (ctx.settings.dup_guard !== '0' && !allow) {
    const dup = await dupes.findDuplicates({ name, description, images, product_type: 'single', youtube_url: youtube }, ctx.settings);
    if (dup.blocked) {
      const matches = dup.matches.filter((m) => m.level === 'block').slice(0, 3)
        .map((m) => ({ id: m.id, name: m.name, sku: m.sku, image: m.image, emoji: m.emoji,
          reasons: m.reasons.map((r) => r.replace('নিচের সুইচ চালু করুন', '"তবুও যোগ করুন" চাপুন')) }));
      await ctx.log('product_dup_blocked', 'product', null, `আমদানি: ${name.slice(0, 80)} ≈ ${matches.map((m) => '#' + m.id).join(', ')}`);
      return ctx.json(200, { result: 'duplicate', matches, images });
    }
  }

  // category
  let categoryId = null;
  if (opt.cat_mode === 'one') categoryId = int(opt.category_id) || null;
  else if (opt.cat_mode !== 'none') {
    const categories = await catalog.listCategories();
    const found = categoryFinder(categories)(it.category);
    if (found.id) categoryId = found.id;
    else if (found.name && opt.create_category && categories.length < 200) {
      categoryId = await catalog.saveCategory({ name: found.name, icon: '📦', sort: categories.length, active: true });
      await ctx.log('category_save', 'category', categoryId, `আমদানি: ${found.name}`);
    } else categoryId = int(opt.category_id) || null;
  }

  const active = !!opt.active && !(opt.hide_no_image && !images.length);
  let pid;
  try {
    pid = await catalog.saveProduct({
      name, price, old_price: oldPrice, cost_price: ctx.can('see_cost') ? amount(it.cost_price) : 0,
      short_description: shortDescription, description, brand: str(it.brand, 60),
      category_id: categoryId, stock, images, youtube_url: youtube, weight_g: int(it.weight_g),
      active, featured: false, emoji: '📦', unit: 'পিস', low_stock: 3, product_type: 'single', sku: '',
      allow_duplicate: allow, import_ref: ref,
    }, ctx.user.id);
  } catch (caught) { const e = caught as Caught;
    if (/products_import_ref_uq|duplicate key/i.test(String(e && e.message))) {
      const old = await db.one<Pick<ProductsRow, 'id' | 'name' | 'sku'>>('SELECT id, name, sku FROM products WHERE import_ref=$1', [ref]);
      return ctx.json(200, { result: 'exists', id: old && old.id, sku: old && old.sku, name: old && old.name });
    }
    throw e;
  }
  if (opt.cat_mode === 'auto' || !opt.cat_mode) {
    try { await $services_autocat.apply({ ids: [pid] }); } catch (_) { /* keeps the category chosen above */ }
  }
  const p = await db.one<Pick<ProductsRow, 'sku' | 'slug'>>('SELECT sku, slug FROM products WHERE id=$1', [pid]);
  await ctx.log('product_add', 'product', pid, `আমদানি: ${name.slice(0, 90)}`);
  if (allow) await ctx.log('product_dup_allow', 'product', pid, `ডুপ্লিকেট হলেও আমদানির অনুমতি: ${name.slice(0, 80)}`);
  return ctx.json(200, { result: 'added', id: pid, sku: p && p.sku, active });
}

export const routes = [
    { method: 'GET', path: '/admin/products/import', perm: 'products', handler: page },
    { method: 'GET', path: '/admin/products/import/template.csv', perm: 'products', handler: template },
    { method: 'POST', path: '/admin/api/import/read', perm: 'products', handler: readApi },
    { method: 'GET', path: '/admin/api/import/image', perm: 'products', handler: imageApi },
    { method: 'POST', path: '/admin/api/import/save', perm: 'products', handler: saveApi },
  ];
export { categoryFinder, nextPageUrl, readUrl };
