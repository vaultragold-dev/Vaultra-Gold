/**
 * Single source of white-label configuration for this build.
 *
 * Base app: tenant.config.json has an empty tenantId → customers pick their jeweller.
 * Branded build: CI copies the App Kit's config.json over tenant.config.json → the app is
 * locked to that jeweller, uses its name/theme/layout and sends X-Tenant-ID on every request.
 * app.config.js reads the same file for app name, bundle ID, package, icon and splash.
 */
import raw from "../tenant.config.json";

export type HomeSection = "prices" | "karats" | "sip" | "banners" | "buy" | "categories" | "trending" | "promos";

export type TenantTheme = {
  preset?: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  backgroundColor?: string;
  textColor?: string;
  adaptiveIconBackground?: string;
  splashBackground?: string;
  font: string;
  cardRadius?: number;
  /** jeweller's own background colour (only when changed from the preset); its tone is used for the velvet backdrop */
  backdropColor?: string;
  /** App Studio font style: body text + display (prices/headings) families */
  fontFamilies?: { body: string; display: string };
  /** font name (e.g. "Poppins-400") -> https URL of the .ttf; empty for the built-in classic style */
  fontFiles?: Record<string, string>;
  /** App Studio text size for this shop: 1 = normal (0.85 - 1.25) */
  fontScale?: number;
  /** velvet themes: the shop's own button / accent colour (empty = champagne gold) */
  buttonColor?: string;
  /** "glass" = light / slate premium glass presets; "velvet" (or missing) = the royal velvet look */
  style?: "glass" | "velvet" | string;
  /** only for style = glass: background gradient [top, mid, bottom] per mode + accent (buttons/active icons) + soft (lighter accent) */
  glass?: { light: string[]; dark: string[]; accent: string; soft: string };
  /** scheme used when the customer never picked light/dark ("light" for glass) */
  defaultScheme?: "light" | "dark";
};

export type TenantConfig = {
  tenantId: string;
  appName: string;
  slug?: string;
  bundleId: string;
  packageName: string;
  version?: string;
  apiBaseUrl?: string;
  theme: TenantTheme | null;
  homeLayout: HomeSection[] | null;
  assets: { logoUrl: string; splashUrl: string };
  support?: { phone: string; email: string };
  /** set by the cloud build when the shop's google-services.json was added (Android push notifications) */
  push?: boolean;
  /** set by the cloud build when the shop has connected its Apple key (iPhone push notifications) */
  pushIos?: boolean;
  /** web app only: put in by the server that serves it (store links for the "get the app" card) */
  web?: { appStoreUrl?: string; playStoreUrl?: string };
  storeInfo?: { name: string; address: string; city: string; state: string; pincode: string; phone: string; lat?: number | null; lng?: number | null; hours?: string };
};

/**
 * Web app: one browser build serves every shop. The server knows the shop from the address and writes the shop's
 * config into the page, so the web app starts locked to that shop exactly like its phone app.
 */
function servedConfig(): TenantConfig | null {
  try {
    const c = typeof document === "undefined" ? null : JSON.parse(document.getElementById("vdg-tenant")?.textContent || "null");
    return c?.tenantId ? (c as TenantConfig) : null;
  } catch {
    return null;
  }
}

export const tenantConfig = servedConfig() || (raw as TenantConfig);

/** Jeweller this build is locked to ("" in the base app). */
export const LOCKED_TENANT_ID = tenantConfig.tenantId || "";

export const DEFAULT_HOME_LAYOUT: HomeSection[] = ["prices", "banners", "trending", "karats", "sip", "buy", "categories", "promos"];

export const homeLayout: HomeSection[] = tenantConfig.homeLayout?.length ? tenantConfig.homeLayout : DEFAULT_HOME_LAYOUT;
