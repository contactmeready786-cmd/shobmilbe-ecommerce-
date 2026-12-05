// 💽 What fills the server's disk (owner, 2026-12-05: "the disk is 9 GB — why? are needless files piling up?").
// Walks the folders the shop itself can read and adds up their real size on disk. It runs in the background at most
// every 6 hours (or when the owner presses "Measure again now"), yields to the website every 2000 files and stops at
// 400 000 files, so it never slows the shop. Whatever it cannot read (Ubuntu itself, the database files) is the rest.
import * as fs from 'node:fs';
import * as path from 'node:path';

export type DiskPart = { key: string; label: string; path: string; bytes: number; files: number; partial: boolean };
export type DiskUse = { at: Date; parts: DiskPart[]; ms: number };

// The places on the VPS (CLAUDE.md: /home/shop/app is the live site, the deploy builds in /home/shop/app-new,
// nightly database copies in /var/backups/shobmilbe). Missing or unreadable folders are simply left out.
const HOME = '/home/shop';
const PLACES: [string, string, string][] = [
  ['site_modules', 'Website: program libraries (node_modules)', `${HOME}/app/node_modules`],
  ['site_build', 'Website: built pages (.next, without cache)', `${HOME}/app/.next`],
  ['site_build_cache', 'Website: build cache (.next/cache)', `${HOME}/app/.next/cache`],
  ['site_other', 'Website: code and pictures (the rest of the app folder)', `${HOME}/app`],
  ['deploy_copy', 'Update copy (app-new, used while an update is built)', `${HOME}/app-new`],
  ['deploy_old', 'Previous version kept for rollback (app-old)', `${HOME}/app-old`],
  ['npm_cache', 'Download cache of npm (~/.npm)', `${HOME}/.npm`],
  ['user_cache', 'Other caches (~/.cache)', `${HOME}/.cache`],
  ['backups', 'Nightly database copies', '/var/backups/shobmilbe'],
  ['logs', 'Server logs (/var/log)', '/var/log'],
  ['tmp', 'Temporary files (/tmp)', '/tmp'],
];
const MAX_FILES = 400_000;

async function walk(dir: string, skip: Set<string>, budget: { left: number }): Promise<{ bytes: number; files: number; partial: boolean }> {
  let bytes = 0, files = 0, partial = false;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    if (skip.has(d)) continue;
    let entries: fs.Dirent[];
    try { entries = await fs.promises.readdir(d, { withFileTypes: true }); } catch { partial = true; continue; }
    for (const e of entries) {
      if (--budget.left <= 0) return { bytes, files, partial: true };
      const p = path.join(d, e.name);
      if (e.isDirectory()) { stack.push(p); continue; }
      if (!e.isFile()) continue;
      try { const st = await fs.promises.lstat(p); bytes += (st.blocks || 0) * 512 || st.size; files++; } catch { partial = true; }
      if (files % 2000 === 0) await new Promise((r) => setImmediate(r));
    }
  }
  return { bytes, files, partial };
}

async function measureNow(): Promise<DiskUse> {
  const t = Date.now();
  const budget = { left: MAX_FILES };
  const parts: DiskPart[] = [];
  // nested places are counted once: ".next" without its cache, "app" without node_modules and .next
  const nested: Record<string, string[]> = {
    site_build: [`${HOME}/app/.next/cache`],
    site_other: [`${HOME}/app/node_modules`, `${HOME}/app/.next`],
  };
  for (const [key, label, p] of PLACES) {
    try { if (!fs.statSync(p).isDirectory()) continue; } catch { continue; }
    const r = await walk(p, new Set(nested[key] || []), budget);
    parts.push({ key, label, path: p, ...r });
  }
  parts.sort((a, b) => b.bytes - a.bytes);
  return { at: new Date(), parts, ms: Date.now() - t };
}

let last: DiskUse | null = null;
let running: Promise<DiskUse> | null = null;
const EVERY = 6 * 3600e3;

/** The last measurement (null before the first one finishes); starts a new one in the background when it is old. */
function diskUse(fresh = false): DiskUse | null {
  if (!running && (fresh || !last || Date.now() - last.at.getTime() > EVERY)) {
    running = measureNow().then((r) => { last = r; return r; }).finally(() => { running = null; });
    running.catch(() => {});
  }
  return last;
}
/** For the page: waits a moment for a measurement that is under way, so the first visit usually shows numbers. */
export async function diskUseSoon(fresh = false, waitMs = 4000): Promise<DiskUse | null> {
  const now = diskUse(fresh);
  if (!running) return now;
  return Promise.race([running.catch(() => now), new Promise<DiskUse | null>((r) => setTimeout(() => r(now), waitMs))]);
}
