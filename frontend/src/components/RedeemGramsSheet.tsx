import { useRouter } from "expo-router";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { Button, Sheet } from "@/src/components/ui";
import { useToast } from "@/src/components/Toast";
import { grams as fmtGrams } from "@/src/format";
import { createPass, passStore } from "@/src/redeemPass";
import { useApp } from "@/src/store/AppContext";
import { useAppLock } from "@/src/store/AppLock";
import { colors, fonts, SLATE_BTN, slateOr, themed } from "@/src/theme";

/** Redeem vault grams as a coin or bar: confirm with the MPIN, get a one-time QR pass, collect at the store (the vault is debited there). */
export function RedeemGramsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { vault, refresh } = useApp();
  const toast = useToast();
  const router = useRouter();
  const { withMpin } = useAppLock();
  const [metal, setMetal] = useState<"gold" | "silver">("gold");
  const [val, setVal] = useState("1");
  const [form, setForm] = useState<"coin" | "bar">("coin");
  const bal = metal === "gold" ? (vault?.user.gold_grams ?? 0) : (vault?.user.silver_grams ?? 0);
  const minG = metal === "gold" ? 1 : 10;
  const g = parseFloat(val) || 0;
  const err = g < minG ? `Minimum ${minG} gram` : g > bal ? `You have only ${fmtGrams(bal)}` : "";

  const submit = async () => {
    if (err) return;
    const label = `${fmtGrams(g)} ${metal}`;
    onClose(); // the MPIN pad cannot draw above this sheet
    try {
      const pass = await withMpin((pin) => createPass(pin, { kind: "grams", metal, grams: g, form }), { sub: `Enter your MPIN to redeem ${label}` });
      if (!pass) return;
      passStore.put(pass);
      refresh();
      router.push({ pathname: "/redeem-pass", params: { id: pass.id } });
    } catch (e: any) {
      toast("error", "Could not start the redemption", e?.message);
    }
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={`Redeem ${metal === "gold" ? "Gold" : "Silver"} from vault`} testID="redeem-grams-sheet">
      <View style={{ flexDirection: "row", gap: 8, marginBottom: 12 }}>
        <Pressable
          onPress={() => { setMetal("gold"); setVal("1"); }}
          style={[styles.metalTab, metal === "gold" && styles.metalTabOn]}
          testID="redeem-metal-gold"
        >
          <Text style={[styles.metalTabText, metal === "gold" && styles.metalTabTextOn]}>24K Gold</Text>
        </Pressable>
        <Pressable
          onPress={() => { setMetal("silver"); setVal("10"); }}
          style={[styles.metalTab, metal === "silver" && styles.metalTabSilverOn]}
          testID="redeem-metal-silver"
        >
          <Text style={[styles.metalTabText, metal === "silver" && { color: "#1F2937", fontFamily: fonts.bold }]}>999 Silver</Text>
        </Pressable>
      </View>

      <Text style={styles.sub}>Available: {fmtGrams(bal)} · Minimum {minG} gram</Text>
      <View style={styles.forms}>
        {(["coin", "bar"] as const).map((f) => (
          <Pressable key={f} onPress={() => setForm(f)} style={[styles.form, form === f && styles.formOn]} testID={`redeem-form-${f}`}>
            <Text style={[styles.formText, form === f && styles.formTextOn]}>
              {f === "coin" ? (metal === "gold" ? "Gold Coin" : "Silver Coin") : (metal === "gold" ? "Gold Bar" : "Silver Bar")}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.inputRow}>
        <TextInput value={val} onChangeText={(t) => setVal(t.replace(/[^0-9.]/g, ""))} keyboardType="decimal-pad" style={styles.input} testID="redeem-grams-input" />
        <Text style={styles.unit}>grams</Text>
      </View>
      {err ? <Text style={styles.err} testID="redeem-grams-error">{err}</Text> : null}
      <Button title="Continue with MPIN" onPress={submit} disabled={!!err} size="lg" style={{ marginTop: 16 }} testID="redeem-grams-submit" />
      <Text style={styles.note}>You get a one-time QR code to show at the store. Your vault is debited only when the store hands over the metal.</Text>
    </Sheet>
  );
}

const styles = themed(() => ({
  sub: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted },
  metalTab: { flex: 1, minHeight: 40, borderRadius: 10, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceSecondary },
  metalTabOn: { backgroundColor: slateOr(SLATE_BTN.fill, colors.brandPrimary), borderColor: slateOr(SLATE_BTN.border, colors.brandPrimary) },
  metalTabSilverOn: { backgroundColor: "#E2E8F0", borderColor: "#94A3B8" },
  metalTabText: { fontFamily: fonts.medium, fontSize: 13, color: colors.muted },
  metalTabTextOn: { color: colors.onBrandPrimary, fontFamily: fonts.bold },
  forms: { flexDirection: "row", gap: 8, marginTop: 14 },
  form: { flex: 1, minHeight: 48, borderRadius: 14, borderWidth: 1, borderColor: colors.goldHairline, alignItems: "center", justifyContent: "center" },
  formOn: { backgroundColor: slateOr(SLATE_BTN.fill, colors.brandPrimary), borderColor: slateOr(SLATE_BTN.border, colors.brandPrimary) },
  formText: { fontFamily: fonts.semibold, fontSize: 14, color: colors.onSurface },
  formTextOn: { color: colors.onBrandPrimary },
  inputRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 14, borderWidth: 1, borderColor: colors.goldHairline, borderRadius: 14, paddingHorizontal: 16, minHeight: 56 },
  input: { flex: 1, minWidth: 0, fontFamily: fonts.bold, fontSize: 24, color: colors.onSurface },
  unit: { fontFamily: fonts.medium, fontSize: 14, color: colors.muted },
  err: { fontFamily: fonts.medium, fontSize: 12, color: colors.error, marginTop: 6 },
  note: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 12, textAlign: "center" },
}));
