/**
 * In-app payment for SIP (UPI AutoPay set-up) and Gold Scheme instalments.
 * The store's Razorpay page opens inside the app's own Secure Checkout screen (not the phone's browser) and this
 * promise resolves with how it ended. Money is never trusted from here: the server credits metal / marks an
 * instalment paid only after it has confirmed the payment with Razorpay itself.
 */
import { router } from "expo-router";

import { API_BASE } from "@/src/api";
import { isWeb, startWebPayment } from "@/src/webApp";

export type PayResult = "success" | "pending" | "cancelled" | "failed" | "closed";

const API_ORIGIN = (API_BASE.match(/^https?:\/\/[^/]+/i) || [""])[0].toLowerCase();
/** SECURITY: a link like vaultra://checkout?url=... must never open a stranger's page dressed as our checkout.
 *  Only payment pages of our own server are accepted. */
export function isOwnPaymentUrl(u?: string) {
  if (!u || !API_ORIGIN) return false;
  const m = String(u).match(/^(https?:\/\/[^/?#]+)(\/[^?#]*)?/i);
  return !!m && m[1].toLowerCase() === API_ORIGIN && /^\/api\/(payments|kyc\/cashfree)\//.test(m[2] || "");
}

let waiting: ((r: PayResult) => void) | null = null;

export function payInApp(url: string): Promise<PayResult> {
  if (isWeb) {
    if (!isOwnPaymentUrl(url)) return Promise.reject(new Error("Payment link not valid. Please try again."));
    startWebPayment(url);
    return new Promise<PayResult>(() => {}); // this page is being left; WebReturn shows the result when the customer is back
  }
  return new Promise<PayResult>((resolve) => {
    waiting?.("closed");
    waiting = resolve;
    router.push({ pathname: "/checkout", params: { url, kind: "flow" } });
  });
}

/** Called by the checkout screen when the payment page reports a result, or when the screen is closed. */
export function finishPay(result: PayResult) {
  const done = waiting;
  waiting = null;
  done?.(result);
}
