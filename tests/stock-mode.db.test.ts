// 📦 (owner, 2026-12-04) Stock ways: "from supplier" products are always buyable and never counted down, "out of stock"
// ones can't be ordered, "count my stock" ones count as before; the inventory only counts goods kept at home;
// a stock scan starts counting a product; a buying price typed wrong can be corrected on past sales too.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const URL_ = process.env.TEST_DATABASE_URL || '';
if (URL_ && !/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL_)) throw new Error('Tests run only on a throw-away database on this computer, never on the live shop database.');
if (URL_) process.env.DATABASE_URL = URL_;
const skip = URL_ ? false : 'needs TEST_DATABASE_URL (a throw-away Postgres)';

import * as db from '../lib/db';
import { closeConnection } from '../lib/pg';
import * as O from '../lib/models/orders';
import * as catalog from '../lib/models/catalog';

let base: Record<string, string> = {};
const S = () => ({ ...base, min_order: '10', delivery_dhaka: '60', delivery_outside: '110', free_delivery_min: '0', loyalty_on: '0', max_qty_per_item: '10' }) as never;
let seq = 0;
const make = async (choice: 'supplier' | 'out' | 'count', stock = 0) => {
  const id = (await db.one<{ id: number }>(`INSERT INTO products(name, slug, price, stock, active) VALUES($1,$2,50,0,true) RETURNING id`, [`স্টক টেস্ট ${++seq}`, `stk-${Date.now()}-${seq}`]))!.id;
  await db.tx((t) => catalog.setStockChoice(t, id, choice));
  if (choice === 'count' && stock) await db.tx((t) => catalog.moveStock(t, id, stock, 'adjust'));
  return id;
};
const row = async (id: number) => (await db.one<{ stock: number; stock_mode: string; supplier_out: boolean }>('SELECT stock, stock_mode, supplier_out FROM products WHERE id=$1', [id]))!;
const order = (id: number, qty: number) => O.createOrder({ items: [{ id, qty }], name: 'টেস্ট', phone: '01710000055', address: 'বাসা ১, রোড ২', district: 'Dhaka', thana: 'Banani', payment: 'cod', source: 'web', ip: '10.9.9.7' }, S());

before(async () => {
  if (skip) return;
  await db.ensureReady();
  base = (await db.getSettings()) as never;
});
after(() => closeConnection());

test('from supplier: buyable, never counted down, shown as "From supplier"', { skip }, async () => {
  const id = await make('supplier');
  assert.equal((await row(id)).stock, catalog.SUPPLIER_STOCK);
  await order(id, 3);
  assert.equal((await row(id)).stock, catalog.SUPPLIER_STOCK);
  assert.equal(catalog.stockText(await row(id)), 'From supplier');
  const mv = await db.one<{ balance: number | null }>("SELECT balance FROM stock_movements WHERE product_id=$1 AND reason='order' ORDER BY id DESC LIMIT 1", [id]);
  assert.equal(mv!.balance, null); // no made-up number in the stock book
});

test('out of stock (the market has none): not orderable; back to supplier with one switch', { skip }, async () => {
  const id = await make('out');
  assert.equal((await row(id)).stock, 0);
  await assert.rejects(order(id, 1));
  await db.tx((t) => catalog.setStockChoice(t, id, 'supplier'));
  assert.equal((await row(id)).stock, catalog.SUPPLIER_STOCK);
});

test('count my stock: starts from 0 and counts down as before; inventory counts only these', { skip }, async () => {
  const sup = await make('supplier');
  const id = await make('count', 5);
  await order(id, 2);
  assert.equal((await row(id)).stock, 3);
  const inv = await catalog.inventorySummary();
  assert.ok(inv!.units < catalog.SUPPLIER_STOCK); // the supplier product is not in the stock value
  // switching a supplier product to counting starts it at 0 pieces
  await db.tx((t) => catalog.setStockChoice(t, sup, 'count'));
  assert.deepEqual([(await row(sup)).stock, (await row(sup)).stock_mode], [0, 'count']);
});

test('a product saved from the form gets its stock way; imports keep their old meaning (pieces = buyable, 0 = out)', { skip }, async () => {
  const a = await catalog.saveProduct({ name: `ফর্ম পণ্য ${Date.now()}`, price: '20', stock_choice: 'supplier', active: '1' } as never);
  assert.equal((await row(a)).stock, catalog.SUPPLIER_STOCK);
  const b = await catalog.saveProduct({ name: `আমদানি পণ্য ${Date.now()}`, price: '20', stock: '0', active: '1' } as never);
  assert.equal((await row(b)).supplier_out, true);
  const c = await catalog.saveProduct({ name: `গোনা পণ্য ${Date.now()}`, price: '20', stock_choice: 'count', stock: '4', active: '1' } as never);
  assert.equal((await row(c)).stock, 4);
});

test('a buying price typed wrong: corrected on past sales too, when asked', { skip }, async () => {
  const id = await make('supplier');
  await db.q('UPDATE products SET cost_price=5.5 WHERE id=$1', [id]);
  const r = await order(id, 4);
  const before = Number((await db.one<{ cost_total: number }>('SELECT cost_total FROM orders WHERE id=$1', [r.id]))!.cost_total);
  assert.equal(before, 22);
  await catalog.correctCost(id, 6.5, 'কেনা দাম ভুল ছিল', null, { pastSales: true });
  assert.equal(Number((await db.one<{ cost_total: number }>('SELECT cost_total FROM orders WHERE id=$1', [r.id]))!.cost_total), 26);
});

