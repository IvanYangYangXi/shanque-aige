export type CoreErrorCode =
  | 'NOT_FOUND'
  | 'VALIDATION_FAILED'
  | 'CONFLICT'
  | 'BUSY'
  | 'EDITOR_UNAVAILABLE'
  | 'CONFIRM_REQUIRED'
  | 'SCRIPT_ERROR'
  | 'NOT_RUNNING'
  | 'EVAL_REJECTED'
  | 'EVAL_FAILED'
  | 'INTERNAL';

export interface ErrorDetail {
  path: string;
  reason: string;
}

/** Core 对外的业务错误，错误码见 docs/07 第 2 节。 */
export class CoreError extends Error {
  constructor(
    readonly code: CoreErrorCode,
    message: string,
    readonly details: ErrorDetail[] = [],
    readonly hints: string[] = [],
  ) {
    super(message);
    this.name = 'CoreError';
  }
}