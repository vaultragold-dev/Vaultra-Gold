/**
 * App lock: customers unlock with their 4-digit MPIN or fingerprint / Face ID every time the app is opened
 * (and after it has been in the background for a minute).
 *
 * The MPIN belongs to the account, not to the phone: the server keeps a hash of it. So
 *  - after a new login or on a new phone the customer types the MPIN they already have (they are not asked to
 *    create one again); only a customer who never had one creates it;
 *  - the server can ask for it before a redemption (withMpin), where a modified app cannot skip the check.
 * This phone also keeps a copy in the Keychain / Keystore so the app opens instantly and offline.
 */
import { usePathname, useRouter } from "expo-router";
import { Delete, Fingerprint, LockKeyhole, ScanFace, ShieldCheck, Smartphone } from "lucide-react-native";
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Animated, AppState, Easing, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { api } from "@/src/api";
import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { haptic } from "@/src/components/tools/haptics";
import { LogoMark } from "@/src/components/Header";
import { useToast } from "@/src/components/Toast";
import { t } from "@/src/i18n";
import { useApp } from "@/src/store/AppContext";
import { colors, fonts, lightOr, radius, themed } from "@/src/theme";
import { storage } from "@/src/utils/storage";
import { useNoScreenshot } from "@/src/noScreenshot";
import { BiometricOffer, bioLabel, type BioKind } from "@/src/components/BiometricOffer";

const PIN_KEY = "vdg_mpin";
const BIO_KEY = "vdg_mpin_bio";
/** The server's mpin_set_at that this phone's copy belongs to (app versions before the server kept MPINs: the phone's own time). */
const PIN_AT_KEY = "vdg_mpin_set_at";
/** "Forgot MPIN" was tapped: after the OTP login the customer sets a new MPIN instead of typing the old one. */
const FORGOT_KEY = "vdg_mpin_forgot";
const LOCK_AFTER_MS = 60_000;
const MAX_ATTEMPTS = 5;
/** The server lets an OTP login made in the last 10 minutes replace a forgotten MPIN; stay safely inside that. */
const FRESH_LOGIN_MS = 8 * 60_000;

/** Same rule as the server: no 1111, no 1234 / 4321 style runs. */
export const mpinWeak = (p: string) => new Set(p.split("")).size === 1 || "0123456789".includes(p) || "9876543210".includes(p);
const sameTime = (a?: string | null, b?: string | null) => !!a && !!b && new Date(a).getTime() === new Date(b).getTime();
type MpinState = { has_mpin?: boolean; mpin_set_at?: string | null; redeem_hold_until?: string | null; changed?: boolean };

// expo-local-authentication is native-only; load lazily so web / older builds never crash.
let LocalAuth: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  LocalAuth = Platform.OS === "web" ? null : require("expo-local-authentication");
} catch {
  LocalAuth = null;
}

/**
 * What this phone can unlock the app with. Any phone with a screen lock qualifies: Face ID / Touch ID, fingerprint,
 * face unlock (also the 2D camera kind on many Androids), or else the phone's own PIN / pattern / passcode.
 * Asked again whenever the app comes to the front, so turning on a screen lock in Settings works without a restart.
 */
async function biometricStatus(): Promise<{ ok: boolean; kind: BioKind }> {
  try {
    if (!LocalAuth) return { ok: false, kind: "none" };
    const [level, enrolled] = await Promise.all([
      LocalAuth.getEnrolledLevelAsync?.().catch(() => 0) ?? 0,
      LocalAuth.isEnrolledAsync().catch(() => false),
    ]);
    if (enrolled || Number(level) >= 2) {
      const types: number[] = (await LocalAuth.supportedAuthenticationTypesAsync?.().catch(() => [])) || [];
      const face = types.includes(2), finger = types.includes(1);
      return { ok: true, kind: face && finger ? "both" : face ? "face" : finger ? "fingerprint" : "both" };
    }
    return Number(level) >= 1 ? { ok: true, kind: "lock" } : { ok: false, kind: "none" };
  } catch {
    return { ok: false, kind: "none" };
  }
}

