#!/usr/bin/env node
import { runCli } from "./cli";
import { defaultSessionPath } from "./session";

process.exitCode = await runCli(process.argv.slice(2), {
  env: process.env,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  sessionPath: defaultSessionPath(process.env),
});