test('a main product with colours / sizes is buyable while any variant is', { skip }, async () => {
  const parent = await make('supplier');
  const v1 = (await db.one<{ id: number }>(`INSERT INTO products(name, slug, price, stock, active, parent_id, variant_label, stock_mode) VALUES('v1',$1,5,0,true,$2,'White','supplier') RETURNING id`, [`v1-${Date.now()}`, parent]))!.id;
  await db.tx((t) => catalog.syncVariants(t, parent));
  assert.equal((await row(parent)).supplier_out, false);
  await db.tx((t) => catalog.setStockChoice(t, v1, 'out'));
  await db.tx((t) => catalog.syncVariants(t, parent));
  assert.equal((await row(parent)).supplier_out, true);
});

// 🤝 (owner, 2026-12-05) a supplier who supplies on demand: the product is tied to him with his price — no purchase,
// nothing owed, nothing in the stock; and a purchase of a "from supplier" product takes the new price as it is.
import * as F from '../lib/models/finance';
test('a product tied to a supplier: no purchase, no due, From supplier, his price', { skip }, async () => {
  const sup = (await db.one<{ id: number }>(`INSERT INTO suppliers(name) VALUES($1) RETURNING id`, [`সাপ্লায়ার ${Date.now()}`]))!.id;
  const id = await make('count');
  await F.linkSupplierProduct(sup, id, { cost: '120', seeCost: true });
  const p = await db.one<{ supplier_id: number; cost_price: string; stock_mode: string }>('SELECT supplier_id, cost_price, stock_mode FROM products WHERE id=$1', [id]);
  assert.deepEqual([p!.supplier_id, Number(p!.cost_price), p!.stock_mode], [sup, 120, 'supplier']);
  const s = (await F.getSupplier(sup))!;
  assert.equal(s.sourced.length, 1);
  assert.equal(F.supplierDue(s), 0);
  assert.equal(s.purchase_count, 0);
  // a staff member without "see cost" can link but never set the price
  const id2 = await make('supplier');
  await F.linkSupplierProduct(sup, id2, { cost: '999', seeCost: false });
  assert.equal(Number((await db.one<{ cost_price: string | null }>('SELECT cost_price FROM products WHERE id=$1', [id2]))!.cost_price || 0), 0);
  // pieces counted at home are not thrown away
  const home = await make('count', 4);
  await F.linkSupplierProduct(sup, home, { fromSupplier: true });
  assert.deepEqual([(await row(home)).stock_mode, (await row(home)).stock], ['count', 4]);
  assert.equal(await F.unlinkSupplierProduct(sup, id), true);
  assert.equal((await F.getSupplier(sup))!.sourced.length, 2);
});

test('buying a "from supplier" product: the new price is taken as it is (not drowned by the stand-in stock)', { skip }, async () => {
  const id = await make('supplier');
  await db.q('UPDATE products SET cost_price=100 WHERE id=$1', [id]);
  await F.savePurchase({ items: [{ product_id: id, qty: 10, unit_cost: 130 }], status: 'received' } as never);
  assert.equal(Number((await db.one<{ cost_price: string }>('SELECT cost_price FROM products WHERE id=$1', [id]))!.cost_price), 130);
  assert.equal((await row(id)).stock, catalog.SUPPLIER_STOCK);
});

test('a whole category tied to a supplier at once (e.g. all remotes): prices kept, home stock kept', { skip }, async () => {
  const sup = (await db.one<{ id: number }>(`INSERT INTO suppliers(name) VALUES($1) RETURNING id`, [`রিমোট সাপ্লায়ার ${Date.now()}`]))!.id;
  const main = (await db.one<{ id: number }>(`INSERT INTO categories(name, slug) VALUES('রিমোট টেস্ট', $1) RETURNING id`, [`rm-${Date.now()}`]))!.id;
  const sub = (await db.one<{ id: number }>(`INSERT INTO categories(name, slug, parent_id) VALUES('টিভি রিমোট টেস্ট', $1, $2) RETURNING id`, [`tvrm-${Date.now()}`, main]))!.id;
  const a = await make('count');
  const b = await make('count', 3);
  await db.q('UPDATE products SET category_id=$1, cost_price=77 WHERE id=$2', [sub, a]);
  await db.q('UPDATE products SET category_id=$1 WHERE id=$2', [main, b]);
  assert.equal(await F.linkSupplierCategory(sup, main), 2);
  assert.deepEqual([(await row(a)).stock_mode, (await row(b)).stock_mode, (await row(b)).stock], ['supplier', 'count', 3]);
  assert.equal(Number((await db.one<{ cost_price: string }>('SELECT cost_price FROM products WHERE id=$1', [a]))!.cost_price), 77);
  assert.equal((await F.getSupplier(sup))!.sourced.length, 2);
});

test('a purchase deleted to the recycle bin no longer shows as a buy on the product ledger', { skip }, async () => {
  const id = await make('supplier');
  const pid = await F.savePurchase({ items: [{ product_id: id, qty: 100, unit_cost: 120 }], status: 'received', paid_now: 12000 } as never);
  assert.equal((await catalog.productLedger(id)).spent, 12000);
  await F.setPurchaseStatus(pid, 'cancelled');
  await db.q('DELETE FROM transactions WHERE purchase_id=$1', [pid]);
  await db.q('DELETE FROM purchase_items WHERE purchase_id=$1', [pid]);
  await db.q('DELETE FROM purchases WHERE id=$1', [pid]);
  const l = await catalog.productLedger(id);
  assert.equal(l.spent, 0);
  assert.equal(l.buys.filter((b) => b.ref_type === 'purchase').length, 0);
});
