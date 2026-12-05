// 🔒 Source references (owner, 2026-12-05). A product brought in with পণ্য আমদানি remembers where it came from, so the
// same product is never imported twice and products from one source can be checked together (pictures, descriptions).
// The shop keeps that only as a neutral code: "src-1a2b3c4d5e#<item>" — never another shop's name or web address.
// The code is the same every time for the same source, so every check that needs "same source / same item" keeps
// working; it cannot be read back into a name.
//   • '' / 'file' / the shop's own old site stay as they are (they are the shop's own).
//   • a source the owner counts as his own supplier is "own-…" (always kept in stock, catalog COPIED_OUT_SQL).
import crypto from 'node:crypto';

const SALT = 'shobmilbe/src/v1';
const OWN_HOST = 'shobmilbe.com';
// sha-256 codes of sources that are the owner's own suppliers (no names kept here)
const OWN_CODES = new Set(['22739dad9e']);

const sha = (s: string) => crypto.createHash('sha256').update(SALT).update('\0').update(s).digest('hex');

/** "www.Example.com/" → "example.com" (the store part of a marketplace link stays: "market.com/store") */
function cleanHost(h: string): string {
  return String(h || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
}

/** true for refs that need no change: none, a file, the shop's own site, or already neutral */
export function isNeutralHost(host: string): boolean {
  const h = cleanHost(host);
  return !h || h === 'file' || h === OWN_HOST || /^(src|own)-[0-9a-f]{10}$/.test(h);
}

/** The neutral code for a source: "src-…" or, for the owner's own supplier, "own-…". */
export function neutralHost(host: string): string {
  const h = cleanHost(host);
  if (isNeutralHost(h)) return h;
  const code = sha(h).slice(0, 10);
  return (OWN_CODES.has(code) ? 'own-' : 'src-') + code;
}

/** A full import reference ("host#item") with the host made neutral; the item part is kept so matching still works. */
export function neutralRef(ref: unknown): string {
  const s = String(ref || '');
  if (!s) return '';
  const i = s.indexOf('#');
  const host = i < 0 ? s : s.slice(0, i);
  const rest = i < 0 ? '' : s.slice(i);
  return (neutralHost(host) + rest).toLowerCase().slice(0, 300);
}

/** true when a stored reference belongs to the owner's own sources (old own site or an own supplier) */
export function isOwnRef(ref: unknown): boolean {
  const host = String(ref || '').split('#')[0];
  return host === OWN_HOST || host.startsWith('own-');
}

/** How a source is shown in the admin: "Source 1A2B3C" (own supplier: "Own supplier 1A2B3C"). */
export function sourceLabel(host: string): string {
  const h = String(host || '');
  if (h.startsWith('src-')) return 'Source ' + h.slice(4, 10).toUpperCase();
  if (h.startsWith('own-')) return 'Own supplier ' + h.slice(4, 10).toUpperCase();
  return h;
}

/** A redirect key that keeps an old link working without keeping the old address as text. */
export function pathKey(path: string): string {
  return 'h:' + sha('path:' + String(path || '')).slice(0, 32);
}

export const _test = { sha, cleanHost, OWN_CODES };
