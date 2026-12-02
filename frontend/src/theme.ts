// Design tokens for Vaultra DigiGold — 3-Layer Transparent iOS Spatial Glass (3% / 6% / 4% / 13%)
// + Left Liquid Glass Menu (8% drawer / 32% grouped cards) + Top Notification Frosted Pill (47%)
// Auto-adapts (both at build time AND live at runtime) to every white-label jeweller's chosen colours.
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Font from "expo-font";
import * as SystemUI from "expo-system-ui";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Platform, StyleSheet, type ImageStyle, type TextStyle, type ViewStyle } from "react-native";

import { tenantConfig, type TenantTheme } from "./tenantConfig";

export type ColorScheme = "light" | "dark";

const BASE_LIGHT = {
  // Translucent Layer 2 glass surface + crisp pure-white text/icons over dark-satin theme-tinted iOS backdrop
  surface: "rgba(255,255,255,0.09)",
  onSurface: "#FFFFFF",
  surfaceSecondary: "#2A2520",
  onSurfaceSecondary: "#FFFFFF",
  surfaceTertiary: "rgba(255,255,255,0.08)",
  onSurfaceTertiary: "rgba(255,255,255,0.82)",
  surfaceInverse: "rgba(255,255,255,0.15)",
  onSurfaceInverse: "#FFFFFF",
  sheetSurface: "#26221D",
  muted: "rgba(255,255,255,0.72)",
  mutedLight: "rgba(255,255,255,0.54)",
  brand: "#D4AF37",
  onBrand: "#FFFFFF",
  brandPrimary: "#D4AF37",
  onBrandPrimary: "#FFFFFF",
  brandSecondary: "#E8C868",
  onBrandSecondary: "#FFFFFF",
  brandTertiary: "rgba(255,255,255,0.09)",
  onBrandTertiary: "#FFFFFF",
  brandDeep: "#F3E3B3",
  success: "#6EE7B7",
  onSuccess: "#FFFFFF",
  successTint: "rgba(110,231,183,0.16)",
  warning: "#FCD34D",
  onWarning: "#FFFFFF",
  warningTint: "rgba(252,211,77,0.16)",
  error: "#FDA4AF",
  onError: "#FFFFFF",
  errorTint: "rgba(253,164,175,0.16)",
  info: "#93C5FD",
  onInfo: "#FFFFFF",
  border: "rgba(255,255,255,0.22)",
  borderStrong: "rgba(255,255,255,0.36)",
  divider: "rgba(255,255,255,0.14)",
  scrim: "rgba(0,0,0,0.46)",
  overlayLight: "rgba(255,255,255,0.12)",
  adminSurface: "#0F172A",
  adminOnSurface: "#F8FAFC",
  adminSurfaceSecondary: "#1E293B",
  adminOnSurfaceSecondary: "#F1F5F9",
  adminSurfaceTertiary: "#111827",
  adminOnSurfaceTertiary: "#CBD5E1",
  adminMuted: "#94A3B8",
  adminBorder: "#334155",
  adminGoldTint: "rgba(212,175,55,0.14)",
  adminSuccessTint: "rgba(22,163,74,0.16)",
  adminErrorTint: "rgba(220,38,38,0.16)",
  adminWarningTint: "rgba(245,158,11,0.16)",
  giftDiwali: "#7C2D12",
  giftDiwaliAccent: "#FDBA74",
  giftBirthday: "#831843",
  giftBirthdayAccent: "#F9A8D4",
  giftWedding: "#4C0519",
  giftWeddingAccent: "#FDA4AF",
  giftThanks: "#14532D",
  giftThanksAccent: "#86EFAC",
  giftCongrats: "#111827",
  giftCongratsAccent: "#D4AF37",
  inkSoft: "#FFFFFF",
  goldSheen: "#F3E3A6",
  goldHairline: "rgba(255,255,255,0.20)",
  silverTone: "#E5E7EB",

  // ── 3-Layer Ultra-Clear Transparent Glass Tokens ──
  // Layer 1 · Outer Spatial Glass Panel (3%)
  layer1FillA: "rgba(255,255,255,0.05)",
  layer1FillB: "rgba(255,255,255,0.03)",
  layer1Border: "rgba(255,255,255,0.28)",
  layer1RimStart: "rgba(255,255,255,0.34)",
  layer1RimMid: "rgba(255,255,255,0.16)",
  layer1RimEnd: "rgba(255,255,255,0.26)",

  // Layer 2 · Inner Cards (6%)
  layer2FillA: "rgba(255,255,255,0.08)",
  layer2FillB: "rgba(255,255,255,0.06)",
  layer2Border: "rgba(255,255,255,0.24)",
  layer2RimStart: "rgba(255,255,255,0.30)",
  layer2RimMid: "rgba(255,255,255,0.14)",
  layer2RimEnd: "rgba(255,255,255,0.22)",

  // Layer 2 Deep · Recessed Metric Cards (Gold / Silver / Vault / Input)
  layer2DeepFill: "rgba(0,0,0,0.18)",
  layer2DeepBorder: "rgba(255,255,255,0.18)",

  // Layer 3 · Transparent White-Icon Squircle Tiles (4%) & Active Pills (13%)
  layer3Fill: "rgba(255,255,255,0.04)",
  layer3Border: "rgba(255,255,255,0.30)",
  layer3ActiveFill: "rgba(255,255,255,0.13)",
  layer3ActiveBorder: "rgba(255,255,255,0.52)",

  // ── Left Liquid Glass Menu & Top Notification Pill (User-approved 8% / 32% / 47%) ──
  menuDrawerFillA: "rgba(255,255,255,0.16)",
  menuDrawerFillB: "rgba(255,255,255,0.08)",
  menuDrawerFallback: "rgba(32,26,22,0.82)",
  menuDrawerBorder: "rgba(255,255,255,0.36)",
  menuGroupFill: "rgba(255,255,255,0.32)",
  menuGroupBorder: "rgba(255,255,255,0.30)",
  menuGroupDivider: "rgba(255,255,255,0.18)",
  notifPillBg: "rgba(34,28,22,0.47)",
  notifPillFallback: "rgba(34,28,22,0.88)",
  notifPillBorder: "rgba(255,255,255,0.36)",

  // Legacy aliases mapped cleanly onto the 3-layer system
  glassFill: "rgba(255,255,255,0.04)",
  glassFallback: "rgba(255,255,255,0.06)",
  glassBorder: "rgba(255,255,255,0.28)",
  glassHighlight: "rgba(255,255,255,0.14)",
  glassTint: "dark",
  glassCard: "rgba(255,255,255,0.06)",
  glassCardBorder: "rgba(255,255,255,0.24)",

  liquidRimStart: "rgba(255,255,255,0.38)",
  liquidRimMid: "rgba(255,255,255,0.16)",
  liquidRimEnd: "rgba(255,255,255,0.28)",
  liquidGoldFillA: "rgba(255,255,255,0.16)",
  liquidGoldFillB: "rgba(255,255,255,0.09)",
  liquidGoldOrb: "rgba(255,255,255,0.06)",
  liquidGoldTitle: "#FFFFFF",
  liquidGoldSub: "rgba(255,255,255,0.72)",
  liquidGoldValue: "#FFFFFF",
  liquidSilverRimStart: "rgba(255,255,255,0.38)",
  liquidSilverRimMid: "rgba(255,255,255,0.16)",
  liquidSilverRimEnd: "rgba(255,255,255,0.28)",
  liquidSilverFillA: "rgba(255,255,255,0.16)",
  liquidSilverFillB: "rgba(255,255,255,0.09)",
  liquidSilverOrb: "rgba(255,255,255,0.05)",
  liquidSilverTitle: "#FFFFFF",
  liquidSilverSub: "rgba(255,255,255,0.72)",
  liquidSilverValue: "#FFFFFF",
  liquidSilverBtnA: "rgba(255,255,255,0.15)",
  liquidSilverBtnB: "rgba(255,255,255,0.09)",
  liquidCatFillA: "rgba(255,255,255,0.16)",
  liquidCatFillB: "rgba(255,255,255,0.09)",
  liquidArcTop: "rgba(255,255,255,0.22)",
  liquidArcMid: "rgba(255,255,255,0.03)",
  liquidDivider: "rgba(255,255,255,0.14)",
  liquidSilverDivider: "rgba(255,255,255,0.14)",
  liquidLensBg: "rgba(255,255,255,0.08)",
  liquidPillBg: "rgba(255,255,255,0.06)",
  luminousPillBg: "rgba(255,255,255,0.15)",
  luminousPillText: "#FFFFFF",

  // ── Royal palette: champagne-gold accents, ivory text, velvet dock (auto-derived per tenant in applyRoyal) ──
  ink: "#FBF6EA",
  gold: "#D9BC7A",
  goldBright: "#F1DDA8",
  goldDeep: "#A98743",
  onGold: "#2A1810",
  goldHair: "rgba(217,188,122,0.34)",
  goldHairSoft: "rgba(217,188,122,0.18)",
  goldFill: "rgba(217,188,122,0.14)",
  rimLight: "rgba(241,221,168,0.42)",
  dockFill: "rgba(28,16,14,0.94)",
  glow: "rgba(217,188,122,0.16)",
  vignette: "rgba(0,0,0,0.30)",

  // Default Royal Gold warm satin backdrop (auto-overridden per tenant theme)
  bgA: "#4B4338",
  bgB: "#38322B",
  bgC: "#27231F",
  orbA: "transparent",
  orbB: "transparent",
  orbC: "transparent",
};

