import { useLocalSearchParams, useRouter } from "expo-router";
import { CalendarClock, Info, PiggyBank, TrendingUp, Zap } from "lucide-react-native";
import React, { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { ScreenHeader } from "@/src/components/Header";
import { haptic } from "@/src/components/tools/haptics";
import { NumberField, Section, Segmented, Slider, Stat, inrFmt, num, toolStyles } from "@/src/components/tools/ToolKit";
import { Button } from "@/src/components/ui";
import { SIP_DEFAULT_RETURN, SIP_RETURN_CHOICES, shortInr, sipProjection, sipYearly, type SipFreq } from "@/src/sipMath";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, themed } from "@/src/theme";

type Metal = "gold" | "silver";
const YEAR_CHIPS = [1, 3, 5, 10, 15, 20];
const STEP_UPS = [0, 5, 10, 15];

/** SIP calculator: "if I put in ₹X every month for N years, what could it become?" - an illustration, never a promise. */
export default function SipCalculator() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { price } = useApp();
  const params = useLocalSearchParams<{ metal?: string; amount?: string; frequency?: string }>();

  const [metal, setMetal] = useState<Metal>(params.metal === "silver" ? "silver" : "gold");
  const [amount, setAmount] = useState(params.amount && Number(params.amount) > 0 ? String(Math.round(Number(params.amount))) : "1000");
  const [freq, setFreq] = useState<SipFreq>(params.frequency === "daily" || params.frequency === "weekly" ? params.frequency : "monthly");
  const [years, setYears] = useState(5);
  const [rate, setRate] = useState(SIP_DEFAULT_RETURN);
  const [stepUp, setStepUp] = useState(0);

  const amt = Math.min(num(amount), 10000000);
  const p = useMemo(() => sipProjection(amt, freq, years, rate, stepUp), [amt, freq, years, rate, stepUp]);
  const table = useMemo(() => {
    const all = sipYearly(amt, freq, years, rate, stepUp);
    // long plans: show a readable handful of milestones instead of 30 rows
    return all.length <= 6 ? all : all.filter((r) => r.year === 1 || r.year % 5 === 0 || r.year === years);
  }, [amt, freq, years, rate, stepUp]);

  const live = !!price && price.has_live !== false && !price.offline && !price.rates_hidden;
  const perGram = live ? Number((metal === "silver" ? price?.silver?.buy : price?.buy) || 0) : 0;
  const gramsToday = perGram > 0 ? (p.invested - p.gst) / perGram : 0;
  const metalName = metal === "silver" ? "999 silver" : "24K gold";
  const minInv = price?.min_investment ?? 500;
  const investedShare = p.value > 0 ? Math.max(0.04, Math.min(1, p.invested / Math.max(p.value, p.invested))) : 1;
  const canStart = amt >= minInv;

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }} testID="sip-calculator-screen">
      <GlassBackdrop />
      <ScreenHeader title="SIP Calculator" subtitle="See what regular saving could become" showBack />
      <KeyboardAwareScrollView
        bottomOffset={40}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 14 }}
        showsVerticalScrollIndicator={false}
      >
        <Section title="Your SIP" icon={<PiggyBank size={18} color={colors.gold} />}>
          <Segmented<Metal>
            value={metal}
            onChange={setMetal}
            options={[
              { value: "gold", label: "Gold" },
              { value: "silver", label: "Silver" },
            ]}
            testID="sipcalc-metal"
          />
          <NumberField label="Instalment amount" value={amount} onChange={setAmount} prefix="₹" placeholder="1000" maxDecimals={0} hint={`Minimum ₹${minInv.toLocaleString("en-IN")} · GST of 3% is included in every instalment`} testID="sipcalc-amount" />
          <Segmented<SipFreq>
            value={freq}
            onChange={setFreq}
            options={[
              { value: "daily", label: "Daily" },
              { value: "weekly", label: "Weekly" },
              { value: "monthly", label: "Monthly" },
            ]}
            testID="sipcalc-freq"
          />
        </Section>

        <Section title="How long" subtitle={`${years} ${years === 1 ? "year" : "years"}`} icon={<CalendarClock size={18} color={colors.gold} />}>
          <ChipLine values={YEAR_CHIPS} value={years} onPick={setYears} label={(v) => `${v}Y`} testID="sipcalc-years" />
          <Slider value={years} min={1} max={30} step={1} onChange={setYears} testID="sipcalc-years-slider" />
        </Section>

        <Section title="Assumed growth" subtitle={`${rate}% a year · your own assumption`} icon={<TrendingUp size={18} color={colors.gold} />}>
          <ChipLine values={SIP_RETURN_CHOICES} value={rate} onPick={setRate} label={(v) => `${v}%`} testID="sipcalc-rate" />
          <Slider value={rate} min={1} max={25} step={0.5} onChange={setRate} testID="sipcalc-rate-slider" />
          <Text style={styles.fieldLabel}>Raise my instalment every year by</Text>
          <ChipLine values={STEP_UPS} value={stepUp} onPick={setStepUp} label={(v) => (v === 0 ? "No" : `${v}%`)} testID="sipcalc-stepup" />
        </Section>

        <Section title="What it could become" icon={<Zap size={18} color={colors.gold} />} testID="sipcalc-result">
          <View style={styles.totalBox}>
            <Text style={styles.totalLabel}>ESTIMATED VALUE AFTER {years} {years === 1 ? "YEAR" : "YEARS"}</Text>
            <Text style={styles.totalValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} testID="sipcalc-value">{inrFmt(p.value, 0)}</Text>
            <Text style={styles.totalSub}>if {metalName} grows {rate}% a year</Text>
          </View>
          <View style={styles.bar} accessibilityLabel="Invested amount compared with estimated gain">
            <View style={[styles.barInvested, { flex: investedShare }]} />
            {p.gain > 0 ? <View style={[styles.barGain, { flex: 1 - investedShare }]} /> : null}
          </View>
          <View style={styles.legend}>
            <View style={styles.legendItem}><View style={[styles.dot, { backgroundColor: colors.muted }]} /><Text style={styles.legendText}>You invest</Text></View>
            <View style={styles.legendItem}><View style={[styles.dot, { backgroundColor: colors.gold }]} /><Text style={styles.legendText}>Estimated gain</Text></View>
          </View>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Stat label="You invest" value={shortInr(p.invested)} testID="sipcalc-invested" />
            <Stat label={p.gain >= 0 ? "Estimated gain" : "Estimated loss"} value={shortInr(p.gain)} testID="sipcalc-gain" />
          </View>
          <Text style={styles.line}>
            {p.instalments.toLocaleString("en-IN")} instalments · GST inside them {inrFmt(p.gst, 0)}
            {gramsToday > 0 ? ` · at today's rate that buys about ${gramsToday.toFixed(gramsToday < 10 ? 3 : 2)} g of ${metalName}` : ""}
          </Text>

          {table.length > 1 ? (
            <View style={toolStyles.table} testID="sipcalc-table">
              <View style={[toolStyles.tr, { borderTopWidth: 0 }]}>
                <Text style={[styles.th, { flex: 0.6 }]}>Year</Text>
                <Text style={[styles.th, styles.right]}>Invested</Text>
                <Text style={[styles.th, styles.right]}>Est. value</Text>
              </View>
              {table.map((r) => (
                <View key={r.year} style={toolStyles.tr}>
                  <Text style={[styles.td, { flex: 0.6 }]}>{r.year}</Text>
                  <Text style={[styles.td, styles.right]} numberOfLines={1} adjustsFontSizeToFit>{shortInr(r.invested)}</Text>
                  <Text style={[styles.td, styles.right, { color: colors.goldBright, fontFamily: fonts.bold }]} numberOfLines={1} adjustsFontSizeToFit>{shortInr(r.value)}</Text>
                </View>
              ))}
            </View>
          ) : null}

          <View style={styles.note}>
            <Info size={14} color={colors.mutedLight} style={{ marginTop: 2 }} />
            <Text style={styles.noteText}>
              This is an illustration, not a promise. {rate}% a year is an assumption you chose; gold and silver prices move up and down, and past
              performance does not guarantee future returns. The value shown is before any selling spread or charges.
            </Text>
          </View>
          <Button
            title={canStart ? `Start this ${metal === "silver" ? "Silver" : "Gold"} SIP` : `Minimum is ₹${minInv.toLocaleString("en-IN")}`}
            disabled={!canStart}
            icon={<Zap size={18} color={colors.onGold} />}
            onPress={() => {
              haptic.select();
              router.push({ pathname: "/sip", params: { metal, amount: String(Math.round(amt)), frequency: freq } });
            }}
            testID="sipcalc-start"
          />
        </Section>
      </KeyboardAwareScrollView>
    </View>
  );
}

