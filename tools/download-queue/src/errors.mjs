/** Fehler eines Upstream-Aufrufs. Trägt nur einen Kurzcode, nie Adresse, Schlüssel oder Fremdtext. */
export class UpstreamError extends Error {
  constructor(code, status = 0) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export const codeOf = (err) => (err instanceof UpstreamError ? err.code : 'internal');
