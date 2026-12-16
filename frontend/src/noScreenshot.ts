import { Platform } from "react-native";
import { usePreventScreenCapture } from "expo-screen-capture";

/** Blocks screenshots and screen recording while the calling screen is open (redeem QR, KYC, MPIN).
 *  On Android this also hides the screen in the recent-apps preview. No effect on web. */
export function useNoScreenshot(key: string) {
  if (Platform.OS !== "web") usePreventScreenCapture(key); // Platform never changes at runtime, so the hook order is stable
}
