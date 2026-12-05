// 📝 অটো ব্লগ — "দাম তালিকা" (price list) articles written from the shop's own products.
// People in Bangladesh search "<thing> price in BD"; these pages answer exactly that, link to every product,
// and keep Google seeing fresh pages on the site.
//
// • One article for every main category AND (owner, 2026-12-05) for every sub-category with enough products in
//   stock — "এসি রিমোট দাম", "LG এসি রিমোট দাম", "সেন্সর দাম" … New articles come out a few each week
//   (`autoblog_new_week`, default 2), so the blog gets genuinely new pages every week, not only updates.
// • Every article is refreshed with today's prices every week, in place (same link), never duplicated
//   (auto_key = 'price-list:<category id>').
// • A category that no longer has enough products in stock (e.g. ডিজিটাল প্রোডাক্ট, emptied on purpose) gets its
//   article switched to draft by itself (auto_paused) so no stale list stays on the site; it comes back by itself
//   when the category fills again. If the OWNER switches an article to draft in Admin → ব্লগ, it is left alone for good.
import * as db from '../db';
import { bn, slugify, catHref } from '../util';
import * as $seo from './seo';
import type { Settings } from '../types';
import type { BlogCategoriesRow, BlogPostsRow, CategoriesRow, ProductsRow } from '../data/rows';

const REFRESH_DAYS = 7;
const MAX_ROWS = 40;
const MONTHS = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];

const money = (n: number) => '৳' + bn(Math.round(Number(n) || 0).toLocaleString('en-IN'));
const cell = (t?: unknown) => String(t || '').replace(/\|/g, '/').replace(/[\r\n]+/g, ' ').trim();
const int = (v: unknown, def: number, lo: number, hi: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : def;
};

/** owner settings (Admin → অটো মার্কেটিং): least products in stock for an article, new articles per week */
function limits(settings: Settings) {
  return { minStock: int(settings.autoblog_min, 5, 2, 50), perWeek: int(settings.autoblog_new_week, 2, 0, 14) };
}

function monthLabel(d = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { month: `${MONTHS[get('month') - 1]} ${bn(get('year'))}`, date: `${bn(get('day'))} ${MONTHS[get('month') - 1]} ${bn(get('year'))}` };
}

async function blogCategory() {
  const row = await db.one<Pick<BlogCategoriesRow, 'id'>>(`SELECT id FROM blog_categories WHERE slug='price-list'`);
  if (row) return row.id;
  return (await db.one<Pick<BlogCategoriesRow, 'id'>>(`INSERT INTO blog_categories(name, slug, sort) VALUES('দাম তালিকা','price-list',0)
    ON CONFLICT (slug) DO UPDATE SET name=blog_categories.name RETURNING id`))!.id;
}

type BlogCat = Pick<CategoriesRow, 'id' | 'name' | 'slug' | 'parent_id'>;
type BlogItem = Pick<ProductsRow, 'id' | 'name' | 'slug' | 'price' | 'old_price' | 'stock' | 'image_id' | 'category_id'> & { sold: number; sub: string };
type CatGroup = { cat: BlogCat; parent: BlogCat | null; depth: number; label: string; items: BlogItem[]; inStock: number; sold: number };

/** The name people would search: a brand under a remote type becomes "LG এসি রিমোট", "মেয়েদের" becomes "মেয়েদের ফ্যাশন". */
function labelOf(cat: BlogCat, parent: BlogCat | null, depth: number) {
  const name = cat.name.trim();
  if (!parent) return name;
  if (depth >= 2 && /রিমোট/.test(parent.name)) return /রিমোট/.test(name) ? name.replace(/রিমোট/, parent.name) : `${name} ${parent.name}`;
  if (!/[ঀ-৿]/.test(name) || /দের$/.test(name)) return `${name} ${parent.name}`;
  return name;
}

/** "Others" buckets make no sense as an article of their own */
const isCatchAll = (c: BlogCat) => /-other$/.test(c.slug || '') || /^অন্যান্য/.test(c.name.trim());

