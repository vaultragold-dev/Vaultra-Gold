// Gold Schemes (monthly instalment jewellery plans): shared types, banner card, rich bullet text and the pay flow.
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { ChevronRight, Crown, Sparkles } from "lucide-react-native";
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, Alert, Platform } from "react-native";

import { payInApp } from "@/src/payFlow";
import { api } from "@/src/api";
import { inr } from "@/src/format";
import { tenantConfig } from "@/src/tenantConfig";
import { colors, fonts, glassLift, SLATE_BTN, slateOr, themed } from "@/src/theme";

export type SchemeQuote = { installment: number; months: number; total_payment: number; benefit: number; benefit_pct: number; worth: number };
export type Scheme = {
  id: string;
  name: string;
  tagline?: string;
  banner_url?: string;
  min_installment: number;
  installment_step: number;
  months: number;
  benefit_pct: number;
  redeem_days?: number;
  benefits?: string[];
  steps?: string[];
  terms?: string[];
  example?: SchemeQuote;
};
export type Enrollment = {
  id: string;
  account_no: string;
  installment: number;
  months: number;
  paid_count: number;
  paid_total: number;
  remaining: number;
  status: "active" | "matured" | "redeemed" | string;
  benefit: number;
  worth: number;
  total_payment: number;
  scheme?: { name?: string; banner_url?: string; tagline?: string; terms?: string[] };
};
export type PayStart = { payment_id: string; amount: number; installment_no: number; provider: "razorpay" | "mock" | string; checkout_url?: string };

/** Same formula as the backend: benefit is benefit_pct% of ONE instalment. */
export function quoteFor(installment: number, months: number, benefitPct: number): SchemeQuote {
  const total_payment = installment * months;
  const benefit = Math.round(installment * benefitPct) / 100;
  return { installment, months, total_payment, benefit, benefit_pct: benefitPct, worth: total_payment + benefit };
}

/** Relative API file URLs (/api/files/...) to absolute ones (same rule as BannerCarousel). */
export function absUrl(u?: string): string {
  if (!u) return "";
  if (u.startsWith("http://") || u.startsWith("https://") || u.startsWith("file:") || u.startsWith("data:")) return u;
  const base = (process.env.EXPO_PUBLIC_BACKEND_URL || tenantConfig?.apiBaseUrl || "https://master.vaultragold.com")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/api$/, "");
  return `${base}${u.startsWith("/") ? "" : "/"}${u}`;
}

/**
 * Starts one instalment payment for an enrolment: opens Razorpay checkout inside the app when the
 * store has a gateway, or auto-confirms on test stores (mock provider). Resolves when the flow ends.
 */
export async function payInstalment(enrollmentId: string): Promise<PayStart> {
  const r = await api<PayStart>(`/me/schemes/${enrollmentId}/pay`, { method: "POST" });
  if (r.checkout_url) {
    const res = await payInApp(r.checkout_url);
    if (res === "cancelled" || res === "failed" || res === "closed") throw new Error("The payment was not completed. No money was taken.");
  } else if (r.provider === "mock") {
    await api(`/me/schemes/payments/${r.payment_id}/mock-confirm`, { method: "POST" });
  }
  return r;
}

/** Renders text with **bold** segments. */
export function RichText({ text, style, boldStyle, numberOfLines }: { text: string; style?: StyleProp<TextStyle>; boldStyle?: StyleProp<TextStyle>; numberOfLines?: number }) {
  const parts = String(text ?? "").split("**");
  return (
    <Text style={style} numberOfLines={numberOfLines}>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <Text key={i} style={[{ fontFamily: fonts.bold, color: colors.goldBright }, boldStyle]}>
            {p}
          </Text>
        ) : (
          <React.Fragment key={i}>{p}</React.Fragment>
        )
      )}
    </Text>
  );
}

