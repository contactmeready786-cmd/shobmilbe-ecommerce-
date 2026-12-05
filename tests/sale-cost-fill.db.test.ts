// 💰 (owner, 2026-12-04) A sale made while the product had no buying price counted its whole price as profit. When the
// product gets a buying price (a correction or a purchase), those sales get it too; sales that already had a buying
// price and cancelled orders never change. The overview then shows the real profit (delivered orders only).
// Run locally: TEST_DATABASE_URL=postgres://user:pass@localhost:5432/empty_db npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const URL_ = process.env.TEST_DATABASE_URL || '';
if (URL_ && !/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL_)) throw new Error('Tests run only on a throw-away database on this computer, never on the live shop database.');
if (URL_) process.env.DATABASE_URL = URL_;
const skip = URL_ ? false : 'needs TEST_DATABASE_URL (a throw-away Postgres)';

import * as db from '../lib/db';
import { closeConnection } from '../lib/pg';
import * as catalog from '../lib/models/catalog';
import * as finance from '../lib/models/finance';

let pid = 0, pid2 = 0;
const mkOrder = async (status: string, lines: [number, number, number, number][], delivery = 60) => {
  const sub = lines.reduce((s, [, price, , qty]) => s + price * qty, 0);
  const cost = lines.reduce((s, [, , c, qty]) => s + c * qty, 0);
  const o = (await db.one<{ id: number }>(`INSERT INTO orders(code, customer_name, phone, address, area, subtotal, delivery, total, cost_total, status, delivered_at)
    VALUES($1,'টেস্ট','01700000000','ঢাকা','dhaka',$2,$3,$4,$5,$6, CASE WHEN $6='delivered' THEN now() END) RETURNING id`,
  [`T${Date.now()}${Math.random().toString(36).slice(2, 6)}`, sub, delivery, sub + delivery, cost, status]))!.id;
  for (const [p, price, c, qty] of lines) await db.q('INSERT INTO order_items(order_id, product_id, name, price, cost, qty) VALUES($1,$2,$3,$4,$5,$6)', [o, p, 'পণ্য', price, c, qty]);
  return o;
};
const order = async (id: number) => (await db.one<{ cost_total: number }>('SELECT cost_total FROM orders WHERE id=$1', [id]))!;

before(async () => {
  if (skip) return;
  await db.ensureReady();
  pid = (await db.one<{ id: number }>("INSERT INTO products(name, slug, price, stock, cost_price, active) VALUES('Sony remote', $1, 299, 5, 0, true) RETURNING id", [`r-${Date.now()}`]))!.id;
  pid2 = (await db.one<{ id: number }>("INSERT INTO products(name, slug, price, stock, cost_price, active) VALUES('Poly', $1, 7, 50, 3, true) RETURNING id", [`p-${Date.now()}`]))!.id;
});
after(() => closeConnection());

test('a buying price given later fills the sales that had none — and only those', { skip }, async () => {
  const delivered = await mkOrder('delivered', [[pid, 299, 0, 2], [pid2, 7, 3, 10]]);
  const cancelled = await mkOrder('cancelled', [[pid, 299, 0, 1]]);
  assert.equal(Number((await order(delivered)).cost_total), 30);
  const before = await finance.dashboard('2000-01-01', '2100-01-01');
  assert.ok(before.soFar.rows.some((x) => x.id === pid && x.no_cost));

  await catalog.correctCost(pid, 150, 'কেনা দাম দেওয়া ছিল না');
  assert.equal(Number((await order(delivered)).cost_total), 330); // 30 + 150×2
  assert.equal(Number((await order(cancelled)).cost_total), 0);   // cancelled: untouched
  const kept = await db.one<{ cost: number }>('SELECT cost FROM order_items WHERE order_id=$1 AND product_id=$2', [delivered, pid2]);
  assert.equal(Number(kept!.cost), 3); // a line that had its price keeps it

  // a second correction never changes a sale that already has a buying price
  await catalog.correctCost(pid, 200, 'ভুল ছিল');
  assert.equal(Number((await order(delivered)).cost_total), 330);
});

test('profit so far: one line per product with its profit, the total split into delivered and on the way', { skip }, async () => {
  // (other test files share the database, so the totals are compared before / after this order)
  const before = (await finance.dashboard('2000-01-01', '2100-01-01')).soFar;
  await mkOrder('shipped', [[pid2, 7, 3, 4]], 60);
  const p = (await finance.dashboard('2000-01-01', '2100-01-01')).soFar;
  const poly = p.rows.find((r) => r.id === pid2)!;
  assert.equal(poly.qty, 14);                 // 10 delivered + 4 on the way
  assert.equal(Number(poly.profit), 56);      // (7 − 3) × 14
  assert.equal(poly.open_qty, 4);
  assert.equal(Math.round((p.coming - before.coming) * 100) / 100, 16); // 28 + 60 − 12 − 60
  assert.equal(p.delivered, before.delivered);
  assert.equal(p.total, Math.round((p.delivered + p.coming) * 100) / 100);
});

test('a first purchase of a product with no buying price fills its old sales', { skip }, async () => {
  const p3 = (await db.one<{ id: number }>("INSERT INTO products(name, slug, price, stock, cost_price, active) VALUES('IC', $1, 20, 0, 0, true) RETURNING id", [`ic-${Date.now()}`]))!.id;
  const o = await mkOrder('delivered', [[p3, 20, 0, 3]]);
  await finance.savePurchase({ status: 'received', items: [{ product_id: p3, qty: 10, unit_cost: 8 }] });
  assert.equal(Number((await order(o)).cost_total), 24);
});
