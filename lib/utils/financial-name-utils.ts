const ENGLISH_MONTH_ABBREVIATIONS = [
  'jan', 'feb', 'mar', 'apr', 'may', 'jun',
  'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
] as const;

export function buildFinancialPeriodName(station: string, year: number, month: number): string {
  const monthTag = ENGLISH_MONTH_ABBREVIATIONS[month - 1];
  if (!monthTag) throw new Error('month must be an integer from 1 to 12.');
  return `${station}-${monthTag}-${String(year).slice(-2)}`;
}
