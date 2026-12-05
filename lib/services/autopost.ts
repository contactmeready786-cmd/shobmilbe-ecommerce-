// 🤖 অটো পোস্ট — every day, at the hours the owner picked, the shop posts one of its own products on its
// Facebook page (and Instagram, if linked): the real photo, price, a Bangla caption and the order link.
// It uses the official Facebook Graph API with the page's own token, so nothing is "botted" and the page
// is never at risk. One product is not posted again for 45 days; each weekday leans on a different category.
//
// Runs from the hourly /api/research/tick wake-up. A slot ("2026-10-12 @ 11") is claimed with a unique row
// first, so two wake-ups at the same moment can never post twice.
import * as db from '../db';
import * as md from '../views/md';
import { bn, fetchJson, TZ } from '../util';
import * as C from '../data/fbcontent';
import * as $dupcanon from './dupcanon';
import * as $seo from './seo';
import * as $models_kits from '../models/kits';
import type { Id, Settings, Caught } from '../types';
import type { CategoriesRow, KitsRow, MediaRow, SocialPostsRow, ProductsRow } from '../data/rows';

const GRAPH = 'https://graph.facebook.com/v21.0';
const REPEAT_DAYS = 45;

const money = (n: number) => '৳' + bn(Math.round(Number(n) || 0).toLocaleString('en-IN'));

// Today's date and hour in Dhaka
function dhakaNow(d = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' })
    .formatToParts(d).map((p) => [p.type, p.value]));
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), weekday: wd };
}

function hoursOf(settings: Settings) {
  const hs = String(settings.autopost_hours || '11,20').split(/[,\s]+/).map(Number).filter((h) => Number.isInteger(h) && h >= 0 && h <= 23);
  return [...new Set(hs)].sort((a, b) => a - b).slice(0, 4);
}

function siteBase(settings: Settings) { return String(settings.site_url || 'https://shobmilbe.com').replace(/\/+$/, ''); }

// ---------------------------------------------------------------- picking the product
// Root category of every category (sub-categories post under their main one).
async function rootCategories() {
  const cats = await db.q<Pick<CategoriesRow, 'id' | 'name' | 'parent_id'>>('SELECT id, name, parent_id FROM categories WHERE coalesce(active,true)');
  const byId = new Map(cats.map((c) => [c.id, c]));
  const rootOf = (id: number | null) => { let c = id === null ? undefined : byId.get(id); for (let i = 0; c && c.parent_id && i < 10; i++) c = byId.get(c.parent_id) || c; return c; };
  return { byId, rootOf };
}

/** a product the page can post, with how much it sold and (when picked) its main category's name */
type PostProduct = Pick<ProductsRow, 'id' | 'name' | 'slug' | 'price' | 'old_price' | 'stock' | 'image_id' | 'category_id' | 'short_description' | 'description' | 'brand' | 'featured'>
  & { sold: number; category?: string; name_bn?: string | null };
type PickRow = PostProduct & { last_posted: Date | null };
const ELIGIBLE = `p.active AND p.parent_id IS NULL AND p.stock > 0 AND p.price > 0 AND p.image_id IS NOT NULL AND NOT coalesce(p.noindex,false)`;

