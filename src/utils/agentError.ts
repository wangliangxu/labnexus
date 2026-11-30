export function readableError(error: unknown): string {
  const message = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message : String(error);
  return message.replace(/^Error:\s*/i, '').replace(/^Agent error:\s*/i, '');
}
