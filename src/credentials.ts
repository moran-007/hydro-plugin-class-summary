import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

function encryptionKey(encryptionSecret: string) {
  const secret = String(encryptionSecret || '');
  if (!secret) throw new Error('请先配置 credentialEncryptionSecret，再从插件页面保存 API Key');
  if (secret.length < 24) throw new Error('credentialEncryptionSecret 至少 24 个字符');
  return createHash('sha256').update(secret, 'utf8').digest();
}

export function encryptApiKey(apiKey: string, encryptionSecret: string): string {
  const value = String(apiKey || '').trim();
  if (!value) throw new Error('API Key 不能为空');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(encryptionSecret), iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

export function decryptApiKey(payload: string, encryptionSecret: string): string {
  try {
    const [version, ivText, tagText, ciphertextText] = String(payload || '').split(':');
    if (version !== 'v1' || !ivText || !tagText || !ciphertextText) throw new Error('invalid payload');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(encryptionSecret), Buffer.from(ivText, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextText, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new Error('无法解密 API Key，请检查 credentialEncryptionSecret 是否发生变化');
  }
}
