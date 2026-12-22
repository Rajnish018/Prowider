import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createLeadSchema,
  normalizeMobile,
  webhookEventSchema,
} from '../src/lib/validation.ts';
import {
  signWebhookPayload,
  verifyWebhookSignature,
} from '../src/lib/webhook-signature.ts';

test('normalizeMobile normalizes Indian and international phone formats', () => {
  assert.equal(normalizeMobile('9876543210'), '+919876543210');
  assert.equal(normalizeMobile('+91 99999 99999'), '+919999999999');
  assert.equal(normalizeMobile('91-81234-56789'), '+918123456789');
  assert.equal(normalizeMobile('09876543210'), '+919876543210');
  assert.equal(normalizeMobile('(+91) 70000 12345'), '+917000012345');
  assert.equal(normalizeMobile('+1 555 123 4567'), '+15551234567');
  assert.equal(normalizeMobile('+44 20 7946 0958'), '+442079460958');
  assert.equal(normalizeMobile('0044 20 7946 0958'), '+442079460958');
});

test('normalizeMobile rejects invalid phone formats', () => {
  assert.equal(normalizeMobile('12345'), null);
  assert.equal(normalizeMobile('512345'), null);
  assert.equal(normalizeMobile('+123'), null);
  assert.equal(normalizeMobile('98765abc10'), null);
  assert.equal(normalizeMobile(''), null);
});

test('createLeadSchema rejects missing service and unknown privilege escalation fields', () => {
  const missingService = createLeadSchema.safeParse({
    customerName: 'Demo Customer',
    mobile: '9876543210',
    city: 'Surat',
    description: 'Need home shifting quotation next week.',
  });
  assert.equal(missingService.success, false);

  const extraField = createLeadSchema.safeParse({
    customerName: 'Demo Customer',
    mobile: '9876543210',
    city: 'Surat',
    serviceId: 1,
    description: 'Need home shifting quotation next week.',
    status: 'ALLOCATED',
  });
  assert.equal(extraField.success, false);
});

test('webhook signature verification validates raw bytes and rejects tampering and stale timestamps', () => {
  const secret = 'test-secret-key-with-sufficient-entropy-123456';
  const payload = JSON.stringify({
    eventId: 'evt_123456',
    type: 'payment.succeeded',
    paymentId: '11111111-1111-4111-8111-111111111111',
    providerId: 1,
    gatewayPaymentId: 'sim_abc123',
    amountMinor: 99900,
    currency: 'INR',
  });
  const rawBody = Buffer.from(payload, 'utf8');
  const now = 1766400000;
  const signed = signWebhookPayload(rawBody, now, secret);

  // Valid
  const okRes = verifyWebhookSignature(rawBody, signed.timestamp, signed.signature, {
    nowSeconds: now + 30,
    secret,
  });
  assert.equal(okRes.ok, true);

  // Tampered bytes
  const tamperedBody = Buffer.from(payload.replace('99900', '100'), 'utf8');
  const tamperedRes = verifyWebhookSignature(tamperedBody, signed.timestamp, signed.signature, {
    nowSeconds: now + 30,
    secret,
  });
  assert.equal(tamperedRes.ok, false);

  // Stale timestamp (> 300s)
  const staleRes = verifyWebhookSignature(rawBody, signed.timestamp, signed.signature, {
    nowSeconds: now + 301,
    secret,
  });
  assert.equal(staleRes.ok, false);

  // Wrong secret
  const wrongSecretRes = verifyWebhookSignature(rawBody, signed.timestamp, signed.signature, {
    nowSeconds: now,
    secret: 'different-secret-key-with-sufficient-entropy-9999',
  });
  assert.equal(wrongSecretRes.ok, false);

  // Malformed signature
  const badSigRes = verifyWebhookSignature(rawBody, signed.timestamp, 'not-hex', {
    nowSeconds: now,
    secret,
  });
  assert.equal(badSigRes.ok, false);
});

test('webhookEventSchema enforces strict allowed fields', () => {
  const valid = webhookEventSchema.safeParse({
    eventId: 'evt_123456',
    type: 'payment.succeeded',
    paymentId: '11111111-1111-4111-8111-111111111111',
    providerId: 2,
    gatewayPaymentId: 'sim_999',
    amountMinor: 99900,
    currency: 'INR',
  });
  assert.equal(valid.success, true);

  const extra = webhookEventSchema.safeParse({
    eventId: 'evt_123456',
    type: 'payment.succeeded',
    paymentId: '11111111-1111-4111-8111-111111111111',
    providerId: 2,
    gatewayPaymentId: 'sim_999',
    amountMinor: 99900,
    currency: 'INR',
    quotaOverride: 999,
  });
  assert.equal(extra.success, false);
});
