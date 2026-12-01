import { useRouter } from "expo-router";
import { Heart, ShoppingBag } from "lucide-react-native";
import React from "react";
import { FlatList, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { ScreenHeader } from "@/src/components/Header";
import { prettyName, productImages, ShowcaseImage, WishHeart } from "@/src/components/Product";
import { useToast } from "@/src/components/Toast";
import { Button } from "@/src/components/ui";
import { inr } from "@/src/format";
import { useApp } from "@/src/store/AppContext";
import { isSilver, livePrice, metalLabel, type ShopItem, useShopList } from "@/src/store/ShopList";
import { colors, fonts, themed } from "@/src/theme";

export default function WishlistScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { width } = useWindowDimensions();
  const { price } = useApp();
  const { wishlist, addToBag, inBag, bagCount } = useShopList();
  const cols = width > 700 ? 3 : 2;
  const cardW = Math.floor((Math.min(width, 960) - 32 - 12 * (cols - 1)) / cols);

  const bagButton = (
    <Pressable onPress={() => router.push("/cart" as any)} testID="wishlist-open-bag" accessibilityLabel="Open bag" style={styles.bagBtn}>
      <ShoppingBag size={19} color={colors.gold} strokeWidth={1.8} />
      {bagCount ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{bagCount > 9 ? "9+" : bagCount}</Text>
        </View>
      ) : null}
    </Pressable>
  );

  const renderItem = ({ item }: { item: ShopItem }) => {
    const total = livePrice(item, price).total;
    const silver = isSilver(item);
    return (
      <Pressable
        style={({ pressed }) => [{ width: cardW }, pressed && { opacity: 0.93, transform: [{ scale: 0.98 }] }]}
        onPress={() => router.push({ pathname: "/product-detail", params: { id: item.id } })}
        testID={`wishlist-item-${item.id}`}
      >
        <View style={styles.card}>
          <ShowcaseImage source={productImages(item)[0]} style={styles.img}>
            <View style={styles.heartPos}>
              <WishHeart product={item} size={30} testID={`wishlist-remove-${item.id}`} />
            </View>
          </ShowcaseImage>
          <View style={styles.body}>
            <Text style={[styles.spec, silver && { color: colors.silverTone }]} numberOfLines={1}>
              {metalLabel(item).toUpperCase()} · {item.grams} g
            </Text>
            <Text style={styles.name} numberOfLines={2}>{prettyName(item.name)}</Text>
            <Text style={styles.price} numberOfLines={1} adjustsFontSizeToFit>{total ? inr(total, 0) : "—"}</Text>
            <Button
              title={inBag(item.id) ? "In bag ✓" : "Move to bag"}
              size="sm"
              variant={inBag(item.id) ? "outline" : "dark"}
              onPress={() => {
                if (inBag(item.id)) return router.push("/cart" as any);
                addToBag(item);
                toast("success", "Added to bag", prettyName(item.name));
              }}
              style={{ marginTop: 8 }}
              testID={`wishlist-to-bag-${item.id}`}
            />
          </View>
        </View>
      </Pressable>
    );
  };

  return (
    <View style={styles.root} testID="wishlist-screen">
      <GlassBackdrop />
      <ScreenHeader title="Wishlist" subtitle={wishlist.length ? `${wishlist.length} saved ${wishlist.length === 1 ? "piece" : "pieces"} · live prices` : "Pieces you love"} showBack right={bagButton} />
      <FlatList
        key={cols}
        data={wishlist}
        numColumns={cols}
        keyExtractor={(p) => p.id}
        columnWrapperStyle={{ gap: 12 }}
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: insets.bottom + 32, flexGrow: 1 }}
        renderItem={renderItem}
        ListEmptyComponent={
          <View style={styles.empty}>
            <View style={styles.emptyIcon}>
              <Heart size={30} color={colors.gold} strokeWidth={1.6} />
            </View>
            <Text style={styles.emptyTitle}>Your wishlist is empty</Text>
            <Text style={styles.emptySub}>Tap the heart on any piece to save it here.</Text>
            <Button title="Browse jewellery" onPress={() => router.push("/jewellery")} style={{ alignSelf: "stretch", marginTop: 8 }} testID="wishlist-browse" />
          </View>
        }
      />
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  bagBtn: { width: 42, height: 42, borderRadius: 14, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.layer3Border, backgroundColor: colors.layer3Fill },
  badge: { position: "absolute", top: -4, right: -4, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, backgroundColor: "#E11D48", alignItems: "center", justifyContent: "center" },
  badgeText: { fontFamily: fonts.bold, fontSize: 10, color: "#FFFFFF" },
  card: { flex: 1, borderRadius: 18, borderWidth: 1, borderColor: colors.goldHairSoft, backgroundColor: colors.layer2FillB, overflow: "hidden" },
  img: { width: "100%", aspectRatio: 1 },
  heartPos: { position: "absolute", top: 8, right: 8 },
  body: { padding: 10 },
  spec: { fontFamily: fonts.bold, fontSize: 9.5, letterSpacing: 1.2, color: colors.gold },
  name: { fontFamily: fonts.display, fontSize: 14.5, lineHeight: 19, height: 38, color: colors.ink, marginTop: 4 },
  price: { fontFamily: fonts.displayBold, fontSize: 17, color: colors.goldBright, marginTop: 6 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 24 },
  emptyIcon: { width: 68, height: 68, borderRadius: 34, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.layer3ActiveBorder, backgroundColor: colors.layer3ActiveFill, marginBottom: 6 },
  emptyTitle: { fontFamily: fonts.displayBold, fontSize: 20, color: colors.ink },
  emptySub: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: "center" },
}));
