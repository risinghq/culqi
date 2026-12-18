export interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

export interface Answer {
  status?: number;
  body?: unknown;
  /** Answers with this HTML instead of JSON. */
  html?: string;
}

export type Handler = Answer | ((call: Call) => Answer);

/** A stand-in for Cognito and the panel, keyed by "METHOD host/path". It records every call. */
export function fakeServer(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const fetcher = async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const call: Call = {
      method: init.method ?? "GET",
      url,
      headers: new Headers(init.headers),
      body: parseBody(init),
    };
    calls.push(call);
    const route = routes[`${call.method} ${url.host}${url.pathname}`];
    if (!route) throw new Error(`no fake route for ${call.method} ${url.href}`);
    const answer = typeof route === "function" ? route(call) : route;
    return new Response(answer.html ?? JSON.stringify(answer.body ?? {}), {
      status: answer.status ?? 200,
    });
  };
  return { calls, fetcher };
}

/** A JSON body parses to a value; a form body parses to its fields. */
function parseBody(init: RequestInit): unknown {
  if (typeof init.body !== "string") return undefined;
  const type = new Headers(init.headers).get("content-type") ?? "";
  return type.includes("x-www-form-urlencoded")
    ? Object.fromEntries(new URLSearchParams(init.body))
    : JSON.parse(init.body);
}
