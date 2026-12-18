import { describe, expect, it } from "vitest";

import { runCli } from "../src/cli";
import { fakeServer, type Call, type Handler } from "./support";

const PARAMETERS = {
  paresStatus: "Y",
  eci: "05",
  cavv: "cavv-1",
  xid: "xid-1",
  specificationVersion: "2.2.0",
  directoryServerTransactionId: "ds-1",
};

const ACCESS_TOKEN = `h.${Buffer.from(JSON.stringify({ OrgUnitId: "org-1" })).toString("base64url")}.s`;

const input = (name: string, value: string) =>
  `<input type="hidden" id="${name}" name="${name}" value="${value}"/>`;

/** What the 3DS service answers to the enrollment check, per card behaviour. */
const ENROLLMENTS = {
  frictionless: {
    status: "AUTHENTICATION_SUCCESSFUL",
    consumerAuthenticationInformation: PARAMETERS,
  },
  challenge: {
    status: "PENDING_AUTHENTICATION",
    consumerAuthenticationInformation: {
      paresStatus: "C",
      stepUpUrl: "https://collect.test/step-up",
      accessToken: "step-up-jwt",
    },
  },
  rejected: {
    status: "AUTHENTICATION_FAILED",
    consumerAuthenticationInformation: { paresStatus: "N" },
  },
  timeout: {
    status: "AUTHENTICATION_SUCCESSFUL",
    consumerAuthenticationInformation: { veresEnrolled: "U" },
  },
};

type Scenario = keyof typeof ENROLLMENTS;

function threeDsServer(scenario: Scenario) {
  let deviceDataSaved = false;
  const routes: Record<string, Handler> = {
    "POST secure.culqi.com/v2/tokens": { body: { id: "tkn_test_1" } },
    "POST api.culqi.com/v2/charges": (call: Call) =>
      (call.body as { authentication_3DS?: unknown }).authentication_3DS
        ? {
            body: {
              id: "chr_test_1",
              paid: true,
              outcome: { type: "venta_exitosa" },
            },
          }
        : { body: { action_code: "REVIEW" } },
    "POST secure.culqi.com/pci-cybersource-setup": {
      body: {
        consumerAuthenticationInformation: {
          accessToken: ACCESS_TOKEN,
          deviceDataCollectionUrl: "https://collect.test/Cruise/Collect",
          referenceId: "ref-1",
        },
      },
    },
    "POST collect.test/Cruise/Collect": { html: "" },
    "POST collect.test/mdcweb/V2/Browser/SaveBrowserData": () => {
      deviceDataSaved = true;
      return { html: "" };
    },
    // Without the device data the service reports the issuer as unreachable.
    "POST secure.culqi.com/pci-cybersource-enrollment": () => ({
      body: deviceDataSaved ? ENROLLMENTS[scenario] : ENROLLMENTS.timeout,
    }),
    "POST collect.test/step-up": {
      html: [
        input("acsUrl", "https://acs.test/creq"),
        input("payload", "creq-1"),
        input("mcsId", "mcs-1"),
        `<input type="hidden" name="McsId" id="redirect-mcsId" value="mcs-2"/>`,
        input("baseUrl", "https://collect.test/centinelapi"),
      ].join(""),
    },
    "POST acs.test/creq": (call) =>
      (call.body as Record<string, string>).challengeDataEntry === "1234"
        ? {
            html: '<form action="https://collect.test/term-url"><input name="cres" value="cres-1"></form>',
          }
        : {
            html: `Enter the code (OTP: 1234) ${input("acsTransId", "acs-1")} ${input("threeDSSessionData", "session-1")}`,
          },
    "POST collect.test/term-url": {
      html: `<input type="hidden" id="responseJwt" value="{&quot;CardinalJWT&quot;: &quot;jwt-1&quot;}" name="responseJwt">`,
    },
    "POST collect.test/centinelapi/V1/Cruise/TermRedirection": {
      html: `<form action="https://api.culqi.com/cybersource_challenge_returned"><input name="MD" value="{&quot;token&quot;:&quot;tkn_test_1&quot;}"></form>`,
    },
    "POST api.culqi.com/cybersource_challenge_returned": {
      html: `<script>window.parent.postMessage(${JSON.stringify({
        status: "AUTHENTICATION_SUCCESSFUL",
        consumerAuthenticationInformation: PARAMETERS,
      })}, 'https://api.culqi.com/cybersource_challenge_returned')</script>`,
    },
  };
  return fakeServer(routes);
}

async function charge(scenario: Scenario) {
  const { fetcher, calls } = threeDsServer(scenario);
  const out: string[] = [];
  const code = await runCli(["charge", "--amount", "10", "--card", "3ds"], {
    env: { CULQI_SECRET_KEY: "sk_test_fake", CULQI_PUBLIC_KEY: "pk_test_fake" },
    out: (t) => out.push(t),
    err: () => undefined,
    sessionPath: "/nonexistent/session.json",
    fetcher,
    now: () => 0,
  });
  return { code, calls, result: JSON.parse(out.join("")) };
}

describe("3-D Secure in the test environment", () => {
  it.each(["frictionless", "challenge"] as const)(
    "charges again with the %s result",
    async (scenario) => {
      const { code, calls, result } = await charge(scenario);
      expect(code).toBe(0);
      expect(result).toMatchObject({ id: "chr_test_1", status: "paid" });

      const charges = calls
        .filter((c) => c.url.pathname === "/v2/charges")
        .map((c) => c.body as Record<string, any>);
      expect(charges).toHaveLength(2);
      expect(charges[1]).toMatchObject({
        source_id: "tkn_test_1",
        authentication_3DS: {
          eci: "05",
          cavv: "cavv-1",
          xid: "xid-1",
          protocolVersion: "2.2.0",
          directoryServerTransactionId: "ds-1",
        },
      });
      expect(charges[1]?.antifraud_details).toEqual(
        charges[0]?.antifraud_details,
      );
    },
  );

  it("sends the one-time code the test issuer shows", async () => {
    const { calls } = await charge("challenge");
    const answer = calls.find(
      (c) => (c.body as Record<string, string>).challengeDataEntry,
    );
    expect(answer?.body).toMatchObject({
      challengeDataEntry: "1234",
      acsTransId: "acs-1",
    });
    const returned = calls.find((c) =>
      c.url.pathname.endsWith("/TermRedirection"),
    );
    expect(returned?.body).toMatchObject({
      McsId: "mcs-2",
      CardinalJWT: "jwt-1",
    });
  });

  it.each([
    ["rejected", "the issuer rejected the card"],
    ["timeout", "the issuer did not answer"],
  ] as const)(
    "reports a %s card as declined and does not charge again",
    async (scenario, reason) => {
      const { code, calls, result } = await charge(scenario);
      expect(code).toBe(0);
      expect(result.status).toBe("declined");
      expect(result.message).toContain(reason);
      expect(
        calls.filter((c) => c.url.pathname === "/v2/charges"),
      ).toHaveLength(1);
    },
  );
});
