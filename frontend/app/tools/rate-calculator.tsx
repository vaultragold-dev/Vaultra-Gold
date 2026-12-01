import { Calculator, Coins, Gem, ReceiptText, RotateCcw, Share2, Sparkles } from "lucide-react-native";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, Share, Text, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { ScreenHeader } from "@/src/components/Header";
import { haptic } from "@/src/components/tools/haptics";
import { NumberField, Section, Segmented, inrFmt, num } from "@/src/components/tools/ToolKit";
import { Button } from "@/src/components/ui";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, themed } from "@/src/theme";

type Metal = "gold" | "silver";
type MakingType = "pct" | "per_gram" | "flat";
type Purity = { key: string; label: string; sub: string; factor: number };

const PURITIES: Record<Metal, Purity[]> = {
  gold: [
    { key: "24K", label: "24K", sub: "999", factor: 1 },
    { key: "22K", label: "22K", sub: "916", factor: 22 / 24 },
    { key: "18K", label: "18K", sub: "750", factor: 18 / 24 },
    { key: "14K", label: "14K", sub: "585", factor: 14 / 24 },
  ],
  silver: [
    { key: "999", label: "999", sub: "Fine", factor: 1 },
    { key: "925", label: "925", sub: "Sterling", factor: 0.925 },
  ],
};

const GST_RATE = 0.03;
const DEFAULT_HALLMARK = "45";

const r2 = (n: number) => Math.round(n * 100) / 100;
const grams3 = (n: number) => `${n.toFixed(3)} g`;

