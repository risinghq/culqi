import type { Fetcher, ThreeDS } from "@risinghq/culqi";

/**
 * 3-D Secure for the test environment, without a browser.
 *
 * Culqi's own 3DS library runs this exchange in an iframe. The service behind
 * it is plain HTTP, so the CLI replays the same requests: device data, the
 * enrollment check, and, for a challenge card, the one-time-code page the test
 * issuer serves.
 *
 * Constraints learned from the live service:
 * - The enrollment answers "not enrolled" until the device data was posted for
 *   the same reference id, so the order of the steps matters.
 * - The challenge return needs the Culqi token id in `MD`, not the id the 3DS
 *   service handed back.
 * - The second charge must reuse the first charge's token and device id.
 */

const SECURE = "https://secure.culqi.com";
const RETURN_URL = "https://api.culqi.com/cybersource_challenge_returned";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const FORM = { "content-type": "application/x-www-form-urlencoded" };

export interface AuthenticateInput {
  fetcher: Fetcher;
  publicKey: string;
  tokenId: string;
  /** Cents. */
  amount: number;
  email: string;
}

export type Authentication =
  | { status: "authenticated"; parameters: ThreeDS }
  | { status: "failed"; reason: string };

interface SetupInfo {
  accessToken: string;
  deviceDataCollectionUrl: string;
  referenceId: string;
}

interface EnrollmentInfo {
  paresStatus?: string;
  veresEnrolled?: string;
  eci?: string;
  eciRaw?: string;
  xid?: string;
  cavv?: string;
  ucafAuthenticationData?: string;
  specificationVersion?: string;
  directoryServerTransactionId?: string;
  stepUpUrl?: string;
  accessToken?: string;
}

interface EnrollmentResponse {
  status?: string;
  consumerAuthenticationInformation?: EnrollmentInfo;
}

/** Runs the 3DS exchange for one token and returns the parameters for the second charge. */
export async function authenticate(
  input: AuthenticateInput,
): Promise<Authentication> {
  const http = new Http(input.fetcher);
  const setup = await http.json<{
    consumerAuthenticationInformation: SetupInfo;
  }>(`${SECURE}/pci-cybersource-setup`, input.publicKey, {
    merchantReferenceId: input.tokenId,
  });
  const info = setup.consumerAuthenticationInformation;

  await sendDeviceData(http, info);

  const enrollment = await http.json<EnrollmentResponse>(
    `${SECURE}/pci-cybersource-enrollment`,
    input.publicKey,
    {
      currency: "PEN",
      totalAmount: (input.amount / 100).toFixed(2),
      email: input.email,
      returnUrl: RETURN_URL,
      merchantReferenceId: input.tokenId,
      fingerprintSessionId: info.referenceId,
      referenceId: info.referenceId,
      deviceInformation: {
        httpBrowserLanguage: "es-PE",
        httpBrowserJavaScriptEnabled: true,
        httpBrowserJavaEnabled: false,
        httpBrowserColorDepth: 24,
        httpBrowserScreenHeight: 1080,
        httpBrowserScreenWidth: 1920,
        httpBrowserTimeDifference: 300,
      },
    },
  );
  return resolve(http, input, enrollment);
}

async function resolve(
  http: Http,
  input: AuthenticateInput,
  enrollment: EnrollmentResponse,
): Promise<Authentication> {
  const result = enrollment.consumerAuthenticationInformation ?? {};
  if (result.stepUpUrl && result.accessToken) {
    return challenge(http, input, result.stepUpUrl, result.accessToken);
  }
  return outcome(enrollment.status, result);
}

