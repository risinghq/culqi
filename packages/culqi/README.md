# @risinghq/culqi

A Culqi payments client for Node, Bun and Cloudflare Workers. It covers charges,
refunds, customers, cards, tokens, plans, subscriptions, orders, payment links,
events and the account statement. It has no runtime dependencies and uses the
platform's `fetch`.

To read the panel (sales, deposits, disputes, links) with the account login
instead of a key, see [`@risinghq/culqi-cli`](../cli).

## Use

```ts
import { Culqi, isPaid, needsThreeDS } from "@risinghq/culqi";

const culqi = new Culqi({
  secretKey: process.env.CULQI_SECRET_KEY, // sk_test_... or sk_live_...
  publicKey: process.env.CULQI_PUBLIC_KEY, // pk_..., only for tokens
});

const token = await culqi.tokens.create({
  card_number: "4111111111111111",
  cvv: "123",
  expiration_month: "09",
  expiration_year: "2030",
  email: "buyer@example.com",
});

const result = await culqi.charges.create({
  amount: 1000, // céntimos: S/ 10.00
  currency_code: "PEN",
  email: "buyer@example.com",
  source_id: token.id,
});

if (needsThreeDS(result)) {
  // Show the 3-D Secure challenge, then create the charge again with the
  // authentication result.
} else if (isPaid(result)) {
  // result.outcome.type === "venta_exitosa"
}
```

`culqi.environment` is `"test"` or `"live"`, read from the secret key. A browser
creates tokens with the public key; a server that handles card numbers does it
through `culqi.tokens`.

## Errors

A 4xx or 5xx answer throws `CulqiError`. It carries `status`, `type`, `code`,
`declineCode`, `merchantMessage`, `userMessage`, `chargeId`, `param` and the
`trackingId` Culqi puts in a response header. `isCardError` is true when the
bank refused the card.

A timeout or a network failure throws `CulqiConnectionError`. The charge may
still exist. The client never retries, because a retry after a timeout could
bill the buyer twice. List the charges by email and amount before you try again.

## Lists

`list` returns one page. `iterate` follows the cursor until the end:

```ts
for await (const charge of culqi.charges.iterate({ limit: 100 })) {
  // ...
}
```

`culqi.balance.operations`, `billingOperations` and `deposits` use numbered
pages and need `currency_code`, `date_from` and `date_to`.
`culqi.balance.iterateOperations` walks them all. They work only for a merchant
with an active statement.

## Webhooks

Culqi does not sign webhooks. Do not trust the body. `resolveWebhook` fetches
the event by id from Culqi, then fetches the object it names, and returns both:

```ts
const { event, resource } = await culqi.resolveWebhook(await request.json());
```

A forged event id throws `CulqiError`, because Culqi has no such event.

## Encrypted payloads

Create an RSA key pair in the Culqi panel, then pass the public key:

```ts
new Culqi({
  secretKey,
  encryption: { id: "rsa-id-from-the-panel", publicKey: pemString },
});
```

Every POST and PATCH body is sealed with AES-256-GCM, the AES key with RSA-OAEP,
and the request carries `x-culqi-rsa-id`.

## What the API does not do

These are panel tasks:

- Creating API keys or merchants.
- Generating the RSA key pair.
- Registering a webhook URL.

## Runtime notes

- On Cloudflare Workers, a `fetch` held on another object throws. The default is
  the global `fetch`. If you pass your own, wrap it:
  `(i, init) => fetch(i, init)`.
- Culqi answers HTTP 401 `Ruta inválida` for an unknown id and for a route the
  merchant's product does not have. The test CulqiOnline merchant has no
  `/v2/links` route.
- A declined card answers HTTP 400 with `type: "operacion_denegada"`, not the
  `card_error` of the docs. `isCardError` accepts both.
- Test card `4111 1111 1111 1111` pays. `4000 0200 0000 0000` is declined as a
  stolen card.

## Develop

```sh
bun install
bun run check
bun run build   # dist/: the JS and types the package exports
```

The tests run against a fake `fetch` and need no key.
