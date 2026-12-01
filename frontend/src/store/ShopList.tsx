/**
 * Wishlist + bag (per jeweller, saved on the phone) and the shop's contact links.
 *
 * A tiny external store (useSyncExternalStore) instead of a React context, so it works on every screen
 * without adding a provider to the root layout. Data is kept in AsyncStorage under
 * `shoplist:<tenant>` and loaded lazily the first time a screen asks for that tenant.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { api } from "@/src/api";
import type { Price } from "@/src/store/AppContext";
import { useApp } from "@/src/store/AppContext";

/** Snapshot of a product kept in the wishlist / bag (price is recomputed live from the current rates). */
export type ShopItem = {
  id: string;
  name: string;
  category?: string;
  grams: number;
  fine_grams?: number;
  metal?: string;
  purity?: string;
  making_pct?: number | null;
  making_charges?: number;
  total_price?: number;
  image?: string;
  image_url?: string;
  images?: string[];
  tag?: string;
};

export type BagItem = ShopItem & { qty: number };

type ListState = { loaded: boolean; wishlist: ShopItem[]; bag: BagItem[] };

const EMPTY: ListState = { loaded: false, wishlist: [], bag: [] };
const states = new Map<string, ListState>();
const listeners = new Set<() => void>();
const loading = new Set<string>();

const key = (tenant: string) => `shoplist:${tenant || "default"}`;
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

function load(tenant: string) {
  if (states.get(tenant)?.loaded || loading.has(tenant)) return;
  loading.add(tenant);
  AsyncStorage.getItem(key(tenant))
    .then((raw) => {
      let parsed: Partial<ListState> = {};
      try {
        parsed = raw ? JSON.parse(raw) : {};
      } catch {
        parsed = {};
      }
      // Changes made before loading finished win over the saved copy.
      const cur = states.get(tenant);
      states.set(tenant, {
        loaded: true,
        wishlist: cur?.wishlist.length ? cur.wishlist : Array.isArray(parsed.wishlist) ? parsed.wishlist : [],
        bag: cur?.bag.length ? cur.bag : Array.isArray(parsed.bag) ? parsed.bag : [],
      });
      emit();
    })
    .catch(() => {
      states.set(tenant, { ...(states.get(tenant) || EMPTY), loaded: true });
      emit();
    })
    .finally(() => loading.delete(tenant));
}

function update(tenant: string, fn: (s: ListState) => ListState) {
  const next = fn(states.get(tenant) || { ...EMPTY });
  states.set(tenant, next);
  emit();
  AsyncStorage.setItem(key(tenant), JSON.stringify({ wishlist: next.wishlist, bag: next.bag })).catch(() => {});
}

/** Keep only the fields we need (avoids storing big descriptions / feature lists). */
export function toShopItem(p: any): ShopItem {
  return {
    id: String(p.id),
    name: p.name,
    category: p.category,
    grams: Number(p.grams) || 0,
    fine_grams: p.fine_grams,
    metal: p.metal,
    purity: p.purity,
    making_pct: p.making_pct,
    making_charges: p.making_charges,
    total_price: p.total_price,
    image: p.image,
    image_url: p.image_url,
    images: Array.isArray(p.images) ? p.images.slice(0, 5) : undefined,
    tag: p.tag,
  };
}

export function isSilver(p: { metal?: string; purity?: string } | null | undefined) {
  return String(p?.metal || "").toLowerCase() === "silver";
}

/** Purity shown to customers: silver defaults to 999, gold to 22K. */
export function purityOf(p: { metal?: string; purity?: string } | null | undefined) {
  return p?.purity || (isSilver(p) ? "999" : "22K");
}

/** "22K Gold" / "Silver 999" */
export function metalLabel(p: { metal?: string; purity?: string } | null | undefined) {
  return isSilver(p) ? `Silver ${purityOf(p)}` : `${purityOf(p)} Gold`;
}

/** Live rate per gram for the item's metal + purity (0 when rates are not available). */
export function rateFor(p: { metal?: string; purity?: string }, price: Price | null | undefined) {
  if (!price || price.has_live === false) return 0;
  const purity = purityOf(p);
  if (isSilver(p)) {
    const s = price.silver?.buy ?? 0;
    const fine = Number(purity) > 0 && Number(purity) <= 1000 ? Number(purity) / 999 : 1;
    return s * Math.min(1, fine);
  }
  if (purity === "24K") return price.buy;
  return (price.karats as any)?.[purity] ?? 0;
}

/** Live price breakdown; falls back to the server's total_price when no live rate is known. */
export function livePrice(p: ShopItem, price: Price | null | undefined) {
  const rate = rateFor(p, price);
  if (!rate) {
    return { rate: 0, metalValue: 0, making: 0, total: p.total_price ?? 0 };
  }
  const metalValue = p.grams * rate;
  const making = p.making_pct != null ? (metalValue * p.making_pct) / 100 : p.making_charges ?? 0;
  return { rate, metalValue, making, total: metalValue + making };
}

