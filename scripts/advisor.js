// PF2e Vizier (Monster Advisor) — GM-only popup that asks Claude to plan a monster's turn.
// Foundry VTT v13–v14, PF2e system 7+.

const MODULE_ID = "pf2e-vizier";
/** Marks Vizier's own chat messages, so they're never sent back to Claude as "recent events" */
const VIZIER_FLAG = { [MODULE_ID]: { vizier: true } };
const API_URL = "https://api.anthropic.com/v1/messages";

const MODELS = {
  "claude-sonnet-5-5": "Claude Sonnet 5.5 (recommended)",
  "claude-haiku-5-5": "Claude Haiku 5.5 (fastest, cheapest)",
  "claude-opus-5-5": "Claude Opus 5.5 (strongest, slowest)",
};

const MORALE = ["press the attack", "fight cautiously", "fall back", "flee", "surrender"];
const STEP_KINDS = ["strike", "ability", "spell", "basic", "move", "other"];

// Basic actions the executor knows how to run. `attack`: has the attack trait (uses and
// raises the multiple attack penalty). `target`: needs a target. `manual`: GM does it by hand.
const BASIC_ACTIONS = {
  trip: { attack: true, target: true },
  grapple: { attack: true, target: true },
  shove: { attack: true, target: true },
  disarm: { attack: true, target: true },
  reposition: { attack: true, target: true },
  demoralize: { target: true },
  feint: { target: true },
  "create-a-diversion": { variant: "gesture" }, // the variant any creature can use
  seek: {},
  escape: { attack: true },
  "take-cover": {},
  "raise-a-shield": {},
  stand: {},
  "drop-prone": {},
  "recall-knowledge": { manual: true },
  interact: { manual: true },
  ready: { manual: true },
  delay: { manual: true },
  sustain: { manual: true },
};
const MOVES = ["stride", "step", "fly", "burrow", "climb", "swim", "crawl", "leap"];

const DEFAULT_GUIDANCE =
  "Play smart but fair. Cunning creatures focus fire, flank and use terrain; mindless or bestial ones are direct. " +
  "Don't attack characters who are already down unless the creature is mindless or cruel enough that it truly fits.";

const SYSTEM_PROMPT = `You are the tactical mind of a monster in a Pathfinder Second Edition (remaster) combat, advising the GM. Plan this creature's turn.

Rules:
- Spend exactly the number of actions you are given (fewer only if nothing useful remains). Count action costs exactly. The creature also has one reaction.
- If you're told the creature is quickened, you may add one more action at the end, but only of a kind its quickened source allows; say so in that step's note.
- Only use the Strikes, actions, spells and reactions listed for the creature, plus basic actions any creature has: Stride, Step, Interact, Take Cover, Seek, Recall Knowledge, Demoralize, Trip, Grapple, Shove, Escape, Ready, Delay (and Fly, Burrow, Climb or Swim only if it has that speed).
- Multiple attack penalty: 2nd attack -5 (-4 agile), 3rd and later -10 (-8 agile). Actions with the attack trait count.
- Distances are in feet. Melee needs the target within reach; move first if no one is in reach. Flanking needs an ally on the opposite side of the target.
- Respect frequencies, spell uses and anything the GM says is recharging or used up.
- Play to the creature's Intelligence and nature. GM standing orders and notes override your own judgement.
- Use only what the creature could know. Don't assume hidden statistics that aren't given. "unknown" means the creature can't tell.
- When "changes since my last turn" are provided, start from the previous plan and adjust only what the changes call for. If nothing important changed, keep the plan and keep the reasoning to one sentence.
- In the narration, describe the creature the way the players see it, not by a name they may not know. No numbers.

The GM may run your plan automatically, so label every step precisely:
- kind "strike": ref is the Strike's id (S1, S2, ...). kind "ability": ref is the action's id (A1, ...). kind "spell": ref is the spell's id (P1, ...).
- kind "basic": ref is one of: ${Object.keys(BASIC_ACTIONS).join(", ")}.
- kind "move": ref is one of: ${MOVES.join(", ")}. Say where it moves in "target".
- kind "other": anything else; ref empty.
- target_id is the id (E1, F1, ...) of the creature the step affects, or empty for none or an area.
Answer only through the propose_turn tool.`;

// strict: Claude's input must match this schema exactly. Strict schemas need
// additionalProperties: false on every object and don't support minimum/maximum.
const PROPOSE_TURN_TOOL = {
  name: "propose_turn",
  description: "Propose this creature's turn for the GM. Always answer by calling this tool.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      intent: { type: "string", description: "One short line: the overall plan." },
      steps: {
        type: "array",
        description: "The actions in order.",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            actions: { type: "integer", description: "Action cost from 0 to 3; 0 for a free action." },
            kind: { type: "string", enum: STEP_KINDS },
            ref: { type: "string", description: "Id of the Strike, ability or spell (S1, A1, P1), or the basic action or movement name. Empty for 'other'." },
            target_id: { type: "string", description: "Id of the creature this step targets (E1, F1, ...), or empty." },
            what: { type: "string", description: "Human-readable label, e.g. 'Stride', 'Strike: Corrosive Scythe', 'Spore Spray'." },
            target: { type: "string", description: "Target, area or destination, in words." },
            note: { type: "string", description: "Short reminder: MAP, flanking, save DC, etc." },
          },
          required: ["actions", "kind", "what"],
        },
      },
      reaction: { type: "string", description: "What it holds its reaction for, if anything." },
      reasoning: { type: "string", description: "One to three sentences on why." },
      alternative: { type: "string", description: "One alternative line of play, in a sentence." },
      morale: { type: "string", enum: MORALE },
      narration: { type: "string", description: "One or two vivid sentences to read aloud. No numbers." },
    },
    required: ["intent", "steps", "reasoning", "morale", "narration"],
  },
};

/* ------------------------------------------------------------------ */
/*  Setup                                                              */
/* ------------------------------------------------------------------ */

Hooks.once("init", () => {
  const reg = (key, data) => game.settings.register(MODULE_ID, key, data);
  reg("apiKey", {
    name: "Claude API key",
    hint: "Stored only in this browser. Only the GM needs one.",
    scope: "client", config: true, type: String, default: "",
  });
  reg("model", { name: "Model", scope: "client", config: true, type: String, choices: MODELS, default: "claude-sonnet-5-5" });
  // GM-private memory: orders, fight notes, plans and snapshots. A client setting
  // lives in this browser's local storage and is never sent to other users.
  reg("store", { scope: "client", config: false, type: Object, default: {} });
  reg("knowledge", {
    name: "What monsters know about the PCs",
    scope: "world", config: true, restricted: true, type: String, default: "observed",
    choices: {
      observed: "Only what they can see: health as a description, conditions, distance",
      full: "Everything: exact HP, AC, saves, weaknesses and resistances",
    },
  });
  reg("guidance", {
    name: "Table guidance",
    hint: "Sent with every request: how you want monsters played at your table.",
    scope: "world", config: true, restricted: true, type: String, default: DEFAULT_GUIDANCE,
  });
  reg("autoOpen", { name: "Open on hostile NPC turns", scope: "world", config: true, restricted: true, type: Boolean, default: true });
  reg("autoAdvise", {
    name: "Ask Claude automatically on major changes",
    hint: "When a monster's turn opens and something important changed (or it's the creature's first turn on record), ask right away. Each request uses a little API credit.",
    scope: "world", config: true, restricted: true, type: Boolean, default: false,
  });
  reg("actionDelay", {
    name: "Pause between actions (seconds)",
    hint: "When running a plan or a mob turn, wait this long between actions so everyone can follow along (and other modules, like PF2e Workbench's auto damage, can finish). 0 for no pause.",
    scope: "world", config: true, restricted: true, type: Number, default: 3,
    range: { min: 0, max: 10, step: 0.5 },
  });
  reg("reactionChecks", {
    name: "Reaction checks",
    hint: "When running a plan or a mob turn, stop before any action a PC could react to (Shield Block, Reactive Strike, Retributive Strike, ...) and wait for you to press Continue. Checked locally; nothing is sent to Claude.",
    scope: "world", config: true, restricted: true, type: Boolean, default: true,
  });
  reg("announceReactions", {
    name: "Announce reaction checks in chat",
    hint: "Post a public line naming the PCs who can react, so players get the prompt too. The monster's name is shown only if its nameplate is visible to players.",
    scope: "world", config: true, restricted: true, type: Boolean, default: true,
  });
  reg("promptPlayers", {
    name: "Ask players to declare reactions",
    hint: "At a reaction check, each eligible PC's logged-in owner gets a pop-up to declare a reaction (which interrupts the run) or pass. PCs with no one logged in stay with you.",
    scope: "world", config: true, restricted: true, type: Boolean, default: true,
  });
  reg("autoContinueOnPass", {
    name: "Continue automatically when every player passes",
    hint: "If everyone asked clicks No reaction (and no PC without a logged-in player could react), the run carries on without waiting for you.",
    scope: "world", config: true, restricted: true, type: Boolean, default: true,
  });
  reg("reactionEffect", {
    name: "Mark used reactions with an effect",
    hint: "When a character declares a reaction, put a Reaction Used effect on them so the whole table can see it. Vizier removes it at the start of their next turn, and when the encounter ends.",
    scope: "world", config: true, restricted: true, type: Boolean, default: true,
  });
  reg("markReactionCards", {
    name: "Count reaction cards posted in chat",
    hint: "During an encounter, a player character who posts one of their reactions to chat (from their sheet, or a macro) is marked as having used their reaction, even if Vizier didn't ask.",
    scope: "world", config: true, restricted: true, type: Boolean, default: true,
  });
  reg("autoDamage", {
    name: "Roll damage automatically on hits",
    hint: "When you run a plan, Strikes that hit or crit roll their damage right away.",
    scope: "world", config: true, restricted: true, type: Boolean, default: true,
  });
  reg("recentChat", {
    name: "Include recent public chat",
    hint: "Lets the monster react to what just happened: up to 12 public messages from this scene since the encounter began. Whispers, blind rolls and GM rolls are never sent.",
    scope: "world", config: true, restricted: true, type: Boolean, default: true,
  });

  game.settings.registerMenu(MODULE_ID, "ignoredPCsMenu", {
    name: "Ignored characters",
    label: "Choose characters",
    hint: "Retired, dead or out-of-campaign PCs whose sheets you keep. Vizier never checks or prompts reactions for them, and they're left out of Party Reactions.",
    icon: "fa-solid fa-user-slash",
    type: IgnoredCharactersConfig,
    restricted: true,
  });

  game.keybindings.register(MODULE_ID, "open", {
    name: "Open Monster Advisor",
    editable: [{ key: "KeyM", modifiers: ["Alt"] }],
    restricted: true,
    onDown: () => { MonsterAdvisor.open(); return true; },
  });
});

Hooks.once("ready", () => {
  // Every client listens: players answer reaction prompts, the GM collects the answers
  game.socket?.on?.(SOCKET, onSocketMessage);
  if (!game.user.isGM) return;
  game.monsterAdvisor = {
    open: (token) => MonsterAdvisor.open(token),
    mobSetup: (token) => mobSetup(token),
    mobRun: (actions = null, options = {}) => mobRun(actions, options),
    reactions: () => reactionsPanel(),
    toggleReactionUsed: (tokens) => toggleReactionUsed(tokens),
  };
});

// Hide the key fields from players and mask the key for the GM
Hooks.on("renderSettingsConfig", (app, html) => {
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root) return;
  const keyInput = root.querySelector(`[name="${MODULE_ID}.apiKey"]`);
  if (!game.user.isGM) {
    for (const k of ["apiKey", "model"]) root.querySelector(`[name="${MODULE_ID}.${k}"]`)?.closest(".form-group")?.remove();
  } else if (keyInput) keyInput.type = "password";
});

// A new fight starts with everyone's reaction available
Hooks.on("deleteCombat", async (combat) => {
  reactionUsed.clear();
  for (const c of combat?.combatants ?? []) await clearReactionUsed(c.actor);
});

// A reaction card posted during an encounter counts as using it
Hooks.on("createChatMessage", (message) => {
  if (!isActiveGM() || !game.settings.get(MODULE_ID, "markReactionCards")) return;
  const combat = game.combat;
  if (!combat?.started) return;
  const item = message?.item;
  if (item?.system?.actionType?.value !== "reaction") return;
  const actor = item.actor ?? message.actor;
  if (actor?.type !== "character") return;
  if (!combat.combatants?.some?.((c) => c.actor === actor || c.actorId === actor.id)) return;
  markReactionUsed(actor);
});

// Someone removed the effect by hand: their reaction is available again
Hooks.on("deleteItem", (item) => {
  if (isReactionEffect(item) && item.actor) reactionUsed.delete(item.actor.id);
});

Hooks.on("updateCombat", async (combat, changed) => {
  if (!game.user.isGM || !("turn" in changed || "round" in changed)) return;

  // A creature's reaction comes back at the start of its own turn
  const startingId = combat.combatant?.actorId;
  if (startingId) reactionUsed.delete(startingId);
  await clearReactionUsed(combat.combatant?.actor ?? (startingId ? game.actors?.get?.(startingId) : null));

  // A run from a turn that's over must not carry on (e.g. players passing after the tracker moved)
  const now = combatTurnKey(combat);
  for (const run of [...activeRunners]) if (run.turnAt !== now) run.abort();

  // 1. Record the board as the previous creature's turn ends (forward moves only)
  const prev = combat.previous;
  const movedForward =
    prev?.round != null &&
    (combat.round > prev.round || (combat.round === prev.round && (combat.turn ?? 0) > (prev.turn ?? 0)));
  if (movedForward && prev.tokenId) {
    const ended = canvas.tokens?.get(prev.tokenId);
    if (isHostileNpc(ended)) await recordTurnEnd(combat, ended, prev.round);
  }

  // 2. Open the window for the creature whose turn it is now
  if (!game.settings.get(MODULE_ID, "autoOpen")) return;
  const token = combat.combatant?.token?.object;
  if (isHostileNpc(token)) MonsterAdvisor.open(token, { fromTurn: true });
});

/* ------------------------------------------------------------------ */
/*  Private storage (this GM's browser only)                           */
/* ------------------------------------------------------------------ */

