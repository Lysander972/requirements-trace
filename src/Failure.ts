export class Failure<
  Code extends string,
  Details extends object,
> extends Error {
  constructor(
    public readonly code: Code,
    message: string,
    public readonly details: Details,
    options: ErrorOptions = {},
  ) {
    super(message, options);
  }
}
