import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { signIn } from "../src/auth";
import { runCli, type Context } from "../src/cli";
import {
  CulqiPanel,
  PanelAuthError,
  PanelError,
  type PanelSession,
} from "../src/index";
import { fakeServer, type Handler } from "./support";

const PANEL = "api.panel.culqi.com/or-channel-panel/api";
const NOW = Date.parse("2026-12-18T17:00:00Z");

const organization = {
  id: 99251,
  ruc: "20111585521",
  name: "ASOCIACION",
  roles: ["owner"],
  merchants: [
    {
      id: 116951,
      merchantId: "200000000116951",
      parentId: 99251,
      name: "CICAT-SALUD",
      status: "active",
      products: [
        {
          id: 3,
          name: "CulqiLink",
          alias: "L",
          publicKey: "pk_live_fake",
          productType: { id: 3, name: "CulqiLink", alias: "link" },
        },
      ],
    },
    {
      id: 115116,
      merchantId: "200000000115116",
      parentId: 99251,
      name: "ASOCIACION",
      status: "active",
      products: [
        {
          id: 1,
          name: "CulqiFull",
          alias: "F",
          publicKey: null,
          productType: { id: 1, name: "CulqiFull", alias: "full" },
        },
      ],
    },
  ],
};

const ok = (data: unknown) => ({ body: { success: true, data } });

/** An unsigned JWT, enough for the client to read `exp`. */
function jwt(expiresAt: number): string {
  const claims = Buffer.from(
    JSON.stringify({ exp: Math.floor(expiresAt / 1000) }),
  ).toString("base64url");
  return `h.${claims}.s`;
}

/** The panel issues `access-N` tokens, numbered in the order it signs in. */
function fakePanel(routes: Record<string, Handler> = {}) {
  let issued = 0;
  const fake = fakeServer({
    [`POST ${PANEL}/auth/login`]: (call) => {
      const { password } = call.body as { password: string };
      if (password !== "right") {
        return {
          status: 401,
          body: {
            success: false,
            errors: {
              "0": { code: 401, message: "Usuario o contraseña incorrecta" },
            },
            meta: { attemptsLeft: 3, verify: { toVerify: false } },
          },
        };
      }
      issued += 1;
      return ok({ accessToken: `access-${issued}`, sessionId: `s-${issued}` });
    },
    [`GET ${PANEL}/user/me`]: () =>
      ok({
        id: 1,
        firstName: "Ana",
        lastName: "Paz",
        email: "ana@example.com",
      }),
    [`GET ${PANEL}/gc/merchants`]: (call) =>
      call.headers.get("x-culqi-env")
        ? ok({ merchants: [organization] })
        : { status: 500, body: { success: false } },
    [`POST ${PANEL}/sales`]: () =>
      ok({ meta: { size: 10, start: 1, total_records: 0 }, results: [] }),
    [`POST ${PANEL}/disputes`]: () =>
      ok({ meta: { size: 10, start: 1, total_records: 0 }, results: [] }),
    ...routes,
  });
  return { ...fake, issued: () => issued };
}

function panelWith(
  fetcher: ReturnType<typeof fakePanel>["fetcher"],
  options: Partial<ConstructorParameters<typeof CulqiPanel>[0]> = {},
) {
  const saved: PanelSession[] = [];
  const panel = new CulqiPanel({
    session: { accessToken: jwt(NOW + 3_600_000), sessionId: "s-0" },
    fetcher,
    now: () => NOW,
    onSession: (next) => {
      saved.push(next);
    },
    ...options,
  });
  return { panel, saved };
}

