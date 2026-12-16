import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ArrowLeft, Check, Coins, Shield, ShoppingBag, Star, Truck } from "lucide-react-native";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, NativeScrollEvent, NativeSyntheticEvent, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { LiquidGlass } from "@/src/components/Glass";
import { api } from "@/src/api";
import { useToast } from "@/src/components/Toast";
import { prettyName, productImages, RedeemSheet, ShowcaseImage, WishHeart } from "@/src/components/Product";
import { Button } from "@/src/components/ui";
import { grams, inr } from "@/src/format";
import { useApp } from "@/src/store/AppContext";
import { isSilver, livePrice, purityOf, toShopItem, useShopList } from "@/src/store/ShopList";
import { cardShadow, colors, fonts, radius, themed } from "@/src/theme";

type ProductDetail = {
  id: string;
  name: string;
  category: string;
  grams: number;
  making_charges: number;
  making_pct?: number;
  image: string;
  image_url?: string;
  images?: string[];
  metal?: string;
  purity?: string;
  fine_grams?: number;
  tag: string;
  gold_value: number;
  total_price: number;
  live_rate: number;
  description: string;
  features: string[];
};

const PURE: Record<string, string> = { "24K": "99.9", "22K": "91.67", "18K": "75", "14K": "58.5", "999": "99.9", "925": "92.5", "800": "80" };

