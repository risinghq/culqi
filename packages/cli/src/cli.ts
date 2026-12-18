import { parseArgs } from "node:util";

import { PanelAuthError, signIn, type PanelSession } from "./auth";
import { CulqiPanel, PanelError } from "./client";
import type { Fetcher } from "./http";
import {
  SandboxError,
  TEST_CARD_NAMES,
  capture,
  charge,
  createOrder,
  openSandbox,
  refund,
  toCents,
  type TestCard,
} from "./sandbox";
import { clearSession, loadSession, saveSession } from "./session";

const USAGE = `culqi: culqipanel and the Culqi test environment from the terminal, no browser.

  culqi login                 sign in with CULQI_USER and CULQI_PWD
  culqi logout                forget the saved session
  culqi whoami                the signed-in user
  culqi merchants             organizations, merchants and their products
  culqi sales                 sales in a period
  culqi payouts               deposits (abonos) and commission in a period
  culqi disputes              disputes in a period
  culqi links                 payment links
  culqi links options         statuses, payment methods and amount limits
  culqi links show CODE       one link and its sales
  culqi links create --concept TEXT [--amount SOLES] [--uses N] [--expires "YYYY-MM-DD HH:MM"]
                              [--methods card,yape,...] [--currency PEN|USD]
                              make a payable link (live: it takes real money)
  culqi links edit CODE [--uses N] [--expires "YYYY-MM-DD HH:MM"] [--methods card,yape,...]
                              change a link (concept and amount cannot change)
  culqi links activate CODE   turn a link on
  culqi links deactivate CODE turn a link off
  culqi summary               the Resumen charts
  culqi keys                  public keys and masked secret keys
  culqi logs [operations]     what the API keys received, with each response
                              ([--operation ID] [--from] [--to]; ids come from: culqi logs operations)
  culqi webhooks              webhooks set up for the merchants
  culqi webhooks events       the events a webhook can listen to
  culqi webhooks add EVENT URL --merchant TEXT
                              send EVENT (charge.creation.succeeded) to URL
  culqi webhooks set ID URL   point a webhook without a login at a new URL
  culqi webhooks remove ID    delete a webhook (the id comes from the list)
  culqi get PATH              raw panel GET, for example /user/me
  culqi post PATH [JSON]      raw panel POST

Test environment (needs CULQI_SECRET_KEY and CULQI_PUBLIC_KEY, test keys only):
  culqi charge --amount 12.50 [--card NAME] [--manual]
                              a test sale: token, then charge
  culqi capture CHARGE_ID     capture a charge made with --manual
  culqi refund CHARGE_ID      refund it ([--amount 5.00] [--reason ...])
  culqi order --amount 15 [--description TEXT]
                              a pending cash (CIP) order

Then read the result back with: culqi sales --test

Options:
  --card NAME         ${TEST_CARD_NAMES.join(", ")}, or yape (default: ok)
  --manual            authorize only; capture later
  --amount SOLES      for charge, refund and order
  --reason TEXT       refund: duplicado, fraudulento, solicitud_comprador
  --description TEXT  charge and order
  --from YYYY-MM-DD   first day, Lima time (default: 30 days ago)
  --to YYYY-MM-DD     last day, Lima time (default: today)
  --merchant TEXT     only merchants whose name or id contains TEXT
                      (links: the one merchant with CulqiLink, if you leave it out)
  --all               sales: follow every page
  --page N, --size N  page number; size is 10, 15, 25, 50 or 100
  --period NAME       summary: last_7_days, last_30_days, ...
  --test              use the test panel instead of production

Output is JSON. The session lives in $XDG_STATE_HOME/culqi/session.json
(mode 600) and holds an access token: never print or commit it.
`;

export interface Context {
  env: Record<string, string | undefined>;
  out: (text: string) => void;
  err: (text: string) => void;
  sessionPath: string;
  fetcher?: Fetcher;
  now?: () => number;
}

const SIZES = [10, 15, 25, 50, 100] as const;
const DAY = 86_400_000;
/** Lima is UTC-5 all year. */
const LIMA_OFFSET = 5 * 3_600_000;

