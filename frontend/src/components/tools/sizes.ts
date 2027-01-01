/**
 * Ring & bangle size reference data + conversions used by the Jewellery Tools.
 *
 * Ring sizes
 *  - Indian size N = inner circumference of (40 + N) mm, as in ISO 8653: size 12 = 52 mm = 16.6 mm across, and every size
 *    adds 1 mm of circumference (0.32 mm of diameter). Checked on 1 Jan 2027 against the charts of nivara.diamonds and
 *    sizechart.com. An older table of rounded diameters ran ahead of this and showed big fingers one size too small.
 *  - US / Canada: inner diameter (mm) = 11.63 + 0.8128 × size  (ISO-aligned US formula).
 *  - UK / Australia: inner circumference A = 37.8 mm, each letter adds ~1.276 mm (Z = 69.7 mm).
 *
 * Bangle sizes
 *  - Written the way a shop's bangle gauge prints it: "2.6" is 2 inches and 6/16 of an inch (NOT 2.6 inches), so the inner
 *    diameter is 2.375 in = 60.3 mm; 2.10 is 2 10/16 in = 66.7 mm. Below 2.0 come 1.15, 1.14, 1.13 and 1.12.
 */

export const MM_PER_INCH = 25.4;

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

export const RING_SIZES = 30;

export const RING_TABLE: RingRow[] = Array.from({ length: RING_SIZES }, (_, i) => {
  const circumference = 41 + i;
  const d = diameterFromCircumference(circumference);
  return { indian: i + 1, diameter: round1(d), circumference, us: usRingSize(d), uk: ukRingSize(d) };
});

export const RING_MIN_MM = 11.5;
export const RING_MAX_MM = 24.5;

/** Nearest Indian ring size for a diameter. Size is null outside the 1-30 chart. */
export function indianRingSize(d: number): { size: number | null; label: string } {
  const n = Math.round(circumferenceFromDiameter(d) - 40);
  if (n < 1) return { size: null, label: "Below 1" };
  if (n > RING_SIZES) return { size: null, label: `Above ${RING_SIZES}` };
  return { size: n, label: String(n) };
}

// ---------------------------------------------------------------- Bangles

export type BangleRow = { size: string; sixteenths: number; diameter: number; inches: number; circumference: number; fit: string };

const BANGLE_FIT = (n: number) =>
  n < 0 ? "Kids" : n <= 1 ? "Kids / very small" : n <= 3 ? "Small" : n <= 5 ? "Small–Medium" : n <= 7 ? "Medium" : n <= 9 ? "Medium–Large" : n <= 11 ? "Large" : "Extra large";

/** 1.12 to 2.14, as on a shop's gauge. `sixteenths` counts from 2 inches, so 1.12 is -4. */
export const BANGLE_TABLE: BangleRow[] = Array.from({ length: 19 }, (_, i) => {
  const n = i - 4;
  const inches = 2 + n / 16;
  const diameter = inches * MM_PER_INCH;
  return {
    size: n < 0 ? `1.${16 + n}` : `2.${n}`,
    sixteenths: n,
    inches,
    diameter: round1(diameter),
    circumference: round1(circumferenceFromDiameter(diameter)),
    fit: BANGLE_FIT(n),
  };
});

export const BANGLE_MIN_MM = 43;
export const BANGLE_MAX_MM = 75;

/** Nearest Indian bangle size for an inner diameter (mm). */
export function nearestBangle(d: number): { row: BangleRow | null; label: string } {
  const n = Math.round((d / MM_PER_INCH - 2) * 16);
  if (n < -4) return { row: null, label: "Below 1.12" };
  if (n > 14) return { row: null, label: "Above 2.14" };
  const row = BANGLE_TABLE[n + 4];
  return { row, label: row.size };
}

/**
 * Recommended bangle from the hand measurement (circumference around the widest part of the
 * hand with the thumb tucked in, in mm). The bangle's inner circumference must be at least the
 * compressed hand measurement, so we pick the smallest size whose inner circumference ≥ hand.
 */
export function bangleForHand(handCircMm: number): { row: BangleRow | null; label: string; neededDiameter: number } {
  const neededDiameter = diameterFromCircumference(handCircMm);
  const row = BANGLE_TABLE.find((r) => r.circumference >= handCircMm - 0.5) || null;
  if (!row) return { row: null, label: "Above 2.14 (custom size)", neededDiameter };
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
