// 🪪 (owner, 2026-12-04) A supplier's visiting card: tied to the supplier, never served on the public /media address,
// a replaced picture is deleted, and another supplier's picture can't be taken.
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

const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8ffbf1e0005fe02fea7d6a5ed0000000049454e44ae426082', 'hex');
const pic = () => catalog.saveMedia({ mime: 'image/png', data: png, keepPrivate: true });
let a = 0, b = 0;
before(async () => {
  if (skip) return;
  await db.ensureReady();
  a = await finance.saveSupplier({ name: 'করিম', active: true });
  b = await finance.saveSupplier({ name: 'রহিম', active: true });
});
after(() => closeConnection());

test('the card belongs to the supplier, is private, and a replaced picture is deleted', { skip }, async () => {
  const f1 = await pic(), back = await pic();
  await finance.setSupplierCards(a, { front: f1, back });
  assert.ok(await finance.supplierCard(a, 'front'));
  assert.ok(await finance.supplierCard(a, 'back'));
  assert.equal(await catalog.getMedia(f1, false), null); // never on /media
  const f2 = await pic();
  await finance.setSupplierCards(a, { front: f2 });
  assert.equal((await db.one('SELECT id FROM media WHERE id=$1', [f1])), null);
  assert.ok(await finance.supplierCard(a, 'back')); // the other side stays
  await finance.setSupplierCards(b, { front: f2 }); // someone else's picture can't be taken
  assert.equal(await finance.supplierCard(b, 'front'), null);
  await finance.setSupplierCards(a, { back: '' }); // removed
  assert.equal(await finance.supplierCard(a, 'back'), null);
});
