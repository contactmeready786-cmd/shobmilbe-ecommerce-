// 🔎 Automatic SEO for every product and category page.
// When the owner has written their own SEO title / description (Admin → পণ্য → SEO), that is always used.
// When the box is empty, a good one is made from the product's own name, price, brand and category,
// so all products get a proper Google title and description without typing one by one.

// Words copied from other shops that do not belong in a product name ("Product details of …", "Buy …")
import * as crypto from 'node:crypto';
import { bn, catHref } from '../util';
import * as md from '../views/md';
import * as $autoseo from './autoseo';
import * as $db from '../db';
import * as $dupcanon from './dupcanon';
import type { Settings } from '../types';
import { lessons } from '../data/lessons';
import { toolsOn, tools } from '../data/tools';
import { TOOL_SEO, LESSON_SEO, LIST_SEO } from '../data/seo-learn';
import { LIVE_SEO } from '../data/seo-live';

/** a category or brand as the list pages' titles need it */
type ListLike = { name?: unknown; seo_title?: string | null; seo_description?: string | null; description?: string | null };
import type { FullProduct } from '../models/catalog';
import type { CategoriesRow, KitsRow, ProductsRow } from '../data/rows';

const JUNK_START = /^\s*(?:product\s+details?\s+of|product\s+name\s*:)\s*/i;
function cleanName(name: string) {
  return String(name || '').replace(JUNK_START, '').replace(/\s*[|,–-]\s*$/, '').replace(/\s{2,}/g, ' ').trim() || String(name || '').trim();
}
function needsNameFix(name?: unknown) { return JUNK_START.test(String(name || '')); }

// Cut at a word boundary, never in the middle of a word ("… Circuit Boar" ✗)
function cut(text: string, max: number) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const part = t.slice(0, max + 1);
  const sp = part.lastIndexOf(' ');
  return (sp > max * 0.6 ? part.slice(0, sp) : t.slice(0, max)).replace(/[\s,.;:|–-]+$/, '');
}
// Text copied from other sites often has words glued together ("BoardMain Chip"): put the space back.
function unglue(text: string) { return String(text || '').replace(/([a-z\d)])([A-Z][a-z])/g, '$1 $2').replace(/([.:;!?।])(?=\S)/g, '$1 '); }

const money = (n: number) => '৳' + bn(Math.round(Number(n) || 0).toLocaleString('en-IN'));

// Google title (the shop name " | সবমিলবে" is added after this by the layout)
function productTitle(p: { seo_title?: string | null; name: string }) {
  if (p.seo_title && p.seo_title.trim()) return p.seo_title.trim();
  // People in Bangladesh search "<product> price in bd" — so the title says exactly that.
  return `${cut(cleanName(p.name), 52)} Price in BD`;
}

function productDescription(p: FullProduct, settings: Settings = {} as Settings) {
  if (p.seo_description && p.seo_description.trim()) return p.seo_description.trim();
  const name = cut(cleanName(p.name), 55);
  const price = Number(p.price) > 0 ? ` মাত্র ${money(p.price)}-এ` : '';
  const tail = ` সারা বাংলাদেশে হোম ডেলিভারি, ক্যাশ অন ডেলিভারি — ${settings.store_name || 'সবমিলবে'}।`;
  const head = `${name} কিনুন${price}।`;
  const room = 158 - head.length - tail.length;
  const own = md.plain(p.short_description || p.description || '', 400);
  // 🤖 no own text: a sentence of the auto description (what it is, what it is used for)
  const text = own.length >= 40 || settings.autoseo_desc === '0' ? own : $autoseo.metaLine(p, room - 2);
  const about = room > 25 ? cut(unglue(text), room - 1) : '';
  return cut(`${head}${about ? ' ' + about + '।' : ''}${tail}`.replace(/।।/g, '।').replace(/\.।/g, '।'), 160);
}

// Extra search words: the same product as people type it — English, Bangla, "price in bd", brand, model, category
function productKeywords(p: FullProduct) {
  if (p.seo_keywords && p.seo_keywords.trim()) return p.seo_keywords.trim();
  const name = cut(cleanName(p.name), 60);
  const list = [name, `${name} price in bd`, p.model ? `${p.model} price in bangladesh` : '', p.brand || '', p.category_name ? `${p.category_name} দাম` : ''];
  return [...new Set(list.filter(Boolean))].join(', ');
}