// 🎯 What to post (owner, 2026-12-05): 41 posts in a week brought 1 visitor, while Google visitors kept opening the
// same kind of things (TV remotes). So by default ("demand", Admin → Auto marketing → "Which products to post") a
// product is picked by what people really want: its page views in the last 60 days, how many of its main category's
// pages were viewed, sales, an offer, the profit margin (when the buying price is known) — with a little chance so
// it never repeats itself — and never the same main category as the last two product posts (variety).
// "rotate" = the old way: each weekday one main category, biggest first.
type PickOpts = { exclude?: unknown[]; settings?: Settings | null };
async function pickProduct(weekday: number, { exclude = [], settings = null }: PickOpts = {}) {
  const demand = !settings || settings.autopost_pick !== 'rotate';
  const rows = await db.q<PickRow & { views: number; margin: number }>(`SELECT p.id, p.name, p.name_bn, p.slug, p.price, p.old_price, p.stock, p.image_id, p.category_id, p.short_description, p.description,
      p.brand, coalesce(p.sold_count,0)::int AS sold, coalesce(p.featured,false) AS featured,
      (SELECT max(sp.created_at) FROM social_posts sp WHERE sp.product_id=p.id AND sp.ok) AS last_posted,
      coalesce(v.n,0)::int AS views,
      CASE WHEN coalesce(p.cost_price,0) > 0 AND p.price > p.cost_price THEN ((p.price - p.cost_price) * 100.0 / p.price)::float ELSE 0 END AS margin
    FROM products p
    LEFT JOIN (SELECT product_id, count(*) AS n FROM page_views WHERE product_id IS NOT NULL AND created_at > now() - interval '60 days' GROUP BY product_id) v ON v.product_id = p.id
    WHERE ${ELIGIBLE}`);
  if (!rows.length) return null;
  const { rootOf } = await rootCategories();
  const cutoff = Date.now() - REPEAT_DAYS * 864e5;
  // the same product listed twice ("…-2"): only its main page is posted
  const copies = await $dupcanon.copies().catch(() => new Map<string, string>());
  const usable = rows.filter((p) => !exclude.includes(p.id) && !copies.has(p.slug));
  let pool = usable.filter((p) => !p.last_posted || new Date(p.last_posted).getTime() < cutoff);
  if (!pool.length) pool = usable; // everything was posted lately: start the round again
  if (!pool.length) return null;
  // the weekday picks the main category (biggest categories first), so the page shows a different kind of thing each day
  const groups = new Map<number, { name: string; items: (typeof pool)[number][]; views: number }>();
  for (const p of rows) { // category demand counts every product's views, posted or not
    const root = rootOf(p.category_id);
    const key = root ? root.id : 0;
    if (!groups.has(key)) groups.set(key, { name: root ? root.name : '', items: [], views: 0 });
    groups.get(key)!.views += p.views;
  }
  for (const p of pool) { const root = rootOf(p.category_id); groups.get(root ? root.id : 0)!.items.push(p); }
  const filled = [...groups.entries()].filter(([, g]) => g.items.length);
  if (!demand) {
    const ordered = filled.map(([, g]) => g).sort((a, b) => b.items.length - a.items.length);
    const group = ordered[weekday % ordered.length];
    const score = (p: PickRow) => (Number(p.old_price) > p.price ? 3 : 0) + Math.min(p.sold, 20) / 4 + (p.featured ? 2 : 0) + (p.last_posted ? 0 : 1.5) + Math.random() * 4;
    const best = group.items.map((p) => ({ p, s: score(p) })).sort((a, b) => b.s - a.s)[0].p;
    best.category = group.name;
    return best;
  }
  // the main categories of the last two product posts on the page are left out this time (if anything else is left)
  const lastCats = (await db.q<{ category_id: number | null }>(`SELECT p.category_id FROM social_posts sp JOIN products p ON p.id = sp.product_id
      WHERE sp.ok AND sp.kind = 'product' AND sp.channel <> 'claim' ORDER BY sp.created_at DESC LIMIT 2`).catch(() => []))
    .map((r) => { const root = rootOf(r.category_id); return root ? root.id : 0; });
  const allViews = filled.reduce((n, [, g]) => n + g.views, 0) || 1;
  let candidates = filled.filter(([id]) => !lastCats.includes(id));
  if (!candidates.length) candidates = filled;
  const score = (p: (typeof pool)[number], catShare: number) => (Number(p.old_price) > p.price ? 2 : 0) + Math.min(p.sold, 20) / 2
    + Math.min(p.views, 30) / 3 + catShare * 8 + Math.min(p.margin, 60) / 20 + (p.featured ? 1.5 : 0) + (p.last_posted ? 0 : 1) + Math.random() * 3;
  let best: { p: (typeof pool)[number]; s: number; cat: string } | null = null;
  for (const [, g] of candidates) {
    const share = g.views / allViews;
    for (const p of g.items) { const s = score(p, share); if (!best || s > best.s) best = { p, s, cat: g.name }; }
  }
  if (!best) return null;
  best.p.category = best.cat;
  return best.p;
}

