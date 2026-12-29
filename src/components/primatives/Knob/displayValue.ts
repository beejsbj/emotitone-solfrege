const NUMERIC_DISPLAY = /^(\s*±?)([+-]?(?:\d+\.?\d*|\.\d+))(\s*[A-Za-z%°].*|\s*)$/;
const SCIENTIFIC_DISPLAY = /^\s*±?[+-]?(?:\d+\.?\d*|\.\d+)[eE][+-]?\d+/;

/**
 * Keep a formatter's semantic output while hiding floating-point noise.
 * This is display-only: interaction values, emitted values, and persistence
 * continue to use the full underlying number.
 */
export function formatKnobDisplayValue(value: string | number): string {
  const formatted = String(value);
  if (SCIENTIFIC_DISPLAY.test(formatted)) return formatted;

  const match = formatted.match(NUMERIC_DISPLAY);

  // Leave the formatter's spelling alone unless it exceeds the two-place cap.
  if (!match || !/\.\d{3}/.test(match[2])) return formatted;

  const numericValue = Number(match[2]);
  if (!Number.isFinite(numericValue)) return formatted;

  const explicitPlus = match[2].startsWith("+") ? "+" : "";
  // Fixed-width output can include padding. A raw decimal such as
  // 0.30000000000000004 should still read as 0.3.
  const capped = numericValue.toFixed(2);
  const roundedValue = match[2].endsWith("0") ? capped : Number(capped).toString();
  return `${match[1]}${explicitPlus}${roundedValue}${match[3]}`;
}
