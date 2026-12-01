/**
 * Ring & bangle size reference data + conversions used by the Jewellery Tools.
 *
 * Ring sizes
 *  - Indian sizes 1–30 follow the standard chart used by Indian jewellers (CaratLane / Tanishq style):
 *    size 1 = 13.0 mm inner diameter, each size adds roughly 1/3 mm of diameter (~1 mm of circumference).
 *  - US / Canada: inner diameter (mm) = 11.63 + 0.8128 × size  (ISO-aligned US formula).
 *  - UK / Australia: inner circumference A = 37.8 mm, each letter adds ~1.276 mm (Z = 69.7 mm).
 *
 * Bangle sizes
 *  - Indian bangle size "2-N" means an inner diameter of 2 + N/16 inches (2-4 = 2¼" = 57.2 mm, 2-8 = 2½" = 63.5 mm …).
 */

export const MM_PER_INCH = 25.4;

/** Indian ring size → inner diameter (mm). */
const INDIAN_RING_DIAMETERS: number[] = [
  13.0, 13.3, 13.7, 14.0, 14.3, 14.7, 15.0, 15.3, 15.7, 16.0,
  16.3, 16.7, 17.0, 17.3, 17.7, 18.0, 18.3, 18.7, 19.0, 19.3,
  19.7, 20.0, 20.3, 20.7, 21.0, 21.3, 21.7, 22.0, 22.3, 22.7,
];

export type RingRow = { indian: number; diameter: number; circumference: number; us: string; uk: string };

export const round1 = (n: number) => Math.round(n * 10) / 10;

export function circumferenceFromDiameter(d: number) {
  return d * Math.PI;
}

export function diameterFromCircumference(c: number) {
  return c / Math.PI;
}

/** US ring size (nearest half size) for an inner diameter in mm. */
export function usRingSize(d: number): string {
  const s = (d - 11.63) / 0.8128;
  if (s < -0.25) return "< 0";
  if (s > 16.25) return "> 16";
  const half = Math.max(0, Math.round(s * 2) / 2);
  return Number.isInteger(half) ? String(half) : `${Math.floor(half)}½`;
}

const UK_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** UK ring size (nearest half letter) for an inner diameter in mm. */
export function ukRingSize(d: number): string {
  const c = circumferenceFromDiameter(d);
  const i = (c - 37.8) / 1.276;
  if (i < -0.25) return "< A";
  const half = Math.round(i * 2) / 2;
  const whole = Math.floor(half);
  const isHalf = half !== whole;
  if (whole > 25) {
    const plus = whole - 25;
    return `Z+${plus}${isHalf ? "½" : ""}`;
  }
  return `${UK_LETTERS[whole]}${isHalf ? "½" : ""}`;
}

export const RING_TABLE: RingRow[] = INDIAN_RING_DIAMETERS.map((d, i) => ({
  indian: i + 1,
  diameter: d,
  circumference: round1(circumferenceFromDiameter(d)),
  us: usRingSize(d),
  uk: ukRingSize(d),
}));

export const RING_MIN_MM = 11.5;
export const RING_MAX_MM = 24.5;

/** Nearest Indian ring size for a diameter. Returns null when far outside the 1–30 chart. */
export function indianRingSize(d: number): { size: number | null; label: string } {
  const first = RING_TABLE[0];
  const last = RING_TABLE[RING_TABLE.length - 1];
  if (d < first.diameter - 0.2) return { size: null, label: "Below 1" };
  if (d > last.diameter + 0.2) return { size: null, label: "Above 30" };
  let best = first;
  for (const r of RING_TABLE) if (Math.abs(r.diameter - d) < Math.abs(best.diameter - d)) best = r;
  return { size: best.indian, label: String(best.indian) };
}

// ---------------------------------------------------------------- Bangles

export type BangleRow = { size: string; sixteenths: number; diameter: number; inches: number; circumference: number; fit: string };

const BANGLE_FIT = (n: number) =>
  n <= 1 ? "Kids / very small" : n <= 3 ? "Small" : n <= 5 ? "Small–Medium" : n <= 7 ? "Medium" : n <= 9 ? "Medium–Large" : n <= 11 ? "Large" : "Extra large";

export const BANGLE_TABLE: BangleRow[] = Array.from({ length: 15 }, (_, n) => {
  const inches = 2 + n / 16;
  const diameter = inches * MM_PER_INCH;
  return {
    size: `2-${n}`,
    sixteenths: n,
    inches,
    diameter: round1(diameter),
    circumference: round1(circumferenceFromDiameter(diameter)),
    fit: BANGLE_FIT(n),
  };
});

export const BANGLE_MIN_MM = 45;
export const BANGLE_MAX_MM = 80;

/** Nearest Indian bangle size for an inner diameter (mm). */
export function nearestBangle(d: number): { row: BangleRow | null; label: string } {
  const first = BANGLE_TABLE[0];
  const last = BANGLE_TABLE[BANGLE_TABLE.length - 1];
  if (d < first.diameter - 0.9) return { row: null, label: "Below 2-0" };
  if (d > last.diameter + 0.9) return { row: null, label: "Above 2-14" };
  let best = first;
  for (const r of BANGLE_TABLE) if (Math.abs(r.diameter - d) < Math.abs(best.diameter - d)) best = r;
  return { row: best, label: best.size };
}

/**
 * Recommended bangle from the hand measurement (circumference around the widest part of the
 * hand with the thumb tucked in, in mm). The bangle's inner circumference must be at least the
 * compressed hand measurement, so we pick the smallest size whose inner circumference ≥ hand.
 */
export function bangleForHand(handCircMm: number): { row: BangleRow | null; label: string; neededDiameter: number } {
  const neededDiameter = diameterFromCircumference(handCircMm);
  const row = BANGLE_TABLE.find((r) => r.circumference >= handCircMm - 0.5) || null;
  if (!row) return { row: null, label: "Above 2-14 (custom size)", neededDiameter };
  return { row, label: row.size, neededDiameter };
}

export function fmtInches(inches: number) {
  const whole = Math.floor(inches);
  const n = Math.round((inches - whole) * 16);
  if (n === 0) return `${whole}"`;
  // reduce the fraction
  let num = n;
  let den = 16;
  while (num % 2 === 0 && den > 1) {
    num /= 2;
    den /= 2;
  }
  return `${whole} ${num}/${den}"`;
}
