// Admin → স্টোর ডিজাইন → হোমপেজের সারি: the owner's own rows on the home page — add, edit, switch on/off,
// move up/down among all rows (built-in ones too) and delete (to the recycle bin).
import { Val, attrValue, jsxList } from '../react/html';
import { int, bn, list as asList } from '../util';
import * as db from '../db';
import * as ui from './ui';
import * as H from '../models/homerows';
import * as catalog from '../models/catalog';
import * as $design from './design';
import type { AdminCtx, RouteMatch } from '../types';
import type { BrandsRow, HomeRowsRow } from '../data/rows';

const BASE = '/admin/design/rows';
// The list of rows lives on "লোগো, রং ও হোমপেজ" — this file only makes / edits / deletes the owner's own rows.
const HOME = '/admin/design';

// Built-in rows (same names as on "লোগো, রং ও হোমপেজ").
function builtIns() { return $design.SECTIONS; }

async function allLabels() {
  const own = await H.list();
  const labels: Record<string, unknown> = { ...builtIns() };
  for (const r of own) labels[H.keyOf(r.id)] = `✨ ${r.title}`;
  return { labels, own };
}


async function saveOrder(ctx: AdminCtx) {
  const b = await ctx.body();
  const { labels } = await allLabels();
  const order = asList(b.section_order);
  const on = asList(b.section_on);
  await db.setSetting('home_sections', JSON.stringify(order.filter((k) => labels[String(k)] && on.includes(k))));
  await ctx.log('settings', 'design', null, 'হোমপেজের সারির ক্রম');
  return ctx.back(HOME, 'saved');
}

