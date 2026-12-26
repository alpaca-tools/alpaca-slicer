/** What went wrong because of the request; anything else is this server's own fault. */
export class Refusal extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
