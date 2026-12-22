import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

declare global {
  var _prowiderWebhookSecret: string | undefined;
}

const MAX_TIMESTAMP_SKEW_SECONDS = 300;
const HEX_64_REGEX = /^[0-9a-f]{64}$/;

/**
 * Reads PAYMENT_WEBHOOK_SECRET from environment. If unset in local/preview,
 * generates an ephemeral CSPRNG secret held strictly in server memory (never
 * exposed to the browser and never hardcoded).
 */
export function getWebhookSecret(): string {
  const configured = process.env['PAYMENT_WEBHOOK_SECRET']?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('PAYMENT_WEBHOOK_SECRET must be configured in production.');
  }
  if (!global._prowiderWebhookSecret) {
    global._prowiderWebhookSecret = randomBytes(32).toString('hex');
  }
  return global._prowiderWebhookSecret;
}

export function sha256Hex(rawBody: Buffer): string {
  return createHash('sha256').update(rawBody).digest('hex');
}

export function signWebhookPayload(
  rawBody: Buffer,
  timestampSeconds: number,
  secret: string = getWebhookSecret(),
): { timestamp: string; signature: string } {
  const timestamp = String(timestampSeconds);
  const hmac = createHmac('sha256', secret);
  hmac.update(`${timestamp}.`);
  hmac.update(rawBody);
  return {
    timestamp,
    signature: hmac.digest('hex'),
  };
}

export type SignatureVerificationResult =
  | { ok: true; payloadHash: string; timestampSeconds: number }
  | { ok: false; code: string; message: string };

export function verifyWebhookSignature(
  rawBody: Buffer,
  timestampHeader: string | undefined,
  signatureHeader: string | undefined,
  options?: { nowSeconds?: number; secret?: string },
): SignatureVerificationResult {
  if (!timestampHeader || !/^\d+$/.test(timestampHeader.trim())) {
    return {
      ok: false,
      code: 'INVALID_WEBHOOK_TIMESTAMP',
      message: 'Missing or malformed X-Webhook-Timestamp header.',
    };
  }

  const timestampSeconds = Number(timestampHeader.trim());
  if (!Number.isSafeInteger(timestampSeconds) || timestampSeconds <= 0) {
    return {
      ok: false,
      code: 'INVALID_WEBHOOK_TIMESTAMP',
      message: 'Invalid X-Webhook-Timestamp value.',
    };
  }

  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > MAX_TIMESTAMP_SKEW_SECONDS) {
    return {
      ok: false,
      code: 'STALE_WEBHOOK_TIMESTAMP',
      message: 'Webhook timestamp is outside the allowed 300-second window.',
    };
  }

  const normalizedSignature = signatureHeader?.trim() ?? '';
  if (!HEX_64_REGEX.test(normalizedSignature)) {
    return {
      ok: false,
      code: 'INVALID_WEBHOOK_SIGNATURE',
      message: 'Missing or malformed X-Webhook-Signature header.',
    };
  }

  const secret = options?.secret ?? getWebhookSecret();
  const expectedHex = signWebhookPayload(rawBody, timestampSeconds, secret).signature;
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(normalizedSignature, 'hex');

  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    return {
      ok: false,
      code: 'INVALID_WEBHOOK_SIGNATURE',
      message: 'Webhook signature verification failed.',
    };
  }

  return {
    ok: true,
    payloadHash: sha256Hex(rawBody),
    timestampSeconds,
  };
}