// 🔎 Search Console (2026-11-28): people find the remote pages by English words — "walton ac remote price in bangladesh",
// "singer ac remote", "ac remote" — while the brand sub-category pages were titled only "Walton — দাম …" (the AC and TV
// Walton pages even had the same title). A brand sub-category (slug `<parent>-<brand>`, made by services/autocat.ts) is
// named with its parent ("Walton এসি রিমোট"), and the remote pages carry the English words people type.
const LIST_EN: Record<string, string> = { remote: 'Remote Control', 'ac-remote': 'AC Remote', 'tv-remote': 'TV Remote', 'box-remote': 'Set-top Box Remote' };
// 🔎 (owner, 2026-12-05) most people in Bangladesh search these in English ("relay price in bangladesh"), but the category
// names are Bangla — so each category's page title carries the English words too ("Relay Price in BD | রিলে").
// Only the title changes (the heading stays Bangla). An SEO title the owner typed in Admin always wins.
// Kept apart from LIST_EN on purpose: LIST_EN also joins a remote brand's name to its parent's (listName), these must not.
const CAT_EN: Record<string, string> = {
  electronics: 'Electronics', circuits: 'Electronic Circuit & Module', components: 'Electronic Components & Parts',
  ic: 'IC & IC Socket', resistor: 'Resistor & Potentiometer', capacitor: 'Capacitor & Varistor',
  diode: 'Diode, Rectifier & Triac', transistor: 'Transistor, MOSFET & IGBT', relay: 'Relay',
  'wireless-relay': 'WiFi, Bluetooth, RF & Relay Module', 'crystal-inductor': 'Crystal, Inductor & Transformer',
  'led-component': 'LED Chip & LED', buzzer: 'Buzzer & Siren', sensors: 'Sensor Module',
  display: 'LCD, OLED & 7 Segment Display', 'dev-boards': 'Arduino & Development Board', 'diy-kits': 'DIY Kit, Robot & Drone',
  'pcb-board': 'Veroboard, Breadboard & PCB', 'audio-amplifier': 'Audio Amplifier Board', 'audio-mic': 'Microphone & Audio',
  'power-converter': 'Power & Converter Module', 'charging-bms': 'Battery Charging & BMS Board',
  'speed-controller': 'Motor Speed & Dimmer Controller', 'temp-controller': 'Temperature Controller & Incubator',
  'smart-switch': 'Smart Switch & Sensor Switch', 'switch-connector': 'Switch, Connector & Jumper Wire',
  soldering: 'Soldering Tools', 'soldering-iron': 'Soldering Iron & Station', 'iron-tips': 'Soldering Iron Bit & Tip',
  'solder-wire': 'Solder Wire & Soldering Lead', 'flux-paste': 'Soldering Flux & Solder Paste',
  'solder-accessories': 'Soldering Iron Stand & Tip Cleaner', meters: 'Multimeter, Meter & Tester',
  'repair-tools': 'Mobile & PCB Repair Tools', 'hand-tools': 'Screwdriver, Plier & Hand Tools',
  'safety-esd': 'Safety & ESD Products', chemicals: 'Thinner, Thermal Paste & Chemical', 'glue-tape': 'Glue & Tape',
  electrical: 'Electrical Products', fuse: 'Fuse & Fuse Holder', 'breaker-protector': 'Circuit Breaker & Voltage Protector',
  'switch-socket': 'Switch, Socket & Multiplug', 'wire-cable': 'Electric Wire & Cable',
  'cable-accessories': 'Cable Tie, Clip & Heat Shrink', lights: 'LED Bulb & Light', 'adapter-power': 'Adapter & Power Supply',
  'battery-charger': 'Battery & Charger', 'mini-ups': 'Mini UPS & Power Bank Kit',
  'ips-inverter': 'IPS, Inverter & Welding Board', 'motors-pumps': 'Motor & Pump', 'dc-motor': 'DC & Gear Motor',
  'servo-bldc': 'Servo & BLDC Motor', 'water-pump': 'Water Pump', 'motor-accessories': 'Wheel, Fan & Motor Accessories',
  'mist-maker': 'Mist Maker & Humidifier Module', 'home-appliance': 'Home Appliance', 'appliance-parts': 'Home Appliance Parts',
  'fan-parts': 'Fan Capacitor & Parts', household: 'Household Items', hardware: 'Hardware & DIY Items',
  'mobile-computer': 'Mobile & Computer Accessories', fashion: 'Fashion', men: "Men's Fashion", women: "Women's Fashion",
  hijab: 'Hijab', 'inner-cap': 'Hijab Inner Cap', jewelry: 'Jewelry (Payel, Belly Chain)', trimmer: 'Trimmer & Hair Clipper',
  'personal-care': 'Personal Care & Health', 'women-care': 'Beauty & Care', packaging: 'Packaging & Packing Materials',
};
type CatLike = { id?: number; slug?: string; name?: unknown; parent_id?: number | null };
/** the category's name as a page heading / Google needs it: "Walton" under "এসি রিমোট" → "Walton এসি রিমোট" */
function listName(c: CatLike, all: CatLike[] = []): string {
  const name = String(c.name || '');
  const parent = c.parent_id ? all.find((x) => x.id === c.parent_id) : null;
  // only the remote brand pages (autocat's `<remote type>-<brand>`); "soldering-iron" under "soldering" is not one
  // (owner, 2026-12-04: Google showed "সোল্ডারিং আয়রন ও স্টেশন সোল্ডারিং ও টুলস")
  if (!parent || !parent.slug || !LIST_EN[parent.slug] || !c.slug || !c.slug.startsWith(parent.slug + '-')) return name;
  const pName = String(parent.name || '');
  if (!pName || name.includes(pName)) return name;
  // "ইউনিভার্সাল রিমোট" under "এসি রিমোট" → "ইউনিভার্সাল এসি রিমোট" (not "… রিমোট এসি রিমোট")
  const last = pName.split(' ').pop() || '';
  return last && name.endsWith(' ' + last) ? name.slice(0, -last.length) + pName : `${name} ${pName}`;
}
/** the English words people search for this category ("Walton AC Remote"), or '' when there are none */
function listEnglish(c: CatLike, all: CatLike[] = []): string {
  if (c.slug && LIST_EN[c.slug]) return LIST_EN[c.slug];
  if (c.slug && CAT_EN[c.slug]) return CAT_EN[c.slug];
  const parent = c.parent_id ? all.find((x) => x.id === c.parent_id) : null;
  const en = parent && parent.slug ? LIST_EN[parent.slug] : '';
  if (!en || !parent!.slug || !c.slug || !c.slug.startsWith(parent!.slug + '-')) return '';
  const name = String(c.name || '').trim();
  // "অন্যান্য কোম্পানি" / "ইউনিভার্সাল রিমোট" / "চায়না": Bangla names get the English words only
  return /^[\x00-\x7f]+$/.test(name) ? `${name} ${en}` : /ইউনিভার্সাল/.test(name) ? `Universal ${en}` : '';
}
/** a category ready for listTitle / listDescription: full name, and the English search words in the title */
function listSeo<T extends CatLike & ListLike>(c: T, all: CatLike[] = []): T {
  const name = listName(c, all);
  const en = listEnglish(c, all);
  const seo_title = c.seo_title && c.seo_title.trim() ? c.seo_title : en ? `${en} Price in BD | ${name}` : `${name} — দাম ও অনলাইন অর্ডার বাংলাদেশে`;
  return { ...c, name, seo_title };
}

