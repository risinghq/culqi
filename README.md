# culqi

Two packages for Culqi, in one bun workspace.

| Package               | Directory        | What it is                                                                                                                                                                                                                    |
| --------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@risinghq/culqi`     | `packages/culqi` | The payments client for the public API. It is on npm.                                                                                                                                                                         |
| `@risinghq/culqi-cli` | `packages/cli`   | The `culqi` command. It reads the panel with the panel's email and password, and runs test sales with the test keys. It needs no browser. It is private: it is not on npm, and it uses `@risinghq/culqi` from this workspace. |

## Develop

```sh
bun install
bun run check   # secrets, lint, types, tests, build
```

## Release

A release starts only when a consumer needs it. Only `@risinghq/culqi` goes to
npm. Tag the commit `culqi-vX.Y.Z`, equal to its `package.json` version, and
push the tag. `.github/workflows/release.yml` runs `bun run check` and publishes
through npm's trusted publisher.

The CLI runs from a checkout (`bun packages/cli/src/bin.ts`) or as one file:
`bun run --filter @risinghq/culqi-cli build:binary` writes
`packages/cli/dist/culqi`.
