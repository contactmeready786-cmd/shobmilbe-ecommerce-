
// 🗑️ deleting orders: only the owner, and only while this switch is on (so nobody deletes by a slip of the finger).
// A deleted order goes to the recycle bin (রিসাইকেল বিন) with its items and payments; its goods go back on the shelf.
import { Val, attrValue, jsxList } from '../react/html';
import { money, bn, fmtDate, int, str, csv, pageNum, normalizePhone, validPhone, validYmd, list, amount as amt, roundOff, roundOffLabel, oneOf, ifKey, ymd, reviewPath } from '../util';
import * as db from '../db';
import * as $packing from '../models/packing';
import * as O from '../models/orders';
import * as $track from '../models/courier-track';
import * as catalog from '../models/catalog';
import * as customers from '../models/customers';
import * as finance from '../models/finance';
import * as courier from '../services/courier';
import { invoicePage, checklistPage } from '../views/invoice';
import * as ui from './ui';
import * as $models_checkoutotp from '../models/checkoutotp';
import * as $services_fraud from '../services/fraud';
import * as $services_xlsx from '../services/xlsx';
import * as $autocall from './autocall';
import * as $services_drafts from '../services/drafts';
import * as $services_stockalert from '../services/stockalert';
import type { AdminCtx, Body, Id, ShopQuery, RouteMatch, Settings } from '../types';
import * as $charge from '../models/couriercharge';
import type { CustomersRow, OrdersRow, PaymentsRow } from '../data/rows';
function canDelete(ctx: AdminCtx) { return ctx.user.role === 'owner' && ctx.settings.order_delete_on === '1'; }
function assignedSwitch(ctx: AdminCtx) {
  if (ctx.user.role !== 'owner') return '';
  return ui.toolSwitch('/admin/orders/delete-setting', 'orders_assigned_only', ctx.settings.orders_assigned_only === '1', '👥 Staff: own orders only', 'On: a staff member sees and opens only the orders given to them (Assign & label on the order page). You and managers always see every order.', { which: 'assigned' });
}
function deleteSwitch(ctx: AdminCtx) {
  if (ctx.user.role !== 'owner') return '';
  return (ui.toolSwitch('/admin/orders/delete-setting', 'order_delete_on', ctx.settings.order_delete_on === '1', '🗑️ মুছে ফেলার বাটন', 'শুধু আপনি (মালিক) দেখবেন। চালু করলে প্রতিটা অর্ডারের পাশে আর অর্ডারের পেজে "মুছুন" বাটন আসবে, আর টিক দিয়ে একসাথে অনেকগুলো মোছা যাবে। মোছা অর্ডার রিসাইকেল বিনে যায় (পণ্য স্টকে ফেরত যায়) — দরকার হলে সেখান থেকে ফেরত আনা যায়। কাজ শেষে বন্ধ করে রাখুন।'));
}
async function deleteSetting(ctx: AdminCtx) {
  if (ctx.user.role !== 'owner') return ctx.back('/admin/orders', 'noperm');
  const b = await ctx.body();
  if (b.which === 'assigned') {
    const on = b.orders_assigned_only === '1';
    await db.setSetting('orders_assigned_only', on ? '1' : '0');
    await ctx.log('settings', 'order', null, `Staff see only their own orders: ${on ? 'on' : 'off'}`);
    return ctx.back('/admin/orders', 'saved');
  }
  await db.setSetting('order_delete_on', b.order_delete_on === '1' ? '1' : '0');
  await ctx.log('settings', 'order', null, `অর্ডার মোছার বাটন ${b.order_delete_on === '1' ? 'চালু' : 'বন্ধ'}`);
  return ctx.back('/admin/orders', 'saved');
}
async function removeOrders(ctx: AdminCtx, ids: unknown[]) {
  let n = 0;
  for (const id of ids) {
    const o = await db.one<Pick<OrdersRow, 'id' | 'code' | 'customer_name' | 'phone'>>('SELECT id, code, customer_name, phone FROM orders WHERE id=$1', [id]);
    if (!o) continue;
    if (await ctx.trash('order', o.id)) { n += 1; await ctx.log('delete', 'order', o.id, `${o.code} — ${o.customer_name || ''} ${o.phone}`); }
  }
  return n;
}
async function deleteOne(ctx: AdminCtx, m: RouteMatch) {
  if (!canDelete(ctx)) return ctx.back('/admin/orders', 'noperm');
  await removeOrders(ctx, [int(m[1])]);
  return ctx.back('/admin/orders', 'order_deleted');
}

// 🔐 how the customer's mobile number was checked at checkout (Admin → চেকআউট OTP)
function otpPill(how: unknown, long = false) {
  const L = $models_checkoutotp.LABELS[String(how)];
  if (!L) return '';
  return <>{(long ? " " : <br />)}<span className={`pill ${how === 'skipped' ? 'pill-warn' : 'pill-ok'}`} title={attrValue(L[1])}><Val v={L[0]} /></span>{(long ? <><br /><span className="small muted"><Val v={L[1]} /></span></> : null)}</>;
}

const PER_PAGE = 30;
const statusPill = (s: string) => ui.pill(O.STATUSES[s] || s, 'pill-' + s);
const payPill = (s: string | null) => ui.pill(O.PAYMENT_STATUSES[s ?? ''] || s, 'pay-' + s);

// 👥 owner, 2026-11-27: "staff see only the orders given to them" (owner and managers always see every order)
function onlyMine(ctx: AdminCtx) { return ctx.user.role === 'staff' && ctx.settings.orders_assigned_only === '1'; }
function withScope<T extends { mine?: string }>(ctx: AdminCtx, f: T): T & { assignedTo: number | null } {
  return { ...f, assignedTo: onlyMine(ctx) || f.mine === '1' ? ctx.user.id : null };
}
const labelPill = (l: unknown) => (l ? <span className="pill pill-label" title="Order label">🏷️ <Val v={l} /></span> : null);
function filtersFrom(query: ShopQuery) {
  return {
    status: ifKey(O.STATUSES, query.get('status'), ''),
    q: str(query.get('q'), 80),
    from: validYmd(query.get('from')) || '',
    to: validYmd(query.get('to')) || '',
    courier: oneOf(['steadfast', 'pathao', 'redx', 'carrybee', 'none'], query.get('courier'), ''),
    payment: ifKey(O.PAYMENT_METHODS, query.get('payment'), ''),
    paymentStatus: ifKey(O.PAYMENT_STATUSES, query.get('pstatus'), ''),
    label: str(query.get('label'), 30),
    mine: query.get('mine') === '1' ? '1' : '',
    phone: str(query.get('phone'), 20),
  };
}
type QsProps = {
  label?: string;
  mine?: string;
  status: string;
  q: string;
  from: string;
  to: string;
  courier: string;
  payment: string;
  paymentStatus: string;
  phone: string;
};
function qs(f: QsProps, extra: Record<string, unknown> = {}) {
  const p = new URLSearchParams();
  const map = { status: f.status, q: f.q, from: f.from, to: f.to, courier: f.courier, payment: f.payment, pstatus: f.paymentStatus, phone: f.phone, label: f.label, mine: f.mine, ...extra };
  Object.entries(map).forEach(([k, v]) => { if (v) p.set(k, v as string); });
  const s = p.toString();
  return s ? '?' + s : '';
}

