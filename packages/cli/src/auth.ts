import type { Fetcher } from "./http";

export const PANEL_API = "https://api.panel.culqi.com/or-channel-panel/api";

/**
 * What a signed-in panel keeps between runs. The access token is a
 * credential: store it with owner-only permissions and never print it.
 */
export interface PanelSession {
  accessToken: string;
  /** Sent as `x-session-id`. The panel issues it at sign-in. */
  sessionId: string;
}

/** The panel refused the sign-in, or asked for a step the client cannot do. */
export class PanelAuthError extends Error {
  /** Set when the panel asked for a step such as an e-mailed code. */
  readonly challenge: string | undefined;

  constructor(message: string, challenge?: string) {
    super(message);
    this.name = "PanelAuthError";
    this.challenge = challenge;
  }
}

/** The panel names its test side `sandbox`; `test` here is our flag's word. */
export function envHeader(env: "live" | "test"): "live" | "sandbox" {
  return env === "test" ? "sandbox" : "live";
}

interface ErrorItem {
  code?: number;
  message?: string;
}

/** The panel sends `errors` as a list or as an object keyed "0", "1". */
export function errorMessage(
  errors: ErrorItem[] | Record<string, ErrorItem> | undefined,
): string | undefined {
  if (!errors) return undefined;
  return Object.values(errors)[0]?.message;
}

interface LoginAnswer {
  success?: boolean;
  data?: {
    accessToken?: string;
    sessionId?: string;
    status?: string;
    challenge?: string;
  };
  errors?: ErrorItem[] | Record<string, ErrorItem>;
  meta?: { attemptsLeft?: number };
}

/**
 * The panel's own sign-in, the one its login form calls. A wrong password
 * costs an attempt: the panel locks the user after a few.
 */
export async function signIn(
  fetcher: Fetcher,
  email: string,
  password: string,
  env: "live" | "test",
): Promise<PanelSession> {
  const response = await fetcher(`${PANEL_API}/auth/login`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "x-culqi-env": envHeader(env),
    },
    body: JSON.stringify({ email, password, rememberMe: false }),
  });
  const answer = (await response.json().catch(() => ({}))) as LoginAnswer;
  const status = answer.data?.status;
  if (status) {
    throw new PanelAuthError(
      `The panel asked for ${status}, which this client does not answer.`,
      status,
    );
  }
  const { accessToken, sessionId } = answer.data ?? {};
  if (!response.ok || !answer.success || !accessToken || !sessionId) {
    const left = answer.meta?.attemptsLeft;
    const reason =
      errorMessage(answer.errors) ??
      `The panel answered HTTP ${response.status}`;
    throw new PanelAuthError(
      left === undefined ? reason : `${reason} (${left} attempts left)`,
    );
  }
  return { accessToken, sessionId };
}

/** When the token stops working, from its `exp` claim. Undefined if it is not a JWT. */
export function tokenExpiry(token: string): number | undefined {
  const payload = token.split(".")[1];
  if (!payload) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    return typeof claims.exp === "number" ? claims.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}
