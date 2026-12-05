// Admin → পণ্য → ওয়াটারমার্ক ও ডুপ্লিকেট → ⬜ ব্যাকগ্রাউন্ড সাদা (owner, 2026-10-24).
// The pictures of products copied from another shop (or any product) get a pure white background: an AI cuts the
// product out in the owner's own browser (client/admin/whiten.ts — free, no picture leaves for another service),
// the owner sees before / after and keeps only the good ones. The original always stays and can be put back.
// Nothing runs by itself. lib/models/whiten.ts does the swap.
import { sourceLabel } from '../services/srcref';
import { Val, attrValue, jsxList } from '../react/html';
import { bn, int, str, ifKey } from '../util';
import * as db from '../db';
import * as ui from './ui';
import * as ghfile from '../services/ghfile';
import * as security from '../security';
import * as W from '../models/whiten';
import * as cloud from '../models/whitencloud';
import { safeFetch } from '../services/safefetch';
import type { AdminCtx, RouteMatch } from '../types';

const BASE = '/admin/products/whiten';
const REPO_NAME = cloud.REPO.split('/')[1] || cloud.REPO;

/**
 * ⚡ GitHub key card (owner, 2026-11-20: "the big open banner is too much — make it small and smart"):
 * one compact card beside the page title — status, the saved key (last 4 only) with Change / delete, and the 5 setup
 * steps as one small line (full wording on hover). Nothing folds (2026-11-19 rule); same form actions as before.
 */