const Store = {
  // One parsed copy, read many times a step and refreshed on every write. Treat what the
  // getters return as read-only; changes go through update().
  _cache: null,
  _current() {
    if (!this._cache) {
      const raw = game.settings.get(MODULE_ID, "store");
      this._cache = foundry.utils.deepClone(raw && typeof raw === "object" ? raw : {});
    }
    return this._cache;
  },
  /** A private copy to change */
  _all() {
    return foundry.utils.deepClone(this._current());
  },
  _world(all) {
    const w = (all[game.world.id] ??= {});
    w.orders ??= {};
    w.combats ??= {};
    w.routines ??= {};
    w.reactions ??= {};
    w.ignoredPCs ??= [];
    return w;
  },
  read() {
    return this._world(this._current());
  },
  combat(w, id) {
    const c = (w.combats[id] ??= {});
    c.notes ??= "";
    c.plans ??= {};
    c.records ??= {};
    return c;
  },
  async update(fn) {
    const all = this._all();
    const w = this._world(all);
    fn(w);
    // Keep only the ten most recently used encounters
    const stale = Object.entries(w.combats)
      .sort((a, b) => (b[1].touched ?? 0) - (a[1].touched ?? 0))
      .slice(10)
      .map(([id]) => id);
    for (const id of stale) delete w.combats[id];
    await game.settings.set(MODULE_ID, "store", all);
    this._cache = all;
  },

  orders: (actorId) => Store.read().orders[actorId] ?? "",
  notes: (combatId) => (combatId ? Store.read().combats[combatId]?.notes ?? "" : ""),
  record: (combatId, tokenId) => (combatId ? Store.read().combats[combatId]?.records?.[tokenId] ?? null : null),
  plan: (combatId, tokenId) => (combatId ? Store.read().combats[combatId]?.plans?.[tokenId] ?? null : null),

  setOrders: (actorId, text) => Store.update((w) => { w.orders[actorId] = text; }),
  setNotes: (combatId, text) =>
    Store.update((w) => { const c = Store.combat(w, combatId); c.notes = text; c.touched = Date.now(); }),
  setPlan: (combatId, tokenId, round, plan) =>
    Store.update((w) => { const c = Store.combat(w, combatId); c.plans[tokenId] = { round, plan }; c.touched = Date.now(); }),
  routine: (actorId) => (actorId ? Store.read().routines[actorId] ?? null : null),
  ignoredPCs: () => Store.read().ignoredPCs ?? [],
  setIgnoredPCs: (ids) => Store.update((w) => { w.ignoredPCs = [...new Set(ids)]; }),
  reactionOverrides: (actorId) => Store.read().reactions[actorId] ?? {},
  setReactionOverrides: (actorId, map) => Store.setManyReactionOverrides([[actorId, map]]),
  /** Several characters' corrections in one write: [[actorId, map or null], ...] */
  setManyReactionOverrides: (entries) =>
    Store.update((w) => {
      for (const [actorId, map] of entries) {
        if (map && Object.keys(map).length) w.reactions[actorId] = map;
        else delete w.reactions[actorId];
      }
    }),
  setRoutine: (actorId, cfg) => Store.update((w) => { if (cfg) w.routines[actorId] = cfg; else delete w.routines[actorId]; }),
  setRecord: (combatId, tokenId, record) =>
    Store.update((w) => { const c = Store.combat(w, combatId); c.records[tokenId] = record; c.touched = Date.now(); }),
};

// End of a monster's turn: save what the board looked like, plus the plan it used (if any)
async function recordTurnEnd(combat, token, round) {
  const p = Store.plan(combat.id, token.id);
  await Store.setRecord(combat.id, token.id, {
    round,
    snapshot: takeSnapshot(token, combat),
    plan: p && p.round === round ? p.plan : null,
  });
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const signed = (n) => (typeof n === "number" ? (n >= 0 ? `+${n}` : `${n}`) : undefined);
const round5 = (n) => Math.round(n / 5) * 5;

function clean(html, max = 300) {
  const s = String(html ?? "")
    .replace(/@Damage\[((?:[^[\]]|\[[^\]]*\])*)\]/g, "$1")
    .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1")
    .replace(/@\w+\[([^\]]*)\]/g, (m, inner) => inner.replace(/\|/g, ", "))
    .replace(/\[\[\/\w+\s*([^\]]*)\]\]/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

// Which side a token is on. The token's disposition wins when it's set to
// friendly or hostile, because PF2e makes every NPC without a player owner
// "opposition" by default, including friendly NPCs.
function sideOf(t) {
  const a = t?.actor;
  if (!a || ["loot", "party", "army", "vehicle", "hazard"].includes(a.type)) return null;
  const D = CONST.TOKEN_DISPOSITIONS;
  if (t.document.disposition === D.FRIENDLY) return "party";
  if (t.document.disposition === D.HOSTILE) return "opposition";
  return a.alliance ?? null;
}
const isPartySide = (t) => sideOf(t) === "party";
const isMonsterSide = (t) => sideOf(t) === "opposition";
const isHostileNpc = (t) => t?.actor?.type === "npc" && isMonsterSide(t);

const baseActor = (t) => game.actors.get(t?.document?.actorId) ?? t?.actor;

function dist(a, b) {
  try {
    const d = a.distanceTo?.(b);
    if (Number.isFinite(d)) return d;
  } catch (e) { /* fall through */ }
  return canvas.grid.measurePath([a.center, b.center]).distance;
}

// Active conditions only (PF2e suppresses e.g. a lower frightened when a higher one applies)
const activeConditions = (a) => a?.conditions?.active ?? a?.itemTypes?.condition ?? [];
const findCondition = (a, slug) => activeConditions(a).find((c) => c.slug === slug) ?? null;
const hasCondition = (a, slug) => !!findCondition(a, slug);
function conditionsOf(a) {
  return [...new Set(activeConditions(a).map((c) => (c.value ? `${c.name} ${c.value}` : c.name)))];
}
const UNSEEN = ["invisible", "undetected", "unnoticed", "hidden"];
const unseenState = (a) => activeConditions(a).find((c) => UNSEEN.includes(c.slug))?.slug ?? null;
const cannotTell = (a) => ["invisible", "undetected", "unnoticed"].includes(unseenState(a));

function hpOf(a) {
  const hp = a?.system?.attributes?.hp;
  return { value: hp?.value ?? 0, max: hp?.max ?? 0 };
}
function isDown(a) {
  return hpOf(a).value <= 0 || hasCondition(a, "dying") || hasCondition(a, "unconscious");
}
function hpBand(a) {
  const { value, max } = hpOf(a);
  if (isDown(a)) return "down";
  if (!max) return "unknown";
  const p = value / max;
  if (p >= 0.9) return "unhurt";
  if (p >= 0.6) return "lightly wounded";
  if (p >= 0.3) return "badly wounded";
  return "near death";
}

// How many actions this creature gets this turn, per PF2e's condition rules
function actionBudget(a) {
  for (const slug of ["paralyzed", "petrified", "unconscious", "dying"]) {
    if (hasCondition(a, slug)) return { actions: 0, quickened: false, note: `It's ${slug} and can't act.` };
  }
  const stunned = findCondition(a, "stunned");
  if (stunned && !stunned.value) {
    return { actions: 0, quickened: false, note: "Stunned for a duration: it can't act until that ends." };
  }
  // Stunned (with a value) overrides slowed while it lasts
  const lost = stunned?.value ? stunned.value : findCondition(a, "slowed")?.value ?? 0;
  const actions = Math.max(0, 3 - Math.min(3, lost));
  const quickened = hasCondition(a, "quickened") && actions > 0;
  const notes = [];
  if (stunned?.value) notes.push(`Stunned ${stunned.value}: loses ${Math.min(3, stunned.value)} action(s).`);
  else if (lost) notes.push(`Slowed ${lost}: loses ${lost} action(s).`);
  if (quickened) notes.push("Quickened: +1 action, limited to what its source allows.");
  return { actions, quickened, note: notes.join(" ") };
}

function speedsOf(a) {
  const out = [];
  const mv = a.system.movement?.speeds;
  if (mv && typeof mv === "object") {
    for (const [k, v] of Object.entries(mv)) {
      if (k === "travel") continue; // overland travel speed, not a combat speed
      const val = typeof v === "number" ? v : v?.value ?? v?.total;
      if (typeof val === "number" && val > 0) out.push(`${k} ${val} ft`);
    }
  }
  if (!out.length) {
    const s = a.system.attributes?.speed;
    if (s) {
      out.push(`land ${s.total ?? s.value} ft`);
      for (const o of s.otherSpeeds ?? []) out.push(`${o.type} ${o.total ?? o.value} ft`);
    }
  }
  return out.join(", ") || "unknown";
}

function irwOf(a) {
  const attr = a.system.attributes ?? {};
  const fmt = (list, withValue) =>
    (list ?? []).map((x) => x.label ?? (withValue && x.value ? `${x.type} ${x.value}` : x.type)).filter(Boolean);
  return {
    immunities: fmt(attr.immunities, false),
    weaknesses: fmt(attr.weaknesses, true),
    resistances: fmt(attr.resistances, true),
  };
}

/** A Strike by its item id (older plans and routines saved its slug instead) */
function findStrike(a, ref) {
  const strikes = (a.system.actions ?? []).filter((s) => s?.type === "strike");
  return strikes.find((s) => s.item?.id && s.item.id === ref) ?? strikes.find((s) => s.slug === ref) ?? null;
}

function strikesOf(a) {
  return (a.system.actions ?? [])
    .filter((s) => s?.type === "strike" && s.variants?.length && s.canAttack !== false)
    .map((s) => {
      const item = s.item;
      const dmg = Object.values(item?.system?.damageRolls ?? {})
        .map((d) => `${d.damage} ${d.damageType ?? ""}`.trim())
        .join(" + ");
      const traits = [...new Set((s.traits ?? []).map((t) => t?.name ?? t).filter((t) => t && t !== "attack"))];
      const effects = (s.additionalEffects ?? []).map((e) => e.label ?? e.tag).filter(Boolean);
      return {
        _ref: s.item?.id ?? s.slug, // the item, so two Strikes with the same name stay apart
        name: s.label,
        attack: signed(s.totalModifier),
        damage: dmg || undefined,
        traits: traits.length ? traits : undefined,
        range: item?.isRanged ? `${item?.range?.increment ?? "?"} ft increment` : undefined,
        effects: effects.length ? effects : undefined,
      };
    });
}

function abilitiesOf(a) {
  const out = { actions: [], reactions: [], passives: [] };
  for (const i of a.itemTypes?.action ?? []) {
    const type = i.system.actionType?.value ?? "passive";
    const traits = i.system.traits?.value ?? [];
    const freq = i.system.frequency;
    const frequency = freq?.per ? `${freq.value ?? freq.max ?? 1} left (per ${freq.per})` : undefined;
    if (type === "action" || type === "free") {
      out.actions.push({
        _ref: i.id,
        name: i.name,
        cost: type === "free" ? "free" : i.system.actions?.value ?? 1,
        traits: traits.length ? traits : undefined,
        frequency,
        text: clean(i.system.description?.value, 350),
      });
    } else if (type === "reaction") {
      out.reactions.push({ name: i.name, frequency, text: clean(i.system.description?.value, 200) });
    } else {
      out.passives.push({ name: i.name, text: clean(i.system.description?.value, 140) });
    }
  }
  return out;
}