/** Swipeable photo gallery (up to 5) with dots. */
function Gallery({ sources, height, children }: { sources: any[]; height: number; children?: React.ReactNode }) {
  const [w, setW] = useState(0);
  const [idx, setIdx] = useState(0);
  const onEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!w) return;
    setIdx(Math.max(0, Math.min(sources.length - 1, Math.round(e.nativeEvent.contentOffset.x / w))));
  };
  return (
    <View style={{ height }} onLayout={(e) => setW(e.nativeEvent.layout.width)} testID="product-gallery">
      {w ? (
        <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false} onMomentumScrollEnd={onEnd} scrollEventThrottle={16} style={{ borderRadius: 20 }}>
          {sources.map((s, i) => (
            <ShowcaseImage key={i} source={s} style={[styles.imageContainer, { width: w, height }]} />
          ))}
        </ScrollView>
      ) : null}
      {children}
      {sources.length > 1 ? (
        <View style={styles.dots} pointerEvents="none">
          {sources.map((_, i) => (
            <View key={i} style={[styles.dot, i === idx && styles.dotOn]} testID={`gallery-dot-${i}`} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

export default function ProductDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { price, token } = useApp();
  const { addToBag, inBag, bagCount } = useShopList();
  const { width } = useWindowDimensions();
  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [target, setTarget] = useState<any>(null);

  useEffect(() => {
    if (!id) return;
    api<ProductDetail>(`/products/${id}`, { auth: "none" })
      .then((p) => { setProduct(p); setLoading(false); })
      .catch(() => { setLoading(false); toast("error", "Product not found"); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (loading) {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <GlassBackdrop />
        <View style={styles.center}>
          <ActivityIndicator color={colors.brandPrimary} size="large" />
        </View>
      </View>
    );
  }

  if (!product) {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <GlassBackdrop />
        <View style={styles.center}>
          <Text style={styles.errorText}>Product not found</Text>
          <Button title="Go Back" variant="outline" onPress={() => router.back()} />
        </View>
      </View>
    );
  }

  const imgW = Math.min(width, 600);
  const silver = isSilver(product);
  const purity = purityOf(product);
  const metalName = silver ? "Silver" : "Gold";
  const lp = livePrice(toShopItem(product), price);
  const karatRate = lp.rate;
  const metalValue = karatRate ? lp.metalValue : product.gold_value;
  const pct = product.making_pct;
  const making = karatRate ? lp.making : product.making_charges;
  const totalPrice = karatRate ? lp.total : product.total_price || metalValue + making;
  const added = inBag(product.id);

  const onAddToBag = () => {
    if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    addToBag(product);
    toast("success", "Added to bag", prettyName(product.name));
  };

  return (
    <View style={styles.root} testID="product-detail-screen">
      <GlassBackdrop />
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} style={styles.backBtn} testID="product-back-button" accessibilityLabel="Back">
          <ArrowLeft size={22} color={colors.onSurface} />
        </Pressable>
        <Text style={styles.headerTitle} numberOfLines={1}>{prettyName(product.name)}</Text>
        <Pressable onPress={() => router.push("/cart" as any)} style={[styles.backBtn, { alignItems: "flex-end" }]} testID="product-bag-button" accessibilityLabel="Open bag">
          <ShoppingBag size={21} color={colors.gold} strokeWidth={1.8} />
          {bagCount ? (
            <View style={styles.bagBadge}>
              <Text style={styles.bagBadgeText}>{bagCount > 9 ? "9+" : bagCount}</Text>
            </View>
          ) : null}
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 150 }} showsVerticalScrollIndicator={false}>
        {/* Swipeable gallery */}
        <View style={styles.heroWrap}>
          <LiquidGlass radius={26} intensity={68} showArc={false} innerStyle={{ padding: 6 }}>
            <Gallery sources={productImages(product)} height={Math.min((imgW - 44) / 0.9, 520)}>
              {product.tag ? (
                <View style={styles.tagBadge} pointerEvents="none">
                  <Text style={styles.tagText}>{product.tag.toUpperCase()}</Text>
                </View>
              ) : null}
              <View style={styles.heartPos}>
                <WishHeart product={product} size={40} testID="product-wishlist-toggle" />
              </View>
              <View style={styles.heroWeight} pointerEvents="none">
                <Text style={styles.heroWeightText}>{grams(product.grams, 1)} · {silver ? `Silver ${purity}` : purity}</Text>
              </View>
            </Gallery>
          </LiquidGlass>
        </View>

        {/* Product Info */}
        <View style={styles.info}>
          <Text style={styles.productName}>{prettyName(product.name)}</Text>
          <View style={styles.categoryRow}>
            <View style={styles.categoryBadge}>
              <Text style={styles.categoryText}>{String(product.category || "").toUpperCase()}</Text>
            </View>
            <View style={[styles.purityBadge, silver && styles.silverBadge]}>
              <Text style={[styles.purityText, silver && { color: colors.silverTone }]} testID="product-metal-label">
                {silver ? `Silver ${purity}` : `${purity} Gold`}{PURE[purity] ? ` · ${PURE[purity]}% Pure` : ""}
              </Text>
            </View>
          </View>

          {product.description ? <Text style={styles.description}>{product.description}</Text> : null}

          {/* Pricing Card */}
          <LiquidGlass radius={22} intensity={64} style={{ marginBottom: 24 }} innerStyle={styles.priceCard}>
            <View style={styles.priceRow}>
              <Text style={styles.priceLabel}>Weight</Text>
              <Text style={styles.priceValue}>{grams(product.grams, 1)}</Text>
            </View>
            <View style={styles.priceRow}>
              <Text style={styles.priceLabel} numberOfLines={1}>{metalName} Value ({purity} Live Rate)</Text>
              <Text style={styles.priceValue}>{inr(metalValue, 0)}</Text>
            </View>
            <View style={styles.priceRow}>
              <Text style={styles.priceLabel}>Making Charges{pct != null ? ` (${pct}%)` : ""}</Text>
              <Text style={styles.priceValue}>{inr(making, 0)}</Text>
            </View>
            <View style={styles.divider} />
            <View style={styles.priceRow}>
              <Text style={styles.totalLabel}>Total Price</Text>
              <Text style={styles.totalValue} numberOfLines={1} adjustsFontSizeToFit>{inr(totalPrice, 0)}</Text>
            </View>
            <Text style={styles.rateHint}>
              Live {silver ? `silver ${purity}` : purity} rate: {karatRate ? inr(karatRate) : "—"}/g
            </Text>
          </LiquidGlass>

          {/* Features */}
          {product.features?.length ? (
            <>
              <Text style={styles.featuresTitle}>Product Highlights</Text>
              {product.features.map((f, i) => (
                <View key={i} style={styles.featureRow}>
                  <View style={styles.featureIcon}>
                    <Check size={14} color={colors.success} />
                  </View>
                  <Text style={styles.featureText}>{f}</Text>
                </View>
              ))}
            </>
          ) : null}

          {/* Trust badges */}
          <View style={styles.trustRow}>
            <View style={styles.trustItem}>
              <Shield size={20} color={colors.brandSecondary} />
              <Text style={styles.trustText}>{silver ? "Purity\nCertified" : "BIS\nHallmarked"}</Text>
            </View>
            <View style={styles.trustItem}>
              <Star size={20} color={colors.brandSecondary} />
              <Text style={styles.trustText}>Live Rate{"\n"}Pricing</Text>
            </View>
            <View style={styles.trustItem}>
              <Truck size={20} color={colors.brandSecondary} />
              <Text style={styles.trustText}>Collect at{"\n"}Store</Text>
            </View>
          </View>
        </View>
      </ScrollView>

      {/* Fixed Bottom CTA */}
      <View style={[styles.bottomCta, { paddingBottom: insets.bottom + 12 }]}>
        <View style={styles.ctaTop}>
          <Text style={styles.ctaPrice} numberOfLines={1} adjustsFontSizeToFit>{inr(totalPrice, 0)}</Text>
          {!silver ? (
            <Text style={styles.ctaSub} numberOfLines={1}>or {grams(product.fine_grams ?? product.grams, 2)} vault gold (24K)</Text>
          ) : (
            <Text style={styles.ctaSub} numberOfLines={1}>Silver {purity} · {grams(product.grams, 1)}</Text>
          )}
        </View>
        <View style={styles.ctaRow}>
          <Button
            title={added ? "Add another" : "Add to bag"}
            variant="outline"
            onPress={onAddToBag}
            icon={<ShoppingBag size={17} color={colors.ink} />}
            style={{ flex: 1 }}
            testID="product-add-to-bag"
          />
          {silver ? (
            <Button title="View bag" onPress={() => router.push("/cart" as any)} style={{ flex: 1 }} testID="product-view-bag" />
          ) : (
            <Button
              title="Redeem Now"
              onPress={() => {
                if (!token) {
                  router.push("/login");
                  return;
                }
                setTarget({ kind: "product", product });
              }}
              icon={<Coins size={17} color={colors.onGold} />}
              style={{ flex: 1 }}
              testID="product-redeem-button"
            />
          )}
        </View>
      </View>

      <RedeemSheet target={target} onClose={() => setTarget(null)} />
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  errorText: { fontFamily: fonts.medium, fontSize: 16, color: colors.muted },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 10,
    backgroundColor: "transparent",
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  backBtn: { width: 44, height: 44, justifyContent: "center" },
  bagBadge: { position: "absolute", top: 4, right: -6, minWidth: 17, height: 17, borderRadius: 9, paddingHorizontal: 4, backgroundColor: "#E11D48", alignItems: "center", justifyContent: "center" },
  bagBadgeText: { fontFamily: fonts.bold, fontSize: 9.5, color: "#FFFFFF" },
  headerTitle: { flex: 1, fontFamily: fonts.displayBold, fontSize: 18, color: colors.onSurface, textAlign: "center" },
  heroWrap: { paddingHorizontal: 16, paddingTop: 12, marginBottom: 16 },
  imageContainer: {
    borderRadius: 20,
    backgroundColor: colors.surfaceInverse,
    overflow: "hidden",
  },
  dots: { position: "absolute", bottom: 14, left: 0, right: 0, flexDirection: "row", justifyContent: "center", gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.45)" },
  dotOn: { width: 18, backgroundColor: colors.goldBright },
  heartPos: { position: "absolute", top: 12, right: 12 },
  tagBadge: {
    position: "absolute",
    top: 12,
    left: 12,
    backgroundColor: "rgba(14,11,10,0.66)",
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colors.goldHair,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  tagText: { fontFamily: fonts.bold, fontSize: 10, color: "#F1DDA8" /* on dark photo pill */, letterSpacing: 1.4 },
  heroWeight: {
    position: "absolute",
    bottom: 34,
    right: 12,
    backgroundColor: "rgba(0,0,0,0.5)",
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  heroWeightText: { fontFamily: fonts.bold, fontSize: 11, color: "#FBF6EA" /* on dark photo pill: stays light in every mode */, letterSpacing: 0.2 },
  info: { paddingHorizontal: 16 },
  productName: { fontFamily: fonts.displayBold, fontSize: 26, letterSpacing: -0.3, color: colors.onSurface, marginBottom: 8 },
  categoryRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 16 },
  categoryBadge: {
    backgroundColor: colors.brandTertiary,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  categoryText: { fontFamily: fonts.bold, fontSize: 11, color: colors.onBrandTertiary, letterSpacing: 0.5 },
  purityBadge: {
    backgroundColor: colors.successTint,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  silverBadge: { backgroundColor: "rgba(203,213,225,0.12)", borderWidth: 1, borderColor: "rgba(203,213,225,0.35)" },
  purityText: { fontFamily: fonts.bold, fontSize: 11, color: colors.success, letterSpacing: 0.3 },
  description: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 22, color: colors.muted, marginBottom: 20 },
  priceCard: {
    padding: 16,
  },
  priceRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 8, gap: 10 },
  priceLabel: { flexShrink: 1, fontFamily: fonts.regular, fontSize: 14, color: colors.muted },
  priceValue: { fontFamily: fonts.semibold, fontSize: 14, color: colors.onSurface },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: 8 },
  totalLabel: { fontFamily: fonts.bold, fontSize: 16, color: colors.onSurface },
  totalValue: { flexShrink: 1, fontFamily: fonts.displayBold, fontSize: 24, color: colors.brandDeep, letterSpacing: -0.2 },
  rateHint: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, marginTop: 8, textAlign: "center" },
  featuresTitle: { fontFamily: fonts.displayBold, fontSize: 19, color: colors.onSurface, marginBottom: 12 },
  featureRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 },
  featureIcon: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.successTint,
    alignItems: "center",
    justifyContent: "center",
  },
  featureText: { flex: 1, fontFamily: fonts.medium, fontSize: 14, color: colors.onSurface },
  trustRow: {
    flexDirection: "row",
    justifyContent: "space-around",
    marginTop: 24,
    marginBottom: 16,
    paddingVertical: 16,
    backgroundColor: colors.brandTertiary,
    borderRadius: radius.md,
  },
  trustItem: { alignItems: "center", gap: 6 },
  trustText: { fontFamily: fonts.medium, fontSize: 11, color: colors.onBrandTertiary, textAlign: "center" },
  bottomCta: {
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: colors.sheetSurface,
    borderTopWidth: 1,
    borderTopColor: colors.layer1Border,
    ...cardShadow,
  },
  ctaTop: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 10 },
  ctaRow: { flexDirection: "row", gap: 10 },
  ctaPrice: { flexShrink: 0, maxWidth: "55%", fontFamily: fonts.displayBold, fontSize: 22, color: colors.onSurface, letterSpacing: -0.2 },
  ctaSub: { flexShrink: 1, fontFamily: fonts.regular, fontSize: 12, color: colors.muted, textAlign: "right" },
}));
