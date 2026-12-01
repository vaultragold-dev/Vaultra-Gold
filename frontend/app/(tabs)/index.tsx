import { useRouter } from "expo-router";
import { ArrowRight, Calculator, CircleDot, Crown, Diamond, Disc3, Gem, HelpCircle, Link2, PiggyBank, Ruler, Search, Users, Watch, X } from "lucide-react-native";
import React, { useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, type ScrollViewInstance, Text, TextInput, View } from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { LiquidGlass } from "@/src/components/Glass";
import { api } from "@/src/api";
import { CATEGORIES } from "@/src/assets";
import { BannerCarousel } from "@/src/components/BannerCarousel";
import { BuyWidget } from "@/src/components/BuyWidget";
import { HomeHeader, VaultPill } from "@/src/components/Header";
import { HomeGoalCard } from "@/src/components/Goals";
import { PriceAlertBanner, PriceAlertCard } from "@/src/components/PriceAlert";
import { PriceCards } from "@/src/components/PriceCards";
import { Product, ProductCard, RedeemSheet } from "@/src/components/Product";
import { Ornament } from "@/src/components/ui";
import { t } from "@/src/i18n";
import { useApp } from "@/src/store/AppContext";
import { homeLayout, type HomeSection } from "@/src/tenantConfig";
import { SLATE_BTN, colors, fonts, slateOr, themed } from "@/src/theme";

const CAT_ICONS: Record<string, any> = { CircleDot, Disc3, Gem, Link2, Crown, Diamond, Watch };

function CatIcon({ name }: { name: string }) {
  const Icon = CAT_ICONS[name] || Gem;
  return <Icon size={24} color={colors.gold} strokeWidth={1.7} />;
}

