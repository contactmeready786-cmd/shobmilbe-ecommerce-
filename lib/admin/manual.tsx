// 📖 Admin → Workspace → User manual (owner, 2026-12-04): the whole shop and admin explained in Bangla, for the owner
// and every staff member, with a contents list and a "Download PDF" button (the browser's print → Save as PDF).
// The owner can change the text here (saved as `manual_text`; empty = the shop's own text in lib/data/manual.ts).
// (The admin is English; this page is Bangla on purpose — it is written for people, the owner asked for it in Bangla.)
import { RawHtml, attrValue, jsxList } from '../react/html';
import { str } from '../util';
import * as db from '../db';
import * as ui from './ui';
import * as md from '../views/md';
import { MANUAL } from '../data/manual';
import type { AdminCtx } from '../types';

const BASE = '/admin/manual';

/** the manual's HTML with an id on every main heading, and the contents list made from them */
export function build(text: string): { html: string; toc: [string, string][] } {
  const toc: [string, string][] = [];
  const html = md.render(text).replace(/<h2>(.*?)<\/h2>/g, (_: string, t: string) => {
    const id = `m${toc.length + 1}`;
    toc.push([id, t.replace(/<[^>]+>/g, '')]);
    return `<h2 id="${id}">${t}</h2>`;
  });
  return { html, toc };
}

async function page(ctx: AdminCtx) {
  const owner = ctx.user.role === 'owner';
  if (ctx.method === 'POST') {
    if (!owner) return ctx.back(BASE, 'noperm');
    const b = await ctx.body();
    await db.setSetting('manual_text', b.action === 'reset' ? '' : str(b.text, 200000));
    await ctx.log('settings', 'manual', null, b.action === 'reset' ? 'User manual: back to the original text' : 'User manual changed');
    return ctx.back(BASE, 'saved');
  }
  const text = String(ctx.settings.manual_text || '').trim() || MANUAL;
  const { html, toc } = build(text);
  const editing = owner && ctx.query.get('edit') === '1';
  const body = <><div className="title-row"><h1 data-no-i18n="">📖 ইউজার ম্যানুয়াল</h1><div className="row-actions"><button type="button" className="btn btn-sm" data-print="">⬇️ Download PDF / Print</button>{(owner && !editing ? <a className="btn btn-sm btn-ghost" href={`${BASE}?edit=1`}>✏️ Edit</a> : null)}</div></div>{ui.flash(ctx.flash)}
    {(editing ? <section className="panel"><form method="post" action={BASE} className="form">{ui.textarea('text', text, { rows: 30, class: 'mono' })}<p className="small muted">## = বড় শিরোনাম, ### = ছোট শিরোনাম, - = বুলেট, 1. = নম্বর, **মোটা লেখা**, | ঘর | ঘর | = টেবিল।</p><div className="form-actions"><button className="btn" name="action" value="save">Save</button>{' '}<button className="btn btn-ghost" name="action" value="reset" data-confirm="Go back to the original manual text? Your changes here will be gone.">Back to the original</button>{' '}<a className="btn btn-ghost" href={BASE}>Cancel</a></div></form></section>
      : <div className="manual-doc" data-no-i18n=""><nav className="panel manual-toc" aria-label="সূচিপত্র"><b>সূচিপত্র</b><ol>{jsxList(toc.map(([id, t]) => <li><a href={`#${attrValue(id)}`}>{t.replace(/^[০-৯]+\.\s*/, '')}</a></li>))}</ol></nav><article className="panel manual-body"><RawHtml html={html} /></article></div>)}</>;
  return ctx.page('User manual', body, 'manual');
}

export const routes = [{ method: '*', path: BASE, perm: 'any', handler: page }];
