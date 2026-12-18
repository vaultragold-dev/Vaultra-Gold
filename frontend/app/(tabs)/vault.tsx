import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { CalendarRange, ChevronRight, Coins, Download, Lock, PackageCheck, QrCode, SlidersHorizontal, Store, TrendingUp, Vault as VaultIcon, Wallet, X } from "lucide-react-native";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { Glass, LiquidGlass } from "@/src/components/Glass";
import { api, API_BASE } from "@/src/api";
import { ScreenHeader } from "@/src/components/Header";
import { GoalsSection } from "@/src/components/Goals";
import { RedeemSheet } from "@/src/components/Product";
import { RedeemGramsSheet } from "@/src/components/RedeemGramsSheet";
import { useToast } from "@/src/components/Toast";
import { TxnRow } from "@/src/components/TxnRow";
import { Button, Chip, ChipRow, Row, Sheet, StatusBadge } from "@/src/components/ui";
import { dateTime, grams, inr, shortDate, TENANT_NAME, TXN_LABEL } from "@/src/format";
import { useApp } from "@/src/store/AppContext";
import { cardShadow, colors, fonts, radius, themed } from "@/src/theme";

// Passbook filters: what happened (type), which metal, and when. They combine, e.g. "Silver · SIP · last 3 months".
const FILTERS = [
  { id: "all", label: "All" },
  { id: "buy", label: "Buy" },
  { id: "sip", label: "SIP" },
  { id: "sell", label: "Sell" },
  { id: "redemption", label: "Redeem" },
  { id: "gift", label: "Gift" },
];
const METALS = [
  { id: "all", label: "All metals" },
  { id: "gold", label: "Gold 24K" },
  { id: "silver", label: "Silver" },
];
const PERIODS = [
  { days: 0, label: "All time" },
  { days: 7, label: "Last 7 days" },
  { days: 30, label: "Last 30 days" },
  { days: 90, label: "Last 3 months" },
  { days: 180, label: "Last 6 months" },
  { days: 365, label: "Last 1 year" },
];
const TYPE_GROUPS: Record<string, string[]> = { buy: ["buy", "buy_silver", "counter_sale"], gift: ["gift_sent", "gift_received"] };
const isSilver = (x: any) => x.metal === "silver" || !!x.type?.includes("silver");

