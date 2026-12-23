/**
 * Web app only: the customer is back from the Razorpay page. Once the app is unlocked again, say how the payment ended.
 * Nothing is trusted from the address bar: a purchase is checked with the server before "successful" is shown.
 */
import { useRouter } from "expo-router";
import { useEffect, useRef } from "react";

import { api } from "@/src/api";
import { useToast } from "@/src/components/Toast";
import { useApp } from "@/src/store/AppContext";
import { useAppLock } from "@/src/store/AppLock";
import { isWeb, takeWebPayment } from "@/src/webApp";

export function WebReturn() {
  const { token, booting, user, refresh } = useApp();
  const { ready, hasPin } = useAppLock();
  const toast = useToast();
  const router = useRouter();
  const done = useRef(false);

  useEffect(() => {
    if (!isWeb || done.current || booting || !token || !user || !hasPin || !ready) return;
    done.current = true;
    const pay = takeWebPayment();
    if (!pay) return;
    if (pay.path && pay.path !== "/" && pay.path !== window.location.pathname) router.replace(pay.path as any);
    const stopped = pay.status === "cancelled" || pay.status === "failed";

    const checkOrder = async (attempt: number) => {
      try {
        const r = await api(`/orders/${pay.id}`);
        if (r.order.status === "paid") {
          await refresh();
          toast("success", "Purchase successful", `${r.order.metal === "silver" ? "Silver" : "Gold"} added to your vault`);
          return;
        }
      } catch {
        return;
      }
      if (attempt < 4) setTimeout(() => checkOrder(attempt + 1), 2500); // the bank's confirmation can take a few seconds
      else if (pay.status === "success" || pay.status === "pending") toast("info", "Payment is being confirmed", "Your vault will update automatically in a few minutes");
    };

    if (stopped) {
      toast(pay.status === "failed" ? "error" : "info", pay.status === "failed" ? "Payment failed" : "Payment cancelled", "The payment was not completed. No money was taken.");
    } else if (pay.id) {
      checkOrder(0);
    } else if (pay.status) {
      refresh();
      if (pay.status === "success") toast("success", "Payment successful", "Your instalment has been received");
      else if (pay.status === "pending") toast("info", "Payment is being confirmed", "It is updated here as soon as the bank confirms");
    }
  }, [booting, token, user, hasPin, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}
