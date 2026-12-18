import {
  Culqi,
  CulqiError,
  isPaid,
  needsThreeDS,
  type Charge,
  type ChargeInput,
  type Fetcher,
  type Order,
  type RefundReason,
} from "@risinghq/culqi";

import { authenticate } from "./three-ds";

/**
 * Test cards from the integration docs. Culqi's integration environment
 * accepts only these. Every one expires after 2030-07.
 */
export const TEST_CARDS = {
  ok: { number: "4111111111111111", month: "09", cvv: "123" },
  credit: { number: "4111111111010113", month: "09", cvv: "123" },
  mastercard: { number: "5111111111111118", month: "12", cvv: "039" },
  stolen: { number: "4000020000000000", month: "10", cvv: "354" },
  lost: { number: "4000030000000009", month: "08", cvv: "360" },
  "insufficient-funds": { number: "4000040000000008", month: "03", cvv: "295" },
  "contact-issuer": { number: "5400000000000005", month: "01", cvv: "492" },
  "incorrect-cvv": { number: "5400020000000003", month: "07", cvv: "203" },
  "3ds": { number: "4456530000001005", month: "07", cvv: "111" },
  "3ds-challenge": { number: "4456530000001096", month: "07", cvv: "111" },
  "3ds-rejected": { number: "4456530000001013", month: "07", cvv: "111" },
  "3ds-timeout": { number: "4456530000001070", month: "07", cvv: "111" },
} as const;

export type TestCard = keyof typeof TEST_CARDS;

export const TEST_CARD_NAMES = Object.keys(TEST_CARDS) as TestCard[];

/** The Yape test phone; the verification code can be any six digits. */
const YAPE_PHONE = "900000001";
const TEST_EMAIL = "review@culqi.com";
const REFUND_REASONS: readonly RefundReason[] = [
  "duplicado",
  "fraudulento",
  "solicitud_comprador",
];

export class SandboxError extends Error {}

/** Soles such as "12.50" to cents. */
export function toCents(soles: string): number {
  if (!/^\d+(\.\d{1,2})?$/.test(soles)) {
    throw new SandboxError(`--amount must look like 12.50, got "${soles}"`);
  }
  return Math.round(Number(soles) * 100);
}

export interface SandboxOptions {
  env: Record<string, string | undefined>;
  fetcher?: Fetcher;
}

/**
 * A client on the test keys. A live key is refused: these commands move
 * money, and the CLI only simulates it.
 */
export function openSandbox({ env, fetcher }: SandboxOptions): Culqi {
  const secretKey = env.CULQI_SECRET_KEY;
  if (!secretKey || !env.CULQI_PUBLIC_KEY) {
    throw new SandboxError(
      "Set CULQI_SECRET_KEY and CULQI_PUBLIC_KEY to the test keys (for example with bun --env-file).",
    );
  }
  if (!secretKey.startsWith("sk_test_")) {
    throw new SandboxError(
      "CULQI_SECRET_KEY is not a test key. These commands only run against the test environment.",
    );
  }
  return new Culqi({
    secretKey,
    publicKey: env.CULQI_PUBLIC_KEY,
    fetch: fetcher,
  });
}

export interface ChargeOptions {
  amount: number;
  card: TestCard | "yape";
  manualCapture: boolean;
  description?: string;
  /** Used for the 3DS exchange, which the Culqi client does not cover. */
  fetcher: Fetcher;
  publicKey: string;
}

export interface ChargeResult {
  id: string | undefined;
  status: "paid" | "authorized" | "declined";
  amount: number;
  card: string;
  message?: string;
}

/**
 * A test sale: token, then charge. A card that needs 3-D Secure is
 * authenticated and charged again. A decline comes back as a result, not a
 * throw.
 */
export async function charge(
  culqi: Culqi,
  options: ChargeOptions,
): Promise<ChargeResult> {
  const { amount, card, manualCapture } = options;
  try {
    const token =
      card === "yape"
        ? await culqi.tokens.createYape({
            amount: String(amount),
            number_phone: YAPE_PHONE,
            otp: "123456",
          })
        : await culqi.tokens.create({
            card_number: TEST_CARDS[card].number,
            cvv: TEST_CARDS[card].cvv,
            expiration_month: TEST_CARDS[card].month,
            expiration_year: "2030",
            email: TEST_EMAIL,
          });
    const input: ChargeInput = {
      amount,
      currency_code: "PEN",
      email: TEST_EMAIL,
      source_id: token.id,
      description: options.description,
      capture: manualCapture ? false : undefined,
      antifraud_details: { device_finger_print_id: crypto.randomUUID() },
    };
    const first = await culqi.charges.create(input);
    const result = needsThreeDS(first)
      ? await chargeWithThreeDS(culqi, input, options)
      : first;
    if (typeof result === "string") {
      return {
        id: undefined,
        status: "declined",
        amount,
        card,
        message: result,
      };
    }
    const paid = isPaid(result);
    return {
      id: result.id,
      status: paid && manualCapture ? "authorized" : paid ? "paid" : "declined",
      amount,
      card,
    };
  } catch (error) {
    if (error instanceof CulqiError) {
      return {
        id: undefined,
        status: "declined",
        amount,
        card,
        message: error.message,
      };
    }
    throw error;
  }
}

/**
 * Authenticates the token, then charges it again with the same fingerprint.
 * Returns the reason as a string when the card cannot be authenticated.
 */
async function chargeWithThreeDS(
  culqi: Culqi,
  input: ChargeInput,
  options: ChargeOptions,
): Promise<Charge | string> {
  const authentication = await authenticate({
    fetcher: options.fetcher,
    publicKey: options.publicKey,
    tokenId: input.source_id,
    amount: input.amount,
    email: input.email,
  });
  if (authentication.status === "failed") {
    return `3-D Secure failed: ${authentication.reason}`;
  }
  const second = await culqi.charges.create({
    ...input,
    authentication_3DS: authentication.parameters,
  });
  return needsThreeDS(second) ? "3-D Secure was asked for again" : second;
}

export function capture(culqi: Culqi, id: string): Promise<Charge> {
  return culqi.charges.capture(id);
}

export async function refund(
  culqi: Culqi,
  id: string,
  amount: number | undefined,
  reason: string | undefined,
) {
  const why = (reason ?? "solicitud_comprador") as RefundReason;
  if (!REFUND_REASONS.includes(why)) {
    throw new SandboxError(
      `--reason must be one of ${REFUND_REASONS.join(", ")}`,
    );
  }
  const original = await culqi.charges.get(id);
  return culqi.refunds.create({
    charge_id: id,
    amount: amount ?? original.amount,
    reason: why,
  });
}

/** A pending order. In the test environment its payment page does not resolve, so only the CIP code and state are useful. */
export function createOrder(
  culqi: Culqi,
  amount: number,
  description: string,
  now: number,
): Promise<Order> {
  return culqi.orders.create({
    amount,
    currency_code: "PEN",
    description,
    order_number: `cli-${now}`,
    expiration_date: Math.floor(now / 1000) + 3600,
    client_details: {
      first_name: "Test",
      last_name: "Agent",
      email: TEST_EMAIL,
      phone_number: "+51999999999",
    },
  });
}