/** The enrollment result and the challenge return share this shape. */
function outcome(
  status: string | undefined,
  result: EnrollmentInfo,
): Authentication {
  if (status === "AUTHENTICATION_FAILED") {
    return { status: "failed", reason: "the issuer rejected the card" };
  }
  const secret = result.cavv ?? result.ucafAuthenticationData;
  if (
    result.paresStatus !== "Y" ||
    !secret ||
    !result.specificationVersion ||
    !result.directoryServerTransactionId
  ) {
    return {
      status: "failed",
      reason:
        result.veresEnrolled === "U"
          ? "the issuer did not answer (time-out)"
          : "no authentication result",
    };
  }
  return {
    status: "authenticated",
    parameters: {
      eci: result.eci ?? result.eciRaw,
      xid: result.xid ?? secret,
      cavv: secret,
      protocolVersion: result.specificationVersion,
      directoryServerTransactionId: result.directoryServerTransactionId,
    },
  };
}

/** The 3DS service reads device facts from the browser; a fixed desktop profile satisfies it. */
async function sendDeviceData(http: Http, info: SetupInfo): Promise<void> {
  const collect = new URL(info.deviceDataCollectionUrl);
  const orgUnitId = claim(info.accessToken, "OrgUnitId");
  await http.text(info.deviceDataCollectionUrl, {
    method: "POST",
    headers: FORM,
    body: new URLSearchParams({ JWT: info.accessToken }).toString(),
  });
  const render = `${collect.origin}/mdcweb/V2/Browser/Render?referenceId=${info.referenceId}&orgUnitId=${orgUnitId}&threatmetrix=true&tmEventType=PAYMENT&geolocation=false&alias=Default&origin=CruiseAPI`;
  await http.text(`${collect.origin}/mdcweb/V2/Browser/SaveBrowserData`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": USER_AGENT,
      "x-requested-with": "XMLHttpRequest",
      origin: collect.origin,
      referer: render,
    },
    body: JSON.stringify({
      BinSessionId: crypto.randomUUID(),
      Cookies: { Legacy: true, LocalStorage: true, SessionStorage: true },
      DeviceChannel: "Browser",
      Extended: {
        Browser: {
          Adblock: false,
          AvailableJsFonts: [],
          DoNotTrack: "unknown",
          JavaEnabled: false,
        },
        Device: {
          ColorDepth: 24,
          Cpu: "unknown",
          Platform: "Win32",
          TouchSupport: {
            MaxTouchPoints: 0,
            OnTouchStartAvailable: false,
            TouchEventCreationSuccessful: false,
          },
        },
      },
      Fingerprint: "538e489cccb4be790b6540a513aaf0a4",
      FingerprintDetails: { Version: "1.5.1" },
      FingerprintingTime: 166,
      Language: "es-PE",
      OrgUnitId: orgUnitId,
      Origin: "CruiseAPI",
      Plugins: [],
      ReferenceId: info.referenceId,
      Referrer: info.deviceDataCollectionUrl,
      Screen: {
        CCAScreenSize: "02",
        FakedResolution: false,
        Ratio: 1920 / 1080,
        Resolution: "1920x1080",
        UsableResolution: "1920x1032",
      },
      ThreatMetrixEnabled: false,
      ThreatMetrixEventType: "PAYMENT",
      TimeOffset: 300,
      UserAgent: USER_AGENT,
      UserAgentDetails: { FakedBrowser: false, FakedOS: false },
    }),
  });
}

/**
 * The challenge card. The test issuer prints its one-time code on the page, so
 * the CLI reads the code from there. A live issuer would not.
 */
