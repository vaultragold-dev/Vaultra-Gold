/**
 * Web app on an iPhone / iPad: how to put the app on the Home Screen, shown before login (the Home Screen app keeps its
 * own login, so a customer who logs in first would have to do it twice). Once the shop's App Store link is saved in the
 * Master Panel, the same card sends the customer to the App Store instead. Never shown on phone builds.
 */
import * as Clipboard from "expo-clipboard";
import { Compass, Download, House, Share as ShareIcon, SquarePlus } from "lucide-react-native";
import React, { useEffect, useState } from "react";
import { Image, Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useToast } from "@/src/components/Toast";
import { Button } from "@/src/components/ui";
import { t } from "@/src/i18n";
import { tenantConfig } from "@/src/tenantConfig";
import { colors, fonts, radius, themed } from "@/src/theme";
import { storage } from "@/src/utils/storage";
import { isInAppBrowser, isInstalledWebApp, isIosWeb } from "@/src/webApp";

const KEY = "vdg_install_guide_at";
const AGAIN_AFTER = 7 * 24 * 3600 * 1000;
const appStore = tenantConfig.web?.appStoreUrl || "";

export function InstallGuide() {
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (!isIosWeb || !tenantConfig.tenantId || (isInstalledWebApp && !appStore)) return;
    storage.getItem(KEY, 0).then((at) => { if (Date.now() - Number(at || 0) > AGAIN_AFTER) setShow(true); });
  }, []);

  if (!show) return null;
  const close = () => { storage.setItem(KEY, Date.now()); setShow(false); };
  const copy = async () => {
    await Clipboard.setStringAsync(window.location.origin);
    toast("success", t("wa_copied"));
  };
  const steps = [
    { icon: ShareIcon, text: t("wa_step1") },
    { icon: SquarePlus, text: t("wa_step2") },
    { icon: House, text: t("wa_step3") },
  ];

  return (
    <View style={[StyleSheet.absoluteFill, styles.root, { backgroundColor: colors.bgA }]} testID="install-guide">
      <ScrollView contentContainerStyle={[styles.body, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 24 }]}>
        <Image source={{ uri: "/app-icon-512.png" }} style={styles.logo} />
        <Text style={styles.title}>{tenantConfig.appName}</Text>
        <Text style={styles.sub}>{appStore ? t("wa_store_sub") : isInAppBrowser ? t("wa_safari_sub") : t("wa_sub")}</Text>
        {appStore ? (
          <Button title={t("wa_store_btn")} size="lg" icon={<Download size={18} color={colors.onGold} />} onPress={() => Linking.openURL(appStore)} style={styles.cta} testID="install-appstore" />
        ) : isInAppBrowser ? (
          <Button title={t("wa_copy")} size="lg" icon={<Compass size={18} color={colors.onGold} />} onPress={copy} style={styles.cta} testID="install-copy" />
        ) : (
          <View style={styles.steps}>
            {steps.map((s, i) => (
              <View key={i} style={[styles.step, i > 0 && styles.line]}>
                <View style={styles.icon}><s.icon size={22} color={colors.brandSecondary} /></View>
                <Text style={styles.stepText}><Text style={styles.no}>{i + 1}. </Text>{s.text}</Text>
              </View>
            ))}
          </View>
        )}
        {!appStore && !isInAppBrowser ? <Text style={styles.note}>{t("wa_note")}</Text> : null}
        <Button title={t("wa_later")} variant="ghost" size="md" onPress={close} style={{ marginTop: 14, alignSelf: "stretch" }} testID="install-later" />
      </ScrollView>
    </View>
  );
}

const styles = themed(() => ({
  root: { zIndex: 9000 },
  body: { flexGrow: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, width: "100%", maxWidth: 480, alignSelf: "center" },
  logo: { width: 92, height: 92, borderRadius: 21 },
  title: { fontFamily: fonts.bold, fontSize: 24, color: colors.onSurface, textAlign: "center", marginTop: 18 },
  sub: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 22, color: colors.muted, textAlign: "center", marginTop: 8 },
  cta: { marginTop: 24, alignSelf: "stretch" },
  steps: { alignSelf: "stretch", marginTop: 24, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingHorizontal: 16 },
  step: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 15 },
  line: { borderTopWidth: 1, borderTopColor: colors.border },
  icon: { width: 42, height: 42, borderRadius: 12, backgroundColor: colors.brandTertiary, alignItems: "center", justifyContent: "center" },
  no: { fontFamily: fonts.bold, color: colors.onSurface },
  stepText: { flex: 1, fontFamily: fonts.medium, fontSize: 15, lineHeight: 21, color: colors.onSurface },
  note: { fontFamily: fonts.regular, fontSize: 13.5, lineHeight: 19, color: colors.muted, textAlign: "center", marginTop: 16 },
}));
