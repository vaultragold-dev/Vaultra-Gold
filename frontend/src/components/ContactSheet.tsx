import * as Haptics from "expo-haptics";
import { Globe, Mail, Phone, X as Close } from "lucide-react-native";
import React, { useEffect } from "react";
import { Linking, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";

import { useToast } from "@/src/components/Toast";
import { socialUrl, useShopLinks, waUrl } from "@/src/store/ShopList";
import { colors, fonts, SLATE_BTN, slateOr, themed } from "@/src/theme";

/* ---------------- brand marks (lucide has no brand icons) ---------------- */

function WhatsAppIcon({ size = 26 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        fill="#25D366"
        d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"
      />
    </Svg>
  );
}

function XIcon({ size = 22 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path fill="#111111" d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />
    </Svg>
  );
}

function YouTubeIcon({ size = 28 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        fill="#FF0000"
        d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814z"
      />
      <Path fill="#FFFFFF" d="M9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
    </Svg>
  );
}

function FacebookIcon({ size = 28 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Circle cx={12} cy={12} r={12} fill="#1877F2" />
      <Path fill="#FFFFFF" d="M13.4 24v-8.6h2.9l.45-3.4H13.4V9.9c0-.97.28-1.64 1.68-1.64h1.78V5.23c-.31-.04-1.37-.13-2.6-.13-2.57 0-4.33 1.57-4.33 4.45V12H7v3.4h2.93V24Z" />
    </Svg>
  );
}

function InstagramIcon({ size = 28 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Defs>
        <LinearGradient id="ig" x1="0" y1="1" x2="1" y2="0">
          <Stop offset="0" stopColor="#FEDA75" />
          <Stop offset="0.3" stopColor="#FA7E1E" />
          <Stop offset="0.55" stopColor="#D62976" />
          <Stop offset="0.8" stopColor="#962FBF" />
          <Stop offset="1" stopColor="#4F5BD5" />
        </LinearGradient>
      </Defs>
      <Rect x={2} y={2} width={20} height={20} rx={6} fill="none" stroke="url(#ig)" strokeWidth={2.2} />
      <Circle cx={12} cy={12} r={4.4} fill="none" stroke="url(#ig)" strokeWidth={2.2} />
      <Circle cx={17.4} cy={6.6} r={1.3} fill="#D62976" />
    </Svg>
  );
}

/* ---------------- sheet ---------------- */

type Action = { id: string; label: string; icon: React.ReactNode; url: string };

/**
 * Contact speed-dial: dimmed full-screen overlay with round white buttons (brand icons) + labels,
 * stacked above a close ✕ near the bottom-right (where the Contact tab sits). Only links the shop set are shown.
 */
export function ContactSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const { links, loaded, reload } = useShopLinks();

  useEffect(() => {
    if (!visible) return;
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const actions: Action[] = [];
  const blue = "#1A73E8";
  if (links.phone) actions.push({ id: "call", label: "Call", icon: <Phone size={24} color={blue} strokeWidth={2} />, url: `tel:${String(links.phone).replace(/[^\d+]/g, "")}` });
  if (links.whatsapp) actions.push({ id: "whatsapp", label: "WhatsApp Us", icon: <WhatsAppIcon />, url: waUrl(links.whatsapp) });
  if (links.website) actions.push({ id: "website", label: "Website", icon: <Globe size={25} color={blue} strokeWidth={1.9} />, url: socialUrl("website", links.website) });
  if (links.x) actions.push({ id: "x", label: "X", icon: <XIcon />, url: socialUrl("x", links.x) });
  if (links.youtube) actions.push({ id: "youtube", label: "YouTube", icon: <YouTubeIcon />, url: socialUrl("youtube", links.youtube) });
  if (links.facebook) actions.push({ id: "facebook", label: "Facebook", icon: <FacebookIcon />, url: socialUrl("facebook", links.facebook) });
  if (links.instagram) actions.push({ id: "instagram", label: "Instagram", icon: <InstagramIcon />, url: socialUrl("instagram", links.instagram) });
  if (links.email) actions.push({ id: "email", label: "Email", icon: <Mail size={24} color="#EA4335" strokeWidth={1.9} />, url: `mailto:${links.email}` });

  const open = async (a: Action) => {
    if (Platform.OS !== "web") Haptics.selectionAsync().catch(() => {});
    try {
      await Linking.openURL(a.url);
      onClose();
    } catch {
      toast("error", `Couldn't open ${a.label}`, a.id === "whatsapp" ? "Is WhatsApp installed?" : undefined);
    }
  };

  const n = actions.length;

  return (
    <Modal visible={visible} transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      {visible ? (
        <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(150)} style={styles.fill}>
          <Pressable style={[StyleSheet.absoluteFill, styles.dim]} onPress={onClose} testID="contact-sheet-backdrop" accessibilityLabel="Close contact options" />
          <View style={[styles.stack, { paddingBottom: Math.max(insets.bottom, 8) + 6 }]} pointerEvents="box-none">
            {!loaded ? (
              <Text style={styles.note}>Loading…</Text>
            ) : n === 0 ? (
              <Text style={styles.note}>The shop has not added contact details yet.</Text>
            ) : null}
            {actions.map((a, i) => (
              <Animated.View key={a.id} entering={FadeInDown.springify().damping(15).delay((n - 1 - i) * 35)}>
                <Pressable onPress={() => open(a)} style={({ pressed }) => [styles.item, pressed && { transform: [{ scale: 0.95 }] }]} testID={`contact-${a.id}`} accessibilityRole="button" accessibilityLabel={a.label}>
                  <Text style={styles.label} numberOfLines={1}>{a.label}</Text>
                  <View style={styles.btn}>{a.icon}</View>
                </Pressable>
              </Animated.View>
            ))}
            <Animated.View entering={FadeIn.duration(200)}>
              <Pressable onPress={onClose} style={({ pressed }) => [styles.item, pressed && { transform: [{ scale: 0.95 }] }]} testID="contact-close" accessibilityRole="button" accessibilityLabel="Close">
                <View style={[styles.btn, styles.closeBtn]}>
                  <Close size={24} color={colors.onGold} strokeWidth={2.2} />
                </View>
              </Pressable>
            </Animated.View>
          </View>
        </Animated.View>
      ) : null}
    </Modal>
  );
}

const styles = themed(() => ({
  fill: { flex: 1 },
  dim: { backgroundColor: "rgba(6,4,4,0.72)" },
  stack: { position: "absolute", right: 16, bottom: 0, left: 16, alignItems: "flex-end", gap: 12 },
  item: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 14 },
  label: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    color: "#FFFFFF",
    letterSpacing: 0.2,
    textShadowColor: "rgba(0,0,0,0.6)",
    textShadowRadius: 6,
    textShadowOffset: { width: 0, height: 1 },
  },
  btn: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    ...(Platform.OS === "android" ? { elevation: 6 } : { shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 10, shadowOffset: { width: 0, height: 4 } }),
  },
  closeBtn: { backgroundColor: slateOr(SLATE_BTN.fill, colors.gold), borderWidth: 1, borderColor: slateOr(SLATE_BTN.border, colors.goldBright) },
  note: { fontFamily: fonts.medium, fontSize: 13, color: "#FFFFFF", marginBottom: 4, textAlign: "right" },
}));