function limaDay(epochMs: number): string {
  return new Date(epochMs - LIMA_OFFSET).toISOString().slice(0, 10);
}

class UsageError extends Error {}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      from: { type: "string" },
      to: { type: "string" },
      merchant: { type: "string" },
      all: { type: "boolean" },
      page: { type: "string" },
      size: { type: "string" },
      period: { type: "string" },
      test: { type: "boolean" },
      amount: { type: "string" },
      card: { type: "string" },
      manual: { type: "boolean" },
      reason: { type: "string" },
      operation: { type: "string" },
      concept: { type: "string" },
      uses: { type: "string" },
      expires: { type: "string" },
      methods: { type: "string" },
      currency: { type: "string" },
      description: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
}

function pickSize(text: string | undefined) {
  if (text === undefined) return undefined;
  const size = SIZES.find((candidate) => candidate === Number(text));
  if (!size) throw new UsageError(`--size must be one of ${SIZES.join(", ")}`);
  return size;
}

function requireDay(name: string, text: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new UsageError(`--${name} must look like 2026-12-31`);
  }
  return text;
}

/**
 * The saved session, or a fresh sign-in when none is saved. CULQI_USER and
 * CULQI_PWD, when set, also renew a session that expired.
 */
async function openPanel(
  ctx: Context,
  env: "live" | "test",
): Promise<CulqiPanel> {
  const email = ctx.env.CULQI_USER;
  const password = ctx.env.CULQI_PWD;
  const fetcher = ctx.fetcher ?? ((url, init) => fetch(url, init));
  const renew =
    email && password ? () => signIn(fetcher, email, password, env) : undefined;
  const save = (next: PanelSession) => saveSession(ctx.sessionPath, next);
  let session = await loadSession(ctx.sessionPath);
  if (!session && renew) {
    session = await renew();
    await save(session);
  }
  if (!session) throw new UsageError("Not signed in. Run: culqi login");
  return new CulqiPanel({
    session,
    renew,
    env,
    fetcher: ctx.fetcher,
    now: ctx.now,
    onSession: save,
  });
}

async function merchantIds(
  panel: CulqiPanel,
  filter: string | undefined,
): Promise<string[] | undefined> {
  if (!filter) return undefined;
  const wanted = filter.toLowerCase();
  const ids = (await panel.merchants())
    .filter(
      (merchant) =>
        merchant.merchantId === filter ||
        merchant.name.toLowerCase().includes(wanted),
    )
    .map((merchant) => merchant.merchantId);
  if (ids.length === 0) throw new UsageError(`No merchant matches "${filter}"`);
  return ids;
}

async function login(ctx: Context) {
  const email = ctx.env.CULQI_USER;
  const password = ctx.env.CULQI_PWD;
  if (!email || !password) {
    throw new UsageError(
      "Set CULQI_USER and CULQI_PWD (for example with bun --env-file).",
    );
  }
  let saved: PanelSession | undefined;
  const panel = await CulqiPanel.login(email, password, {
    fetcher: ctx.fetcher,
    now: ctx.now,
    onSession: (session) => {
      saved = session;
    },
  });
  if (saved) await saveSession(ctx.sessionPath, saved);
  const me = await panel.me();
  return { signedInAs: me.email, name: `${me.firstName} ${me.lastName}` };
}

