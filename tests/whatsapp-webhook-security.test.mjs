import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { isValidWhatsAppMetaSignature } from '../api/_utils/whatsappWebhookSecurity.ts';

test('rechaza el webhook si falta el secreto, la firma o el cuerpo original', () => {
  const body = Buffer.from('{"entry":[]}');
  assert.equal(isValidWhatsAppMetaSignature(undefined, 'sha256=abc', body), false);
  assert.equal(isValidWhatsAppMetaSignature('synthetic-secret', '', body), false);
  assert.equal(isValidWhatsAppMetaSignature('synthetic-secret', 'sha256=abc', undefined), false);
});

test('acepta solo el HMAC SHA-256 del cuerpo exacto', () => {
  const secret = 'synthetic-meta-secret';
  const body = Buffer.from('{"entry":[{"id":"synthetic"}]}');
  const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

  assert.equal(isValidWhatsAppMetaSignature(secret, signature, body), true);
  assert.equal(isValidWhatsAppMetaSignature(secret, signature, Buffer.from('{"entry":[]}')), false);
  assert.equal(isValidWhatsAppMetaSignature(secret, 'sha256=invalid', body), false);
});
