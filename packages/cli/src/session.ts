import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { PanelSession } from "./auth";

/** `$XDG_STATE_HOME/culqi/session.json`, or `~/.local/state/culqi/session.json`. */
export function defaultSessionPath(env: Record<string, string | undefined>) {
  const state = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(state, "culqi", "session.json");
}

export async function loadSession(
  path: string,
): Promise<PanelSession | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as PanelSession;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** The file holds an access token, so only its owner may read it. */
export async function saveSession(path: string, session: PanelSession) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify(session), { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function clearSession(path: string) {
  await rm(path, { force: true });
}
