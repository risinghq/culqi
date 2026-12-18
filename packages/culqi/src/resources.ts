import type { Query, Transport } from "./http";
import type {
  Card,
  CardInput,
  CardQuery,
  Charge,
  ChargeInput,
  ChargeQuery,
  CulqiEvent,
  CursorQuery,
  Customer,
  CustomerInput,
  CustomerQuery,
  Deleted,
  DepositQuery,
  Link,
  LinkInput,
  Metadata,
  NumberedPage,
  Order,
  OrderInput,
  OrderQuery,
  Page,
  Plan,
  PlanInput,
  PlanUpdate,
  Refund,
  RefundInput,
  RefundQuery,
  StatementQuery,
  Subscription,
  SubscriptionInput,
  ThreeDSChallenge,
  Token,
  TokenInput,
  TokenQuery,
  YapeTokenInput,
} from "./types";

const asQuery = (query: object | undefined): Query | undefined =>
  query as Query | undefined;

/**
 * The calls every Culqi object shares: create, get, list, update and delete.
 * A subclass exposes only the ones the API has for that object.
 */
class Resource<T, ListQuery extends CursorQuery = CursorQuery> {
  constructor(
    protected readonly http: Transport,
    protected readonly path: string,
    private readonly encrypted = false,
  ) {}

  protected post<R = T>(body: unknown, suffix = ""): Promise<R> {
    return this.http.send<R>({
      method: "POST",
      path: `${this.path}${suffix}`,
      body,
      encrypt: this.encrypted,
    });
  }

  get(id: string): Promise<T> {
    return this.http.send<T>({ method: "GET", path: `${this.path}/${id}` });
  }

  list(query?: ListQuery): Promise<Page<T>> {
    return this.http.send<Page<T>>({
      method: "GET",
      path: this.path,
      query: asQuery(query),
    });
  }

  /** Every match, following the cursor until Culqi has no next page. */
  async *iterate(query?: ListQuery): AsyncGenerator<T, void, void> {
    let after = query?.after;
    for (;;) {
      // Each page's cursor comes from the page before it.
      // oxlint-disable-next-line no-await-in-loop
      const page = await this.list({ ...query, after } as ListQuery);
      yield* page.data;
      const next = page.paging.cursors.after;
      if (
        !page.paging.next ||
        page.data.length === 0 ||
        !next ||
        next === after
      )
        return;
      after = next;
    }
  }

  protected patch<R = T>(id: string, body: unknown): Promise<R> {
    return this.http.send<R>({
      method: "PATCH",
      path: `${this.path}/${id}`,
      body,
      encrypt: this.encrypted,
    });
  }

  protected remove(id: string): Promise<Deleted> {
    return this.http.send<Deleted>({
      method: "DELETE",
      path: `${this.path}/${id}`,
    });
  }
}

/** Culqi replaces the whole metadata object on update; send every key you keep. */
export class Charges extends Resource<Charge, ChargeQuery> {
  constructor(http: Transport, encrypted: boolean) {
    super(http, "/v2/charges", encrypted);
  }

  /**
   * Returns the charge, or a `ThreeDSChallenge` when the card needs 3-D
   * Secure. Test with `needsThreeDS`.
   */
  create(input: ChargeInput): Promise<Charge | ThreeDSChallenge> {
    return this.post(input);
  }

  /** Capture a charge created with `capture: false`. */
  capture(id: string): Promise<Charge> {
    return this.post(undefined, `/${id}/capture`);
  }

  updateMetadata(id: string, metadata: Metadata): Promise<Charge> {
    return this.patch(id, { metadata });
  }
}

export class Refunds extends Resource<Refund, RefundQuery> {
  constructor(http: Transport, encrypted: boolean) {
    super(http, "/v2/refunds", encrypted);
  }

  create(input: RefundInput): Promise<Refund> {
    return this.post(input);
  }

  updateMetadata(id: string, metadata: Metadata): Promise<Refund> {
    return this.patch(id, { metadata });
  }
}

export class Customers extends Resource<Customer, CustomerQuery> {
  constructor(http: Transport, encrypted: boolean) {
    super(http, "/v2/customers", encrypted);
  }

  create(input: CustomerInput): Promise<Customer> {
    return this.post(input);
  }

  update(id: string, changes: Partial<CustomerInput>): Promise<Customer> {
    return this.patch(id, changes);
  }

  delete(id: string): Promise<Deleted> {
    return this.remove(id);
  }
}

export class Cards extends Resource<Card, CardQuery> {
  constructor(http: Transport, encrypted: boolean) {
    super(http, "/v2/cards", encrypted);
  }

  create(input: CardInput): Promise<Card> {
    return this.post(input);
  }