// ---------------------------------------------------------------- list
async function listPage(ctx: AdminCtx) {
  const f = withScope(ctx, filtersFrom(ctx.query));
  const page = pageNum(ctx.query);
  const [rows, total, counts] = await Promise.all([
    O.listOrders({ ...f, limit: PER_PAGE, offset: (page - 1) * PER_PAGE }), O.countOrders(f), O.statusCounts(),
  ]);
  // 🛡️ a small risk mark beside each number (from the shop's own orders + any courier check done before — no API call here)
  const risks = await $services_fraud.cachedLevels(rows.map((o) => o.phone)).catch(() => new Map<string, $services_fraud.Verdict>());
  const couriers = courier.available(ctx.settings);
  const body = <><div className="title-row"><h1>অর্ডার{' '}<small>{bn(total)}টি</small></h1><div className="row-actions">{assignedSwitch(ctx)}{deleteSwitch(ctx)}{(!onlyMine(ctx) ? <a className={`btn btn-ghost btn-sm ${f.mine === '1' ? 'is-current' : ''}`} href={f.mine === '1' ? '/admin/orders' : '/admin/orders?mine=1'}>👤 My orders</a> : null)}{(ctx.can('orders_edit') ? <a className="btn" href="/admin/orders/new">+ নতুন অর্ডার</a> : null)}{' '}{(ctx.can('reports') ? <><a className="btn btn-ghost" href={`/admin/orders/export.csv${attrValue(qs(f))}`}>⬇ CSV</a><a className="btn btn-ghost" href={`/admin/orders/export.xlsx${attrValue(qs(f))}`}>⬇ Excel</a></> : null)}</div></div>{ui.flash(ctx.flash)}<div className="chips status-chips"><a className={`chip ${!f.status ? 'on' : ''}`} href={`/admin/orders${attrValue(qs({ ...f, status: '' }))}`}>সব{' '}<b>{bn(counts.all || 0)}</b></a>{' '}{jsxList(Object.entries(O.STATUSES).map(([k, v]) => <a className={`chip chip-${attrValue(k)} ${f.status === k ? 'on' : ''}`} href={`/admin/orders${attrValue(qs({ ...f, status: k }))}`}><Val v={v} />{' '}<b>{bn(counts[k] || 0)}</b></a>))}</div><form className="toolbar filters" method="get" action="/admin/orders">{(f.status ? <input type="hidden" name="status" defaultValue={attrValue(f.status)} /> : null)}{' '}<input type="search" name="q" defaultValue={attrValue(f.q)} placeholder="অর্ডার নম্বর, নাম, ফোন, পণ্য বা SKU" />{' '}<label>থেকে{' '}<input type="date" name="from" defaultValue={attrValue(f.from)} /></label>{' '}<label>পর্যন্ত{' '}<input type="date" name="to" defaultValue={attrValue(f.to)} /></label>{' '}{ui.select('courier', [['', 'সব কুরিয়ার'], ['none', 'কুরিয়ারে পাঠানো হয়নি'], ...Object.entries(courier.PROVIDERS).map(([k, v]) => [k, v.label])], f.courier)}{' '}{ui.select('payment', [['', 'সব পেমেন্ট'], ...Object.entries(O.PAYMENT_METHODS)], f.payment)}{' '}{ui.select('pstatus', [['', 'পেইড/বাকি সব'], ...Object.entries(O.PAYMENT_STATUSES)], f.paymentStatus)}{' '}<button className="btn btn-sm">ফিল্টার</button>{' '}{(qs(f) ? <a href="/admin/orders" className="small">সব মুছুন</a> : null)}</form>{(rows.length ? <><form method="post" action="/admin/orders/bulk" data-bulk="">{(ctx.can('orders_edit') || ctx.can('courier') ? <div className="bulk-bar" data-bulk-bar="" hidden><b data-bulk-count="">০</b>টি বাছাই করা:{' '}{(ctx.can('orders_edit') ? <>{ui.select('status', [['', 'অবস্থা বদলান…'], ...Object.entries(O.STATUSES)], '')}{' '}<button className="btn btn-sm" name="action" value="status">প্রয়োগ</button></> : null)}{' '}{(ctx.can('courier') && couriers.length ? <>{ui.select('courier', couriers.map((c) => [c, courier.PROVIDERS[c].label]), ctx.settings.courier_default || couriers[0])}{' '}<button className="btn btn-sm btn-amber" name="action" value="courier">কুরিয়ারে পাঠান</button></> : null)}{' '}<button className="btn btn-sm btn-ghost" name="action" value="invoice" formTarget="_blank">🏷️ ইনভয়েস প্রিন্ট</button>{' '}<button className="btn btn-sm btn-ghost" name="action" value="checklist" formTarget="_blank">📋 চেকলিস্ট প্রিন্ট</button>{' '}{(canDelete(ctx) ? <button className="btn btn-sm btn-danger" name="action" value="delete" data-confirm-btn="বাছাই করা অর্ডারগুলো মুছবেন? রিসাইকেল বিনে যাবে, পণ্য স্টকে ফেরত যাবে।">🗑️ মুছুন</button> : null)}</div> : null)}<div className="table-wrap panel"><table className="table orders-table"><thead><tr><th><input type="checkbox" data-check-all="" aria-label="সব বাছুন" /></th><th>অর্ডার</th><th>কাস্টমার</th><th>পণ্য</th><th className="num">মোট</th><th>অবস্থা</th><th>পেমেন্ট</th><th>কুরিয়ার</th><th>কাজ</th></tr></thead><tbody>{jsxList(rows.map((o) => <tr><td><input type="checkbox" name="ids[]" defaultValue={attrValue(o.id)} aria-label="বাছুন" /></td><td><a href={`/admin/orders/${attrValue(o.id)}`}><b><Val v={o.code} /></b></a><br /><span className="small muted">{fmtDate(o.created_at)}</span>{(o.source === 'admin' ? <><br /><span className="pill">ম্যানুয়াল</span></> : null)}{otpPill(o.phone_check)}{(o.preorder_qty > 0 ? <><br /><span className="pill pill-amber">⏳ প্রি-অর্ডার</span></> : null)}</td><td><span translate="no"><Val v={o.customer_name} /></span><br /><a className="small" href={`tel:${attrValue(o.phone)}`}><Val v={o.phone} /></a>{(() => { const r = risks.get(o.phone); return r && r.level !== 'new' && r.level !== 'low' ? <>{' '}<span className={`risk-dot risk-${attrValue(r.level)}`} title={`${attrValue(r.label)}${r.rate !== null ? ` · সফল ${r.rate}%` : ''}`}>{(r.level === 'high' ? "⛔" : "⚠️")}</span></> : ''; })()}<br /><span className="small muted" translate={O.areaLabel(o) ? 'no' : 'yes'}><Val v={O.areaLabel(o) || (o.area === 'dhaka' ? 'ঢাকা' : 'ঢাকার বাইরে')} /></span></td><td className="small items-cell"><Val v={o.item_names || ''} />{(o.item_skus ? <><br /><span className="muted">SKU:{' '}<Val v={o.item_skus} /></span></> : null)}</td><td className="num"><b>{money(o.total)}</b>{(o.discount ? <><br /><span className="small muted">ছাড়{' '}{money(o.discount)}</span></> : null)}</td><td>{statusPill(o.status)}{(o.label ? <><br />{labelPill(o.label)}</> : null)}</td><td className="small"><Val v={O.PAYMENT_METHODS[o.payment] || o.payment} /><br />{payPill(o.payment_status)}</td><td className="small">{(o.courier ? <><Val v={courier.label(o.courier)} /><br /><span className="muted"><Val v={o.consignment_id} /></span></> : <span className="muted">—</span>)}</td><td className="row-acts">{(ctx.can('orders_edit') ? <a className="btn btn-sm btn-ghost" href={`/admin/orders/${attrValue(o.id)}/edit`}>✏️ এডিট</a> : null)}{(canDelete(ctx) ? <button className="btn btn-sm btn-danger" formAction={`/admin/orders/${attrValue(o.id)}/delete`} data-confirm-btn={`অর্ডার ${attrValue(o.code)} মুছবেন? রিসাইকেল বিনে যাবে, পণ্য স্টকে ফেরত যাবে।`}>🗑️ মুছুন</button> : null)}</td></tr>))}</tbody></table></div></form>{ui.pager(total, page, PER_PAGE, '/admin/orders' + qs(f))}</> : ui.empty('এই ফিল্টারে কোনো অর্ডার নেই।'))}</>;
  return ctx.page('অর্ডার', body, 'orders');
}

async function bulk(ctx: AdminCtx) {
  const b = await ctx.body<'status' | 'courier'>();
  const ids = list(b.ids).map((x) => int(x)).filter(Boolean).slice(0, 200);
  if (!ids.length) return ctx.fail('/admin/orders', 'কোনো অর্ডার বাছাই করা হয়নি।');
  if (b.action === 'delete') {
    if (!canDelete(ctx)) return ctx.back('/admin/orders', 'noperm');
    await removeOrders(ctx, ids);
    return ctx.back('/admin/orders', 'order_deleted');
  }
  if (b.action === 'invoice') return ctx.redirect('/admin/orders/invoice?ids=' + ids.join(','));
  if (b.action === 'checklist') return ctx.redirect('/admin/orders/checklist?ids=' + ids.join(','));
  if (b.action === 'status') {
    if (!ctx.can('orders_edit')) return ctx.back('/admin/orders', 'noperm');
    if (!O.STATUSES[b.status ?? '']) return ctx.fail('/admin/orders', 'কোন অবস্থায় নেবেন তা বাছুন।');
    const errors: string[] = [];
    for (const id of ids) {
      try {
        const r = await O.setStatus(id, b.status ?? '', ctx.user.id);
        if (r.changed) await ctx.log('order_status', 'order', id, `${r.prev} → ${b.status}`);
      } catch (e) { errors.push((e as Error).message); }
    }
    if (b.status === 'confirmed') for (const id of ids) await autoSend(ctx, id);
    return errors.length ? ctx.fail('/admin/orders', `${bn(errors.length)}টি অর্ডার বদলানো যায়নি: ${errors[0]}`) : ctx.back('/admin/orders', 'status');
  }
  if (b.action === 'courier') {
    if (!ctx.can('courier')) return ctx.back('/admin/orders', 'noperm');
    let ok = 0;
    const errors: string[] = [];
    for (const id of ids) {
      const r = await sendToCourier(ctx, id, b.courier ?? '', {});
      if (r.ok) ok++; else errors.push(String(r.message || ''));
    }
    return errors.length ? ctx.fail('/admin/orders', `${bn(ok)}টি পাঠানো হয়েছে, ${bn(errors.length)}টি যায়নি: ${errors[0]}`) : ctx.back('/admin/orders', 'sent');
  }
  return ctx.back('/admin/orders');
}

