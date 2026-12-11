// =====================================================================
// Mob Routine — RUN
// Pathfinder 2e system, Foundry VTT v12–v14 (Script macro, GM only)
//
// Who acts:  the creature whose turn it is in the combat tracker.
//            If it isn't a creature with a routine (or there's no
//            combat), the tokens you have selected act instead.
// Targets:   the PCs you have targeted; if none, every living
//            party-aligned token on the scene.
//
// With ACTIONS = null, a small dialog asks how many actions to spend
// (Enter accepts the creature's default). Set ACTIONS to 1, 2 or 3 to
// skip the dialog — e.g. make three copies of this macro called
// "Mob 1", "Mob 2", "Mob 3" for Stream Deck buttons.
// =====================================================================

const ACTIONS = null;     // null = ask; or 1, 2, 3 to skip the dialog
const END_TURN = false;   // true = advance the combat tracker afterwards

const { DialogV2 } = foundry.applications.api;
const FDE = foundry.applications?.ux?.FormDataExtended ?? FormDataExtended;
const TARGETING = [
  ["nearest", "Nearest enemy"],
  ["spread", "Spread across enemies"],
  ["random", "Random enemy"],
  ["focus", "All on one enemy"],
];
const DOS = ["critFail", "fail", "success", "crit"];

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const sel = (name, options, current) =>
  `<select name="${name}">${options
    .map(([v, l]) => `<option value="${esc(v)}" ${String(current) === String(v) ? "selected" : ""}>${esc(l)}</option>`)
    .join("")}</select>`;

const hp = (t) => t.actor?.system?.attributes?.hp?.value ?? 1;
const isDown = (t) =>
  !t?.actor || hp(t) <= 0 || t.actor.statuses?.has?.("dead") || !!t.document.combatant?.isDefeated;
const baseOf = (t) => game.actors.get(t.document.actorId) ?? t.actor;
const routineOf = (t) => baseOf(t)?.getFlag("world", "mobRoutine");

// ---------- 1. Who acts ----------
const hasRoutine = (t) => t?.actor && !isDown(t) && routineOf(t)?.steps?.length;
const current = game.combat?.combatant?.token?.object;
let mob = hasRoutine(current) ? [current] : canvas.tokens.controlled.filter(hasRoutine);
if (!mob.length) {
  ui.notifications.warn("Mob Routine: it isn't the turn of a creature with a saved routine, and none are selected.");
  return;
}

// Memory that lasts across separate turns in the same combat
// (so "spread" keeps rotating and "focus" sticks to one PC)
const memKey = game.combat?.id ?? "no-combat";
globalThis.mobRoutineMemory ??= {};
const mem = (globalThis.mobRoutineMemory[memKey] ??= { spread: 0, focus: {} });

const groups = new Map();
for (const t of mob) {
  const b = baseOf(t);
  if (!groups.has(b.id)) groups.set(b.id, { base: b, cfg: routineOf(t), tokens: [] });
  groups.get(b.id).tokens.push(t);
}

// ---------- 2. Who they can attack ----------
const userTargets = [...game.user.targets].filter((t) => !isDown(t));
const enemies = userTargets.length
  ? userTargets
  : canvas.tokens.placeables.filter(
      // Disposition wins over alliance: PF2e marks every unowned NPC "opposition", even friendly ones
      (t) => {
        const a = t.actor;
        if (!a || ["loot", "party", "army", "vehicle", "hazard"].includes(a.type) || t.document.hidden || isDown(t)) return false;
        const D = CONST.TOKEN_DISPOSITIONS;
        if (t.document.disposition === D.FRIENDLY) return true;
        if (t.document.disposition === D.HOSTILE) return false;
        return a.alliance === "party";
      }
    );
if (!enemies.length) {
  ui.notifications.warn("Mob Routine: no enemies found. Target the PCs you want attacked.");
  return;
}

// ---------- 3. This turn's settings ----------
let form = {};
if (ACTIONS != null) {
  for (const [id, g] of groups) {
    form[`a_${id}`] = ACTIONS;
    form[`t_${id}`] = g.cfg.targeting ?? "nearest";
  }
} else {
let rows = "";
for (const [id, g] of groups) {
  const label = g.tokens.length === 1 ? g.tokens[0].name : `${g.base.name} ×${g.tokens.length}`;
  rows += `<fieldset><legend>${esc(label)}</legend>
    <div class="form-group"><label>Actions this turn</label>${sel(`a_${id}`, [[0, "0 (skip)"], [1, "1"], [2, "2"], [3, "3"]], g.cfg.actions ?? 3)}</div>
    <div class="form-group"><label>Targeting</label>${sel(`t_${id}`, TARGETING, g.cfg.targeting ?? "nearest")}</div>
    <p style="font-size:0.85em;opacity:0.8;margin:0">${esc(g.cfg.steps.map((s) => s.name).join(" → "))}${g.cfg.repeat ? " (repeats)" : ""}</p>
  </fieldset>`;
}

form = await DialogV2.wait({
  window: { title: "Mob Routine: run turn" },
  position: { width: 440 },
  content: rows,
  buttons: [
    { action: "run", label: "Run", default: true, callback: (ev, btn) => new FDE(btn.form).object },
    { action: "cancel", label: "Cancel" },
  ],
  rejectClose: false,
});
if (!form || form === "cancel") return;
}

