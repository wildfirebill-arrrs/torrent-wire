export class AppError extends Error {
  readonly status: number;
  readonly details?: string[];

  constructor(status: number, message: string, details?: string[]) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.details = details;
  }
}

export function badRequest(message: string, details?: string[]): AppError {
  return new AppError(400, message, details);
}

export function notFound(message: string): AppError {
  return new AppError(404, message);
}

export function conflict(message: string): AppError {
  return new AppError(409, message);
}

export function gone(message: string): AppError {
  return new AppError(410, message);
}

export function upstream(message: string, status = 502): AppError {
  return new AppError(status, message);
}

export function asErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'Unexpected error.';
}

export function redactSecrets(message: string, secrets: string[]): string {
  let result = message;
  for (const secret of secrets) {
    if (!secret || secret.length < 4) continue;
    result = result.split(secret).join('••••');
  }
  return result;
}