export type ThemeColors = typeof BASE_LIGHT;
type NamedStyles<T> = { [P in keyof T]: ViewStyle | TextStyle | ImageStyle };

function parseHex(h: string): [number, number, number] {
  const clean = (h || "").replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const n = parseInt(full || "D4AF37", 16);
  if (Number.isNaN(n)) return [212, 175, 55];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(r: number, g: number, b: number): string {
  return "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

function hslToHex(h: number, s: number, l: number): string {
  return toHex(...hslToRgb(h, s, l));
}

function mixHex(h1: string, h2: string, w2: number): string {
  const [r1, g1, b1] = parseHex(h1);
  const [r2, g2, b2] = parseHex(h2);
  return toHex(r1 * (1 - w2) + r2 * w2, g1 * (1 - w2) + g2 * w2, b1 * (1 - w2) + b2 * w2);
}

/**
 * True chromatic spread: near-black neutrals like `#111827` (spread 22) must NOT beat
 * intentional brand wine/emerald/rose hexes like `#711c30` (spread 85).
 */
function hasBrandChroma(hex?: string): boolean {
  if (!hex || !hex.startsWith("#")) return false;
  const [r, g, b] = parseHex(hex);
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  const [, s, l] = rgbToHsl(r, g, b);
  return spread >= 30 && s >= 0.18 && l > 0.06 && l < 0.88;
}

const isGoldHue = (h: number) => h >= 28 && h <= 66;

/**
 * Royal finish shared by every palette: the jeweller's own gold tone (or champagne when the theme has none)
 * becomes the accent for hairlines, icons, numerals and the main button; text turns warm ivory.
 * Nothing here depends on blur, so Android and iPhone look the same.
 */
function applyRoyal(p: ThemeColors, tt: Partial<TenantTheme> | null | undefined, brandHue: number, brandSat: number, dark: boolean) {
  let gh = 42;
  let gs = 0.52;
  for (const cand of [tt?.secondaryColor, tt?.primaryColor, tt?.accentColor]) {
    if (!cand || !cand.startsWith("#")) continue;
    const [ch, cs, cl] = rgbToHsl(...parseHex(cand));
    if (isGoldHue(ch) && cs >= 0.2 && cl > 0.2 && cl < 0.85) {
      gh = ch;
      gs = Math.min(0.62, Math.max(0.52, cs * 1.15));
      break;
    }
  }
  // The shop's own button colour (any hue) replaces the gold accent; lightness stays fixed so it reads on dark velvet.
  if (tt?.buttonColor && /^#[0-9a-fA-F]{6}$/.test(tt.buttonColor)) {
    const [bh, bs] = rgbToHsl(...parseHex(tt.buttonColor));
    gh = bh;
    gs = Math.min(0.7, Math.max(0.35, bs));
  }
  const [gr, gg, gb] = hslToRgb(gh, gs, 0.62);
  const [br, bg, bb] = hslToRgb(gh, Math.min(0.72, gs * 1.22), 0.74);
  const g = (a: number) => `rgba(${gr},${gg},${gb},${a})`;
  const [dr, dg, db] = hslToRgb(brandHue, Math.min(0.45, brandSat), dark ? 0.055 : 0.075);
  Object.assign(p, {
    ink: "#FBF6EA",
    onSurface: "#FBF6EA",
    inkSoft: "#FBF6EA",
    muted: "rgba(251,246,234,0.70)",
    mutedLight: "rgba(251,246,234,0.50)",
    gold: toHex(gr, gg, gb),
    goldBright: toHex(br, bg, bb),
    goldDeep: hslToHex(gh, gs, 0.42),
    onGold: hslToHex(brandHue, Math.min(0.5, Math.max(0.2, brandSat)), 0.11),
    goldHair: g(0.34),
    goldHairSoft: g(0.18),
    goldFill: g(0.14),
    rimLight: `rgba(${br},${bg},${bb},0.42)`,
    glow: g(dark ? 0.11 : 0.15),
    dockFill: `rgba(${dr},${dg},${db},0.94)`,
    // accent icons and links across the app (were a white-pink tint of the brand colour)
    brandSecondary: toHex(gr, gg, gb),
    brandDeep: toHex(br, bg, bb),
    goldSheen: toHex(br, bg, bb),
    goldHairline: g(0.34),

    border: g(0.24),
    borderStrong: g(0.42),
    divider: g(0.15),

    layer1FillA: "rgba(255,255,255,0.06)",
    layer1FillB: "rgba(255,255,255,0.04)",
    layer1Border: g(0.30),
    layer2FillA: "rgba(255,255,255,0.07)",
    layer2FillB: "rgba(255,255,255,0.05)",
    layer2Border: g(0.20),
    layer2DeepFill: "rgba(0,0,0,0.20)",
    layer2DeepBorder: g(0.18),
    layer3Fill: "rgba(255,255,255,0.04)",
    layer3Border: g(0.26),
    layer3ActiveFill: g(0.16),
    layer3ActiveBorder: g(0.62),

    menuDrawerBorder: g(0.34),
    menuGroupFill: "rgba(255,255,255,0.07)",
    menuGroupBorder: g(0.22),
    menuGroupDivider: g(0.14),
    notifPillBorder: g(0.36),
    glassBorder: g(0.30),
    glassCardBorder: g(0.20),
    liquidDivider: g(0.15),
    liquidSilverDivider: g(0.15),
  });
}

/**
 * Derive rich dark-satin theme-tinted palettes from ANY jeweller's theme colours:
 *  - MVZA Jewels (brand `#711c30`) -> Wine / Dark Maroon satin (`#58202D -> #411721 -> #2A0F15`)
 *  - Shree Balaji (`#A02C2C`) -> Crimson Maroon satin (`#5E2020 -> #461717 -> #2E0F0F`)
 *  - Emerald Heritage (`#0F5132`) -> Deep Emerald satin (`#20563C -> #173F2D -> #0F291D`)
 *  - Rose Gold (`#B76E79`) -> Deep Rose satin (`#492C31 -> #362124 -> #231517`)
 *  - Royal Gold (`#D4AF37`) -> Warm Champagne-Charcoal satin (`#4D4633 -> #3A3627 -> #28251B`)
 */
/** Velvet backdrop: lightness at the top / middle / bottom of the screen and how much of the brand colour is kept. */
const BACKDROP = { top: 0.255, mid: 0.165, bottom: 0.08, sat: 0.94 };

const HEX6 = /^#[0-9a-fA-F]{6}$/;
const pickHex = (v: string | undefined, fb: string) => (v && HEX6.test(v) ? v : fb);
const rgbaOf = (hex: string, a: number) => {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r},${g},${b},${a})`;
};
const w = (a: number) => `rgba(255,255,255,${a})`;

export function isGlassTheme(tt: Partial<TenantTheme> | null | undefined): boolean {
  return !!tt && tt.style === "glass";
}

/**
 * Premium Glass (style = "glass"): LIGHT = warm frosted light glass with near-black text (owner's image 1),
 * DARK = slate frosted glass with white text (image 2). Built from `theme.glass` only; velvet logic is not used.
 */
function buildGlassPalettes(tt: Partial<TenantTheme>): { light: ThemeColors; dark: ThemeColors } {
  const gl = tt.glass || ({} as NonNullable<TenantTheme["glass"]>);
  const L = [pickHex(gl.light?.[0], "#F3EFE8"), pickHex(gl.light?.[1], "#E9E3D8"), pickHex(gl.light?.[2], "#DCD4C6")];
  const D = [pickHex(gl.dark?.[0], "#66778A"), pickHex(gl.dark?.[1], "#4B5A6A"), pickHex(gl.dark?.[2], "#313C48")];
  const acc = pickHex(gl.accent, "#9A8A60");
  const soft = pickHex(gl.soft, mixHex(acc, "#FFFFFF", 0.4));

  // ── LIGHT ──
  const INK = "#1B1A17";
  const ink = (a: number) => `rgba(27,26,23,${a})`;
  const lGoldBright = mixHex(acc, "#000000", 0.14);
  const lGoldDeep = mixHex(acc, "#000000", 0.36);
  const lSheet = mixHex(L[0], "#FFFFFF", 0.45);
  const light: ThemeColors = {
    ...BASE_LIGHT,
    surface: w(0.45),
    onSurface: INK,
    surfaceSecondary: L[2],
    onSurfaceSecondary: INK,
    surfaceTertiary: w(0.38),
    onSurfaceTertiary: ink(0.78),
    surfaceInverse: w(0.55),
    onSurfaceInverse: INK,
    sheetSurface: lSheet,
    muted: ink(0.6),
    mutedLight: ink(0.42),
    brand: acc,
    onBrand: "#FFFFFF",
    brandPrimary: acc,
    onBrandPrimary: "#FFFFFF",
    brandSecondary: lGoldBright,
    onBrandSecondary: "#FFFFFF",
    brandTertiary: rgbaOf(acc, 0.14),
    onBrandTertiary: INK,
    brandDeep: lGoldDeep,
    success: "#15803D",
    onSuccess: "#FFFFFF",
    successTint: "rgba(21,128,61,0.12)",
    warning: "#B45309",
    onWarning: "#FFFFFF",
    warningTint: "rgba(180,83,9,0.12)",
    error: "#B42318",
    onError: "#FFFFFF",
    errorTint: "rgba(180,35,24,0.10)",
    info: "#1D4ED8",
    onInfo: "#FFFFFF",
    border: w(0.8),
    borderStrong: rgbaOf(acc, 0.45),
    divider: ink(0.1),
    scrim: ink(0.32),
    overlayLight: w(0.45),
    inkSoft: INK,
    goldSheen: lGoldBright,
    goldHairline: rgbaOf(acc, 0.34),
    silverTone: "#6B7280",

    layer1FillA: w(0.5),
    layer1FillB: w(0.4),
    layer1Border: w(0.82),
    layer1RimStart: w(0.92),
    layer1RimMid: w(0.55),
    layer1RimEnd: w(0.8),
    layer2FillA: w(0.48),
    layer2FillB: w(0.38),
    layer2Border: w(0.78),
    layer2RimStart: w(0.9),
    layer2RimMid: w(0.5),
    layer2RimEnd: w(0.75),
    layer2DeepFill: w(0.32),
    layer2DeepBorder: w(0.72),
    layer3Fill: w(0.45),
    layer3Border: w(0.8),
    layer3ActiveFill: rgbaOf(acc, 0.18),
    layer3ActiveBorder: rgbaOf(acc, 0.55),

    menuDrawerFillA: w(0.62),
    menuDrawerFillB: w(0.48),
    menuDrawerFallback: rgbaOf(lSheet, 0.97),
    menuDrawerBorder: w(0.85),
    menuGroupFill: w(0.55),
    menuGroupBorder: w(0.8),
    menuGroupDivider: ink(0.08),
    notifPillBg: w(0.62),
    notifPillFallback: rgbaOf(lSheet, 0.96),
    notifPillBorder: w(0.85),

    glassFill: w(0.42),
    glassFallback: w(0.55),
    glassBorder: w(0.78),
    glassHighlight: w(0.9),
    glassTint: "light",
    glassCard: w(0.42),
    glassCardBorder: w(0.78),

    liquidRimStart: w(0.92),
    liquidRimMid: w(0.55),
    liquidRimEnd: w(0.8),
    liquidGoldFillA: w(0.55),
    liquidGoldFillB: w(0.4),
    liquidGoldOrb: w(0.35),
    liquidGoldTitle: INK,
    liquidGoldSub: ink(0.6),
    liquidGoldValue: INK,
    liquidSilverRimStart: w(0.92),
    liquidSilverRimMid: w(0.55),
    liquidSilverRimEnd: w(0.8),
    liquidSilverFillA: w(0.55),
    liquidSilverFillB: w(0.4),
    liquidSilverOrb: w(0.35),
    liquidSilverTitle: INK,
    liquidSilverSub: ink(0.6),
    liquidSilverValue: INK,
    liquidSilverBtnA: w(0.65),
    liquidSilverBtnB: w(0.5),
    liquidCatFillA: w(0.55),
    liquidCatFillB: w(0.4),
    liquidArcTop: w(0.7),
    liquidArcMid: w(0.1),
    liquidDivider: ink(0.1),
    liquidSilverDivider: ink(0.1),
    liquidLensBg: w(0.45),
    liquidPillBg: w(0.4),
    luminousPillBg: w(0.6),
    luminousPillText: INK,

    ink: INK,
    gold: acc,
    goldBright: lGoldBright,
    goldDeep: lGoldDeep,
    onGold: "#FFFFFF",
    goldHair: rgbaOf(acc, 0.4),
    goldHairSoft: rgbaOf(acc, 0.22),
    goldFill: rgbaOf(acc, 0.14),
    rimLight: w(0.85),
    dockFill: Platform.OS === "android" ? w(0.86) : w(0.72),
    glow: rgbaOf(acc, 0.14),
    vignette: "rgba(60,50,30,0.10)",
    bgA: L[0],
    bgB: L[1],
    bgC: L[2],
    orbA: "transparent",
    orbB: "transparent",
    orbC: "transparent",
  };

  // ── DARK (slate glass) ──
  const dGold = mixHex(soft, "#FFFFFF", 0.18);
  const dGoldBright = mixHex(soft, "#FFFFFF", 0.45);
  const dSheet = mixHex(D[1], "#000000", 0.18);
  const dark: ThemeColors = {
    ...BASE_LIGHT,
    surface: w(0.1),
    onSurface: "#FFFFFF",
    surfaceSecondary: D[2],
    onSurfaceSecondary: "#FFFFFF",
    surfaceTertiary: w(0.08),
    onSurfaceTertiary: w(0.82),
    surfaceInverse: w(0.16),
    onSurfaceInverse: "#FFFFFF",
    sheetSurface: dSheet,
    muted: w(0.7),
    mutedLight: w(0.5),
    brand: acc,
    onBrand: "#FFFFFF",
    brandPrimary: acc,
    onBrandPrimary: "#FFFFFF",
    brandSecondary: dGoldBright,
    brandTertiary: w(0.1),
    onBrandTertiary: "#FFFFFF",
    brandDeep: dGoldBright,
    border: w(0.26),
    borderStrong: w(0.42),
    divider: w(0.16),
    scrim: "rgba(0,0,0,0.42)",
    overlayLight: w(0.12),
    inkSoft: "#FFFFFF",
    goldSheen: dGoldBright,
    goldHairline: w(0.26),
    silverTone: "#E5E7EB",

    layer1FillA: w(0.12),
    layer1FillB: w(0.08),
    layer1Border: w(0.28),
    layer1RimStart: w(0.36),
    layer1RimMid: w(0.16),
    layer1RimEnd: w(0.28),
    layer2FillA: w(0.11),
    layer2FillB: w(0.08),
    layer2Border: w(0.26),
    layer2RimStart: w(0.32),
    layer2RimMid: w(0.14),
    layer2RimEnd: w(0.24),
    layer2DeepFill: "rgba(0,0,0,0.14)",
    layer2DeepBorder: w(0.2),
    layer3Fill: w(0.09),
    layer3Border: w(0.28),
    layer3ActiveFill: w(0.18),
    layer3ActiveBorder: w(0.45),

    menuDrawerFillA: w(0.14),
    menuDrawerFillB: w(0.08),
    menuDrawerFallback: rgbaOf(D[2], 0.95),
    menuDrawerBorder: w(0.3),
    menuGroupFill: w(0.1),
    menuGroupBorder: w(0.24),
    menuGroupDivider: w(0.14),
    notifPillBg: rgbaOf(D[2], 0.55),
    notifPillFallback: rgbaOf(D[2], 0.92),
    notifPillBorder: w(0.3),

    glassFill: w(0.09),
    glassFallback: w(0.12),
    glassBorder: w(0.26),
    glassHighlight: w(0.22),
    glassTint: "dark",
    glassCard: w(0.09),
    glassCardBorder: w(0.26),

    liquidGoldFillA: w(0.14),
    liquidGoldFillB: w(0.08),
    liquidSilverFillA: w(0.14),
    liquidSilverFillB: w(0.08),
    liquidCatFillA: w(0.14),
    liquidCatFillB: w(0.08),
    liquidDivider: w(0.16),
    liquidSilverDivider: w(0.16),

    ink: "#FFFFFF",
    gold: dGold,
    goldBright: dGoldBright,
    goldDeep: acc,
    onGold: "#FFFFFF",
    goldHair: w(0.3),
    goldHairSoft: w(0.16),
    goldFill: w(0.12),
    rimLight: w(0.4),
    dockFill: rgbaOf(D[2], Platform.OS === "android" ? 0.92 : 0.86),
    glow: w(0.08),
    vignette: "rgba(0,0,0,0.22)",
    bgA: D[0],
    bgB: D[1],
    bgC: D[2],
    orbA: "transparent",
    orbB: "transparent",
    orbC: "transparent",
  };

  return { light: Object.freeze(light) as ThemeColors, dark: Object.freeze(dark) as ThemeColors };
}

function buildPalettes(tt: Partial<TenantTheme> | null | undefined): { light: ThemeColors; dark: ThemeColors } {
  if (tt && isGlassTheme(tt)) return buildGlassPalettes(tt);
  const l: ThemeColors = { ...BASE_LIGHT };
  const d: ThemeColors = {
    ...BASE_LIGHT,
    surfaceSecondary: "#191716",
    sheetSurface: "#171514",
    bgA: "#262320",
    bgB: "#1A1816",
    bgC: "#100F0E",
    notifPillBg: "rgba(22,18,16,0.52)",
    menuDrawerFallback: "rgba(20,18,16,0.88)",
  };

  if (tt && (tt.primaryColor || tt.secondaryColor || tt.accentColor || tt.splashBackground || tt.adaptiveIconBackground)) {
    const pri = tt.primaryColor || "#D4AF37";
    const sec = tt.secondaryColor || "";
    const acc = tt.accentColor || "";
    const brandBg = tt.splashBackground || tt.adaptiveIconBackground || "";

    // Priority: non-gold primaryColor -> non-gold secondaryColor -> splash/icon brand colour -> chromatic accent
    const [ph, ps] = rgbToHsl(...parseHex(pri));
    let hueHex = pri;
    if (isGoldHue(ph) || ps < 0.14) {
      for (const cand of [sec, brandBg, acc]) {
        if (!hasBrandChroma(cand)) continue;
        const [ch] = rgbToHsl(...parseHex(cand!));
        if (!isGoldHue(ch)) {
          hueHex = cand!;
          break;
        }
      }
      // Fallback for neutral slate like Midnight Luxe (`#334155`) when nothing brighter matched
      if (hueHex === pri) {
        for (const cand of [sec, brandBg, acc]) {
          if (!cand) continue;
          const [ch, cs] = rgbToHsl(...parseHex(cand));
          if (cs >= 0.18 && !isGoldHue(ch) && cand.toLowerCase() !== "#111827") {
            hueHex = cand;
            break;
          }
        }
      }
    }

    // The jeweller picked its own background colour in App Studio: its tone wins (kept deep so text stays readable)
    const custom = tt.backdropColor && /^#[0-9a-fA-F]{6}$/.test(tt.backdropColor) ? tt.backdropColor : "";
    if (custom) hueHex = custom;

    const [h, s] = rgbToHsl(...parseHex(hueHex));
    const neutral = !!custom && s < 0.1; // black / grey / white chosen: charcoal velvet, no colour cast
    const goldLike = !neutral && isGoldHue(h);
    const satLight = neutral ? 0.03 : goldLike ? Math.min(0.20, Math.max(0.11, s * 0.32)) : Math.min(0.50, Math.max(0.18, s * 0.78));
    const satDark = goldLike ? Math.min(0.16, satLight * 0.8) : Math.min(0.42, satLight * 0.88);

    const satVelvet = satLight * (goldLike ? 1 : BACKDROP.sat);
    const bgA = hslToHex(h, satVelvet, BACKDROP.top);
    const bgB = hslToHex(h, satVelvet, BACKDROP.mid);
    const bgC = hslToHex(h, satVelvet, BACKDROP.bottom);

    const dBgA = hslToHex(h, satDark, 0.15);
    const dBgB = hslToHex(h, satDark, 0.10);
    const dBgC = hslToHex(h, satDark, 0.065);

    const [tr, tg, tb] = hslToRgb(h, satLight * 0.9, 0.11);
    const notifPillBg = `rgba(${tr},${tg},${tb},0.47)`;
    const notifPillFallback = `rgba(${tr},${tg},${tb},0.90)`;
    const menuDrawerFallback = `rgba(${tr},${tg},${tb},0.88)`;

    const [dr, dg, db] = hslToRgb(h, satDark * 0.9, 0.08);
    const dNotifPillBg = `rgba(${dr},${dg},${db},0.52)`;
    const dNotifPillFallback = `rgba(${dr},${dg},${db},0.92)`;

    const softTintText = mixHex("#FFFFFF", pri, 0.26);
    const brand = {
      brand: pri,
      brandPrimary: pri,
      brandSecondary: softTintText,
      brandDeep: softTintText,
      onBrandTertiary: "#FFFFFF",
    };

    Object.assign(l, brand, {
      bgA,
      bgB,
      bgC,
      surfaceSecondary: bgC,
      sheetSurface: hslToHex(h, satLight * 0.85, 0.13),
      notifPillBg,
      notifPillFallback,
      menuDrawerFallback,
    });
    Object.assign(d, brand, {
      bgA: dBgA,
      bgB: dBgB,
      bgC: dBgC,
      surfaceSecondary: dBgC,
      sheetSurface: dBgB,
      notifPillBg: dNotifPillBg,
      notifPillFallback: dNotifPillFallback,
      menuDrawerFallback: dNotifPillFallback,
    });
    applyRoyal(l, tt, h, satVelvet, false);
    applyRoyal(d, tt, h, satDark, true);
  } else {
    applyRoyal(l, tt, 34, 0.14, false);
    applyRoyal(d, tt, 34, 0.10, true);
  }

  // The jeweller's text colour (App Studio). Velvet only (glass has its own ink): dark text would vanish on the velvet backdrop.
  const ink = readableInk(tt?.textColor);
  if (ink) {
    applyInk(l, ink);
    applyInk(d, ink);
  }

  return { light: Object.freeze(l) as ThemeColors, dark: Object.freeze(d) as ThemeColors };
}

