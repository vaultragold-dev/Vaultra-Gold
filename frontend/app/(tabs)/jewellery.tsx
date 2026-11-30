import { useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { api } from "@/src/api";
import { useApp } from "@/src/store/AppContext";
import { CATEGORIES } from "@/src/assets";
import { LiveTicker, ScreenHeader } from "@/src/components/Header";
import { Product, ProductCard, RedeemSheet } from "@/src/components/Product";
import { Button, Chip, ChipRow, Ornament } from "@/src/components/ui";
import { colors, fonts, themed } from "@/src/theme";

export default function Jewellery() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ category?: string }>();
  const { width } = useWindowDimensions();
  const { tenant } = useApp();
  const [cat, setCat] = useState<string>("all");
  const [products, setProducts] = useState<Product[] | null>(null);
  const [error, setError] = useState(false);
  const [target, setTarget] = useState<any>(null);
  const bottomChrome = Math.max(insets.bottom, 12) + 72; // room for the floating glass tab bar
  const cols = width > 700 ? 3 : 2;
  const cardW = Math.floor((Math.min(width, 960) - 32 - 14 * (cols - 1)) / cols);

  useEffect(() => {
    if (params.category) setCat(params.category);
  }, [params.category]);

  const load = () => {
    setError(false);
    api<Product[]>(`/products?jeweller_id=${tenant}`, { auth: "none" })
      .then(setProducts)
      .catch(() => setError(true));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [tenant]);

  const list = useMemo(() => (products || []).filter((p) => cat === "all" || p.category === cat), [products, cat]);

  return (
    <View style={styles.root} testID="jewellery-screen">
      <GlassBackdrop />
      <ScreenHeader title="Jewellery" subtitle="Redeem vault gold for hallmarked pieces" showBack />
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
          ListHeaderComponent={
            <View style={styles.listHead}>
              <View style={{ flexDirection: "row" }}>
                <LiveTicker testID="jewellery-ticker" />
              </View>
              <View style={styles.collRow}>
                <View>
                  <Text style={styles.collTitle}>{cat === "all" ? "The Collection" : CATEGORIES.find((c) => c.id === cat)?.label || "The Collection"}</Text>
                  <Ornament />
                </View>
                <Text style={styles.count} testID="jewellery-count">
                  {list.length} {list.length === 1 ? "PIECE" : "PIECES"}
                </Text>
              </View>
            </View>
          }
          ListEmptyComponent={<Text style={styles.empty}>No pieces in this category yet</Text>}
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
  listHead: { gap: 18, marginBottom: 4 },
  collRow: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 12 },
  collTitle: { fontFamily: fonts.displayBold, fontSize: 22, color: colors.ink },
  count: { fontFamily: fonts.bold, fontSize: 10.5, letterSpacing: 1.6, color: colors.gold, marginBottom: 2 },
  empty: { fontFamily: fonts.medium, fontSize: 14, color: colors.muted, textAlign: "center", marginTop: 24 },
}));