async function biometricPrompt(message?: string): Promise<boolean> {
  try {
    if (!LocalAuth) return false;
    // Face / fingerprint first; the phone's own PIN, pattern or passcode is accepted when those are not set up or fail.
    const r = await LocalAuth.authenticateAsync({
      promptMessage: message || t("unlock_title"), disableDeviceFallback: false, biometricsSecurityLevel: "weak", fallbackLabel: "Use Passcode",
    });
    return !!r?.success;
  } catch {
    return false;
  }
}

type AskText = { title?: string; sub?: string };
type LockCtx = {
  hasPin: boolean;
  bioEnabled: boolean;
  bioSupported: boolean;
  setBioEnabled: (v: boolean) => Promise<boolean>;
  /** What unlocks the app on this phone: face, fingerprint, both, the phone's screen lock, or none. */
  bioType: BioKind;
  /** Re-reads what the phone supports (after the customer sets up a screen lock or fingerprint in Settings). */
  refreshBio: () => Promise<void>;
  /** False while the MPIN pad or the biometric offer covers the app (pop-ups wait for this). */
  ready: boolean;
  startChangePin: () => void;
  /**
   * Shows the MPIN pad and calls run(pin) with what the customer typed; the server checks it. A wrong MPIN keeps the
   * pad open for another try. Resolves with run's result, or null when the customer cancels. Fingerprint is never
   * accepted here. The pad cannot draw above a Sheet / Modal: close that first.
   */
  withMpin: <T>(run: (pin: string) => Promise<T>, text?: AskText) => Promise<T | null>;
};

const Ctx = createContext<LockCtx>({
  hasPin: false, bioEnabled: false, bioSupported: false, setBioEnabled: async () => false, bioType: "none", refreshBio: async () => {}, startChangePin: () => {}, withMpin: async () => null, ready: true,
});
export const useAppLock = () => useContext(Ctx);

/**
 * unlock  - this phone's copy of the MPIN (or fingerprint) opens the app
 * server  - signed in, but this phone has no copy: type the MPIN the account already has; the server checks it
 * create / confirm - choose a new MPIN (first time, after Forgot MPIN, or the second half of Change MPIN)
 * old     - Change MPIN: the current one first
 * ask     - confirm an action such as a redemption (withMpin)
 */
type Mode = "none" | "unlock" | "server" | "create" | "confirm" | "old" | "ask";
type Ask = { run: (pin: string) => Promise<any>; resolve: (v: any) => void; reject: (e: any) => void };

