/**
 * Money is stored as whole tetri (1 GEL = 100 tetri) so that arithmetic never
 * touches floating point. These helpers are the only places that convert.
 */

/** "19.99" (from a form) -> 1999 tetri. Throws on anything that isn't money. */
export function gelToTetri(input: string): number {
  const gel = Number(input);

  if (!Number.isFinite(gel) || gel <= 0) {
    throw new Error("Price must be a positive number");
  }

  // 19.99 * 100 is 1998.9999999999998 in binary floating point, so round.
  const tetri = Math.round(gel * 100);

  if (!Number.isSafeInteger(tetri)) {
    throw new Error("Price is too large");
  }

  return tetri;
}

/** 1999 tetri -> "19.99 ₾", for display only. */
export function formatTetri(tetri: number): string {
  return `${(tetri / 100).toFixed(2)} ₾`;
}
