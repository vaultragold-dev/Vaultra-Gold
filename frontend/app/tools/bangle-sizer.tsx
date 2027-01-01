import { CircleDot, Hand, Info, Ruler, Table2 } from "lucide-react-native";
import React, { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { ScreenHeader } from "@/src/components/Header";
import {
  CalibrationBanner,
  CalibrationGate,
  CalibrationModal,
  FineControl,
  MeasureCircle,
  NumberField,
  Section,
  Segmented,
  Stat,
  Tips,
  num,
  toolStyles as ts,
  useCalibration,
} from "@/src/components/tools/ToolKit";
import {
  BANGLE_MAX_MM,
  BANGLE_MIN_MM,
  BANGLE_TABLE,
  MM_PER_INCH,
  bangleForHand,
  circumferenceFromDiameter,
  fmtInches,
  nearestBangle,
} from "@/src/components/tools/sizes";
import { colors, fonts, themed } from "@/src/theme";

type Mode = "bangle" | "hand";

export default function BangleSizer() {
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<Mode>("bangle");
  const [dia, setDia] = useState(57.2);
  const [hand, setHand] = useState("");
  const [calOpen, setCalOpen] = useState(false);
  const { ppm, calibrated, loaded, save } = useCalibration();

  const bangle = useMemo(() => {
    const n = nearestBangle(dia);
    return { ...n, circ: circumferenceFromDiameter(dia), inches: dia / MM_PER_INCH };
  }, [dia]);

  const handCm = num(hand);
  const handRes = useMemo(() => (handCm > 0 ? bangleForHand(handCm * 10) : null), [handCm]);
  const handOut = handCm > 0 && (handCm < 12 || handCm > 28);

  const matched = mode === "bangle" ? (calibrated ? bangle.row?.size : undefined) : handRes?.row?.size;

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }} testID="bangle-sizer-screen">
      <GlassBackdrop />
      <ScreenHeader title="Bangle Sizer" subtitle="Indian bangle size in seconds" showBack />
      <KeyboardAwareScrollView
        bottomOffset={40}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 14 }}
        showsVerticalScrollIndicator={false}
      >
        <Segmented<Mode>
          value={mode}
          onChange={setMode}
          options={[
            { value: "bangle", label: "Use an existing bangle" },
            { value: "hand", label: "Measure my hand" },
          ]}
          testID="bangle-mode"
        />

        {mode === "bangle" && !calibrated ? (
          loaded ? <CalibrationGate what="bangle" onStart={() => setCalOpen(true)} /> : null
        ) : mode === "bangle" ? (
          <>
            <CalibrationBanner onCalibrate={() => setCalOpen(true)} />
            <Section title="Match your bangle" subtitle="Lay a bangle that fits you flat on the screen" icon={<CircleDot size={18} color={colors.gold} />}>
              <Text style={ts.body}>
                Resize until the gold arcs at the <Text style={{ color: colors.goldBright, fontFamily: fonts.semibold }}>top and bottom</Text> line up with the inside edge of your bangle. Big bangles are wider than the phone — that's fine, only the top and bottom edges matter.
              </Text>
              <FineControl value={dia} min={BANGLE_MIN_MM} max={BANGLE_MAX_MM} step={0.1} onChange={setDia} testID="bangle-dia" />
              <Text style={styles.live} numberOfLines={1} adjustsFontSizeToFit>{dia.toFixed(1)} mm · size {bangle.label}</Text>
              <MeasureCircle diameterMm={dia} ppm={ppm} minHeightMm={BANGLE_MAX_MM} testID="bangle-circle" />
            </Section>

            <Section title="Your bangle size" icon={<Ruler size={18} color={colors.gold} />} testID="bangle-result">
              <View style={styles.statRow}>
                <Stat label="Indian bangle size" value={bangle.label} big testID="bangle-result-size" />
              </View>
              <View style={styles.statRow}>
                <Stat label="Inner diameter" value={`${dia.toFixed(1)} mm`} testID="bangle-result-dia" />
                <Stat label="Inches" value={`${bangle.inches.toFixed(2)}"`} />
              </View>
              <View style={styles.statRow}>
                <Stat label="Inner circumference" value={`${bangle.circ.toFixed(0)} mm`} />
                <Stat label="Fit" value={bangle.row?.fit ?? "Custom"} />
              </View>
              <Text style={ts.body}>On-screen matching can be one size off. Please confirm your size at the store before ordering.</Text>
            </Section>
          </>
        ) : (
          <>
            <Section title="Measure your hand" icon={<Hand size={18} color={colors.gold} />}>
              <Tips
                items={[
                  "Bring your thumb and little finger together, as if putting on a bangle (thumb tucked into the palm).",
                  "Wrap a soft measuring tape or thread around the widest part of the hand — across the knuckles.",
                  "Keep it snug but not tight and read the length in centimetres.",
                ]}
              />
              <NumberField label="Hand circumference (widest part)" value={hand} onChange={setHand} suffix="cm" placeholder="e.g. 18.5" maxDecimals={1} testID="bangle-hand-input" />
              {handOut ? <Text style={styles.warn}>Hand measurements are usually between 15 cm and 24 cm — please re-check.</Text> : null}
            </Section>

            {handRes ? (
              <Section title="Recommended bangle" icon={<Ruler size={18} color={colors.gold} />} testID="bangle-hand-result">
                <View style={styles.statRow}>
                  <Stat label="Indian bangle size" value={handRes.label} big testID="bangle-hand-size" />
                </View>
                <View style={styles.statRow}>
                  <Stat label="Min. inner diameter" value={`${handRes.neededDiameter.toFixed(1)} mm`} />
                  <Stat label="Bangle diameter" value={handRes.row ? `${handRes.row.diameter.toFixed(1)} mm` : "—"} />
                </View>
                <Text style={ts.body}>
                  The bangle's inner circumference must be at least your hand measurement to slip over the knuckles. For a looser, more comfortable fit — or for kada / broad bangles — go one size up.
                </Text>
              </Section>
            ) : null}
          </>
        )}

        <Section title="Indian bangle size chart" subtitle="Size 2.6 means 2 inches and 6/16 inch, not 2.6 inches" icon={<Table2 size={18} color={colors.gold} />}>
          <View style={ts.table}>
            <View style={[ts.tr, ts.trHead]}>
              <Text style={ts.th}>SIZE</Text>
              <Text style={ts.th}>INCHES</Text>
              <Text style={ts.th}>DIA mm</Text>
              <Text style={ts.th}>CIRC mm</Text>
            </View>
            {BANGLE_TABLE.map((r) => {
              const on = matched === r.size;
              return (
                <View key={r.size} style={[ts.tr, on && ts.trOn]}>
                  <Text style={[ts.td, on && ts.tdOn]}>{r.size}</Text>
                  <Text style={[ts.td, on && ts.tdOn]} numberOfLines={1} adjustsFontSizeToFit>{fmtInches(r.inches)}</Text>
                  <Text style={[ts.td, on && ts.tdOn]}>{r.diameter.toFixed(1)}</Text>
                  <Text style={[ts.td, on && ts.tdOn]}>{r.circumference.toFixed(0)}</Text>
                </View>
              );
            })}
          </View>
          <Text style={ts.body}>Most popular sizes: 2.4 (small), 2.6 (medium), 2.8 (large) and 2.10 (extra large).</Text>
        </Section>

        <Section title="Tips" icon={<Info size={18} color={colors.gold} />}>
          <Tips
            items={[
              "Measure in the evening — hands are slightly larger later in the day.",
              "Use a round bangle that slips on comfortably; oval or openable kadas give a misleading size.",
              "Between two sizes? Choose the larger one for gold bangles; they cannot be resized easily.",
              "Keep the phone flat and look straight down at the bangle while matching, especially with a tall kada.",
            ]}
          />
        </Section>
      </KeyboardAwareScrollView>

      <CalibrationModal
        visible={calOpen}
        initial={ppm}
        onClose={() => setCalOpen(false)}
        onSave={async (v) => {
          await save(v);
          setCalOpen(false);
        }}
      />
    </View>
  );
}

const styles = themed(() => ({
  statRow: { flexDirection: "row", gap: 10 },
  live: { fontFamily: fonts.displayBold, fontSize: 18, color: colors.goldBright, textAlign: "center" },
  warn: { fontFamily: fonts.medium, fontSize: 12, color: colors.warning },
}));