function readableInk(hex?: string): string {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return "";
  const [, , lt] = rgbToHsl(...parseHex(hex));
  return lt >= 0.62 && hex.toUpperCase() !== "#FFFFFF" ? hex : "";
}

function applyInk(p: ThemeColors, hex: string) {
  const [r, g, b] = parseHex(hex);
  const a = (x: number) => `rgba(${r},${g},${b},${x})`;
  Object.assign(p, {
    ink: hex,
    onSurface: hex,
    onSurfaceSecondary: hex,
    onSurfaceInverse: hex,
    onSurfaceTertiary: a(0.82),
    inkSoft: hex,
    muted: a(0.72),
    mutedLight: a(0.54),
    liquidGoldTitle: hex,
    liquidGoldValue: hex,
    liquidGoldSub: a(0.72),
    liquidSilverTitle: hex,
    liquidSilverValue: hex,
    liquidSilverSub: a(0.72),
    luminousPillText: hex,
  });
}

let palettes = buildPalettes(tenantConfig.theme);

/** Scheme used when the customer never chose light/dark: glass themes bring their own (normally "light"). */
function defaultSchemeFor(tt: Partial<TenantTheme> | null | undefined): ColorScheme {
  return isGlassTheme(tt) && tt?.defaultScheme === "dark" ? "dark" : "light";
}

