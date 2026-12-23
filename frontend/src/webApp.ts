/**
 * Things only the browser version of the app needs (the web app a shop gives its iPhone customers until its App Store
 * app is out). On a phone build every function here does nothing.
 *
 * A payment page or DigiLocker cannot open "inside" a browser app, and a pop-up opened after a server call is blocked
 * by Safari. So the web app goes to that page in the same window and the page brings the customer back: what was being
 * paid is remembered here, and WebReturn shows the result after the customer has unlocked the app again.
 */
import { Alert, Platform } from "react-native";

export const isWeb = Platform.OS === "web" && typeof window !== "undefined";

const PAY_KEY = "vdg_web_pay"; // also read by the server's payment pages (server.py: _pay_page)
const KYC_KEY = "vdg_web_kyc";
const REF_KEY = "vdg_web_ref";
const PAY_TTL = 45 * 60_000;

export type WebPayment = { id?: string; path: string; at: number; status?: string };

const read = <T,>(key: string): T | null => {
  try { return JSON.parse(window.localStorage.getItem(key) || "null") as T | null; } catch { return null; }
};
const write = (key: string, v: unknown) => { try { window.localStorage.setItem(key, JSON.stringify(v)); } catch {} };
const drop = (key: string) => { try { window.localStorage.removeItem(key); } catch {} };

let leaving = false;
function leaveTo(url: string) {
  leaving = true;
  window.location.assign(url);
}

/** Opens the payment page in this window. `id` = the order, so the result can be checked with the server. The payment
 *  page writes how it ended into this same record (never into the address, where an old result would stay behind). */
export function startWebPayment(url: string, id?: string) {
  write(PAY_KEY, { id, path: window.location.pathname === "/checkout" ? "/" : window.location.pathname, at: Date.now() } as WebPayment);
  leaveTo(url);
}

/** The payment this customer just came back from (once), or null. */
export function takeWebPayment(): WebPayment | null {
  if (!isWeb) return null;
  const rec = read<WebPayment>(PAY_KEY);
  drop(PAY_KEY);
  return rec && Date.now() - Number(rec.at || 0) < PAY_TTL ? rec : null;
}

export const webKycReturnUrl = () => `${window.location.origin}/kyc`;
export function startWebKyc(url: string, kid: string, kind: "aadhaar" | "bank") {
  write(KYC_KEY, { kid, kind, at: Date.now() });
  leaveTo(url);
}
export function takeWebKyc(): { kid: string; kind: "aadhaar" | "bank" } | null {
  if (!isWeb) return null;
  const rec = read<{ kid: string; kind: "aadhaar" | "bank"; at: number }>(KYC_KEY);
  drop(KYC_KEY);
  return rec?.kid && Date.now() - Number(rec.at || 0) < PAY_TTL ? rec : null;
}

/** Friend's referral code from the invite link (https://<shop web app>/?ref=CODE). */
export const webReferralCode = () => (isWeb ? read<string>(REF_KEY) || "" : "");

const ua = isWeb ? window.navigator.userAgent || "" : "";
/** iPadOS calls itself a Mac, so touch points tell them apart. */
export const isIosWeb = isWeb && (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (window.navigator.maxTouchPoints || 0) > 1));
/** Opened inside Instagram / Facebook / … : "Add to Home Screen" exists only in the real browser. */
export const isInAppBrowser = isIosWeb && /FBAN|FBAV|FB_IAB|Instagram|Line\/|Snapchat|Twitter|LinkedInApp|GSA\//.test(ua);
/** Opened from its home-screen icon. */
export const isInstalledWebApp = isWeb && ((window.navigator as any).standalone === true || !!window.matchMedia?.("(display-mode: standalone)").matches);

/**
 * Colour of what the page itself does not cover: the iPhone's status bar above the app and the edge below it.
 * The app calls this with the top colour of its background, so the status bar looks like part of the app.
 */
