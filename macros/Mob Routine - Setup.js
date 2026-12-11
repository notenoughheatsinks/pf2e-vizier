// =====================================================================
// Mob Routine — SETUP
// Pathfinder 2e system, Foundry VTT v12–v14 (Script macro, GM only)
//
// Select ONE token of a creature type and run this macro. Pick the
// steps it does on its turn, in order. The routine is saved on the
// world actor, so every copy of that creature (unlinked tokens too)
// shares it, in this combat and in later ones.
// =====================================================================

const { DialogV2 } = foundry.applications.api;
const FDE = foundry.applications?.ux?.FormDataExtended ?? FormDataExtended;
const MAX_STEPS = 4;
const TARGETING = [
  ["nearest", "Nearest enemy"],
  ["spread", "Spread across enemies"],
  ["random", "Random enemy"],
  ["focus", "All on one enemy (your first target, else nearest)"],
];

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const sel = (name, options, current) =>
  `<select name="${name}">${options
    .map(([v, l]) => `<option value="${esc(v)}" ${String(current) === String(v) ? "selected" : ""}>${esc(l)}</option>`)
    .join("")}</select>`;

const tok = canvas.tokens.controlled[0];
if (!tok?.actor) {
  ui.notifications.warn("Mob Routine: select one token of the creature you want to configure.");
  return;
}
const actor = tok.actor;
const base = game.actors.get(tok.document.actorId) ?? actor;
const saved = base.getFlag("world", "mobRoutine") ?? {};

// Everything a step can do: Strikes, active abilities, spells
const choices = [{ key: "", name: "", label: "— nothing —" }];
for (const s of actor.system.actions ?? []) {
  if (s?.type !== "strike" || !s.variants?.length) continue; // skips area-fire/auto-fire entries
  choices.push({ key: `strike:${s.slug ?? s.label}`, name: s.label, label: `Strike: ${s.label} [1]` });
}
for (const i of actor.itemTypes.action ?? []) {
  const type = i.system.actionType?.value;
  if (type === "passive" || type === "reaction") continue;
  const cost = type === "free" ? 0 : i.system.actions?.value ?? 1;
  choices.push({ key: `item:${i.id}`, name: i.name, label: `${i.name} [${cost}]` });
}
for (const i of actor.itemTypes.spell ?? []) {
  const cost = parseInt(i.system.time?.value) || 2;
  choices.push({ key: `item:${i.id}`, name: i.name, label: `Spell: ${i.name} [${cost}]` });
}

const stepOptions = choices.map((c) => [c.key, c.label]);
let rows = "";
for (let n = 0; n < MAX_STEPS; n++) {
  rows += `<div class="form-group"><label>Step ${n + 1}</label>${sel(`step${n}`, stepOptions, saved.steps?.[n]?.key ?? "")}</div>`;
}

const content = `
  <p>Steps run in order until the turn's actions are spent. Action costs are in [brackets].
  Strikes take the multiple attack penalty automatically.</p>
  ${rows}
  <hr>
  <div class="form-group"><label>Default actions per turn</label>${sel("actions", [[1, "1"], [2, "2"], [3, "3"]], saved.actions ?? 3)}</div>
  <div class="form-group"><label>Targeting</label>${sel("targeting", TARGETING, saved.targeting ?? "nearest")}</div>
  <div class="form-group"><label>Repeat the routine to fill leftover actions</label>
    <input type="checkbox" name="repeat" ${(saved.repeat ?? true) ? "checked" : ""}></div>
  <div class="form-group"><label>Roll damage automatically on hits</label>
    <input type="checkbox" name="autoDamage" ${(saved.autoDamage ?? true) ? "checked" : ""}></div>`;

const result = await DialogV2.wait({
  window: { title: `Mob Routine: ${base.name}` },
  position: { width: 480 },
  content,
  buttons: [
    { action: "save", label: "Save", default: true, callback: (ev, btn) => new FDE(btn.form).object },
    { action: "clear", label: "Clear routine" },
    { action: "cancel", label: "Cancel" },
  ],
  rejectClose: false,
});

if (!result || result === "cancel") return;
if (result === "clear") {
  await base.unsetFlag("world", "mobRoutine");
  ui.notifications.info(`Mob Routine cleared for ${base.name}.`);
  return;
}

const steps = [];
for (let n = 0; n < MAX_STEPS; n++) {
  const key = result[`step${n}`];
  if (!key) continue;
  const c = choices.find((x) => x.key === key);
  steps.push({ key, name: c?.name ?? "" });
}
const cfg = {
  steps,
  actions: Number(result.actions) || 3,
  targeting: result.targeting || "nearest",
  repeat: !!result.repeat,
  autoDamage: !!result.autoDamage,
};

await base.unsetFlag("world", "mobRoutine");
await base.setFlag("world", "mobRoutine", cfg);
ui.notifications.info(`Mob Routine saved for ${base.name}: ${steps.map((s) => s.name).join(" → ") || "(empty)"}`);
