// ❓ "দাম ও ডেলিভারি — প্রশ্ন-উত্তর" on every product page (owner, 2026-11-29).
// The big BD shops (the well-known electronics shops) answer the same few questions on every product page:
// "What is the latest price of X in Bangladesh?", "Where to buy X?", "How is it delivered?". People search exactly
// these words on Google — mostly in English ("x price in bangladesh") — so every product page answers them too:
// in Bangla, with one short English line under the price answer.
// Everything is read fresh from the product and the admin settings (price, stock, delivery charge and days, payment
// ways, warranty) — nothing to type, nothing ever saved into the product. It sits in its own small box under the
// description, never inside the owner's own text (owner, 2026-11-14: the description holds only product information).
// On/off: Admin → Store design → What the shop shows → Product page → `ui_pdp_faq` (missing = on).
import type { Settings } from '../types';
import { bn, money, packSizes } from '../util';
import { cleanName } from './seo';
import { methods } from './payments';

export type FaqItem = { q: string; a: string; en?: string };
export type FaqProduct = {
  name: string; price: number; stock: number; preorder?: boolean | null; product_type?: string | null;
  variants?: { price: number; stock: number }[] | null; pack_sizes?: unknown;
};

// "1-2" → "১-২ দিনে" (same rule as the product page's delivery box)
function days(v: unknown, def: string) {
  const m = String(v || def).match(/^(\d{1,2})(?:-(\d{1,2}))?$/) || def.match(/^(\d{1,2})(?:-(\d{1,2}))?$/)!;
  return `${bn(m[1])}${m[2] && m[2] !== m[1] ? '-' + bn(m[2]) : ''} দিনে`;
}
// BDT 1,250 / BDT 0.25 — the English line
function bdt(n: number) {
  const v = Math.round(Number(n || 0) * 100) / 100;
  const whole = Math.abs(v - Math.round(v)) < 0.005;
  return `BDT ${whole ? Math.round(v).toLocaleString('en-IN') : v.toFixed(2)}`;
}
// "shobmilbe.com" from the shop address the owner set (else the shop's name)
function shopLabel(s: Settings) {
  try { if (s.site_url) return new URL(String(s.site_url)).hostname.replace(/^www\./, ''); } catch { /* not a full address */ }
  return String(s.store_name || 'সবমিলবে');
}