let activeTheme: Partial<TenantTheme> | null | undefined = tenantConfig.theme;
let currentScheme: ColorScheme = defaultSchemeFor(tenantConfig.theme);
/** true once the customer picked a mode (saved "theme_preference") */
let userChoseScheme = false;

/** Live colour tokens used across the app. Updated in place whenever the scheme or tenant brand changes. */
export const colors: ThemeColors = { ...(currentScheme === "dark" ? palettes.dark : palettes.light) };
let themeVersion = 0;
let brandVersion = 0;
let lastThemeSig = JSON.stringify(tenantConfig.theme || null);
const listeners = new Set<() => void>();

function syncLiveColors() {
  Object.assign(colors, currentScheme === "dark" ? palettes.dark : palettes.light);
  if (Platform.OS !== "web") SystemUI.setBackgroundColorAsync(colors.bgA).catch(() => {});
  themeVersion++;
}

function applyScheme(s: ColorScheme) {
  currentScheme = s;
  syncLiveColors();
}

/** Called at runtime when `/tenant/{id}/config` loads or when the customer switches jeweller. */
export function applyBrandTheme(tt: Partial<TenantTheme> | null | undefined) {
  void applyBrandFonts(tt);
  const sig = JSON.stringify(tt || null);
  if (sig === lastThemeSig) return;
  lastThemeSig = sig;
  activeTheme = tt;
  palettes = buildPalettes(tt);
  if (!userChoseScheme) currentScheme = defaultSchemeFor(tt);
  brandVersion++;
  syncLiveColors();
  listeners.forEach((fn) => fn());
}