function spellsOf(a) {
  const entries = a.spellcasting?.regular ?? a.spellcasting?.contents ?? [];
  const out = [];
  for (const e of entries) {
    const spells = e.spells?.contents ?? [];
    if (!spells.length) continue;
    out.push({
      entry: e.name,
      dc: e.statistic?.dc?.value,
      attack: signed(e.statistic?.mod),
      spells: spells.slice(0, 30).map((sp) => {
        const area = sp.system.area;
        const uses = sp.system.location?.uses;
        return {
          _ref: sp.id,
          name: sp.name,
          rank: sp.isCantrip ? "cantrip" : sp.rank,
          cast: sp.system.time?.value,
          range: sp.system.range?.value || undefined,
          area: area?.value ? `${area.value}-ft ${area.type}` : undefined,
          save: sp.system.defense?.save?.statistic,
          uses: uses?.max ? `${uses.value}/${uses.max}` : undefined,
          text: clean(sp.system.description?.value, 160),
        };
      }),
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Who's in the fight                                                 */
/* ------------------------------------------------------------------ */

// Tokens the creature can reasonably account for: combatants in this encounter
// when there is one on this scene, otherwise anyone within 240 ft.
function relevantOthers(token, combat = game.combat) {
  const others = canvas.tokens.placeables.filter((t) => t !== token && !t.document.hidden && sideOf(t));
  const inEncounter = combat?.scene?.id === canvas.scene?.id
    ? new Set(combat.combatants.map((c) => c.tokenId).filter(Boolean))
    : null;
  if (inEncounter?.size) return others.filter((t) => inEncounter.has(t.id));
  return others.filter((t) => dist(token, t) <= 240);
}

/* ------------------------------------------------------------------ */
/*  Snapshots: what the board looked like, and what changed            */
/* ------------------------------------------------------------------ */

function takeSnapshot(token, combat = game.combat) {
  const a = token.actor;
  const others = relevantOthers(token, combat);
  const entry = (t) => [t.id, {
    name: t.name,
    hp: hpOf(t.actor).value,
    max: hpOf(t.actor).max,
    band: cannotTell(t.actor) ? "unknown" : hpBand(t.actor),
    conditions: conditionsOf(t.actor),
    distance: unseenState(t.actor) ? null : round5(dist(token, t)),
  }];
  return {
    round: combat?.round ?? 0,
    self: {
      hp: hpOf(a).value,
      max: hpOf(a).max,
      conditions: conditionsOf(a),
      reach: a.getReach?.({ action: "attack" }) ?? 5,
    },
    enemies: Object.fromEntries(others.filter(isPartySide).map(entry)),
    allies: Object.fromEntries(others.filter(isMonsterSide).map(entry)),
  };
}

function diffSnapshots(prev, now, { exactEnemyHp }) {
  const lines = [];
  let major = false;
  if (!prev) return { lines, major: true, first: true };

  // Self
  const lost = prev.self.hp - now.self.hp;
  if (lost > 0) {
    lines.push(`I took ${lost} damage (now ${now.self.hp}/${now.self.max}).`);
    if (lost >= now.self.max * 0.25 || now.self.hp <= now.self.max * 0.3) major = true;
  } else if (lost < 0) lines.push(`I regained ${-lost} HP (now ${now.self.hp}/${now.self.max}).`);
  const gained = now.self.conditions.filter((c) => !prev.self.conditions.includes(c));
  const ended = prev.self.conditions.filter((c) => !now.self.conditions.includes(c));
  if (gained.length) { lines.push(`New on me: ${gained.join(", ")}.`); major = true; }
  if (ended.length) lines.push(`No longer on me: ${ended.join(", ")}.`);

  const reach = now.self.reach ?? 5;
  const compare = (label, before, after, isEnemy) => {
    for (const [id, n] of Object.entries(after)) {
      const p = before[id];
      if (!p) { lines.push(`${label} ${n.name} appeared${n.distance != null ? `, ${n.distance} ft away` : ""}.`); major = true; continue; }
      if (n.band === "down" && p.band !== "down") { lines.push(`${label} ${n.name} went down.`); major = true; continue; }
      if (n.band !== "down" && p.band === "down") { lines.push(`${label} ${n.name} is back up.`); major = true; }
      if (isEnemy && !exactEnemyHp) {
        if (n.band !== p.band) lines.push(`${label} ${n.name}: ${p.band} → ${n.band}.`);
      } else if (n.hp !== p.hp) {
        lines.push(`${label} ${n.name}: HP ${p.hp} → ${n.hp}/${n.max}.`);
      }
      const g = n.conditions.filter((c) => !p.conditions.includes(c));
      const e = p.conditions.filter((c) => !n.conditions.includes(c));
      if (g.length) lines.push(`${label} ${n.name} gained ${g.join(", ")}.`);
      if (e.length) lines.push(`${label} ${n.name} lost ${e.join(", ")}.`);
      if (n.distance != null && p.distance != null && n.distance !== p.distance) {
        const wasIn = p.distance <= reach;
        const isIn = n.distance <= reach;
        if (isEnemy && wasIn !== isIn) {
          lines.push(`${label} ${n.name} moved ${isIn ? "into" : "out of"} my reach (${p.distance} → ${n.distance} ft).`);
          major = true;
        } else if (Math.abs(n.distance - p.distance) >= 10) {
          lines.push(`${label} ${n.name} moved: ${p.distance} → ${n.distance} ft from me.`);
        }
      } else if ((n.distance == null) !== (p.distance == null)) {
        lines.push(`${label} ${n.name} ${n.distance == null ? "can no longer be seen clearly" : "is visible again"}.`);
        if (isEnemy) major = true;
      }
    }
    for (const [id, p] of Object.entries(before)) {
      if (!after[id]) { lines.push(`${label} ${p.name} is gone.`); major = true; }
    }
  };
  compare("Enemy", prev.enemies, now.enemies, true);
  compare("Ally", prev.allies, now.allies, false);
  return { lines, major, first: false };
}

/* ------------------------------------------------------------------ */
/*  Building and checking the request                                  */
/* ------------------------------------------------------------------ */

// Public messages from this scene, since this encounter began
function recentChat(combat = game.combat) {
  const since = combat?._stats?.createdTime ?? 0;
  const sceneId = canvas.scene?.id;
  // Walk back from the newest message and stop at 12 (a long campaign's log has thousands)
  const all = game.messages.contents;
  const picked = [];
  for (let i = all.length - 1; i >= 0 && picked.length < 12; i--) {
    const m = all[i];
    if ((m.timestamp ?? 0) < since) break;
    if (m.whisper?.length || m.blind) continue;
    if (m.speaker?.scene && m.speaker.scene !== sceneId) continue;
    if (m.flags?.[MODULE_ID]?.vizier) continue; // Vizier's own announcements and narration
    picked.push(m);
  }
  return picked
    .reverse()
    .map((m) => {
      const who = m.speaker?.alias ?? m.author?.name ?? "";
      const flags = m.flags?.pf2e ?? {};
      let text = clean(m.flavor || m.content, 140);
      const outcome = flags.context?.outcome;
      if (outcome) text += ` [${outcome}]`;
      if (flags.context?.type === "damage-roll" && m.rolls?.[0]) text += ` [${m.rolls[0].total} damage]`;
      return `${who}: ${text}`.trim();
    })
    .filter((s) => s.length > 3);
}

function describeOther(token, t, full) {
  const a = t.actor;
  const entry = {
    name: t.name,
    distance_ft: round5(dist(token, t)),
    elevation_ft: t.document.elevation || undefined,
    health: hpBand(a),
    conditions: conditionsOf(a),
  };
  if (a.type === "character") entry.looks_like = `${a.ancestry?.name ?? ""} ${a.class?.name ?? ""}`.trim() || undefined;
  const unseen = unseenState(a);
  if (unseen) {
    // The creature doesn't see them clearly; don't hand Claude a precise position
    entry.cannot_see_clearly = unseen;
    entry.distance_ft = unseen === "hidden" ? `about ${entry.distance_ft}` : "unknown";
    if (unseen !== "hidden") entry.health = "unknown";
    delete entry.elevation_ft;
  } else if (full) {
    const { value, max } = hpOf(a);
    Object.assign(entry, {
      hp: `${value}/${max}`,
      ac: a.armorClass?.value ?? a.system.attributes?.ac?.value,
      saves: { fort: signed(a.saves?.fortitude?.mod), ref: signed(a.saves?.reflex?.mod), will: signed(a.saves?.will?.mod) },
      ...irwOf(a),
      effects: (a.itemTypes?.effect ?? []).map((e) => e.name),
    });
  }
  return entry;
}

function buildRequest(token, combat, { budget, actions, turnNote, orders, fightNotes, diff, lastPlan }) {
  const a = token.actor;
  const full = game.settings.get(MODULE_ID, "knowledge") === "full";
  const { value, max } = hpOf(a);

  const others = relevantOthers(token, combat);
  const enemies = others.filter(isPartySide);
  const allies = others
    .filter(isMonsterSide)
    .map((t) => ({ t, d: dist(token, t) }))
    .sort((x, y) => x.d - y.d)
    .slice(0, 10)
    .map((x) => x.t);

  // Short ids let Claude name exactly what each step uses; refs maps them back
  const refs = {};
  const enemyData = enemies.map((e, i) => {
    const id = `E${i + 1}`;
    refs[id] = e.id;
    const entry = { id, ...describeOther(token, e, full) };
    const adjacent = allies.filter((al) => dist(al, e) <= 5).map((al) => al.name);
    if (adjacent.length) entry.my_allies_adjacent = adjacent;
    return entry;
  });

  let nextUp;
  if (combat?.turns?.length) {
    const i = combat.turn ?? 0;
    nextUp = [...combat.turns.slice(i + 1), ...combat.turns.slice(0, i)]
      .filter((c) => !c.hidden && !c.isDefeated)
      .slice(0, 8)
      .map((c) => c.name);
  }

  const data = {
    me: {
      name: token.name,
      level: a.level,
      size: a.size,
      traits: [...(a.traits ?? [])],
      hp: `${value}/${max}`,
      ac: a.armorClass?.value ?? a.system.attributes?.ac?.value,
      saves: { fort: signed(a.saves?.fortitude?.mod), ref: signed(a.saves?.reflex?.mod), will: signed(a.saves?.will?.mod) },
      perception: signed(a.perception?.mod),
      intelligence: signed(a.abilities?.int?.mod ?? a.system.abilities?.int?.mod),
      speeds: speedsOf(a),
      reach_ft: a.getReach?.({ action: "attack" }),
      elevation_ft: token.document.elevation || undefined,
      conditions: conditionsOf(a),
      effects: (a.itemTypes?.effect ?? []).map((e) => e.name),
      ...irwOf(a),
      strikes: strikesOf(a),
      ...abilitiesOf(a),
      spellcasting: spellsOf(a),
    },
    enemies: enemyData,
    // Allies get the same level of detail as enemies: what the creature can see
    allies: allies.map((t, i) => {
      refs[`F${i + 1}`] = t.id;
      return { id: `F${i + 1}`, ...describeOther(token, t, false) };
    }),
    round: combat?.round,
    acts_next: nextUp,
    recent_events: game.settings.get(MODULE_ID, "recentChat") ? recentChat(combat) : undefined,
  };

  assignIds(data.me, refs);

  const budgetLine = `ACTIONS AVAILABLE THIS TURN: ${actions}${budget.quickened ? " (plus 1 quickened action, limited to what its source allows)" : ""}`;
  const sections = [
    `TABLE GUIDANCE:\n${game.settings.get(MODULE_ID, "guidance")}`,
    orders ? `STANDING ORDERS FOR THIS CREATURE (from the GM; follow them):\n${orders}` : null,
    fightNotes ? `GM NOTES ABOUT THIS FIGHT:\n${fightNotes}` : null,
    turnNote ? `GM NOTE FOR THIS TURN:\n${turnNote}` : null,
    lastPlan ? `MY PLAN LAST TURN (round ${lastPlan.round}):\n${lastPlan.intent}\n${(lastPlan.steps ?? []).map((s) => `- ${s.what}${s.target ? ` → ${s.target}` : ""}`).join("\n")}` : null,
    diff && !diff.first ? `CHANGES SINCE MY LAST TURN:\n${diff.lines.length ? diff.lines.join("\n") : "Nothing important changed."}` : null,
    budgetLine,
    `SITUATION (JSON):\n${JSON.stringify(data)}`,
  ];
  return { content: sections.filter(Boolean).join("\n\n"), refs };
}

// Swap each internal _ref for a short id (S1, A1, P1) and remember the mapping
function assignIds(me, refs) {
  const tag = (list, prefix) =>
    (list ?? []).forEach((entry, i) => {
      const id = `${prefix}${i + 1}`;
      const { _ref, ...rest } = entry;
      refs[id] = _ref;
      list[i] = { id, ...rest };
    });
  tag(me.strikes, "S");
  tag(me.actions, "A");
  let n = 0;
  for (const entry of me.spellcasting ?? []) {
    (entry.spells ?? []).forEach((sp, i) => {
      const id = `P${++n}`;
      const { _ref, ...rest } = sp;
      refs[id] = _ref;
      entry.spells[i] = { id, ...rest };
    });
  }
}

// Never trust the reply's shape: coerce every field before it's rendered or saved
function validatePlan(raw, refs = {}) {
  if (!raw || typeof raw !== "object") throw new Error("Claude's reply wasn't a plan.");
  const str = (v, max) => (typeof v === "string" ? v : v == null ? "" : String(v)).trim().slice(0, max);
  const steps = (Array.isArray(raw.steps) ? raw.steps : [])
    .slice(0, 6)
    .map((s) => {
      const rawKind = str(s?.kind, 20).toLowerCase();
      let kind = STEP_KINDS.includes(rawKind) ? rawKind : "other";
      let ref = str(s?.ref, 40);
      // Claude sometimes writes "Trip" or "s1": match ids and slugs whatever the case
      const prefix = { strike: "S", ability: "A", spell: "P" }[kind];
      if (prefix) ref = ref.toUpperCase();
      else if (kind === "basic" || kind === "move") ref = ref.toLowerCase().replace(/\s+/g, "-");
      // Anything that doesn't point at something real becomes a step the GM runs by hand
      if (prefix && !(ref.startsWith(prefix) && ref in refs)) kind = "other";
      if (kind === "basic" && !(ref in BASIC_ACTIONS)) kind = "other";
      if (kind === "move" && !MOVES.includes(ref)) ref = "stride";
      if (kind === "other") ref = "";
      const targetId = str(s?.target_id, 10).toUpperCase();
      return {
        actions: Math.max(0, Math.min(3, Math.trunc(Number(s?.actions)) || 0)),
        kind,
        ref,
        target_id: /^[EF]\d+$/.test(targetId) && targetId in refs ? targetId : "",
        what: str(s?.what, 120),
        target: str(s?.target, 160),
        note: str(s?.note, 200),
      };
    })
    .filter((s) => s.what);
  if (!steps.length) throw new Error("Claude's plan had no steps.");
  return {
    intent: str(raw.intent, 200) || "(no summary)",
    steps,
    reaction: str(raw.reaction, 200),
    reasoning: str(raw.reasoning, 600),
    alternative: str(raw.alternative, 300),
    morale: MORALE.includes(raw.morale) ? raw.morale : "press the attack",
    narration: str(raw.narration, 500),
    // Only the refs this plan actually uses, so it can be run (or reused) later
    refs: Object.fromEntries(
      Object.entries(refs).filter(([id]) => steps.some((st) => st.ref === id || st.target_id === id))
    ),
  };
}

const planCost = (plan) => (plan?.steps ?? []).reduce((n, s) => n + (Number(s.actions) || 0), 0);

// Sonnet 5.5, Opus 5.5 and some other models reject a forced tool_choice with a 400.
// Remember which models do, for this session, and ask them with tool_choice "auto".
const forcedToolRejected = new Set();

const REQUEST_TIMEOUT_MS = 120000;
// Overloaded, rate-limited or a passing server error: worth one more try
const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);

async function askClaude(content, refs) {
  const key = game.settings.get(MODULE_ID, "apiKey");
  const model = game.settings.get(MODULE_ID, "model");
  const send = (forced, signal) =>
    fetch(API_URL, {
      method: "POST",
      signal,
      headers: {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model,
        // Room for the models that think before answering, plus the plan itself
        max_tokens: 8000,
        system: SYSTEM_PROMPT,
        tools: [PROPOSE_TURN_TOOL],
        tool_choice: forced ? { type: "tool", name: "propose_turn" } : { type: "auto" },
        messages: [{ role: "user", content: forced ? content : `${content}\n\nAnswer by calling the propose_turn tool.` }],
      }),
    });
  const errorText = async (res) => {
    try { return (await res.json()).error?.message ?? ""; } catch (e) { return ""; }
  };
  // One request, with a time limit and one retry for errors that usually pass
  const post = async (forced) => {
    for (let attempt = 0; ; attempt++) {
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS) : null;
      let res;
      try {
        res = await send(forced, ctrl?.signal);
      } catch (err) {
        if (err?.name === "AbortError") {
          throw new Error(`Claude didn't answer within ${REQUEST_TIMEOUT_MS / 1000} seconds. Ask again, or switch to Haiku in settings.`);
        }
        if (attempt === 0) { await sleep(2000); continue; } // a dropped connection
        throw new Error(`Couldn't reach Claude: ${err?.message ?? err}`);
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (attempt === 0 && RETRY_STATUSES.has(res.status)) {
        const header = res.headers?.get?.("retry-after");
        const after = header == null ? NaN : Number(header);
        await sleep((Number.isFinite(after) && after >= 0 ? Math.min(after, 10) : 2) * 1000);
        continue;
      }
      return res;
    }
  };

  let forced = !forcedToolRejected.has(model);
  let res = await post(forced);
  if (!res.ok && forced && res.status === 400) {
    const msg = await errorText(res);
    if (!/tool_choice/i.test(msg)) throw new Error(`Claude API error 400: ${msg}`);
    forcedToolRejected.add(model);
    forced = false;
    res = await post(false);
  }
  if (!res.ok) throw new Error(`Claude API error ${res.status}: ${await errorText(res)}`);

  const data = await res.json();
  const input = data.content?.find((c) => c.type === "tool_use" && c.name === "propose_turn")?.input;
  if (!input) {
    if (data.stop_reason === "max_tokens") {
      throw new Error("Claude ran out of room before finishing the plan. Ask again, or switch to Haiku in settings.");
    }
    throw new Error("Claude answered without a plan this time. Ask again.");
  }
  return validatePlan(input, refs);
}

/* ------------------------------------------------------------------ */
/*  Running a plan                                                     */
/* ------------------------------------------------------------------ */

// PF2e ignores a `skipDialog` option on Strike and action rolls; it reads Shift from the
// click event instead. A synthetic click with Shift set opposite to the GM's dialog
// setting makes the roll skip its dialog.
const noDialog = (kind) =>
  new MouseEvent("click", {
    shiftKey: !!game.user.settings?.[kind === "damage" ? "showDamageDialogs" : "showCheckDialogs"],
  });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const actionDelayMs = () => Math.max(0, Number(game.settings.get(MODULE_ID, "actionDelay")) || 0) * 1000;

/** Make the GM's targets exactly this token (or nothing), so no roll or module uses a stale target */
function aimAt(token) {
  const ids = token ? [token.id] : [];
  try {
    if (typeof canvas.tokens?.setTargets === "function") {
      canvas.tokens.setTargets(ids, { mode: "replace" });
      return;
    }
  } catch (e) { /* fall back to the older per-token API */ }
  for (const t of [...(game.user.targets ?? [])]) t.setTarget?.(false, { releaseOthers: false, groupSelection: true });
  token?.setTarget?.(true, { releaseOthers: true, groupSelection: false });
}

/** PF2e Workbench rolls Strike damage itself when its auto-roll setting is on for the GM */
function workbenchRollsStrikeDamage() {
  try {
    if (!game.modules.get("xdy-pf2e-workbench")?.active) return false;
    const allow = game.settings.get("xdy-pf2e-workbench", "autoRollDamageAllow");
    return ["all", "gm"].includes(allow) && !!game.settings.get("xdy-pf2e-workbench", "autoRollDamageForStrike");
  } catch (e) {
    return false;
  }
}

const DEGREE_LABELS = ["Critical miss", "Miss", "Hit", "Critical hit"];

/* ------------------------------------------------------------------ */
/*  Reaction checks (local only: nothing here is sent to Claude)       */
/* ------------------------------------------------------------------ */

const REACTION_CATEGORIES = {
  attacked: "It's attacked or targeted",
  damaged: "It takes damage",
  ally: "An ally is attacked or damaged",
  provoke: "An enemy nearby moves or uses a manipulate action",
  ranged: "An enemy nearby makes a ranged attack",
  spell: "An enemy nearby casts a spell",
  save: "It rolls or fails a saving throw",
};

/** The Trigger line of a reaction, as plain text */
function triggerText(item) {
  const text = clean(item.system?.description?.value, 3000);
  const m = text.match(/Trigger\s*:?\s*(.+?)(?=\s(?:Requirements?|Effect|Frequency)\b|$)/i);
  return (m?.[1] ?? text).trim().slice(0, 300);
}

/** Best guess at what triggers a reaction, from its Trigger text */
function detectReaction(trigger) {
  const t = trigger.toLowerCase();
  const cats = new Set();
  const mentionsAlly = /\ball(y|ies)\b|another creature/.test(t);
  if (/targets? you\b|you are targeted|attack roll against you|attacks? you\b|hits you\b|you are (critically )?hit|you with an? (attack|strike)/.test(t)) cats.add("attacked");
  if (/would take (\w+ )*damage|damages you\b|you take (\w+ )*damage|deals? damage to you/.test(t)) cats.add("damaged");
  if (mentionsAlly && /attack|strike|damage|target|hit|grab|restrain/.test(t)) cats.add("ally");
  if (/manipulate action|move action|leaves? a square|uses a move/.test(t)) cats.add("provoke");
  if (/ranged attack/.test(t)) cats.add("ranged");
  if (/cast(s|ing)? a spell/.test(t)) cats.add("spell");
  if (/saving throw/.test(t)) cats.add("save");
  return {
    cats: [...cats],
    range: Number(t.match(/within (\d+) (?:feet|foot)/)?.[1]) || null,
    // Champion reactions: the ally (and the enemy, if "both") must be in the champion's aura
    aura: /champion's aura/.test(t),
    both: /\bboth\b/.test(t),
  };
}

const reactionCache = new Map();
/** A creature's reactions, with any of the GM's corrections applied */
function reactionsOf(actor) {
  const overrides = Store.reactionOverrides(actor.id);
  return (actor.items ?? [])
    .filter((i) => i.system?.actionType?.value === "reaction")
    .map((i) => {
      const key = `${i.uuid}|${i._stats?.modifiedTime ?? 0}`;
      let auto = reactionCache.get(key);
      if (!auto) {
        const trigger = triggerText(i);
        auto = { trigger, ...detectReaction(trigger) };
        reactionCache.set(key, auto);
      }
      const o = overrides[i.id];
      return {
        id: i.id,
        name: i.name,
        trigger: auto.trigger,
        aura: auto.aura,
        both: auto.both,
        auto: { cats: auto.cats, range: auto.range },
        cats: o?.cats ?? auto.cats,
        range: o?.range !== undefined ? o.range : auto.range,
        edited: !!o,
      };
    });
}

/** Radius of a champion's aura right now (null if they have none, or it's switched off) */
const championAura = (actor) => actor?.auras?.get?.("champions-aura")?.radius ?? null;

/**
 * Party creatures who could react to what the monster is about to do.
 * @param {object} act  { target, attack, ranged, provoke, spell, save }
 * @returns {{token, names: string[]}[]}
 */
function reactionWatchers(monster, act) {
  const ignored = new Set(Store.ignoredPCs());
  const standing = relevantOthers(monster, game.combat).filter((t) => isPartySide(t) && !isDown(t.actor));
  const party = standing.filter((t) => !ignored.has(t.actor.id));
  // Who an area effect could hit (an ignored PC's token can still be hit)
  const inArea = act.area ? standing.filter((t) => dist(monster, t) <= 30) : [];
  const out = [];
  for (const pc of party) {
    if (reactionSpent(pc.actor)) continue; // already reacted since its last turn
    const reach = pc.actor.getReach?.({ action: "attack" }) ?? 5;
    const toMonster = dist(pc, monster);
    const names = [];
    const reactions = [];
    for (const r of reactionsOf(pc.actor)) {
      const has = (c) => r.cats.includes(c);
      let ok = false;
      let note = "";
      const trig = (r.trigger ?? "").toLowerCase();
      // e.g. Shield Block: "While you have your shield raised" — skip it when the shield is down
      const shield = pc.actor.attributes?.shield;
      if (/shield raised/.test(trig) && !(shield?.raised && !shield.broken && !shield.destroyed)) continue;
      // Reactions to being attacked/targeted/damaged. A non-attack (Demoralize) only counts
      // for triggers that don't specifically need an attack.
      if (act.target === pc) {
        if (act.attack && (has("attacked") || has("damaged"))) ok = true;
        else if (act.targeted && has("attacked") && !/attack|strike/.test(trig)) ok = true;
        else if (act.mayDamage && !act.attack && has("damaged")) ok = true;
      }
      // Reactions to an ally being attacked or damaged
      if (!ok && has("ally") && act.mayDamage) {
        const allies = act.target && act.target !== pc ? [act.target]
          : act.area ? inArea.filter((t) => t !== pc)
          : [];
        const radius = r.aura ? championAura(pc.actor) : r.range ?? 30;
        if (radius != null && allies.some((al) => dist(pc, al) <= radius) && (!r.both || toMonster <= radius)) {
          ok = true;
          if (r.aura) note = toMonster <= reach ? "enemy in reach: can also Strike" : "enemy out of reach: no Strike";
        }
      }
      const near = (ft) => toMonster <= (ft ?? reach);
      if (!ok && act.provoke && has("provoke") && near(r.range)) ok = true;
      if (!ok && act.ranged && (has("ranged") || has("provoke")) && near(r.range)) ok = true;
      if (!ok && act.spell && has("spell") && near(r.range ?? 60)) ok = true;
      if (!ok && act.save && has("save") && toMonster <= 120) ok = true;
      if (ok) {
        names.push(note ? `${r.name} (${note})` : r.name);
        reactions.push({ id: r.id, name: r.name, note });
      }
    }
    if (names.length) out.push({ token: pc, names, reactions });
  }
  return out;
}

/** "Kyra: Nimble Dodge; Seelah: Retributive Strike" */
const watchersText = (hits) => hits.map((h) => `${h.token.name}: ${h.names.join(", ")}`).join("; ");

/** What a step does, in the terms reaction triggers use */
function describeAct(step, item, target) {
  const traits = new Set(item?.system?.traits?.value ?? (item?.traits ? [...item.traits] : []));
  switch (step.kind) {
    case "strike":
      return { target, attack: true, mayDamage: true, ranged: !!item?.isRanged };
    case "basic": {
      const def = BASIC_ACTIONS[step.ref] ?? {};
      return { target, attack: !!def.attack, targeted: !!def.target && !def.attack, mayDamage: false, provoke: step.ref === "stand" };
    }
    case "ability":
      return {
        target,
        attack: traits.has("attack"),
        targeted: !!target,
        mayDamage: true, // can't tell reliably, so assume it might
        area: !target,
        provoke: traits.has("manipulate") || traits.has("move"),
        save: /saving throw|@Check\[/i.test(item?.system?.description?.value ?? ""),
      };
    case "spell":
      return {
        target,
        attack: !!item?.isAttack,
        targeted: !!target,
        mayDamage: true,
        area: !target,
        spell: true,
        provoke: traits.has("manipulate"),
        save: !!item?.system?.defense?.save,
      };
    case "move":
      return { provoke: true };
    default:
      return {};
  }
}

/** Public chat prompt so players know they can react */
async function announceReactionCheck(monster, act, hits) {
  const lines = hits.map((h) => `${esc(h.token.name)}: ${esc(h.names.join(", "))}`).join("<br>");
  await ChatMessage.create({
    speaker: { alias: game.user.name, scene: null, actor: null, token: null },
    flags: VIZIER_FLAG,
    // Same wording as the players' pop-ups
    content: `<p><b>Reaction check:</b> ${esc(promptText(monster, act))}</p><p>${lines}</p>`,
  });
}

/** Settings page: tick the player characters Vizier should ignore */
class IgnoredCharactersConfig extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "pf2e-vizier-ignored-characters",
    tag: "form",
    classes: ["pf2e-monster-advisor"],
    window: { title: "Vizier: Ignored characters", icon: "fa-solid fa-user-slash" },
    position: { width: 420, height: "auto" },
    form: { handler: IgnoredCharactersConfig.#onSubmit, closeOnSubmit: true },
  };

  async _renderHTML() {
    const ignored = new Set(Store.ignoredPCs());
    const pcs = game.actors
      .filter((a) => a.type === "character" && a.hasPlayerOwner)
      .sort((a, b) => a.name.localeCompare(b.name));
    const rows = pcs.length
      ? pcs.map((a) => `<label class="ma-cat ma-pc-row"><input type="checkbox" name="${esc(a.id)}" ${ignored.has(a.id) ? "checked" : ""}> ${esc(a.name)}</label>`).join("")
      : `<p class="ma-hint">No player characters found.</p>`;
    return `<p class="ma-hint">Ticked characters are never checked or prompted for reactions, and are left out of Party Reactions. Their sheets and any corrections are kept; untick to bring one back.</p>
      <div class="ma-scroll">${rows}</div>
      <footer class="ma-buttons"><button type="submit"><i class="fa-solid fa-floppy-disk"></i> Save</button></footer>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
  }

  static async #onSubmit(event, form, formData) {
    const data = formData?.object ?? {};
    await Store.setIgnoredPCs(Object.keys(data).filter((id) => data[id] === true));
  }
}

/** GM reference: every PC's reactions, what Vizier thinks triggers them, and corrections */
async function reactionsPanel() {
  if (!game.user.isGM) return;
  const actors = game.actors.filter((a) => a.type === "character" && a.hasPlayerOwner);
  if (!actors.length) return ui.notifications.warn("Vizier: no player characters found.");
  const ignored = new Set(Store.ignoredPCs());
  const active = actors.filter((a) => !ignored.has(a.id));
  if (!active.length) return ui.notifications.warn("Vizier: every player character is ignored (Configure Settings → PF2e Vizier → Ignored characters).");
  let rows = "";
  for (const a of active) {
    const list = reactionsOf(a);
    const aura = championAura(a);
    // One folded section per character, so a high-level party's list stays manageable
    const edited = list.filter((r) => r.edited).length;
    const summary = `${list.length} reaction${list.length === 1 ? "" : "s"}${edited ? `, ${edited} corrected` : ""}`;
    rows += `<details class="ma-pc"><summary><b>${esc(a.name)}</b> <span class="ma-hint">${summary}${aura != null ? ` · champion's aura ${aura} ft` : ""}</span></summary>`;
    if (!list.length) rows += `<p class="ma-hint">No reactions on this sheet.</p>`;
    for (const r of list) {
      const boxes = Object.entries(REACTION_CATEGORIES)
        .map(([c, label]) => `<label class="ma-cat"><input type="checkbox" name="${a.id}|${r.id}|${c}" ${r.cats.includes(c) ? "checked" : ""}> ${esc(label)}</label>`)
        .join("");
      const range = r.aura ? `<span class="ma-hint">Range: champion's aura${r.both ? " (ally and enemy both inside)" : ""}</span>`
        : `<label class="ma-cat">Range (ft) <input type="number" name="${a.id}|${r.id}|range" value="${r.range ?? ""}" placeholder="reach" style="width:5em"></label>`;
      rows += `<div class="ma-reaction"><b>${esc(r.name)}</b>${r.edited ? ` <span class="ma-badge">edited</span>` : ""}
        <div class="ma-hint">Trigger: ${esc(r.trigger || "(none found)")}</div>
        <div class="ma-cats">${boxes}</div>${range}</div>`;
    }
    rows += `</details>`;
  }
  const hidden = ignored.size
    ? ` ${actors.length - active.length} ignored character${actors.length - active.length === 1 ? " is" : "s are"} hidden (Configure Settings → PF2e Vizier → Ignored characters).`
    : "";
  const { DialogV2 } = foundry.applications.api;
  const result = await DialogV2.wait({
    window: { title: "Vizier: Party Reactions", resizable: true },
    position: { width: 640, height: "auto" },
    classes: ["pf2e-monster-advisor", "ma-reactions-panel"],
    // The list scrolls on its own, so the Save/Cancel buttons stay in view
    content: `<p class="ma-hint">Vizier stops before any action that matches a ticked trigger. Untick everything for a reaction to ignore it. Click a character to open their list. Saved privately in your browser.${hidden}</p>
      <div class="ma-scroll">${rows}</div>`,
    buttons: [
      { action: "save", label: "Save", default: true, callback: (ev, btn) => formData(btn.form) },
      { action: "reset", label: "Reset all to detected" },
      { action: "cancel", label: "Cancel" },
    ],
    rejectClose: false,
  });
  if (!result || result === "cancel") return;
  const changes = [];
  for (const a of actors) {
    if (result === "reset") { changes.push([a.id, null]); continue; }
    // Ignored characters' reactions weren't shown, so keep whatever corrections they had
    if (ignored.has(a.id)) continue;
    const map = {};
    for (const r of reactionsOf(a)) {
      const cats = Object.keys(REACTION_CATEGORIES).filter((c) => result[`${a.id}|${r.id}|${c}`]);
      const rawRange = result[`${a.id}|${r.id}|range`];
      const range = r.aura ? r.auto.range : rawRange === "" || rawRange == null ? null : Number(rawRange) || null;
      const same = cats.length === r.auto.cats.length && cats.every((c) => r.auto.cats.includes(c)) && range === r.auto.range;
      if (!same) map[r.id] = { cats, range };
    }
    changes.push([a.id, map]);
  }
  await Store.setManyReactionOverrides(changes);
  ui.notifications.info(result === "reset" ? "Vizier: reaction triggers reset to detected." : "Vizier: reaction triggers saved.");
}

/* ------------------------------------------------------------------ */
/*  Player reaction prompts (over the module's socket)                 */
/* ------------------------------------------------------------------ */

const SOCKET = `module.${MODULE_ID}`;

/** Which turn of which encounter it is, so a run can tell when its turn is over */
const combatTurnKey = (combat) => (combat ? `${combat.id}|${combat.round}|${combat.turn}` : "none");
/** Runs that have started and not finished (running, or waiting on the GM or players) */
const activeRunners = new Set();

/** PCs who've used their reaction since their last turn started (actor ids) */
const reactionUsed = new Set();

/* The Reaction Used effect: shows the table who has reacted. Vizier removes it at the
   start of the character's next turn itself; PF2e's round-based durations would clear it
   a turn early or late, depending on initiative order. */
const REACTION_EFFECT_SLUG = "vizier-reaction-used";

/** Data for the effect (the same effect ships in the Vizier Effects compendium) */
function reactionEffectData() {
  return {
    type: "effect",
    name: "Reaction Used",
    img: "systems/pf2e/icons/actions/Reaction.webp",
    system: {
      slug: REACTION_EFFECT_SLUG,
      description: {
        value: "<p>This creature has used its reaction. It gets it back at the start of its next turn, when PF2e Vizier removes this effect.</p>",
      },
      duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
      tokenIcon: { show: true },
      rules: [],
      traits: { value: [] },
    },
    flags: { [MODULE_ID]: { reactionUsed: true } },
  };
}

const isReactionEffect = (item) =>
  item?.type === "effect" && (item.slug ?? item.system?.slug) === REACTION_EFFECT_SLUG;
const reactionEffectOf = (actor) => (actor?.itemTypes?.effect ?? []).find(isReactionEffect) ?? null;

/** Has this creature used its reaction since its last turn started? (by Vizier, or the effect on its sheet) */
const reactionSpent = (actor) => !!actor && (reactionUsed.has(actor.id) || !!reactionEffectOf(actor));

/** Only one GM changes shared documents, so two GMs don't add the effect twice */
function isActiveGM() {
  if (!game.user.isGM) return false;
  const active = game.users?.activeGM;
  return !active || active.id === game.user.id;
}

/** The creature in this encounter with that actor id (the token's own actor if unlinked) */
function combatActor(actorId) {
  const c = game.combat?.combatants?.find?.((x) => x.actorId === actorId);
  return c?.actor ?? game.actors?.get?.(actorId) ?? null;
}

const markingEffect = new Set();
/**
 * Note that a creature used its reaction, and put the effect on it.
 * @param {boolean} [options.manual]  the GM asked: add the effect even if the setting is off
 */
async function markReactionUsed(actor, { manual = false } = {}) {
  if (!actor) return;
  reactionUsed.add(actor.id);
  if (!(manual ? game.user.isGM : isActiveGM())) return;
  if (!manual && !game.settings.get(MODULE_ID, "reactionEffect")) return;
  const key = actor.uuid ?? actor.id;
  // A declaration and its chat card arrive together: add the effect once
  if (reactionEffectOf(actor) || markingEffect.has(key)) return;
  markingEffect.add(key);
  try {
    await actor.createEmbeddedDocuments("Item", [reactionEffectData()]);
  } catch (err) {
    console.error(`${MODULE_ID} | couldn't add Reaction Used to ${actor.name}`, err);
  } finally {
    markingEffect.delete(key);
  }
}

/** Give a creature its reaction back, and take the effect off */
async function clearReactionUsed(actor, { manual = false } = {}) {
  if (!actor) return;
  reactionUsed.delete(actor.id);
  if (!(manual ? game.user.isGM : isActiveGM())) return;
  const effect = reactionEffectOf(actor);
  if (!effect) return;
  try {
    await actor.deleteEmbeddedDocuments("Item", [effect.id]);
  } catch (err) {
    /* already removed by someone else */
  }
}

/** GM macro: flip Reaction Used on the selected tokens */
async function toggleReactionUsed(tokens = canvas.tokens?.controlled ?? []) {
  if (!game.user.isGM) return;
  const list = [...(tokens ?? [])].filter((t) => t?.actor);
  if (!list.length) return ui.notifications.warn("Vizier: select the tokens to mark or unmark.");
  const out = [];
  for (const t of list) {
    if (reactionSpent(t.actor)) {
      await clearReactionUsed(t.actor, { manual: true });
      out.push(`${t.name}: reaction available`);
    } else {
      await markReactionUsed(t.actor, { manual: true });
      out.push(`${t.name}: reaction used`);
    }
  }
  ui.notifications.info(`Vizier: ${out.join("; ")}.`);
}

/** The GM's side: open prompts and the answers coming back */
const ReactionPrompts = {
  open: new Map(), // prompt id → { id, asks, answers: Map(actorId → reaction name | null), onChange }

  /**
   * Ask each eligible PC's logged-in owner whether they react.
   * @returns the prompt, or null if no PC has an active player
   */
  start(monster, act, hits, onChange) {
    const asks = [];
    for (const h of hits) {
      const users = game.users
        .filter((u) => u.active && !u.isGM && h.token.actor.testUserPermission?.(u, "OWNER"))
        .map((u) => u.id);
      if (users.length) asks.push({ users, actorId: h.token.actor.id, actorName: h.token.name, reactions: h.reactions ?? [] });
    }
    if (!asks.length) return null;
    const id = foundry.utils.randomID?.() ?? Math.random().toString(36).slice(2, 18);
    const prompt = {
      id,
      asks,
      answers: new Map(),
      // Every PC that can react has a player being asked (none are left to the GM)
      allAsked: asks.length === hits.length,
      onChange,
    };
    this.open.set(id, prompt);
    game.socket.emit(SOCKET, { type: "ask", id, text: promptText(monster, act), asks });
    return prompt;
  },

  /** An answer arrived from a player */
  receive(msg) {
    const prompt = this.open.get(msg.id);
    if (!prompt || prompt.answers.has(msg.actorId)) return;
    const ask = prompt.asks.find((a) => a.actorId === msg.actorId);
    if (!ask) return;
    const declared = typeof msg.declared === "string" ? msg.declared.slice(0, 80) : null;
    prompt.answers.set(msg.actorId, declared);
    if (declared) {
      reactionUsed.add(msg.actorId);
      markReactionUsed(combatActor(msg.actorId));
      ui.notifications.info(`${ask.actorName} declares ${declared}!`);
    }
    // Close the same question on any other screen that owns this PC
    game.socket.emit(SOCKET, { type: "close", id: msg.id, actorId: msg.actorId });
    prompt.onChange?.(prompt);
  },

  /** The run moved on: close whatever players still have open */
  close(prompt) {
    if (!prompt || !this.open.has(prompt.id)) return;
    this.open.delete(prompt.id);
    game.socket.emit(SOCKET, { type: "close", id: prompt.id });
  },
};

/** Status of a prompt, for the GM: who's deciding, who passed, who declared */
function promptStatus(prompt) {
  const lines = prompt.asks.map((a) => {
    const ans = prompt.answers.get(a.actorId);
    return `${a.actorName}: ${ans === undefined ? "deciding…" : ans ? `declared ${ans}` : "no reaction"}`;
  });
  const declared = [...prompt.answers.values()].some(Boolean);
  const allAnswered = prompt.asks.every((a) => prompt.answers.has(a.actorId));
  return { text: lines.join("; "), declared, allAnswered };
}

/** One line describing what the monster is about to do, safe to show players */
function promptText(monster, act) {
  const D = CONST.TOKEN_DISPLAY_MODES ?? {};
  const who = [D.HOVER, D.ALWAYS].includes(monster.document.displayName) ? monster.name : "An enemy";
  const verb = act.spell ? "cast a spell" : act.attack ? "attack" : act.targeted ? "act against" : act.provoke ? "move or act" : "act";
  const against = (act.attack || act.targeted) && act.target ? ` ${act.target.name}` : "";
  return `${who} is about to ${verb}${against}.`;
}

/** Players' side: dialogs currently on this screen, by "promptId|actorId" */
const openPlayerPrompts = new Map();

function onSocketMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "ask") {
    for (const ask of msg.asks ?? []) if (ask.users?.includes(game.user.id)) showPlayerPrompt(msg, ask);
  } else if (msg.type === "answer") {
    if (game.user.isGM) ReactionPrompts.receive(msg);
  } else if (msg.type === "close") {
    for (const [key, dlg] of openPlayerPrompts) {
      const [id, actorId] = key.split("|");
      if (id === msg.id && (!msg.actorId || msg.actorId === actorId)) {
        openPlayerPrompts.delete(key);
        dlg.close?.();
      }
    }
  }
}

