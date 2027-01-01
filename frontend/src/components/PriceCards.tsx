import { CirclePause, Coins } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { LiquidGlass } from "@/src/components/Glass";
import { LiveDot } from "@/src/components/LiveDot";
import { GoldFill } from "@/src/components/ui";
import { t } from "@/src/i18n";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, slateOr, themed } from "@/src/theme";

const fmt0 = (n?: number) => (n ? `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}` : "—");
const fmt2 = (n?: number) => (n ? `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "—");

/**
 * "Current Gold / Silver Rate" card (Kalamandir structure, royal look).
 * Two halves side by side: Gold 24K per gram (big) with 22K under it · Silver 999 per gram (big) with the 1 kg price.
 * Every number shrinks to fit (adjustsFontSizeToFit) so both prices stay fully visible on a 360px phone.
 * Tapping a half opens the Buy box with that metal selected.
 */
export function PriceCards({ onSelect }: { onSelect?: (metal: "gold" | "silver") => void } = {}) {
  const { price } = useApp();
  const ratesOff = !price || price.has_live === false || !!price.rates_hidden;
  const show = !ratesOff;
  const live = !!price?.live && !ratesOff;
  const bookingOff = price?.booking_enabled === false;
  const paused = !!price?.offline || ratesOff || bookingOff;
  const goldUp = (price?.change_pct ?? 0) >= 0;
  const silverUp = (price?.silver?.change_pct ?? 0) >= 0;
  const g24 = show ? price?.buy : undefined;
  const g22 = show ? price?.karats?.["22K"] : undefined;
  const s999 = show ? price?.silver?.buy : undefined;
  const btnPauseText = ratesOff || price?.offline ? t("rates_paused") : "Booking Paused";
  // Why nothing can be bought right now. Not shown while the first price is still loading.
  const why = !price || !paused ? null : bookingOff || price.rates_hidden ? "book" : "rate";

  return (
    <LiquidGlass layer={1} radius={26} style={styles.outerWrap} innerStyle={styles.outerInner} testID="price-cards">
      <View style={styles.titleRow}>
        <View style={styles.titleLeft}>
          <Coins size={17} color={colors.gold} strokeWidth={1.8} />
          <Text style={styles.title} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
            Current Gold / Silver Rate
          </Text>
        </View>
        <View style={styles.livePill}>
          <LiveDot on={live && !paused} color={!price ? colors.mutedLight : paused ? colors.error : live ? colors.success : colors.mutedLight} />
          <Text style={[styles.liveText, !price ? null : paused ? { color: colors.error } : live ? { color: colors.success } : null]} testID="rate-status">
            {!price ? "LOADING" : paused ? "PAUSED" : "LIVE"}
          </Text>
        </View>
      </View>

      {why ? (
        <View style={styles.pauseBox} testID="home-paused-message" accessibilityRole="alert">
          <CirclePause size={20} color={colors.error} strokeWidth={2} />
          <View style={{ flex: 1 }}>
            <Text style={styles.pauseTitle}>{t(why === "book" ? "pause_book_title" : "pause_rate_title")}</Text>
            <Text style={styles.pauseSub}>{t(why === "book" ? "pause_book_sub" : "pause_rate_sub")}</Text>
          </View>
        </View>
      ) : null}

      <View style={styles.row}>
        {/* Gold */}
        <Pressable
          style={({ pressed }) => [styles.half, pressed && !paused && styles.pressed]}
          onPress={() => onSelect?.("gold")}
          disabled={!onSelect || paused}
          testID="price-card-gold-buy"
          accessibilityRole="button"
          accessibilityLabel={`Gold 24K ${fmt0(g24)} per gram. Buy gold`}
        >
          <View style={styles.labelRow}>
            <Text style={styles.metalTag} testID="gold-rate-source" numberOfLines={1}>GOLD 24K</Text>
            {!ratesOff && !price?.offline ? (
              <Text style={[styles.trend, { color: goldUp ? colors.success : colors.error }]} numberOfLines={1}>
                {goldUp ? "▲" : "▼"}{Math.abs(price?.change_pct ?? 0).toFixed(1)}%
              </Text>
            ) : null}
          </View>
          <View style={styles.priceRow}>
            <Text style={styles.price} testID="gold-price-card" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
              {fmt0(g24)}
            </Text>
            <Text style={styles.perGram}>/g</Text>
          </View>
          <Text style={styles.sub} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} testID="gold-22k-price">
            22K  <Text style={styles.subValue}>{fmt0(g22)}</Text>/g
          </Text>
          <View style={[styles.buyGold, paused && { opacity: 0.6 }]}>
            <GoldFill radius={11} />
            <Text style={styles.buyGoldText} numberOfLines={1}>{paused ? btnPauseText : "Buy Gold →"}</Text>
          </View>
        </Pressable>

        <View style={styles.vDivider} />

        {/* Silver */}
        <Pressable
          style={({ pressed }) => [styles.half, pressed && !paused && styles.pressed]}
          onPress={() => onSelect?.("silver")}
          disabled={!onSelect || paused}
          testID="price-card-silver-buy"
          accessibilityRole="button"
          accessibilityLabel={`Silver 999 ${fmt2(s999)} per gram. Buy silver`}
        >
          <View style={styles.labelRow}>
            <Text style={[styles.metalTag, { color: colors.silverTone }]} numberOfLines={1}>SILVER 999</Text>
            {!ratesOff && !price?.offline ? (
              <Text style={[styles.trend, { color: silverUp ? colors.success : colors.error }]} numberOfLines={1}>
                {silverUp ? "▲" : "▼"}{Math.abs(price?.silver?.change_pct ?? 0).toFixed(1)}%
              </Text>
            ) : null}
          </View>
          <View style={styles.priceRow}>
            <Text style={[styles.price, { color: colors.silverTone }]} testID="silver-price-card" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
              {fmt2(s999)}
            </Text>
            <Text style={styles.perGram}>/g</Text>
          </View>
          <Text style={styles.sub} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
            1 kg  <Text style={styles.subValue}>{s999 ? fmt0(s999 * 1000) : "—"}</Text>
          </Text>
          <View style={[styles.buySilver, paused && { opacity: 0.6 }]}>
            <Text style={styles.buySilverText} numberOfLines={1}>{paused ? btnPauseText : "Buy Silver →"}</Text>
          </View>
        </Pressable>
      </View>
    </LiquidGlass>
  );
}

const styles = themed(() => ({
  outerWrap: { marginHorizontal: 16, marginTop: 16 },
  outerInner: { paddingTop: 12, paddingBottom: 12, paddingHorizontal: 12 },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingBottom: 10,
    marginBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
    borderBottomColor: colors.goldHairSoft,
  },
  titleLeft: { flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 1 },
  title: { flexShrink: 1, fontFamily: fonts.displayBold, fontSize: 16, color: colors.ink, letterSpacing: 0.1 },
  livePill: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1, borderColor: colors.layer3Border, backgroundColor: colors.layer3Fill },
  pauseBox: { flexDirection: "row", alignItems: "flex-start", gap: 10, backgroundColor: colors.errorTint, borderRadius: 14, padding: 12, marginBottom: 12 },
  pauseTitle: { fontFamily: fonts.bold, fontSize: 14, color: colors.error },
  pauseSub: { fontFamily: fonts.regular, fontSize: 12.5, lineHeight: 18, color: colors.onSurface, marginTop: 2 },
  liveText: { fontFamily: fonts.bold, fontSize: 9, letterSpacing: 1.2, color: colors.muted },
  row: { flexDirection: "row", alignItems: "stretch" },
  half: { flex: 1, minWidth: 0, gap: 6, paddingHorizontal: 4 },
  vDivider: { width: StyleSheet.hairlineWidth * 2, backgroundColor: colors.goldHairSoft, marginHorizontal: 8 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.98 }] },
  labelRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 },
  metalTag: { flexShrink: 1, fontFamily: fonts.bold, fontSize: 10, letterSpacing: 1.3, color: colors.gold },
  trend: { fontFamily: fonts.bold, fontSize: 10, fontVariant: ["tabular-nums"] },
  priceRow: { flexDirection: "row", alignItems: "baseline", gap: 2 },
  price: { flexShrink: 1, fontFamily: fonts.displayBold, fontSize: 25, color: colors.goldBright, letterSpacing: -0.3, fontVariant: ["tabular-nums"] },
  perGram: { fontFamily: fonts.medium, fontSize: 11.5, color: colors.muted },
  sub: { fontFamily: fonts.semibold, fontSize: 11.5, color: colors.muted, letterSpacing: 0.2 },
  subValue: { fontFamily: fonts.bold, color: colors.ink },
  buyGold: { marginTop: 2, height: 32, borderRadius: 11, overflow: "hidden", backgroundColor: slateOr("transparent", colors.gold), alignItems: "center", justifyContent: "center" },
  buyGoldText: { fontFamily: fonts.bold, fontSize: 11.5, color: colors.onGold, letterSpacing: 0.2 },
  buySilver: { marginTop: 2, height: 32, borderRadius: 11, borderWidth: 1, borderColor: colors.layer3ActiveBorder, backgroundColor: colors.layer3ActiveFill, alignItems: "center", justifyContent: "center" },
  buySilverText: { fontFamily: fonts.semibold, fontSize: 11.5, color: colors.ink, letterSpacing: 0.1 },
}));