export function getScheme() {
  return currentScheme;
}

/** True when the active palette is a light one (light Premium Glass): use dark StatusBar text and a light BlurView tint. */
export function isLightScheme() {
  return colors.glassTint === "light";
}

/** True when the jeweller's theme is a Premium Glass style (light or slate). */
export function isGlassActive() {
  return isGlassTheme(activeTheme);
}

/**
 * Pick `light` on the light Premium Glass palette, otherwise `other` (velvet / slate glass keep their exact value).
 * Read at render / inside `themed()` factories so it follows live scheme switches.
 */
export function lightOr<T>(light: T, other: T): T {
  return colors.glassTint === "light" ? light : other;
}

/** True on the dark slate Premium Glass palette (glass theme + dark scheme). */
export function isSlateGlass() {
  return isGlassTheme(activeTheme) && colors.glassTint === "dark";
}

/** Pick `slate` on the dark slate Premium Glass palette, otherwise `other` (velvet / light glass keep their value). */
export function slateOr<T>(slate: T, other: T): T {
  return isSlateGlass() ? slate : other;
}

/** Slate glass accent button (mockup `.D .btn`): white 18% glass, white 45% rim, white text. */
export const SLATE_BTN = { fill: "rgba(255,255,255,0.18)", border: "rgba(255,255,255,0.45)", text: "#FFFFFF" } as const;

