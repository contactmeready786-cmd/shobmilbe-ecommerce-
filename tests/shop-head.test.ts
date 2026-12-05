// 🔎 The head tags every shop page sends (lib/views/layout.tsx HeadTags): title, description, canonical link, Open Graph,
// noindex — and, since the shop's pages are finished HTML (owner, 2026-12-05), nothing from React or Next.js on the phone.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { shopLayout } from '../lib/views/layout';
import { loadRenderer } from '../lib/react/render';
import { raw } from '../lib/util';
import type { Settings } from '../lib/types';

before(loadRenderer);

const s = { store_name: 'সবমিলবে', session_secret: 'x', site_url: 'https://shobmilbe.com/', seo_description: 'দোকানের কথা' } as Settings;
const page = (o: Record<string, unknown>) => String(shopLayout({ settings: s, title: '', body: raw('<p>x</p>'), categories: [], pages: [], ...o } as unknown as Parameters<typeof shopLayout>[0]));

test('title, description, canonical, picture', () => {
  const h = page({ title: 'Arduino Uno', canonical: '/p/uno', image: '/media/5', description: 'বিবরণ' });
  assert.match(h, /<title>Arduino Uno \| সবমিলবে<\/title>/);
  assert.match(h, /<meta name="description" content="বিবরণ"\/?>/);
  assert.match(h, /<link rel="canonical" href="https:\/\/shobmilbe\.com\/p\/uno"\/?>/);
  assert.match(h, /<meta property="og:image" content="https:\/\/shobmilbe\.com\/media\/5"\/?>/);
  assert.match(h, /<meta property="og:type" content="website"\/?>/);
});

test('product pages say og:type product; the home page uses the shop title; noindex when asked', () => {
  assert.match(page({ title: 'X', type: 'product' }), /<meta property="og:type" content="product"\/?>/);
  const home = page({ noindex: true });
  assert.match(home, /<title>[^<]*সবমিলবে[^<]*<\/title>/);
  assert.match(home, /<meta name="robots" content="noindex"\/?>/);
  assert.match(home, /<meta name="description" content="দোকানের কথা"\/?>/);
});

test('a finished HTML page: no React data, no Next.js scripts', () => {
  const h = page({ title: 'X' });
  assert.ok(h.startsWith('<!doctype html><html lang="bn">'));
  assert.ok(!/__next_f|_next\/static|data-reactroot/.test(h));
});
