// Shared constants, visual badges, terminal snapshot, and shell helpers for Herdr Chats.
import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, exec, terminals } from "herdr";
import { stop, withFocusRing } from "./focus.js";
import {
  botIconFor,
  formatSlugLabel,
  harnessGlyph,
  projectIdentity,
  utf8ByteLength,
} from "./model.js";
import { RADIUS, TEXT } from "./ui/tokens.js";

export const MOD = "mods/nexus-chats";
export const STORE_REL = ".local/state/herdr-chats";
export const IMAGE_CACHE = "cache/chats";
export const MAX_CACHED_THREADS = 30;
export const MAX_CACHED_IMAGES = 64;
export const READ_LIMIT = 1024 * 1024; // readTextFile's cap

/** Whether readTextFile's text is at its cap, so it may be cut short. */
export const atReadLimit = (raw) => typeof raw === "string" && raw.length >= READ_LIMIT / 4 && utf8ByteLength(raw) >= READ_LIMIT;

export const sh = (script, args = []) => exec("sh", ["-c", script, "sh", ...args]);

export function alpha(hex, a) {
  if (typeof hex !== "string") return "#ffffff18";
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim());

  if (!m) return hex;
  const full = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  const own = full.length === 8 ? parseInt(full.slice(6), 16) : 255;
  const share = parseInt(a, 16);

  if (!Number.isFinite(share)) return hex;

  return `#${full.slice(0, 6)}${Math.round((own * share) / 255).toString(16).padStart(2, "0")}`;
}

export const withMono = (font, el) => el.font_family(font);

export function programBadge(t, font, programKey, programObj, size = 18, radius = RADIUS.sm) {
  if (programObj?.icon) {
    const iconSize = size >= 24 ? size - 8 : size >= 20 ? size - 6 : size - 2;

    const icon = programObj.tint
      ? svg(programObj.icon).size(iconSize).text_color(t.muted)
      : image(programObj.icon).size(iconSize);

    return h_flex()
      .size(size)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(radius)
      .bg(alpha(t.foreground, "0c"))
      .border_1()
      .border_color(alpha(t.foreground, "14"))
      .child(icon);
  }

  const botIcon = botIconFor(programKey, MOD);

  if (botIcon) {
    return h_flex()
      .size(size)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(radius)
      .overflow_hidden()
      .border_1()
      .border_color(alpha(t.foreground, "16"))
      .child(image(botIcon).size(size));
  }

  const g = harnessGlyph(programKey);
  const toneColor = t[g.tone] ?? t.muted;
  const textSize = size <= 20 ? TEXT.micro : size <= 24 ? TEXT.label : TEXT.body;

  return h_flex()
    .size(size)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(radius)
    .bg(alpha(toneColor, "1f"))
    .border_1()
    .border_color(alpha(toneColor, "33"))
    .child(withMono(font, div().text_size(textSize).font_semibold().text_color(toneColor).child(g.text)));
}

/** What unified.js needs from this file to draw in the same visual language. */
export const KIT = { MOD, alpha, withMono, programBadge, stop, withFocusRing };

export function isSyntheticPutMessage(m, atts) {
  if (!atts.length) return false;

  if (m.kind === "put") return true;

  if (atts.length === 1 && atts[0]?.name && typeof m.text === "string" && m.text.trim() === `Sent file ${atts[0].name}`) {
    return true;
  }

  return false;
}

export function extractSessionLabel(labels) {
  if (!labels || typeof labels !== "object") return null;

  for (const k of ["pi.session.file", "pi.session", "agy.session", "antigravity.session", "claude.session", "codex.session"]) {
    if (typeof labels[k] === "string" && labels[k].trim()) return labels[k].trim();
  }

  return null;
}

export function liveTerminalMap(fgPids) {
  const map = new Map();

  for (const term of terminals() ?? []) {
    if (!term?.address) continue;
    const probedPid = fgPids?.has(term.address) ? fgPids.get(term.address) : undefined;
    const isShell = Boolean(term.program?.shell) || probedPid === 0;
    const isAgent = !isShell && Boolean(term.status || term.program?.agent);
    const labels = term.labels && typeof term.labels === "object" ? term.labels : null;

    const projTitle =
      (typeof labels?.["proj.title"] === "string" && labels["proj.title"].trim()) ||
      (typeof labels?.["project.title"] === "string" && labels["project.title"].trim()) ||
      null;

    const isSubagent = Boolean(term.parent || labels?.parent || labels?.["project.role"] === "worker");
    const rawName = typeof term.name === "string" ? term.name.trim() : null;

    const subName = isSubagent && rawName && !/^\d+$/.test(rawName) && rawName !== term.address
      ? formatSlugLabel(rawName)
      : null;

    map.set(term.address, {
      address: term.address,
      name: projTitle || subName || term.name || term.title || term.address,
      title: projTitle || subName || term.title || term.name || term.address,
      projTitle,
      isSubagent,
      rawName,
      labels,
      ...projectIdentity(term),
      status: term.status || null,
      isShell,
      isAgent,
      turn: Number.isFinite(Number(term.turn)) ? Number(term.turn) : null,
      sessionId: extractSessionLabel(labels),
      fgPid: probedPid && probedPid > 0 ? probedPid : null,
      programKey: term.report?.app || term.program?.key || null,
      program: term.program || null,
    });
  }

  for (const a of agents() ?? []) {
    if (!a?.address) continue;
    const prev = map.get(a.address) || {};
    const probedPid = fgPids?.has(a.address) ? fgPids.get(a.address) : undefined;
    const isShell = Boolean(a.program?.shell) || probedPid === 0;
    const preferred = prev.projTitle || (prev.isSubagent && prev.rawName && !/^\d+$/.test(prev.rawName) ? formatSlugLabel(prev.rawName) : null);
    map.set(a.address, {
      ...prev,
      address: a.address,
      name: preferred || a.pane_name || a.tab_name || prev.name || a.address,
      title: preferred || a.pane_name || a.tab_name || a.title || prev.title || a.address,
      status: a.status || prev.status || "idle",
      isShell,
      isAgent: !isShell,
      fgPid: probedPid && probedPid > 0 ? probedPid : (prev.fgPid ?? null),
      programKey: a.app || a.program?.key || prev.programKey || null,
      program: a.program || prev.program || null,
    });
  }

  return map;
}
