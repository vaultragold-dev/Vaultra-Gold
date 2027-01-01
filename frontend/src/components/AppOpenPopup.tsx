/**
 * The pop-up a customer sees when they open the app: the newest unread rate alert (sudden dip or rise) and unread
 * messages from the shop or Vaultra. The server decides what qualifies (GET /notifications -> popup), so the rules can
 * change without a new build; this phone only remembers the newest one it has shown, so each is shown once.
 *
 * Drawn as a plain overlay (not a Modal) inside AppLockProvider: the MPIN lock screen is rendered after it and so
 * stays on top. The customer unlocks first and then finds the pop-up waiting.
 */
import { useRouter } from "expo-router";
import { Megaphone, Target, TrendingDown, TrendingUp, X } from "lucide-react-native";
import React, { useCallback, useEffect, useState } from "react";
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut } from "react-native-reanimated";

import { Button } from "@/src/components/ui";
import { t } from "@/src/i18n";
import { PopupNotif, useApp } from "@/src/store/AppContext";
import { colors, fonts, themed } from "@/src/theme";
import { storage } from "@/src/utils/storage";

const KEY = "popup_seen_at";
const isRate = (n: PopupNotif) => n.type === "price_target" || n.type === "price_dip" || n.type === "price_rise";
const at = (n: PopupNotif) => Date.parse(n.created_at) || 0;

function timeAgo(iso: string) {
  const s = Math.max(0, (Date.now() - (Date.parse(iso) || Date.now())) / 1000);
  if (s < 60) return "Just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function AppOpenPopup() {
  const { token, booting, user, popups } = useApp();
  const router = useRouter();
  const uid = user?.id || "";
  /** Time of the newest pop-up this customer has already been shown on this phone. null = not read from storage yet. */
  const [seen, setSeen] = useState<number | null>(null);
  const [open, setOpen] = useState<PopupNotif[]>([]);

  useEffect(() => {
    setSeen(null);
    setOpen([]);
    if (!uid) return;
    let live = true;
    storage.getItem<number>(`${KEY}:${uid}`, 0).then((v) => live && setSeen(Number(v) || 0));
    return () => { live = false; };
  }, [uid]);

  useEffect(() => {
    if (booting || !token || seen === null) return;
    const fresh = popups.filter((n) => at(n) > seen);
    if (fresh.length) setOpen((cur) => (cur.length ? cur : fresh));
  }, [popups, seen, booting, token]);

  const close = useCallback(() => {
    setOpen((cur) => {
      if (cur.length && uid) {
        const newest = Math.max(...cur.map(at));
        setSeen(newest);
        storage.setItem(`${KEY}:${uid}`, newest);
      }
      return [];
    });
  }, [uid]);

  useEffect(() => {
    if (!open.length) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { close(); return true; });
    return () => sub.remove();
  }, [open.length, close]);

  if (!open.length || !token) return null;
  const first = open[0];
  const many = open.length > 1;
  const rate = isRate(first);
  const Icon = first.type === "price_target" ? Target : first.type === "price_dip" ? TrendingDown : first.type === "price_rise" ? TrendingUp : Megaphone;
  const good = first.type === "price_dip" || first.type === "price_target";
  const tint = good ? colors.success : colors.brandSecondary;
  const go = () => {
    close();
    try {
      router.navigate(many || !rate ? "/notifications" : "/");
    } catch {}
  };

  return (
    <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(140)} style={[StyleSheet.absoluteFill, styles.root]} testID="app-open-popup">
      <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]} onPress={close} testID="app-open-popup-backdrop" />
      <Animated.View entering={FadeInDown.duration(240)} style={[styles.card, { backgroundColor: colors.sheetSurface, borderColor: colors.border }]}>
        <Pressable onPress={close} hitSlop={12} style={styles.x} testID="app-open-popup-x" accessibilityLabel={t("popup_close")}>
          <X size={20} color={colors.muted} />
        </Pressable>
        <View style={[styles.icon, { backgroundColor: good ? colors.successTint : colors.brandTertiary }]}>
          <Icon size={26} color={tint} />
        </View>
        <Text style={[styles.eyebrow, { color: tint }]}>{(rate ? t("popup_rate_alert") : t("popup_message")).toUpperCase()}</Text>
        <ScrollView style={styles.scroll} showsVerticalScrollIndicator={false}>
          <Text style={[styles.title, { color: colors.onSurface }]} testID="app-open-popup-title">{first.title}</Text>
          {first.message ? <Text style={[styles.msg, { color: colors.muted }]}>{first.message}</Text> : null}
          <Text style={[styles.time, { color: colors.mutedLight }]}>{timeAgo(first.created_at)}</Text>
          {open.slice(1).map((n) => (
            <View key={n.id} style={[styles.more, { borderColor: colors.border }]}>
              <Text style={[styles.moreTitle, { color: colors.onSurface }]} numberOfLines={2}>{n.title}</Text>
              <Text style={[styles.time, { color: colors.mutedLight, marginTop: 2 }]}>{timeAgo(n.created_at)}</Text>
            </View>
          ))}
        </ScrollView>
        <Button title={many ? t("popup_view_all") : rate ? t("popup_see_rate") : t("popup_view")} onPress={go} style={{ marginTop: 16 }} testID="app-open-popup-go" />
        <Button title={t("popup_close")} variant="ghost" size="sm" onPress={close} style={{ marginTop: 6 }} testID="app-open-popup-close" />
      </Animated.View>
    </Animated.View>
  );
}

const styles = themed(() => ({
  root: { alignItems: "center", justifyContent: "center", padding: 24, zIndex: 50, elevation: 50 },
  card: { width: "100%", maxWidth: 420, maxHeight: "80%", borderRadius: 24, borderWidth: 1, padding: 22, paddingTop: 26 },
  x: { position: "absolute", top: 14, right: 14, zIndex: 2, width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  icon: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", alignSelf: "center" },
  eyebrow: { fontFamily: fonts.bold, fontSize: 11, letterSpacing: 1.4, textAlign: "center", marginTop: 12 },
  scroll: { flexGrow: 0, marginTop: 8 },
  title: { fontFamily: fonts.bold, fontSize: 19, lineHeight: 25, textAlign: "center" },
  msg: { fontFamily: fonts.regular, fontSize: 14.5, lineHeight: 21, textAlign: "center", marginTop: 8 },
  time: { fontFamily: fonts.medium, fontSize: 12, textAlign: "center", marginTop: 8 },
  more: { borderTopWidth: 1, marginTop: 12, paddingTop: 10 },
  moreTitle: { fontFamily: fonts.semibold, fontSize: 14, textAlign: "center" },
}));
