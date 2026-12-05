// The first line of a product post (owner, 2026-12-05): the problem it solves, from the owner's editable list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hook, hooksOf, DEFAULT_HOOKS } from '../lib/services/autopost';
import type { Settings } from '../lib/types';

const S = (x: Record<string, string> = {}) => x as unknown as Settings;

test('autopost hook: a TV remote gets the remote line, from its category', () => {
  const line = hook({ name: 'Singer 4K Android Google TV Voice Remote', category: 'রিমোট কন্ট্রোল' }, S());
  assert.match(line, /রিমোট/);
});

test('autopost hook: short words match whole words only', () => {
  assert.match(hook({ name: 'TDA2003 Audio Amplifier IC', category: 'ইলেকট্রনিক্স' }, S()), /পার্টস/);
  // "ic" inside "Plastic" is not an IC
  assert.equal(hook({ name: 'Plastic Box', category: 'XYZ' }, S()), '');
  // a decoder chip with "Remote" in its name is not a TV remote
  assert.doesNotMatch(hook({ name: 'PT2272 RF Decoder Chip Remote Receiver', category: 'XYZ' }, S()), /টিভি/);
});

test('autopost hook: the owner\'s own list wins; an empty list means no line', () => {
  assert.equal(hook({ name: 'Soldering Iron 60W' }, S({ autopost_hooks: 'iron = 🔥 গরম লাইন' })), '🔥 গরম লাইন');
  assert.equal(hook({ name: 'Soldering Iron 60W' }, S({ autopost_hooks: '' })), '');
  assert.ok(hooksOf(S()).length >= 5);
  assert.ok(DEFAULT_HOOKS.split('\n').every((l) => l.includes('=')));
});