function listTitle(c: ListLike, page?: number) {
  const base = c.seo_title && c.seo_title.trim() ? c.seo_title.trim() : `${c.name} — দাম ও অনলাইন অর্ডার বাংলাদেশে`;
  return Number(page) > 1 ? `${base} (পেজ ${bn(page)})` : base;
}
function listDescription(c: ListLike, total?: unknown, settings: Settings = {} as Settings) {
  if (c.seo_description && c.seo_description.trim()) return c.seo_description.trim();
  const own = md.plain(c.description || '', 300);
  if (own.length >= 60) return cut(own, 160);
  return cut(`${c.name}: ${total ? bn(total) + 'টি পণ্য ' : ''}সেরা দামে কিনুন ${settings.store_name || 'সবমিলবে'} থেকে। সারা বাংলাদেশে হোম ডেলিভারি, পণ্য হাতে পেয়ে টাকা দিন।`, 160);
}

// Homepage defaults (used only when the owner left Admin → মার্কেটিং → SEO empty)
function homeTitle(s: Settings) {
  return s.seo_title || `${s.store_name || 'সবমিলবে'} | ইলেকট্রনিক্স পার্টস, টুলস ও রিমোটের অনলাইন শপ`;
}
function homeDescription(s: Settings) {
  return s.seo_description || 'ইলেকট্রনিক্স কম্পোনেন্ট, সার্কিট মডিউল, সোল্ডারিং টুলস, এসি ও টিভি রিমোট, ইলেকট্রিক্যাল আর প্রতিদিনের দরকারি জিনিস — সেরা দামে। সারা বাংলাদেশে ক্যাশ অন ডেলিভারি।';
}

// Category / brand list → ItemList for Google (the products on this page, in order)
function itemListLd(base: string, products: { slug: unknown; name: string }[], offset = 0) {
  if (!products.length) return null;
  return { '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: products.slice(0, 30).map((p, i) => ({
    '@type': 'ListItem', position: offset + i + 1, url: `${base}/p/${p.slug}`, name: cleanName(p.name) })) };
}

