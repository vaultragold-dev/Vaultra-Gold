/**
 * Push notifications for branded builds.
 *   Android: the shop connected its own Firebase project. The cloud build sets `push: true` in tenant.config.json only
 *            when it found the shop's google-services.json. The phone's token is an FCM token.
 *   iPhone:  the shop connected its own Apple key (APNs). The cloud build sets `pushIos: true`. The phone's token is the
 *            APNs device token, which the backend sends to Apple directly (no Firebase on iOS).
 * Every other build never touches the notification APIs.
 *
 * Flow (the same order the big consumer apps use):
 *   1. initPush()      first launch, before login: ask "Allow notifications?" once (Android: after creating the channel).
 *   2. registerPush()  after login: send this phone's token to the backend (also when the token changes, or when the
 *                      customer later allows notifications in the phone's Settings and comes back to the app).
 *   3. a tap on a notification opens the matching screen.
 */
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { Linking, Platform } from "react-native";

import { api } from "@/src/api";
import { tenantConfig } from "@/src/tenantConfig";

const IOS = Platform.OS === "ios";
const ENABLED = (Platform.OS === "android" && !!tenantConfig.push) || (IOS && !!tenantConfig.pushIos);
const PLATFORM = IOS ? "ios" : "android";
let registered = "";
let loggedIn = false;
let started = false;

export type PushState = "unsupported" | "granted" | "denied" | "undetermined";

/** False in builds made before the shop connected push for this platform: the app then never asks. */
export const pushSupported = ENABLED;

if (ENABLED) {
  // show the banner even when the app is open
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });
}

/** Android shows the permission dialog only after a channel exists, so the channel always comes first. iOS has no channels. */
async function ensureChannel() {
  if (IOS) return;
  await Notifications.setNotificationChannelAsync("default", { name: "Updates", importance: Notifications.AndroidImportance.HIGH });
}

type Perm = Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>;
/** iOS also counts "provisional" (quiet delivery) as allowed. */
const allowed = (p: Perm) => p.status === "granted" || p.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
const ask = () => Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } });

async function sendToken(token: string) {
  if (!loggedIn || !token || token === registered) return;
  await api("/devices/push-token", { method: "POST", body: { token, platform: PLATFORM } });
  registered = token;
}

/** Where a tapped notification takes the customer. `type` is the notification type set by the backend. */
function openFor(data: Record<string, unknown> | undefined | null) {
  const type = String(data?.type || "");
  try {
    if (type === "price_dip" || type === "price_rise") router.navigate("/");
    else if (type === "sip" || type === "scheme") router.navigate("/sip");
    else router.navigate("/notifications");
  } catch {
    // navigation is not ready yet (cold start): the app simply opens on Home
  }
}

export async function pushState(): Promise<PushState> {
  if (!ENABLED) return "unsupported";
  try {
    const p = await Notifications.getPermissionsAsync();
    if (allowed(p)) return "granted";
    return p.canAskAgain === false ? "denied" : "undetermined";
  } catch {
    return "unsupported";
  }
}

/**
 * Call once when the app has finished starting (before login is fine): asks for the notification permission the first
 * time, and starts listening for token changes and notification taps. Safe to call repeatedly.
 */
export async function initPush() {
  if (!ENABLED || started) return;
  started = true;
  try {
    await ensureChannel();
    const p = await Notifications.getPermissionsAsync();
    if (!allowed(p) && p.canAskAgain !== false) await ask();
    // FCM / Apple replace a phone's token now and then: keep the backend's copy current
    Notifications.addPushTokenListener((t) => {
      const token = typeof t?.data === "string" ? t.data : "";
      sendToken(token).catch(() => {});
    });
    Notifications.addNotificationResponseReceivedListener((r) => openFor(r?.notification?.request?.content?.data as any));
    await registerPush();
  } catch {
    // notifications are optional: never get in the way of using the app
  }
}

/** Tells the backend which phone this customer is on (needs login + permission). Safe to call repeatedly. */
export async function registerPush(isLoggedIn?: boolean) {
  if (typeof isLoggedIn === "boolean") loggedIn = isLoggedIn;
  if (!ENABLED || !loggedIn) return;
  try {
    await ensureChannel();
    if (!allowed(await Notifications.getPermissionsAsync())) return;
    const t = await Notifications.getDevicePushTokenAsync();
    await sendToken(typeof t?.data === "string" ? t.data : "");
  } catch {
    // notifications are optional: never get in the way of using the app
  }
}

/**
 * "Turn on notifications" in Profile: shows the system dialog when Android still allows it, otherwise opens the app's
 * page in the phone's Settings (after "Don't allow" neither Android nor iOS shows the dialog again).
 */
export async function enablePush(): Promise<PushState> {
  if (!ENABLED) return "unsupported";
  try {
    await ensureChannel();
    let p = await Notifications.getPermissionsAsync();
    if (!allowed(p) && p.canAskAgain !== false) p = await ask();
    if (!allowed(p)) {
      await Linking.openSettings();
      return "denied";
    }
    await registerPush();
    return "granted";
  } catch {
    return "denied";
  }
}

/** On logout, so the next person using this phone does not get this customer's notifications. */
export async function unregisterPush() {
  loggedIn = false;
  if (!ENABLED || !registered) return;
  const token = registered;
  registered = "";
  try {
    await api("/devices/push-token/remove", { method: "POST", body: { token, platform: PLATFORM } });
  } catch {}
}
