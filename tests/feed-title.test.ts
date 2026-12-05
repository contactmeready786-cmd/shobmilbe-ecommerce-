// 🏷️ (owner, 2026-12-04) Merchant Center "Additional text found": sales talk and repeated phrases leave the FEED title.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feedTitle } from '../lib/services/feeds';

test('feed titles lose sales talk and repeats, keep the product', () => {
  assert.equal(feedTitle('Top Quality Female HDMI To Male Adapter'), 'Female HDMI To Male Adapter');
  assert.equal(feedTitle('Arduino Uno R3 Best Quality'), 'Arduino Uno R3');
  assert.equal(feedTitle('Torch Light Rechargeable Battery 3.6V Rechargeable Battery'), 'Torch Light Rechargeable Battery 3.6V');
  assert.equal(feedTitle('5mm Colored LED'), '5mm Colored LED');
  assert.equal(feedTitle('Hot Sale!!'), 'Hot Sale!!');
});
