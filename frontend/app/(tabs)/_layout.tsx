import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { Tabs, useRouter } from "expo-router";
import { CircleUserRound, Gem, Phone, PiggyBank, Wallet } from "lucide-react-native";
import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ContactSheet } from "@/src/components/ContactSheet";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, slateOr, themed } from "@/src/theme";

/** Height of the dock above the bottom safe-area inset. Screens already keep max(inset,12)+72 px free at the bottom. */
const DOCK_HEIGHT = 62;

type BarProps = {
  state: { index: number; routes: { key: string; name: string }[] };
  navigation?: { navigate?: (name: string) => void; emit?: (e: any) => any };
};

type Item = { id: string; label: string; Icon: any; route?: string; onPress?: () => void };

/**
 * Sticky bottom bar (Kalamandir structure, royal look): My Profile · Wallet · Gold SIP · Jewellery · Contact.
 * Home (index) is the first screen but has no button; the menu/logo/back bring the customer home.
 */
function DockBar({ state, navigation }: BarProps) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { token } = useApp();
  const [contact, setContact] = useState(false);
  const current = state.routes[state.index]?.name;

  const tap = (fn: () => void) => () => {
    if (Platform.OS !== "web") Haptics.selectionAsync().catch(() => {});
    fn();
  };

  const go = (name: string) => {
    // expo-router's custom tabBar does not always pass `navigation`; the router works in every case
    if (current === name) { router.navigate("/" as any); return; }  // tapping the open tab again goes back Home
    try {
      const route = state.routes.find((r) => r.name === name);
      const ev = route && navigation?.emit ? navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true }) : null;
      if (ev?.defaultPrevented) return;
    } catch {}
    router.navigate(`/${name}` as any);
  };

  const items: Item[] = [
    { id: "profile", label: "My Profile", Icon: CircleUserRound, onPress: () => router.push(token ? "/profile" : "/login") },
    { id: "vault", label: "Wallet", Icon: Wallet, route: "vault" },
    { id: "sip", label: "Gold SIP", Icon: PiggyBank, route: "sip" },
    { id: "jewellery", label: "Jewellery", Icon: Gem, route: "jewellery" },
    { id: "contact", label: "Contact", Icon: Phone, onPress: () => setContact(true) },
  ];

  return (
    <>
      <View style={[styles.dock, { height: DOCK_HEIGHT + Math.max(insets.bottom, 6), paddingBottom: Math.max(insets.bottom, 6) }]} testID="bottom-dock">
        {Platform.OS === "ios" ? <BlurView intensity={24} tint={colors.glassTint as any} style={StyleSheet.absoluteFill} /> : null}
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.dockFill }]} />
        <View pointerEvents="none" style={styles.rim} />
        {items.map(({ id, label, Icon, route, onPress }) => {
          const active = (!!route && current === route) || (id === "contact" && contact);
          return (
            <Pressable
              key={id}
              testID={`tab-${id}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={label}
              onPress={tap(() => (route ? go(route) : onPress?.()))}
              style={({ pressed }) => [styles.item, pressed && { opacity: 0.75 }]}
            >
              <View style={[styles.lens, active && styles.lensOn]}>
                <Icon size={20} color={active ? slateOr("#FFFFFF", colors.goldBright) : colors.mutedLight} strokeWidth={active ? 2 : 1.7} />
              </View>
              <Text style={[styles.label, active && styles.labelOn]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <ContactSheet visible={contact} onClose={() => setContact(false)} />
    </>
  );
}

export default function TabLayout() {
  return (
    <Tabs
      tabBar={(props: any) => <DockBar state={props.state} navigation={props.navigation} />}
      screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: "transparent" } }}
    >
      <Tabs.Screen name="index" options={{ title: "Home" }} />
      <Tabs.Screen name="vault" options={{ title: "Wallet" }} />
      <Tabs.Screen name="sip" options={{ title: "Gold SIP" }} />
      <Tabs.Screen name="jewellery" options={{ title: "Jewellery" }} />
    </Tabs>
  );
}

const styles = themed(() => ({
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "stretch",
    paddingHorizontal: 4,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    overflow: "hidden",
    borderTopWidth: 1,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderColor: colors.goldHair,
    ...(Platform.OS === "web" ? ({ backdropFilter: "blur(22px) saturate(135%)" } as any) : null),
  },
  rim: { position: "absolute", left: 40, right: 40, top: 0, height: 1, backgroundColor: colors.rimLight },
  item: { flex: 1, minWidth: 0, alignItems: "center", justifyContent: "center", paddingTop: 6, gap: 3 },
  lens: { width: 46, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "transparent" },
  lensOn: { backgroundColor: colors.layer3ActiveFill, borderColor: colors.layer3ActiveBorder },
  label: { fontFamily: fonts.semibold, fontSize: 10.5, lineHeight: 13, letterSpacing: 0.2, color: colors.mutedLight },
  labelOn: { color: slateOr("#FFFFFF", colors.goldBright) },
}));
