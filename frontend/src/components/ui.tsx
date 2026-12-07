import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import React from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  PressableProps,
  ScrollView,
  StyleProp,
  StyleSheet,
  Text,
  TextStyle,
  View,
  ViewStyle,
} from "react-native";
import { KeyboardAvoidingView, KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "lucide-react-native";

import { cardShadow, colors, fonts, glassLift, isSlateGlass, lightOr, radius, SLATE_BTN, slateOr, themed } from "@/src/theme";

export function T({ style, weight = "regular", ...p }: React.ComponentProps<typeof Text> & { weight?: keyof typeof fonts }) {
  return <Text {...p} style={[{ fontFamily: fonts[weight], color: colors.onSurface }, style]} />;
}

/** Polished-gold surface for the one main action on a screen (fills its parent; parent needs overflow hidden). */
export function GoldFill({ radius: r = 16 }: { radius?: number }) {
  if (isSlateGlass()) {
    // Slate glass: the main action is a frosted white glass pill (mockup `.D .btn`), not a gold slab
    return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: r, backgroundColor: SLATE_BTN.fill, borderWidth: 1, borderColor: SLATE_BTN.border }]} />;
  }
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: r, overflow: "hidden" }]}>
      <LinearGradient colors={lightOr([colors.gold, colors.gold, colors.goldBright], [colors.goldBright, colors.gold, colors.goldDeep])} locations={[0, 0.45, 1]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
      <LinearGradient colors={[lightOr("rgba(255,255,255,0.22)", "rgba(255,255,255,0.38)"), "rgba(255,255,255,0)"]} start={{ x: 0.5, y: 0 }} end={{ x: 0.5, y: 1 }} style={styles.goldSheen} />
    </View>
  );
}

/** Small flourish under a heading: hairline - diamond - hairline. */
export function Ornament({ align = "left", style }: { align?: "left" | "center"; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.ornament, align === "center" && { alignSelf: "center" }, style]}>
      <View style={styles.ornLine} />
      <View style={styles.ornDiamond} />
      <View style={styles.ornLine} />
    </View>
  );
}

type BtnProps = PressableProps & {
  title: string;
  variant?: "gold" | "dark" | "outline" | "ghost" | "danger" | "success" | "adminOutline";
  loading?: boolean;
  icon?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  size?: "md" | "lg" | "sm";
};

export function Button({ title, variant = "gold", loading, icon, style, textStyle, size = "md", disabled, onPress, ...p }: BtnProps) {
  const v = BTN()[variant];
  const h = size === "lg" ? 56 : size === "sm" ? 40 : 48;
  return (
    <Pressable
      {...p}
      disabled={disabled || loading}
      onPress={(e) => {
        if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        onPress?.(e);
      }}
      style={({ pressed }) => [
        styles.btn,
        { height: h, backgroundColor: v.bg, borderColor: v.border, opacity: disabled ? 0.45 : pressed && variant === "gold" ? 0.88 : 1, transform: [{ scale: pressed ? 0.98 : 1 }] },
        pressed && v.pressed ? { backgroundColor: v.pressed } : null,
        style,
        variant === "gold" ? { overflow: "hidden" } : null,
      ]}
    >
      {variant === "gold" ? <GoldFill radius={15} /> : null}
      {loading ? (
        <ActivityIndicator color={v.fg} />
      ) : (
        <>
          {icon ? <View>{icon}</View> : null}
          <Text style={[styles.btnText, { color: v.fg, fontSize: size === "lg" ? 16 : size === "sm" ? 13 : 15 }, variant === "gold" && styles.btnTextGold, textStyle]}>{title}</Text>
        </>
      )}
    </Pressable>
  );
}

const BTN = (): Record<string, { bg: string; fg: string; border: string; pressed?: string }> => ({
  gold: { bg: slateOr("transparent", colors.gold), fg: colors.onGold, border: slateOr("transparent", colors.goldBright) },
  dark: { bg: colors.layer3ActiveFill, fg: colors.goldBright, border: colors.layer3ActiveBorder, pressed: colors.goldHair },
  outline: { bg: colors.layer3Fill, fg: colors.ink, border: colors.layer3Border, pressed: colors.layer3ActiveFill },
  ghost: { bg: "transparent", fg: colors.goldBright, border: "transparent" },
  danger: { bg: "rgba(225,29,72,0.78)", fg: lightOr("#FFFFFF", colors.ink), border: "rgba(253,164,175,0.6)" },
  success: { bg: "rgba(16,185,129,0.72)", fg: lightOr("#FFFFFF", colors.ink), border: "rgba(110,231,183,0.6)" },
  adminOutline: { bg: colors.adminSurfaceSecondary, fg: colors.adminOnSurface, border: colors.adminBorder },
});

