// 📝 (owner, 2026-12-05) অটো ব্লগ: genuinely new price-list articles every week (sub-categories, a few per week),
// weekly refreshes, and an article switched to draft by itself when its category runs out of products — the owner's
// own drafts are never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const URL_ = process.env.TEST_DATABASE_URL || '';
if (URL_ && !/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL_)) throw new Error('Tests run only on a throw-away database on this computer, never on the live shop database.');
if (URL_) process.env.DATABASE_URL = URL_;
const skip = URL_ ? false : 'needs TEST_DATABASE_URL (a throw-away Postgres)';

import * as db from '../lib/db';
import { closeConnection } from '../lib/pg';
import * as autoblog from '../lib/services/autoblog';
import type { Settings } from '../lib/types';

test('article names people search: a brand under a remote type, "মেয়েদের ফ্যাশন"', () => {
  const root = { id: 1, name: 'রিমোট কন্ট্রোল', slug: 'remote', parent_id: null };
  const ac = { id: 2, name: 'এসি রিমোট', slug: 'ac-remote', parent_id: 1 };
  assert.equal(autoblog.labelOf(ac, root, 1), 'এসি রিমোট');
  assert.equal(autoblog.labelOf({ id: 3, name: 'LG', slug: 'ac-remote-lg', parent_id: 2 }, ac, 2), 'LG এসি রিমোট');
  assert.equal(autoblog.labelOf({ id: 4, name: 'ইউনিভার্সাল রিমোট', slug: 'ac-remote-universal', parent_id: 2 }, ac, 2), 'ইউনিভার্সাল এসি রিমোট');
  assert.equal(autoblog.labelOf({ id: 5, name: 'মেয়েদের', slug: 'women', parent_id: 9 }, { id: 9, name: 'ফ্যাশন', slug: 'fashion', parent_id: null }, 1), 'মেয়েদের ফ্যাশন');
  assert.equal(autoblog.labelOf({ id: 6, name: 'সেন্সর', slug: 'sensors', parent_id: 9 }, { id: 9, name: 'ইলেকট্রনিক্স', slug: 'electronics', parent_id: null }, 1), 'সেন্সর');
});

before(async () => { if (!skip) await db.ensureReady(); });
after(() => closeConnection());

const tag = `t${Date.now()}`;
async function cat(name: string, slug: string, parent: number | null) {
  return (await db.one<{ id: number }>('INSERT INTO categories(name, slug, parent_id) VALUES($1,$2,$3) RETURNING id', [name, `${tag}-${slug}`, parent]))!.id;
}
async function products(catId: number, n: number, out = false) {
  for (let i = 0; i < n; i++) {
    const r = await db.one<{ id: number }>(`INSERT INTO products(name, slug, price, category_id, active) VALUES($1,$2,$3,$4,true) RETURNING id`,
      [`${tag} পণ্য ${catId}-${i}`, `${tag}-p-${catId}-${i}-${out ? 'o' : 'i'}`, 50 + i, catId]);
    await db.q(`UPDATE products SET supplier_out=$2, stock=$3 WHERE id=$1`, [r!.id, out, out ? 0 : 100]);
  }
}
const posts = () => db.q<{ auto_key: string; status: string; auto_paused: boolean; title: string; content: string }>(
  `SELECT auto_key, status, auto_paused, title, content FROM blog_posts WHERE auto_key LIKE 'price-list:%'`);

