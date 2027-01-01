import { CircleDot, Info, Ruler, Scissors, Table2 } from "lucide-react-native";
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
  RING_MAX_MM,
  RING_MIN_MM,
  RING_TABLE,
  circumferenceFromDiameter,
  diameterFromCircumference,
  indianRingSize,
  ukRingSize,
  usRingSize,
} from "@/src/components/tools/sizes";
import { colors, fonts, themed } from "@/src/theme";

type Mode = "ring" | "thread";

export default function RingSizer() {
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<Mode>("ring");
  const [dia, setDia] = useState(17.0);
  const [circ, setCirc] = useState("");
  const [calOpen, setCalOpen] = useState(false);
  const { ppm, calibrated, loaded, save } = useCalibration();

  const measuredDia = mode === "ring" ? (calibrated ? dia : 0) : num(circ) > 0 ? diameterFromCircumference(num(circ)) : 0;
  const result = useMemo(() => {
    if (!measuredDia) return null;
    return {
      dia: measuredDia,
      circ: circumferenceFromDiameter(measuredDia),
      indian: indianRingSize(measuredDia),
      us: usRingSize(measuredDia),
      uk: ukRingSize(measuredDia),
    };
  }, [measuredDia]);
  const outOfRange = mode === "thread" && num(circ) > 0 && (num(circ) < 30 || num(circ) > 90);

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }} testID="ring-sizer-screen">
      <GlassBackdrop />
      <ScreenHeader title="Ring Sizer" subtitle="Find your perfect ring size" showBack />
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
            { value: "ring", label: "Use an existing ring" },
            { value: "thread", label: "Thread / paper strip" },
          ]}
          testID="ring-mode"
        />

        {mode === "ring" && !calibrated ? (
          loaded ? <CalibrationGate what="ring" onStart={() => setCalOpen(true)} /> : null
        ) : mode === "ring" ? (
          <>
            <CalibrationBanner onCalibrate={() => setCalOpen(true)} />
            <Section title="Match your ring" subtitle="Place a ring that fits you well flat on the circle" icon={<CircleDot size={18} color={colors.gold} />}>
              <MeasureCircle diameterMm={dia} ppm={ppm} minHeightMm={RING_MAX_MM} testID="ring-circle" />
              <Text style={ts.body}>
                Resize the circle until its gold edge lines up exactly with the <Text style={{ color: colors.goldBright, fontFamily: fonts.semibold }}>inside edge</Text> of your ring — no gold should peek inside, and no gap should show.
              </Text>
              <FineControl value={dia} min={RING_MIN_MM} max={RING_MAX_MM} step={0.1} onChange={setDia} testID="ring-dia" />
            </Section>
          </>
        ) : (
          <Section title="Measure with thread or paper" icon={<Scissors size={18} color={colors.gold} />}>
            <Tips
              items={[
                "Wrap a thin thread or a 5 mm wide paper strip around the base of your finger.",
                "Mark the point where it overlaps — snug, but able to slide over the knuckle.",
                "Lay it flat on a ruler and read the length in millimetres.",
              ]}
            />
            <NumberField label="Finger circumference" value={circ} onChange={setCirc} suffix="mm" placeholder="e.g. 54" maxDecimals={1} testID="ring-circ-input" />
            {outOfRange ? <Text style={styles.warn}>Ring circumferences are usually between 40 mm and 72 mm — please re-check the measurement.</Text> : null}
          </Section>
        )}

        {result ? (
          <Section title="Your ring size" icon={<Ruler size={18} color={colors.gold} />} testID="ring-result">
            <View style={styles.statRow}>
              <Stat label="Indian size" value={result.indian.label} big testID="ring-result-indian" />
            </View>
            <View style={styles.statRow}>
              <Stat label="US / Canada" value={result.us} testID="ring-result-us" />
              <Stat label="UK / AUS" value={result.uk} testID="ring-result-uk" />
            </View>
            <View style={styles.statRow}>
              <Stat label="Inner diameter" value={`${result.dia.toFixed(1)} mm`} testID="ring-result-dia" />
              <Stat label="Circumference" value={`${result.circ.toFixed(1)} mm`} testID="ring-result-circ" />
            </View>
            <Text style={ts.body}>If you are between two sizes, choose the larger one — especially for wide bands. On-screen matching can be one size off. Please confirm your size at the store before ordering.</Text>
          </Section>
        ) : null}

        <Section title="Indian ring size chart" subtitle="Size = inner circumference in mm minus 40" icon={<Table2 size={18} color={colors.gold} />}>
          <View style={ts.table}>
            <View style={[ts.tr, ts.trHead]}>
              <Text style={ts.th}>INDIAN</Text>
              <Text style={ts.th}>DIA mm</Text>
              <Text style={ts.th}>CIRC mm</Text>
              <Text style={ts.th}>US</Text>
              <Text style={ts.th}>UK</Text>
            </View>
            {RING_TABLE.map((r) => {
              const on = result?.indian.size === r.indian;
              return (
                <View key={r.indian} style={[ts.tr, on && ts.trOn]}>
                  <Text style={[ts.td, on && ts.tdOn]}>{r.indian}</Text>
                  <Text style={[ts.td, on && ts.tdOn]}>{r.diameter.toFixed(1)}</Text>
                  <Text style={[ts.td, on && ts.tdOn]}>{r.circumference}</Text>
                  <Text style={[ts.td, on && ts.tdOn]}>{r.us}</Text>
                  <Text style={[ts.td, on && ts.tdOn]}>{r.uk}</Text>
                </View>
              );
            })}
          </View>
        </Section>

        <Section title="Tips for an accurate size" icon={<Info size={18} color={colors.gold} />}>
          <Tips
            items={[
              "Measure at the end of the day, when your fingers are at their largest. Avoid measuring when cold — fingers shrink.",
              "The ring must slide over your knuckle. If your knuckle is much wider than the base of the finger, measure both and pick the size in between.",
              "Wide bands (6 mm+) fit tighter — go up half to one size.",
              "Your dominant hand is usually slightly larger.",
              "Keep the phone flat and look straight down at the ring while matching.",
              "Not sure? Visit the store — we will measure your finger with a professional ring gauge for free.",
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
  warn: { fontFamily: fonts.medium, fontSize: 12, color: colors.warning },
}));