function showPlayerPrompt(msg, ask) {
  const key = `${msg.id}|${ask.actorId}`;
  if (openPlayerPrompts.has(key)) return;
  const { DialogV2 } = foundry.applications.api;
  const list = ask.reactions
    .map((r) => `<li><b>${esc(r.name)}</b>${r.note ? ` <i>(${esc(r.note)})</i>` : ""}</li>`)
    .join("");
  const buttons = [
    ...ask.reactions.map((r) => ({ action: `react:${r.id}`, label: r.name, icon: "fa-solid fa-bolt" })),
    { action: "pass", label: "No reaction", default: true },
  ];
  const dlg = new DialogV2({
    window: { title: `Reaction? ${ask.actorName}`, icon: "fa-solid fa-bolt" },
    position: { width: 380 },
    content: `<p>${esc(msg.text)}</p><p><b>${esc(ask.actorName)}</b> can react:</p><ul>${list}</ul>`,
    buttons,
    submit: (result) => answerPrompt(msg.id, ask, result),
  });
  // Closing the prompt with its X counts as passing (unless the GM closed it, or they already answered)
  dlg.addEventListener?.("close", () => {
    if (openPlayerPrompts.get(key) === dlg) answerPrompt(msg.id, ask, "pass");
  });
  openPlayerPrompts.set(key, dlg);
  dlg.render({ force: true });
  try {
    foundry.audio?.AudioHelper?.play?.({ src: "sounds/notify.wav", volume: 0.8 }, false);
  } catch (e) { /* no sound is fine */ }
}

