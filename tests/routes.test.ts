// 🧭 Where shop addresses go: every page to lib/site.ts as finished HTML (no Next.js shop pages, no React on the phone),
// the customer forms to routes of their own, the admin's files to app/api/admin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { formRouteFor } from '../lib/next/routes';

test('the shop has no Next.js pages: only the forms\' route handlers live under app/(shop) (owner, 2026-12-05)', () => {
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else files.push(p); } };
  walk('app/(shop)');
  assert.deepEqual(files.filter((f) => !f.endsWith('/route.ts')), []);
  // proxy.ts lets shop pages through to lib/site.ts (the fallback rewrite) and runs no page gate of its own
  const proxy = readFileSync('proxy.ts', 'utf8');
  assert.ok(!/servedByNext|hasNextPage|drawableHere|shopGate/.test(proxy));
  assert.match(readFileSync('next.config.ts', 'utf8'), /destination: '\/api\/site\/:path\*'/);
});

test('customer forms have routes of their own (lib/shopx.tsx), which also open their pages', async () => {
  assert.equal(formRouteFor('/complaint'), '/api/forms/complaint');
  assert.equal(formRouteFor('/complaint/status'), '/api/forms/complaint');
  assert.equal(formRouteFor('/gift-card'), '/api/forms/gift-card');
  assert.equal(formRouteFor('/account'), '/api/forms/account');
  assert.equal(formRouteFor('/track'), '/api/forms/track');
  assert.equal(formRouteFor('/order/SM1/return'), '/api/forms/return');
  for (const p of ['/', '/checkout', '/cart', '/order/SM1', '/order/SM1/cancel', '/account/code', '/p/x']) assert.equal(formRouteFor(p), null, p);
  // every route file exists and hands its requests to the handler for it
  const routes: [string, string][] = [
    ['app/api/forms/complaint/route.ts', 'complaint'], ['app/api/forms/gift-card/route.ts', 'giftCard'], ['app/api/forms/account/route.ts', 'account'],
    ['app/api/forms/track/route.ts', 'track'], ['app/api/forms/return/route.ts', 'returnRequest'], ['app/(shop)/account/[...action]/route.ts', 'account'],
    ['app/(shop)/order/[code]/cancel/route.ts', 'orderSelf'], ['app/(shop)/order/[code]/edit/route.ts', 'orderSelf'],
  ];
  const shopx = await import('../lib/shopx');
  for (const [file, fn] of routes) {
    const src = readFileSync(file, 'utf8');
    assert.ok(src.includes(`formRoute(${fn})`) && /handle as POST/.test(src) && /handle as GET/.test(src), file);
    assert.equal(typeof (shopx as Record<string, unknown>)[fn], 'function', fn);
  }
});

test('the order page and the old invoice address share one address rule', async () => {
  const { ORDER_PAGE } = await import('../lib/shop/more');
  assert.ok(ORDER_PAGE.test('/order/SM1') && ORDER_PAGE.test('/order/SM1/invoice') && !ORDER_PAGE.test('/order/SM1/return'));
});

test('admin pages are drawn by Next.js; forms, files and data go to app/api/admin', async () => {
  const { adminServedByNext } = await import('../lib/next/routes');
  const a = (p: string, q = '', m = 'GET') => adminServedByNext(p, new URLSearchParams(q), m);
  for (const p of ['/admin', '/admin/orders', '/admin/orders/5', '/admin/products', '/admin/settings', '/admin/login']) assert.ok(a(p), p);
  for (const p of ['/admin/api/media', '/admin/orders/export.csv', '/admin/orders/invoice', '/admin/avatar/3', '/admin/pos/memo/4', '/admin/design/documents', '/admin/products/9/active', '/admin/no-such-page']) assert.equal(a(p), false, p);
  assert.equal(a('/admin/orders', '', 'POST'), false);
  assert.equal(a('/admin/orders', '__site=1'), false); // sent back by lib/next/admin.ts: app/api/admin answers
  assert.equal(a('/products'), false);
});

test('lib/next/admin-routes.ts lists today\'s admin pages (run tools/gen-admin-routes.ts after changing admin routes)', async () => {
  const { adminGetRoutes } = await import('./fixtures/admin-routes');
  const { ADMIN_GET_ROUTES } = await import('../lib/next/admin-routes');
  assert.deepEqual(ADMIN_GET_ROUTES.map(String), adminGetRoutes().map(String));
});

test('app/api/admin answers only admin addresses, for every way of asking', async () => {
  const src = readFileSync('app/api/admin/route.ts', 'utf8');
  for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) assert.ok(src.includes(`adminAnswer as ${m}`), m);
  const { adminAnswer, isAdminPath } = await import('../lib/next/admin-route');
  assert.ok(isAdminPath('/admin') && isAdminPath('/admin/orders') && !isAdminPath('/administrator') && !isAdminPath('/api/admin'));
  // opened directly (proxy.ts records /api/admin itself as the address asked for): nothing there
  const r = await adminAnswer(new Request('http://local/api/admin', { headers: { 'x-shop-url': '/api/admin' } }));
  assert.equal(r.status, 404);
});

test('a category has its own clean address /c/<slug> (catHref)', async () => {
  const { catHref } = await import('../lib/util');
  assert.equal(catHref('ac-remote'), '/c/ac-remote');
  assert.equal(catHref('a b'), '/c/a%20b');
});