describe("panel sign-in and tokens", () => {
  it("signs in with the password and sends the token the panel issued", async () => {
    const { fetcher, calls } = fakePanel();
    let saved: PanelSession | undefined;
    const panel = await CulqiPanel.login("ana@example.com", "right", {
      fetcher,
      onSession: (session) => {
        saved = session;
      },
    });
    expect(calls[0]?.body).toEqual({
      email: "ana@example.com",
      password: "right",
      rememberMe: false,
    });
    expect(saved).toEqual({ accessToken: "access-1", sessionId: "s-1" });
    await panel.me();
    expect(calls.at(-1)?.headers.get("authorization")).toBe("Bearer access-1");
    expect(calls.at(-1)?.headers.get("x-session-id")).toBe("s-1");
  });

  it("rejects a wrong password with the panel's reason and the attempts left", async () => {
    const { fetcher } = fakePanel();
    await expect(
      CulqiPanel.login("ana@example.com", "wrong", { fetcher }),
    ).rejects.toThrow(
      new PanelAuthError("Usuario o contraseña incorrecta (3 attempts left)"),
    );
  });

  it("reports a challenge the client cannot answer", async () => {
    const { fetcher } = fakePanel({
      [`POST ${PANEL}/auth/login`]: ok({
        status: "OTP_REQUIRED",
        challenge: "c-1",
      }),
    });
    await expect(
      CulqiPanel.login("ana@example.com", "right", { fetcher }),
    ).rejects.toMatchObject({ challenge: "OTP_REQUIRED" });
  });

  it("signs in again before a call when the token is about to expire", async () => {
    const { fetcher, calls } = fakePanel();
    const { panel, saved } = panelWith(fetcher, {
      session: { accessToken: jwt(NOW + 30_000), sessionId: "s-0" },
      renew: () => signIn(fetcher, "ana@example.com", "right", "live"),
    });
    await panel.me();
    expect(calls.at(-1)?.headers.get("authorization")).toBe("Bearer access-1");
    expect(saved).toEqual([{ accessToken: "access-1", sessionId: "s-1" }]);
  });

  it("signs in again once and retries when the panel answers 401", async () => {
    let first = true;
    const { fetcher, calls } = fakePanel({
      [`GET ${PANEL}/user/me`]: () => {
        if (!first) return ok({ id: 1 });
        first = false;
        return { status: 401, body: { success: false } };
      },
    });
    const panel = await CulqiPanel.login("ana@example.com", "right", {
      fetcher,
    });
    await expect(panel.me()).resolves.toEqual({ id: 1 });
    expect(
      calls.filter((call) => call.url.pathname.endsWith("/auth/login")),
    ).toHaveLength(2);
  });

  it("fails with a sign-in message when the session expired and nothing can renew it", async () => {
    const { fetcher } = fakePanel();
    const { panel } = panelWith(fetcher, {
      session: { accessToken: jwt(NOW - 1000), sessionId: "s-0" },
    });
    await expect(panel.me()).rejects.toBeInstanceOf(PanelAuthError);
  });

  it("keeps the fresher token the panel returns in meta.accessToken", async () => {
    const { fetcher, calls } = fakePanel({
      [`GET ${PANEL}/user/me`]: () => ({
        body: {
          success: true,
          data: { id: 1 },
          meta: { accessToken: "newer" },
        },
      }),
    });
    const { panel, saved } = panelWith(fetcher);
    await panel.me();
    await panel.me();
    expect(saved).toHaveLength(1);
    expect(saved[0]?.accessToken).toBe("newer");
    expect(calls.at(-1)?.headers.get("authorization")).toBe("Bearer newer");
  });

  it("reports the panel's own error message", async () => {
    const { fetcher } = fakePanel({
      [`POST ${PANEL}/sales`]: () => ({
        status: 400,
        body: {
          success: false,
          errors: {
            "0": {
              code: 400,
              message:
                "size must be one of the following values: 10, 15, 25, 50, 100",
            },
          },
        },
      }),
    });
    const { panel } = panelWith(fetcher);
    await expect(
      panel.sales({ from: "2026-12-01", to: "2026-12-18" }),
    ).rejects.toThrow(
      new PanelError(
        400,
        "size must be one of the following values: 10, 15, 25, 50, 100",
      ),
    );
  });
});

