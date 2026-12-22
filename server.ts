import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  createEnquiry,
  getDashboardSnapshot,
  getProviderLeads,
  getServices,
  listPendingLeads,
  retryPendingLead,
  toggleProviderActive,
} from './src/domain/leads.ts';
import {
  dispatchNotification,
  listNotifications,
  retryAllPendingOrFailedNotifications,
} from './src/domain/notifications.ts';
import {
  createOrGetPendingPayment,
  listRecentPaymentEvents,
  processSignedPaymentWebhook,
} from './src/domain/payments.ts';
import {
  createNotificationFailureTest,
  runInvariantDiagnostics,
  runParallelTestLeads,
  runPaymentWebhookScenario,
} from './src/domain/testing.ts';
import { AppError, extractPgCode } from './src/lib/errors.ts';
import {
  createLeadSchema,
  notificationsQuerySchema,
  paginationQuerySchema,
  providerLeadsQuerySchema,
  subscribeSchema,
  testLeadsSchema,
  testPaymentsSchema,
  toggleProviderSchema,
  uuidParamSchema,
  zodFieldErrors,
} from './src/lib/validation.ts';
import { requireAuth } from './src/middleware/auth.ts';

const PORT = Number(process.env['PORT'] ?? 3001);
const isProduction = process.env['NODE_ENV'] === 'production';
const REQUIRED_DATABASE_ENV = ['SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME'] as const;

const TRANSIENT_PG_CODES = new Set(['57P01', '57P02', '57P03', '08000', '08003', '08006', '40001', '40P01', '55P03', 'ECONNREFUSED', 'ETIMEDOUT']);

function sendError(res: Response, error: unknown): void {
  const requestId = randomUUID();
  if (error instanceof AppError) {
    res.status(error.statusCode).json({
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
        requestId,
      },
    });
    return;
  }

  const pgCode = extractPgCode(error);
  if (pgCode && TRANSIENT_PG_CODES.has(pgCode)) {
    console.error(`[${requestId}] Transient DB error (${pgCode})`);
    res.status(503).json({
      ok: false,
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Database is temporarily unavailable. Please retry in a moment.',
        requestId,
      },
    });
    return;
  }

  console.error(`[${requestId}] Unhandled API error:`, error instanceof Error ? error.message : 'Unknown error');
  res.status(500).json({
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred. Please try again.',
      requestId,
    },
  });
}

function parseProviderIdParam(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 8) {
    throw new AppError(400, 'INVALID_PROVIDER_ID', 'Provider ID must be an integer between 1 and 8.');
  }
  return n;
}