/** Full-width rounded banner card for a shop scheme. Uses the uploaded banner, or a generated gold card. */
export function SchemeBanner({ scheme, onPress, compact, testID }: { scheme: Scheme; onPress?: () => void; compact?: boolean; testID?: string }) {
  const uri = absUrl(scheme.banner_url);
  const body = uri ? (
    <View style={[styles.banner, compact && styles.bannerCompact]}>
      <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={250} />
    </View>
  ) : (
    <LinearGradient
      colors={slateOr([colors.goldDeep, colors.bgB, colors.bgC], [colors.goldBright, colors.gold, colors.goldDeep])}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[styles.banner, compact && styles.bannerCompact, styles.generated]}
    >
      <View style={styles.orbA} />
      <View style={styles.orbB} />
      <View style={styles.eyebrowRow}>
        <Crown size={14} color={colors.onGold} strokeWidth={2} />
        <Text style={styles.eyebrow} numberOfLines={1}>
          GOLD SCHEME · {scheme.months} MONTHS
        </Text>
      </View>
      <Text style={styles.genName} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.7}>
        {scheme.name}
      </Text>
      {scheme.tagline ? (
        <Text style={styles.genTag} numberOfLines={2}>
          {scheme.tagline}
        </Text>
      ) : null}
      <View style={styles.genFoot}>
        <View style={styles.benefitPill}>
          <Sparkles size={13} color={slateOr(colors.bgC, colors.goldBright)} />
          <Text style={styles.benefitText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
            Get up to {Number(scheme.benefit_pct || 0).toLocaleString("en-IN")}% benefit
          </Text>
        </View>
        {!compact ? (
          <Text style={styles.genMin} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
            From {inr(scheme.min_installment, 0)}/mo
          </Text>
        ) : null}
      </View>
    </LinearGradient>
  );
  if (!onPress) return body;
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.press, pressed && { transform: [{ scale: 0.985 }], opacity: 0.94 }]} testID={testID}>
      {body}
      <View style={styles.cta}>
        <Text style={styles.ctaText} numberOfLines={1}>
          View plan
        </Text>
        <ChevronRight size={14} color={colors.onGold} />
      </View>
    </Pressable>
  );
}

const STATUS_LABEL: Record<string, string> = { active: "Active", matured: "Matured", redeemed: "Redeemed", cancelled: "Cancelled" };
const AUTOPAY_LABEL: Record<string, string> = { active: "UPI AutoPay active · next instalment debits automatically", missing: "AutoPay not approved · pay manually", cancelled: "AutoPay stopped", stopped: "AutoPay stopped", completed: "AutoPay completed" };

