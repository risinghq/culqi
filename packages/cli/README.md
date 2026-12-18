# @risinghq/culqi-cli

A `culqi` command for agents. It works without a browser. It is private and not
on npm. Run it from a checkout, or build one file with `bun run build:binary`.

It does two things, with two credentials:

- **Read the panel** with the panel account's email and password, the same login
  the panel page uses.
- **Run test sales** with the test API keys.

## Sign in to the panel

Put the panel login in an ignored `.env`:

```sh
CULQI_USER=you@example.com
CULQI_PWD=...
```

Then run with `bun --env-file .env`:

```sh
bun --env-file .env packages/cli/src/bin.ts login
```

`login` saves a session in `$XDG_STATE_HOME/culqi/session.json` (mode 600).
Treat the file as a credential. When the session expires, the CLI signs in again
if `CULQI_USER` and `CULQI_PWD` are set. With no saved session and no variables,
it exits with code 2 and says `culqi login`.

If the panel asks for a one-time code, the CLI stops with the panel's challenge.
It cannot answer one.

## Read the panel

| Command     | Reads                                             |
| ----------- | ------------------------------------------------- |
| `whoami`    | The signed-in user.                               |
| `merchants` | Organizations and their merchants, with products. |
| `sales`     | Sales in a period. `--all` pages through them.    |
| `payouts`   | Deposits in a period.                             |
| `disputes`  | Disputes in a period.                             |
| `links`     | Payment links.                                    |
| `summary`   | The sales summary.                                |

Flags: `--from YYYY-MM-DD`, `--to YYYY-MM-DD` (Lima days),
`--merchant NAME_OR_ID`, `--page N`, `--size 10|15|25|50|100`, `--test` for the
test panel. Output is JSON.

## Test a payment flow

Set `CULQI_SECRET_KEY` and `CULQI_PUBLIC_KEY` to the **test** keys. A live key
is refused.

```sh
culqi charge --amount 12.50                    # token + charge with a test card
culqi charge --amount 12.50 --manual           # authorize only
culqi capture chr_test_...                     # capture it
culqi refund chr_test_... [--amount 5.00]
culqi order --amount 15                        # a pending cash order (CIP)
culqi sales --test                             # read the result back from the panel
```

`--card` picks a test card: `ok`, `credit`, `mastercard`, `stolen`, `lost`,
`insufficient-funds`, `contact-issuer`, `incorrect-cvv`, `3ds`, `3ds-challenge`,
`3ds-rejected`, `3ds-timeout`, or `yape`. A declined card prints
`"status": "declined"` and exits 0.

The `3ds` cards run 3-D Secure without a browser. `3ds` is frictionless,
`3ds-challenge` goes through the issuer's one-time-code page (the test issuer
prints the code and the CLI reads it), and `3ds-rejected` and `3ds-timeout` end
as declined with the reason in `message`.

A cash order cannot be paid in the test environment: its payment page does not
exist there. The order stays `Pendiente`.

Culqi has no product catalog. Payment links exist only on a CulqiLink merchant.
The test panel has none, so every `links` command fails there.

## Payment links

```sh
culqi links options                            # methods, statuses, amount limits
culqi links create --concept "Curso" --amount 7 --uses 1 \
  --expires "2026-12-20 14:00" --methods card,yape
culqi links show CODE                          # the link and its sales
culqi links edit CODE --uses 2 --expires "2026-12-22 09:30"
culqi links deactivate CODE                    # and `activate` to turn it back on
```

`create` prints the public URL. A live link is payable by anyone with the URL
and moves real money. A test link must be single-use, expire soon and be turned
off right after. `--amount` is in soles; leave it out for an open amount.
`--uses` is the use limit; leave it out for unlimited. `--methods` takes the
names from `links options` (default `card`). `--currency USD` makes a dollar
link; the minimum is exclusive (USD 3.01, S/ 6 to 3300).

The panel refuses an expiry less than five hours ahead with a generic 400: it
compares the Lima wall time with UTC now. The CLI checks this first. `edit`
changes the use limit, the expiry and the methods. The panel ignores a new
concept or amount, so make a new link for those.

## Webhooks, API keys and logs

`culqi webhooks` lists, adds, repoints (`set ID URL`) and removes webhooks.
Adding an event twice makes two webhooks. `culqi keys` shows public keys and
masked secret keys. `culqi logs` shows what the keys received. The CLI never
renews a key.

## Boundary

The panel's API is not public and may change. The CLI cannot reveal a full
secret key, create merchants or generate RSA keys. Those need the panel page.