/** every category (main and sub, any depth) with all the products in it and in its sub-categories */
async function allGroups(): Promise<CatGroup[]> {
  const cats = await db.q<BlogCat>('SELECT id, name, slug, parent_id FROM categories WHERE coalesce(active,true) AND NOT coalesce(noindex,false)');
  const byId = new Map(cats.map((c) => [c.id, c]));
  const products = await db.q<Omit<BlogItem, 'sub'>>(`SELECT id, name, slug, price, old_price, stock, image_id, category_id, coalesce(sold_count,0)::int AS sold
    FROM products WHERE active AND parent_id IS NULL AND price > 0 AND NOT coalesce(noindex,false)`);
  const depthOf = (c: BlogCat) => { let d = 0; for (let x = c; x.parent_id && byId.has(x.parent_id) && d < 10; x = byId.get(x.parent_id)!) d++; return d; };
  const groups = new Map<number, CatGroup>();
  const groupOf = (c: BlogCat) => {
    let g = groups.get(c.id);
    if (!g) {
      const parent = c.parent_id ? byId.get(c.parent_id) || null : null;
      const depth = depthOf(c);
      g = { cat: c, parent, depth, label: labelOf(c, parent, depth), items: [], inStock: 0, sold: 0 };
      groups.set(c.id, g);
    }
    return g;
  };
  for (const p of products) {
    let c = p.category_id === null ? undefined : byId.get(p.category_id);
    let child: BlogCat | null = null; // the step below the category being filled, on the way to the product's own category
    for (let i = 0; c && i < 10; i++) {
      const g = groupOf(c);
      g.items.push({ ...p, sub: child ? child.name : '' });
      if (p.stock > 0) g.inStock++;
      g.sold += p.sold;
      child = c;
      c = c.parent_id ? byId.get(c.parent_id) : undefined;
    }
  }
  return [...groups.values()];
}

/** the categories that get an article now: enough products in stock, no "others" bucket, and no sub-category whose
 *  in-stock products are all in one of its own sub-categories (the narrower article says the same thing better) */
function qualifying(groups: CatGroup[], minStock: number) {
  const ok = groups.filter((g) => g.inStock >= minStock && !isCatchAll(g.cat));
  return ok.filter((g) => g.depth === 0 || !ok.some((x) => x.cat.parent_id === g.cat.id && x.inStock === g.inStock));
}

