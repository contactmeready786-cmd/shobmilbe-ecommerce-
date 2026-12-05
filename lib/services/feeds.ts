// Product feeds for Google Merchant Center and Facebook (Meta) Commerce Manager.
// Google spec: https://support.google.com/merchants/answer/7052112
// Meta spec:   https://www.facebook.com/business/help/120325381656392
// The product id in the feeds is the same id the Pixel / GA4 events send, so dynamic ads match correctly.
import * as db from '../db';
import * as $orders from '../models/orders';
import * as $autoseo from './autoseo';
import * as $security from '../security';
import type { Settings, ShopRequest } from '../types';
import type { MediaRow } from '../data/rows';

const CHANNELS: Record<string, { title: number; desc: number; extraImages: number; label: string }> = {
  google: { title: 150, desc: 5000, extraImages: 10, label: 'Google Merchant Center' },
  facebook: { title: 200, desc: 9999, extraImages: 20, label: 'Facebook / Instagram ক্যাটালগ' },
};
const MIN_IMAGE: Record<string, number> = { google: 100, facebook: 500 };

// XML 1.0 can't carry control characters; strip them so the feed never breaks.
function cleanText(v: unknown) {
  return String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
}
function xml(v: unknown) {
  return cleanText(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function csvCell(v?: unknown) {
  const s = cleanText(v).replace(/\r?\n/g, ' ');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function tsvCell(v?: unknown) { return cleanText(v).replace(/[\t\r\n]+/g, ' '); }
function cut(s: string, max: number) {
  const t = String(s || '').trim();
  if (t.length <= max) return t;
  return t.slice(0, max - 1).replace(/\s+\S*$/, '').trim() + '…';
}
// Product descriptions are written in simple markdown; feeds need plain text.
function plainText(md?: unknown) {
  return String(md || '')
    .replace(/^\s*\/p\/\S+\s*$/gm, ' ')               // embedded product cards
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')            // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')          // links -> their text
    .replace(/<[^>]+>/g, ' ')                          // stray html
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')                // headings
    .replace(/^\s*[-*+]\s+/gm, '• ')                   // bullets
    .replace(/(\*\*|__|`|~~)/g, '')                    // bold/code/strike
    .replace(/(^|\s)[*_]([^*_\n]+)[*_](?=\s|$|[.,!?।])/g, '$1$2') // *italic* / _italic_
    .replace(/^\s*>\s?/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function priceStr(n: unknown) { return `${(Math.max(0, Number(n) || 0)).toFixed(2)} BDT`; }

async function loadProducts(settings: Settings) {
  const includeOut = settings.feed_include_out !== '0';
  const rows = await db.q<{ id: number; name: string; slug: string; price: number; old_price: number | null; old_price_auto?: boolean; description: string; short_description: string; image_id: number | null; brand: string; model: string; weight_g: number; product_type: string; sku: string; updated_at: Date; category_name: string | null; stock: number; img_w: number | null; img_h: number | null; img_ik: boolean }>(`
    SELECT p.id, p.name, p.slug, p.price, p.old_price, p.old_price_auto, p.description, p.short_description, p.image_id, p.brand, p.model, p.weight_g,
      p.product_type, p.sku, p.updated_at, c.name AS category_name,
      CASE WHEN p.variant_count > 0 THEN coalesce((SELECT sum(greatest(v.stock,0)) FROM products v WHERE v.parent_id=p.id AND v.active), 0)::int
      WHEN p.product_type='bundle' THEN
        coalesce((SELECT min(c2.stock / greatest(bi.qty,1)) FROM bundle_items bi JOIN products c2 ON c2.id=bi.product_id WHERE bi.bundle_id=p.id), 0)
      ELSE p.stock END AS stock,
      mi.width AS img_w, mi.height AS img_h, (mi.ik_url IS NOT NULL) AS img_ik
    FROM products p LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN media mi ON mi.id=p.image_id
    WHERE p.active AND p.parent_id IS NULL AND NOT p.noindex ORDER BY p.id`);
  // (owner, 2026-12-04) every product in the shop goes to Google Merchant Center and the Facebook catalog — in stock or out
  // of stock ("out_of_stock": no ads, shown again by itself when it is back). Only products switched off or marked
  // "hide from Google" stay out. (The organic pages keep their own rule: catalog COPIED_OUT_SQL.)
  const ids = rows.map((r) => r.id);
  const media = ids.length ? await db.q<Pick<MediaRow, 'id' | 'owner_id'>>(`SELECT id, owner_id FROM media WHERE owner_type='product' AND owner_id = ANY($1::int[]) ORDER BY owner_id, sort, id`, [ids]) : [];
  const imgs = new Map<number | null, number[]>();
  for (const m of media) { if (!imgs.has(m.owner_id)) imgs.set(m.owner_id, []); imgs.get(m.owner_id)!.push(m.id); }
  return rows.map((p) => {
    const all = imgs.get(p.id) || [];
    const main = p.image_id || all[0] || null;
    return { ...p, main_image: main, extra_images: all.filter((x) => x !== main), in_stock: Number(p.stock) > 0, includeOut };
  });
}

/** one shop product, ready for the feeds */
type FeedProduct = Awaited<ReturnType<typeof loadProducts>>[number];
// Which products go in the feed, and why the others are left out (shown in the admin).
function check(p: FeedProduct, channel: string) {
  const problems: string[] = [];
  if (!p.main_image) problems.push('ছবি নেই');
  if (!(Number(p.price) > 0)) problems.push('দাম ০');
  if (!p.includeOut && !p.in_stock) problems.push('স্টকে নেই');
  const warnings: string[] = [];
  const min = MIN_IMAGE[channel];
  if (p.main_image && !p.img_ik && p.img_w && p.img_h && (p.img_w < min || p.img_h < min)) warnings.push(`ছবি ছোট (${p.img_w}×${p.img_h}, কমপক্ষে ${min}×${min} দরকার)`);
  if (!plainText(p.description || p.short_description)) warnings.push('বিবরণ নেই (নাম দিয়ে চালানো হচ্ছে)');
  return { ok: !problems.length, problems, warnings };
}

// 🚫 Words Google's "Guns and Parts" check reads as weapons (owner, 2026-11-14: a rechargeable torch called "Self Defensive"
// was refused). Only the feed text changes — the product page keeps the owner's words.
const WEAPONISH: [RegExp, string][] = [
  [/\s*\b(?:self[\s-]*defen[cs]\w*|tactical)\b\s*/gi, ' '], [/\s*(?:সেলফ\s*ডিফেন্স\S*|আত্মরক্ষা\S*)\s*/g, ' '],
  [/\btrigger\s+board\b/gi, 'decoy board'], [/\btrigger(s|ed|ing)?\b/gi, 'activate$1'],
];
function safeText(s: string) {
  let t = String(s || '');
  for (const [re, to] of WEAPONISH) t = t.replace(re, to);
  return t.replace(/\s{2,}/g, ' ').replace(/\s+([,.।])/g, '$1').trim();
}

// 🏷️ Google refuses titles with sales talk ("Additional text found", owner's Merchant Center 2026-12-04): words like
// "Top Quality", "Best", "Hot Sale" and a phrase repeated again and again (stuffed titles copied from marketplaces) are
// taken out of the FEED title only — the product page keeps the owner's name.
const PROMO = /\b(?:top|best|high|premium|super|good|great|excellent)[\s-]+quality\b|\b(?:hot|best|big|mega|flash)[\s-]+(?:sale|seller|selling|offer|deal)s?\b|\b(?:100%\s*)?(?:original|genuine|authentic)\s+(?:product|quality)\b|\bfree\s+(?:shipping|delivery)\b|\b(?:new\s+arrival|limited\s+offer|discount(?:ed)?|cheap(?:est)?|lowest\s+price|on\s+sale)\b|!+/gi;
export function feedTitle(name: string): string {
  let t = safeText(name).replace(PROMO, ' ').replace(/\s{2,}/g, ' ').trim();
  // the same 2–5 word phrase written again later in the title → kept once
  const words = t.split(' ');
  for (let n = 5; n >= 2; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const key = words.slice(i, i + n).join(' ').toLowerCase();
      for (let j = i + n; j + n <= words.length; j++) {
        if (words.slice(j, j + n).join(' ').toLowerCase() === key) { words.splice(j, n); j--; }
      }
    }
  }
  // a word written twice in a row, or a word used a third time, is noise
  const seen = new Map<string, number>();
  const kept = words.filter((w, i) => {
    const k = w.toLowerCase();
    if (i && k === words[i - 1].toLowerCase()) return false;
    const c = (seen.get(k) || 0) + 1; seen.set(k, c);
    return c < 3 || k.length < 3;
  });
  t = kept.join(' ').replace(/\s*[|,;+-]\s*$/g, '').replace(/^\s*[|,;+-]\s*/g, '').replace(/\s{2,}/g, ' ').trim();
  return t || safeText(name);
}

function item(p: FeedProduct, channel: string, settings: Settings, base: string) {
  const lim = CHANNELS[channel];
  // the shop's automatic crossed-out price is not a past selling price: the feeds get the selling price only (Google
  // treats a made-up "was" price as misrepresentation)
  const sale = !p.old_price_auto && p.old_price && Number(p.old_price) > Number(p.price);
  const brand = cut(p.brand || settings.feed_brand || settings.store_name || 'Generic', channel === 'google' ? 70 : 100);
  const desc = cut(safeText(plainText(p.description) || plainText(p.short_description) || $autoseo.summary(p) || p.name), lim.desc);
  // 🚚 one piece sent outside Dhaka, priced by its weight like checkout does (an owner-typed feed price wins)
  const shipping = settings.feed_shipping && settings.feed_shipping !== 'none' ? Number(settings.feed_shipping) || 0
    : $orders.weightFee({ fee: Number(settings.delivery_outside) || 0, half: Number(settings.delivery_outside_half) || 0, perKg: Number(settings.delivery_outside_kg) || 0 }, Number(p.weight_g) || 0);
  return {
    id: String(p.id),
    title: cut(feedTitle(p.name), lim.title),
    description: desc,
    link: `${base}/p/${encodeURIComponent(p.slug)}`,
    image_link: `${base}/media/${p.main_image}/sq`,
    additional_image_link: p.extra_images.slice(0, lim.extraImages).map((id) => `${base}/media/${id}/sq`),
    availability: channel === 'google' ? (p.in_stock ? 'in_stock' : 'out_of_stock') : (p.in_stock ? 'in stock' : 'out of stock'),
    condition: ['new', 'refurbished', 'used'].includes(settings.feed_condition as string) ? settings.feed_condition : 'new',
    price: priceStr(sale ? p.old_price : p.price),
    sale_price: sale ? priceStr(p.price) : '',
    brand,
    // a real brand + the maker's model/part number is a valid product identifier for Google; otherwise say there is none
    mpn: p.model && p.brand ? cut(p.model, 70) : '',
    identifier_exists: channel === 'google' && !(p.model && p.brand) ? 'no' : '',
    product_type: cut(p.category_name || '', 750),
    google_product_category: String(settings.feed_google_category || '').trim(),
    inventory: channel === 'facebook' ? String(Math.min(999, Math.max(0, Number(p.stock) || 0))) : '', // (a "from supplier" product: 999, never the internal number)
    shipping: channel === 'google' && shipping >= 0 && settings.feed_shipping !== 'none' ? { country: 'BD', service: 'Standard', price: priceStr(shipping) } : null,
    shipping_weight: channel === 'google' && Number(p.weight_g) > 0 ? `${Number(p.weight_g)} g` : '',
    custom_label_0: cut(p.category_name || '', 100),
    custom_label_1: p.product_type === 'bundle' ? 'bundle' : 'single',
  };
}

/** one product line of a feed */
type FeedItem = ReturnType<typeof item>;
function toXml(items: FeedItem[], channel: string, settings: Settings, base: string) {
  const tag = (k: string, v: string | null | undefined) => (v === '' || v === null || v === undefined ? '' : `<g:${k}>${xml(v)}</g:${k}>`);
  const body = items.map((it) => '<item>' + [
    tag('id', it.id), tag('title', it.title), tag('description', it.description), tag('link', it.link),
    tag('image_link', it.image_link), ...it.additional_image_link.map((u) => tag('additional_image_link', u)),
    tag('availability', it.availability), tag('condition', it.condition), tag('price', it.price), tag('sale_price', it.sale_price),
    tag('brand', it.brand), tag('mpn', it.mpn), tag('identifier_exists', it.identifier_exists), tag('product_type', it.product_type),
    tag('google_product_category', it.google_product_category), tag('inventory', it.inventory),
    it.shipping ? `<g:shipping>${tag('country', it.shipping.country)}${tag('service', it.shipping.service)}${tag('price', it.shipping.price)}</g:shipping>` : '',
    tag('shipping_weight', it.shipping_weight), tag('custom_label_0', it.custom_label_0), tag('custom_label_1', it.custom_label_1),
  ].join('') + '</item>').join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
<channel>
<title>${xml(settings.store_name)} — ${xml(CHANNELS[channel].label)}</title>
<link>${xml(base)}</link>
<description>${xml(settings.seo_description || settings.tagline || settings.store_name)}</description>
${body}
</channel>
</rss>
`;
}

function toTable(items: FeedItem[], channel: string, sep: string) {
  const cols = ['id', 'title', 'description', 'availability', 'condition', 'price', 'sale_price', 'link', 'image_link', 'additional_image_link', 'brand', 'mpn']
    .concat(channel === 'google' ? ['identifier_exists', 'product_type', 'google_product_category', 'shipping', 'shipping_weight']
      : ['product_type', 'google_product_category', 'inventory'])
    .concat(['custom_label_0', 'custom_label_1']);
  const cell = sep === '\t' ? tsvCell : csvCell;
  const val = (it: FeedItem, c: string) => {
    if (c === 'additional_image_link') return it.additional_image_link.join(',');
    if (c === 'shipping') return it.shipping ? `${it.shipping.country}::${it.shipping.service}:${it.shipping.price}` : '';
    return it[c as keyof FeedItem] ?? '';
  };
  return [cols.join(sep), ...items.map((it) => cols.map((c) => cell(val(it, c))).join(sep))].join('\n') + '\n';
}

async function build(channel: string, settings: Settings, base: string) {
  const products = await loadProducts(settings);
  const report = { total: products.length, included: 0, excluded: [] as { id: number; name: string; why: string[] }[], warnings: [] as { id: number; name: string; why: string[] }[] };
  const items: FeedItem[] = [];
  for (const p of products) {
    const c = check(p, channel);
    if (!c.ok) { report.excluded.push({ id: p.id, name: p.name, why: c.problems }); continue; }
    if (c.warnings.length) report.warnings.push({ id: p.id, name: p.name, why: c.warnings });
    items.push(item(p, channel, settings, base));
  }
  report.included = items.length;
  return { items, report };
}

// GET /feeds/google.xml?key=…  /feeds/facebook.csv?key=…
type ServeOpts = {
  query: URLSearchParams;
  settings: Settings;
  send: (status: number, body: string, type?: string, extra?: Record<string, string>) => void;
  siteUrl: string;
  req?: ShopRequest;
};
async function serve({ query, settings, send, siteUrl, req }: ServeOpts, channel: string, format: string) {
  const token = settings[`feed_${channel}_token`];
  if (!token || query.get('key') !== token) return send(404, 'Feed not found. Generate the feed link in Admin → মার্কেটিং → প্রোডাক্ট ফিড.', 'text/plain; charset=utf-8');
  const base = siteUrl.replace(/\/+$/, '');
  const { items } = await build(channel, settings, base);
  // who read the feed, and when (once an hour) — shown on Admin → সংযোগের অবস্থা
  try {
    if (await $security.hit(db, 'log:feed:' + channel, 1, 3600)) {
      const ua = String((req && req.headers['user-agent']) || '');
      const who = /Googlebot|Google-|Storebot/i.test(ua) ? 'Google' : /facebook|meta/i.test(ua) ? 'Facebook' : 'কেউ';
      await db.logIntegration(channel + '-feed', 'fetch', true, who, `${items.length}`);
    }
  } catch (_) { /* never block the feed */ }
  const cache = { 'Cache-Control': 'public, max-age=300, s-maxage=900', 'X-Robots-Tag': 'noindex' };
  if (format === 'xml') return send(200, toXml(items, channel, settings, base), 'application/xml; charset=utf-8', cache);
  const sep = format === 'tsv' ? '\t' : ',';
  return send(200, toTable(items, channel, sep), `${format === 'tsv' ? 'text/tab-separated-values' : 'text/csv'}; charset=utf-8`,
    { ...cache, 'Content-Disposition': `inline; filename="${channel}-products.${format}"` });
}

export { serve, build, CHANNELS, plainText, safeText };
