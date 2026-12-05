import { Val, attrValue, jsxList } from '../react/html';
import { money, bn, dateRange, fmtDate } from '../util';
import * as finance from '../models/finance';
import * as orders from '../models/orders';
import * as ui from './ui';
import * as security from '../security';
import * as charts from './charts';
import * as $db from '../db';
import type { AdminCtx } from '../types';
import * as $health from '../services/health';
import * as swr from '../services/swr';

async function dashboard(ctx: AdminCtx) {
  const { from, to } = dateRange(ctx.query, 30);
  const seeCost = ctx.can('see_cost');
  const owner = ctx.user.role === 'owner';
  // 🩺 measured in the background while the rest loads (lib/services/health.ts keeps the last answer)
  const healthP = owner ? $health.measure(ctx.settings).catch(() => null) : Promise.resolve(null);
  const [d, series, recent, cmp, mailFail] = await Promise.all([
    // kept for a minute and worked out again in the background (lib/services/swr.ts) — the page opens at once
    swr.ready(`dash|${from}|${to}`, 60e3, () => finance.dashboard(from, to)),
    swr.ready(`dash-days|${from}|${to}`, 60e3, () => finance.dailySeries(from, to)),
    ctx.can('orders') ? orders.listOrders({ limit: 6 }) : [],
    // 📮 complaints open, late or due within a day (the law gives 72 hours)
    ctx.can('orders') ? $db.one<{ open: number; late: number; soon: number }>(`SELECT count(*)::int AS open, count(*) FILTER (WHERE due_at < now())::int AS late,
      count(*) FILTER (WHERE due_at >= now() AND due_at < now() + interval '24 hours')::int AS soon
      FROM complaints WHERE status IN ('open','working')`).catch(() => null) : null,
    // 📧 the last e-mail to the owner failed (e.g. the Google code was cancelled) — said first, so order mails never stop quietly
    owner ? $db.one<{ ok: boolean; message: string }>(`SELECT ok, message FROM integration_logs WHERE service='notify-email' ORDER BY id DESC LIMIT 1`)
      .then((r) => (r && !r.ok ? r : null)).catch(() => null) : null,
  ]);
  const healthNow = await healthP;
  const healthWarn = healthNow ? $health.warnings(healthNow) : [];
  const { k, todo, visitors } = d;
  const noCost = seeCost ? d.soFar.rows.filter((r) => r.no_cost).length : 0;
  const conv = visitors.visitors ? `${(Math.round((1000 * k.orders) / visitors.visitors) / 10).toString()}%` : '—';
  const days = series.map((x) => ({ label: charts.dayLabel(x.day), bar: x.orders, line: x.sales }));
  const canProducts = ctx.can('products') || ctx.can('products_view');
  const link = (ok: boolean, href: string) => (ok ? href : '');

  const alerts = <>{(owner && (!security.hasKey() || ctx.settings.__secrets_locked) ? <p className="flash flash-error">🛡️ One security step is still left —{' '}<a href="/admin/security">see the Security page</a>.</p> : null)}{(mailFail ? <p className="flash flash-error">📧{' '}<b>Order e-mails are not going out:</b>{' '}<Val v={mailFail.message} />{' '}—{' '}<a href="/admin/notify">Fix it on Notifications →</a></p> : null)}{(cmp && (cmp.late || cmp.soon) ? <p className={`flash ${cmp.late ? 'flash-error' : ''}`}>📮{' '}{(cmp.late ? <><b>{bn(cmp.late)} complaint(s) are past 72 hours!</b>{' '}</> : null)}{(cmp.soon ? <>{bn(cmp.soon)} have less than 24 hours left.{' '}</> : null)}<a href="/admin/complaints">See complaints →</a></p> : null)}{(noCost ? <p className="flash flash-error">⚠️{' '}<b>{bn(noCost)} sold product(s) have no buying price</b>{' '}— their whole price counts as profit.{' '}<a href="#profit">See them below →</a></p> : null)}{jsxList(healthWarn.map((w) => <p className={`flash ${w.level === 'bad' ? 'flash-error' : ''}`}>🩺{' '}<b><Val v={w.title} /></b>{' '}—{' '}<a href="/admin/health">See server &amp; database →</a></p>))}</>;

  const body = <>{alerts}<div className="title-row"><h1>Overview</h1><span className="muted">{fmtDate(from + 'T06:00:00Z', false)}{' '}–{' '}{fmtDate(to + 'T06:00:00Z', false)}</span></div>{ui.flash(ctx.flash)}{' '}{ui.dateFilter('/admin', from, to)}
  <h2 className="vx-section-h">To do now</h2>
  <div className="kpis">{ui.kpi('New orders', bn(todo.pending), 'Confirm them', todo.pending ? 'kpi-alert' : '', link(ctx.can('orders'), '/admin/orders?status=pending'))}{' '}{ui.kpi('Pack and send', bn(todo.to_pack), todo.hold ? `Confirmed / packing · ${bn(todo.hold)} on hold` : 'Confirmed / packing', todo.to_pack ? 'kpi-alert' : '', link(ctx.can('orders'), '/admin/orders?status=confirmed'))}{' '}{ui.kpi('With the courier', bn(todo.shipped), 'On the way', '', link(ctx.can('orders'), '/admin/orders?status=shipped'))}{' '}{ui.kpi('Open complaints', bn(cmp ? cmp.open : 0), 'Answer within 72 hours', cmp && cmp.late ? 'kpi-alert' : '', link(ctx.can('orders'), '/admin/complaints'))}{' '}{ui.kpi('Out of stock', bn(todo.out_of_stock), todo.low_stock ? `${bn(todo.low_stock)} of your own stock running low` : 'Products customers can’t buy now', '', link(canProducts, '/admin/products?out=1'))}</div>
  <h2 className="vx-section-h">How the shop did</h2>
  <div className="kpis">{ui.kpi('Sales', money(k.sales), `Today ${money(todo.today_sales)} · ${bn(todo.today_orders)} orders`, 'kpi-blue', link(ctx.can('reports'), '/admin/reports'))}{' '}{ui.kpi('Orders', bn(k.orders), `Average ${money(k.aov)}`, '', link(ctx.can('orders'), '/admin/orders'))}{' '}{(seeCost ? ui.kpi('Profit', money(k.profit), `After buying price, delivery and packing`, Number(k.profit) >= 0 ? 'kpi-green' : 'kpi-red', '/admin/accounts/pnl') : null)}{' '}{ui.kpi('Visitors', bn(visitors.visitors), `Today ${bn(visitors.today)} · on the site now ${bn(visitors.live)}`, '', link(ctx.can('marketing'), '/admin/marketing/visitors'))}{' '}{ui.kpi('Conversion', conv, 'Visitors who ordered', '', link(ctx.can('marketing'), '/admin/marketing/visitors'))}</div>
  <div className="dash-pair">
    <section className="panel"><div className="vx-card-head"><h2>Sales per day</h2><span className="muted small">Orders (bars) and sales (line)</span></div>{charts.combo(days, { barName: 'Orders', lineName: 'Sales (৳)', height: 230 })}</section>
    {(ctx.can('orders') ? <section className="panel"><div className="vx-card-head"><h2>Recent orders</h2><a href="/admin/orders">View all →</a></div>{(recent.length ? <ul className="vx-list">{jsxList(recent.map((o) => <li><a href={`/admin/orders/${attrValue(o.id)}`}><span><b><Val v={o.code} /></b><span className="small muted"><span translate="no"><Val v={o.customer_name} /></span>{' · '}{money(o.total)}</span></span>{ui.pill(orders.STATUSES[o.status] || o.status, 'pill-' + o.status)}</a></li>))}</ul> : <p className="muted">No orders yet.</p>)}</section> : null)}
  </div>
  <div className="dash-pair">
    <section className="panel"><div className="vx-card-head"><h2>Best sellers</h2>{(ctx.can('reports') ? <a href="/admin/reports">Reports →</a> : null)}</div>{(d.topProducts.length ? <table className="table compact"><thead><tr><th>Product</th><th className="num">Sold</th><th className="num">Sales</th></tr></thead><tbody>{jsxList(d.topProducts.map((p) => <tr><td>{(p.product_id && canProducts ? <a href={`/admin/products/${attrValue(p.product_id)}`}><Val v={p.name} /></a> : <Val v={p.name} />)}</td><td className="num">{bn(p.qty)}</td><td className="num">{money(p.revenue)}</td></tr>))}</tbody></table> : <p className="muted">No sales in this period.</p>)}</section>
    <section className="panel"><div className="vx-card-head"><h2>Most viewed products</h2>{(ctx.can('marketing') ? <a href="/admin/marketing/visitors">Visitors →</a> : null)}</div>{(d.viewed.length ? <table className="table compact"><thead><tr><th>Product</th><th className="num">Views</th><th className="num">Stock</th></tr></thead><tbody>{jsxList(d.viewed.map((p) => <tr><td>{(canProducts ? <a href={`/admin/products/${attrValue(p.id)}`}><Val v={p.name} /></a> : <Val v={p.name} />)}</td><td className="num">{bn(p.views)}</td><td className={`num ${p.single && p.stock <= 0 ? 'warn' : ''}`}>{(p.single ? (p.stock <= 0 ? <b>Out of stock</b> : p.stock_mode === 'count' ? bn(p.stock) : <span className="muted small">Supplier</span>) : '—')}</td></tr>))}</tbody></table> : <p className="muted">No visits in this period.</p>)}</section>
  </div>
  {(seeCost ? <><h2 className="vx-section-h" id="profit">Money</h2><div className="kpis">{ui.kpi('Expenses', money(d.expenses), 'In this period', '', '/admin/accounts')}{' '}{ui.kpi('Supplier dues', money(d.supplierDue), 'You still have to pay', d.supplierDue > 0 ? 'kpi-alert' : '', '/admin/suppliers/dues')}{' '}{ui.kpi('Stock value', money(d.inventory ? d.inventory.cost_value : 0), 'Goods in hand at buying price', '', '/admin/inventory')}</div>{profitBlock(d)}</> : null)}</>;
  return ctx.page('Overview', body, 'home');
}

