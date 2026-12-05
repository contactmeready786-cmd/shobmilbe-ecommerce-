// ⚖️ (owner, 2026-12-04) the courier's measured parcel weight teaches a product its weight (one product per parcel),
// the courier's scale replaces a guessed weight; kilograms and grams both read right.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { weightFrom } from '../lib/models/parcelweight';

const URL_ = process.env.TEST_DATABASE_URL || '';
if (URL_ && !/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL_)) throw new Error('Tests run only on a throw-away database on this computer, never on the live shop database.');
if (URL_) process.env.DATABASE_URL = URL_;
const skip = URL_ ? false : 'needs TEST_DATABASE_URL (a throw-away Postgres)';

import * as db from '../lib/db';
import { closeConnection } from '../lib/pg';
import * as W from '../lib/models/parcelweight';

test('weights read from courier messages', () => {
  assert.equal(weightFrom({ weight: '0.28' }), 280);
  assert.equal(weightFrom({ parcel_weight: 500 }), 500);
  assert.equal(weightFrom({ item_weight: '1.5 kg' }), 1500);
  assert.equal(weightFrom({ status: 'delivered' }), null);
  assert.equal(weightFrom({ weight: 0 }), null);
});

let p1 = 0, p2 = 0;
const order = async (lines: [number, number][]) => {
  const o = (await db.one<{ id: number }>(`INSERT INTO orders(code, customer_name, phone, address, area, subtotal, delivery, total) VALUES($1,'x','01700000000','x','dhaka',0,0,0) RETURNING id`, [`W${Date.now()}${Math.random().toString(36).slice(2, 6)}`]))!.id;
  for (const [p, qty] of lines) await db.q('INSERT INTO order_items(order_id, product_id, name, price, cost, qty) VALUES($1,$2,$3,1,0,$4)', [o, p, 'p', qty]);
  return o;
};
const w = async (id: number) => Number((await db.one<{ weight_g: number }>('SELECT weight_g FROM products WHERE id=$1', [id]))!.weight_g);
before(async () => {
  if (skip) return;
  await db.ensureReady();
  p1 = (await db.one<{ id: number }>("INSERT INTO products(name, slug, price, stock, active) VALUES('Remote', $1, 299, 5, true) RETURNING id", [`w1-${Date.now()}`]))!.id;
  p2 = (await db.one<{ id: number }>("INSERT INTO products(name, slug, price, stock, active, weight_g) VALUES('Iron', $1, 299, 5, true, 400) RETURNING id", [`w2-${Date.now()}`]))!.id;
});
after(() => closeConnection());

test('one product in the parcel: its weight = parcel ÷ pieces (replacing a guess); mixed parcels only on the order', { skip }, async () => {
  const o1 = await order([[p1, 2]]);
  assert.deepEqual(await W.learn(o1, 280), { product: p1, each: 140 });
  assert.equal(await w(p1), 140);
  await W.learn(await order([[p2, 1]]), 900);
  assert.equal(await w(p2), 900); // the courier's scale wins over the guess
  const mixed = await order([[p1, 1], [p2, 1]]);
  assert.deepEqual(await W.learn(mixed, 700), { product: null, each: null });
  assert.equal(Number((await db.one<{ courier_weight_g: number }>('SELECT courier_weight_g FROM orders WHERE id=$1', [mixed]))!.courier_weight_g), 700);
});
