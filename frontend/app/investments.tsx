/**
 * My investments, month by month: how much the customer paid in each month (Indian time), split into SIP
 * instalments, one-time purchases and gold-scheme instalments. Tap a month to see every payment of that month.
 * The server does the grouping (GET /me/investments/monthly) so the totals always match the passbook and invoices.
 */
import { useFocusEffect, useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { CalendarRange, ChevronDown, FileText, Repeat, ShoppingBag, Sparkles } from "lucide-react-native";
import React, { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { api, API_BASE } from "@/src/api";
import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { ScreenHeader } from "@/src/components/Header";
import { Button, Card, Chip, ChipRow } from "@/src/components/ui";
import { dateTime, grams, inr } from "@/src/format";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, themed } from "@/src/theme";

type Month = {
  month: string; label: string; count: number; total: number; sip: number; one_time: number; scheme: number;
  gold_grams: number; silver_grams: number;
};
type Summary = { total: number; sip: number; one_time: number; scheme: number; this_month: number; count: number; gold_grams: number; silver_grams: number };
type Monthly = { months: Month[]; current_month: string; summary: Summary };
type Item = {
  id: string; kind: "sip" | "one_time" | "scheme"; title: string; metal: string; grams: number; rate: number; total: number;
  invoice_no: string; invoice_url: string; created_at: string;
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const fullMonth = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
/** The six months ending at `last` (YYYY-MM), oldest first, including months with nothing invested. */
function lastSix(last: string) {
  let y = Number(last.slice(0, 4)), m = Number(last.slice(5, 7));
  const out: string[] = [];
  for (let i = 0; i < 6; i++) {
    out.unshift(`${y}-${String(m).padStart(2, "0")}`);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}
const shortInr = (n: number) => (n >= 10000000 ? `₹${(n / 10000000).toFixed(1)}Cr` : n >= 100000 ? `₹${(n / 100000).toFixed(1)}L` : n >= 1000 ? `₹${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `₹${Math.round(n)}`);
const metalsLine = (g: number, s: number) => [g > 0 ? `${grams(g)} gold` : "", s > 0 ? `${grams(s)} silver` : ""].filter(Boolean).join("  ·  ");

export default function Investments() {
  const { token } = useApp();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<Monthly | null>(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [year, setYear] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const [items, setItems] = useState<Record<string, Item[] | "error">>({});

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setData(await api<Monthly>("/me/investments/monthly"));
      setItems({}); // totals may have changed: reload a month's entries the next time it is opened
      setError("");
    } catch (e: any) {
      setError(e?.message || "Could not load your investments");
    }
  }, [token]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const toggle = async (ym: string) => {
    if (open === ym) return setOpen(null);
    setOpen(ym);
    if (items[ym] && items[ym] !== "error") return;
    try {
      const r = await api<{ items: Item[] }>(`/me/investments/month/${ym}`);
      setItems((cur) => ({ ...cur, [ym]: r.items }));
    } catch {
      setItems((cur) => ({ ...cur, [ym]: "error" }));
    }
  };

  const years = useMemo(() => Array.from(new Set((data?.months || []).map((m) => m.month.slice(0, 4)))), [data]);
  const shown = useMemo(() => (data?.months || []).filter((m) => year === "all" || m.month.startsWith(year)), [data, year]);
  const chart = useMemo(() => {
    if (!data) return [];
    const by = Object.fromEntries(data.months.map((m) => [m.month, m.total]));
    return lastSix(data.current_month).map((ym) => ({ ym, total: by[ym] || 0 }));
  }, [data]);
  const top = Math.max(1, ...chart.map((c) => c.total));
  const s = data?.summary;

  return (
    <View style={styles.root} testID="investments-screen">
      <GlassBackdrop />
      <ScreenHeader title="My investments" subtitle="Month by month" showBack />
      {!token ? (
        <View style={styles.center}>
          <CalendarRange size={34} color={colors.mutedLight} />
          <Text style={styles.emptyTitle}>See your investments month by month</Text>
          <Text style={styles.emptySub}>Sign in to see how much you invested in every month.</Text>
          <Button title="Sign In with Phone" onPress={() => router.push("/login")} style={{ alignSelf: "stretch", marginTop: 8 }} testID="investments-signin" />
        </View>
      ) : !data ? (
        <View style={styles.center}>
          {error ? (
            <>
              <Text style={styles.emptyTitle}>Could not load</Text>
              <Text style={styles.emptySub}>{error}</Text>
              <Button title="Try again" variant="outline" onPress={load} style={{ marginTop: 8 }} testID="investments-retry" />
            </>
          ) : <ActivityIndicator color={colors.goldBright} />}
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 14 }}
          refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.goldBright} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        >
          <Card testID="investments-summary">
            <Text style={styles.label}>TOTAL INVESTED</Text>
            <Text style={styles.big} numberOfLines={1} adjustsFontSizeToFit testID="investments-total">{inr(s!.total, 0)}</Text>
            <Text style={styles.sub}>{s!.count ? `${s!.count} payment${s!.count === 1 ? "" : "s"}${metalsLine(s!.gold_grams, s!.silver_grams) ? "  ·  " + metalsLine(s!.gold_grams, s!.silver_grams) : ""}` : "Nothing invested yet"}</Text>
            <View style={styles.split}>
              <Split label="This month" value={inr(s!.this_month, 0)} highlight />
              <Split label="SIP" value={inr(s!.sip, 0)} />
              <Split label="One-time" value={inr(s!.one_time, 0)} />
              {s!.scheme > 0 ? <Split label="Schemes" value={inr(s!.scheme, 0)} /> : null}
            </View>
          </Card>

          {s!.count > 0 ? (
            <Card testID="investments-chart">
              <Text style={styles.label}>LAST 6 MONTHS</Text>
              <View style={styles.bars}>
                {chart.map((c) => (
                  <Pressable key={c.ym} style={styles.barCol} onPress={() => { if (c.total > 0) { setYear("all"); toggle(c.ym); } }} accessibilityLabel={`${fullMonth(c.ym)}: ${inr(c.total, 0)}`} testID={`investments-bar-${c.ym}`}>
                    <Text style={styles.barValue} numberOfLines={1}>{c.total > 0 ? shortInr(c.total) : ""}</Text>
                    <View style={styles.barTrack}>
                      <View style={[styles.barFill, { height: `${Math.max(c.total > 0 ? 6 : 0, (c.total / top) * 100)}%` }, c.ym === data.current_month && { backgroundColor: colors.goldBright }]} />
                    </View>
                    <Text style={[styles.barLabel, c.ym === data.current_month && { color: colors.goldBright }]}>{MONTHS[Number(c.ym.slice(5, 7)) - 1].slice(0, 3)}</Text>
                  </Pressable>
                ))}
              </View>
            </Card>
          ) : null}

          {years.length > 1 ? (
            <ChipRow>
              {["all", ...years].map((y) => <Chip key={y} label={y === "all" ? "All" : y} selected={year === y} onPress={() => setYear(y)} testID={`investments-year-${y}`} />)}
            </ChipRow>
          ) : null}

          {shown.length === 0 ? (
            <View style={[styles.center, { paddingVertical: 36 }]} testID="investments-empty">
              <CalendarRange size={30} color={colors.mutedLight} />
              <Text style={styles.emptyTitle}>No investments yet</Text>
              <Text style={styles.emptySub}>Buy gold or start a SIP and each month will appear here.</Text>
              <Button title="Buy gold" onPress={() => router.push("/")} style={{ marginTop: 8 }} testID="investments-buy" />
            </View>
          ) : shown.map((m) => {
            const isOpen = open === m.month;
            const list = items[m.month];
            return (
              <Card key={m.month} style={{ padding: 0 }} testID={`investments-month-${m.month}`}>
                <Pressable onPress={() => toggle(m.month)} style={styles.monthHead} accessibilityRole="button" accessibilityLabel={`${fullMonth(m.month)}, ${inr(m.total, 0)}`}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.monthTitle} numberOfLines={1}>{fullMonth(m.month)}</Text>
                    <Text style={styles.sub}>{`${m.month === data.current_month ? "This month  ·  " : ""}${m.count} payment${m.count === 1 ? "" : "s"}${metalsLine(m.gold_grams, m.silver_grams) ? "  ·  " + metalsLine(m.gold_grams, m.silver_grams) : ""}`}</Text>
                  </View>
                  <Text style={styles.monthTotal}>{inr(m.total, 0)}</Text>
                  <ChevronDown size={18} color={colors.muted} style={{ transform: [{ rotate: isOpen ? "180deg" : "0deg" }] }} />
                </Pressable>
                <View style={styles.tags}>
                  {m.sip > 0 ? <Tag text={`SIP ${inr(m.sip, 0)}`} /> : null}
                  {m.one_time > 0 ? <Tag text={`One-time ${inr(m.one_time, 0)}`} /> : null}
                  {m.scheme > 0 ? <Tag text={`Scheme ${inr(m.scheme, 0)}`} /> : null}
                </View>
                {isOpen ? (
                  <Animated.View entering={FadeIn.duration(180)} style={styles.items}>
                    {!list ? <ActivityIndicator color={colors.goldBright} style={{ marginVertical: 14 }} />
                      : list === "error" ? <Text style={[styles.sub, { paddingVertical: 12 }]}>Could not load this month. Pull down to refresh.</Text>
                      : list.map((it) => {
                        const Icon = it.kind === "sip" ? Repeat : it.kind === "scheme" ? Sparkles : ShoppingBag;
                        return (
                          <View key={`${it.kind}-${it.id}`} style={styles.item} testID={`investments-item-${it.id}`}>
                            <View style={styles.itemIcon}><Icon size={16} color={colors.gold} strokeWidth={1.8} /></View>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.itemTitle} numberOfLines={1}>{it.title}</Text>
                              <Text style={styles.itemSub}>{dateTime(it.created_at)}{it.grams > 0 ? `  ·  ${grams(it.grams)} ${it.metal}` : ""}</Text>
                            </View>
                            <View style={{ alignItems: "flex-end" }}>
                              <Text style={styles.itemAmount}>{inr(it.total, 0)}</Text>
                              {it.invoice_url ? (
                                <Pressable hitSlop={8} onPress={() => WebBrowser.openBrowserAsync(API_BASE.replace(/\/api$/, "") + it.invoice_url).catch(() => {})} style={styles.invoice} testID={`investments-invoice-${it.id}`}>
                                  <FileText size={12} color={colors.goldBright} />
                                  <Text style={styles.invoiceText}>Invoice</Text>
                                </Pressable>
                              ) : null}
                            </View>
                          </View>
                        );
                      })}
                  </Animated.View>
                ) : null}
              </Card>
            );
          })}
          {s!.count > 0 ? <Text style={styles.foot}>Amounts are what you paid, including GST. Months follow Indian time.</Text> : null}
        </ScrollView>
      )}
    </View>
  );
}

function Split({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <View style={styles.splitCol}>
      <Text style={styles.splitLabel}>{label}</Text>
      <Text style={[styles.splitValue, highlight && { color: colors.goldBright }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
    </View>
  );
}

function Tag({ text }: { text: string }) {
  return <View style={styles.tag}><Text style={styles.tagText}>{text}</Text></View>;
}

const styles = themed(() => ({
  root: { flex: 1, backgroundColor: "transparent" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 6 },
  emptyTitle: { fontFamily: fonts.bold, fontSize: 17, color: colors.onSurface, textAlign: "center", marginTop: 8 },
  emptySub: { fontFamily: fonts.regular, fontSize: 13.5, lineHeight: 19, color: colors.muted, textAlign: "center" },
  label: { fontFamily: fonts.bold, fontSize: 11, letterSpacing: 1.2, color: colors.muted },
  big: { fontFamily: fonts.black, fontSize: 34, letterSpacing: -0.8, color: colors.onSurface, marginTop: 4 },
  sub: { fontFamily: fonts.regular, fontSize: 12.5, color: colors.muted, marginTop: 2 },
  split: { flexDirection: "row", marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.divider, gap: 8 },
  splitCol: { flex: 1 },
  splitLabel: { fontFamily: fonts.medium, fontSize: 11, color: colors.muted },
  splitValue: { fontFamily: fonts.bold, fontSize: 15, color: colors.onSurface, marginTop: 2 },
  bars: { flexDirection: "row", alignItems: "flex-end", gap: 8, marginTop: 12 },
  barCol: { flex: 1, alignItems: "center" },
  barValue: { fontFamily: fonts.semibold, fontSize: 10.5, color: colors.onSurfaceTertiary, height: 16 },
  barTrack: { height: 96, width: "100%", justifyContent: "flex-end", borderRadius: 8, backgroundColor: colors.surfaceTertiary, overflow: "hidden" },
  barFill: { width: "100%", backgroundColor: colors.gold, borderRadius: 8 },
  barLabel: { fontFamily: fonts.medium, fontSize: 11, color: colors.muted, marginTop: 6 },
  monthHead: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingTop: 14 },
  monthTitle: { fontFamily: fonts.bold, fontSize: 15.5, color: colors.onSurface },
  monthTotal: { fontFamily: fonts.black, fontSize: 17, color: colors.onSurface },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 14 },
  tag: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: colors.surfaceTertiary, borderWidth: 1, borderColor: colors.divider },
  tagText: { fontFamily: fonts.semibold, fontSize: 11.5, color: colors.onSurfaceTertiary },
  items: { borderTopWidth: 1, borderTopColor: colors.divider, paddingHorizontal: 16, paddingVertical: 4 },
  item: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10 },
  itemIcon: { width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceTertiary },
  itemTitle: { fontFamily: fonts.semibold, fontSize: 13.5, color: colors.onSurface },
  itemSub: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.muted, marginTop: 1 },
  itemAmount: { fontFamily: fonts.bold, fontSize: 14, color: colors.onSurface },
  invoice: { flexDirection: "row", alignItems: "center", gap: 3, marginTop: 3 },
  invoiceText: { fontFamily: fonts.semibold, fontSize: 11, color: colors.goldBright },
  foot: { fontFamily: fonts.regular, fontSize: 11.5, color: colors.mutedLight, textAlign: "center", marginTop: 4 },
}));
