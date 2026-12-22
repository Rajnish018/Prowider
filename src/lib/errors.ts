export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly fieldErrors?: Record<string, string>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    fieldErrors?: Record<string, string>,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

export function extractPgCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const record = error as { code?: unknown; cause?: unknown };
  if (typeof record.code === 'string') return record.code;
  if (record.cause && typeof record.cause === 'object') {
    const causeCode = (record.cause as { code?: unknown }).code;
    if (typeof causeCode === 'string') return causeCode;
  }
  return undefined;
}

export function extractPgConstraint(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const record = error as { constraint?: unknown; cause?: unknown };
  if (typeof record.constraint === 'string') return record.constraint;
  if (record.cause && typeof record.cause === 'object') {
    const causeConstraint = (record.cause as { constraint?: unknown }).constraint;
    if (typeof causeConstraint === 'string') return causeConstraint;
  }
  return undefined;
}