describe("panel queries", () => {
  it("sends x-culqi-env on the first call and the organization id afterwards", async () => {
    const { fetcher, calls } = fakePanel();
    const { panel } = panelWith(fetcher);
    await panel.sales({ from: "2026-12-01", to: "2026-12-18" });
    const merchants = calls.find((call) =>
      call.url.pathname.endsWith("/gc/merchants"),
    );
    const sales = calls.find((call) => call.url.pathname.endsWith("/sales"));
    expect(calls[0]?.headers.get("x-culqi-env")).toBe("live");
    expect(merchants?.headers.get("merchant-hierarchy-id")).toBeNull();
    expect(sales?.headers.get("merchant-hierarchy-id")).toBe("99251");
  });

  it("asks for Lima-time days in epoch seconds, every merchant and every product", async () => {
    const { fetcher, calls } = fakePanel();
    const { panel } = panelWith(fetcher);
    await panel.sales({ from: "2026-12-01", to: "2026-12-18" });
    expect(calls.at(-1)?.body).toEqual({
      start: 1,
      size: 100,
      startDate: Date.parse("2026-12-01T05:00:00Z") / 1000,
      endDate: Date.parse("2026-12-19T04:59:59Z") / 1000,
      merchantIds: ["200000000116951", "200000000115116"],
      productTypes: [3, 1],
      csiList: ["0", "1"],
    });
  });

  it("limits a query to the chosen merchant", async () => {
    const { fetcher, calls } = fakePanel();
    const { panel } = panelWith(fetcher);
    await panel.disputes({
      from: "2026-12-01",
      to: "2026-12-18",
      merchantIds: ["200000000116951"],
    });
    expect(calls.at(-1)?.body).toMatchObject({
      merchantIds: ["200000000116951"],
      startDate: "2026-12-01",
    });
  });

  it("follows every page of sales", async () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({ id: index }));
    const { fetcher } = fakePanel({
      [`POST ${PANEL}/sales`]: (call) => {
        const { start, size } = call.body as { start: number; size: number };
        return ok({
          meta: { size, start, total_records: rows.length },
          results: rows.slice((start - 1) * size, start * size),
        });
      },
    });
    const { panel } = panelWith(fetcher);
    const seen: unknown[] = [];
    for await (const sale of panel.allSales({
      from: "2026-12-01",
      to: "2026-12-18",
      size: 10,
    })) {
      seen.push(sale);
    }
    expect(seen).toEqual(rows);
  });
});

describe("culqi command", () => {
  async function cli(
    fetcher: ReturnType<typeof fakePanel>["fetcher"],
    env: Context["env"] = {},
  ) {
    const dir = await mkdtemp(join(tmpdir(), "culqi-cli-"));
    const sessionPath = join(dir, "state", "session.json");
    const out: string[] = [];
    const err: string[] = [];
    const run = (...argv: string[]) =>
      runCli(argv, {
        env,
        out: (t) => out.push(t),
        err: (t) => err.push(t),
        sessionPath,
        fetcher,
        now: () => NOW,
      });
    return { run, out, err, sessionPath };
  }

  it("signs in, saves a private session and reads the payment links", async () => {
    const { fetcher, calls } = fakePanel({
      [`POST ${PANEL}/payment-links/list`]: () =>
        ok({ links: [{ slug: "abc" }] }),
    });
    const { run, out, sessionPath } = await cli(fetcher, {
      CULQI_USER: "ana@example.com",
      CULQI_PWD: "right",
    });

    expect(await run("login")).toBe(0);
    expect((await stat(sessionPath)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(sessionPath, "utf8"))).toEqual({
      accessToken: "access-1",
      sessionId: "s-1",
    });

    out.length = 0;
    expect(await run("links", "--merchant", "cicat")).toBe(0);
    expect(JSON.parse(out.join(""))).toEqual({ links: [{ slug: "abc" }] });
    expect(calls.at(-1)?.body).toMatchObject({
      merchantIds: ["200000000116951"],
      publicKeys: ["pk_live_fake"],
    });
  });

  it("does not print the access token on login", async () => {
    const { fetcher } = fakePanel();
    const { run, out, err } = await cli(fetcher, {
      CULQI_USER: "a@b.c",
      CULQI_PWD: "right",
    });
    await run("login");
    expect(out.join("") + err.join("")).not.toContain("access-1");
  });

  it("signs in by itself when CULQI_USER and CULQI_PWD are set and no session is saved", async () => {
    const { fetcher } = fakePanel();
    const { run, out, sessionPath } = await cli(fetcher, {
      CULQI_USER: "a@b.c",
      CULQI_PWD: "right",
    });
    expect(await run("whoami")).toBe(0);
    expect(JSON.parse(out.join("")).email).toBe("ana@example.com");
    expect(JSON.parse(await readFile(sessionPath, "utf8"))).toMatchObject({
      accessToken: "access-1",
    });
  });

  it("asks to sign in when there is no session", async () => {
    const { fetcher } = fakePanel();
    const { run, err } = await cli(fetcher);
    expect(await run("whoami")).toBe(2);
    expect(err.join("")).toContain("culqi login");
  });

  it("rejects a size the panel would refuse", async () => {
    const { fetcher } = fakePanel();
    const { run, err } = await cli(fetcher, {
      CULQI_USER: "a@b.c",
      CULQI_PWD: "right",
    });
    await run("login");
    expect(await run("sales", "--size", "3")).toBe(2);
    expect(err.join("")).toContain("--size must be one of 10, 15, 25, 50, 100");
  });
});

