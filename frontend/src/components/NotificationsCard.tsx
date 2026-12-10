import { Bell, BellOff } from "lucide-react-native";
import React, { useCallback, useEffect, useState } from "react";
import { AppState, Text, View } from "react-native";

import { Button, Card } from "@/src/components/ui";
import { enablePush, pushState, type PushState } from "@/src/push";
import { colors, fonts, themed } from "@/src/theme";

/**
 * Profile: shows whether this phone can receive notifications and lets the customer turn them on later
 * (after "Don't allow" Android never shows its dialog again, so the button opens the phone's Settings instead).
 * Renders nothing in builds without push.
 */
export function NotificationsCard() {
  const [state, setState] = useState<PushState>("unsupported");
  const [busy, setBusy] = useState(false);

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

  if (state === "unsupported") return null;
  const on = state === "granted";

  return (
    <Card testID="notifications-card">
      <View style={styles.row}>
        {on ? <Bell size={20} color={colors.brandSecondary} /> : <BellOff size={20} color={colors.muted} />}
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Notifications</Text>
          <Text style={styles.sub} testID="notifications-state">
            {on ? "On · price-drop alerts, SIP debits and offers reach this phone" : "Off · you will miss price-drop alerts and SIP updates"}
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
    </Card>
  );
}

const styles = themed(() => ({
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  title: { fontFamily: fonts.semibold, fontSize: 15, color: colors.ink },
  sub: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 17, color: colors.muted, marginTop: 2 },
}));
