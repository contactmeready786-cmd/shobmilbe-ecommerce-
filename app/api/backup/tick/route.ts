// /api/backup/tick — the daily backup (server's timer; lib/api/files.ts)
import { apiRoute } from '@/lib/next/api';
import { backupTick } from '@/lib/api/files';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const answer = apiRoute(backupTick);
export { answer as GET, answer as POST, answer as PUT, answer as PATCH, answer as DELETE, answer as OPTIONS, answer as HEAD };