async function exportCsv(ctx: AdminCtx, m: RouteMatch, excel = false) {
  const f = withScope(ctx, filtersFrom(ctx.query));
  const rows = await O.listOrders({ ...f, limit: 10000 });
  const seeCost = ctx.can('see_cost');
  const out: unknown[][] = [['Order', 'Date', 'Status', 'Customer', 'Phone', 'Address', 'Thana', 'District', 'Items', 'SKU', 'Subtotal', 'Discount', 'Delivery', 'Total',
    'Paid', 'Refunded', 'Payment', 'Payment status', 'TrxID', 'Courier', 'Consignment', 'Zone', ...(seeCost ? ['Cost', 'Profit'] : []), 'Note']];
  for (const o of rows) {
    out.push([o.code, fmtDate(o.created_at).replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d))), O.STATUSES[o.status], o.customer_name, o.phone, o.address, o.thana, o.district,
      o.item_names, o.item_skus, o.subtotal, o.discount, o.delivery, o.total, o.paid_amount, o.refund_amount || 0, o.payment, o.payment_status, o.transaction_id,
      courier.label(o.courier), o.consignment_id, o.zone_name || '', ...(seeCost ? [o.cost_total, o.total - o.cost_total - o.delivery] : []), o.note]);
  }
  await ctx.log('export', 'order', null, `${rows.length}টি অর্ডার ${excel ? 'Excel' : 'CSV'}`);
  if (excel) return $services_xlsx.send(ctx.reply, `orders-${ymd()}.xlsx`, [{ name: 'Orders', rows: out }]);
  return ctx.send(200, csv(out), 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="orders-${Date.now()}.csv"` });
}

// ---------------------------------------------------------------- detail
async function detail(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  const order = await O.getOrder({ id });
  if (!order) return ctx.redirect('/admin/orders');
  if (onlyMine(ctx) && order.assigned_to !== ctx.user.id) return ctx.back('/admin/orders', 'noperm');
  const [refunds, gatewayPays] = await Promise.all([
    db.q<{ id: number; order_id: number; amount: number; method: string; reference: string; note: string; staff_id: number | null; created_at: Date; staff_name: string | null }>('SELECT r.*, s.name AS staff_name FROM refunds r LEFT JOIN staff s ON s.id=r.staff_id WHERE r.order_id=$1 ORDER BY r.id', [id]),
    db.q<Pick<PaymentsRow, 'method' | 'amount' | 'status' | 'trx_id' | 'created_at'>>(`SELECT method, amount, status, trx_id, created_at FROM payments WHERE order_id=$1 ORDER BY id`, [id]),
  ]);
  const [stats, blocked, history, txs, customer] = await Promise.all([
    customers.phoneStats(order.phone),
    customers.isBlocked(order.phone, order.ip),
    db.q<{ id: number; staff_id: number | null; action: string; entity: string; entity_id: number | null; detail: string; created_at: Date; staff_name: string | null }>(`SELECT a.*, s.name AS staff_name FROM activity_log a LEFT JOIN staff s ON s.id=a.staff_id WHERE a.entity='order' AND a.entity_id=$1 ORDER BY a.created_at DESC LIMIT 50`, [id]),
    ctx.can('accounting') ? db.q<{ id: number; tx_date: string; type: string; category: string; amount: number; account_id: number | null; to_account_id: number | null; supplier_id: number | null; order_id: number | null; purchase_id: number | null; vat: number; note: string; created_by: number | null; created_at: Date; account_name: string | null }>('SELECT t.*, a.name AS account_name FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id WHERE order_id=$1 ORDER BY id', [id]) : [],
    order.customer_id ? db.one<Pick<CustomersRow, 'id'>>('SELECT id FROM customers WHERE id=$1', [order.customer_id]) : null,
  ]);
  // 📦 what this parcel was packed with (owner only — costs)
  const packing = ctx.can('see_cost') ? await $packing.forOrder(id).catch(() => []) : [];
  const prev = { ...stats, orders: stats!.orders - 1, delivered: stats!.delivered - (order.status === 'delivered' ? 1 : 0), failed: stats!.failed - (O.RELEASED.has(order.status) ? 1 : 0) };
  const risk = customers.riskOf(prev);
  const couriers = courier.available(ctx.settings);
  const accounts = ctx.can('accounting') ? await finance.listAccounts() : [];
  // 👥 who can be given this order, and the labels already in use (suggestions)
  const [staffList, labelRows] = await Promise.all([
    db.q<{ id: number; name: string }>('SELECT id, name FROM staff WHERE active ORDER BY name').catch(() => []),
    db.q<{ label: string }>(`SELECT label FROM orders WHERE label <> '' GROUP BY label ORDER BY count(*) DESC LIMIT 10`).catch(() => []),
  ]);
  const labelList = [...new Set([...labelRows.map((r) => r.label), 'Call again', 'Wholesale', 'Gift', 'Urgent', 'Waiting for stock'])].slice(0, 10);
  const due = Math.max(0, order.total - (order.paid_amount || 0));
  const seeCost = ctx.can('see_cost');
  const trackUrl = order.courier && courier.PROVIDERS[order.courier || ''] ? courier.PROVIDERS[order.courier || ''].track(order) : '';
  // 🛵 the parcel's journey as the courier reported it (raw words, newest first)
  const clash = !order.consignment_id && !O.RELEASED.has(order.status) ? O.addressConflict(order) : [];
  const journey = order.consignment_id ? await $track.list(id as number, { limit: 20 }).catch(() => []) : [];
  const wa = order.phone.replace(/^0/, '880');
  // ⭐ ask a delivered customer for a review on WhatsApp — the message carries the one-tap review link (no account,
  // no order/mobile number to type). The text is for the customer, so it stays Bangla (owner, 2026-11-24).
  // "MD RASEL" → "RASEL": skip titles like Md / Mohammad / Mst so the greeting uses the real name
  const greetName = (n: unknown) => { const w = String(n || '').trim().split(/\s+/).filter(Boolean); const t = /^(md\.?|mohammad|mohammed|muhammad|mohd\.?|mst\.?|mosammat|mrs?\.?|sk\.?|মোঃ?|মোহাম্মদ|মুহাম্মদ|মোসাম্মত|মোছাঃ?)$/i; return (w.find((x) => !t.test(x)) || w[0] || '').replace(/,$/, ''); };
  const reviewed = order.status === 'delivered' ? Number((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM reviews WHERE order_id=$1', [id]).catch(() => null))?.n || 0) : 0;
  const reviewAsk = order.status === 'delivered' && ctx.settings.reviews_on !== '0'
    ? `https://wa.me/${wa}?text=${encodeURIComponent(`আসসালামু আলাইকুম ${greetName(order.customer_name)}, ${ctx.settings.store_name || 'সবমিলবে'} থেকে বলছি। আপনার অর্ডার (${order.code}) হাতে পেয়েছেন জেনে ভালো লাগলো। পণ্যটা কেমন লাগলো? নিচের লিংকে চাপলেই রিভিউ দিতে পারবেন, কোনো অ্যাকাউন্ট বা পাসওয়ার্ড লাগবে না:\n${(ctx.settings.site_url || 'https://shobmilbe.com').replace(/\/+$/, '')}${reviewPath(order.code, ctx.settings.session_secret)}\n\nআপনার রিভিউ অন্য ক্রেতাদের অনেক সাহায্য করবে। ধন্যবাদ!`)}`
    : '';

  const body = <><p className="crumbs"><a href="/admin/orders">← সব অর্ডার</a></p><div className="title-row"><h1>অর্ডার{' '}<Val v={order.code} />{' '}{statusPill(order.status)}{' '}{labelPill(order.label)}</h1><div className="row-actions">{(ctx.can('orders_edit') ? <a className="btn btn-ghost" href={`/admin/orders/${attrValue(id)}/edit`}>✏️ এডিট</a> : null)}{' '}{(canDelete(ctx) ? <form method="post" action={`/admin/orders/${attrValue(id)}/delete`} className="inline-form"><button className="btn btn-danger" data-confirm-btn={`অর্ডার ${attrValue(order.code)} মুছবেন? রিসাইকেল বিনে যাবে, পণ্য স্টকে ফেরত যাবে।`}>🗑️ মুছুন</button></form> : null)}{' '}<a className="btn btn-ghost" href={`/admin/orders/invoice?ids=${attrValue(id)}`} target="_blank" title="বক্সের উপরে লাগানোর জন্য — শুধু ডেলিভারির তথ্য">🏷️ ইনভয়েস</a>{' '}<a className="btn btn-ghost" href={`/admin/orders/checklist?ids=${attrValue(id)}`} target="_blank" title="বক্সের ভেতরে কাস্টমারের জন্য — পণ্যের ছবি, ওয়ারেন্টি, দাম">📋 চেকলিস্ট</a>{' '}{(ctx.settings.vat_mode && !['none', 'turnover'].includes(ctx.settings.vat_mode) ? <a className="btn btn-ghost" href={`/admin/orders/${attrValue(id)}/mushak`} target="_blank" title="ভ্যাট কর চালানপত্র">🧾 মূসক-৬.৩</a> : null)}</div></div>{ui.flash(ctx.flash)}{' '}{(blocked ? <p className="flash flash-error">⛔ এই কাস্টমার ব্লক লিস্টে আছে{(blocked.reason ? `: ${blocked.reason}` : null)}।</p> : null)}{' '}{await $autocall.orderBox(ctx, order)}<div className="two-col"><div><section className="panel"><h2>পণ্যসমূহ</h2><table className="lines"><tbody>{jsxList(order.items.map((it) => <tr><td className="li-pic">{(it.image_id ? <img src={`/media/${attrValue(it.image_id)}/t`} alt="" /> : <span><Val v={it.emoji || '📦'} /></span>)}</td><td>{(it.product_id ? <a href={`/admin/products/${attrValue(it.product_id)}`}><Val v={it.name} /></a> : <Val v={it.name} />)}{(it.sku ? <><br /><span className="small muted">SKU:{' '}<Val v={it.sku} /></span></> : null)}{(it.preorder_qty > 0 ? <><br /><span className="pill pill-amber" title="অর্ডারের সময় স্টকে ছিল না — মাল এলে পাঠাতে হবে">⏳ প্রি-অর্ডার:{' '}{bn(it.preorder_qty)}টি পরে আসবে</span></> : null)}{' '}{(it.components ? <><br /><span className="small muted">প্যাকেজ</span></> : null)}{' '}{(it.note ? <><br /><span className={`small item-note ${it.kind === 'gift' ? 'good' : ''}`}><Val v={it.note} /></span></> : null)}<br /><span className="muted small">{money(it.price)}{' '}×{' '}{bn(it.qty)}{(seeCost ? <>{' '}· কেনা{' '}{money(it.cost)}</> : null)}</span></td><td className="num">{money(it.price * it.qty)}</td></tr>))}</tbody><tfoot><tr><td colSpan={2}>পণ্যের দাম</td><td className="num">{money(order.subtotal)}</td></tr>{(order.discount ? <tr><td colSpan={2}>ছাড়{' '}{(order.coupon_code ? <span className="pill"><Val v={order.coupon_code} /></span> : null)}</td><td className="num">−{' '}{money(order.discount)}</td></tr> : null)}{' '}{(Number(order.points_discount) ? <tr><td colSpan={2}>লয়ালটি পয়েন্ট ছাড় ({bn(order.points_used)}{' '}পয়েন্ট)</td><td className="num">−{' '}{money(order.points_discount)}</td></tr> : null)}<tr><td colSpan={2}>ডেলিভারি ({(order.area === 'dhaka' ? "ঢাকা সিটি" : "ঢাকার বাইরে")})</td><td className="num">{money(order.delivery)}</td></tr>{(roundOff(order) ? <tr><td colSpan={2}>{roundOffLabel(roundOff(order))}</td><td className="num">{(roundOff(order) > 0 ? "+ " : "− ")}{money(Math.abs(roundOff(order)))}</td></tr> : null)}<tr className="total"><td colSpan={2}>মোট</td><td className="num">{money(order.total)}</td></tr>{(order.paid_amount ? <tr><td colSpan={2}>পরিশোধিত</td><td className="num">{money(order.paid_amount)}</td></tr> : null)}<tr><td colSpan={2}><b>কাস্টমারের কাছ থেকে নিতে হবে</b></td><td className="num"><b>{money(due)}</b></td></tr>{(order.points_earned ? <tr><td colSpan={3} className="small muted">🎖️ এই অর্ডারে কাস্টমার{' '}{bn(order.points_earned)}{' '}পয়েন্ট পেয়েছেন</td></tr> : null)}{' '}{(seeCost ? (() => { const pk = packing.filter((r) => r.state === 'used').reduce((t, r) => t + Number(r.cost), 0); const pr = order.subtotal - Number(order.discount || 0) - Number(order.points_discount || 0) - Number(order.cost_total || 0) - pk; // 🛵 (owner, 2026-12-04) the delivery's own profit: the customer's delivery charge − what the courier really took
    const known = order.courier_charge !== null && order.courier_charge !== undefined;
    const took = known ? Number(order.courier_charge) : Number(order.delivery || 0);
    const dp = Number(order.delivery || 0) - took;
    return <><tr><td colSpan={2} className="muted">লাভ (পণ্যের দাম − কেনা দাম − ছাড়{pk ? ' − প্যাকিং' : ''})</td><td className={`num ${pr >= 0 ? 'good' : 'warn'}`}>{money(pr)}</td></tr>
      <tr><td colSpan={2} className="muted">Courier took{(known ? (order.courier_charge_src === 'manual' ? ' (typed by you)' : ` (sent by ${order.courier_charge_src || 'the courier'})`) : ' — not known yet, type it if you know')}{' '}<input type="number" name="courier_charge" min="0" step="0.01" className="w-num" defaultValue={attrValue(known ? order.courier_charge : '')} form="cc-form" placeholder={attrValue(String(order.delivery || 0))} aria-label="Courier charge" />{' '}<button className="btn btn-sm btn-ghost" form="cc-form">Save</button></td><td className="num">{money(took)}</td></tr>
      <tr><td colSpan={2} className="muted">Delivery profit (delivery charge − courier)</td><td className={`num ${dp >= 0 ? 'good' : 'warn'}`}>{money(dp)}</td></tr>
      <tr className="total"><td colSpan={2}><b>Total profit on this order</b></td><td className={`num ${pr + dp >= 0 ? 'good' : 'warn'}`}><b>{money(pr + dp)}</b></td></tr></>; })() : null)}</tfoot></table>{(seeCost ? <form method="post" action={`/admin/orders/${attrValue(id)}/courier-charge`} id="cc-form" hidden></form> : null)}</section>{(ctx.can('orders_edit') ? <section className="panel"><h2>অবস্থা বদলান</h2><form method="post" action={`/admin/orders/${attrValue(id)}/status`} className="status-form">{jsxList(Object.entries(O.STATUSES).map(([k, v]) => <button name="status" value={attrValue(k)} className={`btn btn-sm ${order.status === k ? 'is-current' : 'btn-ghost'} st-${attrValue(k)}`} disabled={!!(order.status === k)}><Val v={v} /></button>))}{' '}{(order.status !== 'returned' ? <p className="small return-damaged">{ui.check('damaged', false, '"ফেরত এসেছে" চাপলে: মাল নষ্ট/ভাঙা অবস্থায় ফেরত এসেছে — বিক্রির স্টকে না দিয়ে আলাদা "নষ্ট স্টক"-এ রাখুন')}</p> : null)}</form><p className="muted small">বাতিল বা ফেরত দিলে পণ্যগুলো আবার স্টকে যোগ হবে (নষ্ট টিক দিলে নষ্ট স্টকে)। ক্যাশ অন ডেলিভারি অর্ডার "ডেলিভারি সম্পন্ন" করলে পেমেন্ট পেইড হয়ে যাবে।</p>{(order.status === 'returned' ? <p className="small">{(order.returned_to === 'damaged' ? <>↩️ ফেরত আসা মাল{' '}<b>নষ্ট স্টকে</b>{' '}রাখা হয়েছে।</> : "↩️ ফেরত আসা মাল বিক্রির স্টকে ফেরত গেছে।")}</p> : null)}</section> : null)}{(packing.length ? <section className="panel"><h2>📦 প্যাকিং</h2><table className="table compact"><tbody>{jsxList(packing.map((r) => <tr className={r.state === 'reused' ? 'row-off' : ''}><td><Val v={r.name} />{' '}× {bn(Number(r.qty))}{(r.state === 'reused' ? <>{' '}<span className="pill small">♻️ আবার ব্যবহার</span></> : null)}</td><td className="num">{money(r.cost)}</td></tr>))}</tbody></table>{(O.RELEASED.has(order.status) && packing.some((r) => r.state === 'used') ? <form method="post" action={`/admin/orders/${attrValue(id)}/packing-reused`} data-confirm="ফেরত আসা পার্সেলের প্যাকিং (বক্স ইত্যাদি) ভালো আছে? খরচটা এই অর্ডার থেকে বাদ যাবে, আর দোকানের বক্স স্টকে ফিরবে।"><button className="btn btn-sm btn-ghost">♻️ প্যাকিং আবার ব্যবহারযোগ্য</button></form> : null)}<p className="small muted"><a href="/admin/accounts/packing">প্যাকিং খরচ →</a></p></section> : null)}<section className="panel"><h2>কুরিয়ার</h2>{(clash.length ? <p className="note warn">⚠️ Check the address: it mentions{' '}<b><Val v={clash.join(', ')} /></b>, but the chosen area is{' '}<b><Val v={O.areaLabel(order)} /></b>. Confirm with the customer and fix the thana/district before booking — a wrong area sends the parcel to the wrong hub.</p> : null)}{(order.consignment_id ? <><p><Val v={courier.label(order.courier)} />{' '}·{' '}{(courier.PROVIDERS[order.courier || ''] ? "ID" : "ট্র্যাকিং নম্বর")}:{' '}<b><Val v={order.consignment_id} /></b>{(order.tracking_code && order.tracking_code !== order.consignment_id ? <>{' '}· ট্র্যাকিং:{' '}<b><Val v={order.tracking_code} /></b></> : null)}</p><p>কুরিয়ারের স্ট্যাটাস:{' '}<b><Val v={order.courier_status || '—'} /></b>{' '}<span className="muted small">({fmtDate(order.courier_sent_at)}{' '}এ পাঠানো)</span></p><div className="row-actions">{(ctx.can('courier') ? <form method="post" action={`/admin/orders/${attrValue(id)}/courier/sync`}><button className="btn btn-sm btn-ghost">🔄 স্ট্যাটাস আপডেট আনুন</button></form> : null)}{' '}{(trackUrl ? <a className="btn btn-sm btn-ghost" href={attrValue(trackUrl)} target="_blank" rel="noopener">ট্র্যাক করুন ↗</a> : null)}</div>{(journey.length ? <><h3 className="small">Parcel journey</h3><ul className="small timeline">{jsxList(journey.map((j) => <li><Val v={j.raw.replace(/[_-]+/g, ' ')} /><br /><span className="muted">{fmtDate(j.at)}</span></li>))}</ul></> : null)}</> : (ctx.can('courier') ? (couriers.length ? <><form method="post" action={`/admin/orders/${attrValue(id)}/courier`} className="form courier-form" data-courier-form="" data-district={attrValue(order.district)}><div className="field-row">{ui.field('কুরিয়ার', ui.select('courier', couriers.map((c) => [c, courier.PROVIDERS[c].label]), ctx.settings.courier_default || couriers[0], { 'data-courier-pick': true }))}{' '}{ui.field('ওজন (কেজি)', ui.input('weight', String(Math.max(0.5, Math.ceil((Number(order.weight_g) || 0) / 100) / 10)), { type: 'number', step: '0.1', min: '0.1' }), Number(order.weight_g) > 0 ? `Products ${Number(order.weight_g) >= 1000 ? `${Math.round(Number(order.weight_g) / 100) / 10} kg` : `${Number(order.weight_g)} g`} + packing` : 'Product weights not filled in')}{' '}{ui.field('COD (টাকা তুলবে)', ui.input('cod_show', due, { disabled: true }))}</div><div className="field-row" data-courier-extra="pathao" hidden>{ui.field('শহর (ঐচ্ছিক)', <select name="city_id" data-pathao="cities"><option value="">অটো (ঠিকানা থেকে)</option></select>)}{' '}{ui.field('জোন (ঐচ্ছিক)', <select name="zone_id" data-pathao="zones"><option value="">অটো</option></select>)}</div><div className="field-row" data-courier-extra="redx" hidden>{ui.field('RedX ডেলিভারি এরিয়া', <><select name="area_id" data-redx-area=""><option value="">লোড হচ্ছে…</option></select><input type="hidden" name="area_name" data-redx-area-name="" /></>)}</div>{ui.field('কুরিয়ারের জন্য নোট', ui.input('note', order.note || '', { maxlength: 250 }))}{' '}<button className="btn btn-amber">🛵 কুরিয়ারে পাঠান</button></form></> : <p className="muted">কোনো কুরিয়ার API সেটআপ করা নেই।{' '}{(ctx.can('settings') ? <a href="/admin/integrations/courier">এখনই সেটআপ করুন</a> : "মালিককে সেটআপ করতে বলুন।")}</p>) : <p className="muted">এখনো কুরিয়ারে পাঠানো হয়নি।</p>))}{' '}{(ctx.can('courier') && !courier.PROVIDERS[order.courier || ''] && !O.RELEASED.has(order.status) ? <details className="mt"><summary className="link-btn">📝{' '}{(order.consignment_id ? "কুরিয়ার / ট্র্যাকিং নম্বর বদলান" : "অন্য কুরিয়ারে পাঠিয়েছি (হাতে লিখুন)")}</summary><form method="post" action={`/admin/orders/${attrValue(id)}/manual-courier`} className="form"><div className="field-row">{ui.field('কুরিয়ার', ui.select('courier', Object.entries(courier.MANUAL), courier.MANUAL[order.courier || ''] ? order.courier : 'sundarban'))}{' '}{ui.field('ট্র্যাকিং / বুকিং নম্বর', ui.input('tracking', order.consignment_id || '', { maxlength: 80, required: true }))}</div>{ui.check('ship', !order.consignment_id && ['pending', 'confirmed', 'processing', 'hold'].includes(order.status), 'অর্ডারের অবস্থা "কুরিয়ারে দেওয়া হয়েছে" করুন')}{' '}<button className="btn btn-sm">সেভ করুন</button><p className="small muted">কাস্টমার "অর্ডার ট্র্যাক" পেজে কুরিয়ারের নাম আর এই নম্বর দেখতে পাবেন।</p></form></details> : null)}</section><section className="panel"><h2>ইতিহাস</h2><ul className="timeline">{jsxList(history.map((h) => <li><b><Val v={h.staff_name || 'সিস্টেম'} /></b>{' '}·{' '}<Val v={actionLabel(h)} /><br /><span className="small muted">{fmtDate(h.created_at)}</span></li>))}<li><b>{(order.source === 'admin' ? <Val v={order.created_by_name || 'স্টাফ'} /> : "কাস্টমার")}</b>{' '}· অর্ডার করেছেন ({(order.source === 'admin' ? "ম্যানুয়াল" : "ওয়েবসাইট")}){otpPill(order.phone_check, true)}<br /><span className="small muted">{fmtDate(order.created_at)}{(order.ip ? ` · IP ${order.ip}` : null)}</span></li></ul></section></div><div><section className="panel"><h2>কাস্টমার</h2><p className="big-name" translate="no"><Val v={order.customer_name} /></p><p><a href={`tel:${attrValue(order.phone)}`}>📞{' '}<Val v={order.phone} /></a>{' '}·{' '}<a href={`https://wa.me/${attrValue(wa)}`} target="_blank" rel="noopener">WhatsApp</a>{(reviewAsk ? <>{' '}·{' '}{(reviewed ? <span className="small good">⭐ Reviewed ({bn(reviewed)})</span> : <a href={attrValue(reviewAsk)} target="_blank" rel="noopener" title="Opens WhatsApp with a ready message and the one-tap review link — just press Send">⭐ Ask for review</a>)}</> : null)}{(order.email ? <>{' '}·{' '}<Val v={order.email} /></> : null)}</p><p translate="no"><Val v={order.address} /><br /><span className="muted"><Val v={O.areaLabel(order)} /></span></p>{(order.geo_lat && order.geo_lng ? <p className="small">📍{' '}<a href={`https://www.google.com/maps?q=${attrValue(order.geo_lat)},${attrValue(order.geo_lng)}`} target="_blank" rel="noopener">কাস্টমারের দেওয়া লোকেশন মানচিত্রে দেখুন</a>{(order.geo_acc ? <span className="muted">{' '}(±{ui.bn(order.geo_acc)} মিটার)</span> : null)}</p> : null)}{(order.note ? <p className="note">📝{' '}<span translate="no"><Val v={order.note} /></span></p> : null)}{' '}{(customer && ctx.can('customers') ? <p><a href={`/admin/customers/${attrValue(customer.id)}`}>কাস্টমারের সব অর্ডার →</a></p> : null)}<div className={`risk risk-${attrValue(risk.level)}`}><b><Val v={risk.label} /></b>{' '}<span>আগের অর্ডার:{' '}{bn(prev.orders)}টি · ডেলিভারি{' '}{bn(prev.delivered)}{' '}· বাতিল/ফেরত{' '}{bn(prev.failed)}{(risk.ratio !== null ? ` · সফলতা ${bn(risk.ratio)}%` : null)}</span>{' '}{(stats!.last_day > 1 ? <span>⚠️ গত ২৪ ঘণ্টায় এই নম্বর থেকে{' '}{bn(stats!.last_day)}টি অর্ডার</span> : null)}</div><button className="btn btn-sm btn-ghost" type="button" data-fraud-check={attrValue(order.phone)}>🛡️ কুরিয়ার রেকর্ড / ফ্রড চেক</button><div className="small fraud-out" data-fraud-out=""></div>{(ctx.can('customers') ? (blocked ? null : <details className="mt"><summary className="link-btn danger">⛔ এই কাস্টমারকে ব্লক করুন</summary><form method="post" action={`/admin/orders/${attrValue(id)}/block`} className="form">{ui.field('কারণ', ui.input('reason', 'ফেক অর্ডার / পণ্য নেয়নি', { maxlength: 300 }))}{' '}{ui.check('block_ip', false, `IP ঠিকানাও ব্লক করুন (${order.ip || 'নেই'})`)}{' '}<button className="btn btn-sm btn-danger">ব্লক করুন</button></form></details>) : null)}</section><section className="panel"><h2>পেমেন্ট</h2><p><Val v={O.PAYMENT_METHODS[order.payment] || order.payment} />{' '}·{' '}{payPill(order.payment_status)}</p>{(order.transaction_id ? <p>TrxID:{' '}<b className="mono"><Val v={order.transaction_id} /></b>{(order.payment_number ? <>{' '}· নম্বর:{' '}<Val v={order.payment_number} /></> : null)}</p> : null)}{' '}{(O.RELEASED.has(order.status) && Number(order.paid_amount) > 0 ? <p className="note warn">⚠️ অর্ডারটা{' '}{(order.status === 'returned' ? "ফেরত এসেছে" : "বাতিল হয়েছে")}, কিন্তু কাস্টমারের দেওয়া{' '}<b>{money(order.paid_amount)}</b>{' '}এখনো ফেরত দেওয়া হয়নি। টাকা পাঠানোর পর নিচের "↩️ টাকা ফেরত দিন" চেপে রেকর্ড করুন।</p> : null)}{' '}{(order.payment.startsWith('manual_') && order.payment_status !== 'paid' ? <p className="note">কাস্টমার Send Money করেছেন বলে জানিয়েছেন। আপনার{' '}<Val v={order.payment.replace('manual_', '')} />{' '}অ্যাপে TrxID মিলিয়ে দেখে তারপর "টাকা পেয়েছি" চাপুন।</p> : null)}{' '}{(gatewayPays.length || txs.length || refunds.length ? <><h3 className="small">পেমেন্টের ইতিহাস</h3><ul className="small timeline">{jsxList(gatewayPays.map((p) => <li>💳{' '}<Val v={O.PAYMENT_METHODS[p.method] || p.method} />{' '}·{' '}{money(p.amount)}{' '}·{' '}{(p.status === 'success' || p.status === 'completed' ? "✅ সফল" : <Val v={p.status} />)}{(p.trx_id ? <>{' '}· TrxID{' '}<span className="mono"><Val v={p.trx_id} /></span></> : null)}<br /><span className="muted">{fmtDate(p.created_at)}</span></li>))}{' '}{jsxList(txs.map((t) => <li>{(t.type === 'expense' ? "↩️" : "💵")}{' '}{money(t.amount)}{' '}{(t.type === 'expense' ? "←" : "→")}{' '}<Val v={t.account_name || '—'} />{' '}{(t.note ? `(${t.note})` : null)}<br /><span className="muted">{fmtDate(t.created_at)}</span></li>))}{' '}{jsxList(refunds.map((r) => <li className="warn">↩️ রিফান্ড{' '}{money(r.amount)}{(r.method ? ` · ${O.PAYMENT_METHODS[r.method] || r.method}` : null)}{(r.reference ? <>{' '}·{' '}<span className="mono"><Val v={r.reference} /></span></> : null)}{(r.note ? ` · ${r.note}` : null)}<br /><span className="muted">{fmtDate(r.created_at)}{' '}·{' '}<Val v={r.staff_name || ''} /></span></li>))}</ul></> : null)}{' '}{(order.refund_amount > 0 ? <p className="small warn">মোট ফেরত দেওয়া হয়েছে:{' '}<b>{money(order.refund_amount)}</b></p> : null)}{' '}{(ctx.can('orders_edit') && due > 0 ? <details open={!!(order.payment.startsWith('manual_'))}><summary className="link-btn">💵 টাকা পেয়েছি (পেমেন্ট রেকর্ড করুন)</summary><form method="post" action={`/admin/orders/${attrValue(id)}/payment`} className="form"><div className="field-row">{ui.field('টাকা', ui.input('amount', due, { type: 'number', min: 1, required: true }))}{' '}{ui.field('মাধ্যম', ui.select('method', Object.entries(O.PAYMENT_METHODS), order.payment))}</div>{ui.field('TrxID / রেফারেন্স', ui.input('trx', order.transaction_id || '', { maxlength: 80 }))}{' '}{(accounts.length ? ui.field('কোন অ্যাকাউন্টে জমা হলো (হিসাবে যোগ হবে)', ui.select('account_id', [['', 'হিসাবে যোগ করবেন না'], ...accounts.filter((a) => a.active).map((a) => [a.id, a.name])], '')) : null)}{' '}<button className="btn btn-sm">সেভ করুন</button></form></details> : null)}{' '}{(ctx.can('orders_edit') && Number(order.paid_amount) > 0 ? <details className="mt"><summary className="link-btn danger">↩️ টাকা ফেরত দিন (রিফান্ড)</summary><form method="post" action={`/admin/orders/${attrValue(id)}/refund`} className="form" data-confirm="টাকা ফেরত দেওয়া রেকর্ড করবেন?"><div className="field-row">{ui.field('কত টাকা ফেরত', ui.input('amount', order.paid_amount, { type: 'number', min: 0.01, step: '0.01', max: order.paid_amount, required: true }), `পরিশোধ হয়েছে ${money(order.paid_amount)}`)}{' '}{ui.field('কীভাবে ফেরত দিলেন', ui.select('method', [['manual_bkash', 'বিকাশ'], ['manual_nagad', 'নগদ'], ['manual_rocket', 'রকেট'], ['cash', 'নগদ টাকা'], ['bank', 'ব্যাংক'], ['ssl', 'কার্ড (SSLCommerz)']], 'manual_bkash'))}</div>{ui.field('রেফারেন্স / TrxID (ঐচ্ছিক)', ui.input('reference', '', { maxlength: 80 }))}{' '}{ui.field('কারণ', ui.input('note', order.status === 'returned' ? 'পণ্য ফেরত' : '', { maxlength: 200, placeholder: 'যেমন: পণ্য ফেরত, স্টকে ছিল না' }))}{' '}{(accounts.length ? ui.field('কোন অ্যাকাউন্ট থেকে গেল (হিসাবে খরচ হিসেবে যোগ হবে)', ui.select('account_id', [['', 'হিসাবে যোগ করবেন না'], ...accounts.filter((a) => a.active).map((a) => [a.id, a.name])], '')) : null)}{' '}<button className="btn btn-sm btn-danger">রিফান্ড রেকর্ড করুন</button><p className="small muted">এটা শুধু হিসাব রাখে — টাকা আসলে আপনাকে বিকাশ/ব্যাংক থেকে পাঠাতে হবে। (অনলাইন পেমেন্টের রিফান্ড বিকাশ/SSLCommerz মার্চেন্ট প্যানেল থেকে করুন।)</p></form></details> : null)}</section>{(ctx.can('orders_edit') && !onlyMine(ctx) ? <section className="panel"><h2>👥 Assign &amp; label</h2><form method="post" action={`/admin/orders/${attrValue(id)}/note`} className="form"><input type="hidden" name="form" defaultValue="assign" /><div className="field-row">{ui.field('Staff', ui.select('assigned_to', [['', '— Nobody —'], ...staffList.map((x) => [String(x.id), x.name])], order.assigned_to ? String(order.assigned_to) : ''))}{' '}{ui.field('Label', ui.input('label', order.label || '', { maxlength: 30, list: 'order-labels', placeholder: 'e.g. Call again, Wholesale' }), 'Your own mark, shown in the order list. Empty = none.')}</div><datalist id="order-labels">{jsxList(labelList.map((x) => <option value={attrValue(x)}></option>))}</datalist><button className="btn btn-sm">Save</button></form></section> : null)}<section className="panel"><h2>ভেতরের নোট (শুধু স্টাফ দেখবে)</h2><form method="post" action={`/admin/orders/${attrValue(id)}/note`} className="form">{ui.textarea('admin_note', order.admin_note, { rows: 3, maxlength: 1000, placeholder: 'যেমন: কাস্টমার বিকেলে কল ধরতে বলেছেন' })}{' '}{(ctx.can('orders_edit') ? <button className="btn btn-sm btn-ghost">নোট সেভ</button> : null)}</form></section></div></div></>;
  return ctx.page(`অর্ডার ${order.code}`, body, 'orders');
}

