import { useLocalSearchParams } from "expo-router";
import { Search, X } from "lucide-react-native";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, TextInput, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { api } from "@/src/api";
import { useApp } from "@/src/store/AppContext";
import { CATEGORIES } from "@/src/assets";
import { LiveTicker, ScreenHeader } from "@/src/components/Header";
import { Product, ProductCard, RedeemSheet } from "@/src/components/Product";
import { Button, Chip, ChipRow, Ornament } from "@/src/components/ui";
import { colors, fonts, themed } from "@/src/theme";

/** Lower-case words of the query; a product matches when every word appears in its name / category / tag / metal / purity. */
function matches(p: Product, q: string) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [p.name, p.category, p.tag, p.metal, p.purity, p.metal === "silver" ? "silver" : "gold"].filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w) || hay.includes(w.replace(/s$/, "")));
}

export default function Jewellery() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ category?: string; q?: string }>();
  const { width } = useWindowDimensions();
  const { tenant } = useApp();
  const [cat, setCat] = useState<string>(params.q ? "all" : params.category || "all");
  const [query, setQuery] = useState(String(params.q || ""));
  const [products, setProducts] = useState<Product[] | null>(null);
  const [error, setError] = useState(false);
  const [target, setTarget] = useState<any>(null);
  const bottomChrome = Math.max(insets.bottom, 12) + 72; // room for the sticky bottom bar
  const cols = width > 700 ? 3 : 2;
  const cardW = Math.floor((Math.min(width, 960) - 32 - 14 * (cols - 1)) / cols);

  // Follow new route params (category tile on home, or home search /jewellery?q=ring) without an effect.
  const [seen, setSeen] = useState({ category: params.category, q: params.q });
  if (seen.category !== params.category || seen.q !== params.q) {
    setSeen({ category: params.category, q: params.q });
    if (params.category && params.category !== seen.category) setCat(params.category);
    if (params.q !== undefined && params.q !== seen.q) {
      setQuery(String(params.q || ""));
      if (params.q) setCat("all");
    }
  }

  const fetchList = useCallback(
    () =>
      api<Product[]>(`/products?jeweller_id=${tenant}`, { auth: "none" })
        .then((r) => {
          setProducts(r);
          setError(false);
        })
        .catch(() => setError(true)),
    [tenant],
  );
  useEffect(() => {
    fetchList();
  }, [fetchList]);
  const load = () => {
    setError(false);
    fetchList();
  };

  const list = useMemo(
    () => (products || []).filter((p) => (cat === "all" || p.category === cat) && matches(p, query.trim())),
    [products, cat, query],
  );

  const q = query.trim();
  const catLabel = CATEGORIES.find((c) => c.id === cat)?.label || (cat === "coins" ? "Coins" : "The Collection");

  return (
    <View style={styles.root} testID="jewellery-screen">
      <GlassBackdrop />
      <ScreenHeader title="Jewellery" subtitle="Hallmarked gold & silver pieces" showBack />
      <View style={styles.searchWrap}>
        <Search size={17} color={colors.gold} strokeWidth={1.9} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search rings, chains, coins…"
          placeholderTextColor={colors.muted}
          returnKeyType="search"
          style={styles.searchInput}
          testID="jewellery-search-input"
          accessibilityLabel="Search jewellery"
        />
        {query ? (
          <Pressable onPress={() => setQuery("")} hitSlop={8} testID="jewellery-search-clear" accessibilityLabel="Clear search">
            <X size={16} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>
      <ChipRow style={{ borderBottomWidth: 1, borderBottomColor: colors.divider }}>
        <Chip label="All" selected={cat === "all"} onPress={() => setCat("all")} testID="jewellery-filter-all" />
        {CATEGORIES.map((c) => (
          <Chip key={c.id} label={c.label} selected={cat === c.id} onPress={() => setCat(c.id)} testID={`jewellery-filter-${c.id}`} />
        ))}
      </ChipRow>
      {error ? (
        <View style={styles.center}>
          <Text style={styles.empty}>Couldn&apos;t load the catalogue</Text>
          <Button title="Retry" variant="outline" onPress={load} testID="jewellery-retry" />
        </View>
      ) : !products ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.brandPrimary} />
        </View>
      ) : (
        <FlatList
          key={cols}
          data={list}
          numColumns={cols}
          keyExtractor={(p) => p.id}
          columnWrapperStyle={{ gap: 14 }}
          contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: bottomChrome + 24 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ListHeaderComponent={
            <View style={styles.listHead}>
              <View style={{ flexDirection: "row" }}>
                <LiveTicker testID="jewellery-ticker" />
              </View>
              <View style={styles.collRow}>
                <View style={{ flexShrink: 1 }}>
                  <Text style={styles.collTitle} numberOfLines={2}>{q ? `Results for “${q}”` : catLabel}</Text>
                  <Ornament />
                </View>
                <Text style={styles.count} testID="jewellery-count">
                  {list.length} {list.length === 1 ? "PIECE" : "PIECES"}
                </Text>
              </View>
            </View>
          }
          ListEmptyComponent={<Text style={styles.empty}>{q ? `Nothing found for “${q}”` : "No pieces in this category yet"}</Text>}
          renderItem={({ item }) => <ProductCard p={item} width={cardW} onRedeem={(x) => setTarget({ kind: "product", product: x })} />}
        />
      )}
      <RedeemSheet target={target} onClose={() => setTarget(null)} />
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  searchWrap: {
    marginHorizontal: 16,
    marginTop: 10,
    marginBottom: 4,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.goldHair,
    backgroundColor: colors.layer3Fill,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    gap: 10,
  },
  searchInput: { flex: 1, minWidth: 0, height: 42, fontFamily: fonts.regular, fontSize: 14, color: colors.ink, paddingVertical: 0 },
  listHead: { gap: 18, marginBottom: 4 },
  collRow: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 12 },
  collTitle: { fontFamily: fonts.displayBold, fontSize: 22, color: colors.ink },
  count: { fontFamily: fonts.bold, fontSize: 10.5, letterSpacing: 1.6, color: colors.gold, marginBottom: 2 },
  empty: { fontFamily: fonts.medium, fontSize: 14, color: colors.muted, textAlign: "center", marginTop: 24 },
}));