/**
 * Light Premium Glass card lift: soft warm drop shadow + bright inset top rim (mockup `.L .glass`).
 * Empty in dark / velvet so those looks stay exactly as before.
 */
export function glassLift(): ViewStyle {
  if (colors.glassTint !== "light") return {};
  return { boxShadow: "0px 10px 30px -14px rgba(60,50,30,0.28), inset 0px 1px 0px rgba(255,255,255,0.9)" } as ViewStyle;
}

/**
 * Theme-aware StyleSheet: the factory re-runs (once) after every light/dark or brand theme switch,
 * so module-level styles always use the current colours without restarting the app.
 */
/** The shop's App Studio text size (1 = normal). Kept in a narrow range so fixed-height rows never clip. */
function textScale(): number {
  const v = Number(activeTheme?.fontScale);
  return Number.isFinite(v) && v > 0 ? Math.min(1.25, Math.max(0.85, v)) : 1;
}

/** Applies the shop's text size to every style that sets a font size (and its line height). */
function scaleText<T>(sheet: T): T {
  const k = textScale();
  if (k === 1 || !sheet || typeof sheet !== "object") return sheet;
  const out: any = {};
  for (const [name, st] of Object.entries(sheet as any)) {
    const s: any = st;
    if (s && typeof s === "object" && typeof s.fontSize === "number") {
      out[name] = { ...s, fontSize: Math.round(s.fontSize * k * 10) / 10 };
      if (typeof s.lineHeight === "number") out[name].lineHeight = Math.round(s.lineHeight * k * 10) / 10;
    } else out[name] = s;
  }
  return out as T;
}

