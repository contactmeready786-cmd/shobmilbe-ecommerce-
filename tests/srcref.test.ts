// 🔒 Source references (lib/services/srcref.ts, owner 2026-12-05): the shop keeps where an imported product came from
// only as a neutral code — the same code every time, so "imported before?", grouping and the own-supplier rule work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neutralRef, neutralHost, isOwnRef, sourceLabel, pathKey, isNeutralHost } from '../lib/services/srcref';

test('a source becomes a neutral code, the same every time', () => {
  const a = neutralRef('xyzshop.com#/product/lm358');
  assert.match(a, /^src-[0-9a-f]{10}#\/product\/lm358$/);
  assert.equal(neutralRef('www.XyzShop.com#/product/lm358'.toLowerCase()), neutralRef('xyzshop.com#/product/lm358'));
  assert.equal(neutralRef(a), a); // already neutral: unchanged
  assert.notEqual(neutralHost('xyzshop.com'), neutralHost('abcshop.com'));
  assert.ok(!/xyzshop/.test(a));
});

test('the shop’s own sources stay as they are', () => {
  assert.equal(neutralRef('file#12'), 'file#12');
  assert.equal(neutralRef('shobmilbe.com#/p/abc'), 'shobmilbe.com#/p/abc');
  assert.equal(neutralRef(''), '');
  assert.ok(isOwnRef('shobmilbe.com#/p/abc'));
  assert.ok(isOwnRef('own-0123456789#1'));
  assert.ok(!isOwnRef(neutralRef('xyzshop.com#1')));
  assert.ok(isNeutralHost('src-0123456789'));
});

test('labels and old-link codes carry no address', () => {
  assert.match(sourceLabel(neutralHost('xyzshop.com')), /^Source [0-9A-F]{6}$/);
  assert.match(pathKey('/p/old-link'), /^h:[0-9a-f]{32}$/);
  assert.equal(pathKey('/p/old-link'), pathKey('/p/old-link'));
});
