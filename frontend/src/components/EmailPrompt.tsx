/**
 * Bottom sheet "Verify your e-mail" shown after sign-in when the account's e-mail is not verified (the server says so:
 * user.email_verified). It waits until the MPIN pad / biometric offer and any app-open pop-up are closed, then shows
 * once per sign-in, and again at most once a week until the e-mail is verified.
 */
import { useRouter } from "expo-router";
import { MailCheck, ShieldCheck, X } from "lucide-react-native";
import React, { useCallback, useEffect, useState } from "react";
import { BackHandler, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut, SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "@/src/components/ui";
import { useApp } from "@/src/store/AppContext";
import { useAppLock } from "@/src/store/AppLock";
import { colors, fonts, themed } from "@/src/theme";
import { storage } from "@/src/utils/storage";

const WEEK = 7 * 24 * 3600 * 1000;

/** Marks one sign-in: the time of its OTP login. The token itself changes at every app start, so it cannot be used. */
function signInOf(token: string | null): string {
  try {
    const p = JSON.parse(atob((token || "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return String(p.otp_at || p.iat || "");
  } catch {
    return "";
  }
}

export function EmailPrompt() {
  const { token, booting, user } = useApp();
  const { ready } = useAppLock();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [show, setShow] = useState(false);
  const key = `email_prompt:${user?.id || ""}`;
  const session = signInOf(token);

  useEffect(() => {
    if (booting || !token || !ready || !user?.id || user.email_verified) return;
    let live = true;
    const id = setTimeout(async () => {
      const [at, s] = String(await storage.getItem<string>(key, "")).split("|");
      if (live && (s !== session || Date.now() - (Number(at) || 0) > WEEK)) setShow(true);
    }, 700);
    return () => { live = false; clearTimeout(id); };
  }, [booting, token, ready, user?.id, user?.email_verified, key, session]);

  const close = useCallback(() => {
    storage.setItem(key, `${Date.now()}|${session}`);
    setShow(false);
  }, [key, session]);

  useEffect(() => {
    if (!show) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { close(); return true; });
    return () => sub.remove();
  }, [show, close]);

  if (!show || !token || user?.email_verified) return null;
  return (
    <View style={[StyleSheet.absoluteFill, styles.root]} testID="email-prompt">
      <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(140)} style={StyleSheet.absoluteFill}>
        <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]} onPress={close} />
      </Animated.View>
      <Animated.View entering={SlideInDown.duration(300)} exiting={SlideOutDown.duration(200)}
        style={[styles.sheet, { backgroundColor: colors.sheetSurface, borderColor: colors.border, paddingBottom: insets.bottom + 20 }]}>
        <View style={[styles.grabber, { backgroundColor: colors.border }]} />
        <Pressable onPress={close} hitSlop={12} style={styles.x} accessibilityLabel="Close" testID="email-prompt-close">
          <X size={20} color={colors.muted} />
        </Pressable>
        <View style={[styles.icon, { backgroundColor: colors.brandTertiary }]}>
          <MailCheck size={34} color={colors.brandSecondary} />
          <View style={[styles.tick, { backgroundColor: colors.sheetSurface }]}><ShieldCheck size={18} color={colors.success} /></View>
        </View>
        <Text style={[styles.title, { color: colors.onSurface }]}>Verify your e-mail</Text>
        <Text style={[styles.sub, { color: colors.muted }]}>
          {user?.email ? `Confirm ${user.email} to secure your account` : "Add and confirm your e-mail to secure your account"} and get your
          invoices and important updates. It takes less than a minute.
        </Text>
        <Button title="Verify now" size="lg" onPress={() => { close(); router.push("/verify-email" as any); }} style={{ marginTop: 20 }} testID="email-prompt-go" />
        <Button title="Later" variant="ghost" size="sm" onPress={close} style={{ marginTop: 6 }} testID="email-prompt-later" />
      </Animated.View>
    </View>
  );
}

const styles = themed(() => ({
  root: { justifyContent: "flex-end", zIndex: 45, elevation: 45 },
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, borderWidth: 1, borderBottomWidth: 0, paddingHorizontal: 24, paddingTop: 12 },
  grabber: { width: 40, height: 4, borderRadius: 2, alignSelf: "center", marginBottom: 14 },
  x: { position: "absolute", top: 16, right: 16, zIndex: 2, width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  icon: { width: 84, height: 84, borderRadius: 42, alignItems: "center", justifyContent: "center", alignSelf: "center", marginTop: 8 },
  tick: { position: "absolute", right: -2, bottom: -2, width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  title: { fontFamily: fonts.bold, fontSize: 22, textAlign: "center", marginTop: 16 },
  sub: { fontFamily: fonts.regular, fontSize: 14.5, lineHeight: 21, textAlign: "center", marginTop: 8 },
}));
