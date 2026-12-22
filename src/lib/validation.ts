import { z } from 'zod';

/**
 * Normalizes phone numbers to a canonical E.164-style format.
 * International entries require their country calling code (for example +44 or
 * +1). A bare 10-digit Indian mobile number remains supported for backwards
 * compatibility and is normalized with +91.
 */
export function normalizeMobile(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^[+\d\s\-()]+$/.test(trimmed)) return null;

  const compact = trimmed.replace(/[\s\-()]/g, '');
  if ((compact.match(/\+/g) ?? []).length > 1 || (compact.includes('+') && !compact.startsWith('+'))) {
    return null;
  }

  let digits = compact.replace(/^\+/, '');
  if (digits.startsWith('00')) digits = digits.slice(2);

  // Preserve the original India-focused convenience for an unprefixed mobile.
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^0[6-9]\d{9}$/.test(digits)) return `+91${digits.slice(1)}`;

  // E.164 allows 7–15 significant digits and no leading zero country code.
  if (!/^[1-9]\d{6,14}$/.test(digits)) return null;
  return `+${digits}`;
}

export const createLeadSchema = z
  .object({
    customerName: z
      .string()
      .trim()
      .min(2, 'Customer name must be at least 2 characters.')
      .max(100, 'Customer name must be at most 100 characters.'),
    mobile: z
      .string()
      .trim()
      .min(7, 'Enter a valid phone number.')
      .max(25, 'Phone number is too long.')
      .refine((v) => normalizeMobile(v) !== null, {
        message: 'Enter a valid phone number with a country code (for example +1 or +91).',
      }),
    city: z
      .string()
      .trim()
      .min(2, 'City must be at least 2 characters.')
      .max(100, 'City must be at most 100 characters.'),
    serviceId: z
      .number()
      .int('Select a valid service.')
      .min(1, 'Please select a service.')
      .max(3, 'Please select a valid service.'),
    description: z
      .string()
      .trim()
      .min(10, 'Description must be at least 10 characters.')
      .max(1000, 'Description must be at most 1000 characters.'),
  })
  .strict();

export const subscribeSchema = z
  .object({
    providerId: z.number().int().min(1).max(8),
  })
  .strict();

export const toggleProviderSchema = z
  .object({
    isActive: z.boolean(),
  })
  .strict();

export const testLeadsSchema = z
  .object({
    count: z.union([z.literal(1), z.literal(10), z.literal(20)]),
    serviceId: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    mode: z.enum(['unique', 'duplicate']).optional().default('unique'),
  })
  .strict();

export const testPaymentsSchema = z
  .object({
    providerId: z.number().int().min(1).max(8),
    scenario: z.enum(['success', 'failure', 'duplicate', 'invalid-signature']),
  })
  .strict();

export const webhookEventSchema = z
  .object({
    eventId: z.string().trim().min(5).max(120),
    type: z.enum(['payment.succeeded', 'payment.failed']),
    paymentId: z.string().uuid(),
    providerId: z.number().int().min(1).max(8),
    gatewayPaymentId: z.string().trim().min(3).max(120),
    amountMinor: z.number().int().positive(),
    currency: z.string().trim().min(3).max(10),
  })
  .strict();

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

export const providerLeadsQuerySchema = z.object({
  search: z.string().trim().max(120).optional().default(''),
  serviceId: z.union([z.coerce.number().int().min(1).max(3), z.literal('')]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

export const notificationsQuerySchema = z.object({
  status: z.enum(['ALL', 'PENDING', 'FAILED', 'SENT']).optional().default('ALL'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

export function zodFieldErrors(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : 'form';
    if (!fields[key]) {
      fields[key] = issue.message;
    }
  }
  return fields;
}

export const uuidParamSchema = z.string().uuid();