/** "My Schemes" card for a joined plan: account no, paid x/N progress, totals and the pay button. */
export function MySchemeCard({ e, onPay, paying, testID, onCancel, autopay }: { e: Enrollment; onPay?: () => void; paying?: boolean; testID?: string; onCancel?: () => void; autopay?: string }) {
  const months = Math.max(1, e.months || 1);
  const pct = Math.min(1, Math.max(0, (e.paid_count || 0) / months));
  const canPay = e.status === "active" && (e.paid_count || 0) < months;
  const statusColor = e.status === "active" ? colors.success : e.status === "matured" ? colors.goldBright : colors.muted;
  return (
    <View style={styles.my} testID={testID}>
      <View style={styles.myHead}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.myName} numberOfLines={2}>
            {e.scheme?.name || "Gold Scheme"}
          </Text>
          <Text style={styles.myAcc} numberOfLines={1}>
            A/c {e.account_no}
          </Text>
        </View>
        <View style={[styles.statusPill, { borderColor: statusColor }]}>
          <Text style={[styles.statusText, { color: statusColor }]} numberOfLines={1}>
            {STATUS_LABEL[e.status] || e.status}
          </Text>
        </View>
      </View>
      <View style={styles.progRow}>
        <Text style={styles.progLabel} numberOfLines={1}>
          Paid {e.paid_count}/{months} instalments
        </Text>
        <Text style={styles.progPct}>{Math.round(pct * 100)}%</Text>
      </View>
      <View style={styles.track}>
        <LinearGradient colors={[colors.goldDeep, colors.goldBright]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={[styles.fill, { width: `${Math.max(pct * 100, pct > 0 ? 4 : 0)}%` }]} />
      </View>
      <View style={styles.statGrid}>
        {[
          ["Total paid", inr(e.paid_total, 0)],
          ["Monthly", inr(e.installment, 0)],
          ["Benefit", inr(e.benefit, 0)],
          ["Worth at maturity", inr(e.worth, 0)],
        ].map(([k, v]) => (
          <View key={k} style={styles.stat}>
            <Text style={styles.statK} numberOfLines={1}>
              {k}
            </Text>
            <Text style={styles.statV} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
              {v}
            </Text>
          </View>
        ))}
      </View>
      {e.status === "active" ? (
        <Text style={styles.progLabel} numberOfLines={2}>
          {autopay ? AUTOPAY_LABEL[autopay] || "UPI AutoPay" : "Pay the first instalment to set up UPI AutoPay"}
        </Text>
      ) : null}
      {canPay && onPay && autopay !== "active" ? (
        <Pressable onPress={onPay} disabled={paying} style={({ pressed }) => [styles.payBtn, (pressed || paying) && { opacity: 0.8 }]} testID={testID ? `${testID}-pay` : undefined}>
          <LinearGradient colors={slateOr([SLATE_BTN.fill, SLATE_BTN.fill], [colors.goldBright, colors.gold])} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
          {paying ? <ActivityIndicator color={colors.onGold} /> : (
            <Text style={styles.payText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              Pay instalment {inr(e.installment, 0)}
            </Text>
          )}
        </Pressable>
      ) : null}
      {(e.status === "active" || e.status === "matured") && onCancel ? (
        <Pressable onPress={onCancel} hitSlop={8} style={({ pressed }) => [{ alignSelf: "center", paddingVertical: 6 }, pressed && { opacity: 0.6 }]} testID={testID ? `${testID}-cancel` : undefined}>
          <Text style={[styles.progLabel, { color: colors.error, textDecorationLine: "underline" }]}>Cancel scheme</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Asks for confirmation, cancels the plan (stops AutoPay) and resolves true when cancelled. */
export function confirmCancelScheme(e: Enrollment): Promise<boolean> {
  return new Promise((resolve) => {
    const paid = Number(e.paid_total || 0);
    const msg = `${e.scheme?.name || "This scheme"} will stop and no more instalments will be debited.` +
      (paid > 0 ? ` You have paid ${inr(paid, 0)} — the store settles it as per the scheme terms.` : "");
    const run = async () => {
      try { await api(`/me/schemes/${e.id}/cancel`, { method: "POST" }); resolve(true); } catch (err: any) { Alert.alert("Could not cancel", err?.message || "Please try again"); resolve(false); }
    };
    if (Platform.OS === "web") { if (typeof window !== "undefined" && window.confirm(msg)) run(); else resolve(false); return; }
    Alert.alert("Cancel scheme?", msg, [{ text: "Keep scheme", style: "cancel", onPress: () => resolve(false) }, { text: "Cancel scheme", style: "destructive", onPress: run }]);
  });
}

const styles = themed(() => ({
  my: { borderRadius: 22, padding: 16, borderWidth: 1, borderColor: colors.goldHair, backgroundColor: colors.layer2FillB, gap: 10, ...glassLift() },
  myHead: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  myName: { fontFamily: fonts.displayBold, fontSize: 18, color: colors.ink },
  myAcc: { fontFamily: fonts.medium, fontSize: 12, color: colors.muted, marginTop: 2, letterSpacing: 0.4 },
  statusPill: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, height: 24, justifyContent: "center" },
  statusText: { fontFamily: fonts.bold, fontSize: 11 },
  progRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  progLabel: { fontFamily: fonts.semibold, fontSize: 13, color: colors.ink, flexShrink: 1 },
  progPct: { fontFamily: fonts.bold, fontSize: 13, color: colors.goldBright },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.layer2DeepFill, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: colors.goldHairSoft },
  fill: { height: "100%", borderRadius: 4 },
  statGrid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -4 },
  stat: { width: "50%", paddingHorizontal: 4, paddingVertical: 4 },
  statK: { fontFamily: fonts.medium, fontSize: 11, color: colors.muted },
  statV: { fontFamily: fonts.displayBold, fontSize: 16, color: colors.goldBright, marginTop: 1 },
  payBtn: { height: 46, borderRadius: 23, overflow: "hidden", borderWidth: slateOr(1, 0), borderColor: SLATE_BTN.border, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  payText: { fontFamily: fonts.bold, fontSize: 15, color: colors.onGold },
  press: { borderRadius: 22 },
  banner: { width: "100%", aspectRatio: 1.9, borderRadius: 22, overflow: "hidden", borderWidth: 1, borderColor: colors.goldHair, backgroundColor: colors.goldFill },
  bannerCompact: { aspectRatio: 2.6 },
  generated: { padding: 18, justifyContent: "space-between" },
  orbA: { position: "absolute", width: 220, height: 220, borderRadius: 110, right: -70, top: -90, backgroundColor: "rgba(255,255,255,0.18)" },
  orbB: { position: "absolute", width: 140, height: 140, borderRadius: 70, right: 30, bottom: -80, backgroundColor: "rgba(0,0,0,0.08)" },
  eyebrowRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  eyebrow: { fontFamily: fonts.bold, fontSize: 10.5, letterSpacing: 1.4, color: colors.onGold },
  genName: { fontFamily: fonts.displayBold, fontSize: 26, letterSpacing: -0.3, color: colors.onGold, marginTop: 4 },
  genTag: { fontFamily: fonts.medium, fontSize: 13, color: colors.onGold, opacity: 0.85 },
  genFoot: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 8 },
  benefitPill: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: colors.onGold, paddingHorizontal: 12, height: 30, borderRadius: 15, flexShrink: 1 },
  benefitText: { fontFamily: fonts.bold, fontSize: 12.5, color: slateOr(colors.bgC, colors.goldBright), flexShrink: 1 },
  genMin: { fontFamily: fonts.semibold, fontSize: 12, color: colors.onGold, flexShrink: 1 },
  cta: { position: "absolute", right: 12, top: 12, flexDirection: "row", alignItems: "center", gap: 2, backgroundColor: slateOr(SLATE_BTN.fill, colors.goldBright), borderWidth: slateOr(1, 0), borderColor: SLATE_BTN.border, paddingLeft: 10, paddingRight: 6, height: 26, borderRadius: 13 },
  ctaText: { fontFamily: fonts.bold, fontSize: 11.5, color: colors.onGold },
}));