describe("webhooks", () => {
  const row = {
    id: "77",
    eventType: "charge.creation.succeeded",
    url: "https://example.com/hook",
    merchantId: "200000000116951",
    productType: "link",
    loginActive: false,
    apiVersion: "2.0",
  };

  it("adds a webhook for one merchant and removes it by id", async () => {
    const { fetcher, calls } = fakePanel({
      [`POST ${PANEL}/development/webhook/merchant-events`]: ok([row]),
      [`POST ${PANEL}/development/webhook`]: ok({ message: "creado" }),
      [`DELETE ${PANEL}/development/webhook`]: ok({ message: "eliminado" }),
    });
    const { panel } = panelWith(fetcher);

    await panel.createWebhook({
      merchantId: "200000000116951",
      event: "charge.creation.succeeded",
      url: "https://example.com/hook",
    });
    expect(calls.at(-1)?.body).toEqual({
      merchantParent: "99251",
      merchantId: "200000000116951",
      resourceCode: "charge",
      actionCode: "creation",
      result: "succeeded",
      url: "https://example.com/hook",
      productType: "link",
      authentication: { enabled: false },
    });

    await panel.deleteWebhook("77");
    const removal = calls.at(-1);
    expect(removal?.method).toBe("DELETE");
    expect(Object.fromEntries(removal?.url.searchParams ?? [])).toEqual({
      id: "77",
      merchantId: "200000000116951",
      resourceCode: "charge",
      actionCode: "creation",
      result: "succeeded",
      productType: "link",
    });
  });

  it("points a webhook at a new URL, but not one that has a login", async () => {
    const { fetcher, calls } = fakePanel({
      [`POST ${PANEL}/development/webhook/merchant-events`]: ok([
        row,
        { ...row, id: "78", loginActive: true },
      ]),
      [`PATCH ${PANEL}/development/webhook`]: ok({ message: "actualizado" }),
    });
    const { panel } = panelWith(fetcher);

    await panel.updateWebhook("77", "https://example.com/new");
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      body: {
        id: "77",
        merchantId: "200000000116951",
        resourceCode: "charge",
        actionCode: "creation",
        result: "succeeded",
        url: "https://example.com/new",
        productType: "link",
        authentication: { enabled: false },
      },
    });

    const before = calls.length;
    await expect(
      panel.updateWebhook("78", "https://example.com/new"),
    ).rejects.toThrow("has a login");
    expect(calls.slice(before).some((call) => call.method === "PATCH")).toBe(
      false,
    );
  });

  it("refuses an event name the panel would not read and a missing id", async () => {
    const { fetcher } = fakePanel({
      [`POST ${PANEL}/development/webhook/merchant-events`]: ok([row]),
    });
    const { panel } = panelWith(fetcher);
    await expect(
      panel.createWebhook({
        merchantId: "200000000116951",
        event: "charge",
        url: "https://example.com/hook",
      }),
    ).rejects.toThrow("must look like charge.creation.succeeded");
    await expect(panel.deleteWebhook("1")).rejects.toThrow(
      "No webhook has the id 1",
    );
  });
});

