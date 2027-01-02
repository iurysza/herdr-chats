// Reading a terminal's identity out of `hc get --json`, shared by every logger that names terminals.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanDisplayName } from "./store.mjs";

export const HC_GET_TIMEOUT_MS = 1500;
const SHELL_NAMES = new Set(["zsh", "bash", "sh", "fish", "nu", "pwsh", "dash", "ksh", "shell"]);

export function detectProgram(info) {
  if (!info || typeof info !== "object") return null;

  const raw =
    info.status?.app ||
    (info.labels?.["pi.session.file"] && "pi") ||
    info.foreground?.name ||
    (Array.isArray(info.argv) && info.argv[0] ? path.basename(String(info.argv[0])) : null);

  if (!raw) return null;
  const lower = String(raw).toLowerCase();

  if (lower.includes("claude")) return "claude";

  if (lower.includes("codex")) return "codex";

  if (lower.includes("antigravity") || lower === "agy") return "agy";

  if (lower.includes("cursor")) return "cursor";

  if (lower.includes("opencode")) return "opencode";

  if (lower === "pi") return "pi";

  return lower;
}

export function extractSessionId(info) {
  const labels = info?.labels;

  if (!labels || typeof labels !== "object") return null;

  for (const k of ["pi.session.file", "pi.session", "agy.session", "antigravity.session", "claude.session", "codex.session"]) {
    if (typeof labels[k] === "string" && labels[k].trim()) return labels[k].trim();
  }

  return null;
}

/** The foreground agent's PID, or null when the terminal's root process is itself in front. */
export function extractAgentPid(info) {
  const fg = Number(info?.foreground?.pid);
  const rootPid = Number(info?.pid);

  if (Number.isInteger(fg) && fg > 0 && fg !== rootPid) return fg;

  return null;
}

export function isPlainShell(info) {
  if (!info || typeof info !== "object") return false;

  if (info.status?.app || info.labels?.["pi.session.file"]) return false;

  if (extractAgentPid(info)) return false;
  const prog = detectProgram(info);

  return !prog || SHELL_NAMES.has(prog);
}

/** `hc get --json` output as the endpoint fields the store records. */
export function terminalFromInfo(info, ref) {
  return {
    address: String(info.address || ref),
    fgPid: extractAgentPid(info),
    sessionId: extractSessionId(info),
    name: cleanDisplayName(info, ref),
    program: detectProgram(info),
    isShell: isPlainShell(info),
    cwd: info.foreground?.cwd || info.cwd || null,
    turn: Number.isFinite(Number(info.turn)) ? Number(info.turn) : null,
  };
}

export function findRealHc(env = process.env) {
  if (env.HERDR_CHATS_REAL_HC) return env.HERDR_CHATS_REAL_HC;
  const localBin = path.join(os.homedir(), ".local", "bin", "hc");

  if (fs.existsSync(localBin)) return localBin;
  const coreBin = path.join(os.homedir(), ".local", "share", "herdr-core", "current", "Contents", "MacOS", "herdr-core");

  if (fs.existsSync(coreBin)) return coreBin;

  return "hc";
}

/** Look up a live terminal. Resolves to null when `hc` fails, times out or answers with something else. */
export function queryTerminal(realHc, ref, env = process.env) {
  if (!ref || !realHc) return Promise.resolve(null);

  return new Promise((resolve) => {
    try {
      execFile(
        realHc,
        ["get", "--json", ref],
        { encoding: "utf8", timeout: HC_GET_TIMEOUT_MS, env: { ...env, HERDR_CHATS_DISABLE: "1" } },
        (err, stdout) => {
          if (err || !stdout) return resolve(null);

          try {
            resolve(terminalFromInfo(JSON.parse(stdout), ref));
          } catch {
            resolve(null);
          }
        },
      );
    } catch {
      resolve(null);
    }
  });
}
