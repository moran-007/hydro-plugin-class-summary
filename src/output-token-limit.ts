/** Zero means no client-supplied generation limit, not max_tokens: 0. */
export function outputTokenLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') return 0;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error('输出 Token 上限须为非负整数；0 表示关闭');
  return number;
}

// Accounting estimate only. Never sent as a model generation parameter.
export const UNLIMITED_OUTPUT_RESERVATION_TOKENS = 32768;
