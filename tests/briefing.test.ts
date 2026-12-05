// ☀️ (owner, 2026-12-04) The morning briefing: the right day's routine, the chosen time, a readable message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFor, sendAt, bdNow, compose, DEFAULT_PLAN } from '../lib/services/briefing';

test('routine line follows the Bangladesh week (Saturday first)', () => {
  assert.match(planFor('', 6), /^শনিবার/);
  assert.match(planFor('', 0), /^রবিবার/);
  assert.match(planFor('', 5), /^শুক্রবার/);
  assert.equal(planFor('only one line', 3), 'only one line');
  assert.equal(DEFAULT_PLAN.split('\n').length, 7);
});
test('time and clock', () => {
  assert.equal(sendAt('08:30'), 510);
  assert.equal(sendAt('bad'), 510);
  assert.equal(sendAt('21:05'), 1265);
  assert.deepEqual(bdNow(new Date('2026-12-04T20:00:00Z')).ymd, '2026-12-05');
});
test('message has the to-do, the routine and the guide link', () => {
  const t = compose('https://x.com', { today: [['🔥', '2 orders to confirm', 'why', '/admin/orders']], weekLeft: [['5 posts', 'why']] }, 'Plan line');
  assert.match(t, /2 orders to confirm — https:\/\/x\.com\/admin\/orders/);
  assert.match(t, /Plan line/);
  assert.match(t, /https:\/\/x\.com\/admin\/growth/);
});