export function Card({ style, children, testID }: { style?: StyleProp<ViewStyle>; children: React.ReactNode; testID?: string }) {
  return (
    <View testID={testID} style={[styles.card, style]}>
      {children}
    </View>
  );
}

const STATUS = (): Record<string, { bg: string; fg: string; label: string }> => ({
  completed: { bg: colors.successTint, fg: colors.success, label: "Completed" },
  processing: { bg: colors.warningTint, fg: colors.warning, label: "Processing" },
  cancelling: { bg: colors.warningTint, fg: colors.warning, label: "Cancelling" },
  pending: { bg: colors.warningTint, fg: colors.warning, label: "Pending" },
  reversed: { bg: colors.errorTint, fg: colors.error, label: "Reversed" },
  failed: { bg: colors.errorTint, fg: colors.error, label: "Failed" },
  approved: { bg: colors.successTint, fg: colors.success, label: "KYC Approved" },
  rejected: { bg: colors.errorTint, fg: colors.error, label: "KYC Rejected" },
  not_submitted: { bg: colors.layer3Fill, fg: colors.muted, label: "KYC Not Submitted" },
  active: { bg: colors.successTint, fg: colors.success, label: "Active" },
  paused: { bg: colors.layer3Fill, fg: colors.muted, label: "Paused" },
  collected: { bg: colors.successTint, fg: colors.success, label: "Collected" },
});

export function StatusBadge({ status, label, testID, dark }: { status: string; label?: string; testID?: string; dark?: boolean }) {
  const st = STATUS();
  const s = st[status] || st.pending;
  const bg = dark
    ? status === "completed" || status === "approved" || status === "collected" || status === "active"
      ? colors.adminSuccessTint
      : status === "reversed" || status === "rejected" || status === "failed"
        ? colors.adminErrorTint
        : colors.adminWarningTint
    : s.bg;
  const fg = dark && (s.fg === "#B45309" || s.fg === colors.muted) ? colors.warning : s.fg;
  return (
    <View testID={testID} style={[styles.badge, { backgroundColor: bg }]}>
      <View style={[styles.badgeDot, { backgroundColor: fg }]} />
      <Text style={[styles.badgeText, { color: fg }]}>{label || s.label}</Text>
    </View>
  );
}

export function Chip({
  label,
  selected,
  onPress,
  testID,
  dark,
}: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  testID?: string;
  dark?: boolean;
}) {
  const bg = dark ? (selected ? colors.adminGoldTint : colors.adminSurfaceSecondary) : selected ? colors.layer3ActiveFill : colors.layer3Fill;
  const fg = dark ? (selected ? colors.brandPrimary : colors.adminOnSurfaceTertiary) : colors.ink;
  const bc = dark ? (selected ? colors.brandPrimary : colors.adminBorder) : selected ? colors.layer3ActiveBorder : colors.layer3Border;
  return (
    <Pressable
      testID={testID}
      onPress={() => {
        if (Platform.OS !== "web") Haptics.selectionAsync().catch(() => {});
        onPress?.();
      }}
      style={[styles.chip, { backgroundColor: bg, borderColor: bc }]}
    >
      <Text style={[styles.chipText, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

export function ChipRow({ children, dark, style }: { children: React.ReactNode; dark?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ height: 56, backgroundColor: dark ? colors.adminSurface : "transparent" }, style]}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8, paddingHorizontal: 16, alignItems: "center" }}
      >
        {children}
      </ScrollView>
    </View>
  );
}