const ACTIONS: Record<string, string> = {
  courier_step: 'Courier update', order_dates: 'Dates corrected',
  order_status: 'অবস্থা বদলেছেন', order_edit: 'অর্ডার এডিট করেছেন', courier_send: 'কুরিয়ারে পাঠিয়েছেন', courier_sync: 'কুরিয়ার স্ট্যাটাস এনেছেন',
  order_payment: 'পেমেন্ট রেকর্ড করেছেন', order_refund: 'টাকা ফেরত দিয়েছেন', order_note: 'নোট লিখেছেন', order_create: 'অর্ডার তৈরি করেছেন', block: 'ব্লক করেছেন', courier_auto: 'অটো কুরিয়ার',
};
function actionLabel(h: { action?: string; detail?: string | null }) {
  let d = h.detail || '';
  if (h.action === 'order_status') d = d.replace(/(\w+) → (\w+)/, (_: string, a: string, b: string) => `${O.STATUSES[a] || a} → ${O.STATUSES[b] || b}`);
  return `${ACTIONS[h.action || ''] || h.action}${d ? ': ' + d : ''}`;
}

// ---------------------------------------------------------------- actions
async function autoSend(ctx: AdminCtx, id?: Id) {
  const s = ctx.settings;
  if (s.courier_auto_send !== '1' || !s.courier_default || !courier.configured(s, s.courier_default)) return;
  const o = await O.getOrder({ id });
  if (!o || o.consignment_id || o.status !== 'confirmed') return;
  // the address names another thana/district → a person checks it first (wrong hub = days lost)
  const clash = O.addressConflict(o);
  if (clash.length) { await ctx.log('courier_auto', 'order', id, `Not booked automatically: the address mentions ${clash.join(', ')} — check the thana/district`); return; }
  const r = await sendToCourier(ctx, id, s.courier_default, {}, true);
  if (!r.ok) await ctx.log('courier_auto', 'order', id, 'পাঠানো যায়নি: ' + r.message);
}

