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
