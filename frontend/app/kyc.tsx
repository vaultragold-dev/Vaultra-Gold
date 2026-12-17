/**
 * Where the KYC provider sends the customer back after DigiLocker / the ₹1 bank check (<scheme>://kyc?kyc=success).
 * The profile screen underneath finishes the check and shows the result, so this screen only shows a short
 * "finishing" state and returns there (or opens the profile when the app was started by the link).
 */
import { useLocalSearchParams, useRouter } from "expo-router";
import { ShieldCheck } from "lucide-react-native";
import React, { useEffect } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import Animated, { FadeIn, ZoomIn } from "react-native-reanimated";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { colors, fonts, themed } from "@/src/theme";

export default function KycReturn() {
  const router = useRouter();
  const { kyc } = useLocalSearchParams<{ kyc?: string }>();
  const ok = kyc === "success";

  useEffect(() => {
    const id = setTimeout(() => {
      try {
        if (router.canGoBack()) router.back();
        else router.replace("/profile" as any);
      } catch {
        router.replace("/" as any);
      }
    }, 900);
    return () => clearTimeout(id);
  }, [router]);

  return (
    <View style={styles.root} testID="kyc-return">
      <GlassBackdrop />
      <Animated.View entering={FadeIn.duration(200)} style={styles.center}>
        <Animated.View entering={ZoomIn.duration(280)} style={[styles.icon, { backgroundColor: ok ? colors.successTint : colors.brandTertiary }]}>
          <ShieldCheck size={42} color={ok ? colors.success : colors.brandSecondary} />
        </Animated.View>
        <Text style={styles.title}>{ok ? "Verification received" : "Checking your verification"}</Text>
        <Text style={styles.sub}>Taking you back to your KYC status…</Text>
        <ActivityIndicator color={colors.brandSecondary} style={{ marginTop: 22 }} />
      </Animated.View>
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  icon: { width: 92, height: 92, borderRadius: 46, alignItems: "center", justifyContent: "center", marginBottom: 20 },
  title: { fontFamily: fonts.bold, fontSize: 21, color: colors.onSurface, textAlign: "center" },
  sub: { fontFamily: fonts.regular, fontSize: 14.5, color: colors.muted, textAlign: "center", marginTop: 8 },
}));