/** The commands that use the test keys instead of the panel session. */
async function sandbox(
  name: string,
  positionals: string[],
  values: ReturnType<typeof parse>["values"],
  ctx: Context,
  now: number,
): Promise<unknown> {
  const culqi = openSandbox({ env: ctx.env, fetcher: ctx.fetcher });
  const amount = () => {
    if (!values.amount) throw new UsageError(`culqi ${name} needs --amount`);
    return toCents(values.amount);
  };
  const id = () => {
    if (!positionals[0])
      throw new UsageError(`culqi ${name} needs a CHARGE_ID`);
    return positionals[0];
  };
  switch (name) {
    case "charge": {
      const card = values.card ?? "ok";
      if (card !== "yape" && !TEST_CARD_NAMES.includes(card as TestCard)) {
        throw new UsageError(
          `--card must be one of ${TEST_CARD_NAMES.join(", ")}, yape`,
        );
      }
      return charge(culqi, {
        amount: amount(),
        card: card as TestCard | "yape",
        manualCapture: values.manual ?? false,
        description: values.description,
        fetcher: ctx.fetcher ?? ((url, init) => fetch(url, init)),
        publicKey: ctx.env.CULQI_PUBLIC_KEY ?? "",
      });
    }
    case "capture":
      return capture(culqi, id());
    case "refund":
      return refund(
        culqi,
        id(),
        values.amount ? toCents(values.amount) : undefined,
        values.reason,
      );
    default:
      return createOrder(
        culqi,
        amount(),
        values.description ?? "culqi cli test order",
        now,
      );
  }
}

async function webhooks(
  panel: CulqiPanel,
  positionals: string[],
  only: string[] | undefined,
): Promise<unknown> {
  const [action, first, second] = positionals;
  switch (action) {
    case undefined:
      return panel.webhooks({ merchantIds: only });
    case "events": {
      const merchantId = only?.[0] ?? (await panel.merchants())[0]?.merchantId;
      if (!merchantId) throw new UsageError("No merchant to list events for.");
      return panel.webhookEvents(merchantId);
    }
    case "add": {
      if (!first || !second) {
        throw new UsageError(
          "culqi webhooks add EVENT URL [--merchant TEXT] (EVENT looks like charge.creation.succeeded)",
        );
      }
      const merchantId = only?.[0];
      if (!merchantId || only.length > 1) {
        throw new UsageError(
          "culqi webhooks add needs --merchant for exactly one merchant.",
        );
      }
      return panel.createWebhook({ merchantId, event: first, url: second });
    }
    case "set": {
      if (!first || !second) {
        throw new UsageError("culqi webhooks set ID URL");
      }
      return panel.updateWebhook(first, second);
    }
    case "remove": {
      if (!first) throw new UsageError("culqi webhooks remove ID");
      return panel.deleteWebhook(first);
    }
    default:
      throw new UsageError(`Unknown webhooks command "${action}"`);
  }
}

async function linkMerchant(
  panel: CulqiPanel,
  ids: string[] | undefined,
): Promise<string> {
  const withLinks = (await panel.merchants())
    .filter((merchant) =>
      merchant.products.some((product) => product.name === "CulqiLink"),
    )
    .map((merchant) => merchant.merchantId)
    .filter((id) => !ids || ids.includes(id));
  if (withLinks.length !== 1 || !withLinks[0]) {
    throw new UsageError(
      withLinks.length === 0
        ? "No merchant has the CulqiLink product. The test environment has none."
        : "More than one merchant has payment links: pick one with --merchant.",
    );
  }
  return withLinks[0];
}

function positiveInteger(name: string, text: string | undefined) {
  if (text === undefined) return undefined;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) {
    throw new UsageError(`--${name} must be a whole number of 1 or more`);
  }
  return value;
}

async function links(
  panel: CulqiPanel,
  positionals: string[],
  values: ReturnType<typeof parse>["values"],
  ids: string[] | undefined,
) {
  const [action, code] = positionals;
  if (!action) return panel.links({ merchantIds: ids });
  const merchantId = await linkMerchant(panel, ids);
  switch (action) {
    case "options":
      return panel.linkOptions(merchantId);
    case "show":
    case "activate":
    case "deactivate": {
      if (!code)
        throw new UsageError(`culqi links ${action} needs a link code`);
      if (action === "show") return panel.link(code, merchantId);
      return panel.setLinkActive(code, merchantId, action === "activate");
    }
    case "edit": {
      if (!code) throw new UsageError("culqi links edit needs a link code");
      return panel.editLink(code, merchantId, {
        uses: positiveInteger("uses", values.uses),
        expires: values.expires,
        methods: values.methods?.split(","),
      });
    }
    case "create": {
      if (!values.concept)
        throw new UsageError("culqi links create needs --concept");
      const currency = values.currency ?? "PEN";
      if (currency !== "PEN" && currency !== "USD") {
        throw new UsageError("--currency must be PEN or USD");
      }
      return panel.createLink({
        merchantId,
        concept: values.concept,
        amount: values.amount ? toCents(values.amount) / 100 : undefined,
        currency,
        uses: positiveInteger("uses", values.uses),
        expires: values.expires,
        methods: values.methods?.split(","),
      });
    }
    default:
      throw new UsageError(`Unknown links command "${action}"`);
  }
}

