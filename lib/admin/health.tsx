// Admin → স্টাফ ও নিরাপত্তা → 🩺 সার্ভার, ডাটাবেস ও ব্যাকআপ (owner only): everything the owner would otherwise
// need a server (OVHcloud VPS) / ImageKit login for — measured by the site itself (services/health.ts) — plus the pages
// that keep failing. Warnings also go by e-mail before something runs out.
import { Val, attrValue, styleOf, jsxList } from '../react/html';
import { bn, fmtDate } from '../util';
import * as ui from './ui';
import * as H from '../services/health';
import * as P from '../services/perf';
import * as ik from '../services/imagekit';
import * as db from '../db';
import { poolStats } from '../pg';
import { diskUseSoon } from '../services/diskuse';
import type { AdminCtx } from '../types';

const ICON: Record<H.Level | 'off', string> = { ok: '✅', warn: '⚠️', bad: '❌', off: '⚪' };
function line(level: H.Level | 'off', title: unknown, detail: unknown, link?: [string, string]) {
  return <li className={`sec-row ${level === 'ok' ? 'ok' : level === 'off' ? 'info' : 'todo'}`}><span className="sec-ic" aria-hidden="true"><Val v={ICON[level]} /></span>{' '}<span><b><Val v={title} /></b><br /><span className="small muted"><Val v={detail} /></span>{(link ? <>{' '}<a className="small" href={attrValue(link[0])}><Val v={link[1]} />{' '}→</a></> : null)}</span></li>;
}
const pctOf = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);
const meter = (pct: number) => <meter min="0" max="100" value={attrValue(Math.min(100, pct))} style={styleOf("width:100%;height:16px")} low={80} high={90} optimum={10}>{bn(pct)}%</meter>;

/** 💽 What fills the disk (services/diskuse.ts): the shop's own folders, biggest first; the rest is Ubuntu + database. */
function diskTable(d: Awaited<ReturnType<typeof diskUseSoon>>, used: number) {
  if (!d) return <p className="small muted">What fills the disk: being measured now — open this page again in a minute.</p>;
  const counted = d.parts.reduce((n, p) => n + p.bytes, 0);
  const rest = Math.max(0, used - counted);
  return <><h3>What fills the disk</h3><table className="table"><thead><tr><th>Part</th><th>Folder</th><th className="num">Size</th><th className="num">Files</th></tr></thead><tbody>
    {jsxList(d.parts.filter((p) => p.bytes >= 1048576).map((p) => <tr><td><Val v={p.label} />{p.partial ? <span className="small muted"> (partly readable)</span> : null}</td><td className="mono small"><Val v={p.path} /></td><td className="num">{H.gb(p.bytes)} GB</td><td className="num">{bn(p.files)}</td></tr>))}
    <tr><td>Ubuntu, the database and other system files</td><td className="small muted">not readable by the website</td><td className="num">{H.gb(rest)} GB</td><td className="num">—</td></tr>
  </tbody></table><p className="small muted">Measured {fmtDate(d.at)} in {bn(Math.round(d.ms / 1000))} s · again every 6 hours, or with "Measure again now".</p></>;
}

