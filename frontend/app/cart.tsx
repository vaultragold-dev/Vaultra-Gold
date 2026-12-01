import { useRouter } from "expo-router";
import { MessageCircle, Minus, Plus, ShoppingBag, Trash } from "lucide-react-native";
import React from "react";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { LiquidGlass } from "@/src/components/Glass";
import { ScreenHeader } from "@/src/components/Header";
import { prettyName, productImages, ShowcaseImage } from "@/src/components/Product";
import { useToast } from "@/src/components/Toast";
import { Button } from "@/src/components/ui";
import { inr } from "@/src/format";
import { useApp } from "@/src/store/AppContext";
import { isSilver, livePrice, metalLabel, useShopLinks, useShopList, waUrl } from "@/src/store/ShopList";
import { cardShadow, colors, fonts, themed } from "@/src/theme";

function WhatsAppGlyph() {
  return <MessageCircle size={18} color={colors.onGold} strokeWidth={2} />;
}

export default function CartScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { price, tenantName, user } = useApp();
  const { bag, setQty, removeFromBag, bagCount } = useShopList();
  const { links, business_name } = useShopLinks();

  const rows = bag.map((b) => ({ item: b, unit: livePrice(b, price).total }));
  const total = rows.reduce((s, r) => s + r.unit * (r.item.qty || 1), 0);
  const shopNumber = links.whatsapp || links.phone || "";
  const shop = business_name || tenantName || "the shop";

  const reserve = async () => {
    if (!shopNumber) {
      toast("error", "WhatsApp not available", "The shop has not added a WhatsApp number yet.");
      return;
    }
    const lines = rows.map(
      (r, i) => `${i + 1}. ${prettyName(r.item.name)} (${metalLabel(r.item)}, ${r.item.grams} g) x${r.item.qty || 1} — ${r.unit ? inr(r.unit * (r.item.qty || 1), 0) : "price on request"}`,
    );
    const who = user?.first_name || user?.name;
    const text = [
      `Hello ${shop}, I would like to reserve these items:`,
      "",
      ...lines,
      "",
      `Estimated total: ${inr(total, 0)} (at today's live rate)`,
      who ? `Name: ${who}` : "",
      "Please confirm availability. Thank you!",
    ]
      .filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== ""))
      .join("\n");
    const url = waUrl(shopNumber, text);
    try {
      await Linking.openURL(url);
    } catch {
      toast("error", "Couldn't open WhatsApp", "Is WhatsApp installed?");
    }
  };

  return (
    <View style={styles.root} testID="cart-screen">
      <GlassBackdrop />
      <ScreenHeader title="My Bag" subtitle={bagCount ? `${bagCount} ${bagCount === 1 ? "item" : "items"} · live prices` : "Reserve pieces at the store"} showBack />
      {bag.length === 0 ? (
        <View style={styles.empty}>
          <View style={styles.emptyIcon}>
            <ShoppingBag size={30} color={colors.gold} strokeWidth={1.6} />
          </View>
          <Text style={styles.emptyTitle}>Your bag is empty</Text>
          <Text style={styles.emptySub}>Add pieces from the product page and reserve them with the shop on WhatsApp.</Text>
          <Button title="Browse jewellery" onPress={() => router.push("/jewellery")} style={{ alignSelf: "stretch", marginTop: 8 }} testID="cart-browse" />
        </View>
      ) : (
        <>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}>
            {rows.map(({ item, unit }) => {
              const silver = isSilver(item);
              const qty = item.qty || 1;
              return (
                <LiquidGlass key={item.id} layer={2} radius={18} innerStyle={styles.row} testID={`cart-item-${item.id}`}>
                  <Pressable onPress={() => router.push({ pathname: "/product-detail", params: { id: item.id } })}>
                    <ShowcaseImage source={productImages(item)[0]} style={styles.thumb} />
                  </Pressable>
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Text style={[styles.spec, silver && { color: colors.silverTone }]} numberOfLines={1}>
                      {metalLabel(item).toUpperCase()} · {item.grams} g
                    </Text>
                    <Text style={styles.name} numberOfLines={2}>{prettyName(item.name)}</Text>
                    <Text style={styles.price} numberOfLines={1} adjustsFontSizeToFit>{unit ? inr(unit * qty, 0) : "—"}</Text>
                    <View style={styles.qtyRow}>
                      <View style={styles.stepper}>
                        <Pressable onPress={() => setQty(item.id, qty - 1)} hitSlop={6} style={styles.stepBtn} testID={`cart-minus-${item.id}`} accessibilityLabel="Decrease quantity">
                          <Minus size={14} color={colors.gold} />
                        </Pressable>
                        <Text style={styles.qty}>{qty}</Text>
                        <Pressable onPress={() => setQty(item.id, qty + 1)} hitSlop={6} style={styles.stepBtn} testID={`cart-plus-${item.id}`} accessibilityLabel="Increase quantity">
                          <Plus size={14} color={colors.gold} />
                        </Pressable>
                      </View>
                      <Pressable onPress={() => removeFromBag(item.id)} hitSlop={6} style={styles.remove} testID={`cart-remove-${item.id}`} accessibilityLabel="Remove">
                        <Trash size={15} color={colors.error} />
                        <Text style={styles.removeText}>Remove</Text>
                      </Pressable>
                    </View>
                  </View>
                </LiquidGlass>
              );
            })}
            <Text style={styles.note}>Prices follow today&apos;s live gold / silver rate and are confirmed by the shop when you reserve.</Text>
          </ScrollView>
          <View style={[styles.footer, { paddingBottom: insets.bottom + 12 }]}>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Estimated total</Text>
              <Text style={styles.total} numberOfLines={1} adjustsFontSizeToFit testID="cart-total">{inr(total, 0)}</Text>
            </View>
            <Button title="Reserve on WhatsApp" icon={<WhatsAppGlyph />} onPress={reserve} testID="cart-reserve-whatsapp" />
          </View>
        </>
      )}
    </View>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  row: { flexDirection: "row", gap: 12, padding: 10, alignItems: "center" },
  thumb: { width: 86, height: 86, borderRadius: 14 },
  spec: { fontFamily: fonts.bold, fontSize: 9.5, letterSpacing: 1.2, color: colors.gold },
  name: { fontFamily: fonts.display, fontSize: 15, lineHeight: 19, color: colors.ink },
  price: { fontFamily: fonts.displayBold, fontSize: 17, color: colors.goldBright },
  qtyRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 2 },
  stepper: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderColor: colors.layer3Border, backgroundColor: colors.layer3Fill, borderRadius: 999, paddingHorizontal: 6, height: 30 },
  stepBtn: { width: 22, height: 22, alignItems: "center", justifyContent: "center" },
  qty: { fontFamily: fonts.bold, fontSize: 13, color: colors.ink, minWidth: 14, textAlign: "center" },
  remove: { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4 },
  removeText: { fontFamily: fonts.semibold, fontSize: 12, color: colors.error },
  note: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.muted, textAlign: "center", marginTop: 4 },
  footer: { gap: 10, paddingHorizontal: 16, paddingTop: 12, backgroundColor: colors.sheetSurface, borderTopWidth: 1, borderTopColor: colors.layer1Border, ...cardShadow },
  totalRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 10 },
  totalLabel: { fontFamily: fonts.semibold, fontSize: 13, color: colors.muted },
  total: { flexShrink: 1, fontFamily: fonts.displayBold, fontSize: 24, color: colors.goldBright },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 24 },
  emptyIcon: { width: 68, height: 68, borderRadius: 34, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.layer3ActiveBorder, backgroundColor: colors.layer3ActiveFill, marginBottom: 6 },
  emptyTitle: { fontFamily: fonts.displayBold, fontSize: 20, color: colors.ink },
  emptySub: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: "center" },
}));