async function sendToCourier(ctx: AdminCtx, id: Id, name: string, extra: courier.ParcelExtra & { handover?: boolean } = {}, auto = false) {
  const order = await O.getOrder({ id });
  if (!order) return { ok: false, message: 'অর্ডার পাওয়া যায়নি।' };
  if (O.RELEASED.has(order.status) || order.status === 'delivered') return { ok: false, message: `${order.code}: এই অবস্থার অর্ডার কুরিয়ারে পাঠানো যায় না।` };
  const r = await courier.send(order, name, ctx.settings, { ...extra, areaText: O.courierArea(order) });
  if (!r.ok) return { ok: false, message: `${order.code}: ${r.message}` };
  await O.setCourierInfo(id as number, { courier: name, consignment_id: r.consignment_id, tracking_code: r.tracking_code, status: r.status });
  await ctx.log(auto ? 'courier_auto' : 'courier_send', 'order', id, `${name} · ${r.consignment_id}`);
  // When does the parcel count as "given to the courier" (goods leave the shelf)?
  //  • 'handover' (default): only when it is scanned on কুরিয়ারে হ্যান্ডওভার — booking just marks it "প্যাকিং চলছে"
  //  • 'booking': as soon as the courier booking is made (the old way)
  const shipNow = ctx.settings.courier_ship_on === 'booking' || extra.handover;
  if (['pending', 'confirmed', 'processing', 'hold'].includes(order.status)) {
    const to = shipNow ? 'shipped' : (['pending', 'confirmed'].includes(order.status) ? 'processing' : null);
    if (to) {
      try {
        const s = await O.setStatus(id as number, to, ctx.user.id);
        if (s.changed) await ctx.log('order_status', 'order', id, `${s.prev} → ${to}`);
      } catch (_) { /* keep going */ }
    }
  }
  return { ok: true, consignment_id: r.consignment_id };
}