async function form(ctx: AdminCtx, m: RouteMatch | null) {
  const id = m ? int(m[1]) : 0;
  const r = id ? await H.get(id) : null;
  if (id && !r) return ctx.fail(HOME, 'সারিটা পাওয়া যায়নি।');
  if (ctx.method === 'POST') {
    const b = await ctx.body();
    const { row, missing } = await H.save(id, b);
    if (!id) {
      // a new row goes on the home page straight away, at the end
      const list = db.jsonSetting<string[]>(ctx.settings, 'home_sections', []);
      if (!list.includes(H.keyOf(row!.id))) await db.setSetting('home_sections', JSON.stringify([...list, H.keyOf(row!.id)]));
    }
    await ctx.log(id ? 'home_row_edit' : 'home_row_add', 'home_row', row!.id, row!.title);
    if (missing.length) return ctx.fail(`${BASE}/${row!.id}`, `সেভ হয়েছে, কিন্তু এই SKU গুলো পাওয়া যায়নি: ${missing.join(', ')}`);
    return ctx.back(`${BASE}/${row!.id}`, 'saved');
  }
  const v: Partial<HomeRowsRow> = r || { title: '', sub: '', source: 'category', ref: '', sort: 'popular', lim: 16, badge: '', style: 'rail', in_stock_only: false, product_ids: [] };
  const [cats, brands, skus, preview] = await Promise.all([
    catalog.listCategories({ includeInactive: false }),
    db.q<Pick<BrandsRow, 'id' | 'name'>>('SELECT id, name FROM brands ORDER BY name').catch(() => []),
    H.skusOf(v.product_ids),
    r ? H.productsFor(r, {}).catch(() => []) : [],
  ]);
  const show = (src: string) => ({ 'data-show-when': `source=${src}` });
  const body = <><h1>{(r ? "✏️ সারি এডিট" : "➕ নতুন সারি")}</h1>{ui.flash(ctx.flash)}<p><a href={attrValue(HOME)}>← লোগো, রং ও হোমপেজ (সব সারি)</a></p><form method="post" className="form panel" data-row-form="">{ui.field('সারির নাম (হোমপেজে বড় করে দেখাবে)', ui.input('title', v.title, { required: true, maxlength: 80, placeholder: 'যেমন: 🔥 শীতের অফার' }))}{' '}{ui.field('নামের নিচে ছোট লেখা (ঐচ্ছিক)', ui.input('sub', v.sub, { maxlength: 160, placeholder: 'যেমন: সীমিত সময়ের জন্য' }))}{' '}{ui.field('কোন পণ্য দেখাবে', ui.select('source', Object.entries(H.SOURCES), v.source))}<div {...show('category')}>{ui.field('ক্যাটাগরি', ui.select('ref_category', [['', '— বাছুন —'], ...cats.map((c) => [c.slug, `${c.icon || ''} ${c.name}`])], v.source === 'category' ? v.ref : ''))}</div><div {...show('brand')}>{ui.field('ব্র্যান্ড', ui.select('ref_brand', [['', '— বাছুন —'], ...brands.map((x) => [String(x.id), x.name])], v.source === 'brand' ? v.ref : ''))}</div><div {...show('search')}>{ui.field('যে শব্দ নামে/বর্ণনায় আছে', ui.input('ref_search', v.source === 'search' ? v.ref : '', { maxlength: 60, placeholder: 'যেমন: রিমোট' }))}</div><div {...show('products')}>{ui.field('পণ্যের SKU (কমা দিয়ে, যে ক্রমে লিখবেন সেই ক্রমে দেখাবে)', ui.textarea('skus', skus, { rows: 2, placeholder: 'যেমন: 12, 45, 7, 103' }))}</div><div className="field-row" {...show('price')}>{ui.field('সর্বনিম্ন দাম (৳)', ui.input('min_price', v.min_price ?? '', { type: 'number', step: '0.01', min: 0 }))}{' '}{ui.field('সর্বোচ্চ দাম (৳)', ui.input('max_price', v.max_price ?? '', { type: 'number', step: '0.01', min: 0 }))}</div><div className="field-row">{ui.field('ক্রম', ui.select('sort', Object.entries(H.SORTS), v.sort))}{' '}{ui.field('কয়টা পণ্য', ui.input('lim', v.lim, { type: 'number', min: 4, max: 32, class: 'w-num' }))}{' '}{ui.field('দেখানোর ধরন', ui.select('style', Object.entries(H.STYLES), v.style))}</div>{ui.field('কার্ডের কোণে ছোট লেবেল (ঐচ্ছিক)', ui.input('badge', v.badge, { maxlength: 20, placeholder: 'যেমন: হট' }))}{' '}{ui.check('in_stock_only', v.in_stock_only, 'শুধু স্টকে থাকা পণ্য দেখাও')}{' '}<input type="hidden" name="ref" defaultValue={attrValue(v.ref)} data-ref="" /><div className="form-actions sticky-actions"><button className="btn btn-lg">💾 সেভ করুন</button>{' '}{(r ? <a href="/" target="_blank">দোকানে দেখুন ↗</a> : null)}</div></form>{(r ? <section className="panel"><h2>👀 এই সারিতে এখন যা দেখাচ্ছে ({bn(preview.length)}টি)</h2>{(preview.length ? <div className="row-preview">{jsxList(preview.map((p) => <a className="rp" href={`/admin/products/${attrValue(p.id)}`}><img src={p.image_id ? `/media/${p.image_id}/t` : ''} alt="" loading="lazy" /><span><Val v={p.name} /></span><b><Val v={ui.money(p.price)} /></b></a>))}</div> : ui.empty('এই নিয়মে কোনো পণ্য পাওয়া যাচ্ছে না — ক্যাটাগরি/শব্দ/দাম বদলে দেখুন।'))}</section> : null)}{' '}{(r ? <form method="post" action={`${attrValue(BASE)}/${attrValue(r.id)}/delete`} data-confirm={`"${attrValue(r.title)}" সারিটা মুছবেন? (রিসাইকেল বিনে যাবে)`}><button className="btn btn-sm btn-danger">🗑️ এই সারি মুছুন</button></form> : null)}</>;
  return ctx.page(r ? 'সারি এডিট' : 'নতুন সারি', body, 'design');
}

async function remove(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  await ctx.trash('home_row', id);
  const list = db.jsonSetting<string[]>(ctx.settings, 'home_sections', []).filter((k) => k !== H.keyOf(id));
  await db.setSetting('home_sections', JSON.stringify(list));
  await ctx.log('home_row_delete', 'home_row', id, '');
  return ctx.back(HOME, 'deleted');
}

export const routes = [
    { method: 'GET', path: BASE, perm: 'design', handler: (ctx: AdminCtx) => ctx.back(HOME) },
    { method: 'POST', path: `${BASE}/order`, perm: 'design', handler: saveOrder },
    { method: '*', path: `${BASE}/new`, perm: 'design', handler: (ctx: AdminCtx) => form(ctx, null) },
    { method: '*', path: /^\/admin\/design\/rows\/(\d+)$/, perm: 'design', handler: form },
    { method: 'POST', path: /^\/admin\/design\/rows\/(\d+)\/delete$/, perm: 'design', handler: remove },
  ];
export { allLabels };