async function challenge(
  http: Http,
  input: AuthenticateInput,
  stepUpUrl: string,
  accessToken: string,
): Promise<Authentication> {
  const md = JSON.stringify({
    token: input.tokenId,
    returnUrl: RETURN_URL,
    tracing: {
      traceId: crypto.randomUUID().replaceAll("-", ""),
      spanId: crypto.randomUUID().replaceAll("-", "").slice(0, 16),
      parentId: null,
    },
  });
  const stepUp = fields(
    await http.text(stepUpUrl, form({ JWT: accessToken, MD: md })),
  );
  const prompt = await http.text(
    required(stepUp, "acsUrl"),
    form({
      creq: required(stepUp, "payload"),
      threeDSSessionData: required(stepUp, "mcsId"),
    }),
  );
  const code = /OTP:\s*(\d+)/.exec(prompt)?.[1];
  if (!code) {
    return { status: "failed", reason: "the test issuer showed no code" };
  }
  const prompted = fields(prompt);
  const answered = await http.text(
    required(stepUp, "acsUrl"),
    form({
      challengeDataEntry: code,
      acsTransId: required(prompted, "acsTransId"),
      threeDSSessionData: required(prompted, "threeDSSessionData"),
    }),
  );
  const response = await http.text(...submission(answered));
  const token = fields(response).get("responseJwt");
  if (!token) {
    return { status: "failed", reason: "the issuer sent no response" };
  }
  const returned = await http.text(
    `${required(stepUp, "baseUrl")}/V1/Cruise/TermRedirection`,
    form({
      McsId: required(stepUp, "redirect-mcsId"),
      CardinalJWT: (JSON.parse(token) as { CardinalJWT: string }).CardinalJWT,
      Error: "",
    }),
  );
  const done = await http.text(...submission(returned));
  return finalResult(done);
}

/** Culqi's return page hands the result to the parent window with `postMessage`. */
function finalResult(page: string): Authentication {
  const match = /postMessage\((\{.*\}),\s*'/s.exec(page);
  if (!match?.[1]) {
    return { status: "failed", reason: "Culqi sent no authentication result" };
  }
  const body = JSON.parse(match[1]) as EnrollmentResponse;
  return outcome(body.status, body.consumerAuthenticationInformation ?? {});
}

class Http {
  constructor(private readonly fetcher: Fetcher) {}

  async json<T>(url: string, publicKey: string, body: unknown): Promise<T> {
    const response = await this.fetcher(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${publicKey}`,
        "x-culqi-product": "online",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`3DS step failed: ${url} answered ${response.status}`);
    }
    return (await response.json()) as T;
  }

  async text(url: string, init: RequestInit): Promise<string> {
    const response = await this.fetcher(url, init);
    if (!response.ok) {
      throw new Error(`3DS step failed: ${url} answered ${response.status}`);
    }
    return response.text();
  }
}

function form(values: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { ...FORM, "user-agent": USER_AGENT },
    body: new URLSearchParams(values).toString(),
  };
}

/** The request a page's auto-submitted form would make. */
function submission(page: string): [string, RequestInit] {
  const action = /<form[^>]*\saction="([^"]+)"/i.exec(page)?.[1];
  if (!action) throw new Error("3DS step failed: the page has no form");
  return [decode(action), form(Object.fromEntries(fields(page)))];
}

/** Every `<input>` of a page by name and by id, with the value a browser would send. */
function fields(page: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const tag of page.matchAll(/<input\b[^>]*>/gi)) {
    const value = decode(/\svalue\s*=\s*"([^"]*)"/i.exec(tag[0])?.[1] ?? "");
    for (const key of ["name", "id"]) {
      const found = new RegExp(`\\s${key}\\s*=\\s*"([^"]*)"`, "i").exec(tag[0]);
      if (found?.[1]) values.set(found[1], value);
    }
  }
  return values;
}

function required(values: Map<string, string>, name: string): string {
  const value = values.get(name);
  if (!value) throw new Error(`3DS step failed: the page has no ${name}`);
  return value;
}

function decode(text: string): string {
  return text
    .replaceAll("&quot;", '"')
    .replaceAll("&#x2B;", "+")
    .replaceAll("&amp;", "&");
}

function claim(jwt: string, name: string): string {
  const payload = jwt.split(".")[1] ?? "";
  const claims = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8"),
  ) as Record<string, string>;
  const value = claims[name];
  if (!value) throw new Error(`3DS step failed: the token has no ${name}`);
  return value;
}