type Dash = Awaited<ReturnType<typeof finance.dashboard>>;
// 💰 (owner, 2026-12-04, made simple the same day) "How much have I earned so far, and on which product?" One big number
// for every order (delivered + still on the way), then one line per product — pieces, sales, buying cost, profit, profit % —
// and the total. A product sold without a buying price says so in red with a link to give it one.
function profitBlock(d: Dash) {
  const p = d.soFar;
  const pct = (profit: number, sales: number) => (sales > 0 ? `${bn(Math.round((100 * profit) / sales))}%` : '—');
  return <section className="panel"><div className="vx-card-head"><h2>💰 Your profit so far</h2><span className="muted small">All orders since the shop started (cancelled / returned left out)</span></div>
    <div className="kpis">{ui.kpi('Total profit', money(p.total), `${bn(p.orders)} orders`, p.total >= 0 ? 'kpi-green' : 'kpi-red')}{' '}{ui.kpi('Delivered (money in hand)', money(p.delivered), `${bn(p.deliveredOrders)} orders`)}{' '}{ui.kpi('Still on the way', money(p.coming), `${bn(p.orders - p.deliveredOrders)} orders`)}{' '}{ui.kpi('From delivery', money(p.deliveryProfit), 'Delivery charge − courier', p.deliveryProfit < 0 ? 'kpi-red' : '')}</div>
    {(p.rows.length ? <div className="table-wrap"><table className="table compact"><thead><tr><th>Product</th><th className="num">Sold</th><th className="num">Sales</th><th className="num">Buying cost</th><th className="num">Profit</th><th className="num">Profit %</th></tr></thead><tbody>{jsxList(p.rows.map((r) => <tr><td>{(r.id ? <a href={`/admin/products/${attrValue(r.id)}/ledger`}><Val v={r.name} /></a> : <Val v={r.name} />)}{(r.open_qty ? <>{' '}<span className="pill">on the way</span></> : null)}{(r.no_cost ? <><br /><a className="small warn" href={`/admin/products/${attrValue(r.id)}/ledger`}>⚠️ No buying price — the whole price counts as profit. Set it →</a></> : null)}</td><td className="num">{bn(r.qty)}</td><td className="num">{money(r.sales)}</td><td className="num">{money(r.cost)}</td><td className={`num ${Number(r.profit) < 0 ? 'warn' : 'good'}`}><b>{money(r.profit)}</b></td><td className="num">{pct(Number(r.profit), Number(r.sales))}</td></tr>))}</tbody>
    <tfoot><tr><td>Products</td><td></td><td className="num">{money(p.sales)}</td><td className="num">{money(p.cost)}</td><td className="num">{money(p.productProfit)}</td><td className="num">{pct(p.productProfit, p.sales)}</td></tr><tr><td colSpan={4}>🛵 Delivery: customers paid{' '}{money(p.deliveryCharged)}{' '}− couriers took{' '}{money(p.courierTook)}{(p.unknownCharge ? <span className="small muted">{' '}({bn(p.unknownCharge)} order(s) not known yet — open the order and type what the courier took)</span> : null)}</td><td className={`num ${p.deliveryProfit < 0 ? 'warn' : 'good'}`}>{money(p.deliveryProfit)}</td><td></td></tr>{(p.other ? <tr><td colSpan={4} className="muted">− Discounts given and packing</td><td className="num">{money(p.other)}</td><td></td></tr> : null)}<tr className="total"><td colSpan={2}><b>Total profit</b></td><td></td><td></td><td className="num"><b>{money(p.total)}</b></td><td className="num">{pct(p.total, p.sales)}</td></tr></tfoot></table></div> : <p className="muted">No sales yet.</p>)}
    <p className="muted small">Product profit = selling price − buying price. Delivery profit = the delivery charge the customer paid − what the courier really took (a loss when the courier took more). Shop expenses (rent, ads …):{' '}<a href="/admin/accounts/pnl">Profit &amp; loss →</a></p></section>;
}

export const routes = [{ method: 'GET', path: '/admin', perm: 'dashboard', handler: dashboard }];
