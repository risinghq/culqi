# @risinghq/culqi-cli

A `culqi` command for agents. It reads the Culqi panel without a browser. It
signs in with the panel account's email and password, the same login the panel
page uses.

It only reads. To take payments, use [`@risinghq/culqi`](../culqi) with API
keys.

## Sign in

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

## Commands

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

## Boundary

The panel's API is not public and may change. The CLI cannot reveal API keys,
create merchants, generate RSA keys or register webhooks. Those need the panel
page.
