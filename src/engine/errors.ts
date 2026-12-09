export class EngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class NotFoundError extends EngineError {}
export class ValidationError extends EngineError {}
/** The entity is not in the state the command needs (e.g. task already submitted). */
export class ConflictError extends EngineError {}
/** A published workflow version was asked to change. */
export class ImmutableVersionError extends EngineError {}
/** An idempotency key was reused with a different request. */
export class IdempotencyKeyReuseError extends EngineError {}

/** Postgres error with a SQLSTATE code. */
export function pgCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { code: unknown }).code)
    : undefined;
}