async function setStatusAction(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  const b = await ctx.body<'status'>();
  try {
    const r = await O.setStatus(id, b.status ?? '', ctx.user.id, { damaged: b.status === 'returned' && !!b.damaged });
    if (r.changed) await ctx.log('order_status', 'order', id, `${r.prev} → ${b.status}${r.returnedTo === 'damaged' ? ' (মাল নষ্ট স্টকে)' : ''}`);
    if (b.status === 'confirmed') await autoSend(ctx, id);
  } catch (e) {
    return ctx.fail(`/admin/orders/${id}`, (e as Error).message);
  }
  return ctx.back(`/admin/orders/${id}`, 'status');
}
async function courierAction(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  const b = await ctx.body<'courier' | 'note' | 'area_name'>();
  const r = await sendToCourier(ctx, id, b.courier ?? '', { weight: b.weight, note: b.note, city_id: b.city_id, zone_id: b.zone_id, area_id: b.area_id, area_name: b.area_name });
  return r.ok ? ctx.back(`/admin/orders/${id}`, 'sent') : ctx.fail(`/admin/orders/${id}`, r.message as string);
}
async function syncOne(ctx: AdminCtx, order: O.Order) {
  const r = await courier.status(order, ctx.settings);
  if (!r.ok) return r;
  await O.setCourierStatus(order.id, r.status);
  const mapped = courier.mapStatus(order.courier || '', r.status);
  if (mapped && mapped !== order.status) {
    try {
      const s = await O.setStatus(order.id, mapped, ctx.user ? ctx.user.id : null);
      if (s.changed) await db.logActivity(ctx.user ? ctx.user.id : null, 'order_status', 'order', order.id, `${s.prev} → ${mapped}`);
    } catch (_) { /* ignore */ }
  }
  return r;
}
async function syncAction(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  const order = await O.getOrder({ id });
  if (!order) return ctx.back('/admin/orders');
  const r = await syncOne(ctx, order);
  if (r.ok) await ctx.log('courier_sync', 'order', id, r.status);
  return r.ok ? ctx.back(`/admin/orders/${id}`, 'synced') : ctx.fail(`/admin/orders/${id}`, r.message);
}
async function syncAll(ctx: AdminCtx) {
  const rows = await db.q<Pick<OrdersRow, 'id'>>(`SELECT id FROM orders WHERE status='shipped' AND courier<>'' AND consignment_id<>'' ORDER BY courier_sent_at LIMIT 60`);
  for (const r of rows) {
    const o = await O.getOrder({ id: r.id });
    if (!o) continue; // (deleted meanwhile)
    await syncOne(ctx, o);
  }
  return ctx.redirect(`/admin/orders?status=shipped&msg=synced`);
}
async function paymentAction(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  const b = await ctx.body<'method'>();
  const order = await O.getOrder({ id });
  if (!order) return ctx.back('/admin/orders');
  const amount = amt(b.amount);
  if (!amount) return ctx.fail(`/admin/orders/${id}`, 'টাকার পরিমাণ দিন।');
  await O.markPaid(id, { amount: (order.paid_amount || 0) + amount, trxId: str(b.trx, 80), method: ifKey(O.PAYMENT_METHODS, b.method, null) });
  if (int(b.account_id) && ctx.can('accounting')) {
    await finance.addTransaction({ type: 'income', category: 'অর্ডার পেমেন্ট', amount, account_id: b.account_id, order_id: id, note: `${order.code} ${str(b.trx, 80)}` }, ctx.user.id);
  }
  await ctx.log('order_payment', 'order', id, `৳${amount} ${str(b.trx, 80)}`);
  return ctx.back(`/admin/orders/${id}`, 'paid');
}
async function manualCourierAction(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  const b = await ctx.body<'courier'>();
  const order = await O.getOrder({ id });
  if (!order) return ctx.back('/admin/orders');
  const name = ifKey(courier.MANUAL, b.courier, 'other');
  const tracking = str(b.tracking, 80);
  if (!tracking) return ctx.fail(`/admin/orders/${id}`, 'ট্র্যাকিং / বুকিং নম্বর লিখুন।');
  if (courier.PROVIDERS[order.courier || ''] && order.consignment_id) return ctx.fail(`/admin/orders/${id}`, 'এই অর্ডার আগেই API দিয়ে কুরিয়ারে পাঠানো হয়েছে।');
  await O.setCourierInfo(id as number, { courier: name, consignment_id: tracking, tracking_code: tracking, status: '' });
  await ctx.log('courier_send', 'order', id, `${courier.label(name)} · ${tracking} (হাতে লেখা)`);
  if (b.ship && ['pending', 'confirmed', 'processing', 'hold'].includes(order.status)) {
    try {
      const r = await O.setStatus(id, 'shipped', ctx.user.id);
      if (r.changed) await ctx.log('order_status', 'order', id, `${r.prev} → shipped`);
    } catch (e) { return ctx.fail(`/admin/orders/${id}`, (e as Error).message); }
  }
  return ctx.back(`/admin/orders/${id}`, 'saved');
}
async function refundAction(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  const b = await ctx.body();
  const order = await O.getOrder({ id });
  if (!order) return ctx.back('/admin/orders');
  const amount = amt(b.amount);
  if (!(amount > 0) || amount > Number(order.paid_amount) + 0.001) return ctx.fail(`/admin/orders/${id}`, `ফেরতের পরিমাণ ৳০ থেকে ${money(order.paid_amount)} এর মধ্যে দিন।`);
  const method = str(b.method, 30);
  await db.tx(async (t) => {
    await t.query('INSERT INTO refunds(order_id, amount, method, reference, note, staff_id) VALUES($1,$2,$3,$4,$5,$6)',
      [id, amount, method, str(b.reference, 80), str(b.note, 200), ctx.user.id]);
    await t.query(`UPDATE orders SET paid_amount = greatest(0, paid_amount - $1), refund_amount = refund_amount + $1, refunded_at = now(),
      payment_status = CASE WHEN paid_amount - $1 <= 0.001 THEN 'refunded' ELSE 'partial' END, updated_at=now() WHERE id=$2`, [amount, id]);
  });
  if (int(b.account_id) && ctx.can('accounting')) {
    await finance.addTransaction({ type: 'expense', category: 'রিফান্ড', amount, account_id: b.account_id, order_id: id, note: `${order.code} রিফান্ড ${str(b.reference, 80)}` }, ctx.user.id);
  }
  await ctx.log('order_refund', 'order', id, `৳${amount} ফেরত${b.note ? ` — ${str(b.note, 100)}` : ''}`);
  return ctx.back(`/admin/orders/${id}`, 'saved');
}
async function noteAction(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  const b = await ctx.body();
  // 👥 the "Assign & label" box sends here too (form=assign)
  if (b.form === 'assign') {
    const staffId = int(b.assigned_to);
    const who = staffId ? await db.one<{ id: number; name: string }>('SELECT id, name FROM staff WHERE id=$1 AND active', [staffId]) : null;
    const label = str(b.label, 30).replace(/\s+/g, ' ').trim();
    await db.q('UPDATE orders SET assigned_to=$1, label=$2, updated_at=now() WHERE id=$3', [who ? who.id : null, label, id]);
    await ctx.log('order_note', 'order', id, `Assigned to: ${who ? who.name : 'nobody'} · label: ${label || '—'}`);
    return ctx.back(`/admin/orders/${id}`, 'saved');
  }
  await db.q('UPDATE orders SET admin_note=$1, updated_at=now() WHERE id=$2', [str(b.admin_note, 1000), id]);
  await ctx.log('order_note', 'order', id, str(b.admin_note, 120));
  return ctx.back(`/admin/orders/${id}`, 'saved');
}
async function blockAction(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  const b = await ctx.body();
  const order = await O.getOrder({ id });
  if (!order) return ctx.back('/admin/orders');
  await customers.block('phone', order.phone, b.reason || '', ctx.user.id);
  if (b.block_ip && order.ip) await customers.block('ip', order.ip, b.reason || '', ctx.user.id);
  await ctx.log('block', 'order', id, `${order.phone} ${str(b.reason, 100)}`);
  return ctx.back(`/admin/orders/${id}`, 'blocked');
}

