/**
 * Redeem pass: how a customer collects gold / silver / jewellery at the store.
 *   1. choose what to collect and confirm with the MPIN  -> the server issues a pass (nothing leaves the vault yet)
 *   2. show the pass's QR / code at the counter         -> it lives 10 minutes and works once
 *   3. the store scans it and hands over                 -> only then is the vault debited
 * The code is kept in memory only: never in storage, never in a route. A new code needs the MPIN again.
 */
import { api } from "@/src/api";

export type RedeemPass = {
  id: string;
  ref: string;
  kind: "grams" | "coin" | "product";
  metal: "gold" | "silver";
  grams: number;
  item: string;
  making_charges: number;
  status: "active" | "used" | "cancelled" | "expired";
  tenant: string;
  created_at: string | null;
  expires_at: string | null;
  used_at: string | null;
  /** Only right after the MPIN was checked. */
  code?: string;
  qr?: string;
  code_ttl?: number;
  /** While polling: is the code the server last issued still valid. */
  code_active?: boolean;
  invoice_no?: string;
};

export type PassRequest =
  | { kind: "grams"; metal: "gold" | "silver"; grams: number; form: "coin" | "bar" }
  | { kind: "coin"; coin_grams: number }
  | { kind: "product"; product_id: string };

/** The pass whose code may be on screen, and when that code stops working (this phone's clock, from the moment it arrived). */
let shown: { pass: RedeemPass; codeUntil: number } | null = null;

export const passStore = {
  put(pass: RedeemPass) {
    shown = { pass, codeUntil: pass.code ? Date.now() + (pass.code_ttl || 600) * 1000 : 0 };
  },
  get(id: string) {
    return shown && shown.pass.id === id ? shown : null;
  },
  clear() {
    shown = null;
  },
};

export const createPass = (pin: string, req: PassRequest) => api<RedeemPass>("/redeem-passes", { method: "POST", body: { pin, ...req } });
export const newPassCode = (id: string, pin: string) => api<RedeemPass>(`/redeem-passes/${id}/code`, { method: "POST", body: { pin } });
export const getPass = (id: string) => api<RedeemPass>(`/redeem-passes/${id}`);
export const cancelPass = (id: string) => api<RedeemPass>(`/redeem-passes/${id}`, { method: "DELETE" });