export default function RateCalculator() {
  const insets = useSafeAreaInsets();
  const { price, tenantName } = useApp();

  const [metal, setMetal] = useState<Metal>("gold");
  const [purityKey, setPurityKey] = useState("22K");
  const [gross, setGross] = useState("");
  const [less, setLess] = useState("");
  const [rate, setRate] = useState("");
  const [rateEdited, setRateEdited] = useState(false);
  const [wastage, setWastage] = useState("");
  const [makingType, setMakingType] = useState<MakingType>("pct");
  const [making, setMaking] = useState("");
  const [stone, setStone] = useState("");
  const [hallmark, setHallmark] = useState(DEFAULT_HALLMARK);

  const purity = PURITIES[metal].find((p) => p.key === purityKey) || PURITIES[metal][0];

  // Live rate per gram for the selected metal & purity (24K / 999 base from the shop's live price)
  const liveRate = useMemo(() => {
    if (!price || price.has_live === false) return 0;
    const base = metal === "gold" ? Number(price.buy || 0) : Number(price.silver?.buy || 0);
    return base > 0 ? r2(base * purity.factor) : 0;
  }, [price, metal, purity.factor]);

  // Auto-fill the rate until the customer types their own
  useEffect(() => {
    if (!rateEdited) setRate(liveRate ? liveRate.toFixed(2) : "");
  }, [liveRate, rateEdited]);

  const pickMetal = (m: Metal) => {
    setMetal(m);
    setPurityKey(m === "gold" ? "22K" : "925");
    setRateEdited(false);
  };

  const b = useMemo(() => {
    const g = num(gross);
    const l = num(less);
    const net = Math.max(0, g - l);
    const rt = num(rate);
    const metalValue = net * rt;
    const wastageValue = metalValue * (num(wastage) / 100);
    const m = num(making);
    const makingValue = makingType === "pct" ? metalValue * (m / 100) : makingType === "per_gram" ? net * m : m;
    const stoneValue = num(stone);
    const hallmarkValue = num(hallmark);
    const subtotal = metalValue + wastageValue + makingValue + stoneValue + hallmarkValue;
    const gst = subtotal * GST_RATE;
    const total = subtotal + gst;
    return {
      gross: g,
      less: l,
      net,
      rate: rt,
      metalValue,
      wastageValue,
      makingValue,
      stoneValue,
      hallmarkValue,
      subtotal,
      gst,
      total,
      perGram: net > 0 ? total / net : 0,
      lessTooBig: l > 0 && l >= g,
    };
  }, [gross, less, rate, wastage, making, makingType, stone, hallmark]);

  const reset = () => {
    haptic.del();
    setGross("");
    setLess("");
    setWastage("");
    setMaking("");
    setStone("");
    setHallmark(DEFAULT_HALLMARK);
    setMakingType("pct");
    setRateEdited(false);
    setRate(liveRate ? liveRate.toFixed(2) : "");
  };

  const makingLabel =
    makingType === "pct" ? `Making (${num(making) || 0}% of metal)` : makingType === "per_gram" ? `Making (${inrFmt(num(making))}/g)` : "Making (flat)";
  const metalName = `${metal === "gold" ? "Gold" : "Silver"} ${purity.label}${metal === "gold" ? ` (${purity.sub})` : purity.key === "925" ? " Sterling" : ""}`;

  const share = async () => {
    haptic.tap();
    const lines = [
      `${tenantName || "Jewellery"} — price estimate`,
      `${metalName}`,
      "",
      `Gross weight: ${grams3(b.gross)}`,
      b.less ? `Stone / less weight: ${grams3(b.less)}` : null,
      `Net weight: ${grams3(b.net)}`,
      `Rate: ${inrFmt(b.rate)}/g`,
      `Metal value: ${inrFmt(b.metalValue)}`,
      b.wastageValue ? `Wastage (${num(wastage)}%): ${inrFmt(b.wastageValue)}` : null,
      b.makingValue ? `${makingLabel}: ${inrFmt(b.makingValue)}` : null,
      b.stoneValue ? `Stone / diamond: ${inrFmt(b.stoneValue)}` : null,
      b.hallmarkValue ? `Hallmarking (HUID): ${inrFmt(b.hallmarkValue)}` : null,
      `Subtotal: ${inrFmt(b.subtotal)}`,
      `GST 3%: ${inrFmt(b.gst)}`,
      `Final price: ${inrFmt(b.total)}`,
      `Effective price per gram: ${inrFmt(b.perGram)}/g`,
      "",
      "Estimate only — final bill as per the store's weighing & rates on the day of purchase.",
    ].filter((x) => x !== null);
    try {
      await Share.share({ message: lines.join("\n"), title: "Jewellery price estimate" });
    } catch {
      // user cancelled / share unavailable
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }} testID="rate-calculator-screen">
      <GlassBackdrop />
      <ScreenHeader title="Rate Calculator" subtitle="Estimate your jewellery bill" showBack />
      <KeyboardAwareScrollView
        bottomOffset={40}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 14 }}
        showsVerticalScrollIndicator={false}
      >
        {/* Metal & purity */}
        <Section title="Metal & purity" icon={<Coins size={18} color={colors.gold} />}>
          <Segmented<Metal>
            value={metal}
            onChange={pickMetal}
            options={[
              { value: "gold", label: "Gold" },
              { value: "silver", label: "Silver" },
            ]}
            testID="calc-metal"
          />
          <View style={styles.purityRow}>
            {PURITIES[metal].map((p) => {
              const on = p.key === purity.key;
              return (
                <Pressable
                  key={p.key}
                  onPress={() => {
                    if (!on) haptic.select();
                    setPurityKey(p.key);
                    setRateEdited(false);
                  }}
                  style={[styles.purity, on && styles.purityOn]}
                  testID={`calc-purity-${p.key}`}
                >
                  <Text style={[styles.purityLabel, on && { color: colors.goldBright }]} numberOfLines={1}>{p.label}</Text>
                  <Text style={styles.puritySub} numberOfLines={1}>{p.sub}</Text>
                </Pressable>
              );
            })}
          </View>
        </Section>

        {/* Weight */}
        <Section title="Weight" icon={<Gem size={18} color={colors.gold} />}>
          <View style={styles.row2}>
            <NumberField label="Gross weight" value={gross} onChange={setGross} suffix="g" placeholder="0.000" testID="calc-gross" />
            <NumberField label="Stone / less weight" value={less} onChange={setLess} suffix="g" placeholder="0.000" testID="calc-less" />
          </View>
          <View style={styles.netRow}>
            <Text style={styles.netLabel}>Net weight</Text>
            <Text style={styles.netValue} numberOfLines={1} adjustsFontSizeToFit testID="calc-net">{grams3(b.net)}</Text>
          </View>
          {b.lessTooBig ? <Text style={styles.warn}>Stone / less weight cannot be equal to or more than the gross weight.</Text> : null}
        </Section>

        {/* Rate & charges */}
        <Section title="Rate & charges" icon={<Calculator size={18} color={colors.gold} />}>
          <NumberField
            label={`Rate per gram · ${metalName}`}
            value={rate}
            onChange={(v) => {
              setRate(v);
              setRateEdited(true);
            }}
            prefix={"\u20B9"}
            suffix="/g"
            maxDecimals={2}
            placeholder={liveRate ? liveRate.toFixed(2) : "Enter rate"}
            testID="calc-rate"
            hint={liveRate ? (rateEdited ? `Live rate: ${inrFmt(liveRate)}/g` : "Live rate auto-filled — you can edit it") : "Live rate unavailable — enter today's rate"}
            right={
              rateEdited && liveRate ? (
                <Pressable onPress={() => { haptic.select(); setRateEdited(false); }} hitSlop={8} testID="calc-use-live">
                  <Text style={styles.link}>Use live rate</Text>
                </Pressable>
              ) : liveRate ? (
                <View style={styles.liveBadge}>
                  <View style={styles.liveDot} />
                  <Text style={styles.liveText}>LIVE</Text>
                </View>
              ) : null
            }
          />
          <NumberField label="Wastage (optional)" value={wastage} onChange={setWastage} suffix="%" maxDecimals={2} testID="calc-wastage" hint="Charged on the metal value" />

          <View style={{ gap: 8 }}>
            <Text style={styles.fieldLabel}>Making charges</Text>
            <Segmented<MakingType>
              value={makingType}
              onChange={(v) => {
                setMakingType(v);
                setMaking("");
              }}
              options={[
                { value: "pct", label: "% of metal" },
                { value: "per_gram", label: "\u20B9 per gram" },
                { value: "flat", label: "Flat \u20B9" },
              ]}
              testID="calc-making-type"
            />
            <NumberField
              label={makingType === "pct" ? "Making charge %" : makingType === "per_gram" ? "Making charge per gram" : "Making charge (flat)"}
              value={making}
              onChange={setMaking}
              prefix={makingType === "pct" ? undefined : "\u20B9"}
              suffix={makingType === "pct" ? "%" : makingType === "per_gram" ? "/g" : undefined}
              maxDecimals={2}
              testID="calc-making"
            />
          </View>

          <View style={styles.row2}>
            <NumberField label="Stone / diamond charges" value={stone} onChange={setStone} prefix={"\u20B9"} maxDecimals={2} testID="calc-stone" />
            <NumberField label="Hallmarking (per piece)" value={hallmark} onChange={setHallmark} prefix={"\u20B9"} maxDecimals={2} testID="calc-hallmark" />
          </View>
        </Section>

        {/* Bill breakup */}
        <Section title="Price breakup" subtitle={metalName} icon={<ReceiptText size={18} color={colors.gold} />} testID="calc-bill">
          <View style={styles.bill}>
            <Line label="Net weight" value={grams3(b.net)} />
            <Line label="Rate per gram" value={`${inrFmt(b.rate)}/g`} />
            <Line label="Metal value" value={inrFmt(b.metalValue)} testID="calc-bill-metal" />
            <Line label={`Wastage (${num(wastage) || 0}%)`} value={inrFmt(b.wastageValue)} />
            <Line label={makingLabel} value={inrFmt(b.makingValue)} testID="calc-bill-making" />
            <Line label="Stone / diamond charges" value={inrFmt(b.stoneValue)} />
            <Line label="Hallmarking (HUID)" value={inrFmt(b.hallmarkValue)} />
            <View style={styles.billDiv} />
            <Line label="Subtotal" value={inrFmt(b.subtotal)} strong />
            <Line label="GST 3%" value={inrFmt(b.gst)} testID="calc-bill-gst" />
          </View>
          <View style={styles.totalBox}>
            <Text style={styles.totalLabel}>FINAL PRICE</Text>
            <Text style={styles.totalValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.45} testID="calc-total">{inrFmt(b.total)}</Text>
            <View style={styles.perGramRow}>
              <Sparkles size={13} color={colors.gold} />
              <Text style={styles.perGram} numberOfLines={1} adjustsFontSizeToFit>
                Effective price per gram: <Text style={{ color: colors.goldBright, fontFamily: fonts.bold }}>{inrFmt(b.perGram)}/g</Text>
              </Text>
            </View>
          </View>
          <Text style={styles.note}>
            GST is charged at 3% on the full value of the jewellery (metal, wastage, making, stones and hallmarking). This is an estimate; the final bill depends on the exact weight and the store's rate on the day of purchase.
          </Text>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Button title="Reset" variant="outline" icon={<RotateCcw size={16} color={colors.ink} />} style={{ flex: 1 }} onPress={reset} testID="calc-reset" />
            <Button title="Share breakup" icon={<Share2 size={16} color={colors.onGold} />} style={{ flex: 1.5 }} onPress={share} disabled={b.net <= 0} testID="calc-share" />
          </View>
        </Section>
      </KeyboardAwareScrollView>
    </View>
  );
}

