// Runs before every request (Next.js 16 "proxy", formerly "middleware").
//  • The admin panel: its pages are drawn by Next.js (app/(admin)) behind the admin gate; its forms, files and
//    exports go to app/api/admin (lib/next/admin-route.ts).
//  • The customer forms (account, complaint, gift card, return request, order tracking): their own routes
//    (lib/shopx.tsx, app/api/forms/…), which open the form page too.
//  • Every other shop address — home, lists, product pages, blog, cart, checkout … — goes on to lib/site.ts (the
//    fallback rewrite in next.config.ts → app/api/site). It runs the shop's security gate and sends each page as
//    finished HTML, drawn on the server with the same React pieces (components/shop): no React on the visitor's phone,
//    no second copy of the page for it (owner, 2026-12-05: smaller, faster pages).
// The exact address the visitor asked for is passed on as x-shop-url — any copy the visitor sent is overwritten, so
// it can't be faked.
import { NextResponse, type NextRequest } from 'next/server';
import { adminServedByNext, formRouteFor } from './lib/next/routes';
import { adminGateOk } from './lib/gate';
import { BASE_HEADERS, adminCsp, adminHeaders } from './lib/security';

export async function proxy(request: NextRequest) {
  const url = request.nextUrl;
  const headers = new Headers(request.headers);
  headers.set('x-shop-url', url.pathname + url.search);
  let path = url.pathname;
  try { path = decodeURIComponent(path); } catch { /* keep as sent */ }
  if (path.length > 1) path = path.replace(/\/+$/, '');

  // 🔐 the admin panel: its pages are drawn by Next.js (app/(admin)); files, exports and forms by app/api/admin
  if (path === '/admin' || path.startsWith('/admin/')) return adminProxy(request, path, headers);

  // 🗂️ categories have their own clean address now (owner, 2026-11-27): /products?cat=ac-remote → /c/ac-remote,
  // keeping sort / filters / page. Permanent (301), so Google moves the old address's standing to the new one.
  const oldCat = path === '/products' && (request.method === 'GET' || request.method === 'HEAD') ? url.searchParams.get('cat') : null;
  if (oldCat) return NextResponse.rewrite(new URL('/api/site' + url.pathname + url.search, request.nextUrl.origin), { request: { headers } });

  // 📮 a customer form's address: its own route answers every request to it (opening the page included)
  const form = formRouteFor(path);
  if (form) return NextResponse.rewrite(new URL(form + url.search, request.nextUrl.origin), { request: { headers } });

  // everything else: the shop's pages and answers (lib/site.ts, through the fallback rewrite)
  return NextResponse.next({ request: { headers } });
}

async function adminProxy(request: NextRequest, path: string, headers: Headers) {
  const url = request.nextUrl;
  const toAdminRoute = () => {
    // the mark that sent this visit here (lib/next/admin.ts) is not passed on
    const q = new URLSearchParams(url.searchParams);
    q.delete('__site');
    const search = q.toString();
    headers.set('x-shop-url', url.pathname + (search ? '?' + search : ''));
    return NextResponse.rewrite(new URL('/api/admin' + (search ? '?' + search : ''), request.nextUrl.origin), { request: { headers } });
  };
  if (!adminServedByNext(path, url.searchParams, request.method)) return toAdminRoute();
  const plain: Record<string, string> = {};
  request.headers.forEach((v, k) => { plain[k] = v; });
  const gate = await adminGateOk({ headers: plain, socket: { remoteAddress: plain['x-real-ip'] || '' }, url: url.pathname + url.search }, request.method);
  if (!gate.ok) return toAdminRoute();
  // only scripts carrying this visit's nonce may run (lib/security.ts); Next.js puts it on its own scripts too
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
  headers.set('x-nonce', nonce);
  // (the development server needs eval for its error messages; the live site never allows it)
  const csp = process.env.NODE_ENV === 'development' ? adminCsp(nonce).replace("script-src 'self'", "script-src 'self' 'unsafe-eval'") : adminCsp(nonce);
  headers.set('content-security-policy', csp);
  const res = NextResponse.next({ request: { headers } });
  for (const [k, v] of Object.entries({ ...BASE_HEADERS, ...adminHeaders(nonce), 'Content-Security-Policy': csp })) res.headers.set(k, v);
  return res;
}

export const config = {
  // Next.js's own build files never need it, and neither do the site's fixed files (styles, browser code, icons): for
  // those it only passed the request on, so leaving them out saves a step on every file a page loads.
  matcher: ['/((?!_next/static|_next/image|css/|js/|brand/favicon-|brand/apple-touch-icon|flags/|downloads/|videos/|fonts/|favicon.ico|favicon.svg|icon-192.png|icon-512.png).*)'],
};