export function AppLockProvider({ children }: { children: React.ReactNode }) {
  const { token, booting, signOut, user, patchUser } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const [pin, setPin] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [bioEnabled, setBio] = useState(false);
  const [bioSupported, setBioSupported] = useState(false);
  const [mode, setMode] = useState<Mode>("none");
  const [firstPin, setFirstPin] = useState("");
  const [changing, setChanging] = useState(false);
  const [askText, setAskText] = useState<AskText>({});
  const [notice, setNotice] = useState("");
  const [offer, setOffer] = useState(false);
  const [offerBusy, setOfferBusy] = useState(false);
  const [bioType, setBioType] = useState<BioKind>("none");
  const unlockedRef = useRef(false);
  const bgAt = useRef<number | null>(null);
  const prevToken = useRef<string | null>(null);
  const sawFirstState = useRef(false);
  const loginAt = useRef(0); // when an OTP login happened in this run of the app
  const forgotRef = useRef(false);
  const oldPin = useRef("");
  const askRef = useRef<Ask | null>(null);
  const syncing = useRef(false);

  /** null while the profile is loading; undefined-safe for a backend that does not keep MPINs yet. */
  const serverKnows = typeof user?.has_mpin === "boolean";
  const serverPin = user ? !!user.has_mpin : null;

  const cancelAsk = useCallback(() => {
    const a = askRef.current;
    askRef.current = null;
    a?.resolve(null);
  }, []);

  // Load this phone's copy once the session is known
  useEffect(() => {
    if (booting) return;
    (async () => {
      const [p, b, sup, f] = await Promise.all([
        storage.secureGet(PIN_KEY, null), storage.getItem(BIO_KEY, false), biometricStatus(), storage.getItem(FORGOT_KEY, false),
      ]);
      forgotRef.current = !!f;
      setPin(p ? String(p) : null);
      setBio(!!b && sup.ok);
      setBioSupported(sup.ok);
      setBioType(sup.kind);
      setLoaded(true);
    })();
  }, [booting]);

  // Decide what to show whenever the login state changes
  useEffect(() => {
    if (!loaded) return;
    if (!token) {
      // Logged out: forget this phone's copy so the next account uses its own MPIN
      if (prevToken.current) {
        storage.secureRemove(PIN_KEY);
        storage.removeItem(BIO_KEY);
        storage.removeItem(PIN_AT_KEY);
        setPin(null);
        setBio(false);
      }
      unlockedRef.current = false;
      cancelAsk();
      setMode("none");
    } else {
      if (sawFirstState.current && !prevToken.current) loginAt.current = Date.now();
      if (!pin) {
        if (pathname === "/login") setMode("none"); // let a brand-new customer finish the sign-up form first
        else if (serverPin === null) { /* profile still loading: decide when it arrives */ }
        else if (serverPin && !forgotRef.current) setMode("server"); // the account already has an MPIN: ask for it, never "create again"
        else setMode((m) => (m === "confirm" ? m : "create"));
      } else if (!unlockedRef.current) {
        setMode("unlock");
      }
    }
    sawFirstState.current = true;
    prevToken.current = token;
  }, [token, pin, loaded, pathname, serverPin, cancelAsk]);

  const dropLocal = useCallback(async (next: "server" | "create") => {
    await storage.secureRemove(PIN_KEY);
    await storage.removeItem(BIO_KEY);
    await storage.removeItem(PIN_AT_KEY);
    setBio(false);
    unlockedRef.current = false;
    setFirstPin("");
    setPin(null);
    setMode(next);
  }, []);

  // Keep this phone's copy in step with the account's MPIN
  useEffect(() => {
    if (!loaded || !token || !pin || !user || !serverKnows || syncing.current) return;
    let off = false;
    (async () => {
      const marker = String((await storage.getItem(PIN_AT_KEY, "")) || "");
      if (off) return;
      if (user.has_mpin) {
        // changed on another phone, or this copy was never checked against the account: type it once more
        if (!sameTime(marker, user.mpin_set_at)) await dropLocal("server");
        return;
      }
      const resetAt = user.mpin_reset_at;
      if (resetAt && (!marker || new Date(resetAt).getTime() > new Date(marker).getTime())) {
        await dropLocal("create"); // shop / support pressed "Reset MPIN"
        return;
      }
      if (mpinWeak(pin)) {
        setNotice(t("mpin_weak"));
        await dropLocal("create");
        return;
      }
      // First start of this app version: the account takes over the MPIN this phone already uses.
      syncing.current = true;
      try {
        const r = await api<MpinState>("/me/mpin", { method: "POST", body: { pin, only_if_unset: true } });
        if (r.changed === false) await dropLocal("server"); // the account got an MPIN elsewhere meanwhile
        else {
          await storage.setItem(PIN_AT_KEY, r.mpin_set_at || "");
          patchUser({ has_mpin: true, mpin_set_at: r.mpin_set_at });
        }
      } catch {
        // offline: try again at the next start
      }
      syncing.current = false;
    })();
    return () => { off = true; };
  }, [user?.has_mpin, user?.mpin_set_at, user?.mpin_reset_at, loaded, token, pin, serverKnows]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-lock after the app was in the background for a while
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "background" || s === "inactive") {
        if (bgAt.current === null) bgAt.current = Date.now();
      } else if (s === "active") {
        const away = bgAt.current ? Date.now() - bgAt.current : 0;
        bgAt.current = null;
        if (away > LOCK_AFTER_MS && token && pin) {
          unlockedRef.current = false;
          cancelAsk();
          oldPin.current = "";
          setChanging(false);
          setMode("unlock");
        }
      }
    });
    return () => sub.remove();
  }, [token, pin, cancelAsk]);

  const refreshBio = useCallback(async () => {
    const s = await biometricStatus();
    setBioSupported(s.ok);
    setBioType(s.kind);
    if (!s.ok) setBio(false); // screen lock removed in Settings: fall back to the MPIN (the saved choice comes back with it)
    else setBio(!!(await storage.getItem(BIO_KEY, false)));
  }, []);

  // Coming back from Settings (or any time the app returns to the front): check again what the phone supports
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") refreshBio(); });
    return () => sub.remove();
  }, [refreshBio]);

  const setBioEnabled = useCallback(async (v: boolean) => {
    if (v) {
      const ok = await biometricPrompt(`Confirm to turn on ${bioLabel(bioType)}`);
      if (!ok) return false;
    }
    await storage.setItem(BIO_KEY, v);
    setBio(v);
    return true;
  }, [bioType]);

  /** After an MPIN is set or entered: offer Face ID / fingerprint once per account on this phone. */
  const offerKey = `vdg_bio_offered:${user?.id || ""}`;
  const maybeOfferBio = useCallback(async () => {
    if (!bioSupported || bioEnabled || !user?.id) return;
    if (await storage.getItem(offerKey, false)) return;
    setTimeout(() => setOffer(true), 350);
  }, [bioSupported, bioEnabled, user?.id, offerKey]);
  const closeOffer = useCallback(async () => {
    await storage.setItem(offerKey, true);
    setOffer(false);
  }, [offerKey]);

  const startChangePin = useCallback(() => {
    oldPin.current = "";
    setFirstPin("");
    setNotice("");
    setChanging(true);
    setMode(pin ? "old" : "create"); // the current MPIN first, even when the app was opened with a fingerprint
  }, [pin]);

  const withMpin = useCallback(<T,>(run: (p: string) => Promise<T>, text?: AskText) => new Promise<T | null>((resolve, reject) => {
    askRef.current?.resolve(null);
    askRef.current = { run, resolve, reject };
    setAskText(text || {});
    setMode("ask");
  }), []);

  const onUnlocked = () => {
    haptic.success();
    unlockedRef.current = true;
    setChanging(false);
    setNotice("");
    setMode("none");
  };

  /** Keeps the MPIN on this phone and notes which MPIN of the account it is. */
  const saveLocal = async (value: string, s: MpinState) => {
    // A browser has no Keychain: there the MPIN stays in memory only, and the server checks it at every start.
    if (Platform.OS !== "web") await storage.secureSet(PIN_KEY, value);
    await storage.setItem(PIN_AT_KEY, s.mpin_set_at || new Date().toISOString());
    await storage.removeItem(FORGOT_KEY);
    forgotRef.current = false;
    if (serverKnows) patchUser({ has_mpin: true, mpin_set_at: s.mpin_set_at, redeem_hold_until: s.redeem_hold_until ?? null });
    setPin(value);
  };

  const relogin = async () => {
    unlockedRef.current = false;
    await signOut();
    setMode("none");
    setTimeout(() => router.push("/login"), 50);
  };

  const onForgot = async () => {
    forgotRef.current = true;
    await storage.setItem(FORGOT_KEY, true);
    if (mode === "server" && Date.now() - loginAt.current < FRESH_LOGIN_MS) {
      // just signed in with OTP: that is the proof the server asks for
      setFirstPin("");
      setMode("create");
      return;
    }
    await relogin();
  };

  const onCancel = () => {
    if (mode === "ask") cancelAsk();
    oldPin.current = "";
    setFirstPin("");
    setChanging(false);
    setMode("none");
  };

  const onSubmit = async (value: string, fail: (msg: string) => void) => {
    if (mode === "unlock") {
      if (value === pin) onUnlocked();
      else fail(t("wrong_mpin"));
    } else if (mode === "server") {
      try {
        const r = await api<MpinState>("/me/mpin/verify", { method: "POST", body: { pin: value } });
        await saveLocal(value, r);
        onUnlocked();
        maybeOfferBio();
      } catch (e: any) {
        fail(e?.message || t("wrong_mpin")); // the server counts wrong tries and locks the MPIN
      }
    } else if (mode === "old") {
      if (pin && value !== pin) return fail(t("wrong_mpin"));
      oldPin.current = value;
      setMode("create");
    } else if (mode === "create") {
      if (mpinWeak(value)) return fail(t("mpin_weak"));
      setNotice("");
      setFirstPin(value);
      setMode("confirm");
    } else if (mode === "confirm") {
      if (value !== firstPin) {
        fail(t("mpin_mismatch"));
        setFirstPin("");
        setMode("create");
        return;
      }
      let state: MpinState = {};
      if (serverKnows) {
        try {
          state = await api<MpinState>("/me/mpin", { method: "POST", body: { pin: value, ...(oldPin.current ? { current_pin: oldPin.current } : {}) } });
        } catch (e: any) {
          setFirstPin("");
          if (e?.status === 409) {
            fail(t("mpin_login_again")); // the OTP login is too old to replace an MPIN
            setTimeout(relogin, 1800);
          } else if (oldPin.current && e?.status !== undefined && /MPIN/i.test(e?.message || "")) {
            fail(e.message); // the current MPIN was wrong, or the MPIN is locked
            oldPin.current = "";
            setMode("old");
          } else {
            fail(e?.message || "Could not save. Try again.");
            setMode("create");
          }
          return;
        }
      }
      const wasChanging = changing;
      oldPin.current = "";
      await saveLocal(value, state);
      onUnlocked();
      if (state.redeem_hold_until) {
        toast("success", t("mpin_set_done"), "For your safety, redemption at the store is paused for 24 hours after a forgotten MPIN is replaced.");
      } else if (wasChanging) {
        toast("success", t("mpin_set_done"));
      }
      // Offer Face ID / fingerprint right after creating the MPIN (a screen with Enable / Skip, not a sudden system prompt)
      if (!wasChanging) maybeOfferBio();
    } else if (mode === "ask") {
      const a = askRef.current;
      if (!a) return setMode("none");
      try {
        const out = await a.run(value);
        askRef.current = null;
        setMode("none");
        a.resolve(out);
      } catch (e: any) {
        const wrong = (e?.status === 400 && /^Incorrect MPIN/.test(e?.message || "")) || e?.status === 423;
        if (wrong) return fail(e.message); // stay on the pad for another try (or Cancel)
        askRef.current = null;
        setMode("none");
        a.reject(e);
      }
    }
  };

  const creating = mode === "create" || mode === "confirm";
  const title = mode === "unlock" ? t("unlock_title") : mode === "server" ? t("welcome_back") : mode === "ask" ? askText.title || t("confirm_with_mpin")
    : changing ? t("change_mpin") : t("secure_vault");
  const sub = mode === "unlock" ? t("enter_mpin") : mode === "server" ? t("enter_existing_mpin") : mode === "ask" ? askText.sub || t("enter_mpin_continue")
    : mode === "old" ? t("enter_current_mpin") : mode === "confirm" ? t("confirm_mpin") : changing || forgotRef.current ? t("new_mpin") : t("set_mpin");

  return (
    <Ctx.Provider value={{ hasPin: !!pin, bioEnabled, bioSupported, setBioEnabled, bioType, refreshBio, startChangePin, withMpin, ready: mode === "none" && !offer }}>
      <View style={{ flex: 1 }}>{children}</View>
      {mode !== "none" && token ? (
        <LockScreen
          mode={mode}
          title={title}
          sub={sub}
          hint={creating && !changing ? t("mpin_hint") : ""}
          notice={mode === "create" ? notice : ""}
          lockIcon={!creating}
          countAttempts={mode === "unlock" || mode === "old"}
          bioEnabled={bioEnabled && mode === "unlock"}
          bioKind={bioType}
          onSubmit={onSubmit}
          onBiometric={async () => {
            if (await biometricPrompt()) onUnlocked();
          }}
          onForgot={mode === "unlock" || mode === "server" ? onForgot : undefined}
          onCancel={mode === "ask" || changing ? onCancel : undefined}
          onTooManyTries={relogin}
        />
      ) : null}
      {offer && mode === "none" && token ? (
        <BiometricOffer
          kind={bioType}
          busy={offerBusy}
          onEnable={async () => {
            setOfferBusy(true);
            const ok = await setBioEnabled(true);
            setOfferBusy(false);
            if (ok) {
              haptic.success();
              toast("success", `${bioLabel(bioType)} is on`, "Use it to open the app next time");
              closeOffer();
            }
          }}
          onSkip={closeOffer}
        />
      ) : null}
    </Ctx.Provider>
  );
}

