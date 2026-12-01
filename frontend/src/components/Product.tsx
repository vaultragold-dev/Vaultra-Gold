import { Image } from "expo-image";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { ArrowUpRight, Coins, Heart, ShieldCheck, Store } from "lucide-react-native";
import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { api } from "@/src/api";
import { IMAGES } from "@/src/assets";
import { useToast } from "@/src/components/Toast";
import { Button, Row, Sheet } from "@/src/components/ui";
import { grams, inr, TENANT_NAME } from "@/src/format";
import { useApp } from "@/src/store/AppContext";
import { isSilver, purityOf, useShopList } from "@/src/store/ShopList";
import { tenantConfig } from "@/src/tenantConfig";
import { colors, fonts, glassLift, lightOr, radius, themed } from "@/src/theme";

/** Space kept around a photo that is shown whole (framed-print mode). */
const MOUNT = 12;

export type Product = {
  id: string;
  name: string;
  category: string;
  grams: number;
  making_charges: number;
  image: string;
  tag: string;
  image_url?: string;
  images?: string[];
  metal?: "gold" | "silver" | string;
  purity?: string;
  fine_grams?: number;
  total_price?: number;
  making_pct?: number;
};

/** Relative API file URLs (`/api/files/...`) -> absolute URL on the backend (same rule as the banner carousel). */
export function absUrl(u?: string): string {
  if (!u) return "";
  if (/^(https?:|data:|file:)/i.test(u)) return u;
  const base = (process.env.EXPO_PUBLIC_BACKEND_URL || tenantConfig?.apiBaseUrl || "https://master.vaultragold.com")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/api$/, "");
  return `${base}${u.startsWith("/") ? "" : "/"}${u}`;
}

/** All photos of a product (up to 5): `images`, else `image_url`, else the bundled placeholder. */
export function productImages(p: { images?: string[]; image_url?: string; image?: string }): any[] {
  const list = (Array.isArray(p.images) ? p.images : []).filter(Boolean).slice(0, 5).map((u) => ({ uri: absUrl(u) }));
  if (list.length) return list;
  if (p.image_url) return [{ uri: absUrl(p.image_url) }];
  return [IMAGES[p.image || ""] || IMAGES["ring"] || Object.values(IMAGES)[0]];
}

/** Round heart toggle used on cards and the product page. */
export function WishHeart({ product, size = 32, testID }: { product: any; size?: number; testID?: string }) {
  const { inWishlist, toggleWishlist } = useShopList();
  const on = inWishlist(product.id);
  return (
    <Pressable
      hitSlop={8}
      testID={testID || `wish-${product.id}`}
      accessibilityRole="button"
      accessibilityLabel={on ? "Remove from wishlist" : "Add to wishlist"}
      onPress={() => {
        if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        toggleWishlist(product);
      }}
      style={({ pressed }) => [styles.heart, { width: size, height: size, borderRadius: size / 2 }, on && styles.heartOn, pressed && { transform: [{ scale: 0.9 }] }]}
    >
      <Heart size={size * 0.5} color={on ? "#F43F5E" : colors.goldBright} fill={on ? "#F43F5E" : "transparent"} strokeWidth={2} />
    </Pressable>
  );
}

/** "ANTIQUE NECKLACE" -> "Antique Necklace"; names the shop typed in mixed case are left exactly as they are. */
export function prettyName(name: string) {
  if (!name || name !== name.toUpperCase()) return name;
  return name
    .split(" ")
    .map((w) => (/\d/.test(w) || w.length <= 1 ? w : w[0] + w.slice(1).toLowerCase()))
    .join(" ");
}

/**
 * Jewellery photo frame that never cuts the piece:
 *  - photo shaped like the frame (within ~20%): it fills the frame, trimming only a sliver off the edges
 *    (which also hides stray borders on photos that were saved as screenshots);
 *  - any other shape (wide, very tall): the whole photo is shown as a small framed print on a dark mount,
 *    so nothing is cropped and the empty space looks intended.
 */
export function ShowcaseImage({ source, style, children }: { source: any; style?: StyleProp<ViewStyle>; children?: React.ReactNode }) {
  const [box, setBox] = useState({ w: 0, h: 0 }); // frame size
  const [photo, setPhoto] = useState(0); // width / height of the photo
  const frame = box.w && box.h ? box.w / box.h : 0;
  const rel = frame && photo ? photo / frame : 1;
  const whole = rel < 0.8 || rel > 1.25;
  const W = box.w - 2 * MOUNT;
  const H = box.h - 2 * MOUNT;
  const print = whole ? (photo > W / H ? { width: W, height: W / photo } : { width: H * photo, height: H }) : null;
  return (
    <View
      style={[styles.showcase, style]}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        if (w && h && (Math.abs(w - box.w) > 1 || Math.abs(h - box.h) > 1)) setBox({ w, h });
      }}
    >
      <View style={print ? [styles.showcasePrint, print] : StyleSheet.absoluteFill}>
        <Image
          source={source}
          style={[StyleSheet.absoluteFill, print ? null : styles.showcaseFill]}
          contentFit="cover"
          transition={220}
          onLoad={(e) => {
            const { width: w, height: h } = e.source || ({} as any);
            if (w && h) setPhoto(w / h);
          }}
        />
      </View>
      {children}
    </View>
  );
}

