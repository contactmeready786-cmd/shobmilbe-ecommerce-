// 🌍 A visitor's country / region / city, as the server's front (nginx, Cloudflare) passes them on.
// nginx sets x-geo-country / x-geo-region / x-geo-city (it overwrites whatever a visitor sends); Cloudflare's own
// cf-ipcountry / cf-region-code / cf-ipcity are read when those are missing. Locally there is nothing: all ''.
type Headers = Record<string, string | string[] | undefined>;
function read(h: Headers, name: string): string {
  const v = h[name];
  const s = String(Array.isArray(v) ? v[0] : v || '').trim();
  try { return decodeURIComponent(s); } catch (_) { return s; }
}
export function geoCountry(h: Headers): string { return (read(h, 'x-geo-country') || read(h, 'cf-ipcountry')).toUpperCase().slice(0, 2); }
export function geoRegion(h: Headers): string { return (read(h, 'x-geo-region') || read(h, 'cf-region-code')).slice(0, 10); }
export function geoCity(h: Headers): string { return (read(h, 'x-geo-city') || read(h, 'cf-ipcity')).slice(0, 80); }