function LockScreen({ mode, title, sub, hint, notice, lockIcon, countAttempts, bioEnabled, bioKind, onSubmit, onBiometric, onForgot, onCancel, onTooManyTries }: {
  mode: Mode;
  title: string;
  sub: string;
  hint: string;
  /** Shown in place of an error until the customer types (why they are asked to choose a new MPIN). */
  notice: string;
  lockIcon: boolean;
  /** Wrong tries are counted here only when this phone checks the MPIN itself; otherwise the server counts. */
  countAttempts: boolean;
  bioEnabled: boolean;
  bioKind: BioKind;
  onSubmit: (pin: string, fail: (msg: string) => void) => void | Promise<void>;
  onBiometric: () => void;
  onForgot?: () => void;
  onCancel?: () => void;
  onTooManyTries: () => void;
}) {
  useNoScreenshot("mpin-lock");
  const BioIcon = bioKind === "lock" ? Smartphone : bioKind === "face" || (bioKind === "both" && Platform.OS === "ios") ? ScanFace : Fingerprint;
  const insets = useSafeAreaInsets();
  const { tenantName } = useApp();
  const [value, setValue] = useState("");
  const [err, setErr] = useState("");
  const [attempts, setAttempts] = useState(0);
  const [busy, setBusy] = useState(false); // the server is checking: no more digits until it answers

  useEffect(() => {
    setValue("");
    setBusy(false);
    setErr((e) => (mode === "create" || mode === "old" ? e : ""));
  }, [mode]);

  useEffect(() => {
    if (bioEnabled) {
      const id = setTimeout(onBiometric, 350);
      return () => clearTimeout(id);
    }
  }, [bioEnabled]); // eslint-disable-line react-hooks/exhaustive-deps

  const shake = useRef(new Animated.Value(0)).current;
  const runShake = () => {
    shake.setValue(0);
    Animated.sequence([
      Animated.timing(shake, { toValue: 1, duration: 50, easing: Easing.linear, useNativeDriver: true }),
      Animated.timing(shake, { toValue: -1, duration: 70, easing: Easing.linear, useNativeDriver: true }),
      Animated.timing(shake, { toValue: 0.75, duration: 60, easing: Easing.linear, useNativeDriver: true }),
      Animated.timing(shake, { toValue: -0.5, duration: 55, easing: Easing.linear, useNativeDriver: true }),
      Animated.timing(shake, { toValue: 0.25, duration: 45, easing: Easing.linear, useNativeDriver: true }),
      Animated.timing(shake, { toValue: 0, duration: 40, easing: Easing.linear, useNativeDriver: true }),
    ]).start();
  };
  const shakeX = shake.interpolate({ inputRange: [-1, 1], outputRange: [-14, 14] });

  const del = () => {
    if (!value.length || busy) return;
    haptic.del();
    setValue((v) => v.slice(0, -1));
  };

  const press = (d: string) => {
    if (value.length >= 4 || busy) return;
    haptic.tap();
    const next = value + d;
    setValue(next);
    setErr("");
    if (next.length === 4) {
      setBusy(true);
      setTimeout(async () => {
        try {
          await onSubmit(next, (msg) => {
            haptic.error();
            runShake();
            setValue("");
            if (countAttempts) {
              const a = attempts + 1;
              setAttempts(a);
              if (a >= MAX_ATTEMPTS) {
                onTooManyTries();
                return;
              }
              setErr(`${msg} · ${MAX_ATTEMPTS - a} ${t("attempts_left")}`);
            } else {
              setErr(msg);
            }
          });
        } finally {
          setBusy(false);
        }
      }, 120);
    }
  };

  const footer = onForgot ? "forgot" : onCancel ? "cancel" : "";
  const rows = [["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"], [bioEnabled ? "bio" : "", "0", "del"]];

  // Keypad sized dynamically from the real screen width & remaining vertical space so it ALWAYS renders
  // a perfectly centred 3 x 4 grid on every iOS & Android phone (320px iPhone SE, budget Androids,
  // "Display size: Large/Largest", notch / Dynamic Island, 3-button nav bar, tablets, split screen).
  const { width: W, height: H } = useWindowDimensions();
  const availH = Math.max(360, H - insets.top - insets.bottom);
  const veryCompact = availH < 560;
  const compact = availH < 680;
  const padW = Math.min(W, 400); // tablets: keep the keypad phone-sized and centred
  const sideMargin = W < 360 ? 20 : 28;
  const colGap = Math.round(Math.max(10, Math.min(26, padW * 0.058)));
  const byWidth = (padW - sideMargin * 2 - colGap * 2) / 3;
  // Estimate header + footer budget so 4 keypad rows never clip off-screen
  const topPad = veryCompact ? 8 : compact ? 14 : 26;
  const botPad = veryCompact ? 8 : compact ? 12 : 18;
  const headerEst = veryCompact ? 175 : compact ? 225 : (hint ? 295 : 265);
  const footerEst = footer ? 44 : (veryCompact ? 8 : 28);
  const keypadBudgetH = Math.max(210, availH - topPad - botPad - headerEst - footerEst);
  const rawRowGap = veryCompact ? 8 : compact ? 10 : 14;
  const byHeight = (keypadBudgetH - rawRowGap * 3) / 4;
  const keySize = Math.round(Math.max(46, Math.min(76, byWidth, byHeight)));
  const rowGap = Math.round(Math.max(8, Math.min(16, keySize * 0.2)));
  const keypadWidth = keySize * 3 + colGap * 2;

  return (
    <View style={[StyleSheet.absoluteFill, styles.root]} testID="app-lock">
      <GlassBackdrop />
      <ScrollView
        bounces={false}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "space-between",
          paddingTop: insets.top + topPad,
          paddingBottom: insets.bottom + botPad,
        }}
      >
        <View style={{ alignItems: "center", paddingHorizontal: 20 }}>
          <LogoMark size={veryCompact ? 38 : compact ? 46 : 56} />
          <Text style={[styles.store, veryCompact && { fontSize: 13, marginTop: 6 }]} numberOfLines={1} maxFontSizeMultiplier={1.15}>{tenantName || "Digital Gold"}</Text>
          {!veryCompact ? (
            <View style={[styles.iconWrap, compact && { width: 38, height: 38, borderRadius: 13, marginTop: 12 }]}>
              {lockIcon ? <LockKeyhole size={compact ? 18 : 20} color={colors.gold} strokeWidth={1.8} /> : <ShieldCheck size={compact ? 18 : 20} color={colors.gold} strokeWidth={1.8} />}
            </View>
          ) : null}
          <Text style={[styles.title, veryCompact && { fontSize: 19, marginTop: 8 }]} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.15}>{title}</Text>
          <Text style={[styles.sub, veryCompact && { fontSize: 13 }]} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.15}>{sub}</Text>
          {hint && !compact ? <Text style={styles.hint} numberOfLines={2} maxFontSizeMultiplier={1.15}>{hint}</Text> : null}
          <Animated.View style={[styles.dots, veryCompact ? { marginTop: 12, gap: 14 } : compact ? { marginTop: 16 } : null, { transform: [{ translateX: shakeX }] }]} testID="pin-dots">
            {[0, 1, 2, 3].map((i) => (
              <View key={i} style={[styles.dot, veryCompact && { width: 14, height: 14, borderRadius: 7 }, i < value.length && styles.dotOn]} />
            ))}
          </Animated.View>
          <Text style={[styles.err, veryCompact && { marginTop: 8, minHeight: 16 }, busy && !err ? { color: colors.muted } : null]} maxFontSizeMultiplier={1.15} testID="pin-message">
            {err || (busy && !countAttempts ? t("checking") : value.length ? "" : notice)}
          </Text>
        </View>

        <View style={{ alignSelf: "center", width: keypadWidth, direction: "ltr" }}>
          {rows.map((row, r) => (
            <View key={r} style={{ flexDirection: "row", justifyContent: "space-between", direction: "ltr", marginTop: r ? rowGap : 0 }}>
              {row.map((k) => (
                // iPhone-style key: a plain filled circle (no border, no inner layers that could clip the digit),
                // answering on touch-DOWN so the tap feels instant; Delete and Biometric are bare icons like iOS.
                <Pressable
                  key={k || `blank-${r}`}
                  disabled={!k}
                  onPressIn={() => (k === "del" ? del() : k === "bio" ? haptic.tap() : k ? press(k) : undefined)}
                  onPress={() => (k === "bio" ? onBiometric() : undefined)}
                  android_disableSound
                  accessibilityRole="button"
                  accessibilityLabel={k === "del" ? "Delete" : k === "bio" ? "Unlock with biometrics" : k}
                  style={({ pressed }) => [
                    styles.key,
                    { width: keySize, height: keySize, borderRadius: keySize / 2 },
                    k === "del" || k === "bio" ? styles.keyBare : null,
                    !k && { opacity: 0 },
                    pressed && k ? (k === "del" || k === "bio" ? { opacity: 0.5 } : styles.keyDown) : null,
                  ]}
                  hitSlop={Math.max(4, Math.floor(Math.min(colGap, rowGap) / 2))}
                  testID={`pin-key-${k || "blank"}`}
                >
                  {k === "del" ? (
                    <Delete size={Math.round(keySize * 0.36)} color={colors.ink} strokeWidth={1.7} />
                  ) : k === "bio" ? (
                    <BioIcon size={Math.round(keySize * 0.42)} color={colors.ink} strokeWidth={1.6} />
                  ) : k ? (
                    <Text
                      style={[styles.keyText, { fontSize: Math.round(keySize * 0.42), lineHeight: Math.round(keySize * 0.52) }]}
                      allowFontScaling={false}
                    >
                      {k}
                    </Text>
                  ) : null}
                </Pressable>
              ))}
            </View>
          ))}
        </View>

        {footer ? (
          <Pressable onPress={footer === "forgot" ? onForgot : onCancel} style={{ alignSelf: "center", paddingVertical: veryCompact ? 8 : 12, paddingHorizontal: 16 }} testID={footer === "forgot" ? "pin-forgot" : "pin-cancel"}>
            <Text style={styles.forgot} maxFontSizeMultiplier={1.15}>{footer === "forgot" ? t("forgot_mpin") : t("cancel")}</Text>
          </Pressable>
        ) : <View style={{ height: veryCompact ? 6 : compact ? 12 : 28 }} />}
      </ScrollView>
    </View>
  );
}

