// /up — the outside "is the shop up?" check (outside uptime monitor, 2026-12-04). Open to every country and every robot
// (services/geolock.ts OPEN_PATHS) — the monitor's servers are abroad and were shown the country-block page, so it
// reported the shop "down" for weeks while it was up. Answers "ok" only when the database answers too.
import { apiRoute } from '@/lib/next/api';
import { up } from '@/lib/api/files';

export const dynamic = 'force-dynamic';
const answer = apiRoute(up, { bots: false });
export { answer as GET, answer as HEAD };