export function ProductCard({ p, width, compact, showHeart = true }: { p: Product; width: number; onRedeem?: (p: Product) => void; compact?: boolean; showHeart?: boolean }) {
  const router = useRouter();
  const silver = isSilver(p);
  const purity = purityOf(p);
  const imgSrc = productImages(p)[0];

  return (
    <Pressable
      style={({ pressed }) => [{ width }, pressed && styles.cardPressed]}
      testID={`product-card-${p.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${p.name}, ${silver ? "silver" : "gold"} ${purity}, ${p.grams} grams`}
      onPress={() => router.push({ pathname: "/product-detail", params: { id: p.id } })}
    >
      <View style={styles.card}>
        <ShowcaseImage source={imgSrc} style={[styles.imgFrame, compact && { aspectRatio: 1 }]}>
          {p.tag ? (
            <View style={styles.tag}>
              <Text style={styles.tagText} numberOfLines={1}>{p.tag.toUpperCase()}</Text>
            </View>
          ) : null}
          {showHeart ? (
            <View style={styles.heartPos}>
              <WishHeart product={p} size={compact ? 28 : 32} />
            </View>
          ) : null}
        </ShowcaseImage>

        <View style={[styles.body2, compact && { paddingHorizontal: 10, paddingTop: 9, paddingBottom: 10 }]}>
          <Text style={[styles.spec, silver && { color: colors.silverTone }]} numberOfLines={1}>
            {silver ? `SILVER ${purity}` : `${purity} GOLD`}  ·  {p.grams} g
          </Text>
          <Text style={styles.name} numberOfLines={2}>
            {prettyName(p.name)}
          </Text>
          <View style={styles.valueRow}>
            <Text style={styles.value} numberOfLines={1} adjustsFontSizeToFit>
              {p.total_price ? inr(p.total_price, 0) : "—"}
            </Text>
            <View style={styles.go}>
              <ArrowUpRight size={14} color={colors.gold} strokeWidth={1.9} />
            </View>
          </View>
        </View>
      </View>
    </Pressable>
  );
}

type Target = { kind: "coin"; coin: number } | { kind: "product"; product: Product };

export function RedeemSheet({ target, onClose }: { target: Target | null; onClose: () => void }) {
  const { vault, tenant, token, refresh } = useApp();
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<any>(null);
  const bal = vault?.user.gold_grams ?? 0;
  const kyc = vault?.user.kyc_status;
  const need = target ? (target.kind === "coin" ? target.coin : ((target.product as any).fine_grams ?? target.product.grams)) : 0;
  const making = target ? (target.kind === "coin" ? 250 * String(target.coin).length : target.product.making_charges) : 0;
  const name = target ? (target.kind === "coin" ? `${target.coin}g 24K Gold Coin` : target.product.name) : "";

  const close = () => {
    setDone(null);
    onClose();
  };

  const confirm = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const body = target.kind === "coin" ? { kind: "coin", coin_grams: target.coin, tenant } : { kind: "product", product_id: target.product.id, tenant };
      const r = await api("/redeem", { method: "POST", body });
      setDone(r.pickup);
      refresh();
      toast("success", "Redemption booked", `Pickup OTP ${r.pickup.otp} · ${TENANT_NAME[tenant] || ""}`);
    } catch (e: any) {
      toast("error", "Redemption failed", e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={!!target} onClose={close} title={done ? "Pickup confirmed" : "Redeem vault gold"} testID="redeem-sheet">
      {done ? (
        <View style={{ paddingBottom: 8 }}>
          <View style={styles.otpBox}>
            <Text style={styles.otpLabel}>Show this OTP at the store counter</Text>
            <Text style={styles.otp} testID="redeem-pickup-otp">{done.otp}</Text>
            <Text style={styles.otpSub}>
              {done.item} · {TENANT_NAME[done.tenant]}
            </Text>
          </View>
          <Button title="Done" variant="dark" onPress={close} testID="redeem-done-button" />
        </View>
      ) : !token ? (
        <View style={{ paddingBottom: 8, gap: 12 }}>
          <Text style={styles.body}>Sign in to redeem your vault gold for jewellery and coins.</Text>
          <Button title="Sign In" onPress={() => { close(); router.push("/login"); }} testID="redeem-signin-button" />
        </View>
      ) : (
        <View style={{ paddingBottom: 8 }}>
          <View style={styles.itemRow}>
            <View style={styles.itemIcon}>
              <Coins size={22} color={colors.brandSecondary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.itemName}>{name}</Text>
              <Text style={styles.body}>In-store pickup · {TENANT_NAME[tenant] || ""}</Text>
            </View>
          </View>
          <Row label="24K gold required" value={grams(need)} />
          <Row label="Your vault balance" value={grams(bal)} testID="redeem-balance" />
          <Row label="Making & minting charges" value={inr(making, 0)} />
          <Row label="Balance after" value={grams(Math.max(0, bal - need))} bold />
          <View style={styles.note}>
            <ShieldCheck size={16} color={colors.success} />
            <Text style={styles.noteText}>Hallmarked & insured. Collect in store with your 6-digit OTP.</Text>
          </View>
          {kyc !== "approved" ? (
            <Button title="Complete KYC to redeem" variant="dark" onPress={() => { close(); router.push("/profile"); }} testID="redeem-kyc-button" />
          ) : bal < need ? (
            <Button title={`Add ${grams(need - bal)} more gold`} variant="outline" onPress={() => { close(); router.push("/"); }} testID="redeem-buy-more-button" />
          ) : (
            <Button title="Confirm Redemption" loading={busy} onPress={confirm} icon={<Store size={18} color={colors.onGold} />} testID="redeem-confirm-button" />
          )}
        </View>
      )}
    </Sheet>
  );
}