async function answerPrompt(id, ask, result) {
  openPlayerPrompts.delete(`${id}|${ask.actorId}`);
  let declared = null;
  if (typeof result === "string" && result.startsWith("react:")) {
    const itemId = result.slice("react:".length);
    const item = game.actors.get(ask.actorId)?.items?.get(itemId);
    declared = item?.name ?? ask.reactions.find((r) => r.id === itemId)?.name ?? "a reaction";
    // Show the table what they're doing
    try {
      await item?.toMessage?.(null, { create: true });
    } catch (e) { /* the declaration still counts */ }
  }
  game.socket.emit(SOCKET, { type: "answer", id, actorId: ask.actorId, userId: game.user.id, declared });
}

/** Settings every run uses, for Approve & run and Mob Routine alike */
const runnerSettings = () => ({
  autoDamage: game.settings.get(MODULE_ID, "autoDamage"),
  delayMs: actionDelayMs(),
  reactionChecks: game.settings.get(MODULE_ID, "reactionChecks"),
  announceReactions: game.settings.get(MODULE_ID, "announceReactions"),
  promptPlayers: game.settings.get(MODULE_ID, "promptPlayers"),
  autoContinueOnPass: game.settings.get(MODULE_ID, "autoContinueOnPass"),
});

/**
 * Runs a plan's steps in order, rolling what it can and pausing for anything the GM
 * must do by hand (movement, a fresh target, actions it can't automate).
 * Step status: pending → done | waiting | skipped | failed.
 */
class TurnRunner {
  /**
   * @param {object} [options.auto]  Unattended mode (Mob Routine): instead of pausing, re-pick a target
   *   with auto.pickTarget(step, { inReach }) or skip the step and note why.
   */
  constructor(token, plan, {
    autoDamage = true, auto = null, delayMs = 0,
    reactionChecks = false, announceReactions = false, promptPlayers = false, autoContinueOnPass = true,
  } = {}) {
    this.token = token;
    this.plan = plan;
    this.autoDamage = autoDamage;
    this.steps = plan.steps.map((s) => ({ ...s, status: "pending", result: "" }));
    this.index = 0;
    this.attacks = 0; // attack-trait actions so far this turn (drives the multiple attack penalty)
    this.retarget = {}; // planned target id → token the GM picked instead
    this.auto = auto;
    this.delayMs = delayMs;
    this.reactionChecks = reactionChecks;
    this.announceReactions = announceReactions;
    this.promptPlayers = promptPlayers;
    this.autoContinueOnPass = autoContinueOnPass;
    this.onUpdate = () => {};
    this.tally = { crit: 0, hit: 0, miss: 0, critMiss: 0 };
    this.state = "ready"; // ready | running | waiting | done | stopped
    this.turnAt = combatTurnKey(game.combat);
    this.aborted = false;
  }

  /** The turn moved on: stop now, or as soon as the step in progress finishes */
  abort() {
    if (this.state === "done" || this.state === "stopped") return;
    this.aborted = true;
    const step = this.current;
    if (step?.autoResolve) return step.autoResolve(false); // the run loop halts when it wakes
    if (this.state !== "running") this.#halt();
  }