/** The questions and answers for one product (empty when switched off). `warranty` = the product's warranty text. */
export function productFaq(p: FaqProduct, s: Settings, warranty = ''): FaqItem[] {
  if (s.ui_pdp_faq === '0') return [];
  const name = cleanName(p.name);
  const shop = shopLabel(s);
  const store = String(s.store_name || 'সবমিলবে');
  // a product with options (colour, value …): the cheapest option that can be bought, "থেকে শুরু"
  const V = (Array.isArray(p.variants) ? p.variants : []).filter((v) => Number(v.price) > 0);
  const buyable = V.filter((v) => v.stock > 0);
  const pool = buyable.length ? buyable : V;
  const price = pool.length ? Math.min(...pool.map((v) => Number(v.price))) : Number(p.price) || 0;
  const from = pool.length > 1 && new Set(pool.map((v) => Number(v.price))).size > 1;
  const inStock = V.length ? buyable.length > 0 : p.stock > 0;
  const pre = !inStock && !!p.preorder && p.product_type !== 'bundle';
  const perPiece = packSizes(p.pack_sizes).length > 0;
  const items: FaqItem[] = [];
  if (price > 0) {
    const stockBn = inStock ? 'এখন স্টকে আছে।' : pre ? 'স্টকে নেই, প্রি-অর্ডার চলছে।' : 'এখন স্টকে নেই।';
    items.push({
      q: `বাংলাদেশে ${name} এর দাম কত?`,
      a: `${store}-তে সর্বশেষ দাম ${money(price)}${perPiece ? ' (প্রতি পিস)' : ''}${from ? ' থেকে শুরু' : ''}। ${stockBn}`,
      en: `The latest price of ${name} in Bangladesh is ${from ? 'from ' : ''}${bdt(price)}${perPiece ? ' per piece' : ''} at ${shop}.`,
    });
  }
  items.push({
    q: 'কোথায় ও কীভাবে কিনবো?',
    a: `${shop} থেকে অনলাইনে অর্ডার করুন — সারা বাংলাদেশে হোম ডেলিভারি।`,
  });
  const heavy = Number(s.delivery_dhaka_kg) > 0 || Number(s.delivery_outside_kg) > 0;
  const free = Number(s.free_delivery_min) > 0 ? ` ${money(s.free_delivery_min)} বা বেশি কিনলে ডেলিভারি ফ্রি (কিছু ক্যাটাগরি ছাড়া)।` : '';
  items.push({
    q: 'ডেলিভারি চার্জ ও সময়?',
    a: `ঢাকায় ${money(s.delivery_dhaka)} (${days(s.del_days_dhaka, '1-2')}), ঢাকার বাইরে ${money(s.delivery_outside)} (${days(s.del_days_outside, '2-4')})।${heavy ? ' ভারী পার্সেলে ওজন অনুযায়ী একটু বেশি।' : ''}${free}`,
  });
  const ways = methods(s);
  const pay = ways.map((m) => m.label);
  // "delivery charge first" (Admin → Settings): then the answer must not say "nothing to pay before"
  const advance = ways.some((m) => m.id === 'cod' && m.advance);
  items.push({
    q: 'টাকা কীভাবে দেবো?',
    a: pay.length === 1 && pay[0] === 'ক্যাশ অন ডেলিভারি' ? advance ? 'পণ্য হাতে পেয়ে টাকা দিন (ক্যাশ অন ডেলিভারি)। শুধু ডেলিভারি চার্জ আগে পাঠাতে হতে পারে — চেকআউটে লেখা থাকে।' : 'পণ্য হাতে পেয়ে টাকা দিন (ক্যাশ অন ডেলিভারি), আগে কোনো টাকা লাগে না।'
      : `${pay.join(', ')}।${pay.includes('ক্যাশ অন ডেলিভারি') ? ' ক্যাশ অন ডেলিভারিতে পণ্য হাতে পেয়ে টাকা দিন।' : ''}`,
  });
  if (warranty) items.push({ q: 'ওয়ারেন্টি আছে?', a: `হ্যাঁ, এতে ${warranty} আছে।` });
  return items;
}

/** The same questions for Google / Bing / AI search (FAQPage), or null when there are none. */
export function faqLd(items: FaqItem[]) {
  if (!items.length) return null;
  return {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: items.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.en ? `${f.a} ${f.en}` : f.a } })),
  };
}

/** 📝 A short intro for a category / brand page whose own description is empty (owner, 2026-11-29): how many parts,
 *  today's price range and the delivery promise — plus one English line with the words people type on Google
 *  ("Walton AC Remote price in Bangladesh"). The owner's own description, when written, is shown instead. */
export function listIntro(o: { name: string; en?: string; total: number; range: { min: number; max: number } | null; s: Settings }): { bn: string; en: string } | null {
  if (o.s.ui_list_intro === '0' || !o.total || !o.range) return null;
  const shop = shopLabel(o.s);
  const store = String(o.s.store_name || 'সবমিলবে');
  const { min, max } = o.range;
  const span = max > min ? `${money(min)} থেকে ${money(max)}` : money(min);
  const bnText = `${store}-তে ${o.name} — ${bn(o.total)}টি পণ্য, দাম ${span}। সারা বাংলাদেশে হোম ডেলিভারি, পণ্য হাতে পেয়ে টাকা দিন।`;
  const enText = o.en ? `${o.en} price in Bangladesh starts from ${bdt(min)} at ${shop}.` : '';
  return { bn: bnText, en: enText };
}
