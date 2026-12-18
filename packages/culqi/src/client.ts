import { type Fetcher, Transport } from "./http";
import {
  Balance,
  Cards,
  Charges,
  Customers,
  Events,
  Links,
  Orders,
  Plans,
  Refunds,
  Subscriptions,
  Tokens,
} from "./resources";
import type { EncryptionKey } from "./rsa";
import type { Charge, ThreeDSChallenge } from "./types";
import { resolveEvent } from "./webhooks";

export interface CulqiOptions {
  /** `sk_test_...` or `sk_live_...`. Keep it on the server. */
  secretKey: string;
  /** `pk_...`. Only token creation uses it. */
  publicKey?: string;
  /** Default `https://api.culqi.com`. */
  baseUrl?: string;
  /** Default `https://secure.culqi.com`, where tokens are created. */
  secureUrl?: string;
  /**
   * Default is the global `fetch`. Cloudflare Workers throws when `fetch` is
   * called as a method of another object, so pass `(i, init) => fetch(i, init)`
   * if you hold it on one.
   */
  fetch?: Fetcher;
  /** Default 15000. */
  timeoutMs?: number;
  /** Seals every POST and PATCH body. Create the key pair in the panel. */
  encryption?: EncryptionKey;
}

export type Environment = "test" | "live";

/**
 * A Culqi client. It does not retry: a charge is not idempotent, so a retry
 * after a timeout could bill the buyer twice.
 */
export class Culqi {
  readonly environment: Environment;
  readonly charges: Charges;
  readonly refunds: Refunds;
  readonly customers: Customers;
  readonly cards: Cards;
  readonly tokens: Tokens;
  readonly plans: Plans;
  readonly subscriptions: Subscriptions;
  readonly orders: Orders;
  readonly links: Links;
  readonly events: Events;
  readonly balance: Balance;
  private readonly http: Transport;

  constructor(options: CulqiOptions) {
    const match = /^sk_(test|live)_/.exec(options.secretKey);
    if (!match)
      throw new Error("secretKey must start with sk_test_ or sk_live_");
    this.environment = match[1] as Environment;

    this.http = new Transport({
      secretKey: options.secretKey,
      publicKey: options.publicKey,
      baseUrl: options.baseUrl ?? "https://api.culqi.com",
      secureUrl: options.secureUrl ?? "https://secure.culqi.com",
      fetcher: options.fetch ?? ((input, init) => fetch(input, init)),
      timeoutMs: options.timeoutMs ?? 15_000,
      encryption: options.encryption,
    });
    const sealed = options.encryption !== undefined;
    this.charges = new Charges(this.http, sealed);
    this.refunds = new Refunds(this.http, sealed);
    this.customers = new Customers(this.http, sealed);
    this.cards = new Cards(this.http, sealed);
    this.tokens = new Tokens(this.http);
    this.plans = new Plans(this.http, sealed);
    this.subscriptions = new Subscriptions(this.http, sealed);
    this.orders = new Orders(this.http, sealed);
    this.links = new Links(this.http.withProduct("link"), sealed);
    this.events = new Events(this.http);
    this.balance = new Balance(this.http);
  }

  /**
   * Turn a webhook body into the event and the object it names, fetched from
   * Culqi with the secret key. Culqi signs no webhook, so the fetch is the
   * proof: a forged body names an id Culqi does not have.
   */
  resolveWebhook(body: unknown) {
    return resolveEvent(this, body);
  }
}

/** True when `charges.create` answered with a 3-D Secure challenge. */
export function needsThreeDS(
  result: Charge | ThreeDSChallenge,
): result is ThreeDSChallenge {
  return "action_code" in result;
}

/** True when the charge went through. */
export function isPaid(charge: Charge): boolean {
  return charge.outcome?.type === "venta_exitosa" || charge.paid;
}
