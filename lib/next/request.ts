// What a Next.js admin page needs from the request, read once per visit (React cache): the shop's settings and the
// address the visitor asked for (proxy.ts writes it as x-shop-url).
import { cache } from 'react';
import { headers } from 'next/headers';
import * as db from '../db';
import type { Settings } from '../types';

export const getSettings = cache(async (): Promise<Settings> => {
  await db.ensureReady();
  return db.getSettings();
});

/** The address the visitor asked for (proxy.ts writes it), e.g. "/admin/orders" and its ?query. */
export const getRequestUrl = cache(async (): Promise<URL> => {
  const h = await headers();
  return new URL(h.get('x-shop-url') || '/', 'http://local');
});
