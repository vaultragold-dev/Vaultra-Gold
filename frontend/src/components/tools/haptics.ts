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

export const haptic = {
  /** Digit / key press */
  tap: () => safe(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  /** Delete / backspace */
  del: () => safe(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)),
  /** Selection change (segmented controls, sliders, steppers) */
  select: () => safe(() => Haptics.selectionAsync()),
  /** PIN accepted / action succeeded */
  success: () => safe(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  /** Wrong PIN / failure */
  error: () => safe(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};
