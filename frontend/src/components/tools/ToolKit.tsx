/**
 * Shared UI building blocks for the Jewellery Tools screens (ring sizer, bangle sizer, rate calculator):
 * glass section cards, segmented control, numeric fields, a dependency-free slider, hold-to-repeat
 * steppers, the on-screen measuring circle and the one-time screen calibration (credit / debit / Aadhaar card).
 */
import { Minus, Plus, ScanLine, X } from "lucide-react-native";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Dimensions,
  Modal,
  PanResponder,
  PixelRatio,
  Platform,
  Pressable,
  StyleProp,
  Text,
  TextInput,
  View,
  ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { LiquidGlass } from "@/src/components/Glass";
import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { haptic } from "@/src/components/tools/haptics";
import { Button } from "@/src/components/ui";
import { colors, fonts, lightOr, themed } from "@/src/theme";
import { storage } from "@/src/utils/storage";

// ---------------------------------------------------------------- numbers

/** Indian-format currency, e.g. ₹1,23,456.78 (no reliance on Intl, so it is identical on Hermes / web). */
export function inrFmt(n: number, digits = 2) {
  const v = Number.isFinite(n) ? n : 0;
  const neg = v < 0;
  const fixed = Math.abs(v).toFixed(digits);
  const [int, dec] = fixed.split(".");
  let last3 = int.slice(-3);
  let rest = int.slice(0, -3);
  if (rest) last3 = "," + last3;
  rest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}\u20B9${rest}${last3}${dec ? "." + dec : ""}`;
}

/** Keep only digits and a single decimal point. */
export function cleanDecimal(t: string, maxDecimals = 3) {
  let s = t.replace(/,/g, ".").replace(/[^0-9.]/g, "");
  const i = s.indexOf(".");
  if (i >= 0) s = s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, "").slice(0, maxDecimals);
  return s;
}

export const num = (s: string) => {
  const v = parseFloat(s);
  return Number.isFinite(v) ? v : 0;
};

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

// ---------------------------------------------------------------- layout pieces

export function Section({ title, subtitle, icon, children, style, testID }: {
  title?: string;
  subtitle?: string;
  icon?: React.ReactNode;
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  return (
    <LiquidGlass layer={2} radius={22} style={style} innerStyle={styles.section} testID={testID}>
      {title ? (
        <View style={styles.sectionHead}>
          {icon ? <View style={styles.sectionIcon}>{icon}</View> : null}
          <View style={{ flex: 1 }}>
            <Text style={styles.sectionTitle} numberOfLines={2}>{title}</Text>
            {subtitle ? <Text style={styles.sectionSub}>{subtitle}</Text> : null}
          </View>
        </View>
      ) : null}
      {children}
    </LiquidGlass>
  );
}

export function Segmented<T extends string>({ options, value, onChange, testID }: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  testID?: string;
}) {
  return (
    <View style={styles.seg} testID={testID}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => {
              if (!on) haptic.select();
              onChange(o.value);
            }}
            style={[styles.segItem, on && styles.segItemOn]}
            testID={testID ? `${testID}-${o.value}` : undefined}
          >
            <Text style={[styles.segText, on && styles.segTextOn]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function NumberField({ label, value, onChange, prefix, suffix, placeholder, hint, maxDecimals = 3, testID, right }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  prefix?: string;
  suffix?: string;
  placeholder?: string;
  hint?: string;
  maxDecimals?: number;
  testID?: string;
  right?: React.ReactNode;
}) {
  return (
    <View style={{ flex: 1, minWidth: 140 }}>
      <View style={styles.labelRow}>
        <Text style={styles.fieldLabel} numberOfLines={1}>{label}</Text>
        {right}
      </View>
      <View style={styles.field}>
        {prefix ? <Text style={styles.affix}>{prefix}</Text> : null}
        <TextInput
          value={value}
          onChangeText={(t) => onChange(cleanDecimal(t, maxDecimals))}
          keyboardType="decimal-pad"
          placeholder={placeholder ?? "0"}
          placeholderTextColor={colors.mutedLight}
          style={styles.input}
          testID={testID}
          maxLength={12}
        />
        {suffix ? <Text style={styles.affix}>{suffix}</Text> : null}
      </View>
      {hint ? <Text style={styles.fieldHint}>{hint}</Text> : null}
    </View>
  );
}

export function Tips({ items }: { items: string[] }) {
  return (
    <View style={{ gap: 9 }}>
      {items.map((t, i) => (
        <View key={i} style={{ flexDirection: "row", gap: 10 }}>
          <View style={styles.tipDiamond} />
          <Text style={styles.tipText}>{t}</Text>
        </View>
      ))}
    </View>
  );
}

// ---------------------------------------------------------------- slider + steppers

export function Slider({ value, min, max, step, onChange, testID }: {
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  testID?: string;
}) {
  const trackRef = useRef<React.ComponentRef<typeof View>>(null);
  const geo = useRef({ x: 0, w: 1 });
  const [w, setW] = useState(0);
  const widthRef = useRef(0);
  const latest = useRef({ min, max, step, onChange, value });
  latest.current = { min, max, step, onChange, value };
  const lastTick = useRef(Math.round(value));

  const setFromX = useCallback((pageX: number) => {
    const { min: lo, max: hi, step: st, onChange: cb, value: cur } = latest.current;
    const r = clamp((pageX - geo.current.x) / geo.current.w, 0, 1);
    let v = lo + r * (hi - lo);
    v = Math.round(v / st) * st;
    v = Math.round(clamp(v, lo, hi) * 10000) / 10000;
    if (v !== cur) {
      // gentle tick each whole unit so dragging "feels" like a dial
      const tick = Math.round(v);
      if (tick !== lastTick.current) {
        lastTick.current = tick;
        haptic.select();
      }
      cb(v);
    }
  }, []);

  // The track's position on screen is known BEFORE the finger moves: `pageX - locationX` at touch-down is the
  // track's left edge. (Measuring asynchronously let the first moves run against an unmeasured track, which threw
  // the value to the maximum and made the drag feel broken.)
  const pan = useMemo(
    () =>
      PanResponder.create({
        // capture phase: the slider takes the touch before the page's scroll view or a parent pressable can
        onStartShouldSetPanResponderCapture: () => true,
        onMoveShouldSetPanResponderCapture: () => true,
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: (e) => {
          const { pageX, locationX } = e.nativeEvent;
          const width = widthRef.current || 1;
          // locationX is relative to the touched view; it is only trusted when it lies inside the track
          geo.current = { x: locationX >= 0 && locationX <= width ? pageX - locationX : geo.current.x, w: width };
          setFromX(pageX);
          trackRef.current?.measureInWindow((x, _y, wd) => {
            if (wd > 0 && Number.isFinite(x)) geo.current = { x, w: wd };
          });
        },
        onPanResponderMove: (e, g) => setFromX(g.moveX || e.nativeEvent.pageX),
      }),
    [setFromX],
  );

  const ratio = max > min ? clamp((value - min) / (max - min), 0, 1) : 0;
  return (
    <View
      ref={trackRef}
      onLayout={(e) => {
        const width = e.nativeEvent.layout.width;
        widthRef.current = width;
        setW(width);
        trackRef.current?.measureInWindow((x, _y, wd) => {
          if (wd > 0 && Number.isFinite(x)) geo.current = { x, w: wd };
        });
      }}
      style={styles.sliderHit}
      {...pan.panHandlers}
      testID={testID}
    >
      <View style={styles.sliderTrack}>
        <View style={[styles.sliderFill, { width: ratio * w }]} />
      </View>
      <View pointerEvents="none" style={[styles.sliderThumb, { left: ratio * w - 13 }]} />
    </View>
  );
}

/** Round icon button that repeats while held (fine adjustment). */
export function StepButton({ kind, onStep, testID }: { kind: "minus" | "plus"; onStep: () => void; testID?: string }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fn = useRef(onStep);
  fn.current = onStep;
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  const repeat = (delay: number) => {
    timer.current = setTimeout(() => {
      fn.current();
      repeat(Math.max(40, delay * 0.85));
    }, delay);
  };
  const Icon = kind === "minus" ? Minus : Plus;
  return (
    <Pressable
      {...({ delayPressIn: 0 } as object)} // web: without it a quick tap (under 50 ms) is lost
      onPressIn={() => {
        haptic.tap();
        fn.current();
        repeat(380);
      }}
      onPressOut={stop}
      hitSlop={6}
      style={({ pressed }) => [styles.stepBtn, pressed && { transform: [{ scale: 0.93 }], backgroundColor: colors.goldFill }]}
      testID={testID}
    >
      <Icon size={20} color={colors.goldBright} strokeWidth={2} />
    </Pressable>
  );
}

/** Slider flanked by −/+ steppers. */
export function FineControl({ value, min, max, step, sliderStep, onChange, testID }: {
  value: number;
  min: number;
  max: number;
  step: number;
  sliderStep?: number;
  onChange: (v: number) => void;
  testID?: string;
}) {
  const valRef = useRef(value);
  valRef.current = value;
  const bump = (dir: number) => {
    const v = Math.round(clamp(valRef.current + dir * step, min, max) * 10000) / 10000;
    valRef.current = v;
    onChange(v);
  };
  return (
    <View style={styles.fine}>
      <StepButton kind="minus" onStep={() => bump(-1)} testID={testID ? `${testID}-minus` : undefined} />
      <View style={{ flex: 1 }}>
        <Slider value={value} min={min} max={max} step={sliderStep ?? step} onChange={onChange} testID={testID ? `${testID}-slider` : undefined} />
      </View>
      <StepButton kind="plus" onStep={() => bump(1)} testID={testID ? `${testID}-plus` : undefined} />
    </View>
  );
}

// ---------------------------------------------------------------- calibration

/**
 * How many points make one real millimetre differs from phone to phone, and no phone reports it reliably: Android's
 * "160 points per inch" was 18% off on a real 6.7" phone (a 2.6 bangle read as 2.0). So nothing is measured on screen until
 * the customer has matched a card once. What is kept is the WIDTH OF THE SCREEN IN MM: it stays true when the phone's
 * display-size or resolution setting changes, which changes the number of points.
 */
const SCREEN_KEY = "vaultra_tools_screen_mm"; // "width in mm|aspect"; the old key (points per mm) is not read: it could be the 18% one
const screenPts = () => {
  const { width, height } = Dimensions.get("screen");
  return { short: Math.min(width, height), aspect: Math.max(width, height) / Math.max(1, Math.min(width, height)) };
};

/** Starting point of the card step only, never used to measure. */
export function guessPpm(): number {
  const { short } = screenPts();
  const apple = Platform.OS === "ios" || (Platform.OS === "web" && typeof navigator !== "undefined" && /iPhone/.test(navigator.userAgent));
  if (apple) return (PixelRatio.get() >= 3 ? 153.5 : 163) / 25.4;
  if (short < 600) return short / 68.5; // the screen of nearly every Android phone is 66 to 71 mm wide
  return (Platform.OS === "web" ? 96 : 160) / 25.4;
}
export const PPM_MIN = 3.5;
export const PPM_MAX = 10;
/** ISO/IEC 7810 ID-1 card (credit / debit / PVC Aadhaar): 85.60 × 53.98 mm, 3.18 mm corners. */
export const CARD_W_MM = 85.6;
export const CARD_H_MM = 53.98;
const CARD_R_MM = 3.18;

type ScreenMm = { mm: number; aspect: number };
let cached: ScreenMm | null = null;

const validScreen = (v: ScreenMm | null): v is ScreenMm => {
  if (!v || !(v.mm > 0) || !(v.aspect > 0)) return false;
  const now = screenPts();
  const ppm = now.short / v.mm;
  return ppm >= PPM_MIN && ppm <= PPM_MAX && Math.abs(now.aspect / v.aspect - 1) < 0.03; // a foldable's other screen: match again
};

/** `ppm` is the real scale once `calibrated`; before that it is only the guess the card step starts from. */
export function useCalibration() {
  const [screen, setScreen] = useState<ScreenMm | null>(validScreen(cached) ? cached : null);
  const [loaded, setLoaded] = useState<boolean>(cached !== null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [mm, aspect] = String((await storage.getItem<string>(SCREEN_KEY, "")) || "").split("|").map(Number);
        const v = { mm, aspect };
        if (alive && validScreen(v)) {
          cached = v;
          setScreen(v);
        }
      } finally {
        if (alive) setLoaded(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const save = useCallback(async (ppm: number) => {
    const { short, aspect } = screenPts();
    cached = { mm: short / ppm, aspect };
    setScreen(cached);
    await storage.setItem(SCREEN_KEY, `${cached.mm}|${cached.aspect}`);
  }, []);

  return { ppm: screen ? screenPts().short / screen.mm : guessPpm(), calibrated: !!screen, loaded, save };
}

/** Shown in place of the measuring circle until the screen has been matched with a card. */
export function CalibrationGate({ what, onStart }: { what: "ring" | "bangle"; onStart: () => void }) {
  return (
    <Section title="Step 1: match your screen" subtitle="Needed once on this phone" icon={<ScanLine size={18} color={colors.gold} />} testID="calibration-gate">
      <Text style={styles.gateText}>
        Every phone shows things at a slightly different size. Place any bank, PAN or Aadhaar card on the screen once, so that your {what} is measured at its true size.
      </Text>
      <Button title="Match with a card" onPress={onStart} testID="tool-calibrate" />
    </Section>
  );
}

export function CalibrationBanner({ onCalibrate }: { onCalibrate: () => void }) {
  return (
    <Pressable onPress={onCalibrate} style={styles.calBanner} testID="tool-calibrate" accessibilityRole="button">
      <ScanLine size={20} color={colors.success} strokeWidth={1.8} />
      <View style={{ flex: 1 }}>
        <Text style={styles.calTitle}>Screen matched</Text>
        <Text style={styles.calSub}>Size looks wrong? Match it with a card again</Text>
      </View>
      <Text style={styles.calCta}>Redo</Text>
    </Pressable>
  );
}

/**
 * Full-screen card calibration. A real card is 85.60 × 53.98 mm. Phones are narrower than 85.6 mm, so the
 * outline is drawn upright (53.98 mm across, 85.60 mm tall): the customer lays the card on the outline and
 * resizes it until the card's edges match. px-per-mm = outline width / 53.98 (= height / 85.60).
 */
export function CalibrationModal({ visible, initial, onClose, onSave }: {
  visible: boolean;
  initial: number;
  onClose: () => void;
  onSave: (ppm: number) => void;
}) {
  const insets = useSafeAreaInsets();
  const [ppm, setPpm] = useState(initial);
  useEffect(() => {
    if (visible) setPpm(initial);
  }, [visible, initial]);

  const w = CARD_H_MM * ppm; // short edge across the screen
  const h = CARD_W_MM * ppm; // long edge (85.60 mm) down the screen

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: colors.bgC }} testID="calibration-modal">
        <GlassBackdrop />
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Text style={styles.calHead} numberOfLines={1} adjustsFontSizeToFit>Match your screen</Text>
            <Text style={styles.calHeadSub}>Place a bank, PAN or Aadhaar card upright on the gold shape. Use − and + until the left and right edges match the card exactly.</Text>
          </View>
          <Pressable onPress={onClose} hitSlop={10} style={styles.closeBtn} testID="calibration-close">
            <X size={18} color={colors.gold} strokeWidth={1.9} />
          </Pressable>
        </View>

        {/* Card outline area (top-aligned; the side edges are what you match) */}
        <View style={{ flex: 1, overflow: "hidden", alignItems: "center", marginTop: 10 }}>
          <View style={styles.calTopLine} />
          <View
            style={{
              width: w,
              height: h,
              borderRadius: CARD_R_MM * ppm,
              borderWidth: 2,
              borderColor: colors.goldBright,
              backgroundColor: colors.goldFill,
            }}
            testID="calibration-card"
          >
            {/* chip, to hint the card orientation */}
            <View style={{ position: "absolute", top: 9 * ppm, left: (CARD_H_MM / 2 - 5) * ppm, width: 10 * ppm, height: 12 * ppm, borderRadius: 1.5 * ppm, borderWidth: 1, borderColor: colors.goldHair }} />
            <View style={{ position: "absolute", top: 34 * ppm, left: 0, right: 0, alignItems: "center" }}>
              <Text style={styles.calCardText}>85.60 × 53.98 mm</Text>
              <Text style={[styles.calCardText, { fontSize: 11, color: colors.muted }]}>Place your card here</Text>
            </View>
          </View>
        </View>

        <View style={[styles.calControls, { paddingBottom: insets.bottom + 14 }]}>
          <FineControl value={ppm} min={PPM_MIN} max={PPM_MAX} step={0.01} sliderStep={0.01} onChange={setPpm} testID="calibration" />
          <View style={{ flexDirection: "row", gap: 10, marginTop: 12 }}>
            <Button title="Reset" variant="outline" style={{ flex: 1 }} onPress={() => setPpm(guessPpm())} testID="calibration-default" />
            <Button
              title="Card matches, save"
              style={{ flex: 1.6 }}
              onPress={() => {
                haptic.success();
                onSave(ppm);
              }}
              testID="calibration-save"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------- measuring circle

/**
 * True-to-size disc drawn at `diameterMm` using the calibrated px-per-mm. The disc's outer edge is the
 * measured inner edge of the ring / bangle. When the disc is wider than the screen (big bangles) the sides
 * are clipped but the top & bottom arcs — the ones you align to — stay visible.
 */
export function MeasureCircle({ diameterMm, ppm, minHeightMm, testID }: { diameterMm: number; ppm: number; minHeightMm?: number; testID?: string }) {
  const d = diameterMm * ppm;
  const boxH = Math.max(d, (minHeightMm ?? 0) * ppm) + 36;
  return (
    <View style={[styles.measureBox, { height: boxH }]} testID={testID}>
      <View pointerEvents="none" style={[styles.crossH, { top: boxH / 2 }]} />
      <View pointerEvents="none" style={styles.crossV} />
      <View
        style={{
          width: d,
          height: d,
          borderRadius: d / 2,
          backgroundColor: colors.goldFill,
          borderWidth: 2.5,
          borderColor: colors.goldBright,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: colors.goldBright }} />
      </View>
    </View>
  );
}

/** Big result tile row: label over value. */
export function Stat({ label, value, big, testID }: { label: string; value: string; big?: boolean; testID?: string }) {
  return (
    <View style={[styles.stat, big && styles.statBig]}>
      <Text style={styles.statLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{label}</Text>
      <Text style={[styles.statValue, big && styles.statValueBig]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} testID={testID}>{value}</Text>
    </View>
  );
}

export const toolStyles = themed(() => ({
  table: { borderRadius: 14, borderWidth: 1, borderColor: colors.goldHairSoft, overflow: "hidden" },
  tr: { flexDirection: "row", alignItems: "center", minHeight: 34, paddingHorizontal: 8, borderTopWidth: 1, borderTopColor: colors.goldHairSoft },
  trHead: { borderTopWidth: 0, backgroundColor: colors.goldFill },
  trOn: { backgroundColor: lightOr(colors.goldHairSoft, "rgba(217,188,122,0.26)") },
  th: { flex: 1, fontFamily: fonts.semibold, fontSize: 10.5, letterSpacing: 0.6, color: colors.goldBright, textAlign: "center" },
  td: { flex: 1, fontFamily: fonts.medium, fontSize: 12.5, color: colors.ink, textAlign: "center" },
  tdOn: { fontFamily: fonts.bold, color: colors.goldBright },
  body: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 19, color: colors.muted },
}));

const styles = themed(() => ({
  section: { padding: 16, gap: 12 },
  sectionHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  sectionIcon: { width: 36, height: 36, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: colors.goldFill, borderWidth: 1, borderColor: colors.goldHair },
  sectionTitle: { fontFamily: fonts.displayBold, fontSize: 17, color: colors.ink },
  sectionSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 1 },
  seg: { flexDirection: "row", padding: 4, borderRadius: 16, backgroundColor: colors.layer2DeepFill, borderWidth: 1, borderColor: colors.goldHairSoft, gap: 4 },
  segItem: { flex: 1, minHeight: 38, borderRadius: 12, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  segItemOn: { backgroundColor: colors.goldFill, borderWidth: 1, borderColor: colors.goldHair },
  segText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.muted },
  segTextOn: { color: colors.goldBright },
  labelRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 6 },
  fieldLabel: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: 12, letterSpacing: 0.3, color: colors.muted },
  field: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 48, paddingHorizontal: 14, borderRadius: 14, backgroundColor: colors.layer2DeepFill, borderWidth: 1, borderColor: colors.goldHairSoft },
  affix: { fontFamily: fonts.semibold, fontSize: 14, color: colors.gold },
  input: { flex: 1, minWidth: 0, fontFamily: fonts.semibold, fontSize: 16, color: colors.ink, paddingVertical: 10 },
  fieldHint: { fontFamily: fonts.regular, fontSize: 11, color: colors.mutedLight, marginTop: 4 },
  tipDiamond: { width: 7, height: 7, marginTop: 6, backgroundColor: colors.gold, transform: [{ rotate: "45deg" }] },
  tipText: { flex: 1, fontFamily: fonts.regular, fontSize: 13, lineHeight: 19, color: colors.onSurfaceTertiary },
  sliderHit: { height: 40, justifyContent: "center" },
  sliderTrack: { height: 6, borderRadius: 3, backgroundColor: colors.layer3ActiveFill, overflow: "hidden" },
  sliderFill: { height: 6, backgroundColor: colors.gold },
  sliderThumb: { position: "absolute", width: 26, height: 26, borderRadius: 13, backgroundColor: colors.goldBright, borderWidth: 2, borderColor: colors.onGold, top: 7 },
  stepBtn: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: colors.layer3Fill, borderWidth: 1, borderColor: colors.goldHair },
  fine: { flexDirection: "row", alignItems: "center", gap: 12 },
  gateText: { fontFamily: fonts.regular, fontSize: 13.5, lineHeight: 20, color: colors.ink },
  calBanner: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 18, borderWidth: 1, borderColor: colors.goldHair, backgroundColor: colors.layer2DeepFill },
  calTitle: { fontFamily: fonts.semibold, fontSize: 14, color: colors.ink },
  calSub: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.muted, marginTop: 2 },
  calCta: { fontFamily: fonts.bold, fontSize: 13, color: colors.goldBright },
  calHead: { fontFamily: fonts.displayBold, fontSize: 21, color: colors.ink },
  calHeadSub: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 17, color: colors.muted, marginTop: 2 },
  closeBtn: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.goldHair, backgroundColor: colors.layer3Fill },
  calTopLine: { position: "absolute", top: 0, left: 0, right: 0, height: 2, backgroundColor: colors.gold },
  calCardText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.goldBright, textAlign: "center" },
  calControls: { paddingHorizontal: 16, paddingTop: 12, backgroundColor: colors.dockFill, borderTopWidth: 1, borderTopColor: colors.goldHairSoft },
  calReadout: { fontFamily: fonts.medium, fontSize: 12, color: colors.muted, textAlign: "center", marginBottom: 6 },
  measureBox: { alignSelf: "stretch", overflow: "hidden", alignItems: "center", justifyContent: "center", borderRadius: 18, backgroundColor: colors.layer2DeepFill, borderWidth: 1, borderColor: colors.goldHairSoft },
  crossH: { position: "absolute", left: 0, right: 0, height: 1, backgroundColor: colors.goldHairSoft },
  crossV: { position: "absolute", top: 0, bottom: 0, left: "50%", width: 1, backgroundColor: colors.goldHairSoft },
  stat: { flex: 1, minWidth: 92, paddingVertical: 10, paddingHorizontal: 10, borderRadius: 14, backgroundColor: colors.layer2DeepFill, borderWidth: 1, borderColor: colors.goldHairSoft, alignItems: "center" },
  statBig: { borderColor: colors.goldHair, backgroundColor: colors.goldFill },
  statLabel: { fontFamily: fonts.semibold, fontSize: 10.5, letterSpacing: 0.6, color: colors.muted, textTransform: "uppercase" },
  statValue: { fontFamily: fonts.displayBold, fontSize: 20, color: colors.ink, marginTop: 3 },
  statValueBig: { fontSize: 30, color: colors.goldBright },
}));