// ⚡ IndexNow: tells Bing, Yandex, Seznam … about new or changed pages within minutes (Google reads the sitemap).
// The key is made once and kept in the shop's settings, so it never changes.
async function indexNowKey() {
  const db = $db;
  const s = await db.getSettings();
  if (/^[a-f0-9]{32}$/.test(s.indexnow_key || '')) return s.indexnow_key;
  const key = crypto.randomBytes(16).toString('hex');
  await db.setMany({ indexnow_key: key });
  return key;
}
async function indexNowPing(siteUrl: string, paths: string[]) {
  const base = String(siteUrl || '').replace(/\/+$/, '');
  if (!/^https:\/\//.test(base) || /localhost/.test(base) || !paths.length) return null;
  const host = base.replace(/^https:\/\//, '');
  try {
    const key = await indexNowKey();
    const r = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, signal: AbortSignal.timeout(6000),
      body: JSON.stringify({ host, key, keyLocation: `${base}/${key}.txt`, urlList: [...new Set(paths)].slice(0, 1000).map((p) => base + encodeURI(p)) }),
    });
    return r.status;
  } catch (_) { return null; }
}

async function learnToolPaths(settings: Settings): Promise<string[]> {
  const t = toolsOn(settings);
  return [...(settings.learn_on !== '0' ? ['/learn', ...lessons().map((l) => `/learn/${l.slug}`)] : []), ...(t.length ? ['/tools', ...t.map((x) => `/tools/${x.key}`)] : []),
    ...(['cricket', 'football'] as const).filter((k) => settings[`live_${k}`] === '1').map((k) => `/live/${k}`)];
}
function learnContentSig(): string {
  return crypto.createHash('sha1').update(JSON.stringify([lessons(), tools(), TOOL_SEO, LESSON_SEO, LIST_SEO, LIVE_SEO])).digest('hex');
}

// Runs with the round-the-clock tick: at most once an hour, sends the pages that are new or changed since the
// last time (the very first time: the whole shop). Nothing to do → nothing is sent.
async function indexNowSweep(settings: Settings) {
  const db = $db;
  const base = String(settings.site_url || 'https://shobmilbe.com').replace(/\/+$/, '');
  if (Date.now() - (Number(settings.indexnow_try) || 0) < 55 * 60 * 1000) return { skipped: true };
  await db.setMany({ indexnow_try: String(Date.now()) });
  const last = Number(settings.indexnow_last) || 0; // last time Bing & co. received the list
  const started = String(Date.now());
  const [prods, cats, kits] = await Promise.all([
    db.q<Pick<ProductsRow, 'slug'>>('SELECT slug FROM products WHERE active AND NOT noindex AND parent_id IS NULL AND updated_at > $1 ORDER BY updated_at DESC LIMIT 900', [new Date(last)]),
    last ? [] : db.q<Pick<CategoriesRow, 'slug'>>('SELECT slug FROM categories WHERE coalesce(active,true) AND NOT noindex'),
    settings.kits_on !== '0' ? db.q<Pick<KitsRow, 'slug'>>('SELECT slug FROM kits WHERE active AND updated_at > $1 LIMIT 50', [new Date(last)]).catch(() => []) : [],
  ]);
  const dupSlugs = await $dupcanon.copies().catch(() => new Map()); // copies of another product: not sent
  // 🎓 পাঠশালা + 🧮 tools: sent again whenever their text changes (a fingerprint of the content, not a date)
  const learnPaths = await learnToolPaths(settings);
  const learnSig = learnPaths.length ? crypto.createHash('sha1').update(learnPaths.join('|') + learnContentSig()).digest('hex').slice(0, 16) : '';
  const sendLearn = !!learnSig && learnSig !== settings.indexnow_learn;
  const paths = [...(sendLearn ? learnPaths : []), ...(last ? [] : ['/', '/products']), ...cats.map((c) => catHref(c.slug)), ...prods.filter((p) => !dupSlugs.has(p.slug)).map((p) => `/p/${p.slug}`), ...kits.map((k) => `/kit/${k.slug}`)];
  if (!paths.length) return { sent: 0 };
  const status = await indexNowPing(base, paths);
  // 200/202 = received. Anything else: the same pages go again next hour.
  if (status === 200 || status === 202) await db.setMany({ indexnow_last: started, ...(sendLearn ? { indexnow_learn: learnSig } : {}) });
  return { sent: paths.length, status };
}

export { indexNowSweep, cleanName, needsNameFix, cut, productTitle, productDescription, productKeywords, listTitle, listDescription, listName, listEnglish, listSeo, homeTitle, homeDescription, itemListLd, indexNowPing };
