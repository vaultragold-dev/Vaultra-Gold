import * as Haptics from "expo-haptics";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Gem, Minus, Plus } from "lucide-react-native";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { api } from "@/src/api";
import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { ScreenHeader } from "@/src/components/Header";
import { MySchemeCard, RichText, SchemeBanner, confirmCancelScheme, payInstalment, quoteFor, type Enrollment, type Scheme } from "@/src/components/SchemeCard";
import { useToast } from "@/src/components/Toast";
import { Button } from "@/src/components/ui";
import { inr } from "@/src/format";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, themed } from "@/src/theme";

/** Card title flanked by ornament lines (line — dot  Title  dot — line). */
function OrnateTitle({ title }: { title: string }) {
  return (
    <View style={styles.ornRow}>
      <View style={styles.ornSide}>
        <View style={styles.ornLine} />
        <View style={styles.ornDotSm} />
        <View style={styles.ornDot} />
      </View>
      <Text style={styles.ornTitle}>{title}</Text>
      <View style={[styles.ornSide, { flexDirection: "row-reverse" }]}>
        <View style={styles.ornLine} />
        <View style={styles.ornDotSm} />
        <View style={styles.ornDot} />
      </View>
    </View>
  );
}

function GemBullet() {
  return (
    <View style={styles.gem}>
      <Gem size={14} color={colors.onGold} strokeWidth={2.2} />
    </View>
  );
}

