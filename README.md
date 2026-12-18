# culqi

Two packages for Culqi, in one bun workspace.

| Package               | Directory        | What it is                                                                                                                                                             |
| --------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@risinghq/culqi`     | `packages/culqi` | The payments client. It uses the public API with a secret key.                                                                                                         |
| `@risinghq/culqi-cli` | `packages/cli`   | The `culqi` command. It reads the panel (sales, deposits, disputes, payment links, merchants) with the panel's email and password. It needs no API key and no browser. |

The two do not depend on each other. The API keys are for taking payments. The
panel login is for reading the account.

## Develop

```sh
bun install
bun run check   # secrets, lint, types, tests, build
```

## Release

A release starts only when a consumer needs it. Tag the commit and push the tag.
The tag names the package and must equal its `package.json` version:

- `culqi-vX.Y.Z` publishes `@risinghq/culqi`.
- `cli-vX.Y.Z` publishes `@risinghq/culqi-cli`.

`.github/workflows/release.yml` runs `bun run check` and publishes through npm's
trusted publisher.
