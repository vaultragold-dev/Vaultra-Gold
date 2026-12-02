/**
 * Small, crash-proof wrappers around expo-haptics.
 * Every call is guarded so web (or a device without a vibration motor) never throws.
 */
import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

const native = Platform.OS !== "web";

function safe(fn: () => Promise<unknown> | void) {
  if (!native) return;
  try {
    const r = fn();
    if (r && typeof (r as Promise<unknown>).catch === "function") (r as Promise<unknown>).catch(() => {});
  } catch {
    // ignore: haptics are a nice-to-have
  }
}

/**
 * Key press. Android: the system keyboard-tap effect (crisp on every phone; a "light impact" is too weak to feel
 * on many Android vibration motors). iPhone: the standard light / medium impact.
 */
function keyTap(strong: boolean) {
  const H: any = Haptics;
  if (Platform.OS === "android" && H.performAndroidHapticsAsync && H.AndroidHaptics) {
    return H.performAndroidHapticsAsync(strong ? H.AndroidHaptics.Virtual_Key : H.AndroidHaptics.Keyboard_Tap);
  }
  return Haptics.impactAsync(strong ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light);
}

export const haptic = {
  /** Digit / key press */
  tap: () => safe(() => keyTap(false)),
  /** Delete / backspace */
  del: () => safe(() => keyTap(true)),
  /** Selection change (segmented controls, sliders, steppers) */
  select: () => safe(() => Haptics.selectionAsync()),
  /** PIN accepted / action succeeded */
  success: () => safe(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  /** Wrong PIN / failure */
  error: () => safe(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};
