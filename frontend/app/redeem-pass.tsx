import { useLocalSearchParams, useRouter } from "expo-router";
import { CircleCheck, CircleX, Clock, QrCode, ShieldCheck } from "lucide-react-native";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Platform, ScrollView, Text, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { ScreenHeader } from "@/src/components/Header";
import { useToast } from "@/src/components/Toast";
import { Button, Card, Row } from "@/src/components/ui";
import { dateTime, grams, inr, TENANT_NAME } from "@/src/format";
import { cancelPass, getPass, newPassCode, passStore, type RedeemPass } from "@/src/redeemPass";
import { useApp } from "@/src/store/AppContext";
import { useAppLock } from "@/src/store/AppLock";
import { useNoScreenshot } from "@/src/noScreenshot";
import { colors, fonts, radius, themed } from "@/src/theme";

const POLL_MS = 4000;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/**
 * The pass a customer shows at the store counter. The QR / code works once and for 10 minutes; a new one needs the
 * MPIN. The vault is debited only when the store confirms: this screen notices that within a few seconds.
 */
export default function RedeemPassScreen() {
  useNoScreenshot("redeem-pass"); // the live QR is as good as the gold: nobody may screenshot or screen-share it
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const { refresh, tenant } = useApp();
  const { withMpin } = useAppLock();
  const held = id ? passStore.get(id) : null;
  const [pass, setPass] = useState<RedeemPass | null>(held?.pass ?? null);
  const [codeUntil, setCodeUntil] = useState(held?.codeUntil ?? 0);
  const [now, setNow] = useState(Date.now());
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const told = useRef(false);

  const left = Math.max(0, Math.round((codeUntil - now) / 1000));
  const showCode = !!pass?.qr && pass.status === "active" && left > 0;

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const p = await getPass(id);
      setFailed(false);
      setPass((old) => ({ ...(old || {}), ...p, code: old?.code, qr: old?.qr } as RedeemPass)); // the server never repeats a code
      if (p.status === "used" && !told.current) {
        told.current = true;
        passStore.clear();
        refresh();
      }
    } catch {
      setFailed(true);
    }
  }, [id, refresh]);

  // Ask the server every few seconds while the pass is open, so "collected" shows the moment the store confirms.
  const status = pass?.status;
  useEffect(() => {
    load();
    if (status && status !== "active") return;
    const poll = setInterval(load, POLL_MS);
    return () => clearInterval(poll);
  }, [load, status]);

  // Leaving the screen forgets the code: showing it again needs the MPIN.
  useEffect(() => () => passStore.clear(), []);

  const freshCode = async () => {
    if (!id || busy) return;
    setBusy(true);
    try {
      const p = await withMpin((pin) => newPassCode(id, pin), { sub: "Enter your MPIN to show the QR code" });
      if (p) {
        passStore.put(p);
        setPass(p);
        setCodeUntil(Date.now() + (p.code_ttl || 600) * 1000);
      }
    } catch (e: any) {
      toast("error", "Could not show the code", e?.message);
      load();
    }
    setBusy(false);
  };

  const cancel = () => {
    const go = async () => {
      try {
        await cancelPass(String(id));
        passStore.clear();
        refresh();
        toast("success", "Pass cancelled", "Nothing was taken from your vault.");
        router.back();
      } catch (e: any) {
        toast("error", "Could not cancel", e?.message);
        load();
      }
    };
    if (Platform.OS === "web") return void go();
    Alert.alert("Cancel this pass?", "Nothing has been taken from your vault. You can start a new redemption any time.", [
      { text: "Keep pass", style: "cancel" },
      { text: "Cancel pass", style: "destructive", onPress: go },
    ]);
  };

  const store = TENANT_NAME[pass?.tenant || tenant] || "the store";
  const metal = pass?.metal === "silver" ? "silver" : "gold";

  return (
    <View style={styles.root} testID="redeem-pass-screen">
      <GlassBackdrop />
      <ScreenHeader title="Redeem pass" subtitle={pass ? pass.ref : undefined} showBack />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 16 }} showsVerticalScrollIndicator={false}>
        {!pass ? (
          <Card>
            {failed ? (
              <View style={{ gap: 12 }}>
                <Text style={styles.body}>Could not load this pass. Check your connection.</Text>
                <Button title="Try again" variant="outline" onPress={load} testID="redeem-pass-retry" />
              </View>
            ) : (
              <ActivityIndicator color={colors.brandPrimary} style={{ marginVertical: 24 }} />
            )}
          </Card>
        ) : pass.status === "used" ? (
          <Card testID="redeem-pass-used">
            <View style={styles.center}>
              <CircleCheck size={56} color={colors.success} />
              <Text style={styles.big}>Collected</Text>
              <Text style={[styles.body, { textAlign: "center" }]}>
                {grams(pass.grams)} {metal} left your vault when {store} handed over {pass.item}.
              </Text>
            </View>
            <Row label="Item" value={pass.item} />
            {pass.invoice_no ? <Row label="Invoice" value={pass.invoice_no} /> : null}
            {pass.used_at ? <Row label="Collected on" value={dateTime(pass.used_at)} /> : null}
            <Button title="Done" variant="dark" onPress={() => router.back()} style={{ marginTop: 16 }} testID="redeem-pass-done" />
          </Card>
        ) : pass.status !== "active" ? (
          <Card testID="redeem-pass-closed">
            <View style={styles.center}>
              <CircleX size={56} color={colors.muted} />
              <Text style={styles.big}>{pass.status === "expired" ? "Pass expired" : "Pass cancelled"}</Text>
              <Text style={[styles.body, { textAlign: "center" }]}>Nothing was taken from your vault. Start a new redemption when you are ready.</Text>
            </View>
            <Button title="Back" variant="dark" onPress={() => router.back()} style={{ marginTop: 16 }} testID="redeem-pass-back" />
          </Card>
        ) : (
          <>
            <Card>
              {showCode ? (
                <View style={styles.center} testID="redeem-pass-code-box">
                  <Text style={styles.eyebrow}>SHOW THIS AT THE COUNTER</Text>
                  {/* always black on white with a clear margin, so any scanner reads it in any app theme */}
                  <View style={styles.qrBox}>
                    <QRCode value={pass.qr} size={220} ecl="M" color="#000000" backgroundColor="#FFFFFF" />
                  </View>
                  <Text style={styles.code} selectable={false} testID="redeem-pass-code">{pass.code}</Text>
                  <View style={styles.timer}>
                    <Clock size={14} color={left <= 60 ? colors.error : colors.muted} />
                    <Text style={[styles.timerText, left <= 60 && { color: colors.error }]} testID="redeem-pass-timer">Valid for {mmss(left)}</Text>
                  </View>
                </View>
              ) : (
                <View style={styles.center} testID="redeem-pass-locked">
                  <QrCode size={56} color={colors.brandSecondary} />
                  <Text style={styles.big}>Your pass is ready</Text>
                  <Text style={[styles.body, { textAlign: "center" }]}>
                    {pass.qr ? "That code has expired. " : ""}Show the QR code when you are at the counter of {store}. It works for 10 minutes.
                  </Text>
                  <Button title="Show QR code" onPress={freshCode} loading={busy} style={{ marginTop: 16, alignSelf: "stretch" }} testID="redeem-pass-show" />
                </View>
              )}
            </Card>

            <Card>
              <Row label="Collecting" value={pass.item} />
              <Row label={`${metal === "silver" ? "Silver" : "Gold"} that will leave your vault`} value={grams(pass.grams)} bold />
              {pass.making_charges ? <Row label="Making charges (pay at the store)" value={inr(pass.making_charges, 0)} /> : null}
              {pass.expires_at ? <Row label="Collect before" value={dateTime(pass.expires_at)} /> : null}
              <View style={styles.note}>
                <ShieldCheck size={16} color={colors.success} />
                <Text style={styles.noteText}>
                  Your vault is debited only when the store scans this code and hands over the item. The code works once. Do not share a
                  screenshot of it with anyone.
                </Text>
              </View>
              {failed ? <Text style={[styles.body, { marginTop: 8 }]}>No connection: this screen will update when you are back online.</Text> : null}
            </Card>

            <Button title="Cancel this pass" variant="ghost" onPress={cancel} testID="redeem-pass-cancel" />
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  center: { alignItems: "center", paddingVertical: 8, gap: 8, marginBottom: 8 },
  eyebrow: { fontFamily: fonts.bold, fontSize: 11, letterSpacing: 1.6, color: colors.muted },
  qrBox: { backgroundColor: "#FFFFFF", padding: 16, borderRadius: radius.md, marginTop: 4 },
  code: { fontFamily: fonts.bold, fontSize: 26, letterSpacing: 3, color: colors.ink, marginTop: 8, fontVariant: ["tabular-nums"] },
  timer: { flexDirection: "row", alignItems: "center", gap: 6 },
  timerText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.muted, fontVariant: ["tabular-nums"] },
  big: { fontFamily: fonts.displayBold, fontSize: 22, color: colors.ink, marginTop: 4 },
  body: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 19, color: colors.muted },
  note: { flexDirection: "row", gap: 8, alignItems: "flex-start", backgroundColor: colors.successTint, padding: 12, borderRadius: radius.md, marginTop: 12 },
  noteText: { flex: 1, fontFamily: fonts.medium, fontSize: 12, lineHeight: 17, color: colors.success },
}));
