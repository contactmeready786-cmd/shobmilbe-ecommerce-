// ⚖️ (owner, 2026-12-04) The courier weighs every parcel (with its packing) and charges by that weight. When a courier
// tells the shop the weight, the order keeps it, and a parcel that holds only one product teaches that product its
// weight (weight ÷ pieces, packing included — the owner said that is fine) — so the owner never has to weigh products by
// hand. The courier's scale is the real weight, so it replaces a guessed one. Parcels with several different products
// can't be split, so they are kept on the order only.
import { q, one } from '../db';

const KEYS = ['weight', 'parcel_weight', 'item_weight', 'actual_weight', 'weight_kg', 'total_weight', 'charged_weight'];

/** the parcel's weight in grams from a courier's message, or null when it has none. Small numbers are kilograms
 *  (0.28 → 280 g), big ones grams (280 → 280 g). */
export function weightFrom(b: Record<string, unknown>): number | null {
  for (const k of KEYS) {
    const raw = b[k];
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(String(raw).replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(n) || n <= 0) continue;
    const g = Math.round(n < 30 ? n * 1000 : n);
    if (g >= 1 && g <= 50000) return g;
  }
  return null;
}

/** keep the courier's weight on the order and set the weight of its one product */
export async function learn(orderId: number, grams: number | null): Promise<{ product: number | null; each: number | null }> {
  if (!orderId || !grams) return { product: null, each: null };
  await q('UPDATE orders SET courier_weight_g=$1 WHERE id=$2', [grams, orderId]);
  const lines = await q<{ product_id: number | null; qty: number }>(`SELECT product_id, sum(qty)::int AS qty FROM order_items WHERE order_id=$1 GROUP BY product_id`, [orderId]);
  if (lines.length !== 1 || !lines[0].product_id || !(lines[0].qty > 0)) return { product: null, each: null };
  const each = Math.max(1, Math.round(grams / lines[0].qty));
  const r = await one<{ id: number }>(`UPDATE products SET weight_g=$1 WHERE id=$2 RETURNING id`, [each, lines[0].product_id]);
  return { product: r ? r.id : null, each };
}
