import { describe, expect, it } from "vitest";

import { CulqiError } from "../src/index";
import { fakeCulqi } from "./support";

describe("resolveWebhook", () => {
  const body = {
    object: "event",
    id: "evt_test_1",
    type: "charge.creation.succeeded",
    creation_date: 1,
    data: JSON.stringify({ object: "charge", id: "chr_test_1" }),
  };

  it("returns the event and the charge as Culqi has them", async () => {
    const fake = fakeCulqi({
      "GET api.culqi.com/v2/events/evt_test_1": {
        body: { ...body, type: "charge.creation.succeeded" },
      },
      "GET api.culqi.com/v2/charges/chr_test_1": {
        body: { id: "chr_test_1", amount: 10000, paid: true },
      },
    });
    const { event, resource } = await fake.culqi().resolveWebhook(body);
    expect(event.type).toBe("charge.creation.succeeded");
    expect(resource).toMatchObject({ id: "chr_test_1", amount: 10000 });
  });

  it("reads the event data when Culqi returns it as an object", async () => {
    const fake = fakeCulqi({
      "GET api.culqi.com/v2/events/evt_test_1": {
        body: { ...body, data: { object: "charge", id: "chr_test_1" } },
      },
      "GET api.culqi.com/v2/charges/chr_test_1": {
        body: { id: "chr_test_1", amount: 10000, paid: true },
      },
    });
    const { resource } = await fake.culqi().resolveWebhook(body);
    expect(resource).toMatchObject({ id: "chr_test_1" });
  });

  it("rejects a forged event Culqi does not know", async () => {
    const fake = fakeCulqi({
      "GET api.culqi.com/v2/events/evt_test_1": {
        status: 404,
        body: { object: "error", type: "resource_error" },
      },
    });
    await expect(fake.culqi().resolveWebhook(body)).rejects.toBeInstanceOf(
      CulqiError,
    );
  });

  it("rejects a body that is not an event", async () => {
    const fake = fakeCulqi({});
    await expect(fake.culqi().resolveWebhook({ hello: 1 })).rejects.toThrow(
      "Not a Culqi event body",
    );
  });
});

describe("payload encryption", () => {
  it("seals the body so the merchant private key opens it", async () => {
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSA-OAEP",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["encrypt", "decrypt"],
    );
    const spki = new Uint8Array(
      await crypto.subtle.exportKey("spki", pair.publicKey),
    );
    const pem = `-----BEGIN PUBLIC KEY-----\n${btoa(String.fromCharCode(...spki))}\n-----END PUBLIC KEY-----`;

    const fake = fakeCulqi({
      "POST api.culqi.com/v2/refunds": { body: { id: "ref_test_1" } },
    });
    await fake
      .culqi({ encryption: { id: "rsa-1", publicKey: pem } })
      .refunds.create({
        amount: 500,
        charge_id: "chr_test_1",
        reason: "duplicado",
      });

    const [call] = fake.calls;
    expect(call?.headers.get("x-culqi-rsa-id")).toBe("rsa-1");
    const sealed = call?.body as Record<string, string>;
    expect(Object.keys(sealed).sort()).toEqual([
      "encrypted_data",
      "encrypted_iv",
      "encrypted_key",
    ]);

    const fromBase64 = (text: string) =>
      Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const rawKey = await crypto.subtle.decrypt(
      { name: "RSA-OAEP" },
      pair.privateKey,
      fromBase64(sealed.encrypted_key ?? ""),
    );
    const aes = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, [
      "decrypt",
    ]);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(sealed.encrypted_iv ?? "") },
      aes,
      fromBase64(sealed.encrypted_data ?? ""),
    );
    expect(JSON.parse(new TextDecoder().decode(plain))).toEqual({
      amount: 500,
      charge_id: "chr_test_1",
      reason: "duplicado",
    });
  });
});
