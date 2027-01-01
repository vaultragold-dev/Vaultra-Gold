import { Bell, BookOpen, Coins, Target, TrendingDown } from "lucide-react-native";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { api } from "@/src/api";
import { LiquidGlass } from "@/src/components/Glass";
import { useToast } from "@/src/components/Toast";
import { Button, Sheet } from "@/src/components/ui";
import { inr } from "@/src/format";
import { useApp } from "@/src/store/AppContext";
import { isWeb } from "@/src/webApp";
import { colors, fonts, lightOr, radius, SLATE_BTN, slateOr, themed } from "@/src/theme";

// ----- Banner on home when price drops -----
export function PriceAlertBanner() {
  const { price, tenantName, token, alerts, tenant } = useApp();
  const [hidden, setHidden] = useState(false);
  // Only for a day: afterwards the price has moved on and "dropped below" may no longer be true
  const hit = alerts.find((a) => a.status === "triggered" && a.tenant === tenant && Date.now() - Date.parse((a as any).triggered_at || "") < 86400000);
  if (!token || !hit || !price || hidden) return null;
  const silver = (hit as any).metal === "silver";
  return (
    <View style={styles.banner} testID="price-alert-banner">
      <View style={styles.bannerIcon}>
        <TrendingDown size={22} color={colors.success} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.bannerTitle}>{silver ? "Silver" : "24K"} dropped below {inr(hit.target, 0)}</Text>
        <Text style={styles.bannerSub}>Now {inr(silver ? price.silver?.buy ?? 0 : price.buy)}/g · {tenantName}</Text>
      </View>
      <Pressable onPress={() => setHidden(true)} hitSlop={12} testID="price-alert-banner-close">
        <Text style={{ fontSize: 18, color: colors.muted }}>×</Text>
      </Pressable>
    </View>
  );
}