// 🏷️ ইনভয়েস (on the parcel) and 📋 চেকলিস্ট (inside the box), one or many orders
async function printDocs(ctx: AdminCtx, kind: string) {
  const ids = String(ctx.query.get('ids') || '').split(',').map((x) => int(x)).filter(Boolean).slice(0, 200);
  const list: O.Order[] = [];
  for (const id of ids) { const o = await O.getOrder({ id }); if (o) list.push(o); }
  if (!list.length) return ctx.redirect('/admin/orders');
  await ctx.log(kind === 'invoice' ? 'print_invoice' : 'print_checklist', 'order', list.length === 1 ? list[0].id : null, `${kind === 'invoice' ? 'ইনভয়েস' : 'চেকলিস্ট'} প্রিন্ট (${list.length}টি)`);
  return ctx.send(200, kind === 'invoice' ? invoicePage(list, ctx.settings) : checklistPage(list, ctx.settings));
}
const invoices = (ctx: AdminCtx) => printDocs(ctx, 'invoice');
const checklists = (ctx: AdminCtx) => printDocs(ctx, 'checklist');

// ---------------------------------------------------------------- create / edit form
/** What the order form shows: a saved order, a new one's starting values, or what was just sent (with an error). */
/** one line on the order form */
type FormLine = { product_id: number | null; name: string; sku: string | null; price: number; qty: number; kind?: string; note?: string };
type OrderDraft = Record<string, unknown> & { id?: Id | null; items?: FormLine[]; district?: string | null; thana?: string | null };
type OrderFormProps = { order?: OrderDraft | null; settings: Settings; error?: string | null; action: string; title: string; isNew?: boolean; dates?: ReturnType<typeof datesBox> | null };
function orderForm({ order, settings, error, action, title, isNew, dates }: OrderFormProps) {
  const o: OrderDraft = order || { items: [], district: 'Dhaka', thana: '', payment: 'cod', payment_status: 'unpaid', status: 'confirmed' };
  return <><p className="crumbs"><a href={isNew ? '/admin/orders' : `/admin/orders/${o.id}`}>← ফিরে যান</a></p><h1><Val v={title} /></h1>{(error ? <p className="flash flash-error"><Val v={error} /></p> : null)}<form method="post" action={attrValue(action)} className="form" data-order-form="" data-dhaka={attrValue(settings.delivery_dhaka)} data-outside={attrValue(settings.delivery_outside)} data-free-min={attrValue(settings.free_delivery_min)} data-city={attrValue(JSON.stringify(O.dhakaCityAreas(settings)))} data-zones={attrValue(JSON.stringify(O.customZones(settings)))}><div className="order-form-stack"><section className="panel"><h2>পণ্য</h2><div className="item-picker"><input type="search" placeholder="পণ্যের নাম বা SKU লিখে খুঁজুন…" data-product-search="" autoComplete="off" /><ul className="picker-results" data-product-results="" hidden></ul></div><table className="table item-rows"><thead><tr><th>পণ্য</th><th className="num">দাম (৳)</th><th className="num">পরিমাণ</th><th className="num">মোট</th><th></th></tr></thead><tbody data-item-rows="">{jsxList((o.items || []).map((it) => <tr data-row=""><td><Val v={it.name} />{(it.sku ? <><br /><span className="small muted"><Val v={it.sku} /></span></> : null)}{(it.note ? <><br /><span className="small item-note"><Val v={it.note} /></span></> : null)}<input type="hidden" name="item_id[]" defaultValue={attrValue(it.product_id)} />{' '}<input type="hidden" name="item_kind[]" defaultValue={it.kind === 'gift' ? 'gift' : ''} /><input type="hidden" name="item_note[]" defaultValue={attrValue(it.kind === 'gift' ? it.note || '' : '')} /></td><td className="num"><input type="number" name="item_price[]" defaultValue={attrValue(it.price)} min="0" step="0.01" className="w-num" data-price="" /></td><td className="num"><input type="number" name="item_qty[]" defaultValue={attrValue(it.qty)} min="1" className="w-num" data-qty="" /></td><td className="num" data-line-total="">{money(it.price * it.qty)}</td><td><button type="button" className="link-btn danger" data-remove-row="" aria-label="সরান">✕</button></td></tr>))}</tbody></table><p className="muted small" data-no-items="" hidden={!!(o.items && o.items.length)}>উপরে খুঁজে পণ্য যোগ করুন।</p><div className="field-row">{ui.field('ডেলিভারি চার্জ (৳)', ui.input('delivery', o.delivery ?? settings.delivery_dhaka, { type: 'number', min: 0, 'data-delivery': true }), 'এলাকা বাছলে নিজে থেকে বসবে, চাইলে বদলাতে পারেন')}{' '}{ui.field('ছাড় (৳)', ui.input('discount', o.discount || 0, { type: 'number', min: 0, 'data-discount': true }))}</div><div className="order-total">মোট:{' '}<b data-grand="">{money(o.total || 0)}</b></div></section><section className="panel"><h2>কাস্টমার</h2>{ui.field('নাম', ui.input('customer_name', o.customer_name || '', { required: true, maxlength: 80 }))}{' '}{ui.field('মোবাইল নম্বর', ui.input('phone', o.phone || '', { required: true, inputmode: 'tel', maxlength: 20, placeholder: '01XXXXXXXXX' }))}{' '}{ui.field('ইমেইল (ঐচ্ছিক)', ui.input('email', o.email || '', { type: 'email', maxlength: 120 }))}<div className="field-row">{ui.field('জেলা', <select name="district" data-district="" data-value={o.district || 'Dhaka'}></select>)}{' '}{ui.field('থানা / এলাকা', <select name="thana" data-thana="" data-value={o.thana || ''}></select>)}</div>{ui.field('পূর্ণ ঠিকানা', ui.textarea('address', o.address || '', { rows: 2, required: true, maxlength: 400 }))}{' '}{ui.field('কাস্টমারের নোট', ui.input('note', o.note || '', { maxlength: 300 }))}<h2>পেমেন্ট</h2><div className="field-row">{ui.field('মাধ্যম', ui.select('payment', Object.entries(O.PAYMENT_METHODS), o.payment))}{' '}{ui.field('অবস্থা', ui.select('payment_status', Object.entries(O.PAYMENT_STATUSES), o.payment_status))}</div><div className="field-row">{ui.field('পরিশোধিত টাকা', ui.input('paid_amount', o.paid_amount || 0, { type: 'number', min: 0 }))}{' '}{ui.field('TrxID', ui.input('transaction_id', o.transaction_id || '', { maxlength: 80 }))}</div>{(isNew ? ui.field('অর্ডারের অবস্থা', ui.select('status', Object.entries(O.STATUSES).filter(([k]) => !O.RELEASED.has(k)), 'confirmed')) : null)}{' '}{ui.field('ভেতরের নোট', ui.textarea('admin_note', o.admin_note || '', { rows: 2, maxlength: 1000 }))}</section>{dates || null}</div><div className="form-actions sticky-actions"><button className="btn btn-lg">{(isNew ? "অর্ডার তৈরি করুন" : "পরিবর্তন সেভ করুন")}</button></div></form></>;
}

function itemsFromBody(b: Body) {
  const ids = list(b.item_id);
  const qtys = list(b.item_qty);
  const prices = list(b.item_price);
  const kinds = list(b.item_kind);
  const notes = list(b.item_note);
  // a gift line (from a "buy X get Y" offer) stays a separate gift line when the order is edited
  return ids.map((id, i) => ({ id: int(id), qty: int(qtys[i]), price: prices[i], kind: kinds[i] === 'gift' ? 'gift' : '', note: kinds[i] === 'gift' ? str(notes[i], 120) : '' }));
}

async function newOrder(ctx: AdminCtx) {
  if (ctx.method === 'POST') {
    const b = await ctx.body<'payment' | 'payment_status'>();
    const items = itemsFromBody(b);
    const phone = normalizePhone(b.phone);
    let error = null;
    if (!str(b.customer_name)) error = 'কাস্টমারের নাম দিন।';
    else if (!validPhone(phone)) error = 'সঠিক মোবাইল নম্বর দিন (01XXXXXXXXX)।';
    else if (str(b.address).length < 4) error = 'ঠিকানা দিন।';
    else if (!items.length) error = 'অন্তত একটি পণ্য যোগ করুন।';
    if (!error) {
      try {
        const r = await O.createOrder({
          items, name: str(b.customer_name, 80), phone, email: str(b.email, 120), address: str(b.address, 400),
          district: str(b.district, 60), thana: str(b.thana, 60), note: str(b.note, 300), payment: ifKey(O.PAYMENT_METHODS, b.payment, 'cod'),
          trxId: str(b.transaction_id, 80), source: 'admin', createdBy: ctx.user.id, delivery: b.delivery, discount: b.discount,
          status: b.status, adminNote: str(b.admin_note, 1000),
        }, ctx.settings);
        if (O.PAYMENT_STATUSES[b.payment_status ?? ''] && b.payment_status !== 'unpaid') {
          await O.markPaid(r.id, { amount: amt(b.paid_amount) || (b.payment_status === 'paid' ? r.total : 0), trxId: str(b.transaction_id, 80) });
        }
        await $services_drafts.markOrdered(phone, r.code);
        await ctx.log('order_create', 'order', r.id, r.code);
        $services_stockalert.check(ctx.settings, (r.lines || []).flatMap((l) => (l.components && l.components.length ? l.components.map((c) => c.product_id) : [l.product_id]))).catch(() => {});
        if (b.status === 'confirmed') await autoSend(ctx, r.id);
        return ctx.back(`/admin/orders/${r.id}`, 'added');
      } catch (e) {
        if (!(e instanceof O.OrderError)) throw e;
        error = e.message;
      }
    }
    const order = { ...b, phone: b.phone, items: await describeItems(items) };
    return ctx.page('নতুন অর্ডার', orderForm({ order, settings: ctx.settings, error, action: '/admin/orders/new', title: 'নতুন অর্ডার তৈরি', isNew: true }), 'order-new', { status: 400 });
  }
  // from "অসম্পূর্ণ অর্ডার": the shopper's details and cart already filled in
  const draft = ctx.query.get('draft') ? await $services_drafts.get(ctx.query.get('draft')) : null;
  if (draft) {
    const items = await describeItems((draft.items || []).map((i) => ({ id: int(i.id), qty: int(i.qty, 1) })));
    const order = { items, customer_name: draft.name, phone: draft.phone, address: draft.address, district: draft.district || 'Dhaka', thana: draft.thana,
      note: draft.note, payment: 'cod', payment_status: 'unpaid', status: 'confirmed', admin_note: 'অসম্পূর্ণ অর্ডার থেকে (কল করে নেওয়া)' };
    return ctx.page('নতুন অর্ডার', orderForm({ order, settings: ctx.settings, action: '/admin/orders/new', title: 'অসম্পূর্ণ অর্ডার থেকে নতুন অর্ডার', isNew: true }), 'order-new');
  }
  return ctx.page('নতুন অর্ডার', orderForm({ settings: ctx.settings, action: '/admin/orders/new', title: 'নতুন অর্ডার তৈরি (ফোন/ফেসবুক অর্ডার)', isNew: true }), 'order-new');
}
async function describeItems(items: { id: number; qty: number; price?: unknown; kind?: string; note?: string }[]) {
  const prods = await catalog.getProductsByIds(items.map((i) => i.id), { includeInactive: true });
  return items.map((i) => {
    const p = prods.find((x) => x.id === i.id);
    return p ? { product_id: p.id, name: p.name, sku: p.sku, price: i.price !== undefined && i.price !== '' ? amt(i.price) : p.price, qty: i.qty || 1,
      kind: i.kind || '', note: i.note || '' } : null;
  }).filter((x) => x !== null);
}

