import { createHmac, timingSafeEqual } from 'node:crypto';

export function isValidWhatsAppMetaSignature(
  appSecret: unknown,
  signature: unknown,
  rawBody: Uint8Array | undefined
): boolean {
  const secret = typeof appSecret === 'string' ? appSecret.trim() : '';
  const suppliedSignature = typeof signature === 'string' ? signature : '';
  if (!secret || !suppliedSignature || !rawBody) return false;

  const expectedSignature = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const providedBuffer = Buffer.from(suppliedSignature);
  const expectedBuffer = Buffer.from(expectedSignature);
  return providedBuffer.length === expectedBuffer.length && timingSafeEqual(providedBuffer, expectedBuffer);
}
