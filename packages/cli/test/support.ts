export interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

export interface Answer {
  status?: number;
  body?: unknown;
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
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const route = routes[`${call.method} ${url.host}${url.pathname}`];
    if (!route) throw new Error(`no fake route for ${call.method} ${url.href}`);
    const answer = typeof route === "function" ? route(call) : route;
    return new Response(JSON.stringify(answer.body ?? {}), {
      status: answer.status ?? 200,
    });
  };
  return { calls, fetcher };
}
