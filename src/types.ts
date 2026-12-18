/** Free-form pairs you attach to an object. Up to 20 keys; values to 200 chars. */
export type Metadata = Record<string, string | number | boolean>;

export type Currency = "PEN" | "USD";

/** Amounts are integer cents: S/ 100.00 is 10000. */
export type Cents = number;

/** Unix seconds, as the list filters take them. */
export type UnixSeconds = number;

export interface Paging {
  previous: string | null;
  next: string | null;
  cursors: { before: string | null; after: string | null };
}

export interface Page<T> {
  data: T[];
  paging: Paging;
}

/** Filters every cursor list takes, on top of its own. */
export interface CursorQuery {
  /** 1 to 100. Culqi defaults to 50. */
  limit?: number;
  /** Id to start before, not inclusive. */
  before?: string;
  /** Id to start after, not inclusive. */
  after?: string;
  creation_date?: UnixSeconds;
  creation_date_from?: UnixSeconds;
  creation_date_to?: UnixSeconds;
}

export interface Deleted {
  deleted: boolean;
  id: string;
  merchant_message?: string;
}

export interface Outcome {
  type: string;
  code?: string;
  merchant_message?: string;
  user_message?: string;
}

export interface Charge {
  object: "charge";
  id: string;
  creation_date: number;
  amount: Cents;
  amount_refunded: Cents;
  current_amount: Cents;
  installments: number;
  installments_amount: Cents | null;
  currency_code: Currency;
  email: string;
  description: string | null;
  source: Record<string, unknown>;
  outcome: Outcome | null;
  fraud_score: number | null;
  antifraud_details: Record<string, unknown>;
  dispute: boolean;
  capture: boolean;
  reference_code: string | null;
  duplicated: boolean;
  metadata: Metadata;
  fee_details: Record<string, unknown> | null;
  paid: boolean;
  statement_descriptor: string | null;
  operations: unknown[];
}

/** The 3-D Secure parameters from the browser challenge. */
export interface ThreeDS {
  eci?: string;
  xid?: string;
  cavv: string;
  protocolVersion: string;
  directoryServerTransactionId: string;
}

/**
 * A charge on a card that needs 3-D Secure answers 200 with this body instead
 * of a charge. Run the challenge, then create the charge again with the same
 * token and `authentication_3DS`.
 */
export interface ThreeDSChallenge {
  action_code: string;
  [field: string]: unknown;
}

export interface ChargeInput {
  amount: Cents;
  currency_code: Currency;
  email: string;
  /** A token (tkn_), Yape token (ype_) or saved card (crd_) id. */
  source_id: string;
  /** Set false to authorize now and call `charges.capture` later. */
  capture?: boolean;
  /** 5 to 80 characters. */
  description?: string;
  installments?: number;
  metadata?: Metadata;
  antifraud_details?: {
    first_name?: string;
    last_name?: string;
    address?: string;
    address_city?: string;
    country_code?: string;
    phone_number?: string;
    /** The fingerprint Culqi3DS's `generateDevice()` returns. */
    device_finger_print_id?: string;
  };
  authentication_3DS?: ThreeDS;
}

export interface ChargeQuery extends CursorQuery {
  amount?: Cents;
  min_amount?: Cents;
  max_amount?: Cents;
  currency_code?: Currency;
  email?: string;
  installments?: number;
  code?: string;
  decline_code?: string;
  fraud_score?: number;
  first_name?: string;
  last_name?: string;
  captured?: boolean;
  capture_date_from?: UnixSeconds;
  capture_date_to?: UnixSeconds;
  card_brand?: "visa" | "mastercard" | "american_express" | "diners_club";
  card_type?: "credito" | "debito" | "prepagada";
  country_code?: string;
  bin?: string;
}

export type RefundReason = "duplicado" | "fraudulento" | "solicitud_comprador";

export interface Refund {
  object: "refund";
  id: string;
  charge_id: string;
  creation_date: number;
  amount: Cents;
  reason: RefundReason;
  metadata: Metadata;
  status: "pendiente" | "rechazado" | "completado";
  last_modified: number;
}

export interface RefundInput {
  amount: Cents;
  charge_id: string;
  reason: RefundReason;
}

export interface RefundQuery extends CursorQuery {
  reason?: RefundReason;
  status?: Refund["status"];
  modification_date_from?: UnixSeconds;
  modification_date_to?: UnixSeconds;
}

export interface Customer {
  object: "customer";
  id: string;
  creation_date: number;
  email: string;
  antifraud_details: Record<string, unknown>;
  metadata: Metadata;
}

export interface CustomerInput {
  address: string;
  address_city: string;
  country_code: string;
  email: string;
  first_name: string;
  last_name: string;
  phone_number: string;
  metadata?: Metadata;
}

export interface CustomerQuery extends CursorQuery {
  first_name?: string;
  last_name?: string;
  email?: string;
  address?: string;
  address_city?: string;
  phone_number?: string;
  country_code?: string;
}

export interface Card {
  object: "card";
  id: string;
  active: boolean;
  creation_date: number;
  customer_id: string;
  source: Record<string, unknown>;
  metadata: Metadata;
}

export interface CardInput {
  customer_id: string;
  token_id: string;
  validate?: boolean;
  authentication_3DS?: ThreeDS;
  metadata?: Metadata;
}

export interface CardQuery extends CursorQuery {
  card_brand?: string;
  card_type?: string;
  bin?: string;
  country_code?: string;
}