async function page(ctx: AdminCtx) {
  if (ctx.query.get('fresh') === '1') H.forget();
  const h = await H.measure(ctx.settings);
  const disk = await diskUseSoon(ctx.query.get('fresh') === '1');
  const dbPct = pctOf(h.dbBytes, h.limitBytes);
  const warns = H.warnings(h);
  // ⚡ who is using the processor and memory right now, and the background jobs' cost (lib/services/perf.ts)
  const [procs, self, jobs] = [await P.topProcesses(1000).catch(() => null), P.selfMemory(), P.jobStats()];
  const sched = (await import('../scheduler')).status();
  const MB = (b: number) => bn(Math.round(b / 1048576));
  const load = <section className="panel" id="load"><h2>⚡ কে কতটা প্রসেসর আর RAM নিচ্ছে (এই মুহূর্তে)</h2>
    {procs ? <div className="table-wrap"><table className="table compact"><thead><tr><th>প্রোগ্রাম</th><th>প্রসেসর</th><th>RAM</th></tr></thead><tbody>
      {jsxList(procs.groups.map((g) => <tr><td><Val v={g.label} />{g.count > 1 ? <span className="small muted"> · {bn(g.count)}টা</span> : null}</td><td>{bn(Math.round(g.cpuPct / procs.cores))}%</td><td>{MB(g.rss)} MB</td></tr>))}
    </tbody></table></div> : <p className="muted small">সার্ভারের প্রোগ্রামের তালিকা পড়া গেল না।</p>}
    <div className="note-line"><p className="small muted">প্রসেসর = সার্ভারের সব কোর মিলিয়ে। "🔨 নতুন আপডেট বানানো" দেখালে সেটা কয়েক মিনিটের জন্য — প্রতিটা আপডেটে একবার হয়, পরে নিজেই থামে। ওয়েবসাইট নিজে এখন {MB(self.rss)} MB RAM নিচ্ছে (চালু {bn(Math.floor(self.uptimeSec / 3600))} ঘণ্টা)।</p></div>
    <div className="note-line"><p className="small">⏱️ দোকানের নিজের টাইমার: {sched.on ? <b>✅ চালু</b> : <b>⚪ এই সার্ভারে চালু নেই</b>}{sched.last.shop ? ` — শেষ রাউন্ড ${fmtDate(new Date(sched.last.shop))}` : sched.on ? ' — প্রথম রাউন্ড চালুর ১ মিনিট পর' : ''}। প্রতি ৫ মিনিটে নিজে থেকে পোস্ট, কমেন্টের উত্তর, ইমেইল, ব্যাকআপের কাজ দেখে (আগে GitHub দিনে মাত্র ৩-৪ বার জাগাতো)।</p></div>
    {jobs.length ? <><h3>পেছনের কাজগুলো (এই চালুর পর থেকে)</h3><div className="table-wrap"><table className="table compact"><thead><tr><th>কাজ</th><th>কতবার</th><th>গড় সময়</th><th>মোট প্রসেসর</th><th>সার্ভার ব্যস্ত তাই বাদ</th></tr></thead><tbody>
      {jsxList(jobs.map((j) => <tr><td><Val v={j.name} /></td><td>{bn(j.runs)}</td><td>{bn((j.avgMs / 1000).toFixed(1))} সে.</td><td>{bn((j.cpuMs / 1000).toFixed(1))} সে.</td><td>{bn(j.skipped)}</td></tr>))}
    </tbody></table></div><p className="small muted">সার্ভার ব্যস্ত থাকলে (প্রসেসরের চাপ ৮৫%-এর বেশি) মার্কেট রিসার্চ, অটো SEO, ডুপ্লিকেট খোঁজার মতো যেসব কাজ পরে করলেও চলে, সেগুলো নিজে থেকে পরের বারের জন্য রেখে দেওয়া হয় — কাস্টমারের পেজ আগে।</p></> : null}
  </section>;

  // 🗄️ the database's own numbers, only read (nothing is changed here): what the shop asked of it since this start,
  // PostgreSQL's memory settings as they are now, and the tables it reads row by row or that wait for a clean-up —
  // what a tuning decision has to be based on (owner, 2026-11-14: measure first, never tune blindly)
  const ps = poolStats();
  const [pgSet, pgDb, pgTables] = await Promise.all([
    db.q<{ name: string; setting: string; unit: string | null }>(`SELECT name, setting, unit FROM pg_settings WHERE name = ANY($1::text[]) ORDER BY name`,
      [['shared_buffers', 'effective_cache_size', 'work_mem', 'maintenance_work_mem', 'max_connections', 'autovacuum', 'random_page_cost', 'wal_buffers', 'checkpoint_completion_target']]).catch(() => []),
    db.one<{ backends: number; hit: number | null; temp_files: number; deadlocks: number }>(`SELECT numbackends::int AS backends,
      round(100.0 * blks_hit / nullif(blks_hit + blks_read, 0), 1)::float AS hit, temp_files::int AS temp_files, deadlocks::int AS deadlocks
      FROM pg_stat_database WHERE datname = current_database()`).catch(() => null),
    db.q<{ name: string; live: number; dead: number; seq: number; seq_rows: number; idx: number; vac: Date | null }>(`SELECT relname AS name, n_live_tup::float AS live, n_dead_tup::float AS dead,
      seq_scan::float AS seq, seq_tup_read::float AS seq_rows, coalesce(idx_scan, 0)::float AS idx, greatest(last_autovacuum, last_vacuum) AS vac
      FROM pg_stat_user_tables ORDER BY seq_tup_read DESC LIMIT 8`).catch(() => []),
  ]);
  const ms = (n: number) => bn(n < 10 ? n.toFixed(1) : Math.round(n));
  const dbLoad = <section className="panel" id="dbload"><h2>🗄️ ডাটাবেসের চাপ (এই চালুর পর থেকে — {fmtDate(new Date(ps.since))})</h2>
    <div className="table-wrap"><table className="table compact"><tbody>
      <tr><td>খোলা সংযোগ</td><td>{bn(ps.open)} / সর্বোচ্চ {bn(ps.max)} · এই মুহূর্তে ব্যস্ত {bn(ps.busy)} · লাইনে {bn(ps.waiting)}</td></tr>
      <tr><td>মোট প্রশ্ন (query)</td><td>{bn(ps.queries)} · গড়ে {ms(ps.avgMs)} মি.সে.</td></tr>
      <tr><td>ধীর প্রশ্ন (২০০ মি.সে.-এর বেশি)</td><td>{bn(ps.slow)}</td></tr>
      <tr><td>লাইনে দাঁড়াতে হয়েছে</td><td>{bn(ps.waits)} বার · গড়ে {ms(ps.avgWaitMs)} মি.সে. · সর্বোচ্চ {ms(ps.maxWaitMs)} মি.সে.</td></tr>
      {pgDb ? <tr><td>PostgreSQL</td><td>সংযোগ {bn(pgDb.backends)} · মেমরি থেকে পড়া {pgDb.hit === null ? '—' : `${bn(pgDb.hit)}%`} · ডিস্কে সাময়িক ফাইল {bn(pgDb.temp_files)} · deadlock {bn(pgDb.deadlocks)}</td></tr> : null}
    </tbody></table></div>
    {ps.slowest.length ? <><h3>সবচেয়ে ধীর প্রশ্নগুলো</h3><div className="table-wrap"><table className="table compact"><thead><tr><th>সময়</th><th>প্রশ্ন</th></tr></thead><tbody>
      {jsxList(ps.slowest.map((q) => <tr><td>{ms(q.ms)} মি.সে.</td><td className="small"><code><Val v={q.sql} /></code></td></tr>))}
    </tbody></table></div></> : null}
    {pgTables.length ? <><h3>যেসব টেবিল সবচেয়ে বেশি সারি ধরে ধরে পড়া হয়</h3><div className="table-wrap"><table className="table compact"><thead><tr><th>টেবিল</th><th>সারি</th><th>পুরো পড়া (বার)</th><th>ইনডেক্সে পড়া (বার)</th><th>মুছে ফেলার অপেক্ষায়</th><th>শেষ পরিষ্কার</th></tr></thead><tbody>
      {jsxList(pgTables.map((t) => <tr><td><Val v={t.name} /></td><td>{bn(t.live)}</td><td>{bn(t.seq)}</td><td>{bn(t.idx)}</td><td>{bn(t.dead)}</td><td>{t.vac ? fmtDate(new Date(t.vac)) : '—'}</td></tr>))}
    </tbody></table></div></> : null}
    {pgSet.length ? <><h3>PostgreSQL-এর এখনকার সেটিংস (শুধু দেখার জন্য)</h3><p className="small"><Val v={pgSet.map((r) => `${r.name} = ${r.setting}${r.unit ? ' ' + r.unit : ''}`).join(' · ')} /></p></> : null}
  </section>;

  const body = <><div className="title-row"><h1>🩺 সার্ভার ও ডাটাবেস</h1><a className="btn btn-ghost btn-sm" href="/admin/health?fresh=1">🔄 এখনই আবার মাপুন</a></div>{ui.flash(ctx.flash)}<p className="muted">OVHcloud বা ImageKit-এ লগইন না করেই নিজের সার্ভার (VPS) আর দোকানের "স্বাস্থ্য" এখানে দেখুন। কিছু শেষ হয়ে আসার আগেই দোকানের Gmail-এ জানানো হয় (দিনে একবার, অবস্থা খারাপ হলে সাথে সাথে)।</p>{(warns.length ? <>{jsxList(warns.map((w) => <p className={`flash ${w.level === 'bad' ? 'flash-error' : ''}`}>{(w.level === 'bad' ? "🚨" : "⚠️")}{' '}<b><Val v={w.title} /></b></p>))}</> : <p className="flash">✅ সব ঠিক আছে — এখন দেখার মতো কোনো সমস্যা নেই।</p>)}<section className="panel"><h2>🖥️ সার্ভার (OVHcloud VPS · সিঙ্গাপুর)</h2><p className="small">ডিস্ক (সব ফাইল + ডাটাবেস)</p><p>{meter(pctOf(h.server!.diskUsed, h.server!.diskTotal))}</p><p className="small">মেমোরি (RAM)</p><p>{meter(pctOf(h.server!.memUsed, h.server!.memTotal))}</p><ul className="sec-list">{line(h.server!.diskLevel, `ডিস্ক: ${bn(H.gb(h.server!.diskUsed))} GB / ${bn(H.gb(h.server!.diskTotal))} GB (${bn(pctOf(h.server!.diskUsed, h.server!.diskTotal))}%)`, 'ভরে গেলে সাইট আর ডাটাবেস বন্ধ হয়ে যাবে। ৮০% হলে ইমেইলে জানানো হবে।')}{' '}{line(h.server!.memLevel, `মেমোরি: ${bn(H.gb(h.server!.memUsed))} GB / ${bn(H.gb(h.server!.memTotal))} GB (${bn(pctOf(h.server!.memUsed, h.server!.memTotal))}%)`, 'সাইট, ডাটাবেস আর অন্য সব প্রোগ্রাম মিলে যতটা RAM লাগছে।')}{' '}{line(h.server!.loadLevel, `প্রসেসর: ${bn(h.server!.cpus)} কোর · এখন চাপ ${bn(Math.round(100 * h.server!.load1 / h.server!.cpus))}%`, h.server!.loadLevel === 'ok' ? 'স্বাভাবিক।' : 'অনেক কাজ চলছে — বেশিক্ষণ থাকলে সাইট ধীর হতে পারে।')}{' '}{line('ok', `চালু আছে: ${bn(Math.floor(h.server!.uptimeSec / 86400))} দিন ${bn(Math.floor((h.server!.uptimeSec % 86400) / 3600))} ঘণ্টা`, 'শেষবার সার্ভার রিস্টার্ট হওয়ার পর থেকে। লিনাক্স সার্ভার মাসের পর মাস টানা চললেও ধীর হয় না; ওয়েবসাইট নিজে প্রতিটা আপডেটে নতুন করে চালু হয়। শুধু নিরাপত্তা আপডেটের পরে একবার রিস্টার্ট লাগে — তখন নিচে লেখা আসবে।')}{' '}{(h.server!.rebootSince ? line('warn', 'নিরাপত্তা আপডেট চালু করতে একবার রিস্টার্ট দরকার', `${fmtDate(h.server!.rebootSince)} থেকে অপেক্ষায়${h.server!.rebootWhy ? ` (${h.server!.rebootWhy})` : ''}। রাতে কম ভিড়ের সময় একবার রিস্টার্ট করলেই হবে — Claude-কে জানান।`) : line('ok', 'রিস্টার্টের দরকার নেই', 'নিরাপত্তা আপডেট চালু করতে রিস্টার্ট লাগলে এখানে দেখাবে আর ৩ দিন পার হলে ইমেইলে জানানো হবে।'))}{' '}{line(h.server!.localBackups && h.server!.localBackups <= H.KEEP_LOCAL ? 'ok' : 'warn', `সার্ভারে রাখা ব্যাকআপ: ${bn(h.server!.localBackups)}টা`, !h.server!.localBackupAt ? 'এখনো হয়নি — আজ রাতে হবে।' : h.server!.localBackups > H.KEEP_LOCAL ? `শেষটা ${fmtDate(h.server!.localBackupAt)} — রাখার কথা শুধু শেষ ২টা, কিন্তু পুরোনোগুলো মোছা যাচ্ছে না। সব মিলিয়ে ${bn(H.mb(h.server!.localBackupBytes))} MB। ঠিক করতে সার্ভারে একবার একটা কমান্ড চালাতে হবে — Claude-কে জানান।` : `শেষটা ${fmtDate(h.server!.localBackupAt)} — প্রতি রাতে ৯:৩০-এ নিজে থেকে হয়, শুধু আজকের আর গতকালেরটা (শেষ ২টা) রাখা হয়।`)}</ul>{diskTable(disk, h.server!.diskUsed)}</section>{load}{dbLoad}<div className="two-col"><section className="panel"><h2>🗄️ ডাটাবেস (নিজের সার্ভারে · PostgreSQL)</h2><p>{meter(dbPct)}</p><ul className="sec-list">{line(h.dbLevel, `জায়গা: ${bn(H.mb(h.dbBytes))} MB / ${bn(H.mb(h.limitBytes))} MB (${bn(dbPct)}%)`,
      h.dbLevel === 'ok' ? 'অনেক জায়গা বাকি। ৮০% হলে ইমেইলে জানানো হবে।' : 'জায়গা কমে আসছে — নিচের বড় তালিকাগুলো ছোট করুন, বা VPS-এর প্ল্যান বাড়ান।')}{' '}{line(h.pingLevel, `গতি: ${h.pingMs === null ? 'সাড়া দিচ্ছে না!' : bn(h.pingMs) + ' মিলিসেকেন্ড'}`,
      h.pingMs === null ? 'ডাটাবেসে পৌঁছানো যাচ্ছে না।' : h.pingLevel === 'ok' ? 'খুব দ্রুত — সাইট আর ডাটাবেস একই সার্ভারে।' : 'স্বাভাবিকের চেয়ে ধীর।')}{' '}{(h.connections !== null ? line(h.connLevel, `খোলা সংযোগ: ${bn(h.connections)} / ${bn(h.maxConnections)}`, 'সব শেষ হয়ে গেলে সাইট খুলবে না; সাধারণত অনেক কম থাকে।') : null)}{' '}{(h.tls.verified ? line(h.tlsLevel, h.tls.checked ? 'সংযোগ যাচাই করা: অপর পাশে আসল ডাটাবেস 🔒' : 'সংযোগ এনক্রিপ্টেড, কিন্তু সার্টিফিকেট মেলেনি',
      h.tls.checked ? 'দোকান আর ডাটাবেসের মাঝখানে কেউ বসে তথ্য পড়তে বা বদলাতে পারবে না।' : `কারণ: ${h.tls.problem}। ডাটাবেসের সার্টিফিকেট বদলালে এমন হয় — Claude-কে জানান।`) : null)}{' '}{line(h.backupLevel, 'শেষ ভালো ব্যাকআপ', h.backupAt ? `${fmtDate(h.backupAt)} — প্রতিদিন রাতে নিজে থেকে হয় (সার্ভারে + ImageKit-এ)` : 'কোনো ব্যাকআপ নেই!', ['/admin/backup', 'ব্যাকআপ'])}</ul><details><summary className="small"><b>সবচেয়ে বেশি জায়গা নিচ্ছে যেগুলো</b></summary><div className="table-wrap"><table className="table"><thead><tr><th>কী</th><th className="num">জায়গা</th><th className="num">সারি (আনুমানিক)</th><th></th></tr></thead><tbody>{jsxList(h.tables.map((t) => { const [label, link] = H.TABLE_HELP[t.name] || [t.name]; return <tr><td><Val v={label} /><br /><span className="small muted" translate="no"><Val v={t.name} /></span></td><td className="num">{bn(H.mb(t.bytes))}{' '}MB</td><td className="num">{bn(t.rows)}</td><td>{(link ? <a className="small" href={attrValue(link)}>ছোট করুন →</a> : null)}</td></tr>; }))}</tbody></table></div></details><p className="small muted">সীমা{' '}{bn(H.mb(h.limitBytes))}{' '}MB ধরা হয়েছে — সার্ভারের ডিস্ক। ডাটাবেস আর কোনো বাইরের কোম্পানির ফ্রি সীমায় আটকে নেই।</p></section><section className="panel"><h2>🖼️ ছবি (ImageKit) — এই মাসে</h2>{(h.ik ? <><p className="small">ব্যান্ডউইথ (ছবি দেখানো)</p><p>{meter(pctOf(h.ik.bandwidthBytes, h.ik.bandwidthLimit))}</p><p className="small">জায়গা (ছবি রাখা)</p><p>{meter(pctOf(h.ik.storageBytes, h.ik.storageLimit))}</p><ul className="sec-list">{line(h.ik.bwLevel, `ব্যান্ডউইথ: ${bn(H.gb(h.ik.bandwidthBytes))} GB / ${bn(H.gb(h.ik.bandwidthLimit))} GB (${bn(pctOf(h.ik.bandwidthBytes, h.ik.bandwidthLimit))}%)`,
      `${bn(h.ik.since)} থেকে। প্রতি মাসের ১ তারিখে আবার শূন্য থেকে শুরু হয়। শেষ হয়ে গেলে মাসের বাকি সময় ছবি না-ও দেখাতে পারে।`)}{' '}{line(h.ik.storageLevel, `জায়গা: ${bn(H.gb(h.ik.storageBytes))} GB / ${bn(H.gb(h.ik.storageLimit))} GB (${bn(pctOf(h.ik.storageBytes, h.ik.storageLimit))}%)`,
      'ভরে গেলে নতুন ছবি আপলোড হবে না। রিসাইকেল বিন খালি করলে জায়গা ফেরত আসে।', ['/admin/trash', 'রিসাইকেল বিন'])}</ul><p className="small muted">সীমা: ফ্রি প্ল্যান — মাসে ২০ GB ব্যান্ডউইথ, ৩ GB জায়গা। তথ্য ImageKit থেকে ঘণ্টায় একবার আনা হয়।</p></> : <ul className="sec-list">{line('off', 'ImageKit-এর হিসাব পাওয়া যায়নি', ik.configured() ? 'ImageKit এই মুহূর্তে উত্তর দেয়নি — কিছুক্ষণ পর আবার মাপুন।' : `ImageKit জোড়া নেই: ${ik.problem()}`)}</ul>)}</section></div><section className="panel"><h2>📱 SMS পাঠানোর ফোন (চেকআউট কোড)</h2><ul className="sec-list">{(!h.sms || !h.sms.on ? line('off', 'SMS বন্ধ আছে', 'চালু করলে এখানে ফোনের অবস্থা দেখাবে।', ['/admin/marketing/sms', 'SMS সেটিংস']) : <>{(h.sms.provider === 'ownapp' ? line(h.sms.phoneLevel === 'off' ? 'off' : h.sms.phoneLevel,
        h.sms.phoneLevel === 'ok' ? `ফোন চালু আছে${h.sms.model ? ` (${h.sms.model})` : ''}` : h.sms.phoneLevel === 'off' ? 'ফোনের খবর এই মুহূর্তে পাওয়া যায়নি' : h.sms.phoneWhy,
        `${h.sms.lastSeen ? `শেষ সাড়া: ${fmtDate(h.sms.lastSeen)}` : ''}${h.sms.battery !== null ? ` · চার্জ ${bn(h.sms.battery)}%${h.sms.charging ? ' (চার্জ হচ্ছে)' : ''}` : ''} — ফোন ৫ মিনিটের বেশি চুপ থাকলে বা চার্জ ২০%-এর নিচে নামলে ইমেইলে জানানো হয়।`,
        ['/admin/marketing/sms', 'SMS সেটিংস']) : line('off', 'এখন BulkSMSBD দিয়ে SMS যাচ্ছে', 'BulkSMSBD-তে কোনো ফোন লাগে না; নিচের হিসাবটা দেখুন।'))}{' '}{line(h.sms.sendLevel, `গত ৬ ঘণ্টা: ${bn(h.sms.sent6h)}টা গেছে, ${bn(h.sms.failed6h)}টা যায়নি`,
      `${h.sms.lastOk ? `শেষ সফল SMS: ${fmtDate(h.sms.lastOk)}। ` : ''}পরপর ৩টা কোড না গেলে আধা ঘণ্টার মধ্যে ইমেইলে জানানো হয়।`, ['/admin/marketing/sms', 'SMS লগ'])}</>)}</ul></section><section className="panel"><h2>🐞 যেসব পেজে এরর হচ্ছে{' '}{(h.errors7.length ? ui.pill(`৭ দিনে ${bn(h.errors7.reduce((a, r) => a + Number(r.n), 0))} বার`, h.errorLevel === 'ok' ? 'pill-pending' : 'pill-cancelled') : ui.pill('কোনো এরর নেই', 'pill-delivered'))}</h2><p className="muted small">কাস্টমার বা আপনি কোনো পেজে "একটা সমস্যা হয়েছে" দেখলে এখানে ওঠে। একই পেজে ২৪ ঘণ্টায় ৫ বারের বেশি হলে ইমেইলে জানানো হয়। এই তালিকাটা Claude-কে দেখালেই সমস্যা খুঁজে ঠিক করা সহজ হবে।</p>{(h.errors7.length ? <div className="table-wrap"><table className="table"><thead><tr><th>পেজ</th><th>কী হয়েছে</th><th className="num">কতবার</th><th>শেষবার</th></tr></thead><tbody>{jsxList(h.errors7.map((r) => <tr><td translate="no"><Val v={r.path} /></td><td className="small" translate="no"><Val v={r.message} /></td><td className="num">{bn(r.n)}</td><td className="small">{fmtDate(r.last_at)}</td></tr>))}</tbody></table></div> : <p className="muted">গত ৭ দিনে কোনো পেজে এরর হয়নি। 🎉</p>)}</section><p className="small muted">মাপা হয়েছে:{' '}{fmtDate(h.checkedAt)}{' '}(প্রতি ৫ মিনিটে নতুন করে)।</p></>;
  return ctx.page('সার্ভার ও ডাটাবেস', body, 'health');
}

export const routes = [{ method: 'GET', path: '/admin/health', perm: 'owner', handler: page }];
