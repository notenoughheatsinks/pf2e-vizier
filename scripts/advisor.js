// PF2e Monster Advisor — GM-only popup that asks Claude to plan a monster's turn.
// Foundry VTT v13–v14, PF2e system 7+.

const MODULE_ID = "pf2e-monster-advisor";
const API_URL = "https://api.anthropic.com/v1/messages";

const MODELS = {
  "claude-sonnet-5-5": "Claude Sonnet 5.5 (recommended)",
  "claude-haiku-5-5": "Claude Haiku 5.5 (fastest, cheapest)",
  "claude-opus-5-5": "Claude Opus 5.5 (strongest, slowest)",
};

const DEFAULT_GUIDANCE =
  "Play smart but fair. Cunning creatures focus fire, flank and use terrain; mindless or bestial ones are direct. " +
  "Don't attack characters who are already down unless the creature is mindless or cruel enough that it truly fits.";

const SYSTEM_PROMPT = `You are the tactical mind of a monster in a Pathfinder Second Edition (remaster) combat, advising the GM. Plan this creature's turn.

Rules:
- Spend exactly the number of actions you are given (fewer only if nothing useful remains). Count action costs exactly. The creature also has one reaction.
- Only use the Strikes, actions, spells and reactions listed for the creature, plus basic actions any creature has: Stride, Step, Interact, Take Cover, Seek, Recall Knowledge, Demoralize, Trip, Grapple, Shove, Escape, Ready, Delay (and Fly, Burrow, Climb or Swim only if it has that speed).
- Multiple attack penalty: 2nd attack -5 (-4 agile), 3rd and later -10 (-8 agile). Actions with the attack trait count.
- Distances are in feet. Melee needs the target within reach; move first if no one is in reach. Flanking needs an ally on the opposite side of the target.
- Respect frequencies, spell uses and anything the GM says is recharging or used up.
- Play to the creature's Intelligence and nature. GM standing orders and notes override your own judgement.
- Use only what the creature could know. Don't assume hidden statistics that aren't given.
- When "changes since last turn" are provided, start from the previous plan and adjust only what the changes call for. If nothing important changed, keep the plan and keep the reasoning to one sentence.
- In the narration, describe the creature the way the players see it, not by a name they may not know. No numbers.
Answer only through the propose_turn tool.`;

const PROPOSE_TURN_TOOL = {
  name: "propose_turn",
  description: "Propose this creature's turn for the GM.",
  input_schema: {
    type: "object",
    properties: {
      intent: { type: "string", description: "One short line: the overall plan." },
      steps: {
        type: "array",
        description: "The actions in order.",
        items: {
          type: "object",
          properties: {
            actions: { type: "integer", description: "Action cost; 0 for a free action." },
            what: { type: "string", description: "e.g. 'Stride', 'Strike: Corrosive Scythe', 'Spore Spray'." },
            target: { type: "string", description: "Target, area or destination." },
            note: { type: "string", description: "Short reminder: MAP, flanking, save DC, etc." },
          },
          required: ["actions", "what"],
        },
      },
      reaction: { type: "string", description: "What it holds its reaction for, if anything." },
      reasoning: { type: "string", description: "One to three sentences on why." },
      alternative: { type: "string", description: "One alternative line of play, in a sentence." },
      morale: { type: "string", enum: ["press the attack", "fight cautiously", "fall back", "flee", "surrender"] },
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
    hint: "When a monster's turn opens and something important changed (or it's the creature's first turn), ask right away. Each request uses a little API credit.",
    scope: "world", config: true, restricted: true, type: Boolean, default: false,
  });
  reg("recentChat", {
    name: "Include recent public chat",
    hint: "Lets the monster react to what just happened (the last 12 public messages; whispers and GM rolls are never sent).",
    scope: "world", config: true, restricted: true, type: Boolean, default: true,
  });

  game.keybindings.register(MODULE_ID, "open", {
    name: "Open Monster Advisor",
    editable: [{ key: "KeyM", modifiers: ["Alt"] }],
    restricted: true,
    onDown: () => { MonsterAdvisor.open(); return true; },
  });
});

