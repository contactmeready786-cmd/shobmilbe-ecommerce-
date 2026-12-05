// 🛵 (owner, 2026-12-04) The delivery's own profit: the customer's fixed delivery charge − what the courier really took
// (from the courier's message, or typed by the owner — a typed figure is never overwritten).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chargeFrom } from '../lib/models/couriercharge';

const URL_ = process.env.TEST_DATABASE_URL || '';
if (URL_ && !/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL_)) throw new Error('Tests run only on a throw-away database on this computer, never on the live shop database.');
if (URL_) process.env.DATABASE_URL = URL_;
const skip = URL_ ? false : 'needs TEST_DATABASE_URL (a throw-away Postgres)';

import * as db from '../lib/db';
import { closeConnection } from '../lib/pg';
import * as C from '../lib/models/couriercharge';
import * as finance from '../lib/models/finance';

test('a courier message gives its charge (+ COD charge)', () => {
  assert.equal(chargeFrom({ delivery_charge: 65 }), 65);
  assert.equal(chargeFrom({ delivery_charge: '60', cod_charge: '6.73' }), 66.73);
  assert.equal(chargeFrom({ status: 'delivered' }), null);
});

before(async () => { if (!skip) await db.ensureReady(); });
after(() => closeConnection());

test('delivery profit: charged ৳75, courier took ৳65 → ৳10; a typed figure wins over the courier', { skip }, async () => {
  const before = (await finance.dashboard('2000-01-01', '2100-01-01')).soFar;
  const o = (await db.one<{ id: number }>(`INSERT INTO orders(code, customer_name, phone, address, area, subtotal, delivery, total, cost_total, status, delivered_at)
    VALUES($1,'x','01700000000','x','dhaka',100,75,175,80,'delivered',now()) RETURNING id`, [`C${Date.now()}`]))!.id;
  await C.fromCourier(o, 65, 'steadfast');
  let p = (await finance.dashboard('2000-01-01', '2100-01-01')).soFar;
  assert.equal(Math.round((p.deliveryProfit - before.deliveryProfit) * 100) / 100, 10);
  assert.equal(Math.round((p.delivered - before.delivered) * 100) / 100, 30); // 175 − 80 − 65
  await C.setManual(o, 80); // the owner knows better: the courier took ৳80 → a ৳5 loss on delivery
  await C.fromCourier(o, 65, 'steadfast');
  p = (await finance.dashboard('2000-01-01', '2100-01-01')).soFar;
  assert.equal(Math.round((p.deliveryProfit - before.deliveryProfit) * 100) / 100, -5);
});
