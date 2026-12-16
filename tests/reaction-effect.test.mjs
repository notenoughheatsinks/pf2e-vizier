// Run with: node tests/reaction-effect.test.mjs
// The Reaction Used effect: added when a character declares a reaction (by prompt, chat card
// or the GM's macro), removed at the start of their next turn and when the encounter ends.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ADVISOR = join(ROOT, "scripts", "advisor.js");

const hooks = {};
globalThis.Hooks = { once(n, f){ (hooks[n] ??= []).push(f); }, on(n, f){ (hooks[n] ??= []).push(f); } };
const fire = async (n, ...args) => { for (const f of hooks[n] ?? []) await f(...args); };
globalThis.CONST = { TOKEN_DISPOSITIONS: { HOSTILE:-1, FRIENDLY:1 }, TOKEN_DISPLAY_MODES: { HOVER:30, ALWAYS:50 } };
const notes = [];
globalThis.ui = { notifications: { info: (m)=>notes.push(m), warn: (m)=>notes.push(m) } };
globalThis.foundry = { applications: { api: { ApplicationV2: class {}, DialogV2: class {} } },
  utils: { deepClone: (o)=>JSON.parse(JSON.stringify(o)), randomID: () => Math.random().toString(36).slice(2, 12) } };

// --- actors with a real-ish embedded item collection
let nextId = 1;
const creates = [];
function makeActor(id, name, type, items = []) {
  const actor = { id, uuid:`Actor.${id}`, name, type, items: [...items],
    get itemTypes() { return { effect: this.items.filter(i => i.type === "effect") }; },
    async createEmbeddedDocuments(kind, docs) {
      await new Promise(r => setTimeout(r, 2)); // like a real database round trip
      const made = docs.map(d => ({ ...d, id:`e${nextId++}`, slug: d.system?.slug ?? null, actor }));
      creates.push(...made.map(d => [name, d.name]));
      this.items.push(...made);
      return made;
    },
    async deleteEmbeddedDocuments(kind, ids) {
      const gone = this.items.filter(i => ids.includes(i.id));
      if (!gone.length) throw new Error("does not exist");
      this.items = this.items.filter(i => !ids.includes(i.id));
      for (const g of gone) await fire("deleteItem", g);
      return gone;
    } };
  return actor;
}
const shieldBlock = { id:"sb", type:"action", name:"Shield Block", system:{ actionType:{ value:"reaction" } } };
const kyra = makeActor("k", "Kyra", "character", [shieldBlock]);
shieldBlock.actor = kyra;
const seelah = makeActor("s", "Seelah", "character");
const demon = makeActor("g", "Demon", "npc");
const strideCard = { id:"st", type:"action", name:"Sudden Charge", system:{ actionType:{ value:"action" } }, actor: kyra };
const demonReaction = { id:"dr", type:"action", name:"Reactive Strike", system:{ actionType:{ value:"reaction" } }, actor: demon };

const settings = { reactionEffect: true, markReactionCards: true, autoOpen: false };
const users = { gm: { id:"gm", isGM:true }, gm2: { id:"gm2", isGM:true }, pk: { id:"pk", isGM:false } };
const combatants = [kyra, seelah, demon].map(a => ({ actor: a, actorId: a.id }));
globalThis.game = { user: users.gm, world:{ id:"w" }, messages:{ size:0 }, modules:{ get:()=>null },
  users: { activeGM: users.gm, filter: () => [] },
  socket: { emit(){} },
  combat: { started: true, combatants },
  settings: { get: (mod, k) => k === "store" ? {} : settings[k], set: async () => {} },
  actors: { get: (id) => [kyra, seelah, demon].find(a => a.id === id) ?? null } };
globalThis.canvas = { tokens: { controlled: [], get: () => null } };

const src = readFileSync(ADVISOR, "utf8")
  + "\nexport { ReactionPrompts, reactionUsed, reactionSpent, reactionEffectData, toggleReactionUsed };";
const TMP = join(tmpdir(), "advisor_reaction_effect_test.mjs"); writeFileSync(TMP, src);
const m = await import(pathToFileURL(TMP).href);
let ok = true; const check = (label, cond) => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); ok &&= !!cond; };
const tick = () => new Promise(r => setTimeout(r, 10));
const effects = (a) => a.itemTypes.effect.filter(e => e.slug === "vizier-reaction-used");
const reset = () => { for (const a of [kyra, seelah, demon]) a.items = a.items.filter(i => i.type !== "effect"); m.reactionUsed.clear(); creates.length = 0; };
const declare = (actorId, declared) => {
  const prompt = { id:`p${nextId++}`, asks:[{ actorId, actorName: actorId, users:["pk"] }], answers:new Map(), allAsked:true };
  m.ReactionPrompts.open.set(prompt.id, prompt);
  m.ReactionPrompts.receive({ id: prompt.id, actorId, declared });
};
const card = (item, actor = item.actor) => fire("createChatMessage", { item, actor });
const turnOf = (actor) => fire("updateCombat", { combatant: { actor, actorId: actor.id, token:{ object:null } }, previous:null, round:2, turn:0 }, { turn: 0 });

console.log("== Declaring a reaction adds the effect ==");
declare("k", "Shield Block"); await tick();
check("Kyra gets one Reaction Used effect", effects(kyra).length === 1);
const fx = effects(kyra)[0];
check("…named Reaction Used, with the reaction icon, shown on the token",
  fx?.name === "Reaction Used" && fx.img.endsWith("/Reaction.webp") && fx.system.tokenIcon.show === true);
