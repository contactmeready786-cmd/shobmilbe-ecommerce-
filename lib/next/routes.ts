import { ADMIN_GET_ROUTES } from './admin-routes';

// ---------------------------------------------------------------- shop
// The shop's pages are answered by lib/site.ts (proxy.ts lets them through to the fallback rewrite); only the customer
// forms have routes of their own.

/** A customer page that takes forms (or a look-up with a number + phone): the route that answers every request to it —
 * opening the page, a form sent to it, a look-up, or the page when it's switched off (lib/shopx.tsx). */
export function formRouteFor(path: string): string | null {
  if (path === '/complaint' || path === '/complaint/status') return '/api/forms/complaint';
  if (path === '/gift-card') return '/api/forms/gift-card';
  if (path === '/account') return '/api/forms/account';
  if (path === '/track') return '/api/forms/track';
  if (/^\/order\/[A-Za-z0-9]+\/return$/.test(path)) return '/api/forms/return';
  return null;
}

// ---------------------------------------------------------------- admin
// Admin addresses that answer with a file, a picture, a print page or data rather than an admin page: always the
// admin route (app/api/admin). (Any other admin page that turns out not to be a page is sent there too — lib/next/admin.ts.)
const ADMIN_SITE = [
  /^\/admin\/api\//, /\.(csv|xlsx|json|txt|xml|pdf)$/, /^\/admin\/avatar\//, /\/photo\/\d+$/, /^\/admin\/suppliers\/\d+\/card\/(front|back)$/,
  /^\/admin\/orders\/(invoice|checklist)$/, /^\/admin\/orders\/\d+\/mushak$/, /^\/admin\/products\/labels$/, /^\/admin\/pos\/memo\//,
  /^\/admin\/reports\/staff$/, /^\/admin\/accounts\/vat\/return$/, /^\/admin\/reach(\/live)?$/, /^\/admin\/design\/documents$/, /^\/admin\/marketing\/email\/preview$/,
];

/** Is this an admin page request drawn by Next.js (app/(admin))? Forms (POST), files and addresses without a page
 * (lib/next/admin-routes.ts) go to app/api/admin. */
export function adminServedByNext(path: string, query: URLSearchParams, method: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (path !== '/admin' && !path.startsWith('/admin/')) return false;
  if (query.has('__site')) return false;
  // a page's download links (?excel=…, ?export=…) answer with a file
  if (['excel', 'export', 'download', 'csv', 'xlsx'].some((k) => query.has(k))) return false;
  if (ADMIN_SITE.some((re) => re.test(path))) return false;
  return ADMIN_GET_ROUTES.some((r) => (typeof r === 'string' ? r === path : r.test(path)));
}