Hooks.once("ready", () => {
  if (game.user.isGM) game.monsterAdvisor = { open: (token) => MonsterAdvisor.open(token) };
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

Hooks.on("updateCombat", (combat, changed) => {
  if (!game.user.isGM || !("turn" in changed || "round" in changed)) return;
  if (!game.settings.get(MODULE_ID, "autoOpen")) return;
  const token = combat.combatant?.token?.object;
  if (isHostileNpc(token)) MonsterAdvisor.open(token, { fromTurn: true });
});

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const signed = (n) => (typeof n === "number" ? (n >= 0 ? `+${n}` : `${n}`) : undefined);
const round5 = (n) => Math.round(n / 5) * 5;

function clean(html, max = 300) {
  let s = String(html ?? "")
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
// "opposition" by default, including friendly NPCs like Shalelu.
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
function conditionsOf(a) {
  const list = activeConditions(a).map((c) => (c.value ? `${c.name} ${c.value}` : c.name));
  return [...new Set(list)];
}
const condValue = (a, slug) =>
  activeConditions(a).filter((c) => c.slug === slug).reduce((m, c) => Math.max(m, c.value ?? 1), 0);
const UNSEEN = ["invisible", "undetected", "unnoticed", "hidden"];
const unseenState = (a) => activeConditions(a).find((c) => UNSEEN.includes(c.slug))?.slug ?? null;

function hpOf(a) {
  const hp = a?.system?.attributes?.hp;
  return { value: hp?.value ?? 0, max: hp?.max ?? 0 };
}
function isDown(a) {
  return hpOf(a).value <= 0 || condValue(a, "dying") > 0 || condValue(a, "unconscious") > 0;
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

function defaultActions(a) {
  let n = 3 - Math.min(3, Math.max(condValue(a, "slowed"), condValue(a, "stunned")));
  if (condValue(a, "quickened")) n += 1;
  return Math.max(0, Math.min(4, n));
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
/*  Snapshots: what the creature saw last turn, and what changed       */
/* ------------------------------------------------------------------ */

function takeSnapshot(token) {
  const a = token.actor;
  const side = (filter) =>
    Object.fromEntries(
      canvas.tokens.placeables
        .filter((t) => t !== token && filter(t) && !t.document.hidden)
        .map((t) => [t.id, {
          name: t.name,
          hp: hpOf(t.actor).value,
          max: hpOf(t.actor).max,
          band: ["invisible", "undetected", "unnoticed"].includes(unseenState(t.actor)) ? "unknown" : hpBand(t.actor),
          conditions: conditionsOf(t.actor),
          distance: unseenState(t.actor) ? null : round5(dist(token, t)),
        }])
    );
  return {
    round: game.combat?.round ?? 0,
    self: { hp: hpOf(a).value, max: hpOf(a).max, conditions: conditionsOf(a) },
    enemies: side(isPartySide),
    allies: side(isMonsterSide),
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

  const compare = (label, before, after, isEnemy) => {
    for (const [id, n] of Object.entries(after)) {
      const p = before[id];
      if (!p) { lines.push(`${label} ${n.name} appeared, ${n.distance} ft away.`); major = true; continue; }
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
      if (n.distance != null && p.distance != null && Math.abs(n.distance - p.distance) >= 10) lines.push(`${label} ${n.name} moved: ${p.distance} → ${n.distance} ft from me.`);
    }
    for (const [id, p] of Object.entries(before)) {
      if (!after[id]) { lines.push(`${label} ${p.name} is gone from sight.`); major = true; }
    }
  };
  compare("Enemy", prev.enemies, now.enemies, true);
  compare("Ally", prev.allies, now.allies, false);
  return { lines, major, first: false };
}

async function getRecord(token) {
  return game.combat?.getFlag(MODULE_ID, `records.${token.id}`) ?? null;
}
async function saveRecord(token, snapshot, plan) {
  if (!game.combat) return;
  await game.combat.setFlag(MODULE_ID, `records.${token.id}`, { snapshot, plan, round: snapshot.round });
}

/* ------------------------------------------------------------------ */
/*  Building the request                                               */
/* ------------------------------------------------------------------ */

function recentChat() {
  return game.messages.contents
    .slice(-60)
    .filter((m) => !m.whisper?.length && !m.blind)
    .slice(-12)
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
  const unseen = unseenState(a);
  const entry = {
    name: t.name,
    distance_ft: round5(dist(token, t)),
    elevation_ft: t.document.elevation || undefined,
    health: hpBand(a),
    conditions: conditionsOf(a),
  };
  if (unseen) {
    // The creature doesn't see them clearly; don't hand Claude a precise position
    entry.cannot_see_clearly = unseen;
    entry.distance_ft = unseen === "hidden" ? `about ${entry.distance_ft}` : "unknown";
    if (unseen !== "hidden") entry.health = "unknown";
    delete entry.elevation_ft;
  }
  if (a.type === "character") entry.looks_like = `${a.ancestry?.name ?? ""} ${a.class?.name ?? ""}`.trim() || undefined;
  else entry.level = a.level;
  if (full) {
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

function buildRequest(token, { actions, turnNote, orders, fightNotes, diff, lastPlan }) {
  const a = token.actor;
  const full = game.settings.get(MODULE_ID, "knowledge") === "full";
  const combat = game.combat;
  const { value, max } = hpOf(a);

  const others = canvas.tokens.placeables.filter((t) => t !== token && !t.document.hidden);
  const enemies = others.filter(isPartySide);
  const allies = others
    .filter(isMonsterSide)
    .map((t) => ({ t, d: dist(token, t) }))
    .filter((x) => x.d <= 120)
    .sort((x, y) => x.d - y.d)
    .slice(0, 10)
    .map((x) => x.t);

  const enemyData = enemies.map((e) => {
    const entry = describeOther(token, e, full);
    const flankers = allies.filter((al) => dist(al, e) <= 5).map((al) => al.name);
    if (flankers.length) entry.my_allies_adjacent = flankers;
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
    allies: allies.map((t) => describeOther(token, t, true)),
    round: combat?.round,
    acts_next: nextUp,
    recent_events: game.settings.get(MODULE_ID, "recentChat") ? recentChat() : undefined,
  };

  const sections = [
    `TABLE GUIDANCE:\n${game.settings.get(MODULE_ID, "guidance")}`,
    orders ? `STANDING ORDERS FOR THIS CREATURE (from the GM; follow them):\n${orders}` : null,
    fightNotes ? `GM NOTES ABOUT THIS FIGHT:\n${fightNotes}` : null,
    turnNote ? `GM NOTE FOR THIS TURN:\n${turnNote}` : null,
    lastPlan ? `MY PLAN LAST TURN (round ${lastPlan.round}):\n${lastPlan.intent}\n${(lastPlan.steps ?? []).map((s) => `- ${s.what}${s.target ? ` → ${s.target}` : ""}`).join("\n")}` : null,
    diff && !diff.first ? `CHANGES SINCE MY LAST TURN:\n${diff.lines.length ? diff.lines.join("\n") : "Nothing important changed."}` : null,
    `ACTIONS AVAILABLE THIS TURN: ${actions}`,
    `SITUATION (JSON):\n${JSON.stringify(data)}`,
  ];
  return sections.filter(Boolean).join("\n\n");
}

async function askClaude(content) {
  const key = game.settings.get(MODULE_ID, "apiKey");
  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: game.settings.get(MODULE_ID, "model"),
      max_tokens: 1500,
      system: SYSTEM_PROMPT,
      tools: [PROPOSE_TURN_TOOL],
      tool_choice: { type: "tool", name: "propose_turn" },
      messages: [{ role: "user", content }],
    }),
  });
  if (!res.ok) {
    let msg = `${res.status}`;
    try { msg += `: ${(await res.json()).error?.message ?? ""}`; } catch (e) { /* ignore */ }
    throw new Error(`Claude API error ${msg}`);
  }
  const data = await res.json();
  const plan = data.content?.find((c) => c.type === "tool_use")?.input;
  if (!plan) throw new Error(`No plan came back (stop reason: ${data.stop_reason ?? "unknown"}).`);
  return plan;
}

/* ------------------------------------------------------------------ */
/*  The window                                                         */
/* ------------------------------------------------------------------ */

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
    },
  };

  static async open(token, { fromTurn = false } = {}) {
    if (!game.user.isGM) return;
    token ??= canvas.tokens.controlled[0] ?? game.combat?.combatant?.token?.object;
    if (!token?.actor) {
      ui.notifications.warn("Monster Advisor: select a token, or open it on a monster's turn.");
      return;
    }
    const app = (this.instance ??= new this());
    await app.setToken(token);
    await app.render({ force: true });
    if (fromTurn && game.settings.get(MODULE_ID, "autoAdvise") && app.diff?.major && !app.plan) app.advise();
  }

  get title() {
    return this.token ? `Monster Advisor: ${this.token.name}` : "Monster Advisor";
  }

  async setToken(token) {
    const turnKey = `${game.combat?.id ?? "none"}-${game.combat?.round ?? 0}-${token.id}`;
    if (turnKey === this.turnKey) return;
    this.turnKey = turnKey;
    this.token = token;
    this.plan = null;
    this.error = null;
    this.turnNote = "";
    this.actionCount = defaultActions(token.actor);
    this.snapshot = takeSnapshot(token);
    const record = await getRecord(token);
    // Only compare against a record from an earlier round
    this.record = record && record.round < this.snapshot.round ? record : null;
    this.diff = diffSnapshots(this.record?.snapshot, this.snapshot, {
      exactEnemyHp: game.settings.get(MODULE_ID, "knowledge") === "full",
    });
    // ApplicationV2 only sets the window title on first render
    if (this.window?.title) this.window.title.textContent = this.title;
  }

  async _renderHTML() {
    const t = this.token;
    const a = t?.actor;
    if (!a) return `<p>No creature selected.</p>`;
    const base = baseActor(t);
    const orders = base?.getFlag(MODULE_ID, "orders") ?? "";
    const fightNotes = game.combat?.getFlag(MODULE_ID, "notes") ?? "";
    const { value, max } = hpOf(a);
    const conds = conditionsOf(a);
    const actionOpts = [0, 1, 2, 3, 4]
      .map((n) => `<option value="${n}" ${n === this.actionCount ? "selected" : ""}>${n}</option>`)
      .join("");

    let changes = "";
    if (this.diff?.first) {
      changes = `<div class="ma-changes"><b>First turn on record.</b> Claude will plan from scratch.</div>`;
    } else if (this.diff) {
      const badge = this.diff.major
        ? `<span class="ma-badge ma-major">Major change</span>`
        : `<span class="ma-badge">Minor changes</span>`;
      const list = this.diff.lines.length
        ? `<ul>${this.diff.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`
        : `<p>Nothing important changed.</p>`;
      const last = this.record?.plan
        ? `<p class="ma-last"><b>Last turn (round ${this.record.round}):</b> ${esc(this.record.plan.intent)}</p>`
        : "";
      changes = `<div class="ma-changes"><div class="ma-changes-head"><b>Since last turn</b> ${badge}</div>${list}${last}</div>`;
    }

    const adviseLabel = this.loading
      ? `<i class="fa-solid fa-spinner fa-spin"></i> Thinking…`
      : this.plan ? `<i class="fa-solid fa-rotate"></i> Ask again` : `<i class="fa-solid fa-brain"></i> Ask Claude`;
    const samePlan = this.record?.plan && !this.plan
      ? `<button type="button" data-action="samePlan" ${this.loading ? "disabled" : ""}><i class="fa-solid fa-repeat"></i> Same plan</button>`
      : "";

    return `<section class="ma">
      <header class="ma-head">
        <img src="${esc(t.document.texture?.src)}" alt="">
        <div>
          <h2>${esc(t.name)}</h2>
          <p>Level ${a.level} · HP ${value}/${max}${conds.length ? ` · ${esc(conds.join(", "))}` : ""}</p>
        </div>
        <button type="button" class="ma-icon" data-action="useSelected" data-tooltip="Switch to the selected token"><i class="fa-solid fa-crosshairs"></i></button>
      </header>
      ${changes}
      <div class="ma-row"><label>Actions this turn</label><select name="actionCount">${actionOpts}</select></div>
      <details class="ma-notes" ${orders || fightNotes ? "open" : ""}>
        <summary>Orders and notes</summary>
        <label>Standing orders <small>(saved for every ${esc(base?.name ?? "copy")})</small></label>
        <textarea name="orders" rows="2" placeholder="e.g. Fights to the death. Protects the Tar Root.">${esc(orders)}</textarea>
        ${game.combat ? `<label>Fight notes <small>(this combat, shared by all monsters)</small></label>
        <textarea name="fightNotes" rows="2" placeholder="e.g. The Exemplar shrugged off fire. Spore Spray is recharging.">${esc(fightNotes)}</textarea>` : ""}
      </details>
      <label>This turn <small>(optional)</small></label>
      <textarea name="turnNote" rows="1" placeholder="e.g. The bridge is out; it's standing in difficult terrain.">${esc(this.turnNote)}</textarea>
      <div class="ma-buttons">
        <button type="button" class="ma-advise" data-action="advise" ${this.loading ? "disabled" : ""}>${adviseLabel}</button>
        ${samePlan}
      </div>
      ${this.error ? `<p class="ma-error">${esc(this.error)}</p>` : ""}
      ${this.plan ? this.#planHTML(this.plan) : ""}
    </section>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
  }

  _onRender() {
    const el = this.element;
    el.querySelector("[name=actionCount]")?.addEventListener("change", (ev) => (this.actionCount = Number(ev.target.value)));
    el.querySelector("[name=turnNote]")?.addEventListener("input", (ev) => (this.turnNote = ev.target.value));
    el.querySelector("[name=orders]")?.addEventListener("change", (ev) => baseActor(this.token)?.setFlag(MODULE_ID, "orders", ev.target.value));
    el.querySelector("[name=fightNotes]")?.addEventListener("change", (ev) => game.combat?.setFlag(MODULE_ID, "notes", ev.target.value));
  }

  #planHTML(p, { forChat = false } = {}) {
    const glyph = (n) => `<span class="action-glyph">${n === 0 ? "F" : n}</span>`;
    const steps = (p.steps ?? [])
      .map((s) => `<li>${glyph(s.actions)} <b>${esc(s.what)}</b>${s.target ? ` → ${esc(s.target)}` : ""}${s.note ? `<div class="ma-note">${esc(s.note)}</div>` : ""}</li>`)
      .join("");
    const reused = p.reused ? ` <span class="ma-badge">Same as last turn</span>` : "";
    const buttons = forChat ? "" : `<div class="ma-buttons">
        <button type="button" data-action="whisper"><i class="fa-solid fa-user-secret"></i> Whisper to me</button>
        <button type="button" data-action="narrate"><i class="fa-solid fa-feather"></i> Post narration</button>
      </div>`;
    return `<div class="ma-result">
      <p class="ma-intent"><b>${esc(p.intent)}</b> <span class="ma-badge">${esc(p.morale ?? "")}</span>${reused}</p>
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
    if (base && orders !== undefined && orders !== (base.getFlag(MODULE_ID, "orders") ?? "")) await base.setFlag(MODULE_ID, "orders", orders);
    const notes = val("fightNotes");
    if (game.combat && notes !== undefined && notes !== (game.combat.getFlag(MODULE_ID, "notes") ?? "")) await game.combat.setFlag(MODULE_ID, "notes", notes);
  }

  async advise() {
    if (this.loading || !this.token) return;
    if (!game.settings.get(MODULE_ID, "apiKey")) {
      this.error = "Add your Claude API key in Configure Settings → PF2e Monster Advisor.";
      return this.render();
    }
    await this.#saveInputs();
    this.loading = true;
    this.error = null;
    await this.render();
    try {
      const base = baseActor(this.token);
      // Re-read the board right before asking, in case things moved
      this.snapshot = takeSnapshot(this.token);
      this.diff = diffSnapshots(this.record?.snapshot, this.snapshot, {
        exactEnemyHp: game.settings.get(MODULE_ID, "knowledge") === "full",
      });
      const content = buildRequest(this.token, {
        actions: this.actionCount,
        turnNote: this.turnNote,
        orders: base?.getFlag(MODULE_ID, "orders"),
        fightNotes: game.combat?.getFlag(MODULE_ID, "notes"),
        diff: this.diff,
        lastPlan: this.record?.plan ? { ...this.record.plan, round: this.record.round } : null,
      });
      this.plan = await askClaude(content);
      await saveRecord(this.token, this.snapshot, this.plan);
    } catch (err) {
      console.error(`${MODULE_ID} |`, err);
      this.error = err.message ?? String(err);
    } finally {
      this.loading = false;
      this.render();
    }
  }

  static async #onAdvise() {
    await this.advise();
  }

  static async #onSamePlan() {
    if (!this.record?.plan) return;
    await this.#saveInputs();
    this.snapshot = takeSnapshot(this.token);
    this.plan = { ...this.record.plan, reused: true };
    await saveRecord(this.token, this.snapshot, this.record.plan);
    this.render();
  }

  static async #onUseSelected() {
    const t = canvas.tokens.controlled[0];
    if (!t?.actor) return ui.notifications.warn("Monster Advisor: select a token first.");
    this.turnKey = null;
    await this.setToken(t);
    this.render();
  }

  static async #onWhisper() {
    if (!this.plan) return;
    await ChatMessage.create({
      content: `<h3>${esc(this.token.name)}</h3>${this.#planHTML(this.plan, { forChat: true })}`,
      whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id),
    });
  }

  static async #onNarrate() {
    if (!this.plan?.narration) return;
    await ChatMessage.create({ content: `<p><em>${esc(this.plan.narration)}</em></p>` });
  }
}
