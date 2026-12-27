export function trustedDomainId(handler: { domain?: any }): string {
  const domainId = String(handler.domain?._id || '').trim();
  if (!domainId) throw new Error('缺少可信的域上下文');
  return domainId;
}