const styles = themed(() => ({
  cardPressed: { opacity: 0.93, transform: [{ scale: 0.975 }] },
  card: {
    flex: 1,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.goldHairSoft,
    backgroundColor: colors.layer2FillB,
    overflow: "hidden",
    ...glassLift(),
  },
  showcase: { overflow: "hidden", backgroundColor: lightOr("rgba(255,255,255,0.62)", "#0E0B0A"), alignItems: "center", justifyContent: "center" },
  showcasePrint: { borderRadius: 10, overflow: "hidden", borderWidth: 1, borderColor: colors.goldHair },
  showcaseFill: { transform: [{ scale: 1.08 }] },
  imgFrame: { width: "100%", aspectRatio: 0.9 },
  tag: {
    position: "absolute",
    top: 10,
    left: 10,
    backgroundColor: lightOr("rgba(255,255,255,0.86)", "rgba(14,11,10,0.66)"),
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colors.goldHair,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  tagText: { fontFamily: fonts.bold, fontSize: 8.5, color: lightOr(colors.goldDeep, colors.goldBright), letterSpacing: 1.3 },
  heartPos: { position: "absolute", top: 8, right: 8 },
  heart: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: lightOr("rgba(255,255,255,0.86)", "rgba(14,11,10,0.62)"),
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colors.goldHair,
  },
  heartOn: { borderColor: "rgba(244,63,94,0.7)" },
  body2: { paddingHorizontal: 12, paddingTop: 12, paddingBottom: 12, flex: 1, borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: colors.goldHairSoft },
  spec: { fontFamily: fonts.bold, fontSize: 9.5, letterSpacing: 1.4, color: colors.gold },
  name: { fontFamily: fonts.display, fontSize: 15.5, lineHeight: 20, height: 40, color: colors.ink, letterSpacing: 0.1, marginTop: 5 },
  valueRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8, gap: 6 },
  value: { flexShrink: 1, fontFamily: fonts.displayBold, fontSize: 17, color: colors.goldBright, letterSpacing: -0.2 },
  go: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, borderColor: colors.goldHair, alignItems: "center", justifyContent: "center" },
  itemRow: { flexDirection: "row", gap: 12, alignItems: "center", marginBottom: 12 },
  itemIcon: { width: 48, height: 48, borderRadius: 14, backgroundColor: colors.brandTertiary, alignItems: "center", justifyContent: "center" },
  itemName: { fontFamily: fonts.bold, fontSize: 16, color: colors.onSurface },
  body: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted },
  note: { flexDirection: "row", gap: 8, alignItems: "center", backgroundColor: colors.successTint, padding: 12, borderRadius: radius.md, marginVertical: 12 },
  noteText: { flex: 1, fontFamily: fonts.medium, fontSize: 12, color: colors.success },
  otpBox: { backgroundColor: colors.surfaceInverse, borderRadius: radius.md, padding: 20, alignItems: "center", marginBottom: 16 },
  otpLabel: { fontFamily: fonts.medium, fontSize: 12, color: colors.mutedLight },
  otp: { fontFamily: fonts.black, fontSize: 40, letterSpacing: 8, color: colors.brandPrimary, marginVertical: 8 },
  otpSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.mutedLight },
}));
