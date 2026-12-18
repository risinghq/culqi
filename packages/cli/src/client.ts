import {
  PANEL_API,
  PanelAuthError,
  envHeader,
  errorMessage,
  signIn,
  tokenExpiry,
  type PanelSession,
} from "./auth";
import type { Fetcher } from "./http";
import type {
  Organization,
  PanelMerchant,
  PanelPage,
  PanelUser,
} from "./types";

const EXPIRY_MARGIN_MS = 60_000;
/** The panel's own clock: Culqi's merchants are in Lima, UTC-5 all year. */
const LIMA = "-05:00";

export interface PanelOptions {
  session: PanelSession;
  /**
   * Signs in again when the token expired or the panel refused it. Without
   * it, an expired session throws a PanelAuthError.
   */
  renew?: () => Promise<PanelSession>;
  /** Called whenever the session changed, so the caller can save it. */
  onSession?: (session: PanelSession) => void | Promise<void>;
  /** `live` is the production panel, `test` the "Panel pruebas (DEVS)" one. */
  env?: "live" | "test";
  fetcher?: Fetcher;
  now?: () => number;
}

/** The panel answered with an error. `status` is the HTTP status. */
export class PanelError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "PanelError";
    this.status = status;
  }
}

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface CallOptions {
  body?: unknown;
  /** Query string values; `undefined` ones are dropped. */
  query?: Record<string, string | undefined>;
  /** The organization the call acts for (`Merchant-Hierarchy-ID`). */
  hierarchyId?: string;
}

export interface WebhookRow {
  id: string;
  /** `resource.action.result`, for example `charge.creation.succeeded`. */
  eventType: string;
  url: string;
  merchantId: string;
  productType: string;
  loginActive: boolean;
  apiVersion: string;
}

export interface WebhookInput {
  merchantId: string;
  event: string;
  url: string;
  /** Basic credentials Culqi sends with each call: user 4 to 20 characters, password 6 to 20. */
  authentication?: { username: string; password: string };
}

export interface ApiLogOptions extends Period {
  merchantIds?: string[];
  /** The id of an operation from `apiLogOperations`, such as `73`. The name does not filter. */
  operation?: string;
  page?: number;
  size?: number;
}

export interface ApiLogPage {
  paging: {
    limit: number;
    totalItems: number;
    currentPage: number;
    totalPage: number;
  };
  rows: Record<string, unknown>[];
}

/** Log fields that carry the merchant's secret key or the caller's headers. */
const LOG_SECRET_FIELDS = new Set([
  "requestHeaders",
  "responseHeaders",
  "merchantKey",
]);

function splitEvent(event: string): [string, string, string] {
  const parts = event.split(".");
  const [resource, action, result] = parts;
  if (parts.length !== 3 || !resource || !action || !result) {
    throw new PanelError(
      400,
      `Event "${event}" must look like charge.creation.succeeded.`,
    );
  }
  return [resource, action, result];
}

/** Only CulqiOnline and CulqiLink merchants have webhooks. */
function webhookProduct(merchant: PanelMerchant | undefined): string {
  const names = merchant?.products.map((product) => product.name) ?? [];
  if (names.includes("CulqiOnline")) return "online";
  if (names.includes("CulqiLink")) return "link";
  throw new PanelError(
    400,
    "Webhooks exist only for CulqiOnline and CulqiLink merchants.",
  );
}

export interface LinkInput {
  merchantId: string;
  /** What the payer sees, 5 to 50 characters. */
  concept: string;
  /** In soles or dollars. Leave out to let the payer type the amount. */
  amount?: number;
  currency?: "PEN" | "USD";
  /** How many payments the link takes. Leave out for no limit. */
  uses?: number;
  /**
   * `YYYY-MM-DD HH:MM`, Lima time. The panel refuses an expiry less than five
   * hours away: it compares this wall-clock time with UTC.
   */
  expires?: string;
  /** Names, aliases or slugs from `linkOptions`. Default: card. */
  methods?: string[];
}

/** What a link lets you change. Concept, amount and currency stay as made. */
export interface LinkChanges {
  uses?: number;
  expires?: string;
  methods?: string[];
}

interface LinkDetail {
  concept: string;
  amount: string;
  currencyISO: "PEN" | "USD";
  isOpenAmount: boolean;
  limitUses: string;
  expirationTime?: string;
  maxFeesNumber: number;
  paymentMethods: { slug: string }[];
}

const LIMA_OFFSET_MS = 5 * 60 * 60 * 1000;