  updateMetadata(id: string, metadata: Metadata): Promise<Card> {
    return this.patch(id, { metadata });
  }

  delete(id: string): Promise<Deleted> {
    return this.remove(id);
  }
}

export class Tokens extends Resource<Token, TokenQuery> {
  constructor(http: Transport) {
    super(http, "/v2/tokens");
  }

  /** Signs with the public key against secure.culqi.com. */
  create(input: TokenInput): Promise<Token> {
    return this.http.send({
      method: "POST",
      path: "/v2/tokens",
      body: input,
      host: "secure",
      key: "public",
    });
  }

  createYape(input: YapeTokenInput): Promise<Token> {
    return this.http.send({
      method: "POST",
      path: "/v2/tokens/yape",
      body: input,
      host: "secure",
      key: "public",
    });
  }

  updateMetadata(id: string, metadata: Metadata): Promise<Token> {
    return this.patch(id, { metadata });
  }
}

export class Plans extends Resource<Plan> {
  constructor(http: Transport, encrypted: boolean) {
    super(http, "/v2/recurrent/plans", encrypted);
  }

  create(input: PlanInput): Promise<Plan> {
    return this.post(input, "/create");
  }

  update(id: string, changes: PlanUpdate): Promise<Plan> {
    return this.patch(id, changes);
  }

  delete(id: string): Promise<Deleted> {
    return this.remove(id);
  }
}

export class Subscriptions extends Resource<Subscription> {
  constructor(http: Transport, encrypted: boolean) {
    super(http, "/v2/recurrent/subscriptions", encrypted);
  }

  create(input: SubscriptionInput): Promise<Subscription> {
    return this.post(input, "/create");
  }

  updateMetadata(id: string, metadata: Metadata): Promise<Subscription> {
    return this.patch(id, { metadata });
  }

  /** Cancels the subscription. */
  delete(id: string): Promise<Deleted> {
    return this.remove(id);
  }
}

export class Orders extends Resource<Order, OrderQuery> {
  constructor(http: Transport, encrypted: boolean) {
    super(http, "/v2/orders", encrypted);
  }

  create(input: OrderInput): Promise<Order> {
    return this.post(input);
  }

  /** Confirm an order created with `confirm: false`. */
  confirm(id: string): Promise<Order> {
    return this.post(undefined, `/${id}/confirm`);
  }

  update(
    id: string,
    changes: { expiration_date?: number; metadata?: Metadata },
  ): Promise<Order> {
    return this.patch(id, changes);
  }

  delete(id: string): Promise<Deleted> {
    return this.remove(id);
  }
}

export class Links extends Resource<Link> {
  constructor(http: Transport, encrypted: boolean) {
    super(http, "/v2/links", encrypted);
  }

  create(input: LinkInput): Promise<Link> {
    return this.post(input);
  }

  update(
    id: string,
    changes: Partial<
      Pick<LinkInput, "limit_uses" | "payment_methods" | "expiration_date">
    >,
  ): Promise<Link> {
    return this.patch(id, changes);
  }

  delete(id: string): Promise<Deleted> {
    return this.remove(id);
  }
}

export class Events extends Resource<
  CulqiEvent,
  CursorQuery & { type?: string }
> {
  constructor(http: Transport) {
    super(http, "/v2/events");
  }
}

/**
 * The account statement (Estado de cuenta). These answer with numbered pages
 * and need `currency_code` and a date range. Only merchants with an active
 * statement can call them.
 */
export class Balance {
  constructor(private readonly http: Transport) {}

  operations(
    query: StatementQuery,
  ): Promise<NumberedPage<Record<string, unknown>>> {
    return this.read("/v2/balance/operations", query);
  }

  billingOperations(
    query: StatementQuery,
  ): Promise<NumberedPage<Record<string, unknown>>> {
    return this.read("/v2/balance/billing-operations", query);
  }

  /** Payouts from Culqi to the merchant's bank account. */
  deposits(
    query: DepositQuery,
  ): Promise<NumberedPage<Record<string, unknown>>> {
    return this.read("/v2/balance/deposits", query);
  }

  deposit(id: string): Promise<Record<string, unknown>> {
    return this.http.send({
      method: "GET",
      path: `/v2/balance/deposits/${id}`,
    });
  }

  /** Every operation in the range, page by page. */
  async *iterateOperations(
    query: StatementQuery,
  ): AsyncGenerator<Record<string, unknown>, void, void> {
    let page = query.page ?? 1;
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await this.operations({ ...query, page });
      yield* answer.list;
      if (answer.pagination.next_page === null) return;
      page = answer.pagination.next_page;
    }
  }

  private read<T>(path: string, query: object): Promise<T> {
    return this.http.send<T>({ method: "GET", path, query: asQuery(query) });
  }
}
