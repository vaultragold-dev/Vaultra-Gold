/**
 * Any link the app does not know (an old notification, a mistyped or outdated link) lands here instead of the
 * developer "Unmatched Route" page: a friendly message and a way home.
 */
import { useCanGoBack, useRouter } from "expo-router";
import { Compass } from "lucide-react-native";
import React from "react";
import { Text, View } from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { Button } from "@/src/components/ui";
import { colors, fonts, themed } from "@/src/theme";

export default function NotFound() {
  const router = useRouter();
  const canBack = useCanGoBack();
  const home = () => router.replace("/" as any);
  return (
    <View style={styles.root} testID="not-found">
      <GlassBackdrop />
      <Animated.View entering={FadeInDown.duration(260)} style={styles.center}>
        <View style={[styles.icon, { backgroundColor: colors.brandTertiary }]}>
          <Compass size={40} color={colors.brandSecondary} />
        </View>
        <Text style={styles.title}>This page isn&apos;t available</Text>
        <Text style={styles.sub}>The link may be old or incomplete. Your account and your gold are safe.</Text>
        <Button title="Go to Home" size="lg" onPress={home} style={{ marginTop: 26, alignSelf: "stretch" }} testID="not-found-home" />
        {canBack ? (
          <Button title="Go back" variant="ghost" size="sm" onPress={() => router.back()} style={{ marginTop: 6 }} testID="not-found-back" />
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  icon: { width: 88, height: 88, borderRadius: 44, alignItems: "center", justifyContent: "center", marginBottom: 20 },
  title: { fontFamily: fonts.bold, fontSize: 21, color: colors.onSurface, textAlign: "center" },
  sub: { fontFamily: fonts.regular, fontSize: 14.5, lineHeight: 21, color: colors.muted, textAlign: "center", marginTop: 8 },
}));
