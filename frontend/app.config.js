// Expo dynamic config.
//  * Always: store-compliance hardening (Face ID usage string, export-compliance flag, unique build numbers,
//    cleartext HTTP only when the backend URL itself is plain http — i.e. local/test builds).
//  * Branded build: applies the white-label tenant.config.json (from the App Kit) on top of app.json.
//    With an empty tenantId (base app, never published) only the hardening is applied.
const fs = require("fs");
const path = require("path");
const { withAndroidStyles } = require("expo/config-plugins");

/**
 * Disable Android OS / OEM Force-Dark (Xiaomi HyperOS/MIUI, ColorOS, OneUI) so Light Glass
 * palettes are never auto-inverted into dark brown + white text when the phone is in System Dark Mode.
 * Our own in-app Dark Mode (Slate Glass / Velvet) is controlled inside React Native (`ThemeProvider`).
 */
function withNoForceDark(cfg) {
  const normalized = {
    ...cfg,
    userInterfaceStyle: "light",
    android: { ...(cfg.android || {}), userInterfaceStyle: "light" },
  };
  return withAndroidStyles(normalized, (c) => {
    const res = c.modResults.resources || (c.modResults.resources = {});
    res.$ = { "xmlns:tools": "http://schemas.android.com/tools", ...(res.$ || {}) };
    const styles = res.style || (res.style = []);
    let appTheme = styles.find((s) => s.$?.name === "AppTheme");
    if (!appTheme) {
      appTheme = { $: { name: "AppTheme", parent: "Theme.AppCompat.Light.NoActionBar" }, item: [] };
      styles.push(appTheme);
    } else {
      appTheme.$.parent = "Theme.AppCompat.Light.NoActionBar";
      appTheme.item = appTheme.item || [];
    }
    appTheme.item = appTheme.item.filter((it) => it.$?.name !== "android:forceDarkAllowed");
    appTheme.item.push({ $: { name: "android:forceDarkAllowed", "tools:targetApi": "29" }, _: "false" });
    return c;
  });
}

