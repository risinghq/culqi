import { describe, expect, it } from "vitest";

import {
  Culqi,
  CulqiConnectionError,
  CulqiError,
  isPaid,
  needsThreeDS,
  type Charge,
} from "../src/index";
import { PUBLIC, SECRET, fakeCulqi } from "./support";

const charge = (id: string, extra: Partial<Charge> = {}) =>
  ({
    object: "charge",
    id,
    paid: true,
    outcome: { type: "venta_exitosa" },
    ...extra,
  }) as Charge;

describe("requests", () => {
  it("sends the secret key and the JSON body to api.culqi.com", async () => {
    const fake = fakeCulqi({
      "POST api.culqi.com/v2/charges": { body: charge("chr_test_1") },
    });
    const result = await fake.culqi().charges.create({
      amount: 10000,
      currency_code: "PEN",
      email: "a@b.pe",
      source_id: "tkn_test_1",
    });

    const [call] = fake.calls;
    expect(call?.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(call?.headers.get("content-type")).toBe("application/json");
    expect(call?.body).toMatchObject({
      amount: 10000,
      source_id: "tkn_test_1",
    });
    expect(needsThreeDS(result)).toBe(false);
    expect(isPaid(result as Charge)).toBe(true);
  });

  it("creates tokens on secure.culqi.com with the public key", async () => {
    const fake = fakeCulqi({
      "POST secure.culqi.com/v2/tokens": { body: { id: "tkn_test_1" } },
      "POST secure.culqi.com/v2/tokens/yape": { body: { id: "ype_test_1" } },
    });
    const culqi = fake.culqi();
    await culqi.tokens.create({
      card_number: "4111111111111111",
      cvv: "123",
      expiration_month: "09",
      expiration_year: "2030",
      email: "a@b.pe",
    });
    await culqi.tokens.createYape({
      otp: "123456",
      number_phone: "999999999",
      amount: "10000",
    });
    expect(fake.calls.map((c) => c.headers.get("authorization"))).toEqual([
      `Bearer ${PUBLIC}`,
      `Bearer ${PUBLIC}`,
    ]);
  });

  it("refuses to create a token without a public key", async () => {
    const culqi = fakeCulqi({}).culqi({ publicKey: undefined });
    await expect(
      culqi.tokens.createYape({ otp: "1", number_phone: "1", amount: "1" }),
    ).rejects.toThrow("public key");
  });

  it("reads the environment from the key and rejects other keys", () => {
    expect(new Culqi({ secretKey: "sk_live_abc" }).environment).toBe("live");
    expect(new Culqi({ secretKey: SECRET }).environment).toBe("test");
    expect(() => new Culqi({ secretKey: "pk_test_abc" })).toThrow("sk_test_");
  });

  it("marks link calls with the link product and no other resource", async () => {
    const fake = fakeCulqi({
      "GET api.culqi.com/v2/links": { body: { data: [], paging: {} } },
      "GET api.culqi.com/v2/charges": { body: { data: [], paging: {} } },
    });
    const culqi = fake.culqi();
    await culqi.links.list();
    await culqi.charges.list();

    const products = fake.calls.map((call) =>
      call.headers.get("x-culqi-product"),
    );
    expect(products).toEqual(["link", null]);
  });

  it("drops undefined query values and sends the rest", async () => {
    const fake = fakeCulqi({
      "GET api.culqi.com/v2/charges": { body: { data: [], paging: {} } },
    });
    await fake
      .culqi()
      .charges.list({ limit: 5, email: undefined, captured: true });
    expect(fake.calls[0]?.url.search).toBe("?limit=5&captured=true");
  });
});

describe("3-D Secure", () => {
  it("returns the challenge body instead of a charge", async () => {
    const fake = fakeCulqi({
      "POST api.culqi.com/v2/charges": {
        body: { action_code: "REVIEW", object: "authentication" },
      },
    });
    const result = await fake.culqi().charges.create({
      amount: 10000,
      currency_code: "PEN",
      email: "a@b.pe",
      source_id: "tkn_test_1",
    });
    expect(needsThreeDS(result)).toBe(true);
  });
});

describe("errors", () => {
  it("flags the live decline shape as a card error", async () => {
    const fake = fakeCulqi({
      "POST api.culqi.com/v2/charges": {
        status: 400,
        body: {
          object: "error",
          type: "operacion_denegada",
          code: "DNGE0031",
          decline_code: "stolen_card",
          merchant_message: "Tarjeta robada.",
          charge_id: "chr_test_9",
        },
      },
    });
    const error = await fake
      .culqi()
      .charges.create({
        amount: 1000,
        currency_code: "PEN",
        email: "a@b.pe",
        source_id: "tkn_test_1",
      })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      isCardError: true,
      declineCode: "stolen_card",
      trackingId: undefined,
    });
  });

  it("maps a declined card to CulqiError with the tracking id", async () => {
    const fake = fakeCulqi({
      "POST api.culqi.com/v2/charges": {
        status: 402,
        headers: { "x-culqi-tracking-id": "trk-1" },
        body: {
          object: "error",
          type: "card_error",
          code: "card_declined",
          decline_code: "insufficient_funds",
          merchant_message: "Fondos insuficientes",
          user_message: "Tu tarjeta no tiene fondos",
          charge_id: "chr_test_9",
        },
      },
    });
    const error = await fake
      .culqi()
      .charges.create({
        amount: 10000,
        currency_code: "PEN",
        email: "a@b.pe",
        source_id: "tkn_test_1",
      })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(CulqiError);
    expect(error).toMatchObject({
      status: 402,
      isCardError: true,
      declineCode: "insufficient_funds",
      chargeId: "chr_test_9",
      trackingId: "trk-1",
      message: "Fondos insuficientes",
    });
  });

  it("reports a timeout as a connection error, not a CulqiError", async () => {
    const culqi = new Culqi({
      secretKey: SECRET,
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    });
    await expect(culqi.charges.get("chr_test_1")).rejects.toBeInstanceOf(
      CulqiConnectionError,
    );
  });
});

describe("pagination", () => {
  it("follows the cursor until Culqi has no next page", async () => {
    const pages: Record<string, unknown> = {
      "": {
        data: [{ id: "chr_test_1" }, { id: "chr_test_2" }],
        paging: { next: "u", cursors: { before: null, after: "chr_test_2" } },
      },
      chr_test_2: {
        data: [{ id: "chr_test_3" }],
        paging: { next: null, cursors: { before: null, after: "chr_test_3" } },
      },
    };
    const fake = fakeCulqi({
      "GET api.culqi.com/v2/charges": (call) => ({
        body: pages[call.url.searchParams.get("after") ?? ""],
      }),
    });
    const ids: string[] = [];
    for await (const item of fake.culqi().charges.iterate({ limit: 2 })) {
      ids.push(item.id);
    }
    expect(ids).toEqual(["chr_test_1", "chr_test_2", "chr_test_3"]);
  });

  it("walks the numbered pages of the account statement", async () => {
    const fake = fakeCulqi({
      "GET api.culqi.com/v2/balance/operations": (call) => {
        const page = Number(call.url.searchParams.get("page"));
        return {
          body: {
            list: [{ id: `op${page}` }],
            pagination: { page, next_page: page < 3 ? page + 1 : null },
          },
        };
      },
    });
    const ids: unknown[] = [];
    for await (const op of fake.culqi().balance.iterateOperations({
      currency_code: "PEN",
      date_from: 1,
      date_to: 2,
    })) {
      ids.push(op.id);
    }
    expect(ids).toEqual(["op1", "op2", "op3"]);
  });
});
