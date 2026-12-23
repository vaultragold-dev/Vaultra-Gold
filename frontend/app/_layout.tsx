import { useFonts } from "expo-font";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { setPageEdges } from "@/src/webApp"; // first: on the web it prepares the page before the router starts
import { AppOpenPopup } from "@/src/components/AppOpenPopup";
import { EmailPrompt } from "@/src/components/EmailPrompt";
import { BrandSplash } from "@/src/components/BrandSplash";
import { ErrorBoundary } from "@/src/components/error-boundary";
import { useTopColor } from "@/src/components/GlassBackdrop";
import { InstallGuide } from "@/src/components/InstallGuide";
import { ToastProvider } from "@/src/components/Toast";
import { WebReturn } from "@/src/components/WebReturn";
import { LanguageProvider, useLang } from "@/src/i18n";
import { AppProvider, useApp } from "@/src/store/AppContext";
import { AppLockProvider } from "@/src/store/AppLock";
import { BUILTIN_FONTS, ThemeProvider, useTheme } from "@/src/theme";

const qc = new QueryClient();

/** Screens are re-mounted when the theme or language changes, so every style/label updates instantly (no app restart). */
function ThemedStack() {
  const { scheme, brandRev, ready, isLight } = useTheme();
  const { lang } = useLang();
  if (!ready) return null;
  return (
    <>
      <StatusBar style={isLight ? "dark" : "light"} />
      <Stack key={`${scheme}-${lang}-${brandRev}`} screenOptions={{ headerShown: false, contentStyle: { backgroundColor: "transparent" } }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="login" options={{ presentation: "modal" }} />
        <Stack.Screen name="profile" />
        <Stack.Screen name="faq" />
        <Stack.Screen name="referral" />
        <Stack.Screen name="notifications" />
        <Stack.Screen name="product-detail" />
        <Stack.Screen name="wishlist" />
        <Stack.Screen name="cart" />
        <Stack.Screen name="store-locator" />
        <Stack.Screen name="security" />
        <Stack.Screen name="verify-email" />
        <Stack.Screen name="investments" />
        <Stack.Screen name="kyc" options={{ animation: "fade", gestureEnabled: false }} />
        <Stack.Screen name="redeem-pass" />
        <Stack.Screen name="checkout" options={{ presentation: "modal" }} />
        <Stack.Screen name="tools/ring-sizer" options={{ gestureEnabled: false }} />
        <Stack.Screen name="tools/bangle-sizer" options={{ gestureEnabled: false }} />
      </Stack>
    </>
  );
}

function SplashGate() {
  const { ready } = useTheme();
  const { booting } = useApp();
  const top = useTopColor();
  const [left, setLeft] = useState(false);
  // Web app: the status bar has the splash colour (from the server) first, then the app's own
  useEffect(() => { if (left) setPageEdges(top); }, [left, top]);
  return <BrandSplash ready={ready && !booting} onLeave={() => setLeft(true)} />;
}

export default function RootLayout() {
  // Built-in fonts under fixed names; a jeweller's App Studio font style is downloaded later by applyBrandFonts().
  const [loaded, error] = useFonts({
    [BUILTIN_FONTS.regular]: require("../assets/fonts/Inter-400.ttf"),
    [BUILTIN_FONTS.medium]: require("../assets/fonts/Inter-500.ttf"),
    [BUILTIN_FONTS.semibold]: require("../assets/fonts/Inter-600.ttf"),
    [BUILTIN_FONTS.bold]: require("../assets/fonts/Inter-700.ttf"),
    [BUILTIN_FONTS.black]: require("../assets/fonts/Inter-800.ttf"),
    [BUILTIN_FONTS.displayMedium]: require("../assets/fonts/Playfair-500.ttf"),
    [BUILTIN_FONTS.display]: require("../assets/fonts/Playfair-600.ttf"),
    [BUILTIN_FONTS.displayBold]: require("../assets/fonts/Playfair-700.ttf"),
  });

  if (!loaded && !error) return null;

  return (
    <ErrorBoundary>
      <ThemeProvider>
        <LanguageProvider>
          <SafeAreaProvider>
            <KeyboardProvider>
              <QueryClientProvider client={qc}>
                <AppProvider>
                  <ToastProvider>
                    <View style={{ flex: 1 }}>
                      <AppLockProvider>
                        <ThemedStack />
                        <AppOpenPopup />
                        <EmailPrompt />
                        <WebReturn />
                      </AppLockProvider>
                      <InstallGuide />
                      <SplashGate />
                    </View>
                  </ToastProvider>
                </AppProvider>
              </QueryClientProvider>
            </KeyboardProvider>
          </SafeAreaProvider>
        </LanguageProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