export default function SchemeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { token, refresh } = useApp();
  const [scheme, setScheme] = useState<Scheme | null>(null);
  const [error, setError] = useState("");
  const [amountText, setAmountText] = useState("");
  const [mine, setMine] = useState<Enrollment[]>([]);
  const [autopay, setAutopay] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [payingId, setPayingId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError("");
    api<Scheme>(`/schemes/${encodeURIComponent(String(id))}`, { auth: "none" })
      .then((s) => {
        if (!alive) return;
        setScheme(s);
        setAmountText(String(s.min_installment || s.example?.installment || ""));
      })
      .catch((e: any) => alive && setError(e.message || "Could not load this scheme"));
    return () => {
      alive = false;
    };
  }, [id]);

  const loadMine = useCallback(async () => {
    if (!token) return setMine([]);
    try {
      const r = await api<{ enrollments: (Enrollment & { scheme_id?: string })[] }>("/me/schemes");
      setMine((r?.enrollments || []).filter((e) => e.status !== "cancelled" && (e.scheme_id === id || (!e.scheme_id && !!scheme && e.scheme?.name === scheme.name))));
      api<{ status: Record<string, string> }>("/me/autopay").then((a) => setAutopay(a?.status || {})).catch(() => {});
    } catch {}
  }, [token, id, scheme]);

  useFocusEffect(
    useCallback(() => {
      loadMine();
    }, [loadMine])
  );

  const min = scheme?.min_installment || 0;
  const step = scheme?.installment_step || 0;
  const months = scheme?.months || 0;
  const pct = scheme?.benefit_pct || 0;
  const amount = Number(amountText.replace(/\D/g, "")) || 0;
  const amountError = !scheme
    ? ""
    : amount < min
      ? `Minimum instalment is ${inr(min, 0)}`
      : step > 0 && amount % step !== 0
        ? `Enter a multiple of ${inr(step, 0)} (e.g. ${inr(Math.max(min, Math.round(amount / step) * step), 0)})`
        : "";
  const q = useMemo(() => quoteFor(amount, months, pct), [amount, months, pct]);

  const bump = (dir: 1 | -1) => {
    const s = step || 500;
    let next = dir > 0 ? Math.floor(amount / s) * s + s : Math.ceil(amount / s) * s - s;
    if (next < min) next = min;
    setAmountText(String(next));
    Haptics.selectionAsync().catch(() => {});
  };

  const pay = async (e: Enrollment, afterEnroll = false) => {
    setPayingId(e.id);
    try {
      const r = await payInstalment(e.id);
      await loadMine();
      refresh().catch(() => {});
      if (r.provider === "mock") toast("success", afterEnroll ? "Welcome to the plan!" : "Instalment paid", `Instalment ${r.installment_no} of ${e.months} · ${inr(r.amount, 0)} paid`);
      else toast("info", "Payment submitted", "Your plan updates as soon as the bank confirms");
    } catch (err: any) {
      toast("error", afterEnroll ? "Plan created, payment not completed" : "Could not start payment", afterEnroll ? `${err.message}. You can pay from My Schemes.` : err.message);
      loadMine();
    } finally {
      setPayingId(null);
    }
  };

  const start = async () => {
    if (!scheme) return;
    if (!token) return router.push("/login");
    if (amountError) return toast("info", "Check the amount", amountError);
    setBusy(true);
    try {
      const enr = await api<Enrollment>(`/schemes/${scheme.id}/enroll`, { method: "POST", body: { installment: amount } });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setBusy(false);
      await pay({ ...enr, months: enr.months || months, installment: enr.installment || amount }, true);
    } catch (e: any) {
      const msg: string = e.message || "Could not join this plan";
      if (/profile/i.test(msg)) {
        Alert.alert("Complete your profile", msg, [
          { text: "Later", style: "cancel" },
          { text: "Open profile", onPress: () => router.push("/profile") },
        ]);
      } else toast("error", "Could not join this plan", msg);
    } finally {
      setBusy(false);
    }
  };

  if (!scheme) {
    return (
      <View style={styles.root}>
        <GlassBackdrop />
        <ScreenHeader title="Gold Scheme" showBack />
        <View style={styles.center}>
          {error ? (
            <>
              <Text style={styles.errText}>{error}</Text>
              <Button title="Go back" variant="outline" onPress={() => router.back()} style={{ marginTop: 16, alignSelf: "center", paddingHorizontal: 28 }} />
            </>
          ) : (
            <ActivityIndicator color={colors.goldBright} size="large" />
          )}
        </View>
      </View>
    );
  }

  const benefits = scheme.benefits || [];
  const steps = scheme.steps || [];
  const terms = scheme.terms || [];

  return (
    <View style={styles.root} testID="scheme-screen">
      <GlassBackdrop />
      <ScreenHeader title="Gold Scheme" showBack />
      <KeyboardAwareScrollView bottomOffset={24} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 40, gap: 16 }}>
        <SchemeBanner scheme={scheme} />

        {mine.length > 0 ? (
          <View style={{ gap: 12 }}>
            <Text style={styles.h2}>Your plan</Text>
            {mine.map((e) => (
              <MySchemeCard key={e.id} e={e} paying={payingId === e.id} onPay={() => pay(e)} autopay={autopay[e.id]} onCancel={async () => { if (await confirmCancelScheme(e)) { toast("success", "Scheme cancelled", "AutoPay is stopped"); loadMine(); } }} testID={`scheme-mine-${e.id}`} />
            ))}
          </View>
        ) : null}

        {/* Calculator */}
        <View>
          <Text style={styles.inputLabel}>Enter monthly instalment amount</Text>
          <View style={[styles.amountBox, !!amountError && amount > 0 && { borderColor: colors.error }]}>
            <Text style={styles.rupee}>₹</Text>
            <TextInput
              value={amountText}
              onChangeText={(t) => setAmountText(t.replace(/\D/g, "").slice(0, 8))}
              keyboardType="number-pad"
              style={styles.amountInput}
              placeholder={String(min)}
              placeholderTextColor={colors.mutedLight}
              testID="scheme-amount-input"
            />
            <Pressable onPress={() => bump(-1)} style={styles.stepBtn} hitSlop={6} testID="scheme-amount-minus">
              <Minus size={16} color={colors.goldBright} />
            </Pressable>
            <Pressable onPress={() => bump(1)} style={styles.stepBtn} hitSlop={6} testID="scheme-amount-plus">
              <Plus size={16} color={colors.goldBright} />
            </Pressable>
          </View>
          <Text style={[styles.hint, !!amountError && { color: colors.error }]}>
            {amountError || `Minimum ${inr(min, 0)}${step ? ` · in multiples of ${inr(step, 0)}` : ""} · ${months} monthly instalments`}
          </Text>
        </View>

        <View style={styles.redeem} testID="scheme-redemption">
          <Text style={styles.redeemTitle}>Redemption after maturity</Text>
          <View style={styles.hr} />
          <View style={styles.qRow}>
            <View style={styles.qLeft}>
              <Text style={styles.qLabel}>Your total payment</Text>
              <Text style={styles.qSub}>({months} instalments)</Text>
            </View>
            <Text style={styles.qVal} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
              {inr(q.total_payment, 2)}
            </Text>
          </View>
          <View style={styles.qRow}>
            <View style={styles.qLeft}>
              <Text style={styles.qLabel}>Special benefit</Text>
              <Text style={styles.qSub}>({pct.toFixed(2)}% of single instalment value)</Text>
            </View>
            <Text style={[styles.qVal, { color: colors.success }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
              {inr(q.benefit, 2)}
            </Text>
          </View>
          <View style={styles.hr} />
          <View style={styles.qRow}>
            <View style={styles.qLeft}>
              <Text style={[styles.qLabel, { color: colors.ink }]}>You can buy jewellery worth</Text>
              <Text style={styles.qSub}>(after {months} months)</Text>
            </View>
            <Text style={styles.qBig} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.55}>
              {inr(q.worth, 2)}
            </Text>
          </View>
        </View>

        <Pressable onPress={start} disabled={busy || !!payingId} style={({ pressed }) => [styles.startBtn, (pressed || busy) && { opacity: 0.85, transform: [{ scale: 0.99 }] }]} testID="scheme-start-button">
          <LinearGradient colors={[colors.goldBright, colors.gold, colors.goldDeep]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
          {busy || (payingId && mine.every((e) => e.id !== payingId)) ? (
            <ActivityIndicator color={colors.onGold} />
          ) : (
            <Text style={styles.startText}>{token ? (mine.length ? "Start another plan" : "Start Now") : "Sign in to Start"}</Text>
          )}
        </Pressable>
        <Text style={{ fontFamily: fonts.regular, fontSize: 12, color: colors.muted, textAlign: "center", marginTop: -4 }}>
          UPI AutoPay: pay the first instalment now; every next month is debited automatically. Cancel anytime.
        </Text>

        {benefits.length ? (
          <View style={styles.card}>
            <OrnateTitle title={`${scheme.name} benefits:`} />
            {benefits.map((b, i) => (
              <View key={i} style={styles.bullet}>
                <GemBullet />
                <RichText text={b} style={styles.bulletText} />
              </View>
            ))}
          </View>
        ) : null}

        {steps.length ? (
          <View style={styles.card}>
            <OrnateTitle title={`How ${scheme.name} works?`} />
            {steps.map((s, i) => (
              <View key={i} style={styles.bullet}>
                <GemBullet />
                <RichText text={`**Step ${i + 1}:** ${s.replace(/^\s*step\s*\d+\s*[:.-]\s*/i, "")}`} style={styles.bulletText} />
              </View>
            ))}
          </View>
        ) : null}

        {terms.length ? (
          <View style={{ gap: 12, marginTop: 4 }}>
            <Text style={styles.h2}>{scheme.name} Terms and Conditions</Text>
            {terms.map((t, i) => (
              <View key={i} style={styles.term}>
                <View style={styles.termDot} />
                <RichText text={`${i + 1}. ${t.replace(/^\s*\d+\s*[.)]\s*/, "")}`} style={styles.termText} />
              </View>
            ))}
          </View>
        ) : null}
      </KeyboardAwareScrollView>
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  errText: { fontFamily: fonts.medium, fontSize: 14, color: colors.muted, textAlign: "center" },
  h2: { fontFamily: fonts.displayBold, fontSize: 20, letterSpacing: -0.2, color: colors.ink },
  inputLabel: { fontFamily: fonts.semibold, fontSize: 14, color: colors.ink, marginBottom: 8 },
  amountBox: { flexDirection: "row", alignItems: "center", gap: 8, height: 56, borderRadius: 16, borderWidth: 1, borderColor: colors.goldHair, backgroundColor: colors.layer2DeepFill, paddingLeft: 16, paddingRight: 8 },
  rupee: { fontFamily: fonts.displayBold, fontSize: 22, color: colors.goldBright },
  amountInput: { flex: 1, minWidth: 0, fontFamily: fonts.displayBold, fontSize: 22, color: colors.ink, paddingVertical: 0 },
  stepBtn: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: colors.goldHair, backgroundColor: colors.goldFill, alignItems: "center", justifyContent: "center" },
  hint: { fontFamily: fonts.medium, fontSize: 12, color: colors.muted, marginTop: 6 },
  redeem: { borderRadius: 20, borderWidth: 1, borderColor: colors.goldHair, backgroundColor: colors.layer2FillB, padding: 16, gap: 12 },
  redeemTitle: { fontFamily: fonts.semibold, fontSize: 16, color: colors.ink },
  hr: { height: StyleSheet.hairlineWidth, backgroundColor: colors.goldHair },
  qRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  qLeft: { flex: 1, minWidth: 0 },
  qLabel: { fontFamily: fonts.semibold, fontSize: 14, color: colors.ink },
  qSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 2 },
  qVal: { fontFamily: fonts.displayBold, fontSize: 17, color: colors.goldBright, maxWidth: "52%", textAlign: "right" },
  qBig: { fontFamily: fonts.displayBold, fontSize: 21, color: colors.goldBright, maxWidth: "52%", textAlign: "right" },
  startBtn: { height: 54, borderRadius: 27, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  startText: { fontFamily: fonts.bold, fontSize: 17, color: colors.onGold, letterSpacing: 0.3 },
  card: { borderRadius: 22, borderWidth: 1, borderColor: colors.goldHairSoft, backgroundColor: colors.layer2FillB, padding: 16, gap: 14 },
  ornRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 2 },
  ornSide: { flex: 1, flexDirection: "row", alignItems: "center", gap: 3, minWidth: 24 },
  ornLine: { flex: 1, height: 1, backgroundColor: colors.goldHair },
  ornDotSm: { width: 5, height: 5, borderRadius: 3, borderWidth: 1, borderColor: colors.gold },
  ornDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.gold },
  ornTitle: { flexShrink: 1, maxWidth: "70%", fontFamily: fonts.displayBold, fontSize: 17, color: colors.goldBright, textAlign: "center" },
  bullet: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  gem: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.gold, alignItems: "center", justifyContent: "center", marginTop: 1 },
  bulletText: { flex: 1, fontFamily: fonts.regular, fontSize: 14, lineHeight: 21, color: colors.ink },
  term: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  termDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.gold, marginTop: 7 },
  termText: { flex: 1, fontFamily: fonts.regular, fontSize: 13.5, lineHeight: 21, color: colors.ink },
}));
