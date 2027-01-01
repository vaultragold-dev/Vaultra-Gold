import { Bell, BellOff } from "lucide-react-native";
import React, { useCallback, useEffect, useState } from "react";
import { AppState, Switch, Text, View } from "react-native";

import { api } from "@/src/api";
import { Button, Card } from "@/src/components/ui";
import { useToast } from "@/src/components/Toast";
import { enablePush, pushState, type PushState } from "@/src/push";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, themed } from "@/src/theme";

type Prefs = { price_alerts: boolean; offers: boolean };
const ROWS: { key: keyof Prefs; title: string; sub: string }[] = [
  { key: "price_alerts", title: "Price-drop alerts", sub: "When gold or silver gets cheaper" },
  { key: "offers", title: "Offers & store news", sub: "Messages your store sends to all customers" },
];

/**
 * Profile: shows whether this phone can receive notifications, lets the customer turn them on later (after
 * "Don't allow" the system never shows its dialog again, so the button opens the phone's Settings instead), and lets
 * them switch promotional notifications off. Payment, SIP and KYC notifications always arrive.
 * The switches are required by the App Store for promotional pushes. Renders nothing in builds without push.
 */
export function NotificationsCard() {
  const { token } = useApp();
  const toast = useToast();
  const [state, setState] = useState<PushState>("unsupported");
  const [busy, setBusy] = useState(false);
  const [prefs, setPrefs] = useState<Prefs | null>(null);

  const check = useCallback(() => {
    pushState().then(setState).catch(() => {});
  }, []);

  useEffect(() => {
    check();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") check(); // back from the phone's Settings
    });
    return () => sub.remove();
  }, [check]);

  const supported = state !== "unsupported";
  useEffect(() => {
    if (!supported || !token) return setPrefs(null);
    api<Prefs>("/me/notification-prefs").then(setPrefs).catch(() => {});
  }, [supported, token]);

  if (!supported) return null;
  const on = state === "granted";

  const toggle = async (key: keyof Prefs, value: boolean) => {
    if (!prefs) return;
    const before = prefs;
    const next = { ...prefs, [key]: value };
    setPrefs(next); // the switch moves at once; it goes back if saving fails
    try {
      setPrefs(await api<Prefs>("/me/notification-prefs", { method: "PUT", body: next }));
    } catch (e: any) {
      setPrefs(before);
      toast("error", "Could not save", e?.message);
    }
  };

  return (
    <Card testID="notifications-card">
      <View style={styles.row}>
        {on ? <Bell size={20} color={colors.brandSecondary} /> : <BellOff size={20} color={colors.muted} />}
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Notifications</Text>
          <Text style={styles.sub} testID="notifications-state">
            {on ? "On · payments, SIP debits and alerts reach this phone" : "Off · you will miss SIP updates and price-drop alerts"}
          </Text>
        </View>
        {on ? null : (
          <Button
            size="sm"
            title="Turn on"
            loading={busy}
            onPress={async () => {
              setBusy(true);
              setState(await enablePush());
              setBusy(false);
              check();
            }}
            testID="notifications-enable"
          />
        )}
      </View>
      {on && prefs
        ? ROWS.map((r) => (
            <View key={r.key} style={styles.pref}>
              <View style={{ flex: 1 }}>
                <Text style={styles.prefTitle}>{r.title}</Text>
                <Text style={styles.sub}>{r.sub}</Text>
              </View>
              <Switch
                value={prefs[r.key]}
                onValueChange={(v) => toggle(r.key, v)}
                trackColor={{ false: colors.border, true: colors.brandPrimary }}
                thumbColor={colors.surface}
                testID={`notifications-pref-${r.key}`}
              />
            </View>
          ))
        : null}
      {on && prefs ? <Text style={[styles.sub, { marginTop: 10 }]}>Payment, SIP and KYC notifications, and the price alerts you set yourself, are always sent.</Text> : null}
    </Card>
  );
}

const styles = themed(() => ({
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  title: { fontFamily: fonts.semibold, fontSize: 15, color: colors.ink },
  sub: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 17, color: colors.muted, marginTop: 2 },
  pref: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border },
  prefTitle: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
}));