// 📅 owner only, manual orders only: the real dates of an order typed in later (owner, 2026-11-23)
function canDate(ctx: AdminCtx, order: { source?: unknown }) { return ctx.user.role === 'owner' && order.source === 'admin'; }
function datesBox(order: { status?: unknown; created_at?: unknown; courier_sent_at?: unknown; delivered_at?: unknown }) {
  const box = (name: string, label: string, v: unknown) => ui.field(label, <input type="datetime-local" name={name} defaultValue={O.dhakaLocal(v)} />);
  return <section className="panel"><h2>📅 Dates (owner only)</h2><div className="field-row">{box('date_created', 'Order date', order.created_at)}{' '}{box('date_courier', 'Handed to courier', order.courier_sent_at)}{' '}{(order.status === 'delivered' ? box('date_delivered', 'Delivered on', order.delivered_at) : null)}</div><p className="small muted">For orders entered later by hand. Website orders keep their real times.</p></section>;
}
async function editOrder(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  const order = await O.getOrder({ id });
  if (!order) return ctx.redirect('/admin/orders');
  const dates = canDate(ctx, order) ? datesBox(order) : null;
  if (ctx.method === 'POST') {
    const b = await ctx.body();
    const items = itemsFromBody(b);
    const phone = normalizePhone(b.phone);
    let error = !validPhone(phone) ? 'সঠিক মোবাইল নম্বর দিন।' : !items.length ? 'অন্তত একটি পণ্য রাখুন।' : null;
    if (!error) {
      try {
        if (dates) {
          const r = await O.setOrderDates(id, { created_at: b.date_created, courier_sent_at: b.date_courier, delivered_at: b.date_delivered });
          if (r.changed.length) await ctx.log('order_dates', 'order', id, r.changed.join(', '));
        }
        await O.updateOrder(id, { ...b, phone, items }, ctx.settings, ctx.user.id);
        await ctx.log('order_edit', 'order', id, 'বিস্তারিত/পণ্য বদল');
        return ctx.back(`/admin/orders/${id}`, 'saved');
      } catch (e) {
        if (!(e instanceof O.OrderError)) throw e;
        error = e.message;
      }
    }
    const merged = { ...order, ...b, id, items: await describeItems(items) };
    return ctx.page('অর্ডার এডিট', orderForm({ order: merged, settings: ctx.settings, error, action: `/admin/orders/${id}/edit`, title: `অর্ডার ${order.code} এডিট`, dates }), 'orders', { status: 400 });
  }
  return ctx.page('অর্ডার এডিট', orderForm({ order, settings: ctx.settings, action: `/admin/orders/${id}/edit`, title: `অর্ডার ${order.code} এডিট`, dates }), 'orders');
}

// ---------------------------------------------------------------- small JSON APIs
async function productSearch(ctx: AdminCtx) {
  const q = str(ctx.query.get('q'), 60);
  let rows = await catalog.listProducts({ q, includeInactive: ctx.query.get('all') === '1', limit: 12, sort: 'name', type: ctx.query.get('type') || undefined, items: !ctx.query.get('type') });
  // 🛒 the purchase form (owner, 2026-10-23): a product with colours / sizes is bought colour by colour — each one has
  // its own stock and buying price — so its colours / sizes are offered instead of the main product
  if (ctx.query.get('variants') === '1') {
    const out: typeof rows = [];
    for (const p of rows) {
      if (p.variant_count > 0) out.push(...(await catalog.listVariants(p.id)).map((v) => ({ ...v, image_id: v.image_id || p.image_id })));
      else out.push(p);
      if (out.length >= 40) break;
    }
    rows = out.slice(0, 40);
  }
  return ctx.json(200, { products: rows.map((p) => ({ id: p.id, name: p.name, sku: p.sku, price: p.price, cost: ctx.can('see_cost') ? p.cost_price : undefined, stock: p.stock, unit: p.unit, image: p.image_id ? `/media/${p.image_id}/t` : null, emoji: p.emoji, type: p.product_type })) });
}
async function courierList(ctx: AdminCtx, m: RouteMatch) {
  const name = m[1];
  if (name === 'pathao') {
    const r = await courier.pathaoList(ctx.settings, ctx.query.get('kind') || 'cities', ctx.query.get('parent'));
    return ctx.json(r.ok ? 200 : 502, r);
  }
  if (name === 'redx') {
    const r = await courier.redxAreas(ctx.settings, ctx.query.get('district') || '');
    return ctx.json(r.ok ? 200 : 502, r);
  }
  return ctx.json(404, { ok: false, rows: [] });
}
// 🛡️ shop's own record + Pathao + FraudBD (whatever is set up) → one answer (services/fraud.js)
async function fraudApi(ctx: AdminCtx) {
  const phone = normalizePhone(ctx.query.get('phone'));
  if (!validPhone(phone)) return ctx.json(400, { ok: false, message: 'ফোন নম্বর ঠিক নেই।' });
  try {
    return ctx.json(200, await $services_fraud.check(ctx.settings, phone, { fresh: ctx.query.get('fresh') === '1' }));
  } catch (e) {
    return ctx.json(502, { ok: false, message: (e as Error).message });
  }
}

// 🛵 the owner types what the courier really took for this parcel (empty = not known)
async function courierCharge(ctx: AdminCtx, m: RouteMatch) {
  const id = int(m[1]);
  const b = await ctx.body();
  await $charge.setManual(id, b.courier_charge);
  await ctx.log('order_edit', 'order', id, `Courier charge: ${str(b.courier_charge, 12) || 'cleared'}`);
  return ctx.back(`/admin/orders/${id}`, 'saved');
}

export const routes = [
    { method: 'POST', path: /^\/admin\/orders\/(\d+)\/courier-charge$/, perm: 'see_cost', handler: courierCharge },
    { method: 'GET', path: '/admin/orders', perm: 'orders', handler: listPage },
    { method: 'POST', path: '/admin/orders/bulk', perm: 'orders', handler: bulk },
    { method: 'POST', path: '/admin/orders/delete-setting', perm: 'orders', handler: deleteSetting },
    { method: 'POST', path: /^\/admin\/orders\/(\d+)\/delete$/, perm: 'orders', handler: deleteOne },
    { method: 'GET', path: '/admin/orders/export.csv', perm: 'reports', handler: exportCsv },
    { method: 'GET', path: '/admin/orders/export.xlsx', perm: 'reports', handler: (ctx: AdminCtx, m: RouteMatch) => exportCsv(ctx, m, true) },
    { method: 'GET', path: '/admin/orders/invoice', perm: 'orders', handler: invoices },
    { method: 'GET', path: '/admin/orders/checklist', perm: 'orders', handler: checklists },
    { method: 'POST', path: '/admin/orders/sync', perm: 'courier', handler: syncAll },
    { method: '*', path: '/admin/orders/new', perm: 'orders_edit', handler: newOrder },
    { method: 'GET', path: /^\/admin\/orders\/(\d+)$/, perm: 'orders', handler: detail },
    { method: '*', path: /^\/admin\/orders\/(\d+)\/edit$/, perm: 'orders_edit', handler: editOrder },
    { method: 'POST', path: /^\/admin\/orders\/(\d+)\/status$/, perm: 'orders_edit', handler: setStatusAction },
    { method: 'POST', path: /^\/admin\/orders\/(\d+)\/courier$/, perm: 'courier', handler: courierAction },
    { method: 'POST', path: /^\/admin\/orders\/(\d+)\/courier\/sync$/, perm: 'courier', handler: syncAction },
    { method: 'POST', path: /^\/admin\/orders\/(\d+)\/payment$/, perm: 'orders_edit', handler: paymentAction },
    { method: 'POST', path: /^\/admin\/orders\/(\d+)\/note$/, perm: 'orders_edit', handler: noteAction },
    { method: 'POST', path: /^\/admin\/orders\/(\d+)\/refund$/, perm: 'orders_edit', handler: refundAction },
    { method: 'POST', path: /^\/admin\/orders\/(\d+)\/manual-courier$/, perm: 'courier', handler: manualCourierAction },
    { method: 'POST', path: /^\/admin\/orders\/(\d+)\/block$/, perm: 'customers', handler: blockAction },
    { method: 'GET', path: '/admin/api/products/search', perm: (ctx: AdminCtx) => (ctx.can('products') ? 'products' : ctx.can('inventory') ? 'inventory' : 'orders_edit'), handler: productSearch },
    { method: 'GET', path: /^\/admin\/api\/courier\/(pathao|redx)$/, perm: 'courier', handler: courierList },
    { method: 'GET', path: '/admin/api/fraud', perm: 'orders', handler: fraudApi },
  ];
export { sendToCourier, syncOne, autoSend };
