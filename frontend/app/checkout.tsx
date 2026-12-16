import { useLocalSearchParams, useRouter } from "expo-router";
import { X } from "lucide-react-native";
import React, { useEffect, useRef } from "react";
import { Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as WebBrowser from "expo-web-browser";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { api, API_BASE } from "@/src/api";
import { finishPay, type PayResult } from "@/src/payFlow";
import { useToast } from "@/src/components/Toast";
import { Button } from "@/src/components/ui";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, themed } from "@/src/theme";

const API_ORIGIN = (API_BASE.match(/^https?:\/\/[^/]+/i) || [""])[0].toLowerCase();
/** SECURITY: a link like vaultra://checkout?url=... must never open a stranger's page dressed as our checkout.
 *  Only payment pages of our own server are accepted. */
export function isOwnPaymentUrl(u?: string) {
  if (!u || !API_ORIGIN) return false;
  const m = String(u).match(/^(https?:\/\/[^/?#]+)(\/[^?#]*)?/i);
  return !!m && m[1].toLowerCase() === API_ORIGIN && /^\/api\/(payments|kyc\/cashfree)\//.test(m[2] || "");
}
// Only UPI / bank apps may be opened from inside the payment page
const APP_LINK = /^(upi|intent|tez|gpay|phonepe|paytmmp|paytm|bhim|credpay|mobikwik|amazonpay|freecharge|whatsapp|cred|ppe|bhimupi|myairtel|jiomoney|sbiupi|icici|hdfc|axis|kotak|paygpay|onemoney|navi|supermoney|imobile):/i;

/** Razorpay hosted checkout (activates when RAZORPAY keys are configured on the backend). */
export default function Checkout() {
  const params = useLocalSearchParams<{ url: string; id: string; kind?: string }>();
  const { id, kind } = params;
  const url = isOwnPaymentUrl(params.url) ? params.url : "";
  const flow = kind === "flow"; // SIP / Gold Scheme payment: the screen that opened it is waiting for the result
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { refresh } = useApp();
  const handled = useRef(false);

  const check = async (attempt = 0) => {
    try {
      const r = await api(`/orders/${id}`);
      if (r.order.status === "paid") {
        await refresh();
        toast("success", "Purchase successful", "Gold added to your vault");
        router.back();
      } else if (attempt < 4) {
        // Bank confirmation can take a few seconds; the webhook will also credit it
        setTimeout(() => check(attempt + 1), 2500);
      } else {
        toast("info", "Payment is being confirmed", "Your vault will update automatically in a few minutes");
        router.back();
      }
    } catch (e: any) {
      toast("error", "Could not verify payment", e.message);
    }
  };

  useEffect(() => {
    if (!url) {
      toast("error", "Payment link not valid", "Please start the payment again from the app");
      router.back();
      return;
    }
    if (Platform.OS === "web") WebBrowser.openBrowserAsync(url);
  }, [url]);

  // Closed with the X or the back button before a result: tell the waiting screen (no-op once a result was sent)
  useEffect(() => () => { if (flow) finishPay("closed"); }, [flow]);

  return (
    <View style={[styles.root, { paddingTop: insets.top }]} testID="checkout-screen">
      <GlassBackdrop />
      <View style={styles.bar}>
        <Text style={styles.title}>Razorpay Secure Checkout</Text>
        <Pressable onPress={() => router.back()} style={styles.close} testID="checkout-close">
          <X size={22} color={colors.onSurface} />
        </Pressable>
      </View>
      {Platform.OS === "web" ? (
        <View style={styles.center}>
          <Text style={styles.sub}>Complete the payment in the opened tab, then verify.</Text>
          <Button title="I've completed payment" onPress={() => check()} testID="checkout-verify" />
        </View>
      ) : !url ? null : (
        <WebView
          source={{ uri: url }}
          style={{ flex: 1 }}
          originWhitelist={["https://*", "about:*"]}
          onShouldStartLoadWithRequest={(req) => {
            // Bank / card pages (3-D Secure) open inside; UPI apps (GPay / PhonePe / Paytm / BHIM ...) open outside
            if (/^(https|about|blob):/i.test(req.url)) return true;
            if (APP_LINK.test(req.url)) {
              Linking.openURL(req.url).catch(() => toast("info", "UPI app not found", "Choose another payment method"));
            }
            return false; // anything else (http://, javascript:, file:, unknown apps) is blocked
          }}
          onNavigationStateChange={(nav) => {
            if (!nav.url.includes("/api/payments/result") || handled.current) return;
            handled.current = true;
            const status = (nav.url.match(/status=([a-z]+)/) || [])[1];
            if (flow) {
              finishPay((["success", "pending", "cancelled", "failed"].includes(status) ? status : "pending") as PayResult);
              setTimeout(() => router.back(), status === "success" ? 900 : 600);
              return;
            }
            if (status === "cancelled" || status === "failed") {
              toast(status === "cancelled" ? "info" : "error", status === "cancelled" ? "Payment cancelled" : "Payment failed", "No gold was added");
              setTimeout(() => router.back(), 1200);
            } else {
              check();
            }
          }}
        />
      )}
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, height: 52, borderBottomWidth: 1, borderBottomColor: colors.divider },
  title: { fontFamily: fonts.bold, fontSize: 16, color: colors.onSurface },
  close: { width: 44, height: 44, alignItems: "flex-end", justifyContent: "center" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 24 },
  sub: { fontFamily: fonts.regular, fontSize: 14, color: colors.muted, textAlign: "center" },
}));