  #halt() {
    const step = this.current;
    ReactionPrompts.close(step?.prompt);
    if (step && (step.status === "pending" || step.status === "waiting")) step.result = "Stopped: the turn moved on.";
    for (const s of this.steps.slice(this.index)) if (s.status === "pending" || s.status === "waiting") s.status = "skipped";
    aimAt(null);
    this.state = "stopped";
    activeRunners.delete(this);
    this.onUpdate();
  }

  get actor() {
    return this.token.actor;
  }

  get current() {
    return this.steps[this.index] ?? null;
  }

  async run(onUpdate = () => {}) {
    this.onUpdate = onUpdate;
    if (this.state === "running" || this.state === "done" || this.state === "stopped") return;
    this.state = "running";
    activeRunners.add(this);
    onUpdate();
    let acted = false;
    while (this.index < this.steps.length) {
      if (this.aborted) return this.#halt();
      const step = this.steps[this.index];
      // Pause between actions (not before the first, and not on a retry of the same step)
      if (acted && this.delayMs && !step.retrying) await sleep(this.delayMs);
      acted = false;
      step.retrying = false;
      let outcome;
      try {
        outcome = await this.#execute(step);
      } catch (err) {
        console.error(`${MODULE_ID} |`, err);
        outcome = { status: "failed", result: err.message ?? String(err) };
      }
      Object.assign(step, outcome);
      if (step.status === "done" || step.status === "failed") acted = true;
      onUpdate();
      if (step.status === "waiting" && step.waitFor === "reaction" && this.auto?.confirmReaction) {
        const go = await new Promise((resolve) => {
          const asked = this.auto.confirmReaction(this.token, step);
          step.autoResolve = (value) => {
            step.autoResolve = null;
            asked?.close?.();
            resolve(value);
          };
          Promise.resolve(asked?.result ?? asked).then((value) => step.autoResolve?.(!!value));
        });
        if (this.aborted) return this.#halt();
        ReactionPrompts.close(step.prompt);
        if (go) {
          step.reactionCleared = true;
          step.status = "pending";
          step.retrying = true;
          continue;
        }
        step.status = "skipped";
        step.result = "Skipped at the reaction check.";
        this.index++;
        continue;
      }
      if (step.status === "waiting" && this.auto) {
        // Unattended: try another target (in reach, if reach was the problem), else skip
        step.tries = (step.tries ?? 0) + 1;
        const canRetarget = (step.waitFor === "target" || step.waitFor === "retry") && step.tries <= 2;
        const next = canRetarget ? this.auto.pickTarget?.(step, { inReach: step.waitFor === "retry" }) : null;
        if (next) {
          if (step.target_id) this.retarget[step.target_id] = next;
          step.overrideTarget = next;
          step.status = "pending";
          step.retrying = true;
          continue;
        }
        step.status = "skipped";
        step.result = `Skipped: ${step.result}`;
        this.index++;
        continue;
      }
      if (step.status === "waiting") {
        // Clear targets so whatever the GM targets next is a fresh, deliberate pick
        if (step.waitFor === "target") aimAt(null);
        this.state = "waiting";
        onUpdate();
        return;
      }
      this.index++;
    }
    aimAt(null);
    this.state = "done";
    activeRunners.delete(this);
    onUpdate();
  }

  /** GM finished the paused step by hand, or picked a new target */
  async continue(onUpdate) {
    const step = this.current;
    if (this.state !== "waiting" || !step) return;
    if (step.waitFor === "target") {
      const picked = game.user.targets.first();
      if (!picked) {
        ui.notifications.warn("Monster Advisor: target a creature first, or press Skip.");
        return;
      }
      // Use the new target for this step and every later step aimed at the same creature
      if (step.target_id) this.retarget[step.target_id] = picked;
      step.overrideTarget = picked;
      step.status = "pending";
      step.retrying = true;
    } else if (step.waitFor === "reaction") {
      ReactionPrompts.close(step.prompt);
      step.reactionCleared = true; // players had their chance; now do the action
      step.status = "pending";
      step.retrying = true;
    } else if (step.waitFor === "retry") {
      step.status = "pending"; // e.g. the GM moved it into reach; try the same step again
      step.retrying = true;
    } else {
      ReactionPrompts.close(step.prompt); // e.g. players still deciding about a move
      step.status = "done";
      step.result ||= "Done by hand.";
      this.index++;
    }
    this.state = "ready";
    return this.run(onUpdate);
  }

  async skip(onUpdate) {
    const step = this.current;
    if (!step || this.state === "running") return;
    ReactionPrompts.close(step.prompt);
    step.status = "skipped";
    step.result = "Skipped.";
    this.index++;
    this.state = "ready";
    return this.run(onUpdate);
  }

  stop(onUpdate) {
    if (this.state === "running") return;
    ReactionPrompts.close(this.current?.prompt);
    for (const s of this.steps.slice(this.index)) if (s.status === "pending" || s.status === "waiting") s.status = "skipped";
    aimAt(null);
    this.state = "stopped";
    activeRunners.delete(this);
    onUpdate();
  }

  // --- helpers -------------------------------------------------------

  #wait(result, waitFor = "manual") {
    return { status: "waiting", waitFor, result };
  }

  /** The step's target token, or a waiting outcome explaining what's needed */
  #resolveTarget(step) {
    if (step.overrideTarget && !isDown(step.overrideTarget.actor)) return { token: step.overrideTarget };
    const swapped = this.retarget[step.target_id];
    if (swapped?.actor && !isDown(swapped.actor)) return { token: swapped };
    const tokenId = this.plan.refs?.[step.target_id];
    const planned = tokenId ? canvas.tokens.get(tokenId) : null;
    if (planned?.actor && !isDown(planned.actor)) return { token: planned };
    // No fallback to the GM's current targets: they may be left over from an earlier step
    const why = planned ? `${planned.name} is down or gone.` : "No target was chosen.";
    return { wait: this.#wait(`${why} Target a creature and press Continue, or Skip.`, "target") };
  }

  /** Stops before an action a PC could react to; null when nobody can (or checks are off) */
  async #reactionGate(step, item, target) {
    if (!this.reactionChecks || step.reactionCleared) return null;
    const act = describeAct(step, item, target);
    const hits = reactionWatchers(this.token, act);
    if (!hits.length) return null;
    if (this.announceReactions && !step.reactionAnnounced) {
      step.reactionAnnounced = true;
      await announceReactionCheck(this.token, act, hits);
    }
    const who = watchersText(hits);
    if (this.promptPlayers && !step.prompt) {
      step.prompt = ReactionPrompts.start(this.token, act, hits, (prompt) => this.#onPromptChange(step, prompt));
    }
    const asking = step.prompt ? " Players are being asked." : "";
    return this.#wait(`Reaction check: ${who}.${asking} Let players react, then press Continue.`, "reaction");
  }

  /** A player answered: show it, and carry on by itself if everyone passed */
  #onPromptChange(step, prompt) {
    if (this.aborted || this.current !== step || step.status !== "waiting") return;
    const { text, declared, allAnswered } = promptStatus(prompt);
    if (step.waitFor !== "reaction") {
      // A move: the GM moves the token by hand either way, so just show the answers
      step.result = `${step.baseResult} ${declared ? "Reaction declared" : "Reaction check"}: ${text}.${declared ? " Resolve it during the move." : ""}`;
      return this.onUpdate();
    }
    step.result = declared
      ? `Reaction declared. ${text}. Resolve it, then press Continue (or Skip if it stops the action).`
      : `Reaction check: ${text}.${allAnswered ? "" : " Waiting on players…"}`;
    const everyonePassed = allAnswered && !declared && prompt.allAsked;
    if (everyonePassed && this.autoContinueOnPass) {
      if (step.autoResolve) step.autoResolve(true);
      else if (this.state === "waiting") this.continue(this.onUpdate);
      return;
    }
    this.onUpdate();
  }

  /** The step's intended target if it has one and it's still up; never pauses */
  #plannedTarget(step) {
    if (step.overrideTarget && !isDown(step.overrideTarget.actor)) return step.overrideTarget;
    const swapped = this.retarget[step.target_id];
    if (swapped?.actor && !isDown(swapped.actor)) return swapped;
    const planned = canvas.tokens.get(this.plan.refs?.[step.target_id] ?? "");
    return planned?.actor && !isDown(planned.actor) ? planned : null;
  }

  /** Pauses if a melee step's target is beyond the creature's reach */
  #checkReach(target, weapon = null) {
    const a = this.actor;
    if (weapon?.isRanged) return null;
    const reach = a.getReach?.({ action: "attack", weapon }) ?? 5;
    let distance;
    try {
      distance = this.token.distanceTo(target, { reach });
    } catch (e) {
      return null; // can't measure; let PF2e decide
    }
    if (!Number.isFinite(distance) || distance <= reach) return null;
    return this.#wait(`${target.name} is ${distance} ft away; reach is ${reach} ft. Move closer and press Continue, or Skip.`, "retry");
  }

  async #execute(step) {
    const a = this.actor;
    const refs = this.plan.refs ?? {};
    // Start every step with no targets; steps that have one aim at it explicitly below
    aimAt(null);
    switch (step.kind) {
      case "strike": {
        const strike = findStrike(a, refs[step.ref]);
        if (!strike?.variants?.length) return this.#wait(`Couldn't find that Strike on ${a.name}. Do it by hand, then Continue.`);
        const { token: target, wait } = this.#resolveTarget(step);
        if (wait) return wait;
        const tooFar = this.#checkReach(target, strike.item);
        if (tooFar) return tooFar;
        aimAt(target);
        const gate = await this.#reactionGate(step, strike.item, target);
        if (gate) return gate;
        const mapIndex = Math.min(this.attacks, strike.variants.length - 1);
        const roll = await strike.variants[mapIndex].roll({ target, event: noDialog("check") });
        if (!roll) return { status: "failed", result: "The roll didn't happen (cancelled, or the target is out of range)." };
        this.attacks++; // only attacks that were rolled count toward the penalty
        const dos = roll.degreeOfSuccess;
        const tallyKey = ["critMiss", "miss", "hit", "crit"][dos];
        if (tallyKey) this.tally[tallyKey]++;
        let result = `${DEGREE_LABELS[dos] ?? "Rolled"} vs ${target.name}`;
        if (dos >= 2 && workbenchRollsStrikeDamage()) {
          result += ", damage rolled by PF2e Workbench";
        } else if (this.autoDamage && dos >= 2) {
          const params = { target, event: noDialog("damage"), mapIncreases: Math.min(mapIndex, 2) };
          await (dos === 3 ? strike.critical?.(params) : strike.damage?.(params));
          result += ", damage rolled";
        }
        return { status: "done", result: `${result}.` };
      }

      case "ability": {
        const item = a.items.get(refs[step.ref]);
        if (!item) return this.#wait(`Couldn't find that ability on ${a.name}. Do it by hand, then Continue.`);
        const freq = item.system.frequency;
        if (freq && (freq.value ?? freq.max ?? 0) <= 0) return { status: "failed", result: `${item.name} has no uses left.` };
        const planned = this.#plannedTarget(step);
        aimAt(planned);
        const gate = await this.#reactionGate(step, item, planned);
        if (gate) return gate;
        // PF2e's own "use" path: spends a frequency use and posts the card, with an Apply
        // button when the ability has a self-effect
        const use = game.pf2e?.rollItemMacro;
        if (typeof use === "function") await use(item.uuid);
        else await item.toMessage(null, { create: true });
        if (item.system.traits?.value?.includes("attack")) this.attacks++;
        const extra = item.system.selfEffect ? " Apply its effect from the card." : "";
        return { status: "done", result: `Card posted; resolve its saves or rolls from chat.${extra}` };
      }

      case "spell": {
        const spell = a.items.get(refs[step.ref]);
        const entry = spell?.spellcasting;
        if (!spell || typeof entry?.cast !== "function") {
          return this.#wait(`Couldn't cast that spell automatically. Cast it by hand, then Continue.`);
        }
        const planned = this.#plannedTarget(step);
        aimAt(planned);
        const gate = await this.#reactionGate(step, spell, planned);
        if (gate) return gate;
        // PF2e posts no card when there's no slot or use left, so watch for one
        const before = game.messages.size ?? game.messages.contents?.length ?? 0;
        await entry.cast(spell, { consume: true });
        const after = game.messages.size ?? game.messages.contents?.length ?? 0;
        if (after <= before) {
          return { status: "failed", result: `${spell.name} wasn't cast: no slot or use left.` };
        }
        if (spell.isAttack || spell.traits?.has?.("attack")) this.attacks++;
        return { status: "done", result: "Cast; the card is in chat for attacks, saves and damage." };
      }

      case "basic": {
        const slug = step.ref;
        const def = BASIC_ACTIONS[slug] ?? { manual: true };
        if (slug === "stand") {
          const gate = await this.#reactionGate(step, null, null);
          if (gate) return gate;
          await a.decreaseCondition("prone", { forceRemove: true });
          return { status: "done", result: "Stood up." };
        }
        if (slug === "drop-prone") {
          await a.increaseCondition("prone");
          return { status: "done", result: "Dropped prone." };
        }
        if (slug === "raise-a-shield") {
          const fn = game.pf2e?.actions?.raiseAShield;
          if (typeof fn !== "function") return this.#wait("Raise its shield by hand, then Continue.");
          await fn({ actors: [a] });
          return { status: "done", result: "Shield raised." };
        }
        const action = def.manual ? null : game.pf2e?.actions?.get?.(slug);
        if (!action) return this.#wait(`${step.what}: do this by hand, then Continue.`);
        let target;
        if (def.target) {
          const resolved = this.#resolveTarget(step);
          if (resolved.wait) return resolved.wait;
          target = resolved.token;
          if (def.attack) {
            const tooFar = this.#checkReach(target);
            if (tooFar) return tooFar;
          }
          aimAt(target);
        }
        const gate = await this.#reactionGate(step, null, target);
        if (gate) return gate;
        await action.use({
          actors: [a],
          ...(def.variant ? { variant: def.variant } : {}),
          ...(target ? { target } : {}),
          event: noDialog("check"),
          ...(def.attack ? { multipleAttackPenalty: this.attacks } : {}),
        });
        if (def.attack) this.attacks++;
        return { status: "done", result: `Rolled${target ? ` vs ${target.name}` : ""}.` };
      }

      case "move": {
        // Movement is by hand anyway: warn who can react, and ask their players
        const act = describeAct(step, null, null);
        const hits = this.reactionChecks ? reactionWatchers(this.token, act) : [];
        step.baseResult = `Move the token${step.target ? ` (${step.target})` : ""}, then press Continue.`;
        if (!hits.length) return this.#wait(step.baseResult);
        if (this.announceReactions && !step.reactionAnnounced) {
          step.reactionAnnounced = true;
          await announceReactionCheck(this.token, act, hits);
        }
        if (this.promptPlayers && !step.prompt) {
          step.prompt = ReactionPrompts.start(this.token, act, hits, (prompt) => this.#onPromptChange(step, prompt));
        }
        return this.#wait(`${step.baseResult} Reaction check: ${watchersText(hits)}.${step.prompt ? " Players are being asked." : ""}`);
      }

      default:
        return this.#wait(`${step.what}: do this by hand, then Continue.`);
    }
  }
}

/* ------------------------------------------------------------------ */
/*  Mob Routine: the same turn, every turn, for minions                */
/* ------------------------------------------------------------------ */

const MOB_TARGETING = [
  ["nearest", "Nearest enemy"],
  ["spread", "Spread across enemies"],
  ["random", "Random enemy"],
  ["focus", "All on one enemy"],
];
// Basic actions offered in routines: everything the runner can do without the GM
const MOB_BASICS = Object.keys(BASIC_ACTIONS).filter((slug) => !BASIC_ACTIONS[slug].manual);
const titleCase = (slug) => slug.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

// Per-encounter memory so "spread" keeps rotating and "focus" sticks across separate turns
const mobMemory = new Map();
const mobMem = () => {
  const key = game.combat?.id ?? "none";
  if (!mobMemory.has(key)) mobMemory.set(key, { spread: 0, focus: {} });
  return mobMemory.get(key);
};

/** Everything a routine step can be, for this creature */
function routineChoices(a) {
  const out = [];
  for (const s of a.system.actions ?? []) {
    if (s?.type !== "strike" || !s.variants?.length) continue;
    out.push({ key: `strike:${s.item?.id ?? s.slug}`, name: `Strike: ${s.label}`, cost: 1 });
  }
  for (const i of a.itemTypes?.action ?? []) {
    const type = i.system.actionType?.value;
    if (type !== "action" && type !== "free") continue;
    out.push({ key: `ability:${i.id}`, name: i.name, cost: type === "free" ? 0 : i.system.actions?.value ?? 1 });
  }
  for (const sp of a.itemTypes?.spell ?? []) {
    out.push({ key: `spell:${sp.id}`, name: `Spell: ${sp.name}`, cost: parseInt(sp.system.time?.value) || 2 });
  }
  for (const slug of MOB_BASICS) out.push({ key: `basic:${slug}`, name: titleCase(slug), cost: 1 });
  return out;
}

/** A saved routine step, checked against the creature as it is now (null if it no longer exists) */
function resolveRoutineStep(a, key, choices = routineChoices(a)) {
  let [kind, ref] = String(key).split(/:(.*)/s);
  let choice = choices.find((c) => c.key === key);
  // Routines saved before 0.6.1 name Strikes by slug
  if (!choice && kind === "strike") {
    const strike = findStrike(a, ref);
    if (strike) choice = choices.find((c) => c.key === `strike:${strike.item?.id ?? strike.slug}`);
  }
  if (!choice) return null;
  ref = choice.key.split(/:(.*)/s)[1];
  const needsTarget = kind === "strike" || (kind === "basic" && !!BASIC_ACTIONS[ref]?.target);
  return { key: choice.key, kind, ref, cost: choice.cost, label: choice.name, needsTarget };
}

/** Turn a saved routine into a plan the TurnRunner can execute */
function buildRoutinePlan(token, cfg, actions, target) {
  const a = token.actor;
  const refs = target ? { T: target.id } : {};
  const choices = routineChoices(a);
  const resolved = (cfg.steps ?? []).map((st) => resolveRoutineStep(a, st.key, choices)).filter(Boolean);
  const steps = [];
  const usedFree = new Set();
  let budget = actions;
  let i = 0;
  let n = 0;
  let guard = 0;
  while (budget > 0 && resolved.length && guard++ < 12) {
    if (i >= resolved.length) {
      if (!cfg.repeat) break;
      i = 0;
    }
    const r = resolved[i++];
    if (r.cost > budget) continue;
    if (r.cost === 0) {
      if (usedFree.has(r.key)) continue;
      usedFree.add(r.key);
    }
    let ref = r.ref;
    if (["strike", "ability", "spell"].includes(r.kind)) {
      ref = `R${++n}`;
      refs[ref] = r.ref;
    }
    const aimed = r.needsTarget && target;
    steps.push({ kind: r.kind, ref, target_id: aimed ? "T" : "", what: r.label, target: aimed ? target.name : "", actions: r.cost, note: "" });
    budget -= r.cost;
  }
  return { intent: `Routine: ${steps.map((s) => s.what).join(" → ")}`, steps, refs, morale: "press the attack", narration: "" };
}