export default function Home() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { refresh, token, tenant } = useApp();
  const [products, setProducts] = useState<Product[]>([]);
  const [coins, setCoins] = useState<Product[]>([]);
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [target, setTarget] = useState<any>(null);
  const bottomChrome = Math.max(insets.bottom, 12) + 72; // room for the sticky bottom bar
  const scrollRef = useRef<ScrollViewInstance>(null);
  const buyY = useRef(0);
  const scrollToBuy = () => scrollRef.current?.scrollTo({ y: Math.max(0, buyY.current - 12), animated: true });
  const scrollToTop = () => scrollRef.current?.scrollTo({ y: 0, animated: true });
  // Gold / Silver rate card tapped -> open the Buy box with that metal selected
  const [buySel, setBuySel] = useState<{ metal: "gold" | "silver"; n: number } | undefined>(undefined);
  const buyMetal = (metal: "gold" | "silver") => {
    setBuySel((s) => ({ metal, n: (s?.n ?? 0) + 1 }));
    scrollToBuy();
  };

  // Fixed top (owner's design): search → banners → rates → coins → quick tiles; the rest keeps the theme's order.
  // "karats" (Today's rates) is no longer shown on home.
  const FIXED: HomeSection[] = ["banners", "prices", "karats"];
  const rest: HomeSection[] = homeLayout.filter((k) => !FIXED.includes(k));
  for (const k of ["buy", "categories", "trending"] as HomeSection[]) if (!rest.includes(k)) rest.push(k);

  const loadProducts = () => {
    api<Product[]>(`/products?jeweller_id=${tenant}`, { auth: "none" }).then(setProducts).catch(() => {});
    api<Product[]>(`/products?jeweller_id=${tenant}&category=coins`, { auth: "none" })
      .then((r) => setCoins(Array.isArray(r) ? r : []))
      .catch(() => setCoins([]));
  };
  useEffect(loadProducts, [tenant]);

  const onRefresh = async () => {
    setRefreshing(true);
    loadProducts();
    if (token) await refresh();
    setRefreshing(false);
  };

  const submitSearch = () => {
    const q = query.trim();
    router.push({ pathname: "/jewellery", params: { q } });
  };

  const tiles = [
    { id: "scheme", label: "Gold Scheme", Icon: PiggyBank, onPress: () => router.push("/sip") },
    { id: "calculator", label: "Rate Calculator", Icon: Calculator, onPress: () => router.push("/tools/rate-calculator" as any) },
    { id: "ring-sizer", label: "Ring Sizer", Icon: Ruler, onPress: () => router.push("/tools/ring-sizer" as any) },
  ];

  const sections: Partial<Record<HomeSection, React.ReactNode>> = {
    sip: (
      <Pressable onPress={() => router.push("/sip")} testID="home-sip-promo" style={({ pressed }) => [styles.sipWrap, pressed && { opacity: 0.92, transform: [{ scale: 0.985 }] }]}>
        <LiquidGlass layer={1} radius={26} innerStyle={styles.sipOuter}>
          <LiquidGlass layer={2} radius={20} innerStyle={styles.sipPromo}>
            <View style={{ flex: 1 }}>
              <Text style={styles.sipEyebrow}>{t("sip_eyebrow")}</Text>
              <Text style={styles.sipTitle}>{t("sip_title")}</Text>
              <Text style={styles.sipSub}>{t("sip_sub")}</Text>
            </View>
            <View style={styles.sipArrow}>
              <ArrowRight size={19} color={colors.gold} strokeWidth={1.9} />
            </View>
          </LiquidGlass>
        </LiquidGlass>
      </Pressable>
    ),
    buy: (
      <>
        <Animated.View entering={FadeInDown.delay(100).duration(400)} style={{ marginTop: 20 }} onLayout={(e) => { buyY.current = e.nativeEvent.layout.y; }}>
          <BuyWidget select={buySel} />
        </Animated.View>
        <PriceAlertCard />
        <HomeGoalCard />
      </>
    ),
    categories: (
      <>
        <View style={styles.sectionHead}>
          <View>
            <Text style={styles.sectionTitle}>{t("shop_by_category")}</Text>
            <Ornament />
          </View>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 16 }}>
          {CATEGORIES.map((c) => (
            <Pressable
              key={c.id}
              testID={`category-${c.id}`}
              onPress={() => router.push({ pathname: "/jewellery", params: { category: c.id } })}
              style={styles.cat}
            >
              <View style={styles.catImg}>
                <CatIcon name={c.icon} />
              </View>
              <Text style={styles.catLabel} numberOfLines={1}>
                {c.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </>
    ),
    trending: products.length ? (
      <LiquidGlass layer={1} radius={26} style={styles.trendingWrap} innerStyle={styles.trendingInner}>
        <View style={styles.trendingHead}>
          <View>
            <Text style={styles.sectionTitle}>{t("trending_jewellery")}</Text>
            <Ornament />
          </View>
          <Pressable onPress={() => router.push("/jewellery")} style={styles.seeAll} testID="see-all-jewellery">
            <Text style={styles.seeAllText}>{t("see_all")}</Text>
            <ArrowRight size={14} color={colors.gold} strokeWidth={1.8} />
          </Pressable>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 10, gap: 10, paddingBottom: 4 }}>
          {products.filter((p) => p.category !== "coins").slice(0, 6).map((p) => (
            <ProductCard key={p.id} p={p} width={186} onRedeem={(x) => setTarget({ kind: "product", product: x })} />
          ))}
        </ScrollView>
      </LiquidGlass>
    ) : null,
    promos: (
      <>
        <Pressable onPress={() => router.push("/referral")} testID="home-refer-promo" style={({ pressed }) => [{ marginHorizontal: 16, marginTop: 14 }, pressed && { opacity: 0.92, transform: [{ scale: 0.985 }] }]}>
          <LiquidGlass layer={2} radius={22} innerStyle={styles.referPromo}>
            <View style={styles.referIcon}>
              <Users size={19} color={colors.gold} strokeWidth={1.8} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.referTitle}>{t("refer_title")}</Text>
              <Text style={styles.referSub}>{t("refer_sub")}</Text>
            </View>
            <ArrowRight size={18} color={colors.gold} strokeWidth={1.8} />
          </LiquidGlass>
        </Pressable>
        <Pressable onPress={() => router.push("/faq")} testID="home-faq-link" style={({ pressed }) => [{ marginHorizontal: 16, marginTop: 10 }, pressed && { opacity: 0.92 }]}>
          <LiquidGlass layer={2} radius={20} innerStyle={styles.faqRow}>
            <View style={styles.faqIcon}>
              <HelpCircle size={18} color={colors.gold} strokeWidth={1.8} />
            </View>
            <Text style={styles.faqText}>{t("faq")}</Text>
            <ArrowRight size={16} color={colors.gold} strokeWidth={1.8} />
          </LiquidGlass>
        </Pressable>
      </>
    ),
  };

  return (
    <View style={styles.root} testID="home-screen">
      <GlassBackdrop />
      <HomeHeader onLogoPress={scrollToTop} />
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={{ paddingTop: 12, paddingBottom: bottomChrome + 24 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brandPrimary} />}
        keyboardShouldPersistTaps="handled"
      >
        {/* Search */}
        <View style={styles.searchWrap}>
          <Search size={18} color={colors.gold} strokeWidth={1.9} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={submitSearch}
            placeholder="Search for jewellery, coins…"
            placeholderTextColor={colors.muted}
            returnKeyType="search"
            style={styles.searchInput}
            testID="home-search-input"
            accessibilityLabel="Search jewellery"
          />
          {query ? (
            <Pressable onPress={() => setQuery("")} hitSlop={8} testID="home-search-clear" accessibilityLabel="Clear search">
              <X size={16} color={colors.muted} />
            </Pressable>
          ) : null}
          <Pressable onPress={submitSearch} style={styles.searchGo} testID="home-search-submit" accessibilityLabel="Search">
            <ArrowRight size={16} color={colors.onGold} strokeWidth={2.2} />
          </Pressable>
        </View>

        {/* Banners (shop panel → App Content) */}
        <PriceAlertBanner />
        <Animated.View entering={FadeInDown.delay(50).duration(400)} style={{ marginTop: 12 }}>
          <BannerCarousel onBuy={scrollToBuy} />
        </Animated.View>

        {/* Gold & silver rates */}
        <PriceCards onSelect={buyMetal} />
        <VaultPill style={{ marginHorizontal: 16, marginTop: 10 }} />

        {/* Coins */}
        {coins.length ? (
          <View testID="home-coins-row">
            <View style={styles.sectionHead}>
              <View>
                <Text style={styles.sectionTitle}>Coins</Text>
                <Ornament />
              </View>
              <Pressable onPress={() => router.push({ pathname: "/jewellery", params: { category: "coins" } })} style={styles.seeAll} testID="see-all-coins">
                <Text style={styles.seeAllText}>{t("see_all")}</Text>
                <ArrowRight size={14} color={colors.gold} strokeWidth={1.8} />
              </Pressable>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 10 }}>
              {coins.map((p) => (
                <ProductCard key={p.id} p={p} width={148} compact />
              ))}
            </ScrollView>
          </View>
        ) : null}

        {/* Quick tiles */}
        <LiquidGlass layer={1} radius={24} style={styles.tilesWrap} innerStyle={styles.tilesInner} testID="home-quick-tiles">
          {tiles.map(({ id, label, Icon, onPress }, i) => (
            <React.Fragment key={id}>
              {i > 0 ? <View style={styles.tileDivider} /> : null}
              <Pressable onPress={onPress} testID={`home-tile-${id}`} style={({ pressed }) => [styles.tile, pressed && { opacity: 0.8, transform: [{ scale: 0.97 }] }]}>
                <View style={styles.tileIcon}>
                  <Icon size={22} color={colors.gold} strokeWidth={1.7} />
                </View>
                <Text style={styles.tileLabel} numberOfLines={2}>{label}</Text>
              </Pressable>
            </React.Fragment>
          ))}
        </LiquidGlass>

        {/* Remaining sections: order from the white-label theme (tenantConfig.homeLayout) */}
        {rest.map((k) => (
          <React.Fragment key={k}>{sections[k] ?? null}</React.Fragment>
        ))}
      </ScrollView>
      <RedeemSheet target={target} onClose={() => setTarget(null)} />
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  searchWrap: {
    marginHorizontal: 16,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colors.goldHair,
    backgroundColor: colors.layer3Fill,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 16,
    paddingRight: 5,
    gap: 10,
  },
  searchInput: { flex: 1, minWidth: 0, height: 46, fontFamily: fonts.regular, fontSize: 14, color: colors.ink, paddingVertical: 0 },
  searchGo: { width: 38, height: 38, borderRadius: 19, backgroundColor: slateOr(SLATE_BTN.fill, colors.gold), borderWidth: slateOr(1, 0), borderColor: SLATE_BTN.border, alignItems: "center", justifyContent: "center" },
  sectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, marginTop: 22, marginBottom: 12 },
  trendingWrap: { marginHorizontal: 16, marginTop: 18 },
  trendingInner: { paddingTop: 12, paddingBottom: 10 },
  trendingHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, marginBottom: 12, marginTop: 2 },
  sectionTitle: { fontFamily: fonts.displayBold, fontSize: 21, letterSpacing: 0, color: colors.ink },
  seeAll: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 36 },
  seeAllText: { fontFamily: fonts.semibold, fontSize: 12, letterSpacing: 0.6, color: colors.gold, textTransform: "uppercase" },
  tilesWrap: { marginHorizontal: 16, marginTop: 18 },
  tilesInner: { flexDirection: "row", alignItems: "stretch", paddingVertical: 12, paddingHorizontal: 6 },
  tile: { flex: 1, minWidth: 0, alignItems: "center", gap: 7, paddingHorizontal: 4 },
  tileIcon: { width: 48, height: 48, borderRadius: 16, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.layer3ActiveBorder, backgroundColor: colors.layer3ActiveFill },
  tileLabel: { fontFamily: fonts.semibold, fontSize: 12, lineHeight: 15, color: colors.ink, textAlign: "center" },
  tileDivider: { width: 1, backgroundColor: colors.goldHairSoft, marginVertical: 6 },
  cat: { alignItems: "center", width: 74 },
  catImg: { width: 62, height: 62, borderRadius: 18, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.layer3Border, backgroundColor: colors.layer3Fill },
  catLabel: { fontFamily: fonts.semibold, fontSize: 11.5, color: colors.ink, marginTop: 7 },
  sipWrap: { marginHorizontal: 16, marginTop: 16 },
  sipOuter: { padding: 8 },
  sipPromo: {
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  sipEyebrow: { fontFamily: fonts.bold, fontSize: 10, color: colors.gold, letterSpacing: 1.8 },
  sipTitle: { fontFamily: fonts.displayBold, fontSize: 19, color: colors.ink, letterSpacing: -0.2, marginTop: 3 },
  sipSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 4 },
  sipArrow: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.layer3ActiveFill, borderWidth: 1, borderColor: colors.layer3ActiveBorder, alignItems: "center", justifyContent: "center" },
  referPromo: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
  },
  referIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.layer3Fill, borderWidth: 1, borderColor: colors.layer3Border, alignItems: "center", justifyContent: "center" },
  referTitle: { fontFamily: fonts.displayBold, fontSize: 17.5, color: colors.ink },
  referSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 2 },
  faqRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
  },
  faqIcon: { width: 38, height: 38, borderRadius: 13, backgroundColor: colors.layer3Fill, borderWidth: 1, borderColor: colors.layer3Border, alignItems: "center", justifyContent: "center" },
  faqText: { flex: 1, fontFamily: fonts.semibold, fontSize: 14, color: colors.ink },
}));