// ----- Card for managing alerts -----
export function PriceAlertCard() {
  const { alerts, reloadAlerts, token, price, tenant } = useApp();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [alertTab, setAlertTab] = useState<"only" | "book">("only");
  const [target, setTarget] = useState("");
  const [metal, setMetal] = useState<"gold" | "silver">("gold");
  const [buyAmt, setBuyAmt] = useState("1000");
  const [busy, setBusy] = useState(false);

  if (!token) return null;

  const activeAlerts = alerts.filter((a) => a.status === "active");

  const createAlert = async () => {
    const t = parseFloat(target);
    if (!t) return;
    setBusy(true);
    try {
      if (alertTab === "book") {
        const b = parseFloat(buyAmt);
        if (!b || b <= 0) { toast("error", "Enter buy amount"); setBusy(false); return; }
        await api("/alerts/book", { method: "POST", body: { target: t, metal, buy_amount: b, tenant } });
        toast("success", "Reminder set", `We'll remind you to buy ${inr(b, 0)} of ${metal} when the rate is ${inr(t)}/g or lower`);
      } else {
        await api("/alerts", { method: "POST", body: { target: t, metal } });
        toast("success", "Alert set", `We'll tell you when ${metal === "silver" ? "silver" : "24K gold"} is ${inr(t)}/g or lower`);
      }
      await reloadAlerts();
      setOpen(false);
      setTarget("");
      setBuyAmt("1000");
    } catch (e: any) {
      toast("error", "Failed", e.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await api(`/alerts/${id}`, { method: "DELETE" });
      await reloadAlerts();
    } catch {}
  };

  return (
    <>
      <LiquidGlass layer={2} radius={22} style={styles.cardWrap} innerStyle={styles.card} testID="price-alerts-card">
        <View style={styles.cardRow}>
          <View style={styles.alertIcon}>
            <Bell size={18} color={colors.gold} strokeWidth={1.8} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle}>Price Alerts</Text>
            <Text style={styles.cardSub}>
              {activeAlerts.length > 0
                ? `${activeAlerts.length} active · lowest ${inr(Math.min(...activeAlerts.map((a) => a.target)))}`
                : "Get notified at your target price"}
            </Text>
          </View>
          <Pressable onPress={() => setOpen(true)} style={styles.manageBtn} testID="manage-alerts-button">
            <Text style={styles.manageBtnText}>Manage</Text>
          </Pressable>
        </View>
      </LiquidGlass>

      <Sheet visible={open} onClose={() => setOpen(false)} title="Price Alerts" testID="alert-sheet">
        {/* Alert Type Tabs */}
        <View style={styles.tabRow}>
          <Pressable style={[styles.tab, alertTab === "only" && styles.tabActive]} onPress={() => setAlertTab("only")} testID="alert-tab-only">
            <Bell size={14} color={alertTab === "only" ? colors.onBrandPrimary : colors.muted} />
            <Text style={[styles.tabText, alertTab === "only" && styles.tabActiveText]}>Price alert</Text>
          </Pressable>
          <Pressable style={[styles.tab, alertTab === "book" && styles.tabActive]} onPress={() => setAlertTab("book")} testID="alert-tab-book">
            <BookOpen size={14} color={alertTab === "book" ? colors.onBrandPrimary : colors.muted} />
            <Text style={[styles.tabText, alertTab === "book" && styles.tabActiveText]}>Buy reminder</Text>
          </Pressable>
        </View>

        {alertTab === "only" ? (
          <Text style={styles.tabDesc}>{isWeb ? `When ${metal === "silver" ? "silver" : "gold"} reaches your price, you will see it here as soon as you open the app.` : `We send you a notification when ${metal === "silver" ? "silver" : "gold"} reaches your price, even if the app is closed.`}</Text>
        ) : (
          <Text style={styles.tabDesc}>We remind you to buy when {metal === "silver" ? "silver" : "gold"} reaches your price. You pay in the app yourself: nothing is bought on its own.</Text>
        )}

        {/* Metal selection for BOTH alerts */}
        <View style={styles.metalRow}>
          <Pressable style={[styles.metalBtn, metal === "gold" && styles.metalActive]} onPress={() => setMetal("gold")} testID="alert-metal-gold">
            <Coins size={14} color={metal === "gold" ? colors.onBrandPrimary : colors.muted} />
            <Text style={[styles.metalText, metal === "gold" && styles.metalActiveText]}>Gold 24K</Text>
          </Pressable>
          <Pressable style={[styles.metalBtn, metal === "silver" && styles.metalSilverActive]} onPress={() => setMetal("silver")} testID="alert-metal-silver">
            <Coins size={14} color={metal === "silver" ? "#374151" : colors.muted} />
            <Text style={[styles.metalText, metal === "silver" && { color: "#374151", fontFamily: fonts.bold }]}>Silver</Text>
          </Pressable>
        </View>

        <Text style={styles.fieldLabel}>Target price (₹/g)</Text>
        <View style={styles.inpRow}>
          <Target size={16} color={colors.brandSecondary} />
          <TextInput
            testID="alert-target-input"
            value={target}
            onChangeText={(t) => setTarget(t.replace(/[^0-9.]/g, ""))}
            keyboardType="decimal-pad"
            placeholder={
              metal === "silver"
                ? (price?.silver?.buy ? `e.g. ${Math.round(price.silver.buy - 2)}` : "150")
                : (price?.buy ? `e.g. ${Math.round(price.buy - 50)}` : "13000")
            }
            placeholderTextColor={colors.mutedLight}
            style={styles.inp}
          />
        </View>

        {/* Amount shown in the reminder */}
        {alertTab === "book" ? (
          <>
            <Text style={styles.fieldLabel}>Amount you want to buy (₹)</Text>
            <View style={styles.inpRow}>
              <Text style={{ fontFamily: fonts.bold, fontSize: 16, color: colors.brandSecondary }}>₹</Text>
              <TextInput testID="alert-buy-amount-input" value={buyAmt} onChangeText={(t) => setBuyAmt(t.replace(/[^0-9.]/g, ""))} keyboardType="decimal-pad" placeholder="1000" placeholderTextColor={colors.mutedLight} style={styles.inp} />
            </View>
          </>
        ) : null}

        <Button title={alertTab === "book" ? "Set reminder" : "Set alert"} size="lg" loading={busy} disabled={!target} onPress={createAlert} style={{ marginTop: 16 }} testID="create-alert-button" />

        {activeAlerts.length > 0 && (
          <View style={{ marginTop: 20 }}>
            <Text style={styles.activeTitle}>Active Alerts</Text>
            {activeAlerts.map((a) => (
              <View key={a.id} style={styles.alertRow} testID={`alert-row-${a.id}`}>
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text style={styles.alertTarget}>{inr(a.target)}/g</Text>
                    <Text style={{ fontSize: 10, fontFamily: fonts.bold, color: (a as any).metal === "silver" ? "#64748B" : colors.brandDeep, backgroundColor: (a as any).metal === "silver" ? "#E2E8F0" : colors.brandTertiary, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                      {((a as any).metal || "gold").toUpperCase()}
                    </Text>
                  </View>
                  <Text style={styles.alertMeta}>{(a as any).alert_type === "book" ? `Buy reminder · ${inr((a as any).buy_amount || 0, 0)}` : "Price alert"}</Text>
                </View>
                <Pressable onPress={() => remove(a.id)} hitSlop={12} testID={`remove-alert-${a.id}`}>
                  <Text style={styles.removeText}>Remove</Text>
                </Pressable>
              </View>
            ))}
          </View>
        )}
      </Sheet>
    </>
  );
}

const styles = themed(() => ({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginHorizontal: 16,
    marginTop: 8,
    padding: 12,
    borderRadius: 18,
    backgroundColor: colors.notifPillBg,
    borderWidth: 1,
    borderColor: colors.notifPillBorder,
  },
  bannerIcon: { width: 40, height: 40, borderRadius: 13, backgroundColor: colors.layer3ActiveFill, borderWidth: 1, borderColor: colors.layer3ActiveBorder, alignItems: "center", justifyContent: "center" },
  bannerTitle: { fontFamily: fonts.bold, fontSize: 14, color: colors.ink },
  bannerSub: { fontFamily: fonts.regular, fontSize: 12, color: lightOr(colors.muted, "rgba(255,255,255,0.85)"), marginTop: 2 },
  cardWrap: { marginHorizontal: 16, marginTop: 14 },
  card: { padding: 16 },
  cardRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  alertIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.layer3Fill, borderWidth: 1, borderColor: colors.layer3Border, alignItems: "center", justifyContent: "center" },
  cardTitle: { fontFamily: fonts.displayBold, fontSize: 17, color: colors.ink },
  cardSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 2 },
  manageBtn: { backgroundColor: colors.layer3ActiveFill, borderWidth: 1, borderColor: colors.layer3ActiveBorder, borderRadius: 13, paddingHorizontal: 14, height: 36, justifyContent: "center" },
  manageBtnText: { fontFamily: fonts.semibold, fontSize: 12.5, color: colors.ink },
  tabRow: { flexDirection: "row", gap: 8, marginBottom: 12 },
  tab: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  tabActive: { borderColor: slateOr(SLATE_BTN.border, colors.brandPrimary), backgroundColor: slateOr(SLATE_BTN.fill, colors.brandPrimary) },
  tabText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.muted },
  tabActiveText: { color: colors.onBrandPrimary, fontFamily: fonts.bold },
  tabDesc: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, marginBottom: 16 },
  metalRow: { flexDirection: "row", gap: 8, marginBottom: 12 },
  metalBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, height: 40, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  metalActive: { borderColor: slateOr(SLATE_BTN.border, colors.brandPrimary), backgroundColor: slateOr(SLATE_BTN.fill, colors.brandTertiary) },
  metalSilverActive: { borderColor: "#9CA3AF", backgroundColor: "#E8E8E8" },
  metalText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.muted },
  metalActiveText: { color: colors.brandSecondary, fontFamily: fonts.bold },
  fieldLabel: { fontFamily: fonts.semibold, fontSize: 13, color: colors.onSurfaceTertiary, marginBottom: 8, marginTop: 4 },
  inpRow: { flexDirection: "row", alignItems: "center", gap: 8, height: 52, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 14, backgroundColor: colors.surface },
  inp: { flex: 1, fontFamily: fonts.bold, fontSize: 18, color: colors.onSurface },
  activeTitle: { fontFamily: fonts.bold, fontSize: 15, color: colors.onSurface, marginBottom: 8 },
  alertRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.divider },
  alertTarget: { fontFamily: fonts.bold, fontSize: 15, color: colors.onSurface },
  alertMeta: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 2 },
  removeText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.error },
}));