/** Pick an enemy for a mob creature, by targeting mode */
function mobPickTarget(token, mode, { inReach = false, groupId = null } = {}) {
  const reach = token.actor?.getReach?.({ action: "attack" }) ?? 5;
  let enemies = relevantOthers(token, game.combat).filter(
    (t) => isPartySide(t) && !isDown(t.actor) && !cannotTell(t.actor)
  );
  if (inReach) enemies = enemies.filter((t) => dist(token, t) <= reach);
  if (!enemies.length) return null;
  const mem = mobMem();
  if (mode === "random") return enemies[Math.floor(Math.random() * enemies.length)];
  if (mode === "spread") return enemies[mem.spread++ % enemies.length];
  if (mode === "focus" && !inReach) {
    const kept = canvas.tokens.get(mem.focus[groupId]);
    const pick = [...game.user.targets].find((t) => enemies.includes(t))
      ?? (kept && enemies.includes(kept) ? kept : null)
      ?? enemies.reduce((best, e) => (dist(token, e) < dist(token, best) ? e : best));
    mem.focus[groupId] = pick.id;
    return pick;
  }
  return enemies.reduce((best, e) => (dist(token, e) < dist(token, best) ? e : best));
}

const hasRoutine = (t) => !!(t?.actor && !isDown(t.actor) && Store.routine(baseActor(t)?.id)?.steps?.length);

const selectHTML = (name, options, current) =>
  `<select name="${name}">${options
    .map(([v, l]) => `<option value="${esc(v)}" ${String(current) === String(v) ? "selected" : ""}>${esc(l)}</option>`)
    .join("")}</select>`;
const formData = (form) => {
  const FDE = foundry.applications?.ux?.FormDataExtended ?? globalThis.FormDataExtended;
  return new FDE(form).object;
};

/** Set up (or clear) the routine for the selected creature's type */
async function mobSetup(token) {
  if (!game.user.isGM) return;
  token ??= canvas.tokens.controlled[0];
  if (!token?.actor) {
    ui.notifications.warn("Mob Routine: select one token of the creature you want to set up.");
    return;
  }
  const base = baseActor(token);
  const saved = Store.routine(base.id) ?? {};
  const choices = routineChoices(token.actor);
  const stepOptions = [["", "— nothing —"], ...choices.map((c) => [c.key, `${c.name} [${c.cost}]`])];
  let rows = "";
  for (let n = 0; n < 4; n++) {
    const savedKey = saved.steps?.[n]?.key;
    const current = savedKey ? resolveRoutineStep(token.actor, savedKey, choices)?.key ?? "" : "";
    rows += `<div class="form-group"><label>Step ${n + 1}</label>${selectHTML(`step${n}`, stepOptions, current)}</div>`;
  }
  const content = `
    <p>Steps run in order until the turn's actions are spent. Action costs are in [brackets]. The attack penalty applies automatically.</p>
    ${rows}<hr>
    <div class="form-group"><label>Default actions per turn</label>${selectHTML("actions", [[1, "1"], [2, "2"], [3, "3"]], saved.actions ?? 3)}</div>
    <div class="form-group"><label>Targeting</label>${selectHTML("targeting", MOB_TARGETING, saved.targeting ?? "nearest")}</div>
    <div class="form-group"><label>Repeat the routine to fill leftover actions</label>
      <input type="checkbox" name="repeat" ${(saved.repeat ?? true) ? "checked" : ""}></div>`;
  const { DialogV2 } = foundry.applications.api;
  const result = await DialogV2.wait({
    window: { title: `Mob Routine: ${base.name}` },
    position: { width: 480 },
    content,
    buttons: [
      { action: "save", label: "Save", default: true, callback: (ev, btn) => formData(btn.form) },
      { action: "clear", label: "Clear routine" },
      { action: "cancel", label: "Cancel" },
    ],
    rejectClose: false,
  });
  if (!result || result === "cancel") return;
  if (result === "clear") {
    await Store.setRoutine(base.id, null);
    ui.notifications.info(`Mob Routine cleared for ${base.name}.`);
    return;
  }
  const steps = [];
  for (let n = 0; n < 4; n++) {
    const key = result[`step${n}`];
    const c = choices.find((x) => x.key === key);
    if (c) steps.push({ key, name: c.name });
  }
  await Store.setRoutine(base.id, {
    steps,
    actions: Number(result.actions) || 3,
    targeting: MOB_TARGETING.some(([v]) => v === result.targeting) ? result.targeting : "nearest",
    repeat: !!result.repeat,
  });
  ui.notifications.info(`Mob Routine saved for ${base.name}: ${steps.map((s) => s.name).join(" → ") || "(empty)"}`);
}

/**
 * Run routines unattended: the creature whose turn it is, or else the selected tokens.
 * @param {number|null} actions  1–3 to skip the dialog; null to ask
 * @param {object} [options.endTurn]  advance the combat tracker afterwards
 */