/**
 * The panel answers a generic 400 when the expiry's wall time is not after the
 * current UTC time, which is five hours ahead in Lima. Say so before the call.
 */
function assertExpiry(expires: string | undefined, now: number) {
  if (expires === undefined) return;
  const wall = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(expires)
    ? Date.parse(`${expires.replace(" ", "T")}:00Z`)
    : Number.NaN;
  if (Number.isNaN(wall)) {
    throw new PanelError(
      400,
      'An expiry looks like "2026-12-20 14:00" (Lima).',
    );
  }
  if (wall <= now) {
    throw new PanelError(
      400,
      "The panel refuses an expiry less than 5 hours ahead. Pick a later time.",
    );
  }
}

/** The panel's request wants Lima wall time; its records carry UTC. */
function limaWallTime(utc: string): string {
  return new Date(Date.parse(utc) - LIMA_OFFSET_MS)
    .toISOString()
    .replace("T", " ")
    .replace("Z", "");
}

interface LinkScope {
  hierarchyId: string;
  merchantId: string;
  publicKey: string;
}

interface LinkPaymentMethod {
  slug: string;
  name: string;
  alias: string;
  type: string;
}

function paymentMethodSlug(methods: LinkPaymentMethod[], name: string): string {
  const wanted = name.toLowerCase();
  const method = methods.find(
    (candidate) =>
      candidate.slug === name ||
      candidate.alias.toLowerCase() === wanted ||
      candidate.type.toLowerCase() === wanted,
  );
  if (!method) {
    const known = methods.map((candidate) => candidate.alias).join(", ");
    throw new PanelError(
      400,
      `Unknown payment method "${name}". Use: ${known}`,
    );
  }
  return method.slug;
}

export interface Period {
  /** First day, `YYYY-MM-DD`, Lima time. */
  from: string;
  /** Last day, `YYYY-MM-DD`, Lima time. */
  to: string;
}

export interface ListOptions extends Period {
  /** Merchant ids (`200000...`). Default: every merchant of the organization. */
  merchantIds?: string[];
  /** 1-based page. */
  page?: number;
  /** One of 10, 15, 25, 50, 100. */
  size?: 10 | 15 | 25 | 50 | 100;
}

interface Envelope<T> {
  success: boolean;
  data?: T;
  errors?: Parameters<typeof errorMessage>[0];
  meta?: { accessToken?: string };
}

function epochSeconds(day: string, time: string): number {
  return Math.floor(Date.parse(`${day}T${time}${LIMA}`) / 1000);
}

/**
 * culqipanel's own API, the one the panel web app calls. It reads what the
 * payments API does not expose: the sales a CulqiLink merchant collected,
 * deposits, disputes and payment links. It is not documented by Culqi, so
 * the shapes here come from the live panel and may change without notice.
 */
export class CulqiPanel {
  private session: PanelSession;
  private readonly fetcher: Fetcher;
  private readonly now: () => number;
  private readonly env: "live" | "test";
  private readonly renew: (() => Promise<PanelSession>) | undefined;
  private readonly onSession:
    | ((session: PanelSession) => void | Promise<void>)
    | undefined;
  private organizationsCache: Organization[] | undefined;

  constructor(options: PanelOptions) {
    this.session = options.session;
    this.fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? Date.now;
    this.env = options.env ?? "live";
    this.renew = options.renew;
    this.onSession = options.onSession;
  }

  /** Sign in with the panel's email and password. */
  static async login(
    email: string,
    password: string,
    options: Omit<PanelOptions, "session" | "renew"> = {},
  ): Promise<CulqiPanel> {
    const fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
    const env = options.env ?? "live";
    const renew = () => signIn(fetcher, email, password, env);
    const session = await renew();
    await options.onSession?.(session);
    return new CulqiPanel({ ...options, session, renew });
  }

  private async setSession(session: PanelSession) {
    this.session = session;
    await this.onSession?.(session);
  }

  private async signInAgain(): Promise<void> {
    if (!this.renew) {
      throw new PanelAuthError("The session expired. Sign in again.");
    }
    await this.setSession(await this.renew());
  }

  private expired(): boolean {
    const expiry = tokenExpiry(this.session.accessToken);
    return expiry !== undefined && expiry - EXPIRY_MARGIN_MS <= this.now();
  }