export function themed<T extends NamedStyles<T> | NamedStyles<any>>(factory: () => T & NamedStyles<any>): T {
  let cache: T | null = null;
  let ver = -1;
  const get = (): T => {
    if (!cache || ver !== themeVersion) {
      cache = StyleSheet.create(scaleText(factory()) as any) as unknown as T;
      ver = themeVersion;
    }
    return cache;
  };
  return new Proxy({} as T, {
    get: (_t, k) => (get() as any)[k],
    has: (_t, k) => k in get(),
    ownKeys: () => Reflect.ownKeys(get()),
    getOwnPropertyDescriptor: (_t, k) => ({ value: (get() as any)[k], enumerable: true, configurable: true }),
  });
}

type ThemeCtxValue = {
  scheme: ColorScheme;
  colors: ThemeColors;
  brandRev: number;
  toggle: () => void;
  setMode: (s: ColorScheme) => void;
  ready: boolean;
  /** active palette is light (light Premium Glass): dark status-bar text, light blur tint */
  isLight: boolean;
  /** jeweller theme is a Premium Glass style */
  isGlass: boolean;
};

// Reactive theme context
const ThemeCtx = createContext<ThemeCtxValue>({
  scheme: currentScheme,
  colors: currentScheme === "dark" ? palettes.dark : palettes.light,
  brandRev: 0,
  toggle: () => {},
  setMode: () => {},
  ready: true,
  isLight: false,
  isGlass: false,
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [scheme, setScheme] = useState<ColorScheme>(currentScheme);
  const [brandRev, setBrandRev] = useState(brandVersion);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const onBrand = () => {
      setBrandRev(brandVersion);
      setScheme(currentScheme); // a glass theme may switch the default mode when the customer never picked one
    };
    listeners.add(onBrand);
    return () => { listeners.delete(onBrand); };
  }, []);

  useEffect(() => {
    AsyncStorage.getItem("theme_preference")
      .then((v) => {
        userChoseScheme = v === "dark" || v === "light";
        const s: ColorScheme = userChoseScheme ? (v as ColorScheme) : defaultSchemeFor(activeTheme);
        applyScheme(s);
        setScheme(s);
      })
      .catch(() => {})
      .finally(() => setReady(true));
  }, []);

  const setMode = useCallback((next: ColorScheme) => {
    userChoseScheme = true;
    applyScheme(next);
    AsyncStorage.setItem("theme_preference", next).catch(() => {});
    setScheme(next);
  }, []);

  const toggle = useCallback(() => setMode(currentScheme === "dark" ? "light" : "dark"), [setMode]);

  const value = useMemo(() => {
    const pal = scheme === "dark" ? palettes.dark : palettes.light;
    return {
      scheme,
      colors: pal,
      brandRev,
      toggle,
      setMode,
      ready,
      isLight: pal.glassTint === "light",
      isGlass: isGlassTheme(activeTheme),
    };
  }, [scheme, brandRev, toggle, setMode, ready]);

  return React.createElement(ThemeCtx.Provider, { value }, children);
}

