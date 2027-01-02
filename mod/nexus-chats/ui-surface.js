// What a mod tells `herdr-ctl` it shows, and the few things it lets it do (docs/internals/ui-surface.md). A request comes as the
// mod's own command, `<mod>.ui:<encoded JSON>`; the answer is a file in the caller's private folder, always a new one.
// Only what `read` declares can be acted on, so a control is reachable because its owner said so, never because it was drawn.
import { writeTextFile } from "herdr";

// The caller's folder: `herdr-ctl-<uid>/<request>`. Nothing is written anywhere else.
const DIR = /^\/(?:(?!\.\.?\/)[^/\0]+\/)*herdr-ctl-\d+\/[a-z0-9-]+$/;
const SETTLE = 15, SETTLE_TRIES = 60;

const create = (path, text) => writeTextFile(path, text, null).then(() => true, () => false);
const revOf = (el) => JSON.stringify([el.role, el.label, el.value ?? null]);

/**
 * One mount of one mod. Returns `(command, cx) => boolean`, true when the command was a `ui:` one, for its nextCommand() loop.
 * `read(cx)` gives `{ elements, pending?, info?, needs? }` as things stand now, changing nothing. An element is `{ key, role, label, value }`,
 * with `count` and `detail` to show, `cut` when its owner measured the whole `label` as wider than the room it is drawn in, `selected` when its owner draws it picked out from the rest, `act(want, cx)` or `fill(text, cx)` if it can be done without taking the keyboard, `pick` when it
 * can only be turned on, and `busy` (why) while doing it would cost the person something. `needs` names the mods that hold the rest.
 * `born()` changes when the surface is closed and opened again or shows something else: a ref from before is then stale.
 * @param {{ mod: string, read: (cx: any) => any, born?: () => any }} o
 */
export function uiSurface({ mod, read, born = () => "" }) {
  const mount = Math.random().toString(36).slice(2, 8).padEnd(6, "0");

  const snap = (req, cx) => {
    let body;

    try {
      const { elements, ...rest } = read(cx);
      body = { ...rest, elements: elements.map(({ key, role, label, value = null, count, detail, cut, selected, act, fill }) =>
        ({ key, role, label, value, count, detail, cut: cut || undefined, selected: selected || undefined, can: act ? "act" : fill ? "fill" : undefined, rev: revOf({ role, label, value }) })) };
    } catch (e) { body = { error: String(e?.message ?? e), elements: [] }; }

    return create(`${req.dir}/${mount}.json`, JSON.stringify({ v: 1, mod, mount, born: String(born()), ...body }));
  };

  const act = async (req, cx) => {
    if (req.mount !== mount) return create(`${req.dir}/${mount}.no`, "");

    // One file, one creator: the caller creates it too when it gives up, so a request is either done here or never.
    if (!(await create(`${req.dir}/claim`, mount))) return;
    const say = (r) => create(`${req.dir}/reply.json`, JSON.stringify(r));
    const no = (code, message) => say({ ok: false, code, message });
    const find = () => read(cx).elements.find((x) => x.key === req.key);
    let began = false;

    try {
      if (!(Date.now() < req.exp)) return no("outcome_unknown", "it came too late and was not done");

      if (req.born !== String(born())) return no("stale_ref", "the surface was opened again since");
      const el = find();

      if (!el || revOf(el) !== req.rev) return no("stale_ref", "the element changed since");
      const typed = typeof req.text === "string", go = typed ? el.fill : el.act;

      if (!go) return no("unsupported", `can't ${typed ? "fill" : "act on"} this`);

      if (el.busy) return no("pending", el.busy);
      const want = typed ? req.text.trim() : req.value ?? (el.pick ? true : !el.value);

      if (el.pick && !want) return no("unsupported", "pick another instead");

      if (want !== el.value) {
        began = true;
        go(want, cx);
        cx.notify();

        // Done means it reads back. A filter row with nothing to count goes once it's off.
        for (let i = 0, now = find(); now ? now.value !== want : want; now = find()) {
          if (++i > SETTLE_TRIES) return no("outcome_unknown", "asked for, but it doesn't read back");
          await cx.sleep(SETTLE);
        }
      }

      return say({ ok: true, label: el.label, value: want, rev: revOf({ ...el, value: want }) });
    } catch (e) { return no(began ? "outcome_unknown" : "unsupported", String(e?.message ?? e)); }
  };

  return (command, cx) => {
    if (!command.startsWith("ui:")) return false;
    let req;

    try { req = JSON.parse(decodeURIComponent(command.slice(3))); } catch { return true; }

    if (req?.v !== 1 || !DIR.test(req.dir)) return true;

    // Not awaited: the mod's own commands don't wait for this.
    if (req.op === "snap") void snap(req, cx);
    else if (req.op === "act") void act(req, cx);

    return true;
  };
}

/** A filter's rows as elements, whatever they are: a new or renamed one needs nothing here. The submenus, Clear and the custom range,
 *  which opens fields to type in, aren't switches. `activate(item, cx)` is what a click does. */
export const filterElements = (items, activate) => items
  .filter((x) => typeof x.checked === "boolean" && x.value !== "custom")
  .map((x) => ({ key: `filter:${x.id}`, role: "checkbox", label: x.label, value: x.checked, count: x.rowCount ?? undefined, act: (_want, cx) => activate(x, cx) }));

/** The filter's fixed switches. The menu leaves one out while it would match nothing, but it can still be turned on: `rows(filters)` with
 *  them all on gives its row and its words, shown here as off, with 0. */
export function withFixedSwitches(rows, filters) {
  const drawn = rows(filters), ids = new Set(drawn.map((x) => x.id));
  const fixed = rows({ ...filters, notSeen: true, leadsOnly: true, projectsOnly: true });

  return [...drawn, ...fixed.filter((x) => ["notSeen", "leadsOnly", "projectsOnly"].includes(x.kind) && !ids.has(x.id)).map((x) => ({ ...x, checked: false, rowCount: 0 }))];
}
