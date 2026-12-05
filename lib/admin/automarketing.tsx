// Admin → মার্কেটিং → 🤖 অটো মার্কেটিং: switches and log for the two things the shop now does by itself —
//  1. a daily post of one product on the Facebook page (and Instagram), at the hours chosen here;
//  2. a "দাম তালিকা" blog article for every main category, refreshed every week.
import { Val, attrValue, styleOf, jsxList } from '../react/html';
import { bn, fmtDate, oneOf } from '../util';
import * as db from '../db';
import * as ui from './ui';
import * as autopost from '../services/autopost';
import * as autoblog from '../services/autoblog';
import * as fbreply from '../services/fbreply';
import * as telegram from '../services/telegram';
import { secretInput } from './marketing';
import * as $data_fbcontent from '../data/fbcontent';
import type { AdminCtx, Caught } from '../types';

const BASE = '/admin/marketing/auto';

async function save(ctx: AdminCtx, obj: { [s: string]: unknown; } | ArrayLike<unknown>) {
  for (const [k, v] of Object.entries(obj)) await db.setSetting(k, v);
  await ctx.reloadSettings();
}

async function handle(ctx: AdminCtx) {
  if (ctx.method === 'POST') return post(ctx);
  return page(ctx);
}

async function post(ctx: AdminCtx) {
  const b = await ctx.body();
  const s = ctx.settings;
  if (b.action === 'connect') {
    const token = String(b.token || '').trim();
    const appId = String(b.app_id || s.autopost_app_id || '').trim();
    const secretIn = String(b.app_secret || '').trim();
    const appSecret = secretIn && !/^•+$/.test(secretIn) ? secretIn : s.autopost_app_secret || '';
    if (!token) return ctx.fail(BASE, 'Facebook থেকে আনা টোকেনটা দিন।');
    let r;
    try { r = await autopost.connect({ token, appId, appSecret, pageId: String(b.page_id || '').trim() }); } catch (caught) { const e = caught as Caught;
      return ctx.fail(BASE, 'Facebook-এর সাথে যুক্ত হলো না: ' + e.message);
    }
    await save(ctx, {
      autopost_page_token: r.pageToken, autopost_page_id: r.pageId, autopost_page_name: r.pageName || '',
      autopost_ig_id: r.ig ? r.ig.id : '', autopost_ig_name: r.ig ? r.ig.username || '' : '',
      autopost_app_id: appId, autopost_app_secret: appSecret, autopost_long_lived: r.longLived ? '1' : '0',
    });
    await ctx.log('settings', 'marketing', null, `অটো পোস্ট: Facebook পেজ যুক্ত (${r.pageName})`);
    const more = r.others.length > 1 ? ` আপনার আরো পেজ আছে: ${r.others.map((x) => `${x.name} (${x.id})`).join(', ')} — অন্যটা চাইলে "পেজ ID" ঘরে দিয়ে আবার যুক্ত করুন।` : '';
    return ctx.back(`${BASE}?info=${encodeURIComponent(`✅ যুক্ত হয়েছে: ${r.pageName}${r.ig ? ` + Instagram @${r.ig.username}` : ' (এই পেজের সাথে Instagram বিজনেস অ্যাকাউন্ট যুক্ত নেই)'}।${more}`)}`);
  }
  if (b.action === 'disconnect') {
    await save(ctx, { autopost_page_token: '', autopost_page_id: '', autopost_page_name: '', autopost_ig_id: '', autopost_ig_name: '', autopost_on: '0' });
    await ctx.log('settings', 'marketing', null, 'অটো পোস্ট: Facebook পেজ সরানো হলো');
    return ctx.back(BASE, 'saved');
  }
  if (b.action === 'settings') {
    const hours = String(b.autopost_hours || '').split(/[,\s]+/).map(Number).filter((h) => Number.isInteger(h) && h >= 0 && h <= 23);
    await save(ctx, {
      autopost_on: b.autopost_on ? '1' : '0', autopost_fb: b.autopost_fb ? '1' : '0', autopost_ig: b.autopost_ig ? '1' : '0',
      autopost_hours: [...new Set(hours)].sort((x, y) => x - y).slice(0, 4).join(',') || '11,20',
      autoblog_on: b.autoblog_on ? '1' : '0', autopost_engage: b.autopost_engage ? '1' : '0',
      autopost_pick: b.autopost_pick === 'rotate' ? 'rotate' : 'demand', autopost_link_comment: b.autopost_link_comment ? '1' : '0',
      ...(b.autopost_hooks === undefined ? {} : { autopost_hooks: String(b.autopost_hooks).replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 40).map((l) => l.slice(0, 300)).join('\n') }),
      autoblog_new_week: String(Math.min(14, Math.max(0, Math.round(Number(b.autoblog_new_week)) || 0))),
      autoblog_min: String(Math.min(50, Math.max(2, Math.round(Number(b.autoblog_min)) || 5))),
    });
    await ctx.log('settings', 'marketing', null, 'অটো মার্কেটিং সেটিংস');
    return ctx.back(BASE, 'saved');
  }
  if (b.action === 'service_save') {
    await save(ctx, { autopost_service: String(b.autopost_service ?? '').replace(/\r/g, '').slice(0, 8000) });
    await ctx.log('settings', 'marketing', null, 'অটো পোস্ট: সাহায্যের পোস্ট');
    return ctx.back(BASE + '#engage', 'saved');
  }
  if (b.action === 'fbreply_save') {
    await save(ctx, { fbreply_on: b.fbreply_on ? '1' : '0' });
    await ctx.log('settings', 'marketing', null, `কমেন্টে অটো উত্তর: ${b.fbreply_on ? 'চালু' : 'বন্ধ'}`);
    return ctx.back(BASE + '#reply', 'saved');
  }
  if (b.action === 'fbreply_now') {
    if (s.fbreply_on !== '1') return ctx.fail(BASE, 'আগে "কমেন্টে অটো উত্তর" চালু করুন।');
    const r = await fbreply.run(s, { force: true });
    if (r.error) return ctx.fail(BASE, r.error);
    if (r.limit) return ctx.back(`${BASE}?info=${encodeURIComponent('আজকের উত্তরের সীমা (১৫০টা) পূর্ণ — কাল আবার চলবে।')}`);
    const msg = `💬 ${bn(r.checked || 0)}টা নতুন কমেন্ট দেখা হলো, ${bn(r.replied || 0)}টায় উত্তর দেওয়া হলো।${r.errors && r.errors.length ? ' ⚠️ ' + r.errors[0] : ''}`;
    return ctx.back(`${BASE}?${r.errors && r.errors.length && !r.replied ? 'err' : 'info'}=${encodeURIComponent(msg)}`);
  }
  if (b.action === 'tg_connect') {
    const tokIn = String(b.tg_token || '').trim();
    const token = tokIn && !/^•+$/.test(tokIn) ? tokIn : s.telegram_bot_token || '';
    let r;
    try { r = await telegram.connect(token, String(b.tg_chat || '').trim()); } catch (caught) { const e = caught as Caught; return ctx.fail(BASE, 'Telegram যুক্ত হলো না: ' + e.message); }
    await save(ctx, { telegram_bot_token: token, telegram_chat: r.chat, telegram_chat_title: r.title || '', telegram_on: '1' });
    await ctx.log('settings', 'marketing', null, `Telegram চ্যানেল যুক্ত (${r.title || r.chat})`);
    return ctx.back(`${BASE}?info=${encodeURIComponent(`✅ Telegram যুক্ত হয়েছে: ${r.title || r.chat} — একটা পরীক্ষার মেসেজ পাঠানো হয়েছে।`)}#telegram`);
  }
  if (b.action === 'tg_save') {
    await save(ctx, { telegram_on: b.telegram_on ? '1' : '0' });
    return ctx.back(BASE + '#telegram', 'saved');
  }
  if (b.action === 'tg_disconnect') {
    await save(ctx, { telegram_bot_token: '', telegram_chat: '', telegram_chat_title: '', telegram_on: '0' });
    await ctx.log('settings', 'marketing', null, 'Telegram চ্যানেল সরানো হলো');
    return ctx.back(BASE + '#telegram', 'saved');
  }
  if (b.action === 'tg_now') {
    if (!s.telegram_bot_token || !s.telegram_chat) return ctx.fail(BASE, 'আগে Telegram চ্যানেল যুক্ত করুন।');
    const r = await telegram.postOne(s, {});
    if (r.error) return ctx.fail(BASE, r.error);
    return ctx.back(`${BASE}?info=${encodeURIComponent(`✈️ Telegram-এ পোস্ট হয়েছে: ${r.product ? r.product.name : ''}`)}#telegram`);
  }
  if (b.action === 'now') {
    if (!s.autopost_page_token) return ctx.fail(BASE, 'আগে Facebook পেজ যুক্ত করুন।');
    const r = await autopost.postOne(s, {});
    if (r.error) return ctx.fail(BASE, r.error);
    const parts: unknown[] = [];
    if (r.fb) parts.push('Facebook ✅');
    if (r.fbError) parts.push('Facebook ❌ ' + r.fbError);
    if (r.ig) parts.push('Instagram ✅');
    if (r.igError) parts.push('Instagram ❌ ' + r.igError);
    await ctx.log('create', 'marketing', null, `অটো পোস্ট (এখনই): ${r.product!.name}`);
    return ctx.back(`${BASE}?${r.fbError && !r.fb ? 'err' : 'info'}=${encodeURIComponent(`${r.product!.name} — ${parts.join(' · ') || 'কোনো চ্যানেল চালু নেই'}`)}`);
  }
  if (b.action === 'engage') {
    if (!s.autopost_page_token) return ctx.fail(BASE, 'আগে Facebook পেজ যুক্ত করুন।');
    const kind = oneOf(['tip', 'quiz', 'question', 'answer', 'kit', 'service'], b.kind, undefined);
    const r = await autopost.postEngagement(s, null, kind);
    if (r.error) return ctx.fail(BASE, r.error);
    await ctx.log('create', 'marketing', null, `এনগেজমেন্ট পোস্ট (এখনই): ${r.engagement}`);
    return ctx.back(`${BASE}?${r.fbError ? 'err' : 'info'}=${encodeURIComponent(r.fbError ? 'Facebook ❌ ' + r.fbError : `${ENGAGE_LABEL[r.engagement!] || r.engagement} পোস্ট হয়েছে ✅`)}#engage`);
  }
  if (b.action === 'blog') {
    const r = await autoblog.run(s, { force: true, max: 20 });
    if (r.none) return ctx.fail(BASE, `দোকানে কোনো চালু পণ্য পাওয়া গেল না, তাই লেখা বানানো গেল না।`);
    const d = r.done || [];
    const made = d.filter((x) => x.created).length;
    const paused = d.filter((x) => x.paused).length;
    await ctx.log('create', 'blog', null, `অটো ব্লগ: ${d.length}টা দাম-তালিকা`);
    return ctx.back(`${BASE}?info=${encodeURIComponent(`📝 নতুন লেখা ${bn(made)}টা, আপডেট ${bn(d.length - made - paused)}টা${paused ? `, খসড়া করা হলো ${bn(paused)}টা (পণ্য কম)` : ''}।${r.waiting ? ` আরো ${bn(r.waiting)}টা ক্যাটাগরির লেখা সপ্তাহে সপ্তাহে আসবে।` : ''}`)}#blog`);
  }
  return ctx.back(BASE);
}