  private send(
    method: Method,
    path: string,
    options: CallOptions,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.session.accessToken}`,
      accept: "application/json",
      "x-culqi-env": envHeader(this.env),
      "x-session-id": this.session.sessionId,
    };
    if (options.hierarchyId) {
      headers["merchant-hierarchy-id"] = options.hierarchyId;
    }
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const query = new URLSearchParams(
      Object.entries(options.query ?? {}).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ).toString();
    return this.fetcher(`${PANEL_API}${path}${query ? `?${query}` : ""}`, {
      method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  }

  /**
   * One panel call. Signs in again before the call when the token expired,
   * and once more when the panel answers 401. The panel may hand back a
   * fresher token in `meta.accessToken`; the session keeps it.
   */
  async request<T>(
    method: Method,
    path: string,
    options: CallOptions = {},
  ): Promise<T> {
    if (this.expired()) await this.signInAgain();
    let response = await this.send(method, path, options);
    if (response.status === 401) {
      await this.signInAgain();
      response = await this.send(method, path, options);
    }
    const text = await response.text();
    let envelope: Envelope<T> | undefined;
    try {
      envelope = JSON.parse(text) as Envelope<T>;
    } catch {
      envelope = undefined;
    }
    const fresher = envelope?.meta?.accessToken;
    if (fresher && fresher !== this.session.accessToken) {
      await this.setSession({ ...this.session, accessToken: fresher });
    }
    if (!response.ok || !envelope?.success) {
      const message =
        errorMessage(envelope?.errors) ??
        `The panel answered HTTP ${response.status}`;
      throw new PanelError(response.status, message);
    }
    return envelope.data as T;
  }

  /** The signed-in user. */
  me(): Promise<PanelUser> {
    return this.request("GET", "/user/me");
  }

  /** Organizations the user can open, each with its merchants. */
  async organizations(): Promise<Organization[]> {
    if (!this.organizationsCache) {
      const data = await this.request<{ merchants: Organization[] }>(
        "GET",
        "/gc/merchants",
      );
      this.organizationsCache = data.merchants;
    }
    return this.organizationsCache;
  }

  /** Every merchant of every organization, flat. */
  async merchants(): Promise<PanelMerchant[]> {
    return (await this.organizations()).flatMap((org) => org.merchants);
  }

  /** The organization that owns the merchants and the merchant ids to ask for. */
  private async scope(
    merchantIds: string[] | undefined,
  ): Promise<{ hierarchyId: string; merchantIds: string[] }> {
    const organizations = await this.organizations();
    const wanted = merchantIds ? new Set(merchantIds) : undefined;
    const org = organizations.find((candidate) =>
      candidate.merchants.some(
        (merchant) => !wanted || wanted.has(merchant.merchantId),
      ),
    );
    if (!org) throw new PanelError(404, "No merchant matches merchantIds.");
    const ids = org.merchants
      .map((merchant) => merchant.merchantId)
      .filter((id) => !wanted || wanted.has(id));
    return { hierarchyId: String(org.id), merchantIds: ids };
  }

  /** Sales (charges the merchant collected), newest first. */
  async sales(options: ListOptions): Promise<PanelPage> {
    const { hierarchyId, merchantIds } = await this.scope(options.merchantIds);
    return this.request("POST", "/sales", {
      hierarchyId,
      body: {
        start: options.page ?? 1,
        size: options.size ?? 100,
        startDate: epochSeconds(options.from, "00:00:00"),
        endDate: epochSeconds(options.to, "23:59:59"),
        merchantIds,
        // The panel's own filter: every product, paid and not paid.
        productTypes: await this.productIds(merchantIds),
        csiList: ["0", "1"],
      },
    });
  }

  /** Every sale in the period, following the pages. */
  async *allSales(options: ListOptions): AsyncGenerator {
    const size = options.size ?? 100;
    for (let page = options.page ?? 1; ; page += 1) {
      // Pages are read in order: the next one depends on this one's total.
      // oxlint-disable-next-line no-await-in-loop
      const result = await this.sales({ ...options, page, size });
      yield* result.results;
      if (page * size >= result.meta.total_records) return;
    }
  }

  /** Deposits to the merchant's bank account and the commission taken. */
  async payments(
    options: Period & { merchantIds?: string[] },
  ): Promise<unknown> {
    const { hierarchyId, merchantIds } = await this.scope(options.merchantIds);
    return this.request("POST", "/gc/payments", {
      hierarchyId,
      body: {
        startDate: options.from,
        endDate: options.to,
        merchantIds,
        currency: "PEN",
      },
    });
  }

  /** Disputes (controversias) opened against the merchant's sales. */
  async disputes(options: ListOptions): Promise<PanelPage> {
    const { hierarchyId, merchantIds } = await this.scope(options.merchantIds);
    return this.request("POST", "/disputes", {
      hierarchyId,
      body: {
        start: options.page ?? 1,
        size: options.size ?? 100,
        startDate: options.from,
        endDate: options.to,
        merchantIds,
      },
    });
  }

  /** Payment links created in the panel, with how many times each was used. */
  async links(options: { merchantIds?: string[] } = {}): Promise<unknown> {
    const { hierarchyId, merchantIds } = await this.scope(options.merchantIds);
    const merchants = (await this.merchants()).filter((merchant) =>
      merchantIds.includes(merchant.merchantId),
    );
    const publicKeys = merchants.flatMap((merchant) =>
      merchant.products.flatMap((product) =>
        product.publicKey ? [product.publicKey] : [],
      ),
    );
    return this.request("POST", "/payment-links/list", {
      hierarchyId,
      body: {
        size: 100,
        start: 1,
        startDate: "2019-01-01T00:00:00Z",
        endDate: new Date(this.now()).toISOString(),
        publicKeys,
        merchantIds,
      },
    });
  }

  /** What a link can be made with: statuses, payment methods and the merchant's amount limits. */
  async linkOptions(merchantId: string): Promise<unknown> {
    const { hierarchyId, merchantId: id } = await this.linkScope(merchantId);
    const [statuses, paymentMethods, amountLimits] = await Promise.all([
      this.request("GET", "/payment-links/status", { hierarchyId }),
      this.paymentMethods(hierarchyId),
      this.request("GET", "/payment-links/deduction-rules", {
        hierarchyId,
        query: { merchantIds: id },
      }),
    ]);
    return { statuses, paymentMethods, amountLimits };
  }

  /** One link by code or slug, with the sales it received. */
  async link(codeOrSlug: string, merchantId: string): Promise<unknown> {
    const scope = await this.linkScope(merchantId);
    const info = await this.linkInfo(codeOrSlug, scope);
    const detail = await this.request(
      "GET",
      `/payment-links/detail/${info.slug}`,
      {
        hierarchyId: scope.hierarchyId,
        query: { publicKeys: scope.publicKey, merchantId: scope.merchantId },
      },
    );
    return { info, detail };
  }

  /**
   * Changes a link's use limit, expiry or payment methods. The panel ignores a
   * changed concept, amount or currency, so the call sends the current ones.
   */
  async editLink(
    codeOrSlug: string,
    merchantId: string,
    changes: LinkChanges,
  ): Promise<unknown> {
    assertExpiry(changes.expires, this.now());
    const scope = await this.linkScope(merchantId);
    const info = await this.linkInfo(codeOrSlug, scope);
    const detail = await this.request<LinkDetail>(
      "GET",
      `/payment-links/detail/${info.slug}`,
      {
        hierarchyId: scope.hierarchyId,
        query: { publicKeys: scope.publicKey, merchantId: scope.merchantId },
      },
    );
    const methods = changes.methods
      ? await this.paymentMethods(scope.hierarchyId)
      : [];
    const uses = changes.uses ?? Number(detail.limitUses);
    const expiration = changes.expires
      ? `${changes.expires}:00.000`
      : detail.expirationTime && limaWallTime(detail.expirationTime);
    return this.request("PUT", "/payment-links", {
      hierarchyId: scope.hierarchyId,
      body: {
        linkSlug: info.slug,
        isOpenAmount: detail.isOpenAmount,
        amount: Number(detail.amount),
        concept: detail.concept,
        unlimitedUses: uses === 0,
        limitUses: uses,
        publicKeys: [scope.publicKey],
        currency: detail.currencyISO,
        ...(expiration && { expirationTime: expiration }),
        paymentMethods: changes.methods
          ? changes.methods.map((name) => paymentMethodSlug(methods, name))
          : detail.paymentMethods.map((method) => method.slug),
        maxFeesNumber: detail.maxFeesNumber,
        merchantIds: [scope.merchantId],
      },
    });
  }

  /**
   * Creates a payable link and returns its code, slug and URL. A live link
   * takes real money, so give it an expiry and a use limit.
   */
  async createLink(input: LinkInput): Promise<unknown> {
    assertExpiry(input.expires, this.now());
    const scope = await this.linkScope(input.merchantId);
    const methods = await this.paymentMethods(scope.hierarchyId);
    return this.request("POST", "/payment-links", {
      hierarchyId: scope.hierarchyId,
      body: {
        isOpenAmount: input.amount === undefined,
        amount: input.amount === undefined ? 0 : Math.round(input.amount * 100),
        concept: input.concept,
        unlimitedUses: input.uses === undefined,
        limitUses: input.uses ?? 0,
        publicKeys: [scope.publicKey],
        currency: input.currency ?? "PEN",
        ...(input.expires && { expirationTime: `${input.expires}:00.000` }),
        paymentMethods: (input.methods ?? ["card"]).map((name) =>
          paymentMethodSlug(methods, name),
        ),
        maxFeesNumber: 0,
        merchantIds: [scope.merchantId],
      },
    });
  }

  /** Turns a link on or off. An inactive link answers payers with an error page. */
  async setLinkActive(
    codeOrSlug: string,
    merchantId: string,
    active: boolean,
  ): Promise<unknown> {
    const scope = await this.linkScope(merchantId);
    const info = await this.linkInfo(codeOrSlug, scope);
    return this.request(
      active ? "PATCH" : "DELETE",
      active ? "/payment-links/activate" : "/payment-links",
      {
        hierarchyId: scope.hierarchyId,
        body: {
          linkSlug: info.slug,
          publicKey: scope.publicKey,
          merchantIds: [scope.merchantId],
        },
      },
    );
  }

  private async linkScope(merchantId: string): Promise<LinkScope> {
    const { hierarchyId, merchantIds } = await this.scope([merchantId]);
    const merchant = (await this.merchants()).find((candidate) =>
      merchantIds.includes(candidate.merchantId),
    );
    const publicKey = merchant?.products.find(
      (product) => product.name === "CulqiLink",
    )?.publicKey;
    if (!merchant || !publicKey) {
      throw new PanelError(
        400,
        "Payment links need a merchant with the CulqiLink product. The test environment has none.",
      );
    }
    return { hierarchyId, merchantId: merchant.merchantId, publicKey };
  }

  private linkInfo(
    codeOrSlug: string,
    scope: LinkScope,
  ): Promise<{ slug: string }> {
    return this.request("GET", `/payment-links/info/${codeOrSlug}`, {
      hierarchyId: scope.hierarchyId,
      query: { merchantIds: scope.merchantId },
    });
  }

  private paymentMethods(hierarchyId: string): Promise<LinkPaymentMethod[]> {
    return this.request("GET", "/payment-links/payment-methods", {
      hierarchyId,
    });
  }

  /** Webhooks set up for the merchants, with the id each delete needs. */
  async webhooks(
    options: { merchantIds?: string[] } = {},
  ): Promise<WebhookRow[]> {
    const { hierarchyId, merchantIds } = await this.scope(options.merchantIds);
    return this.request("POST", "/development/webhook/merchant-events", {
      hierarchyId,
      body: { merchantIds, apiVersion: "2.0" },
    });
  }

  /** The events a merchant's webhook can listen to, such as `charge.creation.succeeded`. */
  async webhookEvents(merchantId: string): Promise<unknown> {
    const { hierarchyId } = await this.scope([merchantId]);
    return this.request("POST", "/development/webhook/events", {
      hierarchyId,
      body: { apiVersion: "2.0", merchantId },
    });
  }

  /**
   * Points the webhook with this id at a new URL. The panel does not show a
   * stored login, so an authenticated webhook is removed and added again
   * instead of updated: an update would drop its login.
   */
  async updateWebhook(id: string, url: string): Promise<unknown> {
    const rows = await this.webhooks();
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) throw new PanelError(404, `No webhook has the id ${id}.`);
    if (row.loginActive) {
      throw new PanelError(
        400,
        `Webhook ${id} has a login. Remove it and add it again with the new URL.`,
      );
    }
    const { hierarchyId } = await this.scope([row.merchantId]);
    const [resourceCode, actionCode, result] = splitEvent(row.eventType);
    return this.request("PATCH", "/development/webhook", {
      hierarchyId,
      body: {
        id,
        merchantParent: hierarchyId,
        merchantId: row.merchantId,
        resourceCode,
        actionCode,
        result,
        url,
        productType: row.productType,
        authentication: { enabled: false },
      },
    });
  }

  /** Points one event of one merchant at a URL. Adding the same event again makes a second webhook. */
  async createWebhook(options: WebhookInput): Promise<unknown> {
    const { hierarchyId, merchantIds } = await this.scope([options.merchantId]);
    const [resourceCode, actionCode, result] = splitEvent(options.event);
    const merchantId = merchantIds[0] ?? options.merchantId;
    const merchant = (await this.merchants()).find(
      (candidate) => candidate.merchantId === merchantId,
    );
    return this.request("POST", "/development/webhook", {
      hierarchyId,
      body: {
        merchantParent: hierarchyId,
        merchantId,
        resourceCode,
        actionCode,
        result,
        url: options.url,
        productType: webhookProduct(merchant),
        authentication: options.authentication
          ? { enabled: true, ...options.authentication }
          : { enabled: false },
      },
    });
  }

  /** Removes the webhook with the id `webhooks()` returned. */
  async deleteWebhook(id: string): Promise<unknown> {
    const rows = await this.webhooks();
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) throw new PanelError(404, `No webhook has the id ${id}.`);
    const { hierarchyId } = await this.scope([row.merchantId]);
    const [resourceCode, actionCode, result] = splitEvent(row.eventType);
    return this.request("DELETE", "/development/webhook", {
      hierarchyId,
      query: {
        id,
        merchantId: row.merchantId,
        resourceCode,
        actionCode,
        result,
        productType: row.productType,
      },
    });
  }

  /**
   * What the merchants' API keys received: one row per call with its request
   * and response. Headers and keys are left out, so a row is safe to print.
   */
  async apiLogs(options: ApiLogOptions): Promise<ApiLogPage> {
    const { hierarchyId, merchantIds } = await this.scope(options.merchantIds);
    const merchants = (await this.merchants()).filter((merchant) =>
      merchantIds.includes(merchant.merchantId),
    );
    const page = await this.request<{
      data: Record<string, unknown>[];
      paging: ApiLogPage["paging"];
    }>("POST", "/development/api-logs", {
      hierarchyId,
      body: {
        startDate: String(epochSeconds(options.from, "00:00:00")),
        endDate: String(epochSeconds(options.to, "23:59:59")),
        merchantIds,
        page: options.page ?? 1,
        pageSize: options.size ?? 10,
        productId: [webhookProduct(merchants[0])],
        ...(options.operation && { operationType: options.operation }),
      },
    });
    return {
      paging: page.paging,
      rows: page.data.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([name]) => !LOG_SECRET_FIELDS.has(name)),
        ),
      ),
    };
  }

  /** The operations the logs can be filtered by, each with its numeric id. */
  async apiLogOperations(merchantIds?: string[]): Promise<unknown> {
    const scope = await this.scope(merchantIds);
    return this.request("GET", "/development/api-logs/operations", {
      hierarchyId: scope.hierarchyId,
      query: { merchantIds: scope.merchantIds.join(",") },
    });
  }

  /** The public key and the masked secret key of each product that has keys. */
  async apiKeys(options: { merchantIds?: string[] } = {}): Promise<unknown[]> {
    const { hierarchyId, merchantIds } = await this.scope(options.merchantIds);
    const merchants = (await this.merchants()).filter((merchant) =>
      merchantIds.includes(merchant.merchantId),
    );
    const keys = merchants.flatMap((merchant) =>
      merchant.products
        .filter((product) => product.publicKey)
        .map((product) => ({ merchant, product })),
    );
    return Promise.all(
      keys.map(async ({ merchant, product }) => ({
        merchant: merchant.name,
        product: product.name,
        ...(await this.request<object>("POST", "/gc/development/api-keys", {
          hierarchyId,
          body: {
            merchantIds: [merchant.merchantId],
            productTypeCode: product.alias,
          },
        })),
      })),
    );
  }

  /** The panel's Resumen charts for the merchants. */
  async summary(
    options: { period?: string; merchantIds?: string[] } = {},
  ): Promise<unknown> {
    const { hierarchyId, merchantIds } = await this.scope(options.merchantIds);
    return this.request("POST", "/v1/summary/sales", {
      hierarchyId,
      body: {
        merchantIds,
        period: options.period ?? "last_7_days",
        currency: "PEN",
        productTypes: (await this.productIds(merchantIds)).map(String),
        metrics: [
          "sales_trend",
          "sales_status_distribution",
          "payment_method_distribution",
        ],
      },
    });
  }

  private async productIds(merchantIds: string[]): Promise<number[]> {
    const merchants = await this.merchants();
    const ids = merchants
      .filter((merchant) => merchantIds.includes(merchant.merchantId))
      .flatMap((merchant) => merchant.products.map((product) => product.id));
    return [...new Set(ids)];
  }
}