export function setPageEdges(color: string) {
  if (!isWeb) return;
  document.documentElement.style.backgroundColor = color;
  document.body.style.backgroundColor = color;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
  if (!isIosWeb) return;
  // iOS 26 lays a blur over the top of an installed web app unless a solid bar is fixed there; then the status bar simply
  // takes that bar's colour. This one only declares its colour (background-clip: text paints nothing). It must be over
  // 10px high, full width and the topmost thing at the top centre. A new colour gets a new bar: an old one can be kept.
  // Rules: github.com/rexdotsh/ios-pwa-top-blur
  const old = document.getElementById("vdg-top");
  const bar = document.createElement("div");
  bar.id = "vdg-top";
  bar.setAttribute("aria-hidden", "true");
  bar.style.cssText = "position:fixed;top:0;left:0;right:0;height:12px;z-index:2147483647;pointer-events:none;-webkit-background-clip:text;background-clip:text;";
  bar.style.backgroundColor = color;
  document.body.appendChild(bar);
  old?.remove();
}

type Btn = { text?: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void };

/** react-native-web's Alert.alert does nothing, so its questions ("Delete account?", "Take a photo / gallery") never appeared. */
function webAlert(title: string, message?: string, buttons?: Btn[]) {
  const list: Btn[] = buttons?.length ? buttons : [{ text: "OK" }];
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, css: string, text?: string) => {
    const n = document.createElement(tag);
    n.style.cssText = css;
    if (text) n.textContent = text; // textContent: a message can never become markup
    return n;
  };
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;";
  const wrap = el("div", "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:24px;");
  const box = el("div", `${font}background:#fff;color:#171717;border-radius:18px;max-width:340px;width:100%;padding:22px 20px 14px;box-shadow:0 20px 60px rgba(0,0,0,.3);`);
  box.setAttribute("role", "alertdialog");
  box.setAttribute("aria-modal", "true");
  box.appendChild(el("div", "font-size:17px;font-weight:700;text-align:center;", title || ""));
  if (message) box.appendChild(el("div", "font-size:14px;line-height:1.45;color:#4b5563;text-align:center;margin-top:8px;", message));
  const row = el("div", "display:flex;flex-direction:column;gap:8px;margin-top:18px;");
  const close = () => { document.removeEventListener("keydown", onKey); wrap.remove(); };
  const cancel = list.find((b) => b.style === "cancel");
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { close(); cancel?.onPress?.(); } };
  list.forEach((b) => {
    const color = b.style === "destructive" ? "#b42318" : b.style === "cancel" ? "#4b5563" : "#111827";
    const btn = el("button", `${font}min-height:46px;border:1px solid #e5e7eb;border-radius:12px;background:#fff;font-size:15px;font-weight:600;color:${color};cursor:pointer;`, b.text || "OK");
    btn.onclick = () => { close(); b.onPress?.(); };
    row.appendChild(btn);
  });
  box.appendChild(row);
  wrap.appendChild(box);
  document.body.appendChild(wrap);
  document.addEventListener("keydown", onKey);
  (row.lastChild as HTMLButtonElement | null)?.focus?.();
}

if (isWeb) {
  (Alert as any).alert = webAlert;
  if (isInstalledWebApp) {
    document.documentElement.classList.add("vdg-app"); // page height and touch rules of the installed app (server: web_app.py)
    document.addEventListener("gesturestart", (e) => e.preventDefault()); // a pinch must not zoom the whole app out of place
  }
  // The iPhone keyboard pushes the page up and sometimes leaves it there: put it back once no box is being typed in
  document.addEventListener("focusout", () => setTimeout(() => {
    const t = document.activeElement?.tagName;
    if (t !== "INPUT" && t !== "TEXTAREA" && (window.scrollY || window.scrollX)) window.scrollTo(0, 0);
  }, 120));
  // Back button from the payment page: Safari shows the frozen old page, still waiting. Start it fresh instead.
  window.addEventListener("pageshow", (e) => { if (e.persisted && leaving) window.location.reload(); });
  // A screen's code is loaded when it is first opened. After an update the old file is gone: load the new version once.
  window.addEventListener("error", (e) => {
    const src = (e.target as HTMLScriptElement | null)?.src || "";
    if (!src.includes("/_expo/static/")) return;
    try {
      if (Date.now() - Number(window.sessionStorage.getItem("vdg_reloaded") || 0) < 60_000) return;
      window.sessionStorage.setItem("vdg_reloaded", String(Date.now()));
      window.location.reload();
    } catch {}
  }, true);
  try {
    const q = new URLSearchParams(window.location.search);
    const ref = (q.get("ref") || "").trim();
    if (/^[A-Za-z0-9]{4,20}$/.test(ref)) write(REF_KEY, ref.toUpperCase());
  } catch {}
}
