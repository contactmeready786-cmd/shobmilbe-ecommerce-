// ❓ The price / delivery questions on every product page (lib/services/pricefaq.ts): today's price and stock,
// "from" for products with options, the admin's delivery charges, an honest payment answer, and the on/off switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productFaq, faqLd } from '../lib/services/pricefaq';
import type { Settings } from '../lib/types';

const S = { store_name: 'সবমিলবে', site_url: 'https://www.shobmilbe.com/', delivery_dhaka: '80', delivery_outside: '130', pay_cod: '1' } as unknown as Settings;
const P = { name: 'PAM8403 Amplifier Module', price: 45, stock: 3 };

test('price answer: Bangla + one English line, today\'s price and stock', () => {
  const [price] = productFaq(P, S);
  assert.match(price.q, /বাংলাদেশে PAM8403 Amplifier Module এর দাম কত\?/);
  assert.match(price.a, /৳৪৫/);
  assert.match(price.a, /স্টকে আছে/);
  assert.equal(price.en, 'The latest price of PAM8403 Amplifier Module in Bangladesh is BDT 45 at shobmilbe.com.');
  const [out] = productFaq({ ...P, stock: 0 }, S);
  assert.match(out.a, /স্টকে নেই/);
  const [pre] = productFaq({ ...P, stock: 0, preorder: true }, S);
  assert.match(pre.a, /প্রি-অর্ডার/);
});

test('options: cheapest one that can be bought, "from"', () => {
  const [a] = productFaq({ name: 'Resistor 1W', price: 1, stock: 0, variants: [{ price: 2, stock: 4 }, { price: 1.5, stock: 2 }, { price: 0.5, stock: 0 }] }, S);
  assert.match(a.a, /৳১\.৫০ থেকে শুরু/);
  assert.match(a.en!, /from BDT 1\.50/);
});

test('delivery charges come from the admin; payment answer never claims "nothing first" when the charge is taken first', () => {
  const items = productFaq(P, S);
  const del = items.find((f) => f.q.startsWith('ডেলিভারি'))!;
  assert.match(del.a, /৳৮০/);
  assert.match(del.a, /৳১৩০/);
  const pay = items.find((f) => f.q.startsWith('টাকা'))!;
  assert.match(pay.a, /আগে কোনো টাকা লাগে না/);
  const adv = productFaq(P, { ...S, cod_advance: 'all', manual_bkash: '01700000000' } as unknown as Settings).find((f) => f.q.startsWith('টাকা'))!;
  assert.doesNotMatch(adv.a, /আগে কোনো টাকা লাগে না/);
});

test('warranty only when the product has one; switch off = nothing, no structured data', () => {
  assert.ok(!productFaq(P, S).some((f) => f.q.includes('ওয়ারেন্টি')));
  assert.ok(productFaq(P, S, '৭ দিন ওয়ারেন্টি').some((f) => f.a.includes('৭ দিন ওয়ারেন্টি')));
  const off = productFaq(P, { ...S, ui_pdp_faq: '0' } as unknown as Settings);
  assert.equal(off.length, 0);
  assert.equal(faqLd(off), null);
  const ld = faqLd(productFaq(P, S)) as { '@type': string; mainEntity: { acceptedAnswer: { text: string } }[] };
  assert.equal(ld['@type'], 'FAQPage');
  assert.match(ld.mainEntity[0].acceptedAnswer.text, /BDT 45/);
});

test('category intro: count, today\'s price range, English words; off switch / empty list = none', async () => {
  const { listIntro } = await import('../lib/services/pricefaq');
  const i = listIntro({ name: 'Walton এসি রিমোট', en: 'Walton AC Remote', total: 8, range: { min: 250, max: 450 }, s: S })!;
  assert.match(i.bn, /৮টি পণ্য, দাম ৳২৫০ থেকে ৳৪৫০/);
  assert.equal(i.en, 'Walton AC Remote price in Bangladesh starts from BDT 250 at shobmilbe.com.');
  assert.equal(listIntro({ name: 'X', total: 3, range: { min: 5, max: 5 }, s: S })!.en, '');
  assert.equal(listIntro({ name: 'X', total: 0, range: null, s: S }), null);
  assert.equal(listIntro({ name: 'X', total: 3, range: { min: 5, max: 9 }, s: { ...S, ui_list_intro: '0' } as unknown as Settings }), null);
});