module.exports = ({ config }) => {
  let t = {};
  try {
    t = JSON.parse(fs.readFileSync(path.join(__dirname, "tenant.config.json"), "utf8")) || {};
  } catch {
    t = {};
  }
  const branded = !!t.tenantId;
  const appName = (branded && t.appName) || config.name;

  // Backend the app talks to. Store builds are always https (the backend refuses to start a cloud build otherwise);
  // plain http is only reachable for local dev builds, and only then do we allow cleartext traffic / ATS exceptions.
  const apiBase = String(process.env.EXPO_PUBLIC_BACKEND_URL || t.apiBaseUrl || "").trim();
  const plainHttp = /^http:\/\//i.test(apiBase);

  // Android versionCode / iOS CFBundleVersion: App Studio increments this on every cloud build (APP_VERSION_CODE in CI,
  // versionCode in tenant.config.json). Both stores reject an upload that repeats a previous number.
  const envCode = parseInt(process.env.APP_VERSION_CODE || "", 10);
  const versionCode = Math.max(1, (Number.isFinite(envCode) && envCode) || parseInt(t.versionCode, 10) || config.android?.versionCode || 1);
  const buildNumber = String((Number.isFinite(envCode) && envCode) || t.buildNumber || t.versionCode || config.ios?.buildNumber || versionCode);

  const infoPlist = {
    ...(config.ios?.infoPlist || {}),
    // expo-local-authentication (App Lock) — App Store rejects a Face ID prompt without this string
    NSFaceIDUsageDescription: `${appName} uses Face ID to unlock your gold vault`,
    // Only standard HTTPS/TLS is used — skips the export-compliance question on every upload
    ITSAppUsesNonExemptEncryption: false,
    ...(plainHttp ? { NSAppTransportSecurity: { NSAllowsArbitraryLoads: true } } : {}),
  };

  const common = {
    ...config,
    ios: { ...config.ios, buildNumber, infoPlist },
    android: { ...config.android, versionCode, usesCleartextTraffic: plainHttp, userInterfaceStyle: "light" },
  };
  if (!branded) return withNoForceDark(common);

  const asset = (file, fallback) => (fs.existsSync(path.join(__dirname, "tenant-assets", file)) ? `./tenant-assets/${file}` : fallback);
  const bg = (t.theme && t.theme.accentColor) || "#000000";
  const iconBg = (t.theme && (t.theme.adaptiveIconBackground || t.theme.primaryColor)) || bg;
  const splashBg = (t.theme && (t.theme.splashBackground || t.theme.accentColor)) || bg;
  // Every branded app shows ONE clean splash in BrandSplash.tsx (full-screen custom poster if uploaded, or
  // crisp brand logo fallback). Using a transparent native splash icon with the exact splashBg colour prevents
  // Android 12+ / iOS from flashing a small native logo splash before the app's own splash.
  const blankSplash = "./assets/images/splash-blank.png";

  // Push notifications: the cloud build drops the shop's google-services.json into tenant-assets (and sets push: true)
  // only when the shop has connected its own Firebase project. Without it the app is built exactly as before.
  // The Android build job sets VAULTRA_PUSH_ANDROID=1.
  const push = process.env.VAULTRA_PUSH_ANDROID === "1" && !!t.push && fs.existsSync(path.join(__dirname, "tenant-assets", "google-services.json"));
  // iPhone push goes straight to Apple with the shop's own APNs key (no Firebase file). The cloud build sets pushIos: true
  // only when the shop has connected that key, and the iOS build job sets VAULTRA_PUSH_IOS=1. The expo-notifications plugin
  // then adds the aps-environment entitlement; Xcode's automatic signing enables Push Notifications on the App ID and
  // the App Store export signs it for Apple's production push service.
  const pushIos = process.env.VAULTRA_PUSH_IOS === "1" && !!t.pushIos;

  const plugins = (common.plugins || []).map((p) => {
    if (Array.isArray(p) && p[0] === "expo-splash-screen") {
      return [
        "expo-splash-screen",
        {
          ...p[1],
          image: blankSplash,
          backgroundColor: splashBg,
          resizeMode: "contain",
          imageWidth: 240,
        },
      ];
    }
    if (Array.isArray(p) && p[0] === "expo-local-authentication") {
      return ["expo-local-authentication", { ...p[1], faceIDPermission: infoPlist.NSFaceIDUsageDescription }];
    }
    return p;
  });

  return withNoForceDark({
    ...common,
    name: appName,
    slug: t.slug || common.slug,
    scheme: (t.slug || "").replace(/[^a-z0-9]/g, "") || common.scheme,
    version: t.version || common.version,
    icon: asset("icon.png", common.icon),
    ios: {
      ...common.ios,
      bundleIdentifier: t.bundleId || common.ios?.bundleIdentifier,
    },
    android: {
      ...common.android,
      package: t.packageName || t.bundleId || common.android?.package,
      ...(push ? { googleServicesFile: "./tenant-assets/google-services.json" } : {}),
      adaptiveIcon: {
        ...common.android?.adaptiveIcon,
        foregroundImage: asset("adaptive-icon.png", common.android?.adaptiveIcon?.foregroundImage),
        backgroundColor: iconBg,
      },
    },
    // Android paints the status-bar notification icon in one colour, so it must be a white shape on transparent:
    // the cloud build makes notification-icon.png from the shop's logo (white_label.make_notification_icon).
    plugins: push || pushIos
      ? [...plugins, ["expo-notifications", { icon: asset("notification-icon.png", "./assets/images/notification-icon.png"), color: (t.theme && t.theme.primaryColor) || "#D4AF37" }]]
      : plugins,
    extra: { ...common.extra, tenant: { tenantId: t.tenantId, appName: t.appName, versionCode, push, pushIos } },
  });
};
