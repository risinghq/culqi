import { Culqi, type CulqiOptions } from "../src/index";

export const SECRET = "sk_test_fakefakefake0000";
export const PUBLIC = "pk_test_fakefakefake0000";

export interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

export interface Answer {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

type Handler = Answer | ((call: Call) => Answer);

/** A Culqi stand-in keyed by "METHOD host/path". It records every call. */
export function fakeCulqi(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const fetcher = async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const call: Call = {
      method: init.method ?? "GET",
      url,
      headers: new Headers(init.headers),
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const route = routes[`${call.method} ${url.host}${url.pathname}`];
    if (!route) throw new Error(`no fake route for ${call.method} ${url.href}`);
    const answer = typeof route === "function" ? route(call) : route;
    return new Response(JSON.stringify(answer.body ?? {}), {
      status: answer.status ?? 200,
      headers: answer.headers,
    });
  };
  const culqi = (options: Partial<CulqiOptions> = {}) =>
    new Culqi({
      secretKey: SECRET,
      publicKey: PUBLIC,
      fetch: fetcher,
      ...options,
    });
  return { calls, culqi };
}
