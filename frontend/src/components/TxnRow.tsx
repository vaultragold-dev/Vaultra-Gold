import { ArrowDownLeft, ArrowUpRight, Gift, Inbox, RefreshCw, Repeat, Send, Store } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { StatusBadge } from "@/src/components/ui";
import { dateTime, grams, inr, TXN_LABEL } from "@/src/format";
import { colors, fonts, themed } from "@/src/theme";

const ICON: Record<string, any> = {
  buy: ArrowDownLeft,
  sell: ArrowUpRight,
  sip: Repeat,
  redemption: Gift,
  counter_sale: Store,
  reversal: RefreshCw,
  gift_sent: Send,
  gift_received: Inbox,
};

export function TxnRow({ t, onPress, dark }: { t: any; onPress?: () => void; dark?: boolean }) {
  const Icon = ICON[t.type] || ArrowDownLeft;
  const credit =
    ["buy", "buy_silver", "sip", "counter_sale", "gift_received"].includes(t.type) || (t.type === "reversal" && ["sell", "redemption"].includes(t.original_type));
  const fg = dark ? colors.adminOnSurface : colors.onSurface;
  return (
    <Pressable testID={`txn-row-${t.id}`} onPress={onPress} style={[styles.row, { borderBottomColor: dark ? colors.adminBorder : colors.divider }]}>
      <View style={[styles.icon, { backgroundColor: dark ? colors.adminGoldTint : colors.layer3Fill, borderWidth: 1, borderColor: dark ? colors.adminBorder : colors.layer3Border }]}>
        <Icon size={17} color={colors.gold} strokeWidth={1.8} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.title, { color: fg }]} numberOfLines={1}>
          {TXN_LABEL[t.type] || t.type}
          {t.item ? ` · ${t.item}` : ""}
          {t.counterparty_name ? ` · ${t.counterparty_name}` : ""}
        </Text>
        <Text style={[styles.sub, { color: dark ? colors.adminMuted : colors.muted }]} numberOfLines={1}>
          {dateTime(t.created_at)} · {t.invoice_no}
        </Text>
        <StatusBadge status={t.status} dark={dark} testID={`txn-status-${t.id}`} />
      </View>
      <View style={{ alignItems: "flex-end", gap: 2 }}>
        <Text style={[styles.grams, { color: credit ? colors.success : fg }]}>
          {credit ? "+" : "−"}
          {grams(t.grams)}
        </Text>
        <Text style={[styles.amt, { color: dark ? colors.adminMuted : colors.muted }]}>{inr(t.type === "redemption" ? t.amount : t.total)}</Text>
      </View>
    </Pressable>
  );
}

const styles = themed(() => ({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  icon: { width: 40, height: 40, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  title: { fontFamily: fonts.semibold, fontSize: 14 },
  sub: { fontFamily: fonts.regular, fontSize: 11 },
  grams: { fontFamily: fonts.displayBold, fontSize: 15.5, letterSpacing: -0.1 },
  amt: { fontFamily: fonts.medium, fontSize: 12 },
}));