async function startServer() {
  const hasConnectionUrl = Boolean(process.env['DATABASE_URL']?.trim()) ||
    Boolean(process.env['SQL_HOST']?.match(/^postgres(?:ql)?:\/\//));
  const missingDatabaseEnv = hasConnectionUrl
    ? []
    : REQUIRED_DATABASE_ENV.filter((key) => !process.env[key]?.trim());
  if (missingDatabaseEnv.length > 0) {
    throw new Error(
      `Missing required database configuration: ${missingDatabaseEnv.join(', ')}. ` +
        'Create .env from .env.example and configure the Express API service.',
    );
  }
  if (isProduction && !process.env['PAYMENT_WEBHOOK_SECRET']?.trim()) {
    throw new Error('PAYMENT_WEBHOOK_SECRET must be configured in production.');
  }
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Security headers + no-store for all API routes
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  // ---------------------------------------------------------------------------
  // Signed Webhook Route (MUST be registered BEFORE express.json() so raw bytes stay intact)
  // ---------------------------------------------------------------------------
  app.post(
    '/api/webhook/payment-success',
    express.raw({ type: '*/*', limit: '64kb' }),
    async (req: Request, res: Response) => {
      try {
        const rawBody = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(typeof req.body === 'string' ? req.body : '', 'utf8');

        const timestampHeader = req.header('x-webhook-timestamp');
        const signatureHeader = req.header('x-webhook-signature');

        const result = await processSignedPaymentWebhook(
          rawBody,
          timestampHeader,
          signatureHeader,
        );

        if (!result.ok) {
          res.status(result.httpStatus).json({
            ok: false,
            error: {
              code: result.code,
              message: result.message,
              requestId: randomUUID(),
            },
            data: {
              duplicate: result.duplicate,
              processed: result.processed,
              outcome: result.outcome,
              eventId: result.eventId,
              paymentId: result.paymentId,
              paymentStatus: result.paymentStatus,
            },
          });
          return;
        }

        res.status(result.httpStatus).json({
          ok: true,
          data: {
            code: result.code,
            message: result.message,
            duplicate: result.duplicate,
            processed: result.processed,
            outcome: result.outcome,
            eventId: result.eventId,
            paymentId: result.paymentId,
            paymentStatus: result.paymentStatus,
          },
        });
      } catch (error) {
        sendError(res, error);
      }
    },
  );

  // JSON parser for all other API routes
  app.use('/api', express.json({ limit: '32kb' }));

  // Malformed JSON error handler
  app.use('/api', (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'MALFORMED_JSON',
          message: 'Request body must be valid JSON.',
          requestId: randomUUID(),
        },
      });
      return;
    }
    next(err);
  });

  // ---------------------------------------------------------------------------
  // Public Routes
  // ---------------------------------------------------------------------------
  app.get('/api/services', async (_req: Request, res: Response) => {
    try {
      const items = await getServices();
      res.status(200).json({ ok: true, data: { services: items } });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/leads', async (req: Request, res: Response) => {
    try {
      const parsed = createLeadSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'Please correct the highlighted fields and try again.',
          zodFieldErrors(parsed.error),
        );
      }

      const result = await createEnquiry(parsed.data);
      // Public response intentionally does NOT expose provider IDs or customer PII
      res.status(201).json({
        ok: true,
        data: {
          leadId: result.leadId,
          status: result.status,
          message: result.message,
        },
      });
    } catch (error) {
      sendError(res, error);
    }
  });

  // ---------------------------------------------------------------------------
  // Protected Admin & Dashboard Routes (Firebase ID Token verified server-side)
  // ---------------------------------------------------------------------------
  app.get('/api/dashboard', requireAuth, async (_req: Request, res: Response) => {
    try {
      const snapshot = await getDashboardSnapshot();
      res.status(200).json({ ok: true, data: snapshot });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/providers/:id/leads', requireAuth, async (req: Request, res: Response) => {
    try {
      const providerId = parseProviderIdParam(req.params['id'] ?? '');
      const parsed = providerLeadsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid query parameters.', zodFieldErrors(parsed.error));
      }

      const serviceId =
        typeof parsed.data.serviceId === 'number' ? parsed.data.serviceId : undefined;

      const result = await getProviderLeads(providerId, {
        search: parsed.data.search,
        serviceId,
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
      });

      res.status(200).json({ ok: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/subscribe', requireAuth, async (req: Request, res: Response) => {
    try {
      const parsed = subscribeSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid subscription request.', zodFieldErrors(parsed.error));
      }
      const payment = await createOrGetPendingPayment(parsed.data.providerId);
      res.status(payment.existing ? 200 : 201).json({ ok: true, data: payment });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/admin/pending', requireAuth, async (req: Request, res: Response) => {
    try {
      const parsed = paginationQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid pagination parameters.', zodFieldErrors(parsed.error));
      }
      const result = await listPendingLeads(parsed.data.page, parsed.data.pageSize);
      res.status(200).json({ ok: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/admin/leads/:id/retry', requireAuth, async (req: Request, res: Response) => {
    try {
      const parsedId = uuidParamSchema.safeParse(req.params['id']);
      if (!parsedId.success) {
        throw new AppError(400, 'INVALID_LEAD_ID', 'Lead ID must be a valid UUID.');
      }
      const result = await retryPendingLead(parsedId.data);
      res.status(200).json({ ok: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/admin/notifications', requireAuth, async (req: Request, res: Response) => {
    try {
      const parsed = notificationsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid query parameters.', zodFieldErrors(parsed.error));
      }
      const result = await listNotifications(
        parsed.data.status,
        parsed.data.page,
        parsed.data.pageSize,
      );
      res.status(200).json({ ok: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/admin/notifications/retry-all', requireAuth, async (_req: Request, res: Response) => {
    try {
      const result = await retryAllPendingOrFailedNotifications(50);
      res.status(200).json({ ok: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/admin/notifications/:id/retry', requireAuth, async (req: Request, res: Response) => {
    try {
      const parsedId = uuidParamSchema.safeParse(req.params['id']);
      if (!parsedId.success) {
        throw new AppError(400, 'INVALID_NOTIFICATION_ID', 'Notification ID must be a valid UUID.');
      }
      const result = await dispatchNotification(parsedId.data);
      res.status(200).json({ ok: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/admin/payment-events', requireAuth, async (_req: Request, res: Response) => {
    try {
      const events = await listRecentPaymentEvents(30);
      res.status(200).json({ ok: true, data: { events } });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.patch('/api/admin/providers/:id', requireAuth, async (req: Request, res: Response) => {
    try {
      const providerId = parseProviderIdParam(req.params['id'] ?? '');
      const parsed = toggleProviderSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid provider update payload.', zodFieldErrors(parsed.error));
      }
      const updated = await toggleProviderActive(providerId, parsed.data.isActive);
      res.status(200).json({ ok: true, data: updated });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/admin/diagnostics', requireAuth, async (_req: Request, res: Response) => {
    try {
      const result = await runInvariantDiagnostics();
      res.status(200).json({ ok: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  });

  // ---------------------------------------------------------------------------
  // Protected Test Tools Routes
  // ---------------------------------------------------------------------------
  app.post('/api/test/leads', requireAuth, async (req: Request, res: Response) => {
    try {
      const parsed = testLeadsSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid test burst parameters.', zodFieldErrors(parsed.error));
      }
      const result = await runParallelTestLeads(
        parsed.data.count,
        parsed.data.serviceId,
        parsed.data.mode,
      );
      res.status(200).json({ ok: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/test/payments', requireAuth, async (req: Request, res: Response) => {
    try {
      const parsed = testPaymentsSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid payment scenario parameters.', zodFieldErrors(parsed.error));
      }
      const result = await runPaymentWebhookScenario(parsed.data.providerId, parsed.data.scenario);
      res.status(200).json({ ok: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/test/notification-failure', requireAuth, async (req: Request, res: Response) => {
    try {
      const rawSvc = (req.body as { serviceId?: unknown } | undefined)?.serviceId;
      const serviceId: 1 | 2 | 3 = rawSvc === 2 ? 2 : rawSvc === 3 ? 3 : 1;
      const result = await createNotificationFailureTest(serviceId);
      res.status(201).json({ ok: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  });

  // Unknown API routes -> JSON 404
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      ok: false,
      error: {
        code: 'NOT_FOUND',
        message: 'API endpoint not found.',
      },
    });
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Prowider server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Prowider server:', err);
  process.exit(1);
});