describe("payment links", () => {
  const methods = [
    { slug: "cardSlug", name: "Tarjeta", alias: "tarjeta", type: "card" },
    { slug: "yapeSlug", name: "Yape", alias: "yape", type: "yape" },
  ];
  const info = { code: "ABC123", slug: "lnk_live_x" };

  it("creates a link in the panel's units, then shows and turns it off and on", async () => {
    const { fetcher, calls } = fakePanel({
      [`GET ${PANEL}/payment-links/payment-methods`]: ok(methods),
      [`POST ${PANEL}/payment-links`]: ok([{ code: "ABC123" }]),
      [`GET ${PANEL}/payment-links/info/ABC123`]: ok(info),
      [`GET ${PANEL}/payment-links/detail/lnk_live_x`]: ok({ sales: [] }),
      [`DELETE ${PANEL}/payment-links`]: ok({ message: "ok" }),
      [`PATCH ${PANEL}/payment-links/activate`]: ok({ message: "ok" }),
    });
    const { panel } = panelWith(fetcher);
    const merchantId = "200000000116951";

    await panel.createLink({
      merchantId,
      concept: "Prueba tecnica",
      amount: 7,
      uses: 1,
      expires: "2026-12-19 14:00",
      methods: ["card", "yape"],
    });
    expect(calls.at(-1)?.body).toEqual({
      isOpenAmount: false,
      amount: 700,
      concept: "Prueba tecnica",
      unlimitedUses: false,
      limitUses: 1,
      publicKeys: ["pk_live_fake"],
      currency: "PEN",
      expirationTime: "2026-12-19 14:00:00.000",
      paymentMethods: ["cardSlug", "yapeSlug"],
      maxFeesNumber: 0,
      merchantIds: [merchantId],
    });

    await panel.createLink({ merchantId, concept: "Monto libre" });
    expect(calls.at(-1)?.body).toMatchObject({
      isOpenAmount: true,
      amount: 0,
      unlimitedUses: true,
      limitUses: 0,
      paymentMethods: ["cardSlug"],
    });
    expect(calls.at(-1)?.body).not.toHaveProperty("expirationTime");

    const shown = await panel.link("ABC123", merchantId);
    expect(shown).toEqual({ info, detail: { sales: [] } });
    const detail = calls.at(-1);
    expect(Object.fromEntries(detail?.url.searchParams ?? [])).toEqual({
      publicKeys: "pk_live_fake",
      merchantId,
    });

    const off = {
      linkSlug: "lnk_live_x",
      publicKey: "pk_live_fake",
      merchantIds: [merchantId],
    };
    await panel.setLinkActive("ABC123", merchantId, false);
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", body: off });
    await panel.setLinkActive("ABC123", merchantId, true);
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", body: off });
  });

  it("edits uses and expiry from the stored link, converting UTC back to Lima time", async () => {
    const detail = {
      concept: "Prueba tecnica",
      amount: "700",
      currencyISO: "PEN",
      isOpenAmount: false,
      limitUses: "1",
      expirationTime: "2026-12-20T19:00:00.000Z",
      maxFeesNumber: 0,
      paymentMethods: [{ slug: "cardSlug" }],
    };
    const { fetcher, calls } = fakePanel({
      [`GET ${PANEL}/payment-links/info/ABC123`]: ok(info),
      [`GET ${PANEL}/payment-links/detail/lnk_live_x`]: ok(detail),
      [`PUT ${PANEL}/payment-links`]: ok(info),
    });
    const { panel } = panelWith(fetcher);
    const merchantId = "200000000116951";

    await panel.editLink("ABC123", merchantId, { uses: 2 });
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      body: {
        linkSlug: "lnk_live_x",
        amount: 700,
        concept: "Prueba tecnica",
        limitUses: 2,
        unlimitedUses: false,
        expirationTime: "2026-12-20 14:00:00.000",
        paymentMethods: ["cardSlug"],
        merchantIds: [merchantId],
      },
    });

    await panel.editLink("ABC123", merchantId, { expires: "2026-12-22 09:30" });
    expect(calls.at(-1)?.body).toMatchObject({
      limitUses: 1,
      expirationTime: "2026-12-22 09:30:00.000",
    });
  });

  it("refuses an expiry less than five hours ahead before calling the panel", async () => {
    const { fetcher, calls } = fakePanel({});
    const { panel } = panelWith(fetcher);
    const merchantId = "200000000116951";
    // NOW is 12:00 in Lima, 17:00 UTC: the wall time must be after 17:00.
    await expect(
      panel.createLink({
        merchantId,
        concept: "x",
        expires: "2026-12-18 16:59",
      }),
    ).rejects.toThrow("less than 5 hours ahead");
    await expect(
      panel.editLink("ABC123", merchantId, { expires: "tomorrow" }),
    ).rejects.toThrow("looks like");
    expect(calls).toEqual([]);
  });

  it("refuses an unknown payment method and a merchant without CulqiLink", async () => {
    const { fetcher } = fakePanel({
      [`GET ${PANEL}/payment-links/payment-methods`]: ok(methods),
    });
    const { panel } = panelWith(fetcher);
    await expect(
      panel.createLink({
        merchantId: "200000000116951",
        concept: "Prueba tecnica",
        methods: ["cheque"],
      }),
    ).rejects.toThrow('Unknown payment method "cheque". Use: tarjeta, yape');
    await expect(
      panel.createLink({
        merchantId: "200000000115116",
        concept: "Prueba tecnica",
      }),
    ).rejects.toThrow("need a merchant with the CulqiLink product");
  });
});