// ---------------------------------------------------------------- the caption
const OPENERS = [
  (p: { name: string }) => `🔥 ${p.name}`,
  (p: { name: string }) => `✨ নতুন করে দেখুন — ${p.name}`,
  (p: { name: string }) => `👉 ${p.name}`,
  (p: { name: string }) => `🛒 আজকের পছন্দ: ${p.name}`,
  (p: { name: string }) => `📦 স্টকে আছে — ${p.name}`,
];
function hashtags(p: { category?: string; brand: string }, settings: Settings) {
  const tag = (t: string) => '#' + String(t || '').replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
  const list = [tag(settings.store_name || 'সবমিলবে'), '#shobmilbe', p.category ? tag(p.category) : '', p.brand && !/^(made\s*in|china|chinese|generic|no\s*brand|unbranded|চায়না|চাইনিজ)/i.test(String(p.brand).trim()) ? tag(p.brand) : '', '#OnlineShopBD', '#CashOnDelivery'];
  return [...new Set(list.filter((t) => t.length > 2))].slice(0, 6).join(' ');
}
// 🪝 The first line: the problem the product solves, in the buyer's words (owner, 2026-12-05). The owner edits the list
// on Admin → Auto marketing → "Opening lines": one per line, "word | word = the line"; the first line whose word is
// in the product's name or category is used.
const DEFAULT_HOOKS = [
  'রিমোট কন্ট্রোল | tv remote | ac remote | টিভি রিমোট | এসি রিমোট = 📺 টিভি/এসির রিমোট নষ্ট বা হারিয়ে গেছে? পুরনো রিমোটের ছবি ইনবক্সে পাঠান — মিলিয়ে দেব।',
  'arduino | esp32 | esp8266 | module | মডিউল = 💡 প্রজেক্ট বানাচ্ছেন? দরকারি মডিউল এক পিস থেকেই নিন।',
  'sensor | সেন্সর = 🤖 প্রজেক্টে সেন্সর লাগবে? মার্কেটে না ঘুরে ঘরে বসেই নিন।',
  'solder | flux | সোল্ডার = 🔧 সোল্ডারিংয়ের কাজ? দরকারি জিনিস এক জায়গায়।',
  'poly | packaging | zipper | zip lock | প্যাকেজিং = 📦 অনলাইনে বিক্রি করেন? পার্সেলের প্যাকেজিং এখানেই, যত পিস দরকার।',
  'trimmer | ট্রিমার = ✂️ সেলুনে না গিয়ে ঘরেই গ্রুমিং।',
  'battery | charger | ব্যাটারি | চার্জার = 🔋 চার্জ নিয়ে আর চিন্তা নয়।',
  'resistor | capacitor | led | diode | transistor | ic | রেজিস্টর | ক্যাপাসিটর = 🔌 একটা পার্টসের জন্য মার্কেটে যেতে হবে না — যত পিস দরকার, তত পিস।',
].join('\n');
function hooksOf(settings: Settings): { words: string[]; line: string }[] {
  const raw = settings.autopost_hooks === undefined || settings.autopost_hooks === null ? DEFAULT_HOOKS : String(settings.autopost_hooks);
  return raw.split('\n').map((l) => { const i = l.indexOf('='); if (i < 1) return null;
    const words = l.slice(0, i).split('|').map((w) => w.trim().toLowerCase()).filter(Boolean); const line = l.slice(i + 1).trim();
    return words.length && line ? { words, line } : null; }).filter((x): x is { words: string[]; line: string } => !!x).slice(0, 40);
}
function hook(p: { name: string; name_bn?: string | null; category?: string }, settings: Settings): string {
  const hay = ` ${[p.name, p.name_bn || '', p.category || ''].join(' ').toLowerCase()} `;
  for (const h of hooksOf(settings)) {
    // a short Latin word ("ic", "led") must be a whole word; Bangla words and longer words may be part of one
    if (h.words.some((w) => (/^[a-z0-9 ]{1,3}$/.test(w) ? new RegExp(`[^a-z0-9]${w}[^a-z0-9]`).test(hay) : hay.includes(w)))) return h.line;
  }
  return '';
}
/** Facebook shows link posts to the fewest people, so by default the order link goes in the first comment */
function linkInComment(settings: Settings) { return settings.autopost_link_comment !== '0'; }
function productLinkFor(p: { slug: string }, settings: Settings, channel: string) {
  return `${siteBase(settings)}/p/${encodeURIComponent(p.slug)}?utm_source=${channel}&utm_medium=social&utm_campaign=autopost`;
}
function caption(p: PostProduct, settings: Settings, channel = 'facebook') {
  const name = $seo.cleanName(p.name); // "Product details of …" copied from other shops never shows
  const bnName = String(p.name_bn || '').trim();
  const open = OPENERS[(p.id + new Date().getDate()) % OPENERS.length]({ name: bnName && bnName !== name ? `${bnName}\n(${name})` : name });
  const hookLine = hook(p, settings);
  // copied descriptions often just repeat the product name ("<name> <name> …"): take those repeats out
  const flat = (t: string) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  let about = md.plain(p.short_description || p.description || '', 400).replace(/\s+/g, ' ').trim();
  const nameFlat = flat(name);
  for (let i = 0; i < 3 && nameFlat; i++) {
    const words = about.split(' ');
    let n = 0;
    let acc = '';
    while (n < words.length && acc.length < nameFlat.length) { acc = flat(words.slice(0, n + 1).join(' ')); n++; }
    if (acc !== nameFlat) break;
    about = words.slice(n).join(' ').replace(/^[\s,.:;|–-]+/, '');
  }
  if (flat(about).length < 15) about = '';
  const aboutCut = about.length > 220 ? about.slice(0, 220).replace(/\s+\S*$/, '') + '…' : about;
  const old = Number(p.old_price);
  const offer = old > p.price ? `💰 দাম: ${money(p.price)} (আগে ${money(old)} — ${bn(Math.round(((old - p.price) * 100) / old))}% ছাড়)` : `💰 দাম: ${money(p.price)}`;
  const stockNote = p.stock <= 5 ? `⚠️ স্টক সীমিত — মাত্র ${bn(p.stock)}টা আছে` : '';
  const dhaka = Number(settings.delivery_dhaka) || 60;
  const outside = Number(settings.delivery_outside) || 110;
  const link = productLinkFor(p, settings, channel);
  const phone = settings.whatsapp || settings.phone || '';
  const inComment = channel === 'facebook' && linkInComment(settings);
  const lines = [
    hookLine || null, hookLine ? '' : null,
    open, '',
    aboutCut, aboutCut ? '' : null,
    offer, stockNote || null,
    `🚚 সারা বাংলাদেশে হোম ডেলিভারি — ঢাকায় ${money(dhaka)}, ঢাকার বাইরে ${money(outside)}`,
    '✅ ক্যাশ অন ডেলিভারি — পণ্য হাতে পেয়ে টাকা',
    '',
    channel === 'instagram' ? `🛍️ অর্ডার করতে প্রোফাইলের লিংকে যান: ${siteBase(settings).replace(/^https?:\/\//, '')}`
      : inComment ? '🛍️ অর্ডারের লিংক প্রথম কমেন্টে 👇' : `🛍️ এখনই অর্ডার করুন: ${link}`,
    phone ? `📞 WhatsApp/ফোন: ${phone}` : null,
    '',
    hashtags(p, settings),
  ];
  return lines.filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------------------------------------------------------------- picture link
// Facebook / Instagram fetch the picture themselves, so it has to be a public JPEG link.
async function imageUrl(p: { image_id: unknown; }, settings: Settings) {
  const m = await db.one<Pick<MediaRow, 'ik_url'>>('SELECT ik_url FROM media WHERE id=$1', [p.image_id]).catch(() => null);
  if (m && m.ik_url) return `${m.ik_url}${m.ik_url.includes('?') ? '&' : '?'}tr=f-jpg,w-1080`;
  return `${siteBase(settings)}/media/${p.image_id}`;
}

// ---------------------------------------------------------------- Graph API
type GraphOpts = {
  method?: string;
  params?: Record<string, string>;
  token?: string;
};
/** Facebook's error answer */
type GraphError = { error?: { message?: string; error_user_msg?: string; code?: number } };
/** what most Graph calls answer: the new or asked-for object's id (and name) */
export type GraphObject = { id?: string; post_id?: string; name?: string };
/** a Facebook Graph API call; the caller says what the answer holds (most: an id) */
async function graph<T = GraphObject>(path: string, { method = 'GET', params = {}, token }: GraphOpts): Promise<T> {
  const qs = new URLSearchParams({ ...params, access_token: token as string });
  const url = `${GRAPH}/${path}`;
  const r = method === 'GET'
    ? await fetchJson<T & GraphError>(`${url}?${qs}`, {}, 20000)
    : await fetchJson<T & GraphError>(url, { method, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: qs.toString() }, 30000);
  const err = r.data && r.data.error;
  if (!r.ok || err) {
    const e = new Error((err && (err.error_user_msg || err.message)) || r.text || `HTTP ${r.status}`) as Error & { code?: number | null };
    e.code = err && err.code;
    throw e;
  }
  return r.data as T;
}

// Owner pastes the token from Facebook (and optionally the app id + secret). Works out the page, a
// page token that does not expire, and the linked Instagram account.
type ConnectOpts = {
  token: string;
  appId: string;
  appSecret: string;
  pageId: string;
};
async function connect({ token, appId, appSecret, pageId }: ConnectOpts) {
  let t = String(token || '').trim();
  if (!t) throw new Error('টোকেন দিন।');
  if (appId && appSecret) {
    // a short user token (1 hour) → a long one (60 days); page tokens made from it never expire
    try {
      const ex = await graph<{ access_token?: string }>('oauth/access_token', { token: t, params: { grant_type: 'fb_exchange_token', client_id: appId, client_secret: appSecret, fb_exchange_token: t } });
      if (ex.access_token) t = ex.access_token;
    } catch (caught) { const e = caught as Caught; throw new Error('App ID / App Secret দিয়ে টোকেন লম্বা করা গেল না: ' + e.message); }
  }
  type Page = { id: string; name: string; access_token: string; others?: { id: string; name: string }[] };
  let page: Page | null = null;
  let longLived = !!(appId && appSecret);
  try {
    const acc = await graph<{ data?: Page[] }>('me/accounts', { token: t, params: { fields: 'id,name,access_token,tasks', limit: '50' } });
    const pages = (acc.data || []).filter((x) => x.access_token);
    if (pages.length) page = pages.find((x) => String(x.id) === String(pageId || '')) || pages[0];
    if (pages.length > 1 && !pageId) page!.others = pages.map((x) => ({ id: x.id, name: x.name }));
  } catch (_) { /* not a user token — maybe it is already a page token */ }
  if (!page) {
    const me = await graph<{ id: string; name: string }>('me', { token: t, params: { fields: 'id,name' } });
    page = { id: me.id, name: me.name, access_token: t };
    longLived = false;
  }
  // can we post? (a page token answers this; a wrong token fails here)
  await graph(page.id, { token: page.access_token, params: { fields: 'id,name' } });
  let ig: { id: string; username?: string } | null = null;
  try {
    const r = await graph<{ instagram_business_account?: { id: string; username?: string } }>(page.id, { token: page.access_token, params: { fields: 'instagram_business_account{id,username}' } });
    if (r.instagram_business_account) ig = r.instagram_business_account;
  } catch (_) { /* no Instagram linked */ }
  return { pageId: page.id, pageName: page.name, pageToken: page.access_token, ig, others: page.others || [], longLived };
}

async function postFacebook(p: PostProduct, settings: Settings) {
  const r = await graph(`${settings.autopost_page_id}/photos`, {
    method: 'POST', token: settings.autopost_page_token,
    params: { url: await imageUrl(p, settings), caption: caption(p, settings, 'facebook'), published: 'true' },
  });
  const id = r.post_id || r.id;
  if (id && linkInComment(settings)) await linkComment(String(id), p, settings);
  return id;
}
// the order link as the page's own first comment; if Facebook refuses the comment, the link is added to the post
// itself instead, so a post is never left without a way to order
async function linkComment(postId: string, p: { slug: string; name: string }, settings: Settings) {
  const link = productLinkFor(p, settings, 'facebook');
  try {
    await graph(`${postId}/comments`, { method: 'POST', token: settings.autopost_page_token, params: { message: `🛍️ অর্ডার করুন: ${link}\n🚚 সারা দেশে হোম ডেলিভারি · ক্যাশ অন ডেলিভারি` } });
  } catch (caught) { const e = caught as Caught;
    await db.logIntegration('facebook-autopost', 'link-comment', false, e.message, p.name);
    try {
      const cur = await graph<{ message?: string }>(postId, { token: settings.autopost_page_token, params: { fields: 'message' } });
      const msg = String(cur.message || '').replace('🛍️ অর্ডারের লিংক প্রথম কমেন্টে 👇', `🛍️ এখনই অর্ডার করুন: ${link}`);
      await graph(postId, { method: 'POST', token: settings.autopost_page_token, params: { message: msg.includes(link) ? msg : `${msg}\n\n🛍️ ${link}` } });
    } catch (_) { /* logged above */ }
  }
}

async function postInstagram(p: PostProduct, settings: Settings) {
  const token = settings.autopost_page_token;
  const box = await graph(`${settings.autopost_ig_id}/media`, { method: 'POST', token, params: { image_url: await imageUrl(p, settings), caption: caption(p, settings, 'instagram') } });
  let lastErr = null;
  for (let i = 0; i < 4; i++) { // Instagram needs a few seconds to fetch the picture
    try { const r = await graph(`${settings.autopost_ig_id}/media_publish`, { method: 'POST', token, params: { creation_id: box.id as string } }); return r.id; } catch (e) { lastErr = e; }
    await new Promise((res) => setTimeout(res, 3000));
  }
  throw lastErr || new Error('Instagram পোস্ট হলো না');
}

async function record(slot?: unknown, channel?: unknown, productId?: Id, ok?: unknown, postId?: Id, message?: string, kind = 'product', ref = '') {
  await db.q(`INSERT INTO social_posts(slot, channel, product_id, ok, post_id, message, kind, ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (slot) DO UPDATE SET product_id=EXCLUDED.product_id, ok=EXCLUDED.ok, post_id=EXCLUDED.post_id, message=EXCLUDED.message,
      kind=EXCLUDED.kind, ref=EXCLUDED.ref, created_at=now()`,
  [slot, channel, productId, ok, String(postId || ''), String(message || '').slice(0, 500), kind, String(ref || '').slice(0, 500)]);
}

// ================================================================ 💬 engagement posts (owner, 2026-10-13)
// Product-only pages don't grow: people follow a page that teaches them something or talks with them. So one post
// a day (the first hour picked; with a single hour, every other day) is an engagement post instead, in turn:
//   💡 tip      — a true electronics tip in Bangla (data/fbcontent.js), with the matching part from the shop
//   🧠 quiz     — a part's photo: "what is it?" with 3 choices; the answer comes in the NEXT engagement post
//   ✅ answer   — yesterday's quiz answered, with that part's price and link (people come back to check)
//   ❓ question — a real conversation starter ("what are you building?")
// Pattern: tip, quiz, (answer), tip, question … Facebook demotes "like/share if…" bait, so none of that is used.
//   🛠️ kit      — a project guide (Admin → প্রজেক্ট কিট): what you can build, the parts and the link to the steps
//   🤝 service  — a help offer from the shop (owner, 2026-12-05): "send a photo of your old remote, we'll find the
//                 match". The owner edits these posts (Admin → Auto marketing → "Help posts"); each block may start
//                 with a "ছবি: word, word" line that picks a product photo for it.
const ROTATION = ['tip', 'quiz', 'tip', 'service', 'question', 'kit'];
const DEFAULT_SERVICE = [
  `ছবি: TV Remote, AC Remote
📺 টিভি বা এসির রিমোট নষ্ট হয়ে গেছে, নাকি হারিয়ে গেছে?

কোন রিমোট লাগবে বুঝতে পারছেন না? পুরনো রিমোটের সামনের দিকের একটা পরিষ্কার ছবি ইনবক্সে বা WhatsApp-এ পাঠান — আমরা মিলিয়ে বলে দেব কোনটা আপনার টিভি/এসিতে চলবে, দামসহ।

✅ Singer, Walton, Samsung, Sony, LG সহ নানা ব্র্যান্ডের রিমোট
✅ পণ্য হাতে পেয়ে টাকা (ক্যাশ অন ডেলিভারি)
✅ সারা বাংলাদেশে হোম ডেলিভারি

পরিচিত কারও রিমোট নিয়ে ঝামেলা থাকলে তাকেও জানিয়ে দিতে পারেন। 🙏`,
  `🔎 কোনো ইলেকট্রনিক্স পার্টস খুঁজে পাচ্ছেন না?

পার্টসের মডেল নম্বর লিখে বা একটা ছবি তুলে ইনবক্সে পাঠান। আমাদের কাছে থাকলে দাম জানিয়ে দেব, না থাকলে চেষ্টা করব এনে দিতে।

✅ এক পিস থেকেই কেনা যায়
✅ পণ্য হাতে পেয়ে টাকা
✅ সারা বাংলাদেশে হোম ডেলিভারি`,
].join('\n\n---\n\n');
function servicePosts(settings: Settings): { words: string[]; text: string }[] {
  const raw = settings.autopost_service === undefined || settings.autopost_service === null ? DEFAULT_SERVICE : String(settings.autopost_service);
  return raw.replace(/\r/g, '').split(/\n\s*---\s*\n/).map((b) => b.trim()).filter(Boolean).slice(0, 20).map((b) => {
    const m = /^ছবি\s*:\s*(.+)\n/.exec(b);
    return { words: m ? m[1].split(',').map((w) => w.trim()).filter(Boolean) : [], text: (m ? b.slice(m[0].length) : b).trim() };
  }).filter((x) => x.text);
}

async function lastEngagement() {
  return db.one<Pick<SocialPostsRow, 'kind' | 'ref' | 'product_id' | 'post_id'>>(`SELECT kind, ref, product_id, post_id FROM social_posts WHERE channel='facebook' AND ok AND kind <> 'product' ORDER BY created_at DESC LIMIT 1`).catch(() => null);
}
async function nextKind() {
  const last = await lastEngagement();
  if (last && last.kind === 'quiz') return 'answer';
  const n = (await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM social_posts WHERE channel='facebook' AND ok AND kind IN ('tip','quiz','question','kit','service')`).catch(() => ({ n: 0 })))!.n;
  return ROTATION[n % ROTATION.length];
}
// the item of a list that was used longest ago (never-used first)
async function freshIndex(kind?: unknown, length?: unknown) {
  const used = await db.q<{ ref: string; at: Date }>(`SELECT ref, max(created_at) AS at FROM social_posts WHERE kind=$1 AND ok GROUP BY ref`, [kind]).catch(() => []);
  const at = new Map(used.map((r) => [String(r.ref), new Date(r.at).getTime()]));
  const order = [...Array(length).keys()].sort((a, b) => (at.get(String(a)) || 0) - (at.get(String(b)) || 0) || Math.random() - 0.5);
  return order[0];
}
async function productFor(words?: string[] | null) {
  if (!words || !words.length) return null;
  const like = words.map((w) => '%' + String(w).replace(/[%_]/g, '') + '%');
  return db.one<ProductsRow & { sold: number }>(`SELECT p.*, coalesce(p.sold_count,0)::int AS sold FROM products p WHERE ${ELIGIBLE} AND p.name ILIKE ANY($1::text[])
    ORDER BY coalesce(p.sold_count,0) DESC, random() LIMIT 1`, [like]).catch(() => null);
}
const shortName = (n: string) => { const x = $seo.cleanName(n); return x.length > 70 ? x.slice(0, 70).replace(/\s+\S*$/, '') + '…' : x; };
const productLink = (p: { slug: string }, settings: Settings, campaign: string) => `${siteBase(settings)}/p/${encodeURIComponent(p.slug)}?utm_source=facebook&utm_medium=social&utm_campaign=${campaign}`;
const BN_ABC = ['ক', 'খ', 'গ'];

// Builds the post (text + optional product photo). Nothing is sent here, so the admin page can preview it.
async function buildEngagement(settings: Settings, kind: string) {
  const shop = settings.store_name || 'সবমিলবে';
  const tagLine = `#${String(shop).replace(/[^\p{L}\p{M}\p{N}]+/gu, '')} #shobmilbe #ElectronicsBD #বাংলায়_ইলেকট্রনিক্স`;
  if (kind === 'tip') {
    const i = await freshIndex('tip', C.TIPS.length);
    const tip = C.TIPS[i];
    const p = await productFor(tip.find);
    const text = [`💡 ইলেকট্রনিক্স টিপস`, '', tip.t, '',
      p ? `🔧 এই কাজের পার্টস: ${shortName(p.name)} — ${money(p.price)}\n🛍️ ${productLink(p, settings, 'tip')}` : null,
      '', 'কাজে লাগলে পেজটা ফলো করে রাখুন — প্রতি সপ্তাহে এমন টিপস আসবে। প্রশ্ন থাকলে কমেন্টে লিখুন। 👇', '', tagLine].filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n');
    return { kind, ref: String(i), product: p, text };
  }
  if (kind === 'kit') {
    if (settings.kits_on === '0') return buildEngagement(settings, 'tip');
    const kits = await db.q<Pick<KitsRow, 'id' | 'slug'>>(`SELECT k.id, k.slug FROM kits k WHERE k.active AND k.steps <> ''
      AND EXISTS (SELECT 1 FROM kit_items i JOIN products p ON p.id=i.product_id WHERE i.kit_id=k.id AND p.active)`).catch(() => []);
    if (!kits.length) return buildEngagement(settings, 'tip');
    const used = await db.q<{ ref: string; at: Date }>(`SELECT ref, max(created_at) AS at FROM social_posts WHERE kind='kit' AND ok GROUP BY ref`).catch(() => []);
    const at = new Map(used.map((r) => [String(r.ref), new Date(r.at).getTime()]));
    const pick = kits.sort((a, b) => (at.get(String(a.id)) || 0) - (at.get(String(b.id)) || 0) || Math.random() - 0.5)[0];
    const K = $models_kits;
    const kit = await K.forShop(pick.slug);
    if (!kit || !kit.items.length) return buildEngagement(settings, 'tip');
    const need = kit.items.filter((i) => !i.optional);
    const total = need.reduce((t: number, i) => t + Number(i.product.price) * i.qty, 0);
    const steps = K.stepList(kit);
    const photo: { id?: number; image_id: number | null; name?: string } | null = kit.image_id ? { image_id: kit.image_id } : (kit.items.find((i) => i.product.image_id) || { product: null }).product || null;
    const link = `${siteBase(settings)}/kit/${encodeURIComponent(kit.slug)}?utm_source=facebook&utm_medium=social&utm_campaign=kit`;
    const text = [`🛠️ আজকের প্রজেক্ট: ${kit.title}`, '',
      md.plain(kit.description, 300), '',
      '🔩 যা যা লাগবে:', ...need.slice(0, 8).map((i) => `• ${shortName(i.product.name)}${i.qty > 1 ? ` × ${bn(i.qty)}` : ''}`),
      need.length > 8 ? `• …আরও ${bn(need.length - 8)}টা` : null, '',
      `💰 সব পার্টস মিলিয়ে প্রায় ${money(total)}${kit.level ? ` · 📶 ${kit.level}` : ''}${kit.duration ? ` · ⏱️ ${kit.duration}` : ''}`,
      `📋 ${bn(steps.length)}টি ধাপে বানানোর নিয়ম আর এক চাপে সব পার্টস কার্টে: ${link}`, '',
      'আপনি কী বানাতে চান? কমেন্টে লিখুন — পরের প্রজেক্ট সেটাই হতে পারে। 👇', '', tagLine].filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n');
    return { kind, ref: String(kit.id), product: photo && photo.image_id ? { id: photo.id || null, image_id: photo.image_id, name: photo.name || kit.title } : null, text, kit };
  }
  if (kind === 'service') {
    const list = servicePosts(settings);
    if (!list.length) return buildEngagement(settings, 'tip');
    const i = await freshIndex('service', list.length);
    const post = list[i];
    const p = post.words.length ? await productFor(post.words) : null;
    const phone = settings.whatsapp || settings.phone || '';
    const text = [post.text, '', phone ? `📞 WhatsApp/ফোন: ${phone}` : null, '', tagLine].filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n');
    return { kind, ref: String(i), product: p, text };
  }
  if (kind === 'question') {
    const i = await freshIndex('question', C.QUESTIONS.length);
    return { kind, ref: String(i), product: null, text: `${C.QUESTIONS[i]}\n\n${tagLine}` };
  }
  if (kind === 'quiz') {
    const p = await pickProduct(dhakaNow().weekday, { settings });
    if (!p) return null;
    // two wrong answers: parts from the shop with a different name
    const others = await db.q<Pick<ProductsRow, 'name'>>(`SELECT p.name FROM products p WHERE ${ELIGIBLE} AND p.id <> $1 AND coalesce(p.category_id,0) <> coalesce($2,0) ORDER BY random() LIMIT 6`, [p.id, p.category_id]).catch(() => []);
    const wrong = [...new Set(others.map((o) => shortName(o.name)).filter((n) => n && n !== shortName(p.name)))].slice(0, 2);
    if (wrong.length < 2) return buildEngagement(settings, 'tip');
    const right = Math.floor(Math.random() * 3);
    const choices = [...wrong];
    choices.splice(right, 0, shortName(p.name));
    const text = ['🧠 আজকের কুইজ: ছবির পার্টসটার নাম কী?', '',
      ...choices.map((c, k) => `${BN_ABC[k]}) ${c}`), '',
      'উত্তর কমেন্টে লিখুন (শুধু ক / খ / গ)। সঠিক উত্তর আর এর দাম জানাব পরের পোস্টে — পেজ ফলো করে রাখুন যেন মিস না হয়। 🔔', '', tagLine].join('\n');
    return { kind, ref: JSON.stringify({ right, choices }), product: p, text };
  }
  if (kind === 'answer') {
    const last = await lastEngagement();
    let quiz = null;
    try { quiz = JSON.parse(last!.ref); } catch (_) { quiz = null; }
    const p = last && last.product_id ? await db.one<ProductsRow & { sold: number }>(`SELECT p.*, coalesce(p.sold_count,0)::int AS sold FROM products p WHERE p.id=$1`, [last.product_id]) : null;
    if (!p || !quiz || !p.active) return buildEngagement(settings, 'tip'); // the part was removed meanwhile: skip to a tip
    const text = [`✅ গত কুইজের সঠিক উত্তর: ${BN_ABC[quiz.right]}) ${shortName(p.name)}`, '',
      'যারা ঠিক বলেছেন সবাইকে অভিনন্দন! 🎉', '',
      p.stock > 0 ? `💰 দাম: ${money(p.price)} — স্টকে আছে\n🛍️ অর্ডার: ${productLink(p, settings, 'quiz')}` : 'এই মুহূর্তে স্টকে নেই — শীঘ্রই আসবে।',
      '🚚 সারা দেশে হোম ডেলিভারি, ক্যাশ অন ডেলিভারি', '',
      'পরের কুইজ শীঘ্রই — পেজ ফলো করে রাখুন। 🔔', '', tagLine].join('\n');
    return { kind, ref: 'answer', product: p, text, quizPost: last!.post_id };
  }
  return null;
}

async function postEngagement(settings: Settings, slot: string | null, kindWanted?: string | undefined) {
  const kind = kindWanted || (await nextKind());
  const e = await buildEngagement(settings, kind);
  if (!e) return { error: 'পোস্ট বানানো গেল না (পণ্য নেই)।' };
  const base = slot || `manual:${Date.now()}`;
  try {
    const r = e.product && e.product.image_id
      ? await graph(`${settings.autopost_page_id}/photos`, { method: 'POST', token: settings.autopost_page_token, params: { url: await imageUrl(e.product, settings), caption: e.text, published: 'true' } })
      : await graph(`${settings.autopost_page_id}/feed`, { method: 'POST', token: settings.autopost_page_token, params: { message: e.text } });
    const id = r.post_id || r.id;
    await record(`${base}:fb`, 'facebook', e.product ? e.product.id : null, true, id, '', e.kind, e.ref);
    const ig = await engageInstagram(settings, e, base);
    return { engagement: e.kind, fb: id, product: e.product, ...ig };
  } catch (caught) { const err = caught as Caught;
    await record(`${base}:fb`, 'facebook', e.product ? e.product.id : null, false, '', err.message, e.kind, e.ref);
    await db.logIntegration('facebook-autopost', 'engage', false, err.message, e.kind);
    return { engagement: e.kind, fbError: err.message, product: e.product };
  }
}
// 📸 the same tip / quiz / project post on Instagram too (owner, 2026-11-13: "what goes on Facebook should go on
// Instagram"). Instagram needs a picture, so a text-only post stays on Facebook.
async function engageInstagram(settings: Settings, e: { kind: string; ref: string; text: string; product?: { id: number | null; image_id: unknown } | null }, base: string): Promise<{ ig?: string; igError?: string }> {
  if (settings.autopost_ig !== '1' || !settings.autopost_ig_id || !e.product || !e.product.image_id) return {};
  const text = e.text.replace(/utm_source=facebook/g, 'utm_source=instagram').replace(/পেজটা ফলো করে রাখুন/g, 'অ্যাকাউন্টটা ফলো করে রাখুন').replace(/পেজ ফলো করে রাখুন/g, 'অ্যাকাউন্ট ফলো করে রাখুন').slice(0, 2150);
  try {
    const token = settings.autopost_page_token;
    const box = await graph(`${settings.autopost_ig_id}/media`, { method: 'POST', token, params: { image_url: await imageUrl(e.product, settings), caption: text } });
    let lastErr: unknown = null;
    for (let i = 0; i < 4; i++) {
      await new Promise((res) => setTimeout(res, 3000));
      try {
        const r = await graph(`${settings.autopost_ig_id}/media_publish`, { method: 'POST', token, params: { creation_id: box.id as string } });
        await record(`${base}:ig`, 'instagram', e.product.id, true, r.id, '', e.kind, e.ref);
        return { ig: r.id };
      } catch (err) { lastErr = err; }
    }
    throw lastErr || new Error('Instagram পোস্ট হলো না');
  } catch (caught) { const err = caught as Caught;
    await record(`${base}:ig`, 'instagram', e.product.id, false, '', err.message, e.kind, e.ref);
    await db.logIntegration('instagram-autopost', 'engage', false, err.message, e.kind);
    return { igError: err.message };
  }
}

// Is this slot an engagement one? The first picked hour each day; with only one hour, every other day.
function engagementSlot(settings: Settings, hour: number, day: string) {
  if (settings.autopost_engage === '0') return false;
  const hs = hoursOf(settings);
  if (hs.length > 1) return hour === hs[0];
  const dayNo = Math.floor(new Date(day + 'T00:00:00Z').getTime() / 864e5);
  return dayNo % 2 === 0;
}

// Post one product now. Returns what happened on each channel.
type PostOneOpts = {
  slot?: string;
  productId?: Id | null;
};
/** what posting did on each channel (or why nothing was posted) */
export type PostResult = { error?: string; product?: PostProduct; fb?: string; fbError?: string; ig?: string; igError?: string };
async function postOne(settings: Settings, { slot, productId }: PostOneOpts = {}): Promise<PostResult> {
  const now = dhakaNow();
  const p: PostProduct | null = productId
    ? await db.one<ProductsRow & { sold: number }>(`SELECT p.*, coalesce(p.sold_count,0)::int AS sold FROM products p WHERE p.id=$1 AND ${ELIGIBLE}`, [productId])
    : await pickProduct(now.weekday, { settings });
  if (!p) return { error: 'পোস্ট করার মতো পণ্য পাওয়া যায়নি (স্টকে আছে, ছবি আছে, দোকানে চালু — এমন পণ্য লাগবে)।' };
  if (!p.category && p.category_id) { const { rootOf } = await rootCategories(); const r = rootOf(p.category_id); p.category = r ? r.name : ''; }
  const out: PostResult = { product: p };
  const base = slot || `manual:${Date.now()}`;
  if (settings.autopost_fb !== '0') {
    try { out.fb = await postFacebook(p, settings); await record(`${base}:fb`, 'facebook', p.id, true, out.fb, ''); } catch (caught) { const e = caught as Caught;
      out.fbError = e.message; await record(`${base}:fb`, 'facebook', p.id, false, '', e.message);
      await db.logIntegration('facebook-autopost', 'post', false, e.message, p.name);
    }
  }
  if (settings.autopost_ig === '1' && settings.autopost_ig_id) {
    try { out.ig = await postInstagram(p, settings); await record(`${base}:ig`, 'instagram', p.id, true, out.ig, ''); } catch (caught) { const e = caught as Caught;
      out.igError = e.message; await record(`${base}:ig`, 'instagram', p.id, false, '', e.message);
      await db.logIntegration('instagram-autopost', 'post', false, e.message, p.name);
    }
  }
  return out;
}

// Called from the hourly wake-up: posts when an hour the owner picked has come and its slot is still free.
async function tick(settings: Settings) {
  if (settings.autopost_on !== '1' || !settings.autopost_page_token || !settings.autopost_page_id) return { off: true };
  const now = dhakaNow();
  const due = hoursOf(settings).filter((h) => h <= now.hour && now.hour - h <= 3); // a missed hour is caught up within 3 hours
  if (!due.length) return { idle: true };
  const slot = `${now.day}@${due[due.length - 1]}`;
  // claim the slot first: only one wake-up wins it
  const claimed = await db.one<Pick<SocialPostsRow, 'id'>>(`INSERT INTO social_posts(slot, channel, ok, message) VALUES($1,'claim',NULL,'') ON CONFLICT (slot) DO NOTHING RETURNING id`, [slot]);
  if (!claimed) return { done: true };
  const hour = due[due.length - 1];
  const r: { product?: { id: number | null } | null; error?: string; fbError?: string } = settings.autopost_fb !== '0' && engagementSlot(settings, hour, now.day) ? await postEngagement(settings, slot) : await postOne(settings, { slot });
  await db.q(`UPDATE social_posts SET product_id=$2, ok=$3, message=$4 WHERE slot=$1`,
    [slot, r.product ? r.product.id : null, !r.error && !r.fbError, r.error || r.fbError || '']);
  return r;
}

async function recent(limit = 30) {
  return db.q<{ id: number; slot: string; channel: string; product_id: number | null; ok: boolean | null; post_id: string; message: string; created_at: Date; kind: string; ref: string; product_name: string | null; slug: string | null }>(`SELECT sp.*, p.name AS product_name, p.slug FROM social_posts sp LEFT JOIN products p ON p.id=sp.product_id
    WHERE sp.channel <> 'claim' ORDER BY sp.created_at DESC LIMIT $1`, [limit]).catch(() => []);
}

export { tick, postOne, connect, caption, hook, hooksOf, DEFAULT_HOOKS, servicePosts, DEFAULT_SERVICE, pickProduct, recent, hoursOf, dhakaNow, imageUrl, postEngagement, buildEngagement, nextKind, engagementSlot, graph, siteBase, ELIGIBLE };