// ---------- helpers ----------
const originalTargets = [...game.user.targets].map((t) => t.id);
async function setTargets(ids) {
  try {
    if (typeof canvas.tokens.setTargets === "function") {
      canvas.tokens.setTargets(ids, { mode: "replace" });
      return;
    }
  } catch (e) {
    /* fall through to the older API */
  }
  for (const t of [...game.user.targets]) t.setTarget(false, { releaseOthers: false, groupSelection: true });
  for (const id of ids) canvas.tokens.get(id)?.setTarget(true, { releaseOthers: false, groupSelection: true });
}
function dist(a, b) {
  try {
    const d = a.distanceTo?.(b);
    if (Number.isFinite(d)) return d;
  } catch (e) {
    /* fall through */
  }
  return canvas.grid.measurePath([a.center, b.center]).distance;
}
function pickTarget(t, mode) {
  const live = enemies.filter((e) => !isDown(e));
  if (!live.length) return null;
  if (mode === "random") return live[Math.floor(Math.random() * live.length)];
  if (mode === "spread") return live[mem.spread++ % live.length];
  return live.reduce((best, e) => (dist(t, e) < dist(t, best) ? e : best));
}
// PF2e ignores a `skipDialog` option on Strike rolls; it reads Shift from the
// click event instead. A synthetic click with Shift set to the opposite of your
// dialog setting makes every roll skip its dialog.
const noDialog = (kind) =>
  new MouseEvent("click", {
    shiftKey: !!game.user.settings?.[kind === "check" ? "showCheckDialogs" : "showDamageDialogs"],
  });
function itemCost(item) {
  if (item.type === "spell") return parseInt(item.system.time?.value) || 2;
  if (item.system.actionType?.value === "free") return 0;
  return item.system.actions?.value ?? 1;
}

// ---------- 4. Run it ----------
const summary = [];
try {
  for (const [id, g] of groups) {
    const actions = Number(form[`a_${id}`]);
    const mode = form[`t_${id}`] || "nearest";
    if (!actions) continue;
    const tally = { crit: 0, success: 0, fail: 0, critFail: 0, abilities: 0 };

    for (const t of g.tokens) {
      if (isDown(t)) continue;

      let target;
      if (mode === "focus") {
        // Your current target wins; otherwise keep hitting whoever this
        // creature type focused last turn, until that PC drops.
        let focus = userTargets.find((e) => !isDown(e)) ?? canvas.tokens.get(mem.focus[id]);
        if (!focus || isDown(focus)) focus = pickTarget(t, "nearest");
        mem.focus[id] = focus?.id;
        target = focus;
      } else {
        target = pickTarget(t, mode);
      }
      if (!target) break;
      await setTargets([target.id]);

      const strikes = (t.actor.system.actions ?? []).filter((s) => s?.type === "strike" && s.variants?.length);
      const steps = g.cfg.steps;
      const usedFree = new Set();
      let budget = actions, map = 0, i = 0, guard = 0;

      while (budget > 0 && guard++ < 12) {
        if (i >= steps.length) {
          if (!g.cfg.repeat) break;
          i = 0;
        }
        const step = steps[i++];
        const [kind, ref] = step.key.split(/:(.*)/s);

        if (kind === "strike") {
          const strike = strikes.find((s) => (s.slug ?? s.label) === ref) ?? strikes.find((s) => s.label === step.name);
          if (!strike) continue;
          if (isDown(target)) {
            target = pickTarget(t, mode === "focus" ? "nearest" : mode);
            if (!target) break;
            await setTargets([target.id]);
          }
          const mapIndex = Math.min(map, strike.variants.length - 1);
          const roll = await strike.variants[mapIndex].roll({ target, event: noDialog("check") });
          map++;
          budget--;
          const dos = roll?.degreeOfSuccess;
          if (dos != null) tally[DOS[dos]]++;
          if (g.cfg.autoDamage && dos >= 2) {
            const params = { target, event: noDialog("damage"), mapIncreases: Math.min(mapIndex, 2) };
            if (dos === 3) await strike.critical?.(params);
            else await strike.damage?.(params);
          }
        } else if (kind === "item") {
          const item = t.actor.items.get(ref) ?? t.actor.items.getName(step.name);
          if (!item) continue;
          const cost = itemCost(item);
          if (cost > budget) continue;
          if (cost === 0) {
            if (usedFree.has(step.key)) continue;
            usedFree.add(step.key);
          }
          await item.toMessage(undefined, { create: true });
          budget -= cost;
          tally.abilities++;
          if (item.system.traits?.value?.includes("attack")) map++;
        }
      }
    }

    const parts = [];
    if (tally.crit) parts.push(`${tally.crit} crit`);
    if (tally.success) parts.push(`${tally.success} hit`);
    if (tally.fail) parts.push(`${tally.fail} miss`);
    if (tally.critFail) parts.push(`${tally.critFail} crit miss`);
    if (tally.abilities) parts.push(`${tally.abilities} ability card${tally.abilities > 1 ? "s" : ""}`);
    summary.push(`<b>${esc(g.base.name)} ×${g.tokens.length}</b> (${actions} actions): ${parts.join(", ") || "nothing rolled"}`);
  }
} finally {
  await setTargets(originalTargets);
}

// A recap only helps when several tokens acted at once
if (mob.length > 1 && summary.length) {
  await ChatMessage.create({
    content: `<h3>Mob turn</h3><p>${summary.join("<br>")}</p>`,
    whisper: ChatMessage.getWhisperRecipients("GM"),
  });
}

if (END_TURN && mob.includes(current)) await game.combat.nextTurn();