function keyCard(token: string) {
  const on = !!token;
  const STEPS: [string, string][] = [
    ['Open GitHub', 'Log in to GitHub and open the new token page'],
    ['Name', 'Token name: shobmilbe whiten · Expiration: the longest (or No expiration)'],
    ['Repo', `Repository access → Only select repositories → ${REPO_NAME}`],
    ['Permissions', 'Repository permissions: Actions → Read and write, and Contents → Read-only'],
    ['Paste', 'Generate token → copy the github_pat_… text and paste it in the box above'],
  ];
  return <section className="ghkey" id="fast" aria-label="GitHub key">
    <div className="ghkey-head"><span className={`ghkey-ico ${on ? 'on' : ''}`} aria-hidden="true">⚡</span>
      <div className="ghkey-t"><b>GitHub key</b><small>{on ? 'Pictures ready in 1–3 min' : 'Without a key GitHub may start 30–60 min late'}</small></div>
      <span className={`ghkey-pill ${on ? 'on' : ''}`}>{on ? 'Connected' : 'Not connected'}</span></div>
    <div className="ghkey-row"><form method="post" action="/admin/products/whiten/token" className="ghkey-form">
      <input type="password" name="token" autoComplete="off" aria-label="GitHub key" placeholder={on ? `github_pat_••••••${token.slice(-4)}` : 'github_pat_…'} />
      <button className="btn btn-sm">{on ? 'Change' : 'Test and save'}</button></form>
      {on ? <form method="post" action="/admin/products/whiten/token" className="ghkey-del" data-confirm="চাবি মুছে ফেলবেন? তখন ছবি GitHub-এর নিজের সময়সূচিতে তৈরি হবে।"><input type="hidden" name="action" defaultValue="clear" /><button className="btn btn-sm btn-ghost" aria-label="Delete key" title="Delete key">🗑</button></form> : null}</div>
    <div className="ghkey-steps">{jsxList(STEPS.map(([t, tip], i) => <span title={tip}><i>{i + 1}</i>{i === 0 ? <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">{t}</a> : t}</span>))}</div>
  </section>;
}
const PER_PAGE = 12;
const HOST = "split_part(p.import_ref, '#', 1)";
const ALL = '*';
// 👟 products made one pair (owner, 2026-11-23: "their pictures still say 3 pairs — list them here so I can fix the
// pictures"): one group across all shops (lib/models/packsingle.ts pack_singles, kind 'pair')
const PAIRS = 'pairs';
const PAIR_IDS = `SELECT (e->>'id')::int FROM pack_singles b CROSS JOIN LATERAL jsonb_array_elements(b.data) e WHERE b.kind='pair' AND b.undone_at IS NULL`;
// 🔎 Picture check (owner, 2026-11-23: "find pictures whose written text says something the title doesn't, and
// pictures on a solid black/green/red/blue background"): the list Claude made by reading every picture
// (settings.pic_check = {"<product id>": "why"}), shown here as its own group with the reason under each product
const CHECK = 'check';
const checkList = (s: object): Record<string, string> => { try { const v = JSON.parse(String((s as Record<string, unknown>).pic_check || '{}')); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
const FILTERS: Record<string, string> = { todo: 'Still to do', done: '⬜ Whitened', ok: '✅ Original kept', all: 'All' };

async function hosts() {
  const shops = await db.q<{ host: string; n: number }>(`SELECT ${HOST} AS host, count(*)::int AS n FROM products p
    WHERE p.import_ref <> '' AND p.parent_id IS NULL AND ${HOST} NOT IN ('', 'file') GROUP BY 1 ORDER BY count(*) DESC`);
  const pairs = (await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM products p WHERE p.id IN (${PAIR_IDS})`).catch(() => null))?.n || 0;
  const checks = Object.keys(checkList(await db.getSettings())).length;
  return [...(checks ? [{ host: CHECK, n: checks }] : []), ...(pairs ? [{ host: PAIRS, n: pairs }] : []), ...shops, { host: ALL, n: 0 }];
}

async function page(ctx: AdminCtx) {
  // 🔎 every product's pictures and where it was copied from, for the owner-run picture check (format=audit)
  if (ctx.query.get('format') === 'audit' && ctx.user.role === 'owner') {
    return ctx.json(200, await db.q(`SELECT p.id, p.sku, p.name, p.active, p.stock, ${HOST} AS host,
        coalesce((SELECT json_agg(json_build_object('id', m.id, 'white', m.wb_from IS NOT NULL) ORDER BY m.sort, m.id) FROM media m WHERE m.owner_type='product' AND m.owner_id=p.id), '[]') AS pics
      FROM products p WHERE p.parent_id IS NULL ORDER BY p.id`));
  }
  const checks = checkList(ctx.settings);
  const list = await hosts();
  const wanted = str(ctx.query.get('host'), 120);
  // the biggest source first when nothing is chosen
  const host = list.some((h) => h.host === wanted) ? wanted : list[0].host;
  const f = ifKey(FILTERS, ctx.query.get('f'), host === PAIRS || host === CHECK ? 'all' : 'todo');
  const pg = Math.max(1, int(ctx.query.get('page'), 1));
  // 🔎 ?sku=1374 — one product, whichever shop it came from (owner, 2026-11-15: a picture with another site's address)
  const sku = str(ctx.query.get('sku'), 40).trim();
  const checkIds = Object.keys(checks).map((x) => int(x)).filter((x) => x > 0);
  const cond = sku ? 'p.sku=$1' : host === ALL ? 'TRUE' : host === PAIRS ? `p.id IN (${PAIR_IDS})` : host === CHECK ? 'p.id = ANY($1::int[])' : `${HOST}=$1`;
  const args = sku ? [sku] : host === ALL || host === PAIRS ? [] : host === CHECK ? [checkIds] : [host];
  // to do = a picture neither whitened nor marked "✅ original is fine" by the owner (owner, 2026-11-17)
  const has = (what: 'todo' | 'done' | 'ok') => `EXISTS (SELECT 1 FROM media m WHERE m.owner_type='product' AND m.owner_id=p.id AND ${what === 'done' ? 'm.wb_from IS NOT NULL' : what === 'ok' ? 'm.wb_from IS NULL AND m.wb_ok' : 'm.wb_from IS NULL AND NOT m.wb_ok'})`;
  const where = `p.parent_id IS NULL AND ${cond}${sku || f === 'all' ? '' : ` AND ${has(f as 'todo' | 'done' | 'ok')}`}`;
  const [rows, count, ids] = await Promise.all([
    db.q<{ id: number; sku: string; name: string; active: boolean; host: string; pics: { id: number; white: boolean; ok: boolean }[] }>(`SELECT p.id, p.sku, p.name, p.active, ${HOST} AS host,
        coalesce((SELECT json_agg(json_build_object('id', m.id, 'white', m.wb_from IS NOT NULL, 'ok', m.wb_from IS NULL AND m.wb_ok) ORDER BY m.sort, m.id) FROM media m WHERE m.owner_type='product' AND m.owner_id=p.id), '[]') AS pics
      FROM products p WHERE ${where}
      ORDER BY CASE WHEN p.sku ~ '^[0-9]+$' THEN lpad(p.sku, 12, '0') ELSE p.sku END, p.id
      LIMIT ${PER_PAGE} OFFSET ${(pg - 1) * PER_PAGE}`, args),
    db.one<{ n: number }>(`SELECT count(*)::int AS n FROM products p WHERE ${where}`, args).then((r) => r!.n),
    db.q<{ id: number }>(`SELECT p.id FROM products p WHERE p.parent_id IS NULL AND ${cond}`, args).then((r) => r.map((x) => x.id)),
  ]);
  const prog = await W.progress(ids);
  // ☁️ pictures already sent to the cloud AI (waiting or finished, not yet kept)
  const mids = rows.flatMap((p) => p.pics.map((m) => m.id));
  const jobs = new Map((mids.length ? await db.q<{ media_id: number; id: number }>(`SELECT DISTINCT ON (media_id) media_id, id FROM whiten_jobs
    WHERE media_id = ANY($1::int[]) AND status IN ('queued','done','failed') AND created_at > now() - interval '2 days' ORDER BY media_id, id DESC`, [mids]) : []).map((j) => [j.media_id, j.id]));
  const pages = Math.max(1, Math.ceil(count / PER_PAGE));
  const q = (o: Record<string, string>) => `${BASE}?${new URLSearchParams({ host, f, ...o })}`;
  const body = <><div className="title-row"><h1>⬜ ছবির ব্যাকগ্রাউন্ড সাদা</h1>{ui.toolRow(ui.helpBox('কীভাবে কাজ করে', <ol className="steps"><li>নিচে দোকান বাছুন। <b>"▶ এই পেজের ছবি সাদা করুন"</b> চাপলে আপনার কম্পিউটারেই একটা AI প্রতিটা ছবি থেকে শুধু পণ্যটা কেটে একদম সাদা (#FFFFFF) ব্যাকগ্রাউন্ডে বসায় — পেছনের লেখা, ফোন নম্বর, রং সব চলে যায়। ফ্রি, কোনো সীমা নেই।</li><li><b>☁️ অনলাইনে (প্রস্তাবিত):</b> ছবিগুলো অনলাইনের শক্তিশালী কম্পিউটারে (GitHub, ফ্রি) সাদা হয় — আপনার ল্যাপটপ বা ফোনে কোনো চাপ পড়ে না, পেজ বন্ধ করলেও কাজ চলতে থাকে। কয়েক মিনিট লাগে; তৈরি হলে এখানেই "পরে"-র ছবি দেখাবে। ছবির কোণের লোগো আর আলাদা লেখাও মুছে দেয়।</li><li>নিজের কম্পিউটারে চালাতে চাইলে দুইটা AI আছে: <b>🧠 সেরা মান</b> (BiRefNet — পণ্যের কিনারা, তার, স্বচ্ছ প্লাস্টিক সবচেয়ে নিখুঁত) আর <b>⚡ দ্রুত</b> (ISNet — ধীর কম্পিউটারে)। প্রথমবার AI-এর ফাইল নামে (প্রায় ২০০ MB, একবারই — পরে কম্পিউটারে রাখা থাকে)। কাজ চলার সময় পেজটা খোলা রাখুন।</li><li><b>✨ উজ্জ্বল ও পরিষ্কার</b> টিক দিলে পণ্যটা একটু উজ্জ্বল হয়, রং একটু ঝকঝকে হয় — পণ্যের আকার বা লেখা কিছুই বদলায় না।</li><li>প্রতিটা ছবির <b>আগে / পরে</b> দেখুন। ভালো হলে টিক থাকুক, খারাপ হলে টিক তুলে দিন — তারপর <b>"💾 টিক দেওয়াগুলো রাখুন"</b>। শুধু টিক দেওয়াগুলোই বদলায়।</li><li>আসল ছবি সবসময় রাখা থাকে: সাদা করা ছবির নিচে <b>"↺ আসল ছবি ফেরত"</b> চাপলে আগের মতো হয়ে যায়।</li><li>পণ্যের নিজের গায়ে কোনো লেখা থাকলে AI সেটা পণ্যের অংশ ভেবে রেখে দেয় — ওগুলো আলাদা করে দেখে নেবেন।</li></ol>))}{(ctx.user.role === 'owner' ? keyCard(String(ctx.settings.whiten_gh_token || '')) : null)}</div>{ui.flash(ctx.flash)}
    <div className="filter-row"><form method="get" action={attrValue(BASE)} className="toolbar">{ui.select('host', list.map((h) => [h.host, h.host === ALL ? 'দোকানের সব পণ্য' : h.host === PAIRS ? `👟 Made one pair (pictures say 2/3 pairs) — ${h.n}` : h.host === CHECK ? `🔎 Picture check (text or colour background) — ${h.n}` : `${sourceLabel(h.host)} — ${bn(h.n)}টি পণ্য`]), host)}{' '}<input type="hidden" name="f" defaultValue={attrValue(f)} /><button className="btn btn-sm btn-ghost">দেখুন</button></form>
      <form method="get" action={attrValue(BASE)} className="toolbar">{ui.input('sku', sku, { placeholder: 'SKU, যেমন 1374', maxlength: 40, class: 'w-num', 'aria-label': 'SKU' })}{' '}<button className="btn btn-sm btn-ghost">🔎 খুঁজুন</button></form>
      <span className="stat-chip">ছবি <b>{bn(prog.pics)}</b> · <span className="muted">{bn(ids.length)}টি পণ্য</span></span><span className="stat-chip is-blue">Whitened <b>{bn(prog.white)} / {bn(prog.pics)}</b> · {bn(prog.pics ? Math.round((prog.white * 100) / prog.pics) : 0)}%</span><span className="stat-chip">✅ Original kept <b>{bn(prog.ok)}</b></span><span className="stat-chip">Left to do <b>{bn(Math.max(0, prog.pics - prog.white - prog.ok))}</b></span>
      <nav className="chips">{jsxList(Object.entries(FILTERS).map(([k, v]) => <>{' '}<a className={`chip ${k === f ? 'on' : ''}`} href={attrValue(`${BASE}?${new URLSearchParams({ host, f: k })}`)}><Val v={v} /></a></>))}</nav></div>
    {(rows.length ? <section className="panel wt" data-whiten="" data-wt-fast={ctx.settings.whiten_gh_token ? '1' : undefined}>
      <div className="wt-bar"><button type="button" className="btn" data-wt-run="">▶ এই পেজের ছবি সাদা করুন</button>{' '}<button type="button" className="btn btn-ghost" data-wt-save="" disabled>💾 টিক দেওয়াগুলো রাখুন</button>{' '}<label className="check"><input type="checkbox" data-wt-only-new="" defaultChecked />{' '}<span>আগে সাদা করা ছবি বাদ</span></label>{' '}<select data-wt-model="" aria-label="কোন AI" defaultValue="cloud"><option value="cloud">☁️ অনলাইনে — সেরা মান, কম্পিউটার/ফোনে চাপ নেই</option><option value="best">🧠 এই কম্পিউটারে — সেরা মান (শক্তিশালী গ্রাফিক্স লাগে)</option><option value="fast">⚡ এই কম্পিউটারে — দ্রুত (ISNet)</option></select>{' '}<label className="check" title="পণ্যটা একটু উজ্জ্বল ও পরিষ্কার হয় (আলো আর রং হালকা বাড়ে)। আগে/পরে দেখে তবেই রাখবেন।"><input type="checkbox" data-wt-bright="" defaultChecked />{' '}<span>✨ উজ্জ্বল ও পরিষ্কার</span></label>{' '}<label className="check" title="পণ্য থেকে আলাদা ছোট টুকরো — যেমন পেছনের লেখা বা ফোন নম্বর — মুছে দেয়। পণ্যের আলাদা ছোট অংশ (যেমন চিরুনি) কেটে গেলে এটা তুলে দিয়ে আবার চালান।"><input type="checkbox" data-wt-clean="" defaultChecked />{' '}<span>আলাদা ছোট লেখা/টুকরো মুছুন</span></label>{' '}<span className="small" data-wt-status="" aria-live="polite"></span></div>
      <div className="wt-list">{jsxList(rows.map((p) => <div className="wt-product"><div className="wt-head"><b>SKU <Val v={p.sku || '—'} /></b>{' '}<a href={`/admin/products/${attrValue(p.id)}`} target="_blank" rel="noopener"><Val v={p.name} /></a>{(p.active ? null : <>{' '}<span className="pill pill-grey">বন্ধ</span></>)}{(checks[String(p.id)] ? <><br /><span className="pill pill-amber wt-why">🔎 <Val v={checks[String(p.id)]} /></span>{' '}<span className="small muted">from <Val v={p.host || 'own upload'} /></span>{' '}<button type="button" className="link-btn small" data-wt-check-done={attrValue(p.id)}>✓ Checked — remove from list</button></> : null)}{(p.pics.some((m) => !m.white && !m.ok) ? <>{' '}<button type="button" className="btn btn-sm btn-ghost" data-wt-ok-all="" title="These pictures are fine as they are — no AI needed. They leave the to-do list.">✅ All pictures fine as they are</button></> : null)}</div>
        <div className="wt-pics">{(p.pics.length ? jsxList(p.pics.map((m) => <figure className={`wt-pic ${m.white ? 'is-white' : ''} ${m.ok ? 'is-ok' : ''}`} data-wt-media={attrValue(m.id)} data-white={m.white ? '1' : undefined} data-ok={m.ok ? '1' : undefined} data-wt-job={jobs.has(m.id) ? String(jobs.get(m.id)) : undefined}>
          <div className="wt-pair"><a href={`/media/${attrValue(m.id)}`} target="_blank" rel="noopener"><img src={`/media/${attrValue(m.id)}/t`} alt="আগে" loading="lazy" /></a><span className="wt-after" data-wt-after="" hidden></span></div>
          <figcaption className="small">{(m.white ? <><span>⬜ সাদা করা</span>{' '}<button type="button" className="link-btn small" data-wt-undo="">↺ আসল ছবি ফেরত</button></> : m.ok ? <><span>✅ Original kept</span>{' '}<button type="button" className="link-btn small" data-wt-unok="">↩ Back to to-do</button></> : <><button type="button" className="link-btn small" data-wt-one="">▶ শুধু এটা</button>{' '}<button type="button" className="link-btn small" data-wt-ok="" title="This picture is fine as it is — keep the original, no AI. It leaves the to-do list.">✅ Fine as it is</button>{' '}<label className="check" data-wt-keep-label="" hidden><input type="checkbox" data-wt-keep="" defaultChecked />{' '}<span>রাখুন</span></label></>)}<span className="wt-msg" data-wt-msg=""></span></figcaption>
        </figure>)) : <span className="muted small">ছবি নেই</span>)}</div></div>))}</div>
    </section> : <p className="muted">{(f === 'todo' ? '🎉 এই দোকানের সব ছবি সাদা করা হয়ে গেছে।' : 'এই তালিকায় কোনো পণ্য নেই।')}</p>)}
    {(pages > 1 ? <nav className="pager">{(pg > 1 ? <a className="btn btn-sm btn-ghost" href={attrValue(q({ page: String(pg - 1) }))}>← আগের</a> : null)}{' '}<span className="small">পেজ {bn(pg)} / {bn(pages)} · মোট {bn(count)}টি পণ্য</span>{' '}{(pg < pages ? <a className="btn btn-sm" href={attrValue(q({ page: String(pg + 1) }))}>পরের →</a> : null)}</nav> : null)}
  </>;
  return ctx.page('ব্যাকগ্রাউন্ড সাদা', body, 'whiten');
}

// keep a white copy (the picture comes from the browser as a JPEG)
async function keepApi(ctx: AdminCtx, m: RouteMatch) {
  const b = await ctx.body();
  const mm = String(b.data || '').match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
  if (!mm) return ctx.json(400, { error: 'ছবি পড়া যায়নি।' });
  const data = Buffer.from(mm[1], 'base64');
  if (data.length > 3 * 1024 * 1024 || security.imageKind(data) !== 'image/jpeg') return ctx.json(400, { error: 'ছবি ঠিক নেই।' });
  try {
    const id = await W.keep(int(m[1]), data, { width: int(b.width) || undefined, height: int(b.height) || undefined });
    await ctx.log('product_photo', 'media', id, `ব্যাকগ্রাউন্ড সাদা (আসল ছবি #${int(m[1])} রাখা আছে)`);
    return ctx.json(200, { ok: true, id });
  } catch (e) { return ctx.json(e instanceof W.WhitenError ? 409 : 500, { error: (e as Error).message }); }
}
async function undoApi(ctx: AdminCtx, m: RouteMatch) {
  try {
    const id = await W.undo(int(m[1]));
    await ctx.log('product_photo', 'media', id, 'সাদা ব্যাকগ্রাউন্ড বাদ — আসল ছবি ফেরত');
    return ctx.json(200, { ok: true, id });
  } catch (e) { return ctx.json(e instanceof W.WhitenError ? 409 : 500, { error: (e as Error).message }); }
}

// ✅ "the original is fine as it is" for one or more pictures (or taken back)
async function okApi(ctx: AdminCtx) {
  const b = await ctx.body();
  const ids = (Array.isArray(b.ids) ? b.ids : []).map((x: unknown) => int(x)).filter(Boolean).slice(0, 200);
  const ok = b.ok !== false && b.ok !== 0 && b.ok !== '0';
  const n = await W.setOk(ids, ok);
  if (n) await ctx.log('product_photo', 'media', ids[0], ok ? `${n}টি ছবি আসলটাই রাখা হলো (সাদা করার দরকার নেই)` : `${n}টি ছবি আবার সাদা করার তালিকায়`);
  return ctx.json(200, { ok: true, n });
}

// ☁️ send pictures to the cloud AI / see where they are / put a finished one into its product
async function cloudQueue(ctx: AdminCtx) {
  const b = await ctx.body();
  const ids = (Array.isArray(b.ids) ? b.ids : []).map((x: unknown) => int(x));
  // 2026-11-15: other shops' pictures also lose their web address / phone text (SKU 1374 kept another shop's web address)
  const jobs = await cloud.queue(ids, { bright: !!b.bright, clean: b.clean !== false && b.clean !== 0, contact: b.clean !== false && b.clean !== 0 }, ctx.user.id);
  const k = Object.keys(jobs).length ? await cloud.kick(ctx.settings) : { ok: false, message: 'none' };
  return ctx.json(200, { jobs, fast: k.ok });
}
async function cloudStatus(ctx: AdminCtx) {
  const ids = String(ctx.query.get('ids') || '').split(',').map((x) => int(x)).filter(Boolean);
  return ctx.json(200, { jobs: await cloud.status(ids) });
}
async function cloudKeep(ctx: AdminCtx, m: RouteMatch) {
  try {
    const r = await cloud.keep(int(m[1]));
    await ctx.log('product_photo', 'media', r.id, `ব্যাকগ্রাউন্ড সাদা — অনলাইনে (আসল ছবি #${r.from} রাখা আছে)`);
    return ctx.json(200, { ok: true, id: r.id });
  } catch (e) { return ctx.json(e instanceof cloud.CloudError || e instanceof W.WhitenError ? 409 : 500, { error: (e as Error).message }); }
}

// ⚡ the owner's GitHub key that starts the cloud AI at once (tested before it is saved: a wrong key never replaces a working one)
async function saveToken(ctx: AdminCtx) {
  const b = await ctx.body();
  const back = (msg: string) => ctx.redirect(`${BASE}?info=${encodeURIComponent(msg)}#fast`);
  if (b.action === 'clear') { await db.setSetting('whiten_gh_token', ''); await ctx.reloadSettings(); return back('চাবি মুছে ফেলা হয়েছে। এখন ছবি GitHub-এর নিজের সময়সূচিতে তৈরি হবে।'); }
  const token = str(b.token, 400).trim();
  if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(token)) return back('এটা GitHub-এর চাবি মনে হচ্ছে না — "github_pat_" দিয়ে শুরু হওয়া পুরো লেখাটা কপি করে দিন।');
  const t = await cloud.kick({ ...ctx.settings, whiten_gh_token: token }, true);
  if (!t.ok) return back(`চাবিটা কাজ করেনি: ${t.message}। আগের অবস্থা যেমন ছিল তেমনই আছে।`);
  // 🔒 once the repository is private the shop can only read the finished pictures / videos with this key
  if (!(await ghfile.canRead(token))) return back('চাবিটা কাজ শুরু করাতে পারছে, কিন্তু ফাইল পড়তে পারছে না — চাবির Permissions-এ "Contents: Read-only" যোগ করে (ধাপ ৪) নতুন চাবি দিন। রিপোজিটরি প্রাইভেট হলে এটা ছাড়া তৈরি ছবি/ভিডিও আনা যাবে না। আগের অবস্থা যেমন ছিল তেমনই আছে।');
  await db.setSetting('whiten_gh_token', token);
  await ctx.reloadSettings();
  await ctx.log('settings', 'setting', 0, 'ব্যাকগ্রাউন্ড সাদা — GitHub চাবি সেভ (পরীক্ষা করে)');
  return back('✅ চাবি কাজ করছে ও সেভ হয়েছে। এখন থেকে ছবি পাঠালেই সাথে সাথে কাজ শুরু হবে (১–৩ মিনিট)।');
}

// ---------------------------------------------------------------- 📤 নিজের ছবি সাদা (owner, 2026-10-24)
// The owner's own pictures (from the computer or the phone, not a product's): the same cloud AI makes them white,
// each one can be downloaded. Nothing goes into the shop. Kept 7 days.
const MINE_BASE = '/admin/products/whiten/mine';
// 🔗 লিংক থেকে ছবি → JPG (owner, 2026-10-25): any picture address (or a product page that has a picture) from any
// website; the shop fetches it (only public internet addresses — services/safefetch.ts) and hands the bytes to this
// admin's browser, which draws it on white and saves it as a JPG. WebP, AVIF, PNG, GIF, BMP, SVG … whatever the browser
// can show. Nothing is kept on the shop.
function pictureKind(buf: Buffer, type: string): string | null {
  const known = security.imageKind(buf);
  if (known) return known;
  const head = buf.subarray(0, 64).toString('latin1');
  if (head.slice(4, 12) === 'ftypavif' || head.slice(4, 12) === 'ftypavis') return 'image/avif';
  if (head.startsWith('BM')) return 'image/bmp';
  if (/^II\*\0|^MM\0\*/.test(head)) return 'image/tiff';
  if (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(buf.subarray(0, 400).toString('utf8'))) return 'image/svg+xml';
  return /^image\//.test(type) ? type.split(';')[0].trim() : null;
}
async function imgFetch(ctx: AdminCtx) {
  const fail = (m: string) => ctx.json(400, { error: m });
  if (!(await security.hit(db, 'imgfetch:' + ctx.user.id, 200, 3600))) return fail('এক ঘণ্টায় অনেক বেশি লিংক — একটু পরে আবার চেষ্টা করুন।');
  let u = str(ctx.query.get('url'), 2000).trim();
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u.replace(/^\/+/, '');
  try {
    let r = await safeFetch(u, { maxBytes: 15 * 1024 * 1024, timeoutMs: 15000, accept: 'image/avif,image/webp,image/*,text/html;q=0.8,*/*;q=0.5' });
    let kind = r.ok ? pictureKind(r.body, r.contentType) : null;
    // a product page instead of a picture: its main picture (og:image)
    if (r.ok && !kind && /html/i.test(r.contentType)) {
      const html = r.body.toString('utf8');
      const m = html.match(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
      if (m) { r = await safeFetch(new URL(m[1].replace(/&amp;/g, '&'), r.finalUrl).toString(), { maxBytes: 15 * 1024 * 1024, timeoutMs: 15000 }); kind = r.ok ? pictureKind(r.body, r.contentType) : null; }
    }
    if (!r.ok) return fail(`ওয়েবসাইট ছবিটা দিল না (${r.status})।`);
    if (!kind) return fail('এই লিংকে কোনো ছবি পাওয়া যায়নি — ছবির উপর চেপে ধরে "Copy image address" দিয়ে লিংক নিন।');
    const name = (new URL(r.finalUrl).pathname.split('/').pop() || 'picture').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^\w\u0980-\u09ff-]+/g, '-').slice(0, 60) || 'picture';
    return ctx.reply.answer(200, { 'Content-Type': kind, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'X-Picture-Name': encodeURIComponent(name) }, r.body);
  } catch (e) { return fail((e as Error).message || 'ছবিটা আনা যায়নি।'); }
}

async function minePage(ctx: AdminCtx) {
  const list = await cloud.listMine(ctx.user.id);
  const fast = !!ctx.settings.whiten_gh_token;
  const body = <><div className="title-row"><h1>📤 নিজের ছবি সাদা</h1></div>{ui.flash(ctx.flash)}
    <section className="panel" data-tojpg=""><h2>🔗 লিংক থেকে ছবি → JPG / PNG</h2>
      <div className="note-line"><p className="small">যেকোনো ওয়েবসাইটের ছবির লিংক (WebP, AVIF, PNG, GIF, BMP, SVG — যেকোনো রকম) বা পণ্যের পেজের লিংক এখানে দিন — ছবিটা নিচে দেখাবে, তারপর <b>⬇️ ডাউনলোড</b> চাপলেই আপনার বাছা ফরম্যাটে (JPG / PNG / WebP) নামবে — ছবির মাপ (রেজোলিউশন) আসলটার মতোই থাকে, ছোট করা হয় না। আগে থেকেই সেই ফরম্যাটে থাকলে আসল ফাইলটাই হুবহু দেওয়া হয়। ছবির লিংক পেতে: ছবির উপর চেপে ধরুন (কম্পিউটারে ডান ক্লিক) → <b>Copy image address / ছবির ঠিকানা কপি</b>। একসাথে কয়েকটা লিংক দিতে চাইলে প্রতিটা আলাদা লাইনে দিন।</p></div>
      <div className="tojpg-form">{ui.textarea('tojpg_urls', '', { rows: 2, placeholder: 'https://… ছবির লিংক (প্রতি লাইনে একটা)', 'aria-label': 'ছবির লিংক', 'data-tojpg-urls': '' })}<div className="toolbar"><label className="small">কোন ফরম্যাটে নেবেন{' '}<select data-tojpg-fmt="" defaultValue="jpg" aria-label="ফরম্যাট"><option value="jpg">JPG (সব জায়গায় চলে)</option><option value="png">PNG (একটুও মান কমে না, স্বচ্ছ অংশ থাকে)</option><option value="webp">WebP (ছোট ফাইল)</option></select></label>{' '}<button type="button" className="btn" data-tojpg-go="">🔄 ছবি আনুন ও বদলান</button></div></div>
      <p className="small" data-tojpg-status="" aria-live="polite"></p>
      <div className="mine-grid" data-tojpg-list=""></div>
    </section>
    <section className="panel" data-mine="" data-wt-fast={fast ? '1' : undefined}>
      <div className="note-line"><p className="small">আপনার কম্পিউটার বা ফোনের যেকোনো ছবি দিন — একটা বা একসাথে অনেকগুলো। "ব্যাকগ্রাউন্ড সাদা"-র একই AI অনলাইনে পণ্যটা কেটে একদম সাদা ব্যাকগ্রাউন্ডে বসায় (লোগো, ফোন নম্বর, আলাদা লেখা মুছে যায়)। তৈরি হলে প্রতিটা আলাদা করে ডাউনলোড করুন। দোকানে কিছু বদলায় না। ছবিগুলো {bn(cloud.MINE_DAYS)} দিন রাখা থাকে, তারপর নিজে থেকে মুছে যায়।</p></div>
      <div className="wt-bar"><label className="btn">📁 ছবি বাছুন<input type="file" accept="image/*" multiple hidden data-mine-files="" /></label>{' '}<label className="check" title="পণ্যটা একটু উজ্জ্বল ও পরিষ্কার হয়"><input type="checkbox" data-mine-bright="" defaultChecked />{' '}<span>✨ উজ্জ্বল ও পরিষ্কার</span></label>{' '}<label className="check" title="পণ্য থেকে আলাদা লোগো, ফোন নম্বর, লেখা মুছে দেয়"><input type="checkbox" data-mine-clean="" defaultChecked />{' '}<span>লোগো, ফোন নম্বর, ওয়েবসাইট মুছুন</span></label>{' '}<label className="check" title="ছবিতে ক্যামেরার ফ্ল্যাশের সাদা ঝলক থাকলে আশেপাশের রং দিয়ে ভরে দেয় — পণ্যের নিজের সাদা লেখা/বোতাম ঠিক থাকে"><input type="checkbox" data-mine-glare="" defaultChecked />{' '}<span>💡 ফ্ল্যাশের ঝলক কমান</span></label>{' '}<label className="check" title="পণ্যের নিচে সাদা/ধূসর স্ট্যান্ড বা বেস (প্লেট) থাকলে মুছে দেয়। স্বচ্ছ বাক্সে রাখা পণ্যে টিক দেবেন না।"><input type="checkbox" data-mine-base="" />{' '}<span>🧹 নিচের স্ট্যান্ড/বেস মুছুন</span></label>{' '}<label className="check" title="পণ্যের নিচে/পাশে হালকা ধূসর ছায়া আর দূরের ছোট দাগ মুছে দেয় — পণ্যের সরু পা/তার ঠিক থাকে"><input type="checkbox" data-mine-shadow="" defaultChecked />{' '}<span>🌑 ছায়া ও দাগ মুছুন</span></label>{' '}<label className="check" title="চারকোনা/লম্বা পণ্য ১–১০° হেলে থাকলে সোজা করে; ইচ্ছে করে কাত করা বা গোল পণ্যে কিছু করে না"><input type="checkbox" data-mine-straight="" defaultChecked />{' '}<span>📐 বাঁকা হলে সোজা করুন</span></label>{' '}<label className="check" title="ক্যামেরার হালকা ঝাপসা ভাব কমায় — শুধু পণ্যে, নতুন কিছু আঁকে না"><input type="checkbox" data-mine-sharp="" defaultChecked />{' '}<span>🔍 শার্প করুন</span></label>{' '}{(list.some((x) => x.status === 'done') ? <button type="button" className="btn btn-ghost" data-mine-all="">⬇️ তৈরি সবগুলো ডাউনলোড</button> : null)}</div>
      <p className="small" data-mine-status="" aria-live="polite">{(fast ? '' : 'ছবি তৈরি হতে কখনো ৩০ মিনিটও লাগতে পারে — "ব্যাকগ্রাউন্ড সাদা" পেজের নিচে "⚡ সাথে সাথে শুরু" চালু থাকলে ১–৩ মিনিট।')}</p>
      {(list.length ? <div className="mine-grid">{jsxList(list.map((x) => <figure className="mine-pic" data-mine-job={attrValue(x.job)} data-mine-state={attrValue(x.status)}>
        <div className="wt-pair"><a href={`/media/${attrValue(x.media_id)}`} target="_blank" rel="noopener"><img src={`/media/${attrValue(x.media_id)}/t`} alt="আগে" loading="lazy" /></a><span className="wt-after" data-mine-after=""></span></div>
        <figcaption className="small"><span data-mine-msg="">{(x.status === 'failed' ? `⚠️ ${x.error || 'হয়নি'}` : x.status === 'queued' ? '☁️ অনলাইনে তৈরি হচ্ছে…' : '')}</span>{' '}<a className="btn btn-sm" data-mine-dl="" href={`/admin/api/whiten-mine/${attrValue(x.job)}/download`} hidden={x.status !== 'done' && x.status !== 'kept'}>⬇️ ডাউনলোড</a>{' '}<button type="button" className="link-btn small" data-mine-del={attrValue(x.media_id)}>🗑️ মুছুন</button></figcaption>
      </figure>))}</div> : <p className="muted small">এখনো কোনো ছবি দেওয়া হয়নি।</p>)}
    </section></>;
  return ctx.page('নিজের ছবি সাদা', body, 'whiten-mine');
}
async function mineQueue(ctx: AdminCtx) {
  const b = await ctx.body();
  const ids = await cloud.claimMine((Array.isArray(b.ids) ? b.ids : []).map((x: unknown) => int(x)), ctx.user.id);
  const jobs = await cloud.queue(ids, { bright: !!b.bright, clean: b.clean !== false && b.clean !== 0, base: !!b.base, glare: !!b.glare, contact: b.clean !== false && b.clean !== 0, shadow: b.shadow !== false && b.shadow !== 0, straight: b.straight !== false && b.straight !== 0, sharp: b.sharp !== false && b.sharp !== 0 }, ctx.user.id, 'mine');
  const k = Object.keys(jobs).length ? await cloud.kick(ctx.settings) : { ok: false };
  return ctx.json(200, { jobs, fast: k.ok });
}
async function mineDownload(ctx: AdminCtx, m: RouteMatch) {
  try {
    const r = await cloud.resultFile(int(m[1]), ctx.user.id);
    return ctx.reply.answer(200, { 'Content-Type': 'image/jpeg', 'Content-Disposition': `attachment; filename="white-${r.media_id}.jpg"`, 'Content-Length': r.data.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, r.data);
  } catch (e) { return ctx.send(e instanceof cloud.CloudError ? 409 : 500, (e as Error).message, 'text/plain; charset=utf-8'); }
}
/** the finished picture of a job, shown in the admin page — fetched by the shop itself (the repository may be private) */
async function cloudResult(ctx: AdminCtx, m: RouteMatch) {
  try {
    const r = await cloud.resultFile(int(m[1]));
    return ctx.reply.answer(200, { 'Content-Type': 'image/jpeg', 'Content-Length': r.data.length, 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff' }, r.data);
  } catch (e) { return ctx.send(e instanceof cloud.CloudError ? 409 : 500, (e as Error).message, 'text/plain; charset=utf-8'); }
}
async function mineDelete(ctx: AdminCtx, m: RouteMatch) {
  return ctx.json(200, { ok: await cloud.deleteMine(int(m[1]), ctx.user.id) });
}

// 🔎 the picture-check list: the whole list from the check (owner), or one product taken off it ("✓ Checked")
async function checkSave(ctx: AdminCtx) {
  const b = await ctx.body();
  const cur = checkList(ctx.settings);
  if (b.done) { delete cur[String(int(b.done))]; await db.setSetting('pic_check', JSON.stringify(cur)); return ctx.json(200, { ok: true, left: Object.keys(cur).length }); }
  if (ctx.user.role !== 'owner') return ctx.json(403, { error: 'Owner only.' });
  const raw = (b.list && typeof b.list === 'object' ? b.list : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw).slice(0, 3000)) if (int(k) > 0) out[String(int(k))] = String(v ?? '').slice(0, 200);
  await db.setSetting('pic_check', JSON.stringify(out));
  await ctx.log('update', 'product', null, `Picture check list: ${Object.keys(out).length} products`);
  return ctx.json(200, { ok: true, n: Object.keys(out).length });
}

export const routes = [
  { method: 'POST', path: '/admin/api/pic-check', perm: 'products', handler: checkSave },
  { method: 'POST', path: '/admin/products/whiten/token', perm: 'owner', handler: saveToken },
  { method: 'POST', path: '/admin/api/whiten-cloud', perm: 'products', handler: cloudQueue },
  { method: 'GET', path: '/admin/api/whiten-cloud', perm: 'products', handler: cloudStatus },
  { method: 'POST', path: /^\/admin\/api\/whiten-cloud\/(\d+)\/keep$/, perm: 'products', handler: cloudKeep },
  { method: 'GET', path: /^\/admin\/api\/whiten-cloud\/(\d+)\/result\.jpg$/, perm: 'products', handler: cloudResult },
  { method: 'GET', path: BASE, perm: 'products', handler: page },
  { method: 'POST', path: /^\/admin\/api\/whiten\/(\d+)$/, perm: 'products', handler: keepApi },
  { method: 'POST', path: /^\/admin\/api\/whiten\/(\d+)\/undo$/, perm: 'products', handler: undoApi },
  { method: 'POST', path: '/admin/api/whiten-ok', perm: 'products', handler: okApi },
  { method: 'GET', path: MINE_BASE, perm: 'products', handler: minePage },
  { method: 'GET', path: '/admin/api/img-fetch', perm: 'products', handler: imgFetch },
  { method: 'POST', path: '/admin/api/whiten-mine', perm: 'products', handler: mineQueue },
  { method: 'GET', path: /^\/admin\/api\/whiten-mine\/(\d+)\/download$/, perm: 'products', handler: mineDownload },
  { method: 'POST', path: /^\/admin\/api\/whiten-mine\/(\d+)\/delete$/, perm: 'products', handler: mineDelete },
];
