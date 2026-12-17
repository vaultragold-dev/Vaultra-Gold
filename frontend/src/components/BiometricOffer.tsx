/**
 * Shown once, right after the customer sets (or re-enters) their MPIN: "Unlock with Face ID / fingerprint?".
 * Enable Now asks the phone's own biometric prompt (Face ID on iPhone, fingerprint or face unlock on Android) and only
 * turns it on when that succeeds. The MPIN always stays as the fallback, and it is still needed for redemptions.
 */
import { Fingerprint, Lock, ScanFace, ShieldCheck, Smartphone } from "lucide-react-native";
import React, { useEffect } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import Animated, { Easing, FadeIn, FadeInDown, FadeOut, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { Button } from "@/src/components/ui";
import { colors, fonts, themed } from "@/src/theme";

/** "lock" = no face / fingerprint set up, the phone's own PIN, pattern or passcode unlocks the app. */
export type BioKind = "face" | "fingerprint" | "both" | "lock" | "none";

export function bioLabel(kind: BioKind) {
  if (kind === "lock" || kind === "none") return Platform.OS === "ios" ? "iPhone Passcode" : "Phone Lock";
  if (kind === "face") return Platform.OS === "ios" ? "Face ID" : "Face Unlock";
  if (kind === "fingerprint") return Platform.OS === "ios" ? "Touch ID" : "Fingerprint";
  return Platform.OS === "ios" ? "Face ID" : "Fingerprint or Face";
}

export function BiometricOffer({ kind, busy, onEnable, onSkip }: { kind: BioKind; busy: boolean; onEnable: () => void; onSkip: () => void }) {
  const insets = useSafeAreaInsets();
  const pulse = useSharedValue(0);
  useEffect(() => {
    pulse.value = withRepeat(withSequence(withTiming(1, { duration: 1400, easing: Easing.inOut(Easing.quad) }), withTiming(0, { duration: 1400, easing: Easing.inOut(Easing.quad) })), -1);
  }, [pulse]);
  const ring = useAnimatedStyle(() => ({ transform: [{ scale: 1 + pulse.value * 0.08 }], opacity: 0.55 - pulse.value * 0.3 }));
  const MainIcon = kind === "lock" ? Smartphone : kind === "face" || (kind === "both" && Platform.OS === "ios") ? ScanFace : Fingerprint;
  const label = bioLabel(kind);
  const how = kind === "lock" ? "your phone's PIN, pattern or passcode" : label.toLowerCase().startsWith("face") ? "a glance" : "a touch";

  return (
    <Animated.View entering={FadeIn.duration(220)} exiting={FadeOut.duration(160)} style={[StyleSheet.absoluteFill, styles.root]} testID="bio-offer">
      <GlassBackdrop />
      <View style={[styles.body, { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 24 }]}>
        <View style={{ flex: 1, justifyContent: "center" }}>
          <Animated.View entering={FadeInDown.duration(320)} style={styles.art}>
            <Animated.View style={[styles.ring, ring, { borderColor: colors.brandPrimary }]} />
            <View style={[styles.disc, { backgroundColor: colors.brandTertiary, borderColor: colors.border }]}>
              <MainIcon size={72} color={colors.brandSecondary} strokeWidth={1.4} />
            </View>
            <View style={[styles.badge, styles.badgeLeft, { backgroundColor: colors.sheetSurface, borderColor: colors.border }]}>
              <Lock size={18} color={colors.brandSecondary} />
            </View>
            <View style={[styles.badge, styles.badgeRight, { backgroundColor: colors.sheetSurface, borderColor: colors.border }]}>
              <ShieldCheck size={20} color={colors.success} />
            </View>
          </Animated.View>
          <Animated.Text entering={FadeInDown.delay(80).duration(320)} style={[styles.title, { color: colors.onSurface }]}>
            Unlock with {label}
          </Animated.Text>
          <Animated.Text entering={FadeInDown.delay(140).duration(320)} style={[styles.sub, { color: colors.muted }]}>
            Open your gold vault in a second with {how}. Your MPIN stays as a backup and is still needed to redeem gold.
          </Animated.Text>
          <Animated.View entering={FadeInDown.delay(200).duration(320)} style={[styles.points, { borderColor: colors.border }]}>
            <Point text={kind === "lock" ? "Uses the screen lock already on this phone" : `Your ${label} never leaves this phone`} />
            <Point text="You can turn it off anytime in Security" />
          </Animated.View>
        </View>
        <Button title={`Enable ${label}`} size="lg" loading={busy} disabled={busy} onPress={onEnable} testID="bio-offer-enable" />
        <Button title="Skip for now" variant="outline" size="lg" disabled={busy} onPress={onSkip} style={{ marginTop: 12 }} testID="bio-offer-skip" />
      </View>
    </Animated.View>
  );
}

function Point({ text }: { text: string }) {
  return (
    <View style={styles.point}>
      <ShieldCheck size={16} color={colors.success} />
      <Text style={[styles.pointText, { color: colors.muted }]}>{text}</Text>
    </View>
  );
}

const styles = themed(() => ({
  root: { zIndex: 60, elevation: 60 },
  body: { flex: 1, paddingHorizontal: 24 },
  art: { width: 200, height: 200, alignSelf: "center", alignItems: "center", justifyContent: "center", marginBottom: 28 },
  ring: { position: "absolute", width: 196, height: 196, borderRadius: 98, borderWidth: 2 },
  disc: { width: 150, height: 150, borderRadius: 75, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", width: 44, height: 44, borderRadius: 22, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  badgeLeft: { left: 6, bottom: 22 },
  badgeRight: { right: 6, top: 22 },
  title: { fontFamily: fonts.bold, fontSize: 26, textAlign: "center" },
  sub: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 22, textAlign: "center", marginTop: 10, paddingHorizontal: 8 },
  points: { marginTop: 24, borderTopWidth: 1, paddingTop: 16, gap: 10, alignSelf: "center" },
  point: { flexDirection: "row", alignItems: "center", gap: 10 },
  pointText: { fontFamily: fonts.medium, fontSize: 13.5 },
}));
