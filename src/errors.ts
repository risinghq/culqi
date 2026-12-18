/** The error object Culqi returns on a 4xx or 5xx answer. */
export interface CulqiErrorBody {
  object?: "error";
  type?: string;
  code?: string;
  decline_code?: string;
  merchant_message?: string;
  user_message?: string;
  charge_id?: string;
  param?: string;
}

/** Culqi refused the request. `status` is the HTTP status. */
export class CulqiError extends Error {
  readonly status: number;
  readonly type: string | undefined;
  readonly code: string | undefined;
  readonly declineCode: string | undefined;
  readonly merchantMessage: string | undefined;
  readonly userMessage: string | undefined;
  readonly chargeId: string | undefined;
  readonly param: string | undefined;
  /** Quote this id when you ask Culqi support about a request. */
  readonly trackingId: string | undefined;

  constructor(status: number, body: CulqiErrorBody, trackingId?: string) {
    super(
      body.merchant_message ??
        body.user_message ??
        `Culqi answered HTTP ${status}`,
    );
    this.name = "CulqiError";
    this.status = status;
    this.type = body.type;
    this.code = body.code;
    this.declineCode = body.decline_code;
    this.merchantMessage = body.merchant_message;
    this.userMessage = body.user_message;
    this.chargeId = body.charge_id;
    this.param = body.param;
    this.trackingId = trackingId;
  }

  /**
   * The bank or Culqi declined a card. Nothing was charged. Culqi's docs name
   * the type `card_error`; the live API answers `operacion_denegada`.
   */
  get isCardError(): boolean {
    return this.type === "card_error" || this.type === "operacion_denegada";
  }
}

/**
 * No answer came back: a timeout or a network failure. A charge may still have
 * been created, so look it up (list by email and amount) before you retry.
 */
export class CulqiConnectionError extends Error {
  constructor(message: string, options?: { cause: unknown }) {
    super(message, options);
    this.name = "CulqiConnectionError";
  }
}
