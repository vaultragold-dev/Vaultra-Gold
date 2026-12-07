import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { CalendarClock, Crown, Pause, Play, Repeat, Trash2, Zap } from "lucide-react-native";
import React, { useCallback, useEffect, useState } from "react";
import { Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { LiquidGlass } from "@/src/components/Glass";
import { api } from "@/src/api";
import { ScreenHeader } from "@/src/components/Header";
import { useToast } from "@/src/components/Toast";
import { Button, Card, Sheet, StatusBadge } from "@/src/components/ui";
import { grams, inr, shortDate } from "@/src/format";
import { MySchemeCard, SchemeBanner, confirmCancelScheme, payInstalment, type Enrollment, type Scheme } from "@/src/components/SchemeCard";
import { payInApp } from "@/src/payFlow";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, radius, themed } from "@/src/theme";

const AMOUNTS = [500, 1000, 2500, 5000, 10000];
const FREQS = ["daily", "weekly", "monthly"] as const;
const PER_YEAR = { daily: 365, weekly: 52, monthly: 12 };

export default function SipScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { token, user, tenant, price, refresh } = useApp();
  const [amount, setAmount] = useState(1000);
  const [freq, setFreq] = useState<(typeof FREQS)[number]>("monthly");
  const [metal, setMetal] = useState<"gold" | "silver">("gold");
  const params = useLocalSearchParams<{ metal?: string }>();
  useEffect(() => {
    if (params.metal === "silver" || params.metal === "gold") setMetal(params.metal);
  }, [params.metal]);
  const [sips, setSips] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const bottomChrome = Math.max(insets.bottom, 12) + 72; // room for the floating glass tab bar

  const load = useCallback(async () => {
    if (!token) return setSips([]);
    try {
      setSips(await api("/sips"));
    } catch {}
  }, [token]);
  useEffect(() => {
    load();
  }, [load]);

  // ── Gold Schemes (shop instalment plans) ──
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [schemesLoaded, setSchemesLoaded] = useState(false);
  const [enrollments, setEnrollments] = useState<Enrollment[]>([]);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [autopay, setAutopay] = useState<Record<string, string>>({});

  const loadSchemes = useCallback(async () => {
    const jobs: Promise<unknown>[] = [];
    if (tenant) {
      jobs.push(
        api<{ schemes: Scheme[] }>(`/schemes?jeweller_id=${encodeURIComponent(tenant)}`, { auth: "none" })
          .then((r) => setSchemes(r?.schemes || []))
          .catch(() => {})
      );
    }
    if (token) {
      jobs.push(
        api<{ enrollments: Enrollment[] }>("/me/schemes")
          .then((r) => setEnrollments(r?.enrollments || []))
          .catch(() => {})
      );
      jobs.push(
        api<{ status: Record<string, string> }>("/me/autopay")
          .then((r) => setAutopay(r?.status || {}))
          .catch(() => {})
      );
    } else setEnrollments([]);
    await Promise.all(jobs);
    setSchemesLoaded(true);
  }, [tenant, token]);

  useFocusEffect(
    useCallback(() => {
      loadSchemes();
    }, [loadSchemes])
  );

  const payScheme = async (e: Enrollment) => {
    setPayingId(e.id);
    try {
      const r = await payInstalment(e.id);
      await loadSchemes();
      if (r.provider === "mock") toast("success", "Instalment paid", `Instalment ${r.installment_no} of ${e.months} · ${inr(r.amount, 0)}`);
      else toast("info", "Payment submitted", "Your plan updates as soon as the bank confirms");
    } catch (err: any) {
      toast("error", "Could not start payment", err.message);
    } finally {
      setPayingId(null);
    }
  };

  const yearly = amount * PER_YEAR[freq];
  const sipPaused = !!price?.offline || !!price?.rates_hidden || price?.has_live === false || price?.booking_enabled === false;
  const minInv = price?.min_investment ?? 500;
  const maxInv = price?.max_investment ?? 200000;
  const rate = sipPaused ? 0 : (metal === "silver" ? price?.silver?.buy : price?.buy);
  const yearlyGrams = rate ? (yearly * 0.97) / rate : 0; // after 3% GST

  const start = async () => {
    if (!token) return router.push("/login");
    if (sipPaused) {
      toast("info", "Booking paused", "Live rates or booking are currently turned off for this store.");
      return;
    }
    if (user?.kyc_status !== "approved" && price?.kyc_required_to_buy !== false) {
      toast("info", "KYC Required", "Please complete and submit your KYC in Profile before starting a SIP.");
      router.push("/profile");
      return;
    }
    if (amount < minInv) {
      toast("info", `Minimum investment is ₹${minInv.toLocaleString("en-IN")}`);
      return;
    }
    if (amount > maxInv) {
      toast("info", `Maximum per order is ₹${maxInv.toLocaleString("en-IN")}`);
      return;
    }
    setBusy(true);
    try {
      const r = await api("/sips", { method: "POST", body: { amount, frequency: freq, metal, tenant } });
      if (r.checkout_url) {
        // Real UPI AutoPay: pay the first instalment and approve the mandate in the UPI app
        const res = await payInApp(r.checkout_url);
        if (res === "success") toast("success", "SIP started", "First instalment received. Future instalments debit automatically through UPI AutoPay.");
        else if (res === "pending") toast("info", "Payment is being confirmed", "Your SIP starts as soon as the bank confirms. Nothing is credited before that.");
        else toast("info", "SIP not started", "The payment was not completed, so no SIP was set up and no money was taken.");
      } else {
        toast("success", `${metal === "silver" ? "Silver" : "Gold"} SIP activated`, `Test mode (store has no payment gateway) · ${grams(r.grams_accumulated, 4)} added`);
      }
      load();
      refresh();
      loadSchemes();
    } catch (e: any) {
      toast("error", "Could not start SIP", e.message);
    } finally {
      setBusy(false);
    }
  };

  const act = async (path: string, method: string, msg: string) => {
    try {
      const r = await api(path, { method });
      if (r?.status === "processing") toast("success", "Debit requested", r.message);
      else if (r?.status === "cancelling") toast("info", "Confirming AutoPay cancel", r.message || "Auto-debit is blocked while your bank confirms mandate revocation.");
      else toast("success", msg, r?.grams ? `+${grams(r.grams)} added to vault` : r?.message);
      load();
      refresh();
    } catch (e: any) {
      toast("error", "Action failed", e.message);
    }
  };

  return (
    <View style={styles.root} testID="sip-screen">
      <GlassBackdrop />
      <ScreenHeader title="Auto SIP" subtitle={`Build your ${metal} savings on autopilot`} showBack />
      <KeyboardAwareScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: bottomChrome + 24, gap: 16 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await Promise.all([load(), loadSchemes()]); setRefreshing(false); }} />}
      >
        <LiquidGlass layer={1} radius={28} innerStyle={{ padding: 10 }} testID="sip-create-card">
          <LiquidGlass layer={2} radius={22} innerStyle={{ padding: 16 }}>
          <View style={[styles.seg, { marginTop: 0, marginBottom: 16 }]}>
            {(["gold", "silver"] as const).map((m) => (
              <Pressable key={m} onPress={() => setMetal(m)} style={[styles.segBtn, metal === m && styles.segOn]} testID={`sip-metal-${m}`}>
                <Text style={[styles.segText, metal === m && { color: colors.ink }]}>{m === "gold" ? "Gold SIP" : "Silver SIP"}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.label}>Installment amount</Text>
          <Text style={styles.big} testID="sip-amount">{inr(amount, 0)}</Text>
          <View style={styles.wrapRow}>
            {AMOUNTS.map((a) => (
              <Pressable key={a} onPress={() => setAmount(a)} style={[styles.amt, amount === a && styles.amtOn]} testID={`sip-amount-${a}`}>
                <Text style={[styles.amtText, amount === a && { color: colors.ink }]}>₹{a.toLocaleString("en-IN")}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={[styles.label, { marginTop: 16 }]}>Frequency</Text>
          <View style={styles.seg}>
            {FREQS.map((f) => (
              <Pressable key={f} onPress={() => setFreq(f)} style={[styles.segBtn, freq === f && styles.segOn]} testID={`sip-freq-${f}`}>
                <Text style={[styles.segText, freq === f && { color: colors.ink }]}>{f[0].toUpperCase() + f.slice(1)}</Text>
              </Pressable>
            ))}
          </View>
          <View style={styles.proj}>
            <CalendarClock size={18} color={colors.gold} strokeWidth={1.8} />
            <Text style={styles.projText}>
              In 1 year you&apos;ll save {inr(yearly, 0)} ≈ <Text style={{ fontFamily: fonts.bold }}>{grams(yearlyGrams, 3)}</Text> of {metal === "silver" ? "999 silver" : "24K gold"}
            </Text>
          </View>
          <Button title={sipPaused ? "Booking currently paused" : token ? `Start ${metal === "silver" ? "Silver" : "Gold"} SIP` : "Sign in to start SIP"} disabled={sipPaused} loading={busy} onPress={start} icon={<Zap size={18} color={colors.onGold} />} testID="sip-start-button" />
          </LiquidGlass>
        </LiquidGlass>

        <Text style={styles.section}>Your SIPs</Text>
        {sips.length === 0 ? (
          <View style={styles.empty} testID="sip-empty">
            <Repeat size={28} color={colors.mutedLight} />
            <Text style={styles.emptyText}>{token ? "No active SIPs yet. Start one above." : "Sign in to see your SIPs."}</Text>
          </View>
        ) : (
          sips.map((s) => (
            <Card key={s.id} testID={`sip-card-${s.id}`}>
              <View style={styles.sipHead}>
                <View>
                  <Text style={styles.sipAmt}>
                    {inr(s.amount, 0)} <Text style={styles.sipFreq}>/ {s.frequency} · {s.metal === "silver" ? "Silver" : "Gold"}</Text>
                  </Text>
                  <Text style={styles.sipMeta}>
                    {s.installments} {s.installments === 1 ? "installment" : "installments"} · {grams(s.grams_accumulated)} saved
                  </Text>
                </View>
                <StatusBadge status={s.status} testID={`sip-status-${s.id}`} />
              </View>
              <View style={styles.mandate} testID={`sip-mandate-${s.id}`}>
                <Text style={styles.mandateTitle}>UPI AutoPay · {s.status === "pending" ? "Waiting for approval" : s.status === "cancelling" ? "Revoking mandate with bank…" : autopay[s.id] === "active" ? (s.status === "active" ? "Active" : "Paused") : s.mandate_ref?.startsWith("TEST") ? "Test mode" : s.status === "active" ? "Active" : s.status === "paused" ? "Paused" : "Revoked"}</Text>
                <Text style={styles.sipMeta}>{s.status === "pending" ? "Finish the first payment and approve AutoPay in your UPI app" : s.status === "cancelling" ? "Auto-debit is blocked. Confirming NPCI/UPI mandate cancellation (you can also cancel in GPay/PhonePe AutoPay)." : `Mandate ${s.mandate_ref || "—"}`}</Text>
                <Text style={styles.sipMeta}>
                  {s.status === "active" ? `Next auto-debit ${shortDate(s.next_run)} · ${inr(s.amount, 0)}` : s.status === "cancelling" ? "No future debits will be charged" : "Auto-debit paused"}
                </Text>
                {s.last_status === "waiting" ? <Text style={[styles.sipMeta, { color: colors.warning }]}>Debit waiting — will retry automatically</Text> : null}
                {s.last_run ? <Text style={styles.sipMeta}>Last debit {shortDate(s.last_run)} · {s.metal === "silver" ? "silver" : "gold"} credited automatically</Text> : null}
              </View>
              <View style={styles.sipActions}>
                {s.status === "cancelling" ? (
                  <Button
                    size="sm"
                    variant="danger"
                    title="Retry Mandate Cancel"
                    onPress={() => act(`/sips/${s.id}`, "DELETE", "SIP cancelled")}
                    style={{ flex: 1 }}
                    testID={`sip-retry-cancel-${s.id}`}
                  />
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="gold"
                      title="Pay extra now"
                      disabled={s.status !== "active" || sipPaused}
                      onPress={() => act(`/sips/${s.id}/run`, "POST", "SIP installment paid")}
                      style={{ flex: 1 }}
                      testID={`sip-run-${s.id}`}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      title={s.status === "active" ? "Pause" : "Resume"}
                      icon={s.status === "active" ? <Pause size={14} color={colors.onSurface} /> : <Play size={14} color={colors.onSurface} />}
                      onPress={() => act(`/sips/${s.id}/toggle`, "POST", s.status === "active" ? "SIP paused" : "SIP resumed")}
                      style={{ flex: 1 }}
                      testID={`sip-toggle-${s.id}`}
                    />
                    <Pressable onPress={() => setCancelId(s.id)} style={styles.trash} testID={`sip-cancel-${s.id}`}>
                      <Trash2 size={18} color={colors.error} />
                    </Pressable>
                  </>
                )}
              </View>
            </Card>
          ))
        )}

        {/* ── Gold Schemes ── */}
        {enrollments.length > 0 ? (
          <>
            <Text style={styles.section}>My Schemes</Text>
            {enrollments.map((e) => (
              <MySchemeCard key={e.id} e={e} paying={payingId === e.id} onPay={() => payScheme(e)} autopay={autopay[e.id]} onCancel={async () => { if (await confirmCancelScheme(e)) { toast("success", "Scheme cancelled", "AutoPay is stopped"); loadSchemes(); } }} testID={`my-scheme-${e.id}`} />
            ))}
          </>
        ) : null}
        {schemes.length > 0 || !schemesLoaded ? (
          <View style={styles.schemesHead}>
            <Crown size={20} color={colors.goldBright} strokeWidth={1.8} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.section, { marginTop: 0 }]}>Gold Schemes</Text>
              <Text style={styles.sipMeta}>Pay monthly, get a special benefit on your jewellery</Text>
            </View>
          </View>
        ) : null}
        {schemes.map((s) => (
          <SchemeBanner key={s.id} scheme={s} onPress={() => router.push({ pathname: "/scheme/[id]", params: { id: s.id } })} testID={`scheme-card-${s.id}`} />
        ))}
      </KeyboardAwareScrollView>
      <Sheet visible={!!cancelId} onClose={() => setCancelId(null)} title="Cancel this SIP?" testID="sip-cancel-sheet">
        <Text style={styles.emptyText}>Your accumulated gold stays safe in your vault. The UPI AutoPay mandate will be revoked.</Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 16, marginBottom: 8 }}>
          <Button title="Keep SIP" variant="outline" onPress={() => setCancelId(null)} style={{ flex: 1 }} testID="sip-cancel-keep" />
          <Button
            title="Cancel SIP"
            variant="danger"
            style={{ flex: 1 }}
            testID="sip-cancel-confirm"
            onPress={() => {
              const id = cancelId;
              setCancelId(null);
              act(`/sips/${id}`, "DELETE", "SIP cancelled");
            }}
          />
        </View>
      </Sheet>
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  label: { fontFamily: fonts.semibold, fontSize: 10.5, color: colors.muted, textTransform: "uppercase", letterSpacing: 1.2 },
  big: { fontFamily: fonts.displayBold, fontSize: 36, letterSpacing: -0.4, color: colors.goldBright, marginTop: 4 },
  wrapRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  amt: { height: 36, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.layer3Border, backgroundColor: colors.layer3Fill, justifyContent: "center" },
  amtOn: { backgroundColor: colors.layer3ActiveFill, borderColor: colors.layer3ActiveBorder },
  amtText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.ink },
  seg: { flexDirection: "row", backgroundColor: colors.layer2DeepFill, borderRadius: 16, padding: 4, marginTop: 8, borderWidth: 1, borderColor: colors.layer2DeepBorder },
  segBtn: { flex: 1, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  segOn: { backgroundColor: colors.layer3ActiveFill, borderWidth: 1, borderColor: colors.layer3ActiveBorder },
  segText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.muted },
  proj: { flexDirection: "row", gap: 8, alignItems: "center", backgroundColor: colors.layer2DeepFill, borderWidth: 1, borderColor: colors.layer2DeepBorder, borderRadius: 16, padding: 12, marginVertical: 16 },
  projText: { flex: 1, fontFamily: fonts.regular, fontSize: 13, color: colors.ink },
  section: { fontFamily: fonts.displayBold, fontSize: 22, letterSpacing: -0.2, color: colors.onSurface, marginTop: 8 },
  schemesHead: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 12 },
  empty: { alignItems: "center", gap: 8, padding: 24 },
  emptyText: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: "center" },
  sipHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 6 },
  sipAmt: { fontFamily: fonts.displayBold, fontSize: 22, color: colors.goldBright, letterSpacing: -0.2 },
  sipFreq: { fontFamily: fonts.medium, fontSize: 13, color: colors.muted },
  sipMeta: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 2 },
  mandate: { marginTop: 12, padding: 12, borderRadius: radius.md, backgroundColor: colors.brandTertiary, borderWidth: 1, borderColor: colors.goldHairline },
  mandateTitle: { fontFamily: fonts.bold, fontSize: 13, color: colors.onBrandTertiary },
  sipActions: { flexDirection: "row", gap: 8, marginTop: 12, alignItems: "center" },
  trash: { width: 40, height: 40, borderRadius: radius.md, borderWidth: 1, borderColor: colors.errorTint, alignItems: "center", justifyContent: "center" },
}));
