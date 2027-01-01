/**
 * SIP projection maths, shared by the SIP screen and the SIP calculator.
 *
 * These are ILLUSTRATIONS, not promises: the metal's price can go up or down. The UI must always show the assumed
 * yearly growth next to the numbers, together with the "not guaranteed" note (store policy for finance apps).
 */
/** The part of an instalment that buys metal: GST (3% of the metal value) is inside every instalment */
export const SIP_NET = 1 / 1.03;
export const SIP_PER_YEAR = { daily: 365, weekly: 52, monthly: 12 } as const;
export type SipFreq = keyof typeof SIP_PER_YEAR;

/** Assumed yearly price growth shown by default. The customer can change it in the calculator. */
export const SIP_DEFAULT_RETURN = 12;
export const SIP_RETURN_CHOICES = [8, 10, 12, 15];
export const SIP_YEAR_CHOICES = [1, 3, 5, 10];

export type SipProjection = {
  /** total money paid (all instalments, GST included) */
  invested: number;
  /** GST inside that amount */
  gst: number;
  /** what the metal bought could be worth at the end, at the assumed growth */
  value: number;
  /** value - invested (can be negative for short periods, because of GST) */
  gain: number;
  instalments: number;
};

const r0 = (n: number) => Math.round(n);

/** Dates a customer can choose for a monthly SIP: 1 to 25 (server: SIP_LAST_DAY explains why not later). */
export const SIP_LAST_DAY = 25;
export const SIP_COMMON_DAYS = [1, 5, 7, 10, 15, 20, 25];
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]; // 0 = Monday, as on the server

export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"}`;

/** "on the 5th of every month" / "every Monday"; "" when no date was chosen */
export function sipDayText(freq: string, day?: number | null): string {
  if (day === null || day === undefined) return "";
  if (freq === "monthly") return `on the ${ordinal(day)} of every month`;
  return freq === "weekly" && WEEKDAYS[day] ? `every ${WEEKDAYS[day]}` : "";
}

/** First automatic debit after today's joining payment: the chosen date in the NEXT month (or week), 10 am Indian time.
 *  Same rule as _sip_first_debit on the server. */
export function firstSipDebit(freq: "weekly" | "monthly", day: number, now = new Date()): Date {
  const ist = new Date(now.getTime() + 330 * 60000); // its UTC fields read as Indian time
  const [y, m, d] = [ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()];
  const utc = freq === "monthly" ? Date.UTC(y, m + 1, day, 4, 30) : Date.UTC(y, m, d + 7 - ((ist.getUTCDay() + 6) % 7) + day, 4, 30);
  return new Date(utc);
}

/**
 * amount: one instalment (₹, GST included) · years: whole years · annualPct: assumed yearly growth of the metal price
 * stepUpPct: how much the instalment is raised every year (0 = same amount throughout).
 * Each instalment buys metal on its own date and then grows at the assumed rate until the end (compounded per instalment
 * period, the standard SIP formula).
 */
export function sipProjection(amount: number, freq: SipFreq, years: number, annualPct: number, stepUpPct = 0): SipProjection {
  const n = SIP_PER_YEAR[freq];
  const y = Math.max(0, Math.min(40, Math.floor(years || 0)));
  const a = Math.max(0, amount || 0);
  const i = Math.pow(1 + Math.max(-99, annualPct || 0) / 100, 1 / n) - 1;
  let value = 0;
  let invested = 0;
  let inst = a;
  for (let yr = 0; yr < y; yr++) {
    for (let k = 0; k < n; k++) {
      value = (value + inst * SIP_NET) * (1 + i);
      invested += inst;
    }
    inst *= 1 + Math.max(0, stepUpPct || 0) / 100;
  }
  return { invested: r0(invested), gst: r0(invested * (1 - SIP_NET)), value: r0(value), gain: r0(value - invested), instalments: y * n };
}

/** Value at the end of every year, for the year-by-year table. */
export function sipYearly(amount: number, freq: SipFreq, years: number, annualPct: number, stepUpPct = 0) {
  const out: { year: number; invested: number; value: number }[] = [];
  for (let y = 1; y <= Math.min(40, Math.floor(years || 0)); y++) {
    const p = sipProjection(amount, freq, y, annualPct, stepUpPct);
    out.push({ year: y, invested: p.invested, value: p.value });
  }
  return out;
}

/** ₹12,34,567 → "₹12.35 L" style short money for tight tiles. */
export function shortInr(n: number) {
  const v = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (v >= 1e7) return `${sign}₹${(v / 1e7).toFixed(2)} Cr`;
  if (v >= 1e5) return `${sign}₹${(v / 1e5).toFixed(2)} L`;
  return `${sign}₹${Math.round(v).toLocaleString("en-IN")}`;
}
