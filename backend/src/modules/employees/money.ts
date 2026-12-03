/** Money rounded to paise, immune to float dust (0.1 + 0.2 style). */
export const round2 = (n: number): number =>
  Math.round((n + (n >= 0 ? Number.EPSILON : -Number.EPSILON)) * 100) / 100;

/** Prisma Decimal arrives over JSON as a STRING: always coerce before math. */
export const num = (v: unknown): number => {
  const n = Number((v ?? 0) as any);
  return Number.isFinite(n) ? n : 0;
};