export function useTheme() {
  return useContext(ThemeCtx);
}

export const fonts = {
  regular: "Inter-400",
  medium: "Inter-500",
  semibold: "Inter-600",
  bold: "Inter-700",
  black: "Inter-800",
  displayMedium: "Playfair-500",
  display: "Playfair-600",
  displayBold: "Playfair-700",
};

/** Fonts bundled inside the app: always available (also offline). The root layout registers exactly these. */
export const BUILTIN_FONTS = Object.freeze({ ...fonts });
let fontSig = "classic";

/**
 * App Studio font style. Non-classic styles are downloaded from the server (`theme.fontFiles`) at start-up, then every
 * themed style re-renders with them. If a download fails the built-in fonts stay, so text is never missing.
 */
export async function applyBrandFonts(tt: Partial<TenantTheme> | null | undefined) {
  const files = (tt && tt.fontFiles) || {};
  const fam = tt?.fontFamilies;
  const sig = tt?.font && tt.font !== "classic" && fam?.body && fam?.display && Object.keys(files).length
    ? `${tt.font}|${JSON.stringify(files)}` : "classic";
  if (sig === fontSig) return;
  fontSig = sig;
  let next: Record<keyof typeof fonts, string> = { ...BUILTIN_FONTS };
  if (sig !== "classic" && fam) {
    const body = fam.body.replace(/\s+/g, "");
    const disp = fam.display.replace(/\s+/g, "");
    const want = {
      regular: `${body}-400`, medium: `${body}-500`, semibold: `${body}-600`, bold: `${body}-700`, black: `${body}-800`,
      displayMedium: `${disp}-500`, display: `${disp}-600`, displayBold: `${disp}-700`,
    };
    const toLoad: Record<string, string> = {};
    for (const name of Object.values(want)) {
      if (!files[name]) return;
      if (!Font.isLoaded(name)) toLoad[name] = files[name];
    }
    try {
      if (Object.keys(toLoad).length) await Font.loadAsync(toLoad);
    } catch {
      fontSig = ""; // retry on the next config load
      return;
    }
    if (sig !== fontSig) return; // a newer theme arrived while downloading
    next = want;
  }
  if (JSON.stringify(next) === JSON.stringify(fonts)) return;
  Object.assign(fonts, next);
  brandVersion++;
  syncLiveColors();
  listeners.forEach((fn) => fn());
}

void applyBrandFonts(tenantConfig.theme);

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 };
export const radius = { sm: 6, md: 14, lg: 20, pill: 999 };

export const cardShadow = Platform.select({
  web: { boxShadow: "0 8px 24px -10px rgba(0,0,0,0.28)" } as any,
  default: {},
});

export const defaultScheme = "light" satisfies ColorScheme;

export function makeStyles<T extends NamedStyles<T> | NamedStyles<any>>(
  factory: (colors: ThemeColors) => T & NamedStyles<any>,
): () => T {
  return function useStyles(): T {
    const { colors } = useTheme();
    return useMemo(() => StyleSheet.create(scaleText(factory(colors))), [colors]);
  };
}