async function command(
  name: string,
  positionals: string[],
  values: ReturnType<typeof parse>["values"],
  ctx: Context,
): Promise<unknown> {
  if (name === "login") return login(ctx);
  if (name === "logout") {
    await clearSession(ctx.sessionPath);
    return { signedOut: true };
  }

  const now = (ctx.now ?? Date.now)();
  if (["charge", "capture", "refund", "order"].includes(name)) {
    return sandbox(name, positionals, values, ctx, now);
  }
  const panel = await openPanel(ctx, values.test ? "test" : "live");
  const period = {
    from: requireDay("from", values.from ?? limaDay(now - 30 * DAY)),
    to: requireDay("to", values.to ?? limaDay(now)),
  };
  const page = values.page ? Number(values.page) : undefined;
  const size = pickSize(values.size);
  const ids = () => merchantIds(panel, values.merchant);

  switch (name) {
    case "whoami":
      return panel.me();
    case "merchants":
      return panel.organizations();
    case "sales": {
      const options = { ...period, merchantIds: await ids(), page, size };
      if (!values.all) return panel.sales(options);
      const results: unknown[] = [];
      for await (const sale of panel.allSales(options)) results.push(sale);
      return { total_records: results.length, results };
    }
    case "payouts":
      return panel.payments({ ...period, merchantIds: await ids() });
    case "disputes":
      return panel.disputes({
        ...period,
        merchantIds: await ids(),
        page,
        size,
      });
    case "links":
      return links(panel, positionals, values, await ids());
    case "summary":
      return panel.summary({
        period: values.period,
        merchantIds: await ids(),
      });
    case "keys":
      return panel.apiKeys({ merchantIds: await ids() });
    case "logs": {
      const options = {
        ...period,
        merchantIds: await ids(),
        page,
        size,
      };
      if (positionals[0] === "operations") {
        return panel.apiLogOperations(options.merchantIds);
      }
      return panel.apiLogs({ ...options, operation: values.operation });
    }
    case "webhooks":
      return webhooks(panel, positionals, await ids());
    case "get":
    case "post": {
      const path = positionals[0];
      if (!path?.startsWith("/")) {
        throw new UsageError(`culqi ${name} needs a path such as /user/me`);
      }
      const orgs = await panel.organizations();
      const hierarchyId = orgs[0] ? String(orgs[0].id) : undefined;
      const body = positionals[1] ? JSON.parse(positionals[1]) : undefined;
      return panel.request(name === "get" ? "GET" : "POST", path, {
        body,
        hierarchyId,
      });
    }
    default:
      throw new UsageError(`Unknown command "${name}"\n\n${USAGE}`);
  }
}

/** Runs one command. Returns the process exit code. */
export async function runCli(argv: string[], ctx: Context): Promise<number> {
  try {
    const { values, positionals } = parse(argv);
    const [name, ...rest] = positionals;
    if (!name || values.help) {
      ctx.out(USAGE);
      return name || values.help ? 0 : 1;
    }
    const result = await command(name, rest, values, ctx);
    ctx.out(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof UsageError || error instanceof SandboxError) {
      ctx.err(`${error.message}\n`);
      return 2;
    }
    if (error instanceof PanelAuthError) {
      const step = error.challenge ? ` (challenge ${error.challenge})` : "";
      ctx.err(`Sign-in failed${step}: ${error.message}\n`);
      return 1;
    }
    if (error instanceof PanelError) {
      ctx.err(`The panel answered ${error.status}: ${error.message}\n`);
      return 1;
    }
    ctx.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
