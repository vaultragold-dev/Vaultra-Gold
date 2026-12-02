/**
 * In-app payment for SIP (UPI AutoPay set-up) and Gold Scheme instalments.
 * The store's Razorpay page opens inside the app's own Secure Checkout screen (not the phone's browser) and this
 * promise resolves with how it ended. Money is never trusted from here: the server credits metal / marks an
 * instalment paid only after it has confirmed the payment with Razorpay itself.
 */
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";

export type PayResult = "success" | "pending" | "cancelled" | "failed" | "closed";

let waiting: ((r: PayResult) => void) | null = null;

export function payInApp(url: string): Promise<PayResult> {
  if (Platform.OS === "web") return WebBrowser.openBrowserAsync(url).then(() => "pending" as PayResult);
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
