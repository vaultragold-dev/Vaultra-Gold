import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Calculator, CalendarCheck, CalendarClock, CalendarRange, Crown, Pause, Play, Repeat, Trash2, Zap } from "lucide-react-native";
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
import { SIP_COMMON_DAYS, SIP_DEFAULT_RETURN, SIP_LAST_DAY, SIP_NET, SIP_YEAR_CHOICES, WEEKDAYS, firstSipDebit, shortInr, sipDayText, sipProjection } from "@/src/sipMath";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, radius, themed } from "@/src/theme";

const AMOUNTS = [500, 1000, 2500, 5000, 10000];
const FREQS = ["daily", "weekly", "monthly"] as const;
const ALL_DAYS = Array.from({ length: SIP_LAST_DAY }, (_, i) => i + 1);

export default function SipScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { token, user, tenant, price, refresh } = useApp();
  const [amount, setAmount] = useState(1000);
  const [freq, setFreq] = useState<(typeof FREQS)[number]>("monthly");
  const [metal, setMetal] = useState<"gold" | "silver">("gold");
  // Date of the later instalments, chosen by the customer (today's date to begin with)
  const [monthDay, setMonthDay] = useState(() => { const d = new Date().getDate(); return d <= SIP_LAST_DAY ? d : 1; });
  const [weekDay, setWeekDay] = useState(() => (new Date().getDay() + 6) % 7); // 0 = Monday
  const [allDays, setAllDays] = useState(false);
  const debitDay = freq === "monthly" ? monthDay : freq === "weekly" ? weekDay : undefined;
  const dayChoices = allDays ? ALL_DAYS : [...new Set([...SIP_COMMON_DAYS, monthDay])].sort((a, b) => a - b);
  const [horizon, setHorizon] = useState(5); // years shown in the projection
  const params = useLocalSearchParams<{ metal?: string; amount?: string; frequency?: string }>();
  useEffect(() => {
    if (params.metal === "silver" || params.metal === "gold") setMetal(params.metal);
  }, [params.metal]);
  useEffect(() => {
    // "Start this SIP" in the SIP calculator hands its amount and frequency over
    const a = Math.round(Number(params.amount));
    if (a > 0) setAmount(a);
    const f = FREQS.find((x) => x === params.frequency);
    if (f) setFreq(f);
  }, [params.amount, params.frequency]);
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
  const waiting = sips.some((x) => x.status === "cancelling" || x.status === "pending");
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [waiting, load]);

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

  const sipPaused = !!price?.offline || !!price?.rates_hidden || price?.has_live === false || price?.booking_enabled === false;
  const minInv = price?.min_investment ?? 500;
  const maxInv = price?.max_investment ?? 200000;
  const rate = sipPaused ? 0 : (metal === "silver" ? price?.silver?.buy : price?.buy);
  // Illustration only: what the instalments could be worth if the metal grows SIP_DEFAULT_RETURN % a year
  const proj = sipProjection(amount, freq, horizon, SIP_DEFAULT_RETURN);
  const projGrams = rate ? (proj.invested * SIP_NET) / rate : 0; // metal the same money buys at today's rate
  const investedShare = proj.value > 0 ? Math.max(0.04, Math.min(1, proj.invested / Math.max(proj.value, proj.invested))) : 1;

  const start = async () => {
    if (!token) return router.push("/login");
    if (sipPaused) {
      toast("info", "Booking paused", "Live rates or booking are currently turned off for this store.");
      return;
    }
    if (user?.kyc_status !== "approved" && price?.kyc_required_to_buy !== false && (await refresh())?.kyc_status !== "approved") {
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
      const r = await api("/sips", { method: "POST", body: { amount, frequency: freq, metal, tenant, debit_day: debitDay } });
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
      else if (r?.status === "cancelling") toast("info", "Cancellation in progress", r.message || "Debits are stopped. The SIP shows as cancelled once your bank confirms that AutoPay is revoked.");
      else if (r?.status === "cancelled") toast("success", "SIP cancelled", r.message || "UPI AutoPay mandate revoked. No further debits will be made.");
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
          {freq === "monthly" ? (
            <>
              <Text style={[styles.label, { marginTop: 16 }]}>Debit date (every month)</Text>
              <View style={styles.dayRow} testID="sip-days">
                {dayChoices.map((d) => (
                  <Pressable key={d} onPress={() => setMonthDay(d)} style={[styles.day, monthDay === d && styles.amtOn]} testID={`sip-day-${d}`}
                    accessibilityRole="button" accessibilityState={{ selected: monthDay === d }} accessibilityLabel={`Date ${d}`}>
                    <Text style={[styles.amtText, monthDay === d && { color: colors.ink }]}>{d}</Text>
                  </Pressable>
                ))}
                {allDays ? null : (
                  <Pressable onPress={() => setAllDays(true)} style={[styles.day, { paddingHorizontal: 12 }]} testID="sip-day-more" accessibilityRole="button">
                    <Text style={[styles.amtText, { color: colors.goldBright }]}>Other date</Text>
                  </Pressable>
                )}
              </View>
            </>
          ) : freq === "weekly" ? (
            <>
              <Text style={[styles.label, { marginTop: 16 }]}>Debit day (every week)</Text>
              <View style={styles.weekRow} testID="sip-weekdays">
                {WEEKDAYS.map((w, i) => (
                  <Pressable key={w} onPress={() => setWeekDay(i)} style={[styles.week, weekDay === i && styles.amtOn]} testID={`sip-weekday-${i}`}
                    accessibilityRole="button" accessibilityState={{ selected: weekDay === i }} accessibilityLabel={w}>
                    <Text style={[styles.amtText, { fontSize: 12 }, weekDay === i && { color: colors.ink }]}>{w.slice(0, 3)}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          ) : null}
          <View style={styles.when} testID="sip-when">
            <CalendarCheck size={16} color={colors.gold} strokeWidth={1.8} style={{ marginTop: 1 }} />
            <Text style={styles.whenText}>
              First instalment today.{" "}
              {freq === "daily" || debitDay === undefined ? "Then one every day." : (
                <>Next on <Text style={{ fontFamily: fonts.bold }} testID="sip-next-date">{shortDate(firstSipDebit(freq, debitDay).toISOString())}</Text>, then {sipDayText(freq, debitDay)}.</>
              )}{" "}Your bank may take up to a day more to debit.
            </Text>
          </View>
          <View style={styles.proj} testID="sip-projection">
            <View style={styles.projHead}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                <CalendarClock size={16} color={colors.gold} strokeWidth={1.8} />
                <Text style={styles.projTitle}>What it could become</Text>
              </View>
              <View style={styles.yearRow}>
                {SIP_YEAR_CHOICES.map((y) => (
                  <Pressable key={y} onPress={() => setHorizon(y)} style={[styles.yearChip, horizon === y && styles.yearChipOn]} testID={`sip-horizon-${y}`}>
                    <Text style={[styles.yearText, horizon === y && { color: colors.goldBright }]}>{y}Y</Text>
                  </Pressable>
                ))}
              </View>
            </View>
            <View style={styles.projStats}>
              <View style={{ flex: 1 }}>
                <Text style={styles.projLabel}>You invest</Text>
                <Text style={styles.projValue} numberOfLines={1} adjustsFontSizeToFit testID="sip-proj-invested">{shortInr(proj.invested)}</Text>
              </View>
              <View style={{ flex: 1, alignItems: "flex-end" }}>
                <Text style={styles.projLabel}>Could grow to</Text>
                <Text style={[styles.projValue, { color: colors.goldBright }]} numberOfLines={1} adjustsFontSizeToFit testID="sip-proj-value">{shortInr(proj.value)}</Text>
              </View>
            </View>
            <View style={styles.projBar}>
              <View style={{ flex: investedShare, backgroundColor: colors.muted }} />
              {proj.gain > 0 ? <View style={{ flex: 1 - investedShare, backgroundColor: colors.gold }} /> : null}
            </View>
            <Text style={styles.projText}>
              {inr(amount, 0)} {freq} for {horizon} {horizon === 1 ? "year" : "years"}
              {projGrams ? <> ≈ <Text style={{ fontFamily: fonts.bold }}>{grams(projGrams, 3)}</Text> of {metal === "silver" ? "999 silver" : "24K gold"} at today&apos;s rate</> : null}
            </Text>
            <Text style={styles.projNote}>
              Illustration at {SIP_DEFAULT_RETURN}% growth a year, after 3% GST. Not a promise: prices move up and down and past performance does not guarantee future returns.
            </Text>
            <Pressable onPress={() => router.push({ pathname: "/tools/sip-calculator", params: { metal, amount: String(amount), frequency: freq } })} style={styles.calcLink} testID="sip-open-calculator">
              <Calculator size={15} color={colors.goldBright} />
              <Text style={styles.calcLinkText}>Open SIP calculator · try your own amount, years and growth</Text>
            </Pressable>
          </View>
          <Button title={sipPaused ? "Booking currently paused" : token ? `Start ${metal === "silver" ? "Silver" : "Gold"} SIP` : "Sign in to start SIP"} disabled={sipPaused} loading={busy} onPress={start} icon={<Zap size={18} color={colors.onGold} />} testID="sip-start-button" />
          </LiquidGlass>
        </LiquidGlass>

        <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 12 }}>
          <Text style={styles.section}>Your SIPs</Text>
          {token ? (
            <Pressable onPress={() => router.push("/investments" as any)} hitSlop={8} style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingBottom: 3 }} accessibilityRole="button" testID="sip-investments-monthly">
              <CalendarRange size={15} color={colors.goldBright} />
              <Text style={{ fontFamily: fonts.semibold, fontSize: 13, color: colors.goldBright }}>Month-wise</Text>
            </Pressable>
          ) : null}
        </View>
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
                  {sipDayText(s.frequency, s.debit_day) ? <Text style={styles.sipMeta} testID={`sip-day-of-${s.id}`}>Debit {sipDayText(s.frequency, s.debit_day)}</Text> : null}
                </View>
                <StatusBadge status={s.status} testID={`sip-status-${s.id}`} />
              </View>
              <View style={styles.mandate} testID={`sip-mandate-${s.id}`}>
                <Text style={styles.mandateTitle}>UPI AutoPay · {s.status === "pending" ? "Waiting for approval" : s.status === "cancelling" ? "Cancelling · waiting for your bank" : autopay[s.id] === "active" ? (s.status === "active" ? "Active" : "Paused") : s.mandate_ref?.startsWith("TEST") ? "Test mode" : s.status === "active" ? "Active" : s.status === "paused" ? "Paused" : "Revoked"}</Text>
                <Text style={styles.sipMeta}>{s.status === "pending" ? "Finish the first payment and approve AutoPay in your UPI app" : s.status === "cancelling" ? (s.last_error || "Debits are stopped. This SIP shows as cancelled once your bank confirms that AutoPay is revoked.") : `Mandate ${s.mandate_ref || "—"}`}</Text>
                <Text style={styles.sipMeta}>
                  {s.status === "active" ? `Next auto-debit ${shortDate(s.next_run)} · ${inr(s.amount, 0)}` : s.status === "cancelling" ? "No further debits will be made · you can also cancel it in your UPI app → AutoPay" : s.status === "pending" ? "Nothing is debited until AutoPay is approved" : "Auto-debit paused"}
                </Text>
                {s.last_status === "waiting" ? <Text style={[styles.sipMeta, { color: colors.warning }]}>Debit waiting — will retry automatically</Text> : null}
                {s.last_run ? <Text style={styles.sipMeta}>Last debit {shortDate(s.last_run)} · {s.metal === "silver" ? "silver" : "gold"} credited automatically</Text> : null}
              </View>
              <View style={styles.sipActions}>
                {s.status === "cancelling" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    title="Check cancellation status"
                    onPress={() => act(`/sips/${s.id}`, "DELETE", "SIP cancelled")}
                    style={{ flex: 1 }}
                    testID={`sip-retry-cancel-${s.id}`}
                  />
                ) : s.status === "pending" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    title="Cancel this setup"
                    onPress={() => setCancelId(s.id)}
                    style={{ flex: 1 }}
                    testID={`sip-cancel-${s.id}`}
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
        <Text style={styles.emptyText}>
          Debits stop right away and we ask your bank to revoke the UPI AutoPay mandate. The SIP shows as cancelled as soon as the bank confirms it, usually within a few minutes. Your saved gold and silver stay safe in your vault.
        </Text>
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
  dayRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  day: { minWidth: 40, height: 40, borderRadius: 12, borderWidth: 1, borderColor: colors.layer3Border, backgroundColor: colors.layer3Fill, alignItems: "center", justifyContent: "center" },
  weekRow: { flexDirection: "row", gap: 5, marginTop: 8 },
  week: { flex: 1, height: 40, borderRadius: 12, borderWidth: 1, borderColor: colors.layer3Border, backgroundColor: colors.layer3Fill, alignItems: "center", justifyContent: "center" },
  when: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginTop: 12 },
  whenText: { flex: 1, fontFamily: fonts.regular, fontSize: 12.5, lineHeight: 18, color: colors.ink },
  seg: { flexDirection: "row", backgroundColor: colors.layer2DeepFill, borderRadius: 16, padding: 4, marginTop: 8, borderWidth: 1, borderColor: colors.layer2DeepBorder },
  segBtn: { flex: 1, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  segOn: { backgroundColor: colors.layer3ActiveFill, borderWidth: 1, borderColor: colors.layer3ActiveBorder },
  segText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.muted },
  proj: { gap: 10, backgroundColor: colors.layer2DeepFill, borderWidth: 1, borderColor: colors.layer2DeepBorder, borderRadius: 16, padding: 12, marginVertical: 16 },
  projHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  projTitle: { fontFamily: fonts.semibold, fontSize: 13, color: colors.ink },
  yearRow: { flexDirection: "row", gap: 6 },
  yearChip: { minWidth: 36, height: 28, paddingHorizontal: 8, borderRadius: 9, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.layer3Border, backgroundColor: colors.layer3Fill },
  yearChipOn: { backgroundColor: colors.layer3ActiveFill, borderColor: colors.layer3ActiveBorder },
  yearText: { fontFamily: fonts.semibold, fontSize: 12, color: colors.muted },
  projStats: { flexDirection: "row", gap: 12 },
  projLabel: { fontFamily: fonts.semibold, fontSize: 10.5, letterSpacing: 0.8, textTransform: "uppercase", color: colors.muted },
  projValue: { fontFamily: fonts.displayBold, fontSize: 22, letterSpacing: -0.2, color: colors.ink, marginTop: 2 },
  projBar: { flexDirection: "row", height: 8, borderRadius: 4, overflow: "hidden", backgroundColor: colors.layer3Fill },
  projText: { fontFamily: fonts.regular, fontSize: 13, color: colors.ink },
  projNote: { fontFamily: fonts.regular, fontSize: 11, lineHeight: 16, color: colors.mutedLight },
  calcLink: { flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 2 },
  calcLinkText: { flex: 1, fontFamily: fonts.semibold, fontSize: 12.5, color: colors.goldBright },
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