export default function VaultScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { token, vault, refresh, tenant, price } = useApp();
  const [filter, setFilter] = useState("all");
  const [metalF, setMetalF] = useState("all");
  const [days, setDays] = useState(0);
  const [filterOpen, setFilterOpen] = useState(false);
  const [txns, setTxns] = useState<any[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [coinOpen, setCoinOpen] = useState(false);
  const [gramsOpen, setGramsOpen] = useState(false);
  const [redeem, setRedeem] = useState<any>(null);
  const [invoice, setInvoice] = useState<any>(null);
  const bottomChrome = Math.max(insets.bottom, 12) + 72; // room for the floating glass tab bar

  const loadTxns = useCallback(async () => {
    if (!token) return;
    try {
      const qs = [`type=${filter}`];
      if (metalF !== "all") qs.push(`metal=${metalF}`);
      if (days) qs.push(`days=${days}`);
      const res: any[] = await api(`/transactions?${qs.join("&")}`);
      // The server filters; the same rules are applied here too, so the result is right even on an older server
      const since = days ? Date.now() - days * 86400000 : 0;
      setTxns(
        res.filter(
          (x) =>
            (filter === "all" || (TYPE_GROUPS[filter] || [filter]).includes(x.type)) &&
            (metalF === "all" || (metalF === "silver" ? isSilver(x) : !isSilver(x))) &&
            (!since || !x.created_at || new Date(x.created_at).getTime() >= since)
        )
      );
    } catch {
      setTxns([]);
    }
  }, [token, filter, metalF, days]);

  const activeFilters = (metalF !== "all" ? 1 : 0) + (days ? 1 : 0);
  const txnTotal = useMemo(() => (txns || []).reduce((sum, x) => sum + (Number(x.total) || 0), 0), [txns]);
  const anyFilter = filter !== "all" || activeFilters > 0;
  const clearFilters = () => {
    setFilter("all");
    setMetalF("all");
    setDays(0);
  };

  useEffect(() => {
    loadTxns();
  }, [loadTxns, vault]);

  if (!token) {
    return (
      <View style={styles.root}>
        <GlassBackdrop />
        <ScreenHeader title="Vault & Ledger" showBack />
        <View style={styles.center} testID="vault-signed-out">
          <View style={styles.emptyIcon}>
            <Lock size={32} color={colors.gold} />
          </View>
          <Text style={styles.emptyTitle}>Your secure gold vault</Text>
          <Text style={styles.emptySub}>Sign in to view holdings, passbook and redeem physical gold.</Text>
          <Button title="Sign In with Phone" onPress={() => router.push("/login")} testID="vault-signin-button" style={{ alignSelf: "stretch" }} />
        </View>
      </View>
    );
  }

  const u = vault?.user;
  const up = (vault?.unrealized_pnl ?? 0) >= 0;
  const noRate = price?.has_live === false;
  // Gold and silver are shown side by side. An older server sends no "holdings": fall back to the balances it does send.
  const h = vault?.holdings;
  const metals = [
    { id: "gold", name: "Gold", purity: "24K · 999.9", tone: colors.gold, g: h?.gold.grams ?? u?.gold_grams ?? 0, value: h ? h.gold.value : vault?.current_value },
    { id: "silver", name: "Silver", purity: "999", tone: colors.silverTone, g: h?.silver.grams ?? u?.silver_grams ?? 0, value: h ? h.silver.value : undefined },
  ];
  const totalValue = vault?.total_value ?? vault?.current_value;
  const red = vault?.redeemed;
  const times = (n: number) => `${n} ${n === 1 ? "time" : "times"}`;

  const onRefresh = async () => {
    setRefreshing(true);
    await refresh();
    await loadTxns();
    setRefreshing(false);
  };

  const openInvoice = () => {
    const t = (txns || []).find((x) => x.type !== "reversal");
    if (!t) {
      toast("info", "No invoices yet", "Buy gold to generate your first invoice");
      return;
    }
    setInvoice(t);
  };

  return (
    <View style={styles.root} testID="vault-screen">
      <GlassBackdrop />
      <ScreenHeader title="Vault & Ledger" subtitle={TENANT_NAME[tenant] || ""} showBack />
      <ScrollView
        stickyHeaderIndices={[2]}
        contentContainerStyle={{ paddingBottom: bottomChrome + 24 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brandPrimary} />}
      >
        <LiquidGlass
          layer={1}
          radius={28}
          style={{ margin: 16 }}
          innerStyle={styles.vaultShell}
          testID="portfolio-card"
        >
          <LiquidGlass layer="2deep" radius={22} showArc={false} innerStyle={styles.portfolio}>
            <View style={styles.pHead}>
              <VaultIcon size={16} color={colors.gold} strokeWidth={1.8} />
              <Text style={styles.pLabel}>VAULT HOLDINGS</Text>
              {u?.wallet_id ? (
                <View style={styles.walletPill}>
                  <Text style={styles.walletPillText}>ID: {u.wallet_id}</Text>
                </View>
              ) : null}
            </View>
            <Text style={styles.pTotal} testID="portfolio-value" numberOfLines={1} adjustsFontSizeToFit>
              {noRate ? "Rates paused" : inr(totalValue)}
            </Text>
            <Text style={styles.pValueSub}>{noRate ? "Value is shown when live rates return" : h ? "Total value today · gold + silver" : "Current value"}</Text>

            {/* One tile per metal. Tapping a tile shows only that metal in the passbook below. */}
            <View style={styles.metalRow}>
              {metals.map((m) => {
                const on = metalF === m.id;
                return (
                  <Pressable
                    key={m.id}
                    onPress={() => setMetalF(on ? "all" : m.id)}
                    style={({ pressed }) => [styles.metalTile, on && styles.metalTileOn, pressed && { opacity: 0.85 }]}
                    accessibilityRole="button"
                    accessibilityLabel={`${m.name} in vault ${grams(m.g)}. ${on ? "Showing only this metal below" : "Tap to see its entries"}`}
                    testID={`holding-${m.id}`}
                  >
                    <View style={styles.metalHead}>
                      <View style={[styles.metalDot, { backgroundColor: m.tone }]} />
                      <Text style={styles.metalName}>{m.name}</Text>
                      <Text style={styles.metalPurity}>{m.purity}</Text>
                    </View>
                    <Text style={[styles.metalGrams, m.id === "gold" && { color: colors.goldBright }]} numberOfLines={1} adjustsFontSizeToFit testID={m.id === "gold" ? "portfolio-grams" : "portfolio-silver"}>
                      {grams(m.g)}
                    </Text>
                    <Text style={styles.metalValue} numberOfLines={1}>
                      {noRate || m.value === undefined ? "in vault" : `${inr(m.value)} today`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.pStats}>
              <View style={{ flex: 1 }}>
                <Text style={styles.pStatLabel}>Avg. buy price</Text>
                <Text style={styles.pStatValue} testID="portfolio-avg-price">{inr(u?.avg_buy_price)}/g</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.pStatLabel}>Invested</Text>
                <Text style={styles.pStatValue}>{inr(u?.invested)}</Text>
              </View>
              <View style={{ flex: 1, alignItems: "flex-end" }}>
                <Text style={styles.pStatLabel}>Unrealized P&L</Text>
                <Text style={[styles.pStatValue, { color: noRate ? colors.mutedLight : up ? colors.success : colors.error }]} testID="portfolio-pnl">
                  {noRate ? "—" : `${up ? "+" : ""}${vault?.unrealized_pct ?? 0}%`}
                </Text>
              </View>
            </View>
          </LiquidGlass>

          {/* Layer 3: 4 Transparent White-Icon Squircle Action Tiles (Image 1 match!) */}
          <View style={styles.actions}>
            {[
              { id: "redeem-grams", label: "Redeem", Icon: Coins, active: true, onPress: () => setGramsOpen(true) },
              { id: "redeem", label: "Coins", Icon: Coins, active: false, onPress: () => setCoinOpen(true) },
              { id: "buy", label: "Buy", Icon: TrendingUp, active: false, onPress: () => router.push("/") },
              { id: "invoice", label: "Invoice", Icon: Download, active: false, onPress: openInvoice },
            ].map(({ id, label, Icon, active, onPress }) => (
              <Pressable key={id} testID={`vault-action-${id}`} onPress={onPress} style={({ pressed }) => [styles.action, pressed && { transform: [{ scale: 0.96 }] }]}>
                <Glass layer={active ? "3active" : 3} radius={16} style={styles.actionGlass} contentStyle={styles.actionContent}>
                  <Icon size={19} color={colors.gold} strokeWidth={1.7} />
                  <Text style={styles.actionText} numberOfLines={1}>{label}</Text>
                </Glass>
              </Pressable>
            ))}
          </View>
        </LiquidGlass>

        <View>
          {red ? (
            <View style={styles.redCard} testID="redeemed-card">
              <View style={styles.redHead}>
                <PackageCheck size={16} color={colors.gold} strokeWidth={1.8} />
                <Text style={styles.pLabel}>REDEEMED SO FAR</Text>
                {red.count > 0 ? (
                  <Pressable onPress={() => { setMetalF("all"); setFilter("redemption"); }} hitSlop={8} style={styles.redLink} testID="redeemed-view-all">
                    <Text style={styles.clearText}>View entries</Text>
                    <ChevronRight size={14} color={colors.goldBright} />
                  </Pressable>
                ) : null}
              </View>
              <View style={styles.redRow}>
                {metals.map((m, i) => {
                  const x = h?.[m.id as "gold" | "silver"];
                  return (
                    <View key={m.id} style={[styles.redCol, i > 0 && styles.redColDivider]} testID={`redeemed-${m.id}`}>
                      <View style={styles.metalHead}>
                        <View style={[styles.metalDot, { backgroundColor: m.tone }]} />
                        <Text style={styles.metalName}>{m.name}</Text>
                      </View>
                      <Text style={styles.redGrams} numberOfLines={1} adjustsFontSizeToFit>{grams(x?.redeemed_grams)}</Text>
                      <Text style={styles.metalValue}>{x?.redeemed_count ? `Collected ${times(x.redeemed_count)}` : "Nothing redeemed yet"}</Text>
                    </View>
                  );
                })}
              </View>
              {red.last_at || red.pending_grams > 0 ? (
                <Text style={styles.redFoot} testID="redeemed-foot">
                  {[red.last_at ? `Last collected on ${shortDate(red.last_at)}` : "", red.pending_grams > 0 ? `${grams(red.pending_grams)} waiting at the store` : ""].filter(Boolean).join("  ·  ")}
                </Text>
              ) : null}
            </View>
          ) : null}
          <GoalsSection />
          {(vault?.pending_pickups || []).map((p) => (
            <View key={p.id} style={styles.pickup} testID={`pending-pickup-${p.id}`}>
              <Store size={20} color={colors.brandSecondary} />
              <View style={{ flex: 1 }}>
                <Text style={styles.pickupTitle}>{p.item} ready for pickup</Text>
                <Text style={styles.pickupSub}>{TENANT_NAME[p.tenant]} · show OTP at counter</Text>
              </View>
              <Text style={styles.pickupOtp} testID={`pickup-otp-${p.id}`}>{p.otp}</Text>
            </View>
          ))}
          {vault?.active_pass ? (
            <Pressable
              style={styles.pickup}
              onPress={() => router.push({ pathname: "/redeem-pass", params: { id: vault.active_pass!.id } })}
              accessibilityRole="button"
              testID="active-redeem-pass"
            >
              <QrCode size={20} color={colors.brandSecondary} />
              <View style={{ flex: 1 }}>
                <Text style={styles.pickupTitle}>{vault.active_pass.item} · redeem pass ready</Text>
                <Text style={styles.pickupSub}>Tap to show the QR code at {TENANT_NAME[tenant] || "the store"}</Text>
              </View>
              <ChevronRight size={18} color={colors.muted} />
            </Pressable>
          ) : null}
          <Pressable style={styles.pickup} onPress={() => router.push("/investments" as any)} accessibilityRole="button" testID="vault-investments-monthly">
            <CalendarRange size={20} color={colors.brandSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={styles.pickupTitle}>Investment month by month</Text>
              <Text style={styles.pickupSub}>See how much you invested in each month</Text>
            </View>
            <ChevronRight size={18} color={colors.muted} />
          </Pressable>
          <View style={styles.passHead}>
            <Text style={[styles.passTitle, { marginHorizontal: 0, marginTop: 0, marginBottom: 0, flex: 1 }]}>Transaction Passbook</Text>
            <Pressable onPress={() => setFilterOpen(true)} style={[styles.filterBtn, activeFilters > 0 && styles.filterBtnOn]} testID="passbook-filter-open" accessibilityLabel="Filter transactions">
              <SlidersHorizontal size={15} color={activeFilters > 0 ? colors.goldBright : colors.ink} />
              <Text style={[styles.filterBtnText, activeFilters > 0 && { color: colors.goldBright }]}>{activeFilters > 0 ? `Filters · ${activeFilters}` : "Filters"}</Text>
            </Pressable>
          </View>
        </View>

        <ChipRow style={{ backgroundColor: "transparent" }}>
          {FILTERS.map((f) => (
            <Chip key={f.id} label={f.label} selected={filter === f.id} onPress={() => setFilter(f.id)} testID={`passbook-filter-${f.id}`} />
          ))}
        </ChipRow>

        {anyFilter ? (
          <View style={styles.activeRow} testID="passbook-active-filters">
            {metalF !== "all" ? (
              <Pressable onPress={() => setMetalF("all")} style={styles.activeChip} testID="passbook-clear-metal">
                <Text style={styles.activeChipText}>{METALS.find((m) => m.id === metalF)?.label}</Text>
                <X size={12} color={colors.goldBright} />
              </Pressable>
            ) : null}
            {days ? (
              <Pressable onPress={() => setDays(0)} style={styles.activeChip} testID="passbook-clear-period">
                <Text style={styles.activeChipText}>{PERIODS.find((p) => p.days === days)?.label}</Text>
                <X size={12} color={colors.goldBright} />
              </Pressable>
            ) : null}
            <Text style={styles.resultText} testID="passbook-result-count">
              {txns === null ? "" : `${txns.length}${txns.length >= 200 ? "+" : ""} ${txns.length === 1 ? "transaction" : "transactions"}${txns.length ? ` · ${inr(txnTotal, 0)}` : ""}`}
            </Text>
            <Pressable onPress={clearFilters} hitSlop={8} testID="passbook-clear-all">
              <Text style={styles.clearText}>Clear</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.passbook} testID="passbook-list">
          {txns === null ? (
            <ActivityIndicator color={colors.brandPrimary} style={{ marginVertical: 24 }} />
          ) : txns.length === 0 ? (
            <View style={{ alignItems: "center", paddingVertical: 32, gap: 8 }} testID="passbook-empty">
              <Wallet size={28} color={colors.mutedLight} />
              <Text style={styles.emptySub}>{anyFilter ? "No transactions match these filters" : "No transactions yet"}</Text>
              {anyFilter ? <Button size="sm" variant="outline" title="Clear filters" onPress={clearFilters} testID="passbook-empty-clear" /> : null}
            </View>
          ) : (
            txns.map((t) => <TxnRow key={t.id} t={t} onPress={() => setInvoice(t)} />)
          )}
        </View>
      </ScrollView>

      <Sheet visible={filterOpen} onClose={() => setFilterOpen(false)} title="Filter transactions" testID="passbook-filter-sheet">
        <Text style={styles.filterLabel}>Metal</Text>
        <View style={styles.filterWrap}>
          {METALS.map((m) => (
            <Chip key={m.id} label={m.label} selected={metalF === m.id} onPress={() => setMetalF(m.id)} testID={`passbook-metal-${m.id}`} />
          ))}
        </View>
        <Text style={styles.filterLabel}>Period</Text>
        <View style={styles.filterWrap}>
          {PERIODS.map((p) => (
            <Chip key={p.days} label={p.label} selected={days === p.days} onPress={() => setDays(p.days)} testID={`passbook-period-${p.days}`} />
          ))}
        </View>
        <Text style={styles.filterLabel}>Type</Text>
        <View style={styles.filterWrap}>
          {FILTERS.map((f) => (
            <Chip key={f.id} label={f.label} selected={filter === f.id} onPress={() => setFilter(f.id)} testID={`passbook-type-${f.id}`} />
          ))}
        </View>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 18, marginBottom: 8 }}>
          <Button title="Clear all" variant="outline" onPress={clearFilters} style={{ flex: 1 }} testID="passbook-filter-reset" />
          <Button title="Show results" onPress={() => setFilterOpen(false)} style={{ flex: 1.4 }} testID="passbook-filter-apply" />
        </View>
      </Sheet>

      <Sheet visible={coinOpen} onClose={() => setCoinOpen(false)} title="Redeem physical coins" testID="coin-sheet">
        <Text style={styles.emptySub}>Choose a 24K coin and collect it at the store.</Text>
        <View style={styles.coinGrid}>
          {[1, 2, 5, 10].map((c) => (
            <Pressable
              key={c}
              testID={`coin-option-${c}`}
              style={styles.coin}
              onPress={() => {
                setCoinOpen(false);
                setRedeem({ kind: "coin", coin: c });
              }}
            >
              <View style={styles.coinCircle}>
                <Text style={styles.coinG}>{c}g</Text>
              </View>
              <Text style={styles.coinLabel}>{inr(c * (vault?.buy_rate ?? 0), 0)}</Text>
            </Pressable>
          ))}
        </View>
      </Sheet>
      <RedeemSheet target={redeem} onClose={() => setRedeem(null)} />
      <RedeemGramsSheet visible={gramsOpen} onClose={() => setGramsOpen(false)} />
      <InvoiceSheet t={invoice} onClose={() => setInvoice(null)} />
    </View>
  );
}

function InvoiceSheet({ t, onClose }: { t: any; onClose: () => void }) {
  const share = async () => {
    if (!t) return;
    const text = `${TENANT_NAME[t.tenant] || "Digital Gold"} — Tax Invoice\nInvoice: ${t.invoice_no}\nDate: ${dateTime(t.created_at)}\nStore: ${TENANT_NAME[t.tenant]}\nType: ${TXN_LABEL[t.type] || t.type}\n${t.metal === "silver" ? "Silver" : "Gold"}: ${grams(t.grams)} ${t.metal === "silver" ? "999" : "24K"} @ ${inr(t.rate)}/g\nValue: ${inr(t.amount)}\nGST (3%): ${inr(t.gst)}\nTotal: ${inr(t.total)}\nStatus: ${t.status}`;
    try {
      await Share.share({ message: text, title: t.invoice_no });
    } catch {}
  };
  // Purchases have a PDF tax invoice issued by the store; other entries fall back to the text summary.
  const openPdf = async () => {
    if (!t?.invoice_url) return share();
    try {
      await WebBrowser.openBrowserAsync(API_BASE.replace(/\/api$/, "") + t.invoice_url);
    } catch {
      share();
    }
  };
  return (
    <Sheet visible={!!t} onClose={onClose} title="Tax Invoice" testID="invoice-sheet">
      {t ? (
        <View style={{ paddingBottom: 8 }}>
          <View style={styles.invHead}>
            <View>
              <Text style={styles.invNo} testID="invoice-number">{t.invoice_no}</Text>
              <Text style={styles.invDate}>{dateTime(t.created_at)}</Text>
            </View>
            <StatusBadge status={t.status} />
          </View>
          <Row label="Store" value={TENANT_NAME[t.tenant]} />
          <Row label="Type" value={TXN_LABEL[t.type] || t.type} />
          <Row label={t.metal === "silver" ? "Silver (999)" : "Gold (24K 99.9%)"} value={grams(t.grams)} />
          <Row label="Rate" value={`${inr(t.rate)}/g`} />
          <Row label={t.metal === "silver" ? "Silver value" : "Gold value"} value={inr(t.amount)} />
          <Row label="GST (3%)" value={inr(t.gst)} />
          <Row label={t.type === "redemption" ? "Making charges" : "Total"} value={inr(t.total)} bold />
          {t.note ? <Text style={[styles.emptySub, { marginTop: 8 }]}>{t.note}</Text> : null}
          <Button title={t.invoice_url ? "Download Invoice (PDF)" : "Download / Share Invoice"} icon={<Download size={18} color={colors.onGold} />} onPress={openPdf} style={{ marginTop: 16 }} testID="invoice-share-button" />
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 },
  emptyIcon: { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.liquidLensBg, alignItems: "center", justifyContent: "center" },
  emptyTitle: { fontFamily: fonts.displayBold, fontSize: 24, letterSpacing: -0.2, color: colors.onSurface },
  emptySub: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: "center" },
  vaultShell: { padding: 10, gap: 10 },
  portfolio: { padding: 18 },
  pHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  pLabel: { fontFamily: fonts.bold, fontSize: 10, color: colors.muted, letterSpacing: 1.5 },
  walletPill: { marginLeft: "auto", backgroundColor: colors.layer3Fill, borderWidth: 1, borderColor: colors.layer3Border, paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999 },
  walletPillText: { fontFamily: fonts.semibold, fontSize: 10.5, color: colors.ink },
  pTotal: { fontFamily: fonts.displayBold, fontSize: 34, color: colors.ink, letterSpacing: -0.4, marginTop: 8 },
  metalRow: { flexDirection: "row", gap: 10, marginTop: 14 },
  metalTile: { flex: 1, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: colors.layer3Border, backgroundColor: colors.layer3Fill },
  metalTileOn: { borderColor: colors.layer3ActiveBorder, backgroundColor: colors.layer3ActiveFill },
  metalHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  metalDot: { width: 9, height: 9, borderRadius: 5 },
  metalName: { fontFamily: fonts.bold, fontSize: 12, color: colors.ink, letterSpacing: 0.3 },
  metalPurity: { marginLeft: "auto", fontFamily: fonts.medium, fontSize: 10, color: colors.muted },
  metalGrams: { fontFamily: fonts.displayBold, fontSize: 22, color: colors.ink, letterSpacing: -0.2, marginTop: 8 },
  metalValue: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.muted, marginTop: 2 },
  redCard: { marginHorizontal: 16, marginBottom: 4, padding: 16, borderRadius: 22, borderWidth: 1, borderColor: colors.layer2Border, backgroundColor: colors.layer2FillB },
  redHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  redLink: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 2 },
  redRow: { flexDirection: "row", marginTop: 12 },
  redCol: { flex: 1 },
  redColDivider: { paddingLeft: 14, marginLeft: 14, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.divider },
  redGrams: { fontFamily: fonts.displayBold, fontSize: 20, color: colors.ink, letterSpacing: -0.2, marginTop: 6 },
  redFoot: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  pValueSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
  pStats: { flexDirection: "row", marginTop: 16, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  pStatLabel: { fontFamily: fonts.medium, fontSize: 11, color: colors.muted },
  pStatValue: { fontFamily: fonts.displayBold, fontSize: 15, color: colors.ink, marginTop: 3 },
  actions: { flexDirection: "row", gap: 8 },
  action: { flex: 1 },
  actionGlass: { height: 64 },
  actionContent: { flexDirection: "column", gap: 5, paddingVertical: 8 },
  actionText: { fontFamily: fonts.semibold, fontSize: 11, color: colors.ink },
  pickup: { flexDirection: "row", alignItems: "center", gap: 12, marginHorizontal: 16, marginTop: 12, padding: 16, borderRadius: 20, backgroundColor: colors.layer2FillB, borderWidth: 1, borderColor: colors.layer2Border },
  pickupTitle: { fontFamily: fonts.semibold, fontSize: 14, color: colors.ink },
  pickupSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
  pickupOtp: { fontFamily: fonts.displayBold, fontSize: 19, letterSpacing: 2, color: colors.ink },
  passTitle: { fontFamily: fonts.displayBold, fontSize: 22, letterSpacing: -0.2, color: colors.ink, marginHorizontal: 16, marginTop: 22, marginBottom: 4 },
  passHead: { flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 16, marginTop: 22, marginBottom: 4 },
  filterBtn: { flexDirection: "row", alignItems: "center", gap: 6, height: 34, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.layer3Border, backgroundColor: colors.layer3Fill },
  filterBtnOn: { borderColor: colors.layer3ActiveBorder, backgroundColor: colors.layer3ActiveFill },
  filterBtnText: { fontFamily: fonts.semibold, fontSize: 12.5, color: colors.ink },
  activeRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginHorizontal: 16, marginBottom: 10 },
  activeChip: { flexDirection: "row", alignItems: "center", gap: 5, height: 28, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: colors.layer3ActiveBorder, backgroundColor: colors.layer3ActiveFill },
  activeChipText: { fontFamily: fonts.semibold, fontSize: 12, color: colors.goldBright },
  resultText: { flex: 1, minWidth: 120, fontFamily: fonts.medium, fontSize: 12, color: colors.muted },
  clearText: { fontFamily: fonts.semibold, fontSize: 12.5, color: colors.goldBright },
  filterLabel: { fontFamily: fonts.semibold, fontSize: 10.5, letterSpacing: 1.2, textTransform: "uppercase", color: colors.muted, marginTop: 14, marginBottom: 8 },
  filterWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  passbook: { marginHorizontal: 16, backgroundColor: colors.layer2FillB, borderRadius: 22, borderWidth: 1, borderColor: colors.layer2Border, paddingHorizontal: 16 },
  coinGrid: { flexDirection: "row", gap: 8, marginVertical: 16 },
  coin: { flex: 1, alignItems: "center", gap: 8, padding: 12, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  coinCircle: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.brandPrimary, alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: colors.brandDeep },
  coinG: { fontFamily: fonts.black, fontSize: 16, color: colors.onBrandPrimary },
  coinLabel: { fontFamily: fonts.semibold, fontSize: 11, color: colors.muted },
  sellInput: { flexDirection: "row", alignItems: "center", borderWidth: 1.5, borderColor: colors.brandPrimary, borderRadius: radius.md, paddingHorizontal: 16, height: 60, marginVertical: 12 },
  sellField: { flex: 1, fontFamily: fonts.bold, fontSize: 22, color: colors.onSurface, height: 56 },
  sellUnit: { fontFamily: fonts.bold, fontSize: 18, color: colors.muted, marginRight: 12 },
  maxBtn: { backgroundColor: colors.brandTertiary, borderRadius: radius.pill, paddingHorizontal: 12, height: 32, justifyContent: "center" },
  maxText: { fontFamily: fonts.bold, fontSize: 12, color: colors.onBrandTertiary },
  invHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: colors.divider },
  invDate: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, marginTop: 2 },
  invNo: { fontFamily: fonts.bold, fontSize: 16, color: colors.onSurface },
}));