type Related = { title: string; slug: string };
function article({ cat, label, items }: CatGroup, settings: Settings, related: { parent?: Related; children?: Related[] } = {}) {
  const store = settings.store_name || 'সবমিলবে';
  const { month, date } = monthLabel();
  const inStock = items.filter((p) => p.stock > 0);
  const sorted = [...items].sort((a, b) => Number(b.stock > 0) - Number(a.stock > 0) || b.sold - a.sold || a.price - b.price);
  const rows = sorted.slice(0, MAX_ROWS);
  const prices = inStock.length ? inStock.map((p) => p.price) : items.map((p) => p.price);
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  const cheapest = (inStock.length ? inStock : items).find((p) => p.price === lo);
  const top = [...inStock].sort((a, b) => b.sold - a.sold || Number(Number(b.old_price) > b.price) - Number(Number(a.old_price) > a.price)).slice(0, 3);
  const dhaka = Number(settings.delivery_dhaka) || 60;
  const outside = Number(settings.delivery_outside) || 110;

  const subs = new Map<string, typeof items>();
  for (const p of items) if (p.sub) { if (!subs.has(p.sub)) subs.set(p.sub, []); subs.get(p.sub)!.push(p); }

  const lines = [
    `${label} কিনতে চাইলে দাম এক জায়গায় মিলিয়ে নিন। ${store}-তে এখন ${bn(items.length)}টা ${label} পণ্য আছে, দাম ${money(lo)} থেকে ${money(hi)} পর্যন্ত। নিচের তালিকার দাম শেষবার মিলানো হয়েছে ${date}।`,
    '',
    `## ${label} দামের তালিকা — ${month}`,
    '',
    '| পণ্য | দাম | অবস্থা |',
    '|---|---|---|',
    ...rows.map((p) => `| [${cell(p.name)}](/p/${encodeURIComponent(p.slug)}) | ${money(p.price)}${Number(p.old_price) > p.price ? ` (আগে ${money(p.old_price!)})` : ''} | ${p.stock > 0 ? 'স্টকে আছে' : 'স্টক শেষ'} |`),
    '',
  ];
  if (items.length > rows.length) lines.push(`আরো ${bn(items.length - rows.length)}টা পণ্য দেখুন: [সব ${label}](${catHref(cat.slug)})`, '');
  if (subs.size > 1) {
    lines.push(`## ধরন অনুযায়ী ${label}-এর দাম`, '');
    for (const [name, list] of [...subs.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 12)) {
      const ps = list.map((p) => p.price);
      lines.push(`- **${name}:** ${bn(list.length)}টা পণ্য, ${money(Math.min(...ps))} থেকে ${money(Math.max(...ps))}`);
    }
    lines.push('');
  }
  if (top.length) {
    lines.push(`## সবচেয়ে জনপ্রিয় ${label}`, '');
    for (const p of top) lines.push(`/p/${p.slug}`);
    lines.push('');
  }
  const kids = (related.children || []).slice(0, 15);
  if (kids.length || related.parent) {
    lines.push('## আরো দাম তালিকা', '');
    for (const r of kids) lines.push(`- [${cell(r.title.split(' — ')[0])}](/blog/${encodeURIComponent(r.slug)})`);
    if (related.parent) lines.push(`- [${cell(related.parent.title.split(' — ')[0])}](/blog/${encodeURIComponent(related.parent.slug)})`);
    lines.push('');
  }
  lines.push('## কেনার আগে যা দেখে নেবেন', '',
    '- পণ্যের মডেল নম্বর আর বিবরণ মিলিয়ে নিন — বিশেষ করে রিমোট, পার্টস আর বদলি জিনিসের ক্ষেত্রে।',
    '- পণ্যের পেজে সব ছবি আর ভিডিও (থাকলে) দেখে নিন।',
    `- কোনটা লাগবে বুঝতে না পারলে পুরোনো জিনিসের ছবি WhatsApp-এ পাঠান${settings.whatsapp ? ` (${settings.whatsapp})` : ''} — আমরা মিলিয়ে দেব।`,
    '',
    '## প্রশ্ন ও উত্তর', '',
    `**ডেলিভারি চার্জ কত?** ঢাকার ভেতরে ${money(dhaka)}, ঢাকার বাইরে ${money(outside)}। সারা বাংলাদেশে হোম ডেলিভারি হয়।`, '',
    '**টাকা কখন দেব?** ক্যাশ অন ডেলিভারি — পণ্য হাতে পেয়ে টাকা দিতে পারবেন।', '',
    cheapest ? `**সবচেয়ে কম দামে কোনটা পাওয়া যায়?** ${cheapest.name} — মাত্র ${money(cheapest.price)}।` : '', '',
    `**দাম কি বদলায়?** হ্যাঁ, বাজার অনুযায়ী দাম বদলাতে পারে। এই তালিকা প্রতি সপ্তাহে নিজে থেকে আপডেট হয়; সবচেয়ে সঠিক দাম পণ্যের পেজে।`);

  const title = `${label} দাম বাংলাদেশে (${month}) — ${label} Price in BD`;
  return {
    title: title.slice(0, 160),
    excerpt: `${label}-এর ${bn(items.length)}টা পণ্যের দাম এক জায়গায় — ${money(lo)} থেকে ${money(hi)}। ক্যাশ অন ডেলিভারি, সারা দেশে হোম ডেলিভারি।`.slice(0, 500),
    content: lines.join('\n').replace(/\n{3,}/g, '\n\n'),
    seo_title: `${label} Price in BD ${month} — দাম তালিকা`.slice(0, 120),
    seo_description: `${label}-এর সর্বশেষ দাম: ${money(lo)} থেকে ${money(hi)}। ${bn(items.length)}টা পণ্য, ক্যাশ অন ডেলিভারি, ঢাকায় ডেলিভারি ${money(dhaka)}।`.slice(0, 300),
    cover_id: (top[0] || rows[0] || {}).image_id || null,
  };
}