check("…with no PF2e timer (Vizier removes it itself)", fx?.system.duration.unit === "unlimited");
check("Vizier counts her reaction as spent", m.reactionSpent(kyra));
check("passing adds nothing", (declare("s", null), effects(seelah).length === 0 && !m.reactionSpent(seelah)));

console.log("== The declaration and its chat card arrive together: one effect ==");
reset();
declare("k", "Shield Block"); card(shieldBlock); await tick();
check("only one effect is added", effects(kyra).length === 1 && creates.length === 1);
card(shieldBlock); await tick();
check("a second card later adds no second effect", effects(kyra).length === 1);

console.log("== Reaction cards posted in chat ==");
reset();
await card(shieldBlock); await tick();
check("a PC's reaction card in a running encounter marks them", effects(kyra).length === 1);
reset();
await card(strideCard); await tick();
check("an action that isn't a reaction doesn't", effects(kyra).length === 0 && !m.reactionSpent(kyra));
await card(demonReaction); await tick();
check("a monster's reaction card doesn't (characters only)", effects(demon).length === 0);
game.combat.started = false;
await card(shieldBlock); await tick();
check("no encounter running: nothing marked", effects(kyra).length === 0);
game.combat.started = true; settings.markReactionCards = false;
await card(shieldBlock); await tick();
check("setting off: cards don't count", effects(kyra).length === 0);
settings.markReactionCards = true;
const outsider = makeActor("o", "Not In This Fight", "character");
await card({ ...shieldBlock, actor: outsider }); await tick();
check("a character who isn't in the encounter isn't marked", effects(outsider).length === 0);

console.log("== Settings and multiple GMs ==");
reset(); settings.reactionEffect = false;
declare("k", "Shield Block"); await tick();
check("effect setting off: no effect, but Vizier still skips her", effects(kyra).length === 0 && m.reactionSpent(kyra));
settings.reactionEffect = true; reset();
game.users.activeGM = users.gm2;
declare("k", "Shield Block"); await tick();
check("another GM is the active GM: this GM doesn't add a duplicate", effects(kyra).length === 0);
game.users.activeGM = users.gm;

console.log("== The effect comes off at the start of their next turn ==");
reset();
declare("k", "Shield Block"); declare("s", "Retributive Strike"); await tick();
await turnOf(demon);
check("the demon's turn starting leaves both effects on", effects(kyra).length === 1 && effects(seelah).length === 1);
await turnOf(kyra);
check("Kyra's turn starting removes hers", effects(kyra).length === 0 && !m.reactionSpent(kyra));
check("…and leaves Seelah's", effects(seelah).length === 1 && m.reactionSpent(seelah));

console.log("== Added or removed by hand ==");
reset();
kyra.items.push({ ...m.reactionEffectData(), id:"dragged", slug:"vizier-reaction-used", actor: kyra });
check("an effect dragged from the compendium counts as spent", m.reactionSpent(kyra));
await turnOf(kyra);
check("…and Vizier removes it at the start of her turn too", effects(kyra).length === 0);
declare("s", "Retributive Strike"); await tick();
await seelah.deleteEmbeddedDocuments("Item", [effects(seelah)[0].id]);
check("deleting the effect by hand gives the reaction back", !m.reactionSpent(seelah));

console.log("== GM macro: Toggle Reaction Used ==");
reset(); settings.reactionEffect = false;
await m.toggleReactionUsed([{ name:"Kyra", actor: kyra }, { name:"Demon", actor: demon }]);
check("marks the selected tokens, monsters too, even with the setting off", effects(kyra).length === 1 && effects(demon).length === 1);
await m.toggleReactionUsed([{ name:"Kyra", actor: kyra }]);
check("toggling again gives it back", effects(kyra).length === 0 && !m.reactionSpent(kyra));
settings.reactionEffect = true;
notes.length = 0;
await m.toggleReactionUsed([]);
check("nothing selected: a warning", notes.some(n => n.includes("select")));

console.log("== The encounter ends ==");
reset();
declare("k", "Shield Block"); declare("s", "Retributive Strike"); await tick();
await fire("deleteCombat", { combatants });
check("every Reaction Used effect is removed", effects(kyra).length === 0 && effects(seelah).length === 0);
check("…and every reaction is available", !m.reactionSpent(kyra) && !m.reactionSpent(seelah));

console.log("== The compendium copy matches ==");
const packDir = join(ROOT, "packs-src", "vizier-effects");
const packed = readdirSync(packDir).map(f => JSON.parse(readFileSync(join(packDir, f), "utf8")));
const inCode = m.reactionEffectData();
const pf = packed.find(e => e.system?.slug === "vizier-reaction-used");
check("the Vizier Effects compendium has Reaction Used", !!pf && pf._key === `!items!${pf._id}`);
check("…with the same name, icon, slug, duration and description as the code adds",
  pf.name === inCode.name && pf.img === inCode.img && pf.type === inCode.type
  && JSON.stringify(pf.system.duration) === JSON.stringify(inCode.system.duration)
  && pf.system.description.value === inCode.system.description.value);
const manifest = JSON.parse(readFileSync(join(ROOT, "module.json"), "utf8"));
check("module.json lists every pack, each with a source folder",
  manifest.packs.length === readdirSync(join(ROOT, "packs-src")).length
  && manifest.packs.every(p => existsSync(join(ROOT, "packs-src", p.name))));
check("the effects pack is an Item pack for PF2e that players can open",
  manifest.packs.some(p => p.name === "vizier-effects" && p.type === "Item" && p.system === "pf2e" && p.ownership.PLAYER === "OBSERVER"));

console.log(ok ? "\nALL PASS" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
