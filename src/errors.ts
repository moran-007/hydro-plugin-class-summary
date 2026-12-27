export function safePublicError(error: unknown, fallback = '操作失败，请检查配置后重试'): string {
  const message = String((error as any)?.message || error || fallback)
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  return message || fallback;
}
