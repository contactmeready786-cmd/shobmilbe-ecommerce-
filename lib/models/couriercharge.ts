// 🛵 (owner, 2026-12-04) What the courier really charged for a parcel. The customer pays the shop's fixed delivery charge
// (e.g. ৳75 in Dhaka); the courier takes its own price by weight (e.g. ৳65) and maybe a COD charge — the difference is
// the delivery's own profit, or loss. The courier's figure comes in its webhook when it sends one; the owner can also
// type it on the order page (a typed figure is never overwritten by a courier message).
import { q } from '../db';

const num = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n >= 0 && n < 5000 ? Math.round(n * 100) / 100 : null;
};
/** the charge in a courier's message: its delivery charge (+ COD charge when it gives one), or null */
export function chargeFrom(b: Record<string, unknown>): number | null {
  const del = num(b.delivery_charge ?? b.delivery_fee ?? b.shipping_charge ?? b.charge);
  if (del === null) return null;
  const cod = num(b.cod_charge ?? b.cod_fee) || 0;
  return Math.round((del + cod) * 100) / 100;
}
/** keep the courier's charge on the order — never over one the owner typed */
export async function fromCourier(orderId: number, charge: number | null, courier: string): Promise<void> {
  if (!orderId || charge === null) return;
  await q(`UPDATE orders SET courier_charge=$1, courier_charge_src=$2 WHERE id=$3 AND courier_charge_src <> 'manual'`, [charge, String(courier).slice(0, 20), orderId]);
}
/** the owner's own figure (empty = not known yet) */
export async function setManual(orderId: number, value: unknown): Promise<void> {
  const v = num(value);
  await q(`UPDATE orders SET courier_charge=$1, courier_charge_src=$2 WHERE id=$3`, [v, v === null ? '' : 'manual', orderId]);
}