function ChipLine({ values, value, onPick, label, testID }: { values: number[]; value: number; onPick: (v: number) => void; label: (v: number) => string; testID: string }) {
  return (
    <View style={styles.chips}>
      {values.map((v) => {
        const on = v === value;
        return (
          <Pressable
            key={v}
            onPress={() => {
              if (!on) haptic.select();
              onPick(v);
            }}
            style={[styles.chip, on && styles.chipOn]}
            testID={`${testID}-${v}`}
          >
            <Text style={[styles.chipText, on && { color: colors.goldBright }]}>{label(v)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = themed(() => ({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { minWidth: 52, height: 36, paddingHorizontal: 12, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: colors.layer2DeepFill, borderWidth: 1, borderColor: colors.goldHairSoft },
  chipOn: { backgroundColor: colors.goldFill, borderColor: colors.gold },
  chipText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.ink },
  fieldLabel: { fontFamily: fonts.semibold, fontSize: 12, letterSpacing: 0.3, color: colors.muted },
  totalBox: { alignItems: "center", paddingVertical: 16, paddingHorizontal: 12, borderRadius: 18, backgroundColor: colors.goldFill, borderWidth: 1, borderColor: colors.goldHair },
  totalLabel: { fontFamily: fonts.semibold, fontSize: 11, letterSpacing: 1.4, color: colors.gold, textAlign: "center" },
  totalValue: { alignSelf: "stretch", textAlign: "center", fontFamily: fonts.displayBold, fontSize: 36, color: colors.goldBright, marginTop: 4 },
  totalSub: { fontFamily: fonts.medium, fontSize: 12.5, color: colors.muted, marginTop: 4 },
  bar: { flexDirection: "row", height: 12, borderRadius: 6, overflow: "hidden", backgroundColor: colors.layer2DeepFill },
  barInvested: { backgroundColor: colors.muted },
  barGain: { backgroundColor: colors.gold },
  legend: { flexDirection: "row", gap: 16 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { fontFamily: fonts.medium, fontSize: 12, color: colors.muted },
  line: { fontFamily: fonts.regular, fontSize: 12.5, lineHeight: 18, color: colors.muted },
  th: { flex: 1, fontFamily: fonts.semibold, fontSize: 11, letterSpacing: 0.6, color: colors.muted, textTransform: "uppercase" },
  td: { flex: 1, fontFamily: fonts.semibold, fontSize: 13, color: colors.ink },
  right: { textAlign: "right" },
  note: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  noteText: { flex: 1, fontFamily: fonts.regular, fontSize: 11.5, lineHeight: 17, color: colors.mutedLight },
}));