export function useShopList() {
  const { tenant } = useApp();
  useEffect(() => {
    load(tenant);
  }, [tenant]);
  const state = useSyncExternalStore(subscribe, () => states.get(tenant) || EMPTY, () => EMPTY);

  const inWishlist = useCallback((id: string) => state.wishlist.some((w) => w.id === String(id)), [state.wishlist]);
  const inBag = useCallback((id: string) => state.bag.some((w) => w.id === String(id)), [state.bag]);

  const toggleWishlist = useCallback(
    (p: any) => {
      const item = toShopItem(p);
      let added = false;
      update(tenant, (s) => {
        const has = s.wishlist.some((w) => w.id === item.id);
        added = !has;
        return { ...s, wishlist: has ? s.wishlist.filter((w) => w.id !== item.id) : [item, ...s.wishlist] };
      });
      return added;
    },
    [tenant],
  );

  const removeWishlist = useCallback((id: string) => update(tenant, (s) => ({ ...s, wishlist: s.wishlist.filter((w) => w.id !== id) })), [tenant]);

  const addToBag = useCallback(
    (p: any, qty = 1) => {
      const item = toShopItem(p);
      update(tenant, (s) => {
        const ex = s.bag.find((b) => b.id === item.id);
        return {
          ...s,
          bag: ex ? s.bag.map((b) => (b.id === item.id ? { ...b, ...item, qty: b.qty + qty } : b)) : [{ ...item, qty }, ...s.bag],
        };
      });
    },
    [tenant],
  );

  const setQty = useCallback(
    (id: string, qty: number) =>
      update(tenant, (s) => ({ ...s, bag: qty <= 0 ? s.bag.filter((b) => b.id !== id) : s.bag.map((b) => (b.id === id ? { ...b, qty } : b)) })),
    [tenant],
  );

  const removeFromBag = useCallback((id: string) => update(tenant, (s) => ({ ...s, bag: s.bag.filter((b) => b.id !== id) })), [tenant]);
  const clearBag = useCallback(() => update(tenant, (s) => ({ ...s, bag: [] })), [tenant]);

  return {
    loaded: state.loaded,
    wishlist: state.wishlist,
    bag: state.bag,
    wishlistCount: state.wishlist.length,
    bagCount: state.bag.reduce((n, b) => n + (b.qty || 1), 0),
    inWishlist,
    inBag,
    toggleWishlist,
    removeWishlist,
    addToBag,
    setQty,
    removeFromBag,
    clearBag,
  };
}

/* ------------------------------------------------------------------ */
/* Shop contact links (GET /tenant/{tenant}/links), cached per tenant  */
/* ------------------------------------------------------------------ */

export type ShopLinks = {
  phone?: string;
  whatsapp?: string;
  email?: string;
  website?: string;
  instagram?: string;
  facebook?: string;
  youtube?: string;
  x?: string;
};

type LinksState = { loaded: boolean; links: ShopLinks; business_name: string };
const LINKS_EMPTY: LinksState = { loaded: false, links: {}, business_name: "" };
const linkStates = new Map<string, LinksState>();
const linkFetchedAt = new Map<string, number>();

function loadLinks(tenant: string, force = false) {
  if (!tenant) return;
  const last = linkFetchedAt.get(tenant) || 0;
  if (!force && Date.now() - last < 5 * 60 * 1000) return; // refresh at most every 5 minutes
  linkFetchedAt.set(tenant, Date.now());
  api<{ links?: ShopLinks; business_name?: string }>(`/tenant/${encodeURIComponent(tenant)}/links`, { auth: "none" })
    .then((r) => {
      linkStates.set(tenant, { loaded: true, links: r?.links || {}, business_name: r?.business_name || "" });
      emit();
    })
    .catch(() => {
      linkFetchedAt.set(tenant, 0);
      linkStates.set(tenant, { ...(linkStates.get(tenant) || LINKS_EMPTY), loaded: true });
      emit();
    });
}

export function useShopLinks() {
  const { tenant } = useApp();
  useEffect(() => {
    loadLinks(tenant);
  }, [tenant]);
  const state = useSyncExternalStore(subscribe, () => linkStates.get(tenant) || LINKS_EMPTY, () => LINKS_EMPTY);
  return { ...state, reload: () => loadLinks(tenant, true) };
}

/** 10-digit Indian number (or anything with digits) -> "91XXXXXXXXXX" for wa.me. */
export function waNumber(n?: string) {
  const d = String(n || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.length === 10) return `91${d}`;
  if (d.length === 11 && d.startsWith("0")) return `91${d.slice(1)}`;
  return d;
}

export function waUrl(n?: string, text?: string) {
  const num = waNumber(n);
  if (!num) return "";
  return `https://wa.me/${num}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}

/** Handle or URL -> full https URL for a social network. */
export function socialUrl(kind: "website" | "instagram" | "facebook" | "youtube" | "x", v?: string) {
  const s = String(v || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (kind === "website" || /\.[a-z]{2,}(\/|$)/i.test(s)) return `https://${s.replace(/^\/+/, "")}`;
  const h = s.replace(/^@/, "");
  if (kind === "instagram") return `https://instagram.com/${h}`;
  if (kind === "facebook") return `https://facebook.com/${h}`;
  if (kind === "youtube") return `https://youtube.com/@${h}`;
  return `https://x.com/${h}`;
}