async function mobRun(actions = null, { endTurn = false } = {}) {
  if (!game.user.isGM) return;
  const current = game.combat?.combatant?.token?.object;
  const mob = hasRoutine(current) ? [current] : canvas.tokens.controlled.filter(hasRoutine);
  if (!mob.length) {
    ui.notifications.warn("Mob Routine: it isn't the turn of a creature with a routine, and none are selected. Set one up with Mob Routine Setup.");
    return;
  }

  const groups = new Map();
  for (const t of mob) {
    const b = baseActor(t);
    if (!groups.has(b.id)) groups.set(b.id, { base: b, cfg: Store.routine(b.id), tokens: [] });
    groups.get(b.id).tokens.push(t);
  }

  // How many actions each group spends this turn
  const settings = {};
  if (actions != null) {
    for (const [id, g] of groups) settings[id] = { actions: Math.max(0, Math.min(3, Number(actions) || 0)), mode: g.cfg.targeting };
  } else {
    let rows = "";
    for (const [id, g] of groups) {
      const budget = actionBudget(g.tokens[0].actor);
      const label = g.tokens.length === 1 ? g.tokens[0].name : `${g.base.name} ×${g.tokens.length}`;
      rows += `<fieldset><legend>${esc(label)}</legend>
        <div class="form-group"><label>Actions this turn</label>${selectHTML(`a_${id}`, [[0, "0 (skip)"], [1, "1"], [2, "2"], [3, "3"]], Math.min(g.cfg.actions ?? 3, budget.actions))}</div>
        <div class="form-group"><label>Targeting</label>${selectHTML(`t_${id}`, MOB_TARGETING, g.cfg.targeting ?? "nearest")}</div>
        ${budget.note ? `<p class="ma-hint">${esc(budget.note)}</p>` : ""}
        <p class="ma-hint">${esc(g.cfg.steps.map((s) => s.name).join(" → "))}${g.cfg.repeat ? " (repeats)" : ""}</p>
      </fieldset>`;
    }
    const { DialogV2 } = foundry.applications.api;
    const form = await DialogV2.wait({
      window: { title: "Mob Routine: run turn" },
      position: { width: 440 },
      content: rows,
      buttons: [
        { action: "run", label: "Run", default: true, callback: (ev, btn) => formData(btn.form) },
        { action: "cancel", label: "Cancel" },
      ],
      rejectClose: false,
    });
    if (!form || form === "cancel") return;
    for (const [id] of groups) settings[id] = { actions: Number(form[`a_${id}`]) || 0, mode: form[`t_${id}`] || "nearest" };
  }

  const summary = [];
  let actedYet = false;
  let turnOver = false; // the tracker moved on mid-run: stop here
  groupLoop: for (const [id, g] of groups) {
    const { actions: n, mode } = settings[id];
    if (!n) continue;
    const tally = { crit: 0, hit: 0, miss: 0, critMiss: 0 };
    const skipped = [];
    for (const t of g.tokens) {
      if (turnOver) break;
      if (isDown(t.actor)) continue;
      // Each copy is capped at its own actions: one may be slowed or stunned and the next not
      const budget = actionBudget(t.actor);
      const mine = Math.min(n, budget.actions);
      if (!mine) {
        skipped.push(`${t.name}: can't act (${budget.note || "no actions"}).`);
        continue;
      }
      if (mine < n) skipped.push(`${t.name}: ${budget.note} Ran ${mine} of ${n} action(s).`);
      const target = mobPickTarget(t, mode, { groupId: id });
      const plan = buildRoutinePlan(t, g.cfg, mine, target);
      if (!plan.steps.length) {
        skipped.push(`${t.name}: nothing in its routine fits ${mine} action(s).`);
        continue;
      }
      if (actedYet) await sleep(actionDelayMs()); // pause between creatures, too
      actedYet = true;
      const runner = new TurnRunner(t, plan, {
        ...runnerSettings(),
        auto: {
          pickTarget: (step, { inReach }) => mobPickTarget(t, mode === "focus" ? "nearest" : mode, { inReach, groupId: id }),
          // A mob turn has no window, so reaction checks ask in a small dialog
          // Players may answer first (everyone passes → carry on); close() dismisses this dialog then
          confirmReaction: (token, step) => {
            const { DialogV2 } = foundry.applications.api;
            let dialog;
            const result = new Promise((resolve) => {
              dialog = new DialogV2({
                window: { title: `Reaction check: ${token.name}` },
                content: `<p><b>${esc(step.what)}</b></p><p>${esc(step.result)}</p>`,
                buttons: [
                  { action: "go", label: "Continue", default: true },
                  { action: "skip", label: "Skip this action" },
                ],
                submit: (choice) => resolve(choice === "go"),
              });
              // Dismissed with the X: go ahead, as with the default button
              dialog.addEventListener?.("close", () => resolve(true));
              dialog.render({ force: true });
            });
            return { result, close: () => dialog?.close?.() };
          },
        },
      });
      await runner.run();
      for (const k of Object.keys(tally)) tally[k] += runner.tally[k];
      for (const st of runner.steps) if (st.status === "skipped" || st.status === "failed") skipped.push(`${t.name}, ${st.what}: ${st.result}`);
      if (runner.aborted) turnOver = true;
    }
    const parts = [];
    if (tally.crit) parts.push(`${tally.crit} crit`);
    if (tally.hit) parts.push(`${tally.hit} hit`);
    if (tally.miss) parts.push(`${tally.miss} miss`);
    if (tally.critMiss) parts.push(`${tally.critMiss} crit miss`);
    summary.push({ name: `${g.base.name}${g.tokens.length > 1 ? ` ×${g.tokens.length}` : ""}`, n, parts, skipped });
    if (turnOver) break groupLoop;
  }

  // Recap for you when several acted or anything was skipped
  if (summary.length && (mob.length > 1 || summary.some((s) => s.skipped.length))) {
    const html = summary
      .map((s) => `<p><b>${esc(s.name)}</b> (${s.n} actions): ${esc(s.parts.join(", ") || "no attack rolls")}</p>`
        + (s.skipped.length ? `<ul>${s.skipped.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""))
      .join("");
    await ChatMessage.create({ speaker: { alias: "Mob Routine" }, flags: VIZIER_FLAG, content: `<h3>Mob turn</h3>${html}`, whisper: [game.user.id] });
  }

  if (endTurn && !turnOver && current && mob.includes(current)) await game.combat.nextTurn();
}

/* ------------------------------------------------------------------ */
/*  The window                                                         */
/* ------------------------------------------------------------------ */

const turnKeyFor = (combat, token) => `${combat?.id ?? "none"}|${combat?.round ?? 0}|${token.id}`;

class MonsterAdvisor extends foundry.applications.api.ApplicationV2 {
  static instance = null;

  static DEFAULT_OPTIONS = {
    id: "pf2e-monster-advisor",
    classes: ["pf2e-monster-advisor"],
    window: { title: "Monster Advisor", icon: "fa-solid fa-brain", resizable: true },
    position: { width: 480, height: "auto" },
    actions: {
      advise: MonsterAdvisor.#onAdvise,
      samePlan: MonsterAdvisor.#onSamePlan,
      useSelected: MonsterAdvisor.#onUseSelected,
      whisper: MonsterAdvisor.#onWhisper,
      narrate: MonsterAdvisor.#onNarrate,
      runPlan: MonsterAdvisor.#onRunPlan,
      continueRun: MonsterAdvisor.#onContinueRun,
      skipStep: MonsterAdvisor.#onSkipStep,
      stopRun: MonsterAdvisor.#onStopRun,
      endTurn: MonsterAdvisor.#onEndTurn,
      reactions: () => reactionsPanel(),
    },
  };

  /** Requests in flight, by turn key */
  pending = new Set();
  /** Finished plans and errors by turn key, so switching away and back keeps them */
  results = new Map();
  /** Plan runners by turn key; each runner keeps its own creature, whatever the window shows */
  runs = new Map();
  /** Orders and notes typed but not yet saved (they save when the box loses focus) */
  drafts = {};
  /** Whether the GM opened or closed "Orders and notes" */
  notesOpen = null;

  static async open(token, { fromTurn = false } = {}) {
    if (!game.user.isGM) return;
    token ??= canvas.tokens.controlled[0] ?? game.combat?.combatant?.token?.object;
    if (!token?.actor) {
      ui.notifications.warn("Monster Advisor: select a token, or open it on a monster's turn.");
      return;
    }
    const app = (this.instance ??= new this());
    app.setToken(token);
    await app.render({ force: true });
    if (fromTurn && game.settings.get(MODULE_ID, "autoAdvise") && app.diff?.major && !app.current?.plan) app.advise();
  }

  get title() {
    return this.token ? `Monster Advisor: ${this.token.name}` : "Monster Advisor";
  }

  /** Plan or error for the creature currently shown */
  get current() {
    return this.results.get(this.turnKey) ?? null;
  }

  setToken(token) {
    const combat = game.combat;
    const turnKey = turnKeyFor(combat, token);
    if (turnKey === this.turnKey && this.token === token) return;
    this.turnKey = turnKey;
    this.token = token;
    this.combatId = combat?.id ?? null;
    this.turnNote = "";
    this.drafts = {}; // orders and notes belong to the creature and fight just left
    this.budget = actionBudget(token.actor);
    this.actionCount = this.budget.actions;
    this.snapshot = takeSnapshot(token, combat);
    const record = Store.record(this.combatId, token.id);
    // Compare against the end of this creature's previous turn
    this.record = record && record.round < this.snapshot.round ? record : null;
    this.diff = diffSnapshots(this.record?.snapshot, this.snapshot, {
      exactEnemyHp: game.settings.get(MODULE_ID, "knowledge") === "full",
    });
    // Drop finished results from earlier rounds
    for (const key of this.results.keys()) {
      if (!this.pending.has(key) && key.split("|")[1] !== String(combat?.round ?? 0)) this.results.delete(key);
    }
    for (const [key, run] of this.runs) {
      if (run.state !== "running" && key.split("|")[1] !== String(combat?.round ?? 0)) this.runs.delete(key);
    }
    // ApplicationV2 only sets the window title on first render
    if (this.window?.title) this.window.title.textContent = this.title;
  }

  /** Why "Same plan" can't be used right now, or null if it can */
  samePlanBlocker() {
    const last = this.record?.plan;
    if (!last) return "No plan on record from its last turn.";
    if (this.diff?.major) return "Something important changed since then.";
    const cost = planCost(last);
    if (cost !== this.actionCount) return `Last plan used ${cost} actions; it has ${this.actionCount} now.`;
    for (const e of Object.values(this.snapshot.enemies)) {
      const named = last.steps.some((s) => s.target && s.target.toLowerCase().includes(e.name.toLowerCase()));
      if (named && (e.band === "down" || e.distance == null)) return `${e.name} is down or can't be seen.`;
    }
    const lastTargets = Object.values(this.record.snapshot.enemies)
      .filter((p) => last.steps.some((s) => s.target?.toLowerCase().includes(p.name.toLowerCase())))
      .map((p) => p.name);
    for (const name of lastTargets) {
      if (!Object.values(this.snapshot.enemies).some((e) => e.name === name)) return `${name} is no longer in the fight.`;
    }
    return null;
  }

  async _renderHTML() {
    const t = this.token;
    const a = t?.actor;
    if (!a) return `<p>No creature selected.</p>`;
    const base = baseActor(t);
    const orders = this.drafts.orders ?? Store.orders(base?.id);
    const fightNotes = this.drafts.fightNotes ?? Store.notes(this.combatId);
    const { value, max } = hpOf(a);
    const conds = conditionsOf(a);
    const loading = this.pending.has(this.turnKey);
    const result = this.current;
    const actionOpts = [0, 1, 2, 3]
      .map((n) => `<option value="${n}" ${n === this.actionCount ? "selected" : ""}>${n}</option>`)
      .join("");

    let changes = "";
    if (this.diff?.first) {
      changes = `<div class="ma-changes"><b>No earlier turn on record.</b> Claude will plan from scratch.</div>`;
    } else if (this.diff) {
      const badge = this.diff.major
        ? `<span class="ma-badge ma-major">Major change</span>`
        : `<span class="ma-badge">Minor changes</span>`;
      const list = this.diff.lines.length
        ? `<ul>${this.diff.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`
        : `<p>Nothing important changed.</p>`;
      const last = this.record?.plan
        ? `<p class="ma-last"><b>Last turn (round ${esc(this.record.round)}):</b> ${esc(this.record.plan.intent)}</p>`
        : `<p class="ma-last">Last turn was played without a plan from here.</p>`;
      changes = `<div class="ma-changes"><div class="ma-changes-head"><b>Since its last turn</b> ${badge}</div>${list}${last}</div>`;
    }

    const adviseLabel = loading
      ? `<i class="fa-solid fa-spinner fa-spin"></i> Thinking…`
      : result?.plan ? `<i class="fa-solid fa-rotate"></i> Ask again` : `<i class="fa-solid fa-brain"></i> Ask Claude`;
    let samePlan = "";
    if (this.record?.plan && !result?.plan) {
      const blocker = this.samePlanBlocker();
      samePlan = `<button type="button" data-action="samePlan" ${loading || blocker ? "disabled" : ""} ${blocker ? `data-tooltip="${esc(blocker)}"` : ""}><i class="fa-solid fa-repeat"></i> Same plan</button>`;
      if (blocker) samePlan += `<p class="ma-hint">${esc(blocker)}</p>`;
    }

    return `<section class="ma">
      <header class="ma-head">
        <img src="${esc(t.document.texture?.src)}" alt="">
        <div>
          <h2>${esc(t.name)}</h2>
          <p>Level ${esc(a.level)} · HP ${esc(value)}/${esc(max)}${conds.length ? ` · ${esc(conds.join(", "))}` : ""}</p>
        </div>
        <button type="button" class="ma-icon" data-action="reactions" data-tooltip="Party reactions"><i class="fa-solid fa-shield-halved"></i></button>
        <button type="button" class="ma-icon" data-action="useSelected" data-tooltip="Switch to the selected token"><i class="fa-solid fa-crosshairs"></i></button>
      </header>
      ${changes}
      <div class="ma-row"><label>Actions this turn</label><select name="actionCount">${actionOpts}</select>
        ${this.budget?.note ? `<span class="ma-hint">${esc(this.budget.note)}</span>` : ""}</div>
      <details class="ma-notes" ${(this.notesOpen ?? !!(orders || fightNotes)) ? "open" : ""}>
        <summary>Orders and notes <small>(private to you)</small></summary>
        <label>Standing orders <small>(for every ${esc(base?.name ?? "copy")})</small></label>
        <textarea name="orders" rows="2" placeholder="e.g. Fights to the death. Protects the Tar Root.">${esc(orders)}</textarea>
        ${this.combatId ? `<label>Fight notes <small>(this combat, shared by all monsters)</small></label>
        <textarea name="fightNotes" rows="2" placeholder="e.g. The Exemplar shrugged off fire. Spore Spray is recharging.">${esc(fightNotes)}</textarea>` : ""}
      </details>
      <label>This turn <small>(optional)</small></label>
      <textarea name="turnNote" rows="1" placeholder="e.g. The bridge is out; it's standing in difficult terrain.">${esc(this.turnNote)}</textarea>
      <div class="ma-buttons">
        <button type="button" class="ma-advise" data-action="advise" ${loading ? "disabled" : ""}>${adviseLabel}</button>
        ${samePlan}
      </div>
      ${result?.error ? `<p class="ma-error">${esc(result.error)}</p>` : ""}
      ${result?.plan ? this.#planHTML(result.plan) : ""}
    </section>`;
  }

  _replaceHTML(result, content) {
    // Keep the cursor where it was: the window redraws after every step of a run
    const active = content.contains?.(document.activeElement) ? document.activeElement : null;
    const name = active?.name;
    const [start, end] = [active?.selectionStart, active?.selectionEnd];
    const scroll = content.scrollTop;
    content.innerHTML = result;
    content.scrollTop = scroll;
    if (!name) return;
    const again = content.querySelector(`[name="${name}"]`);
    again?.focus?.();
    try { if (start != null) again?.setSelectionRange?.(start, end); } catch (e) { /* not a text field */ }
  }

  async _onRender() {
    const el = this.element;
    el.querySelector("[name=actionCount]")?.addEventListener("change", (ev) => {
      this.actionCount = Number(ev.target.value);
      this.render(); // re-check whether Same plan still fits
    });
    el.querySelector("[name=turnNote]")?.addEventListener("input", (ev) => (this.turnNote = ev.target.value));
    // Unsaved typing is kept as a draft, so a redraw mid-run doesn't wipe it
    el.querySelector("[name=orders]")?.addEventListener("input", (ev) => (this.drafts.orders = ev.target.value));
    el.querySelector("[name=fightNotes]")?.addEventListener("input", (ev) => (this.drafts.fightNotes = ev.target.value));
    el.querySelector("[name=orders]")?.addEventListener("change", async (ev) => {
      const base = baseActor(this.token);
      if (base) await Store.setOrders(base.id, ev.target.value);
      delete this.drafts.orders;
    });
    el.querySelector("[name=fightNotes]")?.addEventListener("change", async (ev) => {
      if (this.combatId) await Store.setNotes(this.combatId, ev.target.value);
      delete this.drafts.fightNotes;
    });
    el.querySelector("details.ma-notes")?.addEventListener("toggle", (ev) => (this.notesOpen = ev.target.open));
  }

  #planHTML(p, { forChat = false } = {}) {
    // Every model-provided value is escaped; action counts were already coerced to 0–3
    const glyph = (n) => `<span class="action-glyph">${n === 0 ? "F" : esc(n)}</span>`;
    const run = forChat ? null : this.runs.get(this.turnKey);
    const icons = {
      pending: "fa-regular fa-circle",
      done: "fa-solid fa-check",
      waiting: "fa-solid fa-hand",
      skipped: "fa-solid fa-forward",
      failed: "fa-solid fa-xmark",
    };
    const stepSource = run ? run.steps : p.steps;
    const steps = stepSource
      .map((s, i) => {
        const active = run && i === run.index && run.state !== "done" && run.state !== "stopped";
        const status = run ? `<i class="ma-status ma-${esc(s.status)} ${icons[s.status] ?? ""}"></i> ` : "";
        const manual = !run && !["strike", "ability", "spell", "basic"].includes(s.kind) ? ` <span class="ma-badge">by hand</span>` : "";
        return `<li class="${active ? "ma-active" : ""}">${status}${glyph(s.actions)} <b>${esc(s.what)}</b>${s.target ? ` → ${esc(s.target)}` : ""}${manual}`
          + `${s.note ? `<div class="ma-note">${esc(s.note)}</div>` : ""}`
          + `${run && s.result ? `<div class="ma-step-result">${esc(s.result)}</div>` : ""}</li>`;
      })
      .join("");
    const cost = planCost(p);
    const allowed = this.actionCount + (this.budget?.quickened ? 1 : 0);
    const costWarn = !forChat && cost > allowed
      ? `<p class="ma-error">This plan uses ${cost} actions; it only has ${allowed}.</p>`
      : "";
    const reused = p.reused ? ` <span class="ma-badge">Same as last turn</span>` : "";

    let runButtons = "";
    if (!forChat) {
      const isCurrent = game.combat?.combatant?.tokenId === this.token?.id;
      if (!run || run.state === "ready") {
        runButtons = `<button type="button" class="ma-run" data-action="runPlan"><i class="fa-solid fa-play"></i> ${cost > allowed ? "Run anyway" : "Approve & run"}</button>`;
      } else if (run.state === "running") {
        runButtons = `<button type="button" disabled><i class="fa-solid fa-spinner fa-spin"></i> Running…</button>`;
      } else if (run.state === "waiting") {
        runButtons = `<button type="button" class="ma-run" data-action="continueRun"><i class="fa-solid fa-play"></i> Continue</button>
          <button type="button" data-action="skipStep"><i class="fa-solid fa-forward"></i> Skip</button>
          <button type="button" data-action="stopRun"><i class="fa-solid fa-stop"></i> Stop</button>`;
      } else {
        runButtons = `<span class="ma-hint">${run.state === "done" ? "Turn complete." : "Stopped."}</span>`
          + (isCurrent ? `<button type="button" class="ma-run" data-action="endTurn"><i class="fa-solid fa-forward-step"></i> End turn</button>` : "");
      }
    }
    const buttons = forChat ? "" : `<div class="ma-buttons">${runButtons}</div>
      <div class="ma-buttons">
        <button type="button" data-action="whisper"><i class="fa-solid fa-user-secret"></i> Whisper to me</button>
        <button type="button" data-action="narrate"><i class="fa-solid fa-feather"></i> Post narration</button>
      </div>`;
    return `<div class="ma-result">
      <p class="ma-intent"><b>${esc(p.intent)}</b> <span class="ma-badge">${esc(p.morale)}</span>${reused}</p>
      ${costWarn}
      <ol class="ma-steps">${steps}</ol>
      ${p.reaction ? `<p><b>Reaction:</b> ${esc(p.reaction)}</p>` : ""}
      ${p.reasoning ? `<p class="ma-why">${esc(p.reasoning)}</p>` : ""}
      ${p.alternative ? `<p class="ma-alt"><b>Or:</b> ${esc(p.alternative)}</p>` : ""}
      ${p.narration ? `<blockquote class="ma-narration">${esc(p.narration)}</blockquote>` : ""}
      ${buttons}
    </div>`;
  }

  async #saveInputs() {
    const el = this.element;
    if (!el) return;
    const val = (n) => el.querySelector(`[name=${n}]`)?.value;
    this.turnNote = val("turnNote") ?? this.turnNote;
    const ac = Number(val("actionCount"));
    if (!Number.isNaN(ac)) this.actionCount = ac;
    const base = baseActor(this.token);
    const orders = val("orders");
    if (base && orders !== undefined && orders !== Store.orders(base.id)) await Store.setOrders(base.id, orders);
    const notes = val("fightNotes");
    if (this.combatId && notes !== undefined && notes !== Store.notes(this.combatId)) await Store.setNotes(this.combatId, notes);
  }

  async advise() {
    if (!this.token || this.pending.has(this.turnKey)) return;
    const activeRun = this.runs.get(this.turnKey);
    if (activeRun && ["running", "waiting"].includes(activeRun.state)) {
      ui.notifications.warn("Monster Advisor: finish or stop the current run before asking again.");
      return;
    }
    if (!game.settings.get(MODULE_ID, "apiKey")) {
      this.results.set(this.turnKey, { error: "Add your Claude API key in Configure Settings → PF2e Vizier." });
      return this.render();
    }
    await this.#saveInputs();

    // Capture everything about this request now. The window may show a different
    // creature, round or combat by the time the reply arrives.
    const combat = game.combat;
    const ctx = {
      key: this.turnKey,
      token: this.token,
      combat,
      combatId: this.combatId,
      round: combat?.round ?? 0,
      record: this.record,
      budget: this.budget,
      actions: this.actionCount,
      turnNote: this.turnNote,
    };
    this.pending.add(ctx.key);
    this.results.delete(ctx.key);
    await this.render();

    try {
      const snapshot = takeSnapshot(ctx.token, ctx.combat);
      const diff = diffSnapshots(ctx.record?.snapshot, snapshot, {
        exactEnemyHp: game.settings.get(MODULE_ID, "knowledge") === "full",
      });
      if (this.turnKey === ctx.key) { this.snapshot = snapshot; this.diff = diff; }
      const { content, refs } = buildRequest(ctx.token, ctx.combat, {
        budget: ctx.budget,
        actions: ctx.actions,
        turnNote: ctx.turnNote,
        orders: Store.orders(baseActor(ctx.token)?.id),
        fightNotes: Store.notes(ctx.combatId),
        diff,
        lastPlan: ctx.record?.plan ? { ...ctx.record.plan, round: ctx.record.round } : null,
      });
      const plan = await askClaude(content, refs);
      // Saved under the creature and combat that asked, whatever the window shows now
      if (ctx.combatId) await Store.setPlan(ctx.combatId, ctx.token.id, ctx.round, plan);
      this.results.set(ctx.key, { plan });
      this.runs.delete(ctx.key);
      if (this.turnKey !== ctx.key) ui.notifications.info(`Monster Advisor: the plan for ${ctx.token.name} is ready.`);
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      this.results.set(ctx.key, { error: err.message ?? String(err) });
    } finally {
      this.pending.delete(ctx.key);
      this.render();
    }
  }

  static async #onAdvise() {
    await this.advise();
  }

  static async #onSamePlan() {
    if (!this.record?.plan || this.samePlanBlocker()) return;
    await this.#saveInputs();
    const plan = { ...this.record.plan, reused: true };
    if (this.combatId) await Store.setPlan(this.combatId, this.token.id, this.snapshot.round, this.record.plan);
    this.results.set(this.turnKey, { plan });
    this.runs.delete(this.turnKey);
    this.render();
  }

  static async #onUseSelected() {
    const t = canvas.tokens.controlled[0];
    if (!t?.actor) return ui.notifications.warn("Monster Advisor: select a token first.");
    this.setToken(t);
    this.render();
  }

  static async #onWhisper() {
    const plan = this.current?.plan;
    if (!plan) return;
    await ChatMessage.create({
      speaker: { alias: "Monster Advisor" },
      flags: VIZIER_FLAG,
      content: `<h3>${esc(this.token.name)}</h3>${this.#planHTML(plan, { forChat: true })}`,
      whisper: [game.user.id],
    });
  }

  static async #onRunPlan() {
    const plan = this.current?.plan;
    if (!plan || !this.token) return;
    let run = this.runs.get(this.turnKey);
    if (!run || run.state === "ready") {
      run = new TurnRunner(this.token, plan, runnerSettings());
      this.runs.set(this.turnKey, run);
    }
    await run.run(() => this.render());
  }

  static async #onContinueRun() {
    await this.runs.get(this.turnKey)?.continue(() => this.render());
  }

  static async #onSkipStep() {
    await this.runs.get(this.turnKey)?.skip(() => this.render());
  }

  static #onStopRun() {
    this.runs.get(this.turnKey)?.stop(() => this.render());
  }

  static async #onEndTurn() {
    if (game.combat?.combatant?.tokenId === this.token?.id) await game.combat.nextTurn();
  }

  static async #onNarrate() {
    const plan = this.current?.plan;
    if (!plan?.narration) return;
    // Explicit speaker, so Foundry doesn't fall back to the selected token and reveal its name
    await ChatMessage.create({
      speaker: { alias: game.user.name, scene: null, actor: null, token: null },
      flags: VIZIER_FLAG,
      content: `<p><em>${esc(plan.narration)}</em></p>`,
    });
  }
}