type Existing = Pick<BlogPostsRow, 'id' | 'title' | 'slug' | 'status' | 'updated_at' | 'created_at' | 'auto_key'> & { auto_paused: boolean };
type Done = { id: number; title: string; updated?: boolean; created?: boolean; paused?: boolean; resumed?: boolean };
type RunOpts = { force?: boolean; max?: number };

// Refresh / pause / write the articles that are due (at most `max` written per call, so a wake-up stays short).
async function run(settings: Settings, { force = false, max = 2 }: RunOpts = {}) {
  if (!force && settings.autoblog_on !== '1') return { off: true };
  const { minStock, perWeek } = limits(settings);
  const all = await allGroups();
  if (!all.some((g) => g.items.length)) return { none: true }; // no products read at all — never pause anything on that
  const ok = qualifying(all, minStock);
  const okIds = new Set(ok.map((g) => g.cat.id));
  const existing = await db.q<Existing>(`SELECT id, title, slug, status, updated_at, created_at, auto_key, coalesce(auto_paused,false) AS auto_paused
    FROM blog_posts WHERE auto_key LIKE 'price-list:%'`);
  const byKey = new Map(existing.map((e) => [e.auto_key!, e]));
  const done: Done[] = [];

  // 1. a published article whose category no longer has enough products in stock → draft by itself (not a write)
  for (const e of existing) {
    if (e.status !== 'published' || okIds.has(Number(e.auto_key!.split(':')[1]))) continue;
    await db.q(`UPDATE blog_posts SET status='draft', auto_paused=true WHERE id=$1 AND status='published'`, [e.id]);
    e.status = 'draft'; e.auto_paused = true;
    done.push({ id: e.id, title: e.title, paused: true });
  }

  const slugOf = (catId: number | null) => {
    const e = catId === null ? undefined : byKey.get(`price-list:${catId}`);
    return e && e.status === 'published' ? { title: e.title, slug: e.slug } : undefined;
  };
  const relatedOf = (g: CatGroup) => ({
    parent: slugOf(g.cat.parent_id),
    children: ok.filter((x) => x.cat.parent_id === g.cat.id).map((x) => slugOf(x.cat.id)).filter((x): x is Related => !!x),
  });
  let writes = 0;
  const written: number[] = [];

  // 2. existing articles: brought back if paused by the shop, refreshed when a week old (or every time when forced)
  for (const g of ok) {
    if (writes >= max) break;
    const e = byKey.get(`price-list:${g.cat.id}`);
    if (!e) continue;
    if (e.status !== 'published' && !e.auto_paused) continue; // the owner switched it off
    const resume = e.status !== 'published';
    if (!resume && !force && Date.now() - new Date(e.updated_at).getTime() < REFRESH_DAYS * 864e5) continue;
    const a = article(g, settings, relatedOf(g));
    await db.q(`UPDATE blog_posts SET title=$1, excerpt=$2, content=$3, seo_title=$4, seo_description=$5, cover_id=coalesce($6, cover_id),
      status='published', auto_paused=false, published_at=CASE WHEN $8 THEN now() ELSE published_at END, updated_at=now() WHERE id=$7`,
    [a.title, a.excerpt, a.content, a.seo_title, a.seo_description, a.cover_id, e.id, resume]);
    e.status = 'published'; e.title = a.title;
    done.push({ id: e.id, title: a.title, ...(resume ? { resumed: true } : { updated: true }) });
    written.push(e.id);
    writes++;
  }

  // 3. new articles: main categories first, then the sub-categories that sell and stock the most — a few per week
  // (only sub-category articles use the week's room: a main category's article is written as soon as it qualifies)
  const depthById = new Map(all.map((g) => [g.cat.id, g.depth]));
  const thisWeek = existing.filter((e) => Date.now() - new Date(e.created_at).getTime() < 7 * 864e5
    && (depthById.get(Number(e.auto_key!.split(':')[1])) ?? 1) > 0).length;
  let room = Math.max(0, perWeek - thisWeek);
  const fresh = ok.filter((g) => !byKey.has(`price-list:${g.cat.id}`))
    .sort((a, b) => Number(a.depth > 0) - Number(b.depth > 0) || b.sold - a.sold || b.inStock - a.inStock || a.cat.id - b.cat.id);
  if (fresh.length && (room > 0 || fresh.some((g) => g.depth === 0))) {
    const catId = await blogCategory();
    for (const g of fresh) {
      if (writes >= max) break;
      if (g.depth > 0 && room <= 0) break; // a new main category is always written; sub-categories wait for their week
      const a = article(g, settings, relatedOf(g));
      const slug = await db.uniqueSlug('blog_posts', `${slugify(g.cat.slug || g.label) || 'category'}-price-in-bd`);
      const row = await db.one<Pick<BlogPostsRow, 'id'>>(`INSERT INTO blog_posts(title, slug, category_id, excerpt, content, cover_id, status, published_at, seo_title, seo_description, auto_key)
        VALUES($1,$2,$3,$4,$5,$6,'published',now(),$7,$8,$9) ON CONFLICT (auto_key) WHERE auto_key IS NOT NULL DO NOTHING RETURNING id`,
      [a.title, slug, catId, a.excerpt, a.content, a.cover_id, a.seo_title, a.seo_description, `price-list:${g.cat.id}`]);
      if (!row) continue; // written by another wake-up at the same moment
      byKey.set(`price-list:${g.cat.id}`, { id: row.id, title: a.title, slug, status: 'published', updated_at: new Date(), created_at: new Date(), auto_key: `price-list:${g.cat.id}`, auto_paused: false });
      done.push({ id: row.id, title: a.title, created: true });
      written.push(row.id);
      writes++;
      if (g.depth > 0) room--;
    }
  }

  if (done.length) {
    // tell Google / Bing right away when IndexNow is set up (a draft's link answers 404, which tells them it went)
    try {
      const rows = await db.q<Pick<BlogPostsRow, 'slug'>>('SELECT slug FROM blog_posts WHERE id = ANY($1::int[])', [done.map((d) => d.id)]);
      await $seo.indexNowPing(settings.site_url || 'https://shobmilbe.com', ['/blog', ...rows.map((r) => `/blog/${r.slug}`)]);
    } catch (_) { /* Google finds them through the sitemap anyway */ }
  }
  return { done, waiting: fresh.length - done.filter((d) => d.created).length };
}

async function list() {
  return db.q<Pick<BlogPostsRow, 'id' | 'title' | 'slug' | 'status' | 'updated_at' | 'created_at'> & { auto_paused: boolean }>(`SELECT id, title, slug, status, updated_at, created_at, coalesce(auto_paused,false) AS auto_paused
    FROM blog_posts WHERE auto_key IS NOT NULL ORDER BY created_at DESC, title`).catch(() => []);
}

/** how many categories still wait for their first article (for the admin page) */
async function waiting(settings: Settings) {
  const { minStock } = limits(settings);
  const ok = qualifying(await allGroups(), minStock);
  const have = new Set((await db.q<{ auto_key: string }>(`SELECT auto_key FROM blog_posts WHERE auto_key LIKE 'price-list:%'`)).map((r) => r.auto_key));
  return ok.filter((g) => !have.has(`price-list:${g.cat.id}`)).length;
}

export { run, list, article, waiting, labelOf, qualifying, limits };
export type { CatGroup };