function Line({ label, value, strong, testID }: { label: string; value: string; strong?: boolean; testID?: string }) {
  return (
    <View style={styles.line}>
      <Text style={[styles.lineLabel, strong && styles.lineStrong]} numberOfLines={2}>{label}</Text>
      <Text style={[styles.lineValue, strong && styles.lineStrong]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} testID={testID}>{value}</Text>
    </View>
  );
}

const styles = themed(() => ({
  purityRow: { flexDirection: "row", gap: 8 },
  purity: { flex: 1, minHeight: 54, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: colors.layer2DeepFill, borderWidth: 1, borderColor: colors.goldHairSoft, paddingHorizontal: 4 },
  purityOn: { backgroundColor: colors.goldFill, borderColor: colors.gold },
  purityLabel: { fontFamily: fonts.displayBold, fontSize: 16, color: colors.ink },
  puritySub: { fontFamily: fonts.medium, fontSize: 10.5, color: colors.muted, marginTop: 1 },
  row2: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  netRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 14, backgroundColor: colors.goldFill, borderWidth: 1, borderColor: colors.goldHair },
  netLabel: { fontFamily: fonts.semibold, fontSize: 13, color: colors.muted },
  netValue: { flexShrink: 1, fontFamily: fonts.displayBold, fontSize: 20, color: colors.goldBright },
  warn: { fontFamily: fonts.medium, fontSize: 12, color: colors.warning },
  fieldLabel: { fontFamily: fonts.semibold, fontSize: 12, letterSpacing: 0.3, color: colors.muted },
  link: { fontFamily: fonts.semibold, fontSize: 12, color: colors.goldBright, textDecorationLine: "underline" },
  liveBadge: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8, backgroundColor: colors.successTint },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.success },
  liveText: { fontFamily: fonts.bold, fontSize: 9.5, letterSpacing: 0.8, color: colors.success },
  bill: { gap: 2 },
  line: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingVertical: 6 },
  lineLabel: { flex: 1, fontFamily: fonts.regular, fontSize: 13.5, color: colors.muted },
  lineValue: { flexShrink: 1, maxWidth: "55%", fontFamily: fonts.semibold, fontSize: 14, color: colors.ink, textAlign: "right" },
  lineStrong: { fontFamily: fonts.bold, color: colors.ink, fontSize: 14.5 },
  billDiv: { height: 1, backgroundColor: colors.goldHairSoft, marginVertical: 6 },
  totalBox: { alignItems: "center", paddingVertical: 16, paddingHorizontal: 12, borderRadius: 18, backgroundColor: colors.goldFill, borderWidth: 1, borderColor: colors.goldHair },
  totalLabel: { fontFamily: fonts.semibold, fontSize: 11, letterSpacing: 1.8, color: colors.gold },
  totalValue: { alignSelf: "stretch", textAlign: "center", fontFamily: fonts.displayBold, fontSize: 36, color: colors.goldBright, marginTop: 4 },
  perGramRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6, maxWidth: "100%" },
  perGram: { flexShrink: 1, fontFamily: fonts.medium, fontSize: 12.5, color: colors.muted },
  note: { fontFamily: fonts.regular, fontSize: 11.5, lineHeight: 17, color: colors.mutedLight },
}));