const ENGAGE_LABEL: Record<string, string> = { tip: '💡 টিপস', quiz: '🧠 কুইজ', answer: '✅ কুইজের উত্তর', question: '❓ প্রশ্ন', kit: '🛠️ প্রজেক্ট গাইড', service: '🤝 সাহায্যের পোস্ট', product: '🛒 পণ্য' };

async function page(ctx: AdminCtx) {
  const s = ctx.settings;
  const base = String(s.site_url || 'https://shobmilbe.com').replace(/\/+$/, '');
  const connected = !!(s.autopost_page_token && s.autopost_page_id);
  const nextKind = await autopost.nextKind().catch(() => 'tip');
  const [recent, posts, preview, counts, engPreview, engStats] = await Promise.all([
    autopost.recent(30),
    autoblog.list(),
    autopost.pickProduct(autopost.dhakaNow().weekday, { settings: s }).catch(() => null),
    db.one<{ fb: number; ig: number; week: number }>(`SELECT count(*) FILTER (WHERE ok AND channel='facebook')::int AS fb, count(*) FILTER (WHERE ok AND channel='instagram')::int AS ig,
      count(*) FILTER (WHERE ok AND created_at > now() - interval '7 days' AND channel IN ('facebook','instagram'))::int AS week FROM social_posts`).catch(() => ({ fb: 0, ig: 0, week: 0 })),
    autopost.buildEngagement(s, nextKind).catch(() => null),
    db.q<{ kind: string; n: number }>(`SELECT kind, count(*)::int AS n FROM social_posts WHERE ok AND channel='facebook' AND kind <> 'product' GROUP BY kind`).catch(() => []),
  ]);
  const engN = Object.fromEntries(engStats.map((r) => [r.kind, r.n]));
  const blogWaiting = await autoblog.waiting(s).catch(() => 0);
  const blogLive = posts.filter((p) => p.status === 'published').length;
  const blogWeek = Number(s.autoblog_new_week ?? 2);
  const [replies, replyStats, tgRecent] = await Promise.all([fbreply.recent(20), fbreply.stats(), telegram.recent(8)]);
  const tgOn = !!(s.telegram_bot_token && s.telegram_chat);
  const hours = autopost.hoursOf(s);
  const hourLabel = (h: number) => `${bn(h % 12 || 12)}টা ${h < 12 ? 'সকাল' : h < 16 ? 'দুপুর' : h < 19 ? 'বিকাল' : 'রাত'}`;
  const postLink = (r: db.pg.DbRow) => (r.channel === 'facebook' && r.post_id ? `https://www.facebook.com/${r.post_id}` : r.channel === 'instagram' && s.autopost_ig_name ? `https://www.instagram.com/${s.autopost_ig_name}/` : '');

  const body = <><div className="title-row"><h1>🤖 অটো মার্কেটিং</h1><div className="row-actions"><a className="btn btn-ghost btn-sm" href={attrValue(BASE)}>🔄 রিফ্রেশ</a></div></div>{ui.flash(ctx.flash)}<div className="kpis kpis-tight">{ui.kpi('Facebook অটো পোস্ট', connected && s.autopost_on === '1' ? '✅ চালু' : connected ? '⏸ বন্ধ' : '⚪ যুক্ত নেই', connected ? s.autopost_page_name || '' : 'নিচে পেজ যুক্ত করুন')}{' '}{ui.kpi('প্রতিদিন পোস্ট', bn(hours.length) + 'টা', hours.map(hourLabel).join(', '))}{' '}{ui.kpi('গত ৭ দিনে পোস্ট', bn(counts!.week || 0), `মোট Facebook ${bn(counts!.fb || 0)} · Instagram ${bn(counts!.ig || 0)}`, 'kpi-blue')}{' '}{ui.kpi('দাম-তালিকা লেখা', bn(blogLive), s.autoblog_on === '1' ? `✅ সপ্তাহে ${bn(blogWeek)}টা নতুন · বাকি ${bn(blogWaiting)}টা` : '⏸ বন্ধ')}</div>{ui.helpBox('এটা কী করে?', <ol className="steps"><li><b>প্রতিদিন Facebook পেজে পোস্ট:</b>{' '}আপনার বেছে দেওয়া সময়ে দোকান নিজেই একটা পণ্য বেছে নেয় — স্টকে আছে, ছবি আছে, অফার বা বেশি বিক্রি হওয়াগুলো আগে। আসল ছবি, দাম, বাংলা লেখা, ডেলিভারি চার্জ আর অর্ডারের লিংক দিয়ে পেজে পোস্ট করে। একই পণ্য ৪৫ দিনের মধ্যে আবার আসে না, আর সপ্তাহের একেক দিন একেক ক্যাটাগরি।</li><li><b>Instagram:</b>{' '}পেজের সাথে Instagram বিজনেস অ্যাকাউন্ট যুক্ত থাকলে একই পোস্ট সেখানেও যায়।</li><li><b>দাম-তালিকা ব্লগ:</b>{' '}প্রতিটা বড় ক্যাটাগরির জন্য একটা লেখা ("রিমোট দাম বাংলাদেশে — Price in BD"), সব পণ্যের দাম আর লিংকসহ। প্রতি সপ্তাহে নিজে থেকে নতুন দামে আপডেট হয়। মানুষ Google-এ ঠিক এভাবেই খোঁজে।</li><li>এগুলো Facebook-এর অফিসিয়াল উপায়ে হয় — পেজের কোনো ঝুঁকি নেই, খরচও নেই। লিংকে{' '}<code>utm_source=facebook</code>{' '}থাকে, তাই ভিজিটর অ্যানালিটিক্সে দেখবেন কতজন পোস্ট থেকে এলো।</li></ol>)}<section className="panel" id="connect"><h2>১. Facebook পেজ যুক্ত করুন{' '}{(connected ? <small>✅{' '}<Val v={s.autopost_page_name} />{(s.autopost_ig_name ? ` + Instagram @${s.autopost_ig_name}` : null)}</small> : null)}</h2>{(connected && s.autopost_long_lived !== '1' ? <p className="flash flash-error small">⚠️ টোকেনটা লম্বা মেয়াদের করা যায়নি (App ID আর App Secret দেওয়া হয়নি) — কিছুদিন পর পোস্ট বন্ধ হয়ে যেতে পারে। নিচের ধাপ ৫-৬ করে আবার যুক্ত করুন।</p> : null)}<details className="help" open={!(connected)}><summary>💡 টোকেন কোথা থেকে আনবেন (একবারই, ৫-১০ মিনিট)</summary><div><ol className="steps"><li>কম্পিউটারে{' '}<a href="https://developers.facebook.com/apps" target="_blank" rel="noopener">developers.facebook.com/apps</a>{' '}খুলুন (পেজের অ্যাডমিন অ্যাকাউন্ট দিয়ে লগইন) →{' '}<b>Create App</b>{' '}→ "Other" → "Business" → নাম দিন (যেমন "Shobmilbe Poster") → Create।</li><li>এরপর{' '}<a href="https://developers.facebook.com/tools/explorer/" target="_blank" rel="noopener">Graph API Explorer</a>{' '}খুলুন। ডানে "Meta App"-এ আপনার অ্যাপ বেছে নিন।</li><li>"User or Page" এ{' '}<b>User Token</b>{' '}রেখে "Permissions"-এ এগুলো যোগ করুন:{' '}<code>pages_show_list</code>,{' '}<code>pages_read_engagement</code>,{' '}<code>pages_manage_posts</code>,{' '}<code>business_management</code>, কমেন্টে অটো উত্তরের জন্য{' '}<code>pages_read_user_content</code>{' '}আর{' '}<code>pages_manage_engagement</code>, আর Instagram চাইলে{' '}<code>instagram_basic</code>,{' '}<code>instagram_content_publish</code>।</li><li><b>Generate Access Token</b>{' '}চাপুন → আপনার পেজ (আর Instagram) বেছে অনুমতি দিন → উপরের লম্বা টোকেনটা কপি করে নিচের "টোকেন" ঘরে দিন।</li><li>অ্যাপের{' '}<b>App settings → Basic</b>{' '}থেকে{' '}<b>App ID</b>{' '}আর{' '}<b>App Secret</b>{' '}(Show চেপে) কপি করে নিচে দিন। এতে টোকেন আর কখনো মেয়াদ শেষ হবে না।</li><li>"যুক্ত করুন" চাপুন। সবুজ ✅ লেখা এলেই হয়ে গেল — অ্যাপ "Development" মোডেই থাকতে পারে, নিজের পেজে পোস্টের জন্য রিভিউ লাগে না।</li></ol></div></details><form method="post" action={attrValue(BASE)} className="form"><input type="hidden" name="action" defaultValue="connect" />{' '}{ui.field('টোকেন (Graph API Explorer থেকে)', ui.textarea('token', '', { rows: 3, class: 'mono', required: true, autocomplete: 'off', placeholder: 'EAAG…' }))}<div className="field-row">{ui.field('App ID', ui.input('app_id', s.autopost_app_id || '', { inputmode: 'numeric', placeholder: '1234567890' }))}{' '}{ui.field('App Secret', secretInput('app_secret', s.autopost_app_secret))}{' '}{ui.field('পেজ ID (ঐচ্ছিক)', ui.input('page_id', s.autopost_page_id || '', { inputmode: 'numeric' }), 'একাধিক পেজ থাকলে কোনটায় পোস্ট হবে')}</div><button className="btn">🔗{' '}{(connected ? "আবার যুক্ত করুন" : "যুক্ত করুন")}</button></form>{(connected ? <form method="post" action={attrValue(BASE)} data-confirm="Facebook পেজ সরিয়ে দেবেন? অটো পোস্ট বন্ধ হয়ে যাবে."><input type="hidden" name="action" defaultValue="disconnect" /><button className="btn btn-sm btn-ghost">সংযোগ সরিয়ে দিন</button></form> : null)}</section><section className="panel"><h2>২. কখন, কোথায় পোস্ট হবে</h2><form method="post" action={attrValue(BASE)} className="form"><input type="hidden" name="action" defaultValue="settings" />{' '}{ui.switchRow('autopost_on', s.autopost_on === '1', 'প্রতিদিন নিজে থেকে পোস্ট করো', connected ? 'নিচের সময়গুলোতে একটা করে পণ্য' : 'আগে উপরে Facebook পেজ যুক্ত করুন')}{' '}{ui.switchRow('autopost_fb', s.autopost_fb !== '0', 'Facebook পেজে', s.autopost_page_name || '')}{' '}{ui.switchRow('autopost_ig', s.autopost_ig === '1', 'Instagram-এ', s.autopost_ig_name ? '@' + s.autopost_ig_name : 'পেজের সাথে Instagram বিজনেস অ্যাকাউন্ট যুক্ত করলে চালু করা যাবে')}{' '}{ui.field('পোস্টের সময় (ঘণ্টা, ২৪ ঘণ্টার হিসাবে, কমা দিয়ে — সর্বোচ্চ ৪টা)', ui.input('autopost_hours', hours.join(','), { placeholder: '11,20' }),
    'যেমন 11,20 = সকাল ১১টা আর রাত ৮টা (বাংলাদেশ সময়)। মানুষ সবচেয়ে বেশি ফেসবুকে থাকে দুপুর ১টা-২টা আর রাত ৮টা-১১টা। সময়ের পর প্রথম ঘণ্টার মধ্যে পোস্ট যায়।')}<div id="blog"></div>{ui.switchRow('autopost_engage', s.autopost_engage !== '0', '💬 এনগেজমেন্ট পোস্ট (টিপস, কুইজ, প্রশ্ন)', hours.length > 1 ? `প্রতিদিন প্রথম সময়ে (${hourLabel(hours[0])}) পণ্যের বদলে একটা টিপস/কুইজ/প্রশ্ন — ফলোয়ার বাড়ানোর জন্য` : 'একদিন পর পর পণ্যের বদলে একটা টিপস/কুইজ/প্রশ্ন — ফলোয়ার বাড়ানোর জন্য')}{' '}{ui.field('🎯 কোন পণ্য পোস্ট হবে', ui.select('autopost_pick', [['demand', 'মানুষ যা বেশি দেখে/কেনে (ভিউ, বিক্রি, ক্যাটাগরির চাহিদা, লাভ)'], ['rotate', 'প্রতিদিন একেকটা ক্যাটাগরি পালা করে']], s.autopost_pick === 'rotate' ? 'rotate' : 'demand'), 'পরপর দুইটা পোস্টে একই ক্যাটাগরি যায় না।')}{' '}{ui.switchRow('autopost_link_comment', s.autopost_link_comment !== '0', '🔗 অর্ডারের লিংক প্রথম কমেন্টে দাও', 'লিংকওয়ালা পোস্ট Facebook কম মানুষকে দেখায়। পোস্টে ছবি আর লেখা থাকে, লিংক পেজের নিজের প্রথম কমেন্টে যায়। কমেন্ট না গেলে লিংকটা পোস্টেই বসে যায়।')}{' '}{ui.field('🪝 প্রথম লাইন (কোন সমস্যার সমাধান)', ui.textarea('autopost_hooks', s.autopost_hooks === undefined || s.autopost_hooks === null ? autopost.DEFAULT_HOOKS : s.autopost_hooks, { rows: 6 }), 'প্রতি লাইনে: শব্দ | শব্দ = লাইন। পণ্যের নাম বা ক্যাটাগরিতে শব্দটা থাকলে লাইনটা পোস্টের শুরুতে যায়। খালি রাখলে কোনো লাইন যায় না।')}{' '}{ui.switchRow('autoblog_on', s.autoblog_on === '1', '📝 প্রতি সপ্তাহে দাম-তালিকা ব্লগ লেখো/আপডেট করো', 'প্রতিটা ক্যাটাগরি ও সাব-ক্যাটাগরির জন্য একটা লেখা; প্রতি সপ্তাহে নতুন দামে আপডেট')}{' '}<div className="field-row">{ui.field('প্রতি সপ্তাহে নতুন ব্লগ (০-১৪)', ui.input('autoblog_new_week', s.autoblog_new_week ?? '2', { inputmode: 'numeric' }), 'নতুন লেখা ধীরে ধীরে এলে Google বেশি পছন্দ করে')}{' '}{ui.field('লেখার জন্য স্টকে অন্তত কয়টা পণ্য (২-৫০)', ui.input('autoblog_min', s.autoblog_min || '5', { inputmode: 'numeric' }), 'এর কম হলে লেখাটা নিজে থেকে খসড়া হয়, পণ্য এলে আবার ফিরে আসে')}</div>{' '}<button className="btn">সেভ করুন</button></form></section><div className="two-col"><section className="panel"><h2>৩. পরের পোস্ট দেখতে এমন হবে</h2>{(preview ? <><p className="small muted">মানুষের চাহিদা দেখে বাছাই (প্রতিবার একটু আলাদা হতে পারে)</p><p><a href={`${attrValue(base)}/p/${attrValue(preview.slug)}`} target="_blank" rel="noopener"><img src={`/media/${attrValue(preview.image_id)}/t`} alt="" style={styleOf("max-width:160px;border-radius:8px")} /></a></p><pre className="small" style={styleOf("white-space:pre-wrap;background:var(--soft,#f5f7fb);padding:12px;border-radius:8px")}><Val v={autopost.caption(preview, s, 'facebook')} /></pre></> : <p className="muted">পোস্ট করার মতো পণ্য নেই (স্টকে আছে, ছবি আছে, দোকানে চালু — এমন পণ্য লাগবে)।</p>)}<form method="post" action={attrValue(BASE)} data-confirm="এখনই পেজে একটা পণ্য পোস্ট করবেন?"><input type="hidden" name="action" defaultValue="now" />{' '}<button className="btn" disabled={!(connected)}>📤 এখনই একটা পোস্ট করুন</button></form></section><section className="panel" id="engage"><h2>💬 ফলোয়ার বাড়ানোর পোস্ট</h2><div className="note-line"><p className="small">শুধু পণ্যের বিজ্ঞাপন দেখে মানুষ পেজ ফলো করে না — ফলো করে যেখানে কিছু শেখে বা কথা বলতে পারে। তাই পালা করে যায়:{' '}<b>💡 টিপস</b>{' '}(সাথে দোকানের মিল থাকা পার্টস) →{' '}<b>🧠 কুইজ</b>{' '}(পার্টসের ছবি, ৩টা উত্তর) →{' '}<b>✅ উত্তর</b>{' '}(পরের পোস্টে, দাম আর লিংকসহ — মানুষ উত্তর দেখতে ফিরে আসে) →{' '}<b>💡 টিপস</b>{' '}→{' '}<b>❓ প্রশ্ন</b>{' '}(কমেন্টে আলাপ) →{' '}<b>🛠️ প্রজেক্ট গাইড</b>{' '}(কী বানানো যায়, পার্টস আর ধাপের লিংক —{' '}<a href="/admin/kits">প্রজেক্ট কিট</a>{' '}থেকে)।</p></div><p className="small muted">এ পর্যন্ত: টিপস{' '}{bn(engN.tip || 0)}{' '}· কুইজ{' '}{bn(engN.quiz || 0)}{' '}· উত্তর{' '}{bn(engN.answer || 0)}{' '}· প্রশ্ন{' '}{bn(engN.question || 0)}{' '}· প্রজেক্ট{' '}{bn(engN.kit || 0)}{' '}— মোট{' '}{bn($data_fbcontent.TIPS.length)}টা টিপস আর{' '}{bn($data_fbcontent.QUESTIONS.length)}টা প্রশ্ন জমা আছে।</p>{(engPreview ? <><p className="small"><b>পরের এনগেজমেন্ট পোস্ট:{' '}<Val v={ENGAGE_LABEL[engPreview.kind] || engPreview.kind} /></b></p>{(engPreview.product && engPreview.product.image_id ? <p><img src={`/media/${attrValue(engPreview.product.image_id)}/t`} alt="" style={styleOf("max-width:140px;border-radius:8px")} /></p> : null)}{' '}<pre className="small" style={styleOf("white-space:pre-wrap;background:var(--soft,#f5f7fb);padding:12px;border-radius:8px")}><Val v={engPreview.text} /></pre></> : null)}<form method="post" action={attrValue(BASE)} className="row-actions" data-confirm="এখনই পেজে পোস্ট করবেন?"><input type="hidden" name="action" defaultValue="engage" />{' '}<button className="btn btn-sm" name="kind" value={attrValue(nextKind)} disabled={!(connected)}>📤 এই পোস্টটা এখনই দিন</button>{' '}<button className="btn btn-sm btn-ghost" name="kind" value="tip" disabled={!(connected)}>💡 টিপস</button>{' '}<button className="btn btn-sm btn-ghost" name="kind" value="quiz" disabled={!(connected)}>🧠 কুইজ</button>{' '}<button className="btn btn-sm btn-ghost" name="kind" value="question" disabled={!(connected)}>❓ প্রশ্ন</button>{' '}<button className="btn btn-sm btn-ghost" name="kind" value="kit" disabled={!(connected)}>🛠️ প্রজেক্ট গাইড</button>{' '}<button className="btn btn-sm btn-ghost" name="kind" value="service" disabled={!(connected)}>🤝 সাহায্যের পোস্ট</button></form><form method="post" action={attrValue(BASE)} className="form"><input type="hidden" name="action" defaultValue="service_save" />{' '}{ui.field('🤝 সাহায্যের পোস্ট (রিমোট/পার্টস খুঁজে দেওয়া)', ui.textarea('autopost_service', s.autopost_service === undefined || s.autopost_service === null ? autopost.DEFAULT_SERVICE : s.autopost_service, { rows: 8 }), 'প্রতিটা পোস্টের মাঝে একটা লাইনে শুধু --- দিন। প্রথম লাইনে "ছবি: TV Remote, AC Remote" দিলে নামে সেই শব্দ থাকা একটা পণ্যের ছবি যায়। পালা করে সপ্তাহে প্রায় একবার যায়।')}{' '}<button className="btn btn-sm">সেভ করুন</button></form><p className="small muted">টিপ: কমেন্টে কেউ প্রশ্ন করলে ১ ঘণ্টার মধ্যে উত্তর দিন — Facebook তখন পোস্টটা আরও মানুষকে দেখায়।</p></section><section className="panel"><h2>📝 দাম-তালিকা লেখাগুলো</h2>{(posts.length ? <><ul className="plain-list">{jsxList(posts.slice(0, 12).map((p) => <li>{(p.status === 'published' ? "✅" : "⏸")}{' '}<a href={`${attrValue(base)}/blog/${attrValue(p.slug)}`} target="_blank" rel="noopener"><Val v={p.title} /></a>{' '}<span className="small muted">· আপডেট{' '}{fmtDate(p.updated_at, false)}{(p.auto_paused ? ' · পণ্য কম, নিজে থেকে খসড়া' : '')}</span></li>))}</ul>{(posts.length > 12 ? <p className="small muted">আরো{' '}{bn(posts.length - 12)}টা লেখা —{' '}<a href="/admin/blog">ব্লগ পাতায় সব দেখুন</a></p> : null)}<p className="small muted">কোনোটা না চাইলে ব্লগ থেকে সেটা "খসড়া" করে দিন — তখন আর আপডেট হবে না।</p></> : <p className="muted">এখনো কোনো লেখা নেই।</p>)}<form method="post" action={attrValue(BASE)}><input type="hidden" name="action" defaultValue="blog" /><button className="btn btn-sm">📝 এখনই সব লেখা বানান / আপডেট করুন</button></form></section></div><section className="panel" id="reply"><h2>💬 কমেন্টে অটো উত্তর{' '}{(s.fbreply_on === '1' ? <small>✅ চালু</small> : <small>⏸ বন্ধ</small>)}</h2><div className="note-line"><p className="small">পেজের পোস্টে কেউ{' '}<b>"দাম কত?", "price?", "আছে?", "অর্ডার করব কীভাবে"</b>{' '}লিখলে ১০ মিনিটের মধ্যে দোকান নিজেই কমেন্টের নিচে উত্তর দেয় — পণ্যের দাম, স্টক, অর্ডারের লিংক আর ডেলিভারি চার্জ। পোস্টটা যে পণ্যের, সেটার দাম যায়; কমেন্টে মডেল লিখলে (যেমন "PAM8403 এর দাম?") সেই পণ্যের দাম যায়। অন্য কমেন্ট (প্রশংসা, প্রশ্ন, কুইজের উত্তর) আপনার জন্য রেখে দেয়। একই কমেন্টে দুইবার উত্তর দেয় না; দিনে সর্বোচ্চ ১৫০টা।</p></div>{(s.fbreply_error ? <p className="flash flash-error small">⚠️ শেষবার:{' '}<Val v={s.fbreply_error} /></p> : null)}<p className="small muted">এ পর্যন্ত উত্তর:{' '}{bn(replyStats!.replied || 0)}টা (গত ৭ দিনে{' '}{bn(replyStats!.week || 0)}) · দেখা কমেন্ট{' '}{bn(replyStats!.seen || 0)}টা{(s.fbreply_last ? ` · শেষ চেক ${fmtDate(new Date(Number(s.fbreply_last)))}` : null)}</p><form method="post" action={attrValue(BASE)} className="form"><input type="hidden" name="action" defaultValue="fbreply_save" />{' '}{ui.switchRow('fbreply_on', s.fbreply_on === '1', 'দাম/অর্ডারের প্রশ্নে কমেন্টে নিজে উত্তর দাও', connected ? 'Facebook টোকেনে pages_read_user_content আর pages_manage_engagement অনুমতি লাগবে (উপরের ধাপ ৩)' : 'আগে উপরে Facebook পেজ যুক্ত করুন')}{' '}<button className="btn btn-sm">সেভ করুন</button></form><form method="post" action={attrValue(BASE)}><input type="hidden" name="action" defaultValue="fbreply_now" /><button className="btn btn-sm btn-ghost" disabled={!(connected && s.fbreply_on === '1')}>🔄 এখনই নতুন কমেন্ট দেখুন</button></form>{(replies.length ? <div className="table-wrap"><table className="table compact"><thead><tr><th>সময়</th><th>কমেন্ট</th><th>উত্তর</th></tr></thead><tbody>{jsxList(replies.map((r) => <tr><td className="small nowrap">{fmtDate(r.created_at)}</td><td className="small"><Val v={r.message} /></td><td className="small">{(r.replied ? <>✅{' '}<Val v={r.reply} /></> : <span style={styleOf("color:#c0392b")}>❌{' '}<Val v={r.error} /></span>)}</td></tr>))}</tbody></table></div> : null)}</section><section className="panel" id="telegram"><h2>✈️ Telegram চ্যানেল{' '}{(tgOn ? <small>✅{' '}<Val v={s.telegram_chat_title || s.telegram_chat} /></small> : null)}</h2><p className="small">উপরের একই সময়ে দোকানের Telegram চ্যানেলেও পোস্ট যায় — পণ্য (ছবি, দাম, লিংক), আর মাঝে মাঝে টিপস/প্রশ্ন/প্রজেক্ট গাইড। পুরো ফ্রি, কোনো সীমা নেই। Facebook যুক্ত না থাকলেও চলে।</p><details className="help" open={!(tgOn)}><summary>💡 কীভাবে যুক্ত করবেন (একবারই, ৫ মিনিট)</summary><div><ol className="steps"><li>Telegram-এ{' '}<a href="https://t.me/BotFather" target="_blank" rel="noopener">@BotFather</a>{' '}খুলে{' '}<code>/newbot</code>{' '}লিখুন → বটের নাম দিন (যেমন "Shobmilbe Bot") → ইউজারনেম দিন (শেষে bot, যেমন shobmilbe_post_bot)। একটা লম্বা{' '}<b>টোকেন</b>{' '}পাবেন — কপি করুন।</li><li>Telegram-এ একটা{' '}<b>চ্যানেল</b>{' '}বানান (না থাকলে): New Channel → নাম "সবমিলবে" → Public → লিংক যেমন{' '}<code>t.me/shobmilbe</code>।</li><li>চ্যানেলের Settings → Administrators → Add Admin → আপনার বট খুঁজে যোগ করুন, "Post messages" চালু রাখুন।</li><li>নিচে টোকেন আর চ্যানেলের @নাম দিয়ে "যুক্ত করুন" চাপুন — চ্যানেলে একটা পরীক্ষার মেসেজ যাবে।</li></ol></div></details><form method="post" action={attrValue(BASE)} className="form"><input type="hidden" name="action" defaultValue="tg_connect" /><div className="field-row">{ui.field('বটের টোকেন (@BotFather থেকে)', secretInput('tg_token', s.telegram_bot_token))}{' '}{ui.field('চ্যানেলের @নাম বা লিংক', ui.input('tg_chat', s.telegram_chat || '', { placeholder: '@shobmilbe', autocomplete: 'off' }))}</div><button className="btn btn-sm">🔗{' '}{(tgOn ? "আবার যুক্ত করুন" : "যুক্ত করুন")}</button></form>{(tgOn ? <><form method="post" action={attrValue(BASE)} className="form"><input type="hidden" name="action" defaultValue="tg_save" />{' '}{ui.switchRow('telegram_on', s.telegram_on === '1', 'প্রতিদিন Telegram চ্যানেলে পোস্ট করো', `সময়: ${hours.map(hourLabel).join(', ')}`)}{' '}<button className="btn btn-sm">সেভ করুন</button></form><div className="row-actions"><form method="post" action={attrValue(BASE)} data-confirm="এখনই Telegram চ্যানেলে একটা পণ্য পোস্ট করবেন?"><input type="hidden" name="action" defaultValue="tg_now" /><button className="btn btn-sm btn-ghost">📤 এখনই একটা পোস্ট</button></form><form method="post" action={attrValue(BASE)} data-confirm="Telegram চ্যানেল সরিয়ে দেবেন?"><input type="hidden" name="action" defaultValue="tg_disconnect" /><button className="btn btn-sm btn-ghost">সংযোগ সরিয়ে দিন</button></form></div>{(tgRecent.length ? <ul className="plain-list small">{jsxList(tgRecent.map((r) => <li>{(r.ok ? "✅" : "❌")}{' '}{fmtDate(r.created_at)}{' '}·{' '}<Val v={ENGAGE_LABEL[r.kind] || r.kind} />{(r.product_name ? ` · ${r.product_name}` : null)}{(r.ok ? null : <>{' '}<span style={styleOf("color:#c0392b")}><Val v={r.message} /></span></>)}</li>))}</ul> : null)}</> : null)}</section><section className="panel table-wrap"><h2>আগের পোস্টগুলো</h2>{(recent.length ? <table className="table compact"><thead><tr><th>সময়</th><th>কোথায়</th><th>পণ্য</th><th>ফল</th></tr></thead><tbody>{jsxList(recent.map((r) => <tr><td className="small nowrap">{fmtDate(r.created_at)}</td><td>{(r.channel === 'instagram' ? "📸 Instagram" : (r.channel === 'telegram' ? "✈️ Telegram" : "📘 Facebook"))}{(r.kind && r.kind !== 'product' ? <><br /><span className="small"><Val v={ENGAGE_LABEL[r.kind] || r.kind} /></span></> : null)}</td><td>{(r.slug ? <a href={`${attrValue(base)}/p/${attrValue(r.slug)}`} target="_blank" rel="noopener"><Val v={r.product_name} /></a> : <Val v={r.product_name || '—'} />)}</td><td>{(r.ok ? (postLink(r) ? <a href={attrValue(postLink(r))} target="_blank" rel="noopener">✅ পোস্ট দেখুন</a> : "✅") : <span className="small" style={styleOf("color:#c0392b")}>❌{' '}<Val v={r.message} /></span>)}</td></tr>))}</tbody></table> : <p className="muted">এখনো কোনো পোস্ট হয়নি।</p>)}</section></>;
  return ctx.page('অটো মার্কেটিং', body, 'automarketing');
}

export const routes = [{ method: '*', path: BASE, perm: 'marketing', handler: handle }];