describe("API logs and keys", () => {
  const logRow = {
    id: "log-1",
    method: "POST",
    path: "/v2/charges",
    responseCode: 400,
    response: '{"merchant_message":"Tarjeta rechazada"}',
    requestHeaders: '{"Authorization":"Bearer sk_test_secret"}',
    responseHeaders: "{}",
    merchantKey: "sk_test_secret",
  };

  it("lists what the API received without headers or keys", async () => {
    const { fetcher, calls } = fakePanel({
      [`POST ${PANEL}/development/api-logs`]: ok({
        data: [logRow],
        paging: { limit: 10, totalItems: 1, currentPage: 1, totalPage: 1 },
      }),
    });
    const { panel } = panelWith(fetcher);
    const page = await panel.apiLogs({
      from: "2026-12-18",
      to: "2026-12-18",
      merchantIds: ["200000000116951"],
      operation: "73",
    });
    expect(JSON.stringify(page)).not.toContain("sk_test_secret");
    expect(page.rows).toEqual([
      {
        id: "log-1",
        method: "POST",
        path: "/v2/charges",
        responseCode: 400,
        response: '{"merchant_message":"Tarjeta rechazada"}',
      },
    ]);
    expect(calls.at(-1)?.body).toEqual({
      startDate: String(Date.parse("2026-12-18T05:00:00Z") / 1000),
      endDate: String(Date.parse("2026-12-19T04:59:59Z") / 1000),
      merchantIds: ["200000000116951"],
      page: 1,
      pageSize: 10,
      productId: ["link"],
      operationType: "73",
    });
  });

  it("asks for each product's keys with the product's alias", async () => {
    const { fetcher, calls } = fakePanel({
      [`POST ${PANEL}/gc/development/api-keys`]: ok({
        publicKey: "pk_live_fake",
        privateApiKey: { privateKey: "sk_live_****" },
      }),
    });
    const { panel } = panelWith(fetcher);
    const keys = await panel.apiKeys();
    expect(calls.at(-1)?.body).toEqual({
      merchantIds: ["200000000116951"],
      productTypeCode: "L",
    });
    expect(keys).toEqual([
      {
        merchant: "CICAT-SALUD",
        product: "CulqiLink",
        publicKey: "pk_live_fake",
        privateApiKey: { privateKey: "sk_live_****" },
      },
    ]);
  });
});