export interface Token {
  object: "token";
  id: string;
  type: string;
  email: string;
  creation_date: number;
  card_number: string;
  last_four: string;
  active: boolean;
  iin: Record<string, unknown>;
  client: Record<string, unknown>;
  metadata: Metadata;
}

/** Raw card data. Create it in the browser with the public key, never on a server you do not PCI-certify. */
export interface TokenInput {
  card_number: string;
  cvv: string;
  expiration_month: string;
  expiration_year: string;
  email: string;
  metadata?: Metadata;
}

export interface YapeTokenInput {
  otp: string;
  number_phone: string;
  /** Cents, as a string without a decimal point. */
  amount: string;
  metadata?: Metadata;
}

export interface TokenQuery extends CursorQuery {
  card_brand?: "Visa" | "Mastercard" | "Amex" | "Diner";
  card_type?: "credito" | "debito" | "internacional";
  device_type?: "escritorio" | "movil" | "tablet";
  bin?: string;
  country_code?: string;
}

/** 1 daily, 2 weekly, 3 monthly, 4 yearly, 5 quarterly, 6 semiannual. */
export type IntervalUnit = 1 | 2 | 3 | 4 | 5 | 6;

export interface Plan {
  id: string;
  interval_unit_time: IntervalUnit;
  interval_count: number;
  amount: Cents;
  currency: Currency;
  name: string;
  description: string;
  short_name: string;
  initial_cycles: Record<string, unknown>;
  metadata: Metadata;
  image: string | null;
  total_subscriptions: number;
  status: 1 | 2;
  creation_date: number;
  slug: string;
}

export interface PlanInput {
  name: string;
  short_name: string;
  description: string;
  amount: Cents;
  currency: Currency;
  interval_unit_time: IntervalUnit;
  interval_count: number;
  /** Required by Culqi. `{ count: 0, has_initial_charge: false }` means none. */
  initial_cycles: {
    count: number;
    has_initial_charge: boolean;
    amount?: Cents;
    interval_unit_time?: IntervalUnit;
  };
  image?: string;
  metadata?: Metadata;
}

export interface PlanUpdate {
  name?: string;
  short_name?: string;
  description?: string;
  /** 1 active, 2 inactive. */
  status?: 1 | 2;
  metadata?: Metadata;
}

export interface Subscription {
  id: string;
  status: number;
  creation_date: number;
  next_billing_date: number;
  current_period: number;
  trial_start: number | null;
  trial_end: number | null;
  active_card: Record<string, unknown>;
  plan: Plan;
  customer: Record<string, unknown>;
}

export interface SubscriptionInput {
  card_id: string;
  plan_id: string;
  /** The buyer accepted the terms. Culqi requires true. */
  tyc: boolean;
  metadata?: Metadata;
}

export interface Order {
  object: "order";
  id: string;
  amount: Cents;
  payment_code: string;
  currency_code: Currency;
  description: string;
  order_number: string;
  state: string;
  total_fee: Cents | null;
  net_amount: Cents | null;
  creation_date: number;
  expiration_date: number;
  updated_at: number | null;
  paid_at: number | null;
  available_on: number | null;
  qr: string | null;
  cuotealo: unknown;
  url_pe: string | null;
}

export interface OrderInput {
  amount: Cents;
  currency_code: Currency;
  description: string;
  order_number: string;
  client_details: {
    first_name: string;
    last_name: string;
    email: string;
    phone_number: string;
  };
  /** Unix seconds. */
  expiration_date: UnixSeconds;
  confirm?: boolean;
  metadata?: Metadata;
}

export interface OrderQuery extends CursorQuery {
  amount?: Cents;
  min_amount?: Cents;
  max_amount?: Cents;
  state?: string;
  currency_code?: Currency;
}

export interface CulqiEvent {
  object: "event";
  id: string;
  creation_date: number;
  /** An object when fetched by id. A JSON string in a webhook body. */
  data: string | Record<string, unknown>;
  type: string;
  status_code: number | null;
}

export type PaymentMethod =
  | "tarjeta"
  | "yape"
  | "bancaMovil"
  | "agente"
  | "billetera"
  | "cuotealo";

export interface Link {
  id: string;
  code: string;
  url: string;
  concept: string;
  amount: Cents;
  currency_code: Currency;
  limit_uses: number;
  is_open_amount: boolean;
  payment_methods: PaymentMethod[];
  creation_date: number;
  expiration_date: number | null;
}

export interface LinkInput {
  amount: Cents;
  currency_code: Currency;
  concept: string;
  limit_uses: number;
  payment_methods: PaymentMethod[];
  expiration_date?: UnixSeconds;
  metadata?: Metadata;
}

/** The account statement endpoints page by number, not by cursor. */
export interface NumberedPage<T> {
  list: T[];
  pagination: {
    total_records: number;
    total_pages: number;
    prev_page: number | null;
    next_page: number | null;
    page: number;
    limit: number;
  };
}

export interface StatementQuery {
  currency_code: Currency;
  date_from: UnixSeconds;
  date_to: UnixSeconds;
  operation_type?: string;
  limit?: number;
  page?: number;
  sort?: "ASC" | "DESC";
}

export interface DepositQuery {
  currency_code: Currency;
  date_from: UnixSeconds;
  date_to: UnixSeconds;
  sort?: "ASC" | "DESC";
}
