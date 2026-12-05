export class NotImplementedError extends Error {
  readonly status = 501;
  readonly code = 'NOT_IMPLEMENTED';
  constructor(feature: string) {
    super(feature + ' is not implemented. This backend is preparation only.');
    this.name = 'NotImplementedError';
  }
}
