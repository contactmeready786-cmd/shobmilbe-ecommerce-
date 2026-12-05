// ☀️ Morning briefing (owner, 2026-12-04): every morning the owner gets one short message — on the phone (admin app),
// by e-mail and on Telegram when those are set — saying what to do today: the shop's own to-do list (orders to confirm,
// complaints, products missing pictures …, Admin → Growth guide), today's online routine (what to post where) and the
// week's routine still open. Everything the shop can do by itself (auto posts, SEO, feeds) it already does; this is only
// the part that needs a person. The owner sets the time, switches it off and edits the daily routine on Growth guide.
import * as db from '../db';
import * as notify from './notify';
import type { Settings } from '../types';

/** today's online routine — one line per day, Saturday first (Bangladesh's week). Changed on Growth guide. */
export const DEFAULT_PLAN = [
  'শনিবার: নতুন বা বেশি বিক্রির ১টা পণ্যের ছবিসহ পোস্ট Facebook পেজে, তারপর Group posts থেকে ২–৩টা গ্রুপে শেয়ার',
  'রবিবার: একটা পণ্য "কীভাবে কাজ করে" — ৩০ সেকেন্ডের ভিডিও (Reels / YouTube Shorts / TikTok), Video posts থেকে পেজে দিন',
  'সোমবার: কাস্টমারের রিভিউ বা ডেলিভারির ছবি পোস্ট (কাস্টমারের নাম-নম্বর ঢেকে) — নতুন কাস্টমার ভরসা পায়',
  'মঙ্গলবার: একটা ছোট অফার বা কুপন চালু করে পোস্ট দিন (Checkout & pricing → Coupons)',
  'বুধবার: একটা প্রজেক্ট কিট বা শেখার পোস্ট (যেমন "Arduino দিয়ে লাইট জ্বালানো") — ছাত্র আর শখের মানুষ আসে',
  'বৃহস্পতিবার: Marketplace helper থেকে ১০টা পণ্য Facebook Marketplace-এ দিন / পুরোনোগুলো রিনিউ করুন',
  'শুক্রবার: সপ্তাহের হিসাব দেখুন (Reports), "কাস্টমার খুঁজেছে কিন্তু পায়নি" তালিকা থেকে নতুন পণ্য আনার সিদ্ধান্ত',
].join('\n');

/** Bangladesh time now: date (YYYY-MM-DD), hour, minute, weekday (0 = Sunday) */
export function bdNow(d = new Date()) {
  const t = new Date(d.getTime() + 6 * 3600e3);
  return { ymd: t.toISOString().slice(0, 10), h: t.getUTCHours(), m: t.getUTCMinutes(), wd: t.getUTCDay() };
}
/** the routine line for this weekday (the plan starts on Saturday) */
export function planFor(plan: string, wd: number): string {
  const lines = String(plan || DEFAULT_PLAN).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '';
  const idx = (wd + 1) % 7; // Saturday (6) → 0, Sunday (0) → 1 …
  return lines[idx % lines.length] || '';
}
/** "08:30" → minutes after midnight (default 8:30) */
export function sendAt(v: unknown): number {
  const m = String(v || '').match(/^(\d{1,2}):(\d{2})$/);
  const h = m ? Math.min(23, Number(m[1])) : 8;
  return h * 60 + (m ? Math.min(59, Number(m[2])) : 30);
}

export function compose(site: string, d: { today: [string, string, string, string][]; weekLeft: [string, string][] }, plan: string) {
  const lines: string[] = [];
  lines.push('📌 আজকের জরুরি কাজ');
  if (d.today.length) d.today.slice(0, 8).forEach(([ic, t, , link]) => lines.push(`${ic} ${t} — ${site}${link}`));
  else lines.push('✅ জরুরি কিছু নেই।');
  if (plan) { lines.push('', '📣 আজকের অনলাইন রুটিন', plan); }
  if (d.weekLeft.length) { lines.push('', '🗓️ এই সপ্তাহে যা বাকি'); d.weekLeft.forEach(([t]) => lines.push(`• ${t}`)); }
  lines.push('', `পুরো গাইড: ${site}/admin/growth`);
  return lines.join('\n');
}

/** run every few minutes (lib/api/files.ts runShopJobs); sends once a day at the chosen time */
export async function tick(settings: Settings): Promise<void> {
  if (settings.briefing_on === '0') return;
  const now = bdNow();
  if (settings.briefing_last === now.ymd) return;
  if (now.h * 60 + now.m < sendAt(settings.briefing_time)) return;
  await db.setSetting('briefing_last', now.ymd); // once a day, even if a channel fails
  const { briefingData } = await import('../admin/growth');
  const d = await briefingData(settings as Record<string, unknown>);
  const site = String(settings.site_url || 'https://shobmilbe.com').replace(/\/+$/, '');
  const plan = planFor(String(settings.briefing_plan || ''), now.wd);
  const text = compose(site, d, plan);
  const subject = `☀️ সবমিলবে — আজকের কাজ (${now.ymd})`;
  const jobs: Promise<unknown>[] = [
    notify.pushJob('briefing', { title: '☀️ আজকের কাজ', body: (d.today[0] ? d.today[0][1] : 'জরুরি কিছু নেই') + (plan ? `\n${plan.slice(0, 120)}` : ''), url: '/admin/growth', tag: 'briefing' }),
  ];
  if (notify.emailConfig(settings).ready) jobs.push(notify.sendEmail(settings, subject, text).then(() => db.logIntegration('briefing', 'email', true, 'পাঠানো হয়েছে'), (e: Error) => db.logIntegration('briefing', 'email', false, e.message)));
  if (notify.tgConfig(settings).ready) jobs.push(notify.sendTelegram(settings, `*${subject}*\n\n${text}`).catch(() => null));
  await Promise.all(jobs);
}