test('new articles a few per week, refresh, auto-draft and back, owner draft left alone', { skip }, async () => {
  // only this test's categories count: everything else is switched off for the run
  const was = await db.q<{ id: number }>(`SELECT id FROM categories WHERE coalesce(active,true) AND slug NOT LIKE $1`, [`${tag}-%`]);
  await db.q(`UPDATE categories SET active=false WHERE slug NOT LIKE $1`, [`${tag}-%`]);
  try {
  await db.q(`DELETE FROM blog_posts WHERE auto_key LIKE 'price-list:%'`); // a throw-away database: start clean
  const root = await cat('রিমোট কন্ট্রোল', 'remote', null);
  const ac = await cat('এসি রিমোট', 'ac', root);
  const lg = await cat('LG', 'ac-lg', ac);
  const gree = await cat('Gree', 'ac-gree', ac);
  const other = await cat('অন্যান্য কোম্পানি', 'ac-other', ac);
  const tv = await cat('টিভি রিমোট', 'tv', root);
  const digital = await cat('ডিজিটাল প্রোডাক্ট', 'digital', null);
  await products(lg, 6); await products(gree, 5); await products(other, 7); await products(tv, 6);
  await products(digital, 5);
  const s = { store_name: 'সবমিলবে', session_secret: 'x', autoblog_on: '1', autoblog_new_week: '2', autoblog_min: '5' } as Settings;

  // the main categories come first and do not use up the week's room; then two sub-categories, then nothing more
  for (let i = 0; i < 6; i++) await autoblog.run(s, { max: 1 });
  let all = await posts();
  const keys = new Set(all.map((p) => p.auto_key));
  assert.ok(keys.has(`price-list:${root}`) && keys.has(`price-list:${digital}`), 'both main categories written');
  const subs = all.filter((p) => ![`price-list:${root}`, `price-list:${digital}`].includes(p.auto_key));
  assert.equal(subs.length, 2, 'two new sub-category articles this week');
  assert.ok(subs.some((p) => p.auto_key === `price-list:${ac}`), 'এসি রিমোট is written first (most in stock)');
  assert.ok(!keys.has(`price-list:${other}`), 'no article for the "others" bucket');
  assert.ok((await autoblog.waiting(s)) >= 1, 'the rest wait for next week');

  // next week: the rest come; the LG title says which remote it is
  await db.q(`UPDATE blog_posts SET created_at = now() - interval '8 days' WHERE auto_key LIKE 'price-list:%'`);
  for (let i = 0; i < 6; i++) await autoblog.run(s, { max: 1 });
  all = await posts();
  const lgPost = all.find((p) => p.auto_key === `price-list:${lg}`);
  assert.ok(lgPost && lgPost.title.startsWith('LG এসি রিমোট দাম বাংলাদেশে'), lgPost?.title);
  const rootPost = all.find((p) => p.auto_key === `price-list:${root}`)!;
  assert.equal(rootPost.status, 'published');

  // ডিজিটাল প্রোডাক্ট emptied → its article goes to draft by itself; the owner's own draft stays a draft
  await db.q(`UPDATE products SET supplier_out=true, stock=0 WHERE category_id=$1`, [digital]);
  await db.q(`UPDATE blog_posts SET status='draft' WHERE auto_key=$1`, [`price-list:${tv}`]);
  await autoblog.run(s, { max: 1 });
  all = await posts();
  const dPost = all.find((p) => p.auto_key === `price-list:${digital}`)!;
  assert.equal(dPost.status, 'draft'); assert.equal(dPost.auto_paused, true);
  const tvPost = all.find((p) => p.auto_key === `price-list:${tv}`)!;
  assert.equal(tvPost.status, 'draft'); assert.equal(tvPost.auto_paused, false);

  // products back in stock → the shop's draft comes back by itself, the owner's draft still doesn't
  await db.q(`UPDATE products SET supplier_out=false, stock=100 WHERE category_id=$1`, [digital]);
  await db.q(`UPDATE blog_posts SET updated_at = now() - interval '8 days' WHERE auto_key LIKE 'price-list:%'`);
  for (let i = 0; i < 10; i++) await autoblog.run(s, { max: 1 });
  all = await posts();
  assert.equal(all.find((p) => p.auto_key === `price-list:${digital}`)!.status, 'published');
  assert.equal(all.find((p) => p.auto_key === `price-list:${tv}`)!.status, 'draft');
  // the main article links to its sub-category articles
  assert.match(all.find((p) => p.auto_key === `price-list:${root}`)!.content, /## আরো দাম তালিকা[\s\S]*এসি রিমোট দাম বাংলাদেশে/);
  } finally {
    await db.q(`UPDATE categories SET active=true WHERE id = ANY($1::int[])`, [was.map((r) => r.id)]);
  }
});