/** Bottom sheet built on Modal so it renders above tabs and headers. */
export function Sheet({
  visible,
  onClose,
  title,
  children,
  dark,
  testID,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  dark?: boolean;
  testID?: string;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1 }}>
        <View style={styles.sheetRoot}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} testID={testID ? `${testID}-backdrop` : undefined}>
            <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]} />
          </Pressable>
          <View
            testID={testID}
            style={[
              styles.sheet,
              { paddingBottom: insets.bottom + 16, backgroundColor: dark ? colors.adminSurfaceSecondary : colors.sheetSurface },
            ]}
          >
            <View style={[styles.grabber, { backgroundColor: dark ? colors.adminBorder : colors.borderStrong }]} />
            {title ? (
              <View style={styles.sheetHead}>
                <Text style={[styles.sheetTitle, { color: dark ? colors.adminOnSurface : colors.onSurface }]}>{title}</Text>
                <Pressable onPress={onClose} hitSlop={12} testID={testID ? `${testID}-close` : "sheet-close"} style={styles.closeBtn}>
                  <X size={20} color={dark ? colors.adminMuted : colors.muted} />
                </Pressable>
              </View>
            ) : null}
            <KeyboardAwareScrollView bottomOffset={72} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 20 }}>
              {children}
            </KeyboardAwareScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function Row({ label, value, bold, dark, testID }: { label: string; value: string; bold?: boolean; dark?: boolean; testID?: string }) {
  return (
    <View style={styles.row}>
      <Text style={[styles.rowLabel, { color: dark ? colors.adminMuted : colors.muted }, bold && { fontFamily: fonts.semibold, color: dark ? colors.adminOnSurface : colors.onSurface }]}>
        {label}
      </Text>
      <Text
        testID={testID}
        style={[styles.rowValue, { color: dark ? colors.adminOnSurface : colors.onSurface }, bold && { fontFamily: fonts.bold, fontSize: 16 }]}
      >
        {value}
      </Text>
    </View>
  );
}

const styles = themed(() => ({
  btn: {
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  btnText: { fontFamily: fonts.semibold, letterSpacing: -0.2 },
  btnTextGold: { fontFamily: fonts.bold, letterSpacing: 0.2 },
  goldSheen: { position: "absolute", left: 0, right: 0, top: 0, height: "52%" },
  ornament: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 7, alignSelf: "flex-start" },
  ornLine: { width: 20, height: StyleSheet.hairlineWidth * 2, backgroundColor: colors.goldHair },
  ornDiamond: { width: 5, height: 5, backgroundColor: colors.gold, transform: [{ rotate: "45deg" }] },
  card: {
    // Layer 2 transparent glass card (9% white, 24% border, elevation: 0 on Android to avoid muddy shadows).
    backgroundColor: colors.layer2FillB,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colors.layer2Border,
    padding: 16,
    ...(Platform.OS === "android" ? { elevation: 0 } : cardShadow),
    ...glassLift(),
    ...(Platform.OS === "web" ? ({ backdropFilter: "blur(20px) saturate(135%)" } as any) : null),
  },
  badge: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, height: 24, borderRadius: radius.pill, alignSelf: "flex-start" },
  badgeDot: { width: 6, height: 6, borderRadius: 3 },
  badgeText: { fontFamily: fonts.semibold, fontSize: 11 },
  chip: { height: 36, paddingHorizontal: 16, borderRadius: 14, borderWidth: 1, justifyContent: "center", flexShrink: 0 },
  chipText: { fontFamily: fonts.semibold, fontSize: 13 },
  sheetRoot: { flex: 1, justifyContent: "flex-end" },
  sheet: { borderTopLeftRadius: 30, borderTopRightRadius: 30, maxHeight: "92%", paddingTop: 8, width: "100%", maxWidth: 640, alignSelf: "center", borderWidth: StyleSheet.hairlineWidth, borderColor: colors.glassBorder, overflow: "hidden" },
  grabber: { width: 40, height: 4, borderRadius: 2, alignSelf: "center", marginBottom: 8 },
  sheetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingVertical: 8 },
  sheetTitle: { fontFamily: fonts.displayBold, fontSize: 22, letterSpacing: -0.2 },
  closeBtn: { width: 44, height: 44, alignItems: "flex-end", justifyContent: "center" },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 6 },
  rowLabel: { fontFamily: fonts.regular, fontSize: 14 },
  rowValue: { fontFamily: fonts.semibold, fontSize: 14 },
}));
