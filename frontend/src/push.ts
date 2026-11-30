/**
 * Push notifications for branded Android builds whose shop has connected its own Firebase project.
 * The cloud build sets `push: true` in tenant.config.json only when it found the shop's google-services.json,
 * so every other build never touches the notification APIs.
 */
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { api } from "@/src/api";
import { tenantConfig } from "@/src/tenantConfig";

const ENABLED = Platform.OS === "android" && !!tenantConfig.push;
let registered = "";

if (ENABLED) {
  // show the banner even when the app is open
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });
}

/** Asks for permission (once) and tells the backend which phone this customer is on. Safe to call repeatedly. */
export async function registerPush() {
  if (!ENABLED) return;
  try {
    await Notifications.setNotificationChannelAsync("default", { name: "Updates", importance: Notifications.AndroidImportance.HIGH });
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== "granted") status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== "granted") return;
    const t = await Notifications.getDevicePushTokenAsync();
    const token = typeof t?.data === "string" ? t.data : "";
    if (!token || token === registered) return;
    await api("/devices/push-token", { method: "POST", body: { token, platform: "android" } });
    registered = token;
  } catch {
    // notifications are optional: never get in the way of using the app
  }
}

/** On logout, so the next person using this phone does not get this customer's notifications. */
export async function unregisterPush() {
  if (!ENABLED || !registered) return;
  const token = registered;
  registered = "";
  try {
    await api("/devices/push-token/remove", { method: "POST", body: { token, platform: "android" } });
  } catch {}
}
