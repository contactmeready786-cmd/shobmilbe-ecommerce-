// 🔢 (owner, 2026-12-04) Typing a SKU in the admin's product search opens that product at the top — not other products
// that merely have the same digits in their name or in a longer SKU.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const URL_ = process.env.TEST_DATABASE_URL || '';
if (URL_ && !/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL_)) throw new Error('Tests run only on a throw-away database on this computer, never on the live shop database.');
if (URL_) process.env.DATABASE_URL = URL_;
const skip = URL_ ? false : 'needs TEST_DATABASE_URL (a throw-away Postgres)';

import * as db from '../lib/db';
import { closeConnection } from '../lib/pg';
import * as catalog from '../lib/models/catalog';

before(async () => { if (!skip) await db.ensureReady(); });
after(() => closeConnection());

test('an exact SKU or barcode comes first in the search', { skip }, async () => {
  const k = String(900000 + Math.floor(Math.random() * 90000));
  const add = async (name: string, sku: string, barcode = '') => (await db.one<{ id: number }>(
    `INSERT INTO products(name, slug, price, stock, active, sku, barcode, featured) VALUES($1,$2,50,5,true,$3,$4,$5) RETURNING id`,
    [name, `sku-s-${k}-${sku}-${Math.random()}`, sku, barcode, name.includes('featured')]))!.id;
  await add(`Module ${k} featured newest`, `${k}1`);
  const exact = await add('Plain pliers', k);
  const byCode = await add('Some relay', `x${k}`, `SB${k}`);
  const list = await catalog.listProducts({ q: k, includeInactive: true, sort: 'sku' } as never);
  assert.equal(list[0].id, exact);
  const list2 = await catalog.listProducts({ q: `sb${k}`, includeInactive: true } as never);
  assert.equal(list2[0].id, byCode);
});
