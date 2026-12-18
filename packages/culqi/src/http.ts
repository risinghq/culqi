import {
  CulqiConnectionError,
  CulqiError,
  type CulqiErrorBody,
} from "./errors";
import { type EncryptionKey, encryptBody } from "./rsa";

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

export type Query = Record<string, string | number | boolean | undefined>;

export interface Request {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  query?: Query;
  body?: unknown;
  /** `secure` hosts token creation; every other call goes to `api`. */
  host?: "api" | "secure";
  /** Token creation signs with the public key, the rest with the secret key. */
  key?: "secret" | "public";
  /** Seal the body with the merchant RSA key. Needs `encryption` configured. */
  encrypt?: boolean;
}

export interface TransportConfig {
  secretKey: string;
  publicKey: string | undefined;
  baseUrl: string;
  secureUrl: string;
  fetcher: Fetcher;
  timeoutMs: number;
  encryption: EncryptionKey | undefined;
  /** Sent as `x-culqi-product`. Links answer "Ruta inválida" without `link`. */
  product?: string;
}

function queryString(query: Query | undefined): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) params.set(name, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return { merchant_message: text.slice(0, 200) } satisfies CulqiErrorBody;
  }
}

/** The one place that talks HTTP: auth, JSON, timeout and error mapping. */
export class Transport {
  constructor(private readonly config: TransportConfig) {}

  /** The same transport, tagged with a Culqi product for every call. */
  withProduct(product: string): Transport {
    return new Transport({ ...this.config, product });
  }

  async send<T>(request: Request): Promise<T> {
    const { config } = this;
    const key = request.key === "public" ? config.publicKey : config.secretKey;
    if (!key) throw new Error("This call needs the public key (publicKey).");

    const headers: Record<string, string> = {
      authorization: `Bearer ${key}`,
      accept: "application/json",
    };
    if (config.product) headers["x-culqi-product"] = config.product;
    let body: unknown = request.body;
    if (request.encrypt && body !== undefined) {
      if (!config.encryption) {
        throw new Error("encrypt was requested but no encryption key is set.");
      }
      body = await encryptBody(body, config.encryption);
      headers["x-culqi-rsa-id"] = config.encryption.id;
    }
    if (body !== undefined) headers["content-type"] = "application/json";

    const root = request.host === "secure" ? config.secureUrl : config.baseUrl;
    const url = `${root}${request.path}${queryString(request.query)}`;

    let response: Response;
    try {
      response = await config.fetcher(url, {
        method: request.method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (cause) {
      const timedOut = cause instanceof Error && cause.name === "TimeoutError";
      throw new CulqiConnectionError(
        timedOut
          ? `Culqi did not answer within ${config.timeoutMs} ms`
          : "Could not reach Culqi",
        { cause },
      );
    }

    const parsed = await readBody(response);
    if (!response.ok) {
      throw new CulqiError(
        response.status,
        parsed ?? {},
        response.headers.get("x-culqi-tracking-id") ?? undefined,
      );
    }
    return parsed as T;
  }
}
