import { useRouter } from "expo-router";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { ArrowLeft, Bell, Coins, Heart, Menu, ShoppingBag } from "lucide-react-native";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Glass, LiquidGlass } from "@/src/components/Glass";
import { SideMenu } from "@/src/components/SideMenu";
import { grams, inr } from "@/src/format";
import { useApp } from "@/src/store/AppContext";
import { useShopList } from "@/src/store/ShopList";
import { colors, fonts, lightOr, themed } from "@/src/theme";

export function PulseDot({ color = colors.success, size = 7 }: { color?: string; size?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
  );
}

export function LiveTicker({ testID = "live-gold-ticker", onSelect }: { testID?: string; onSelect?: (metal: "gold" | "silver") => void }) {
  const { price, priceError } = useApp();
  const up = (price?.change_pct ?? 0) >= 0;
  const sUp = (price?.silver?.change_pct ?? 0) >= 0;
  const bad = priceError || price?.offline || price?.rates_hidden;
  const show = !!price && price.has_live !== false;

  const fmt2 = (n?: number) => (n ? `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "—");
  return (
    <LiquidGlass
      testID={testID}
      layer={1}
      radius={999}
      style={styles.tickerWrap}
      innerStyle={styles.ticker}
    >
      <PulseDot color={bad ? colors.error : colors.success} />
      {bad ? (
        <Text numberOfLines={1} style={[styles.tickerLive, { color: colors.error, flex: 1 }]}>
          {priceError ? "NO NETWORK" : price?.rates_hidden ? "RATES HIDDEN" : "RATES PAUSED"}
        </Text>
      ) : (
        <>
          <Pressable style={styles.tickSeg} onPress={() => onSelect?.("gold")} disabled={!onSelect} hitSlop={4}>
            <Text style={styles.tickerLabel} numberOfLines={1}>Gold 24K</Text>
            <Text style={styles.tickerPrice} numberOfLines={1} testID="live-gold-price">{show ? fmt2(price?.buy) : "—"}</Text>
            <Text style={[styles.tickerArrow, { color: up ? colors.success : colors.error }]}>{up ? "▲" : "▼"}</Text>
          </Pressable>
          <View style={styles.tickDivider} />
          <Pressable style={styles.tickSeg} onPress={() => onSelect?.("silver")} disabled={!onSelect} hitSlop={4}>
            <Text style={styles.tickerLabel} numberOfLines={1}>Silver</Text>
            <Text style={styles.tickerPrice} numberOfLines={1} testID="live-silver-price">{show ? fmt2(price?.silver?.buy) : "—"}</Text>
            <Text style={[styles.tickerArrow, { color: sUp ? colors.success : colors.error }]}>{sUp ? "▲" : "▼"}</Text>
          </Pressable>
        </>
      )}
    </LiquidGlass>
  );
}

export function LogoMark({ size = 36 }: { size?: number }) {
  const { tenantLogo, tenantName } = useApp();
  const [imgError, setImgError] = useState(false);

  if (tenantLogo && !imgError) {
    return (
      <View
        style={[
          styles.logoMark,
          {
            width: size,
            height: size,
            borderRadius: Math.max(10, size * 0.30),
            overflow: "hidden",
            backgroundColor: lightOr("rgba(255,255,255,0.60)", "rgba(255,255,255,0.12)"),
            borderWidth: 1,
            borderColor: colors.goldHair,
          },
        ]}
      >
        <Image
          source={{ uri: tenantLogo }}
          style={{ width: "100%", height: "100%" }}
          contentFit="cover"
          transition={200}
          onError={() => setImgError(true)}
        />
      </View>
    );
  }

  const initials = (tenantName || "G").split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();

  return (
    <LinearGradient
      colors={lightOr(["rgba(255,255,255,0.78)", "rgba(255,255,255,0.46)"], ["rgba(255,255,255,0.24)", "rgba(255,255,255,0.10)"])}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[
        styles.logoMark,
        {
          width: size,
          height: size,
          borderRadius: Math.max(10, size * 0.30),
          borderWidth: 1,
          borderColor: colors.layer3ActiveBorder,
        },
      ]}
    >
      <Text style={{ fontFamily: fonts.displayBold, fontSize: size * 0.42, color: colors.ink }}>
        {initials}
      </Text>
    </LinearGradient>
  );
}

function CountBadge({ n, testID }: { n: number; testID?: string }) {
  if (!n) return null;
  return (
    <View style={styles.badge} testID={testID} pointerEvents="none">
      <Text style={styles.badgeText}>{n > 9 ? "9+" : n}</Text>
    </View>
  );
}

function HeadIcon({ onPress, testID, label, children, count }: { onPress: () => void; testID: string; label: string; children: React.ReactNode; count?: number }) {
  return (
    <Pressable onPress={onPress} hitSlop={4} testID={testID} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [{ position: "relative" }, pressed && { opacity: 0.8, transform: [{ scale: 0.94 }] }]}>
      <Glass layer={3} radius={13} style={styles.iconSmall}>
        {children}
      </Glass>
      <CountBadge n={count ?? 0} testID={`${testID}-count`} />
    </Pressable>
  );
}

/**
 * Home header (Kalamandir structure, royal look):
 * menu ☰ left · shop logo + name centred (tap = scroll to top) · bag, wishlist, bell right.
 */
export function HomeHeader({ onLogoPress }: { onSelectMetal?: (metal: "gold" | "silver") => void; onLogoPress?: () => void } = {}) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { token, unreadNotifs, tenantName } = useApp();
  const { bagCount, wishlistCount } = useShopList();
  const [menu, setMenu] = useState(false);

  return (
    <View style={[styles.header, styles.homeHeader, { paddingTop: insets.top + 6 }]}>
      <View style={styles.homeRow}>
        <View style={styles.side}>
          <Pressable onPress={() => setMenu(true)} hitSlop={6} testID="header-menu-button" accessibilityLabel="Open menu">
            <Glass layer={3} radius={13} style={styles.iconSmall}>
              <Menu size={19} color={colors.gold} strokeWidth={1.8} />
            </Glass>
          </Pressable>
        </View>
        <Pressable onPress={onLogoPress} style={styles.centerBrand} testID="header-brand" accessibilityRole="button" accessibilityLabel={`${tenantName || "Home"}, scroll to top`}>
          <Text style={styles.brandCenter} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.72}>
            {tenantName || "Digital Gold"}
          </Text>
        </Pressable>
        <View style={[styles.side, styles.sideRight]}>
          <HeadIcon testID="header-bag-button" label="Bag" count={bagCount} onPress={() => router.push("/cart" as any)}>
            <ShoppingBag size={17} color={colors.gold} strokeWidth={1.8} />
          </HeadIcon>
          <HeadIcon testID="header-wishlist-button" label="Wishlist" count={wishlistCount} onPress={() => router.push("/wishlist" as any)}>
            <Heart size={17} color={colors.gold} strokeWidth={1.8} />
          </HeadIcon>
          <HeadIcon testID="header-notification-bell" label="Notifications" count={token ? unreadNotifs : 0} onPress={() => router.push(token ? "/notifications" : "/login")}>
            <Bell size={17} color={colors.gold} strokeWidth={1.8} />
          </HeadIcon>
        </View>
      </View>
      <SideMenu visible={menu} onClose={() => setMenu(false)} />
    </View>
  );
}

/** Compact "My vault  0.1234 g  ≈ ₹x" pill (logged-in customers). */
export function VaultPill({ style }: { style?: any }) {
  const router = useRouter();
  const { token, vault, price } = useApp();
  if (!token) return null;
  const g = vault?.user.gold_grams ?? 0;
  return (
    <Pressable testID="vault-balance-pill" onPress={() => router.push("/vault")} style={({ pressed }) => [style, pressed && { opacity: 0.9, transform: [{ scale: 0.985 }] }]}>
      <LiquidGlass layer={1} radius={999} style={{ height: 38 }} innerStyle={styles.balancePill}>
        <Coins size={14} color={colors.gold} strokeWidth={1.8} />
        <Text style={styles.balanceLabel}>My vault</Text>
        <Text style={styles.balanceGrams} numberOfLines={1}>{grams(g)}</Text>
        <Text style={styles.balanceInr} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{price?.has_live === false ? "Rates paused" : `≈ ${inr(vault?.current_value ?? 0)}`}</Text>
      </LiquidGlass>
    </Pressable>
  );
}

export function ScreenHeader({ title, subtitle, right, showBack = false }: { title: string; subtitle?: string; right?: React.ReactNode; showBack?: boolean }) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  return (
    <View style={[styles.header, { paddingTop: insets.top + 8, paddingBottom: 12 }]}>
      <View style={styles.headRow}>
        {showBack ? (
          <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} testID="screen-back-button">
            <Glass layer={3} radius={14} style={styles.iconSquircle}>
              <ArrowLeft size={19} color={colors.gold} strokeWidth={1.8} />
            </Glass>
          </Pressable>
        ) : null}
        <View style={{ flex: 1 }}>
          <Text style={styles.screenTitle}>{title}</Text>
          {subtitle ? <Text style={styles.screenSub}>{subtitle}</Text> : null}
        </View>
        {right}
      </View>
    </View>
  );
}

const styles = themed(() => ({
  headRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  homeHeader: { paddingHorizontal: 12, paddingBottom: 10 },
  homeRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  side: { flexDirection: "row", alignItems: "center" },
  sideRight: { justifyContent: "flex-end", gap: 6 },
  centerBrand: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
  brandCenter: { flexShrink: 1, fontFamily: fonts.displayBold, fontSize: 19, lineHeight: 24, color: colors.ink, letterSpacing: 0.35, textAlign: "center" },
  iconSmall: { width: 34, height: 34 },
  iconSquircle: { width: 42, height: 42 },
  logoMark: { alignItems: "center", justifyContent: "center" },
  eyebrow: { fontFamily: fonts.semibold, fontSize: 9.5, letterSpacing: 2, color: colors.gold, textTransform: "uppercase" },
  brand: { fontFamily: fonts.displayBold, fontSize: 19, lineHeight: 23, letterSpacing: 0.1, color: colors.ink },
  profileWrap: { height: 42, maxWidth: 124 },
  profileContent: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12 },
  profileText: { fontFamily: fonts.semibold, fontSize: 12.5, color: colors.goldBright },
  badge: {
    position: "absolute",
    top: -3,
    right: -3,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "#E11D48",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.45)",
  },
  badgeText: { fontFamily: fonts.bold, fontSize: 10, color: lightOr("#FFFFFF", colors.ink) },
  pillsRow: { flexDirection: "row", gap: 8, marginTop: 10, alignItems: "center" },
  tickerWrap: { flex: 1, height: 40 },
  ticker: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    paddingHorizontal: 12,
  },
  tickerLabel: { fontFamily: fonts.semibold, fontSize: 11, color: colors.gold },
  tickerPrice: { fontFamily: fonts.bold, fontSize: 13.5, color: colors.ink, letterSpacing: -0.2, flexShrink: 1, fontVariant: ["tabular-nums"] },
  tickerArrow: { fontFamily: fonts.bold, fontSize: 9 },
  tickSeg: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, flex: 1, justifyContent: "center" },
  tickDivider: { width: 1, height: 16, backgroundColor: colors.divider, marginHorizontal: 2 },
  tickerLive: { fontFamily: fonts.bold, fontSize: 10, letterSpacing: 0.4 },
  balancePill: {
    flex: 1,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  balanceLabel: { fontFamily: fonts.semibold, fontSize: 11, color: colors.muted, letterSpacing: 0.3 },
  balanceGrams: { fontFamily: fonts.displayBold, fontSize: 14.5, color: colors.goldBright },
  balanceInr: { flex: 1, textAlign: "right", fontFamily: fonts.semibold, fontSize: 12.5, color: colors.ink },
  screenTitle: { fontFamily: fonts.displayBold, fontSize: 27, letterSpacing: -0.2, color: colors.ink },
  screenSub: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, marginTop: 2 },
  header: { backgroundColor: "transparent", paddingHorizontal: 16, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
}));