describe("culqi test environment", () => {
  const KEYS = {
    CULQI_SECRET_KEY: "sk_test_fake",
    CULQI_PUBLIC_KEY: "pk_test_fake",
  };
  const API = "api.culqi.com/v2";
  const paid = {
    id: "chr_test_1",
    amount: 1000,
    paid: false,
    outcome: { type: "venta_exitosa" },
  };

  function setup(routes: Record<string, Handler>, env: Context["env"] = KEYS) {
    const { fetcher, calls } = fakeServer({
      "POST secure.culqi.com/v2/tokens": { body: { id: "tkn_test_1" } },
      "POST secure.culqi.com/v2/tokens/yape": { body: { id: "ype_test_1" } },
      ...routes,
    });
    const out: string[] = [];
    const err: string[] = [];
    const run = (...argv: string[]) =>
      runCli(argv, {
        env,
        out: (t) => out.push(t),
        err: (t) => err.push(t),
        sessionPath: "/nonexistent/session.json",
        fetcher,
        now: () => NOW,
      });
    const result = () => JSON.parse(out.join(""));
    return { run, calls, out, err, result };
  }

  it("walks a sale: charge, hold, capture, refund", async () => {
    const { run, calls, out, result } = setup({
      [`POST ${API}/charges`]: { body: paid },
      [`POST ${API}/charges/chr_test_1/capture`]: {
        body: { ...paid, paid: true },
      },
      [`GET ${API}/charges/chr_test_1`]: { body: paid },
      [`POST ${API}/refunds`]: { body: { id: "ref_test_1", amount: 1000 } },
    });

    expect(await run("charge", "--amount", "10")).toBe(0);
    expect(result()).toMatchObject({
      id: "chr_test_1",
      status: "paid",
      amount: 1000,
    });
    expect(calls.at(-1)?.body).toMatchObject({
      amount: 1000,
      source_id: "tkn_test_1",
    });
    expect(calls.at(-1)?.body).not.toHaveProperty("capture");

    out.length = 0;
    expect(await run("charge", "--amount", "10", "--manual")).toBe(0);
    expect(result().status).toBe("authorized");
    expect(calls.at(-1)?.body).toMatchObject({ capture: false });

    out.length = 0;
    expect(await run("capture", "chr_test_1")).toBe(0);
    expect(result().paid).toBe(true);

    out.length = 0;
    expect(await run("refund", "chr_test_1")).toBe(0);
    expect(calls.at(-1)?.body).toMatchObject({
      charge_id: "chr_test_1",
      amount: 1000,
      reason: "solicitud_comprador",
    });
  });

  it("reports a decline and a Yape sale as results", async () => {
    const cases = [
      {
        name: "decline",
        args: ["--card", "stolen"],
        charge: {
          status: 400,
          body: { object: "error", user_message: "Tarjeta robada" },
        },
        status: "declined",
      },
      {
        name: "yape",
        args: ["--card", "yape"],
        charge: { body: paid },
        status: "paid",
      },
    ];
    await Promise.all(
      cases.map(async (c) => {
        const { run, result } = setup({ [`POST ${API}/charges`]: c.charge });
        expect(await run("charge", "--amount", "5", ...c.args), c.name).toBe(0);
        expect(result().status, c.name).toBe(c.status);
      }),
    );
  });

  it("creates a pending order that expires in the future", async () => {
    const { run, calls, result } = setup({
      [`POST ${API}/orders`]: { body: { id: "ord_test_1", state: "pending" } },
    });
    expect(await run("order", "--amount", "20")).toBe(0);
    expect(result().id).toBe("ord_test_1");
    expect(calls.at(-1)?.body).toMatchObject({
      amount: 2000,
      expiration_date: Math.floor(NOW / 1000) + 3600,
    });
  });

  it("refuses to run without test keys or with a live key, and sends no request", async () => {
    const cases = [
      { name: "no keys", env: {}, message: "CULQI_SECRET_KEY" },
      {
        name: "live key",
        env: {
          CULQI_SECRET_KEY: "sk_live_fake",
          CULQI_PUBLIC_KEY: "pk_live_fake",
        },
        message: "not a test key",
      },
    ];
    await Promise.all(
      cases.map(async (c) => {
        const { run, calls, err } = setup({}, c.env);
        expect(await run("charge", "--amount", "10"), c.name).toBe(2);
        expect(err.join(""), c.name).toContain(c.message);
        expect(calls, c.name).toHaveLength(0);
      }),
    );
  });

  it("rejects an unknown card, a missing amount and a missing charge id", async () => {
    const cases = [
      {
        argv: ["charge", "--amount", "10", "--card", "gold"],
        message: "--card must be one of",
      },
      { argv: ["charge"], message: "needs --amount" },
      { argv: ["refund"], message: "CHARGE_ID" },
    ];
    await Promise.all(
      cases.map(async (c) => {
        const { run, err } = setup({});
        expect(await run(...c.argv), c.argv.join(" ")).toBe(2);
        expect(err.join(""), c.argv.join(" ")).toContain(c.message);
      }),
    );
  });
});

describe("panel environment header", () => {
  it("sends sandbox for the test environment and live otherwise", async () => {
    const cases = [
      ["test", "sandbox"],
      ["live", "live"],
    ] as const;
    await Promise.all(
      cases.map(async ([env, header]) => {
        const { fetcher, calls } = fakePanel();
        const { panel } = panelWith(fetcher, { env });
        await panel.sales({ from: "2026-12-01", to: "2026-12-18" });
        expect(calls[0]?.headers.get("x-culqi-env"), env).toBe(header);
      }),
    );
  });
});