const styles = themed(() => ({
  root: { zIndex: 999, elevation: 999, backgroundColor: colors.bgA, justifyContent: "space-between" },
  store: { fontFamily: fonts.semibold, fontSize: 11.5, letterSpacing: 1.8, textTransform: "uppercase", color: colors.muted, marginTop: 10 },
  iconWrap: { width: 44, height: 44, borderRadius: 15, backgroundColor: colors.layer3ActiveFill, alignItems: "center", justifyContent: "center", marginTop: 16, borderWidth: 1, borderColor: colors.layer3ActiveBorder },
  title: { fontFamily: fonts.displayBold, fontSize: 25, color: colors.ink, marginTop: 12, letterSpacing: -0.2 },
  sub: { fontFamily: fonts.medium, fontSize: 14, color: colors.muted, marginTop: 4 },
  hint: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 6, textAlign: "center", paddingHorizontal: 40 },
  dots: { flexDirection: "row", gap: 18, marginTop: 22 },
  dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: lightOr("rgba(27,26,23,0.35)", "rgba(255,255,255,0.55)") },
  dotOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  err: { fontFamily: fonts.semibold, fontSize: 13, color: colors.error, marginTop: 12, minHeight: 18, textAlign: "center" },
  key: { alignItems: "center", justifyContent: "center", backgroundColor: lightOr("rgba(27,26,23,0.07)", "rgba(255,255,255,0.13)") },
  keyBare: { backgroundColor: "transparent" },
  keyDown: { backgroundColor: lightOr("rgba(27,26,23,0.20)", "rgba(255,255,255,0.34)") },
  // Sans lining figures (the serif display face has old-style digits that hang below the line and looked cut)
  keyText: { fontFamily: fonts.medium, fontSize: 30, color: colors.ink, textAlign: "center", includeFontPadding: false, textAlignVertical: "center", fontVariant: ["lining-nums", "tabular-nums"] },
  forgot: { fontFamily: fonts.semibold, fontSize: 13, color: lightOr(colors.goldDeep, "rgba(255,255,255,0.84)") },
}));
