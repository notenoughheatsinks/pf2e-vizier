// Run with: node tests/reactions.test.mjs
// Reaction checks: trigger detection, champion's-aura positioning (Retributive Strike),
// the stop-and-continue flow, chat prompts, GM corrections, and mob turns.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
const ADVISOR = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "advisor.js");

globalThis.Hooks = { once(){}, on(){} };
globalThis.CONST = { TOKEN_DISPOSITIONS: { HOSTILE:-1, FRIENDLY:1 }, TOKEN_DISPLAY_MODES: { NONE:0, CONTROL:10, OWNER_HOVER:20, HOVER:30, OWNER:40, ALWAYS:50 } };
globalThis.MouseEvent = class { constructor(t, i){ Object.assign(this, i); } };
globalThis.ui = { notifications: { info(){}, warn(){} } };
globalThis.foundry = { applications: { api: { ApplicationV2: class {} } }, utils: { deepClone: (o)=>JSON.parse(JSON.stringify(o)) } };
const store = {}; const chat = []; const log = [];
let userTarget = null;
globalThis.ChatMessage = { create: async (d)=>chat.push(d) };
globalThis.game = { user:{ isGM:true, id:"gm", name:"GM", settings:{}, targets:{ first:()=>userTarget, *[Symbol.iterator](){ if (userTarget) yield userTarget; } } },
  world:{ id:"w" }, combat:null, messages:{ size:0 }, modules:{ get:()=>null },
  settings:{ get:(m,k)=> k==="store" ? store.v : undefined, set: async (m,k,v)=>{ store.v = JSON.parse(JSON.stringify(v)); } },
  actors:{ filter:(fn)=>[champ.actor, kyra.actor, rogue.actor].filter(fn), get:()=>null } };

const react = (id, name, trigger) => ({ id, uuid:`Item.${id}`, name, _stats:{ modifiedTime:1 },
  system:{ actionType:{ value:"reaction" }, description:{ value:`<p><strong>Trigger</strong> ${trigger}</p><hr><p>Effect text.</p>` } } });
const SHIELD_BLOCK = "While you have your shield raised, you would take physical damage (bludgeoning, piercing, or slashing) from an attack.";
const NIMBLE_DODGE = "A creature targets you with an attack and you can see the attacker.";
const REACTIVE_STRIKE = "A creature within your reach uses a manipulate action or a move action, makes a ranged attack, or leaves a square during a move action it's using.";
const RETRIBUTIVE = "An enemy damages your ally, and both are in your champion's aura.";

const pcActor = (id, name, items, { aura = null, reach = 5 } = {}) => ({ id, name, type:"character", alliance:"party", hasPlayerOwner:true,
  system:{ attributes:{ hp:{ value:100, max:100 } } }, conditions:{ active:[] }, itemTypes:{ condition:[], effect:[] },
  items, getReach(){ return reach; }, auras: new Map(aura ? [["champions-aura", { radius: aura }]] : []) });
const tok = (id, name, actor, disp, x) => ({ id, name, actor, center:{ x, y:0 }, document:{ disposition:disp, hidden:false, elevation:0, actorId:id, displayName:0, texture:{src:""} },
  distanceTo(o){ return Math.round(Math.abs(this.center.x - o.center.x) / 5) * 5; } });
const strike = { type:"strike", slug:"claw", label:"Claw", item:{ isRanged:false },
  variants:[0,1,2].map(i => ({ roll: async (o)=>{ log.push(["strike", i, o.target.name]); return { degreeOfSuccess: 1 }; } })) };
const gActor = { id:"g", name:"Demon", type:"npc", alliance:"opposition", system:{ attributes:{ hp:{ value:200, max:200 } }, actions:[strike] },
  getReach(){ return 10; }, conditions:{ active:[] }, itemTypes:{ condition:[] },
  items:{ get:(id)=> id === "drink" ? { id:"drink", uuid:"Item.drink", name:"Drink Potion", system:{ traits:{ value:["manipulate"] }, frequency:null, selfEffect:null } } : null } };
const champ = tok("c", "Seelah", pcActor("c", "Seelah", [react("rs", "Retributive Strike", RETRIBUTIVE), react("sb", "Shield Block", SHIELD_BLOCK)], { aura: 15 }), 1, 0);
const kyra = tok("k", "Kyra", pcActor("k", "Kyra", [react("nd", "Nimble Dodge", NIMBLE_DODGE)]), 1, 10);
const rogue = tok("r", "Merisiel", pcActor("r", "Merisiel", [react("re", "Reactive Strike", REACTIVE_STRIKE)]), 1, 200);
const demon = tok("g", "Demon", gActor, -1, 20);
globalThis.canvas = { scene:{ id:"s" }, tokens:{ placeables:[champ, kyra, rogue, demon], controlled:[], get:(id)=>[champ,kyra,rogue,demon].find(t=>t.id===id),
  setTargets(ids){ userTarget = ids.length ? this.get(ids[0]) : null; } }, grid:{ measurePath:()=>({ distance:0 }) } };

const src = readFileSync(ADVISOR, "utf8") + "\nexport { detectReaction, triggerText, reactionsOf, reactionWatchers, describeAct, TurnRunner, Store, reactionsPanel, IgnoredCharactersConfig };";
const TMP = join(tmpdir(), "advisor_reactions_test.mjs"); writeFileSync(TMP, src);
const m = await import(pathToFileURL(TMP).href);
let ok = true; const check = (label, cond) => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); ok &&= !!cond; };
const names = (hits) => hits.map(h => `${h.token.name}: ${h.names.join(", ")}`).join(" | ");

console.log("== Trigger detection (real PF2e wording) ==");
check("Shield Block → takes damage", JSON.stringify(m.detectReaction(SHIELD_BLOCK).cats) === '["damaged"]');
check("Nimble Dodge → attacked", JSON.stringify(m.detectReaction(NIMBLE_DODGE).cats) === '["attacked"]');
const rsd = m.detectReaction(REACTIVE_STRIKE);
check("Reactive Strike → manipulate/move + ranged", rsd.cats.includes("provoke") && rsd.cats.includes("ranged"));
const rt = m.detectReaction(RETRIBUTIVE);
check("Retributive Strike → ally, champion's aura, both inside", rt.cats.includes("ally") && rt.aura && rt.both);
check("trigger is read from the description's Trigger line", m.triggerText(react("x","X",NIMBLE_DODGE)) === NIMBLE_DODGE);

console.log("== Retributive Strike positioning ==");
const strikeKyra = m.describeAct({ kind:"strike" }, strike.item, kyra);
demon.center.x = 20; // champion at 0, Kyra at 10, demon 20 ft from champion: outside a 15 ft aura
let hits = m.reactionWatchers(demon, strikeKyra);
check("demon outside the aura: no Retributive Strike", !names(hits).includes("Retributive"));
check("Kyra herself can Nimble Dodge", names(hits).includes("Kyra: Nimble Dodge"));
demon.center.x = 15;
hits = m.reactionWatchers(demon, strikeKyra);
check("ally and demon both inside the aura: Retributive Strike", names(hits).includes("Retributive Strike"));
check("demon 15 ft away, champion reach 5: flagged as no Strike", names(hits).includes("out of reach: no Strike"));
demon.center.x = 5;
check("demon within reach: flagged as can also Strike", names(m.reactionWatchers(demon, strikeKyra)).includes("can also Strike"));
kyra.center.x = 20; demon.center.x = 10;
check("ally outside the aura: no Retributive Strike", !names(m.reactionWatchers(demon, strikeKyra)).includes("Retributive"));
kyra.center.x = 25; demon.center.x = 25; champ.actor.auras = new Map([["champions-aura", { radius: 30 }]]);
check("Expand Aura (30 ft) is read from the sheet", names(m.reactionWatchers(demon, strikeKyra)).includes("Retributive"));
champ.actor.auras = new Map();
check("aura switched off: no Retributive Strike", !names(m.reactionWatchers(demon, strikeKyra)).includes("Retributive"));
champ.actor.auras = new Map([["champions-aura", { radius: 15 }]]); kyra.center.x = 10; demon.center.x = 15;

console.log("== Shield Block needs a raised shield ==");
const strikeChamp = m.describeAct({ kind:"strike" }, strike.item, champ);
demon.center.x = 5;
check("shield down: no Shield Block", !names(m.reactionWatchers(demon, strikeChamp)).includes("Shield Block"));
champ.actor.attributes = { shield: { raised: true } };
check("shield raised: Shield Block", names(m.reactionWatchers(demon, strikeChamp)).includes("Shield Block"));
champ.actor.attributes = undefined; demon.center.x = 15;

console.log("== What doesn't trigger ==");
const demoralize = m.describeAct({ kind:"basic", ref:"demoralize" }, null, kyra);
check("Demoralize isn't an attack: no Nimble Dodge, no Retributive Strike", m.reactionWatchers(demon, demoralize).length === 0);
const drink = m.describeAct({ kind:"ability" }, { system:{ traits:{ value:["manipulate"] }, description:{ value:"" } } }, null);
check("manipulate action far from the rogue: no Reactive Strike", !names(m.reactionWatchers(demon, drink)).includes("Reactive"));
rogue.center.x = 20;
check("manipulate action within the rogue's reach: Reactive Strike", names(m.reactionWatchers(demon, drink)).includes("Merisiel: Reactive Strike"));
rogue.center.x = 200;

console.log("== Stop, announce, continue ==");
const plan = { refs:{ S1:"claw", E1:"k" }, steps:[{ kind:"strike", ref:"S1", target_id:"E1", what:"Strike: Claw", actions:1 }] };
const run = new m.TurnRunner(demon, plan, { reactionChecks:true, announceReactions:true });
await run.run();
check("stops before the Strike, nothing rolled", run.state === "waiting" && run.current.waitFor === "reaction" && log.length === 0);
check("the stop names who can react", run.current.result.includes("Seelah: Retributive Strike") && run.current.result.includes("Kyra: Nimble Dodge"));
check("one public chat prompt", chat.length === 1 && !chat[0].whisper && chat[0].content.includes("Reaction check"));
check("monster name hidden when its nameplate isn't visible to players", chat[0].content.includes("An enemy") && !chat[0].content.includes("Demon"));
await run.continue();
check("Continue performs the Strike without stopping again", run.state === "done" && log.length === 1 && chat.length === 1);
demon.document.displayName = 50; chat.length = 0;
const run2 = new m.TurnRunner(demon, plan, { reactionChecks:true, announceReactions:true });
await run2.run();
check("nameplate always shown: chat uses the monster's name", chat[0]?.content.includes("Demon"));
check("checks off: no stop", (await (async () => { const r = new m.TurnRunner(demon, plan, {}); await r.run(); return r.state; })()) === "done");

console.log("== GM corrections ==");
await m.Store.setReactionOverrides("k", { nd: { cats: [], range: null } });
await m.Store.setReactionOverrides("c", { rs: { cats: [], range: null }, sb: { cats: [], range: null } });
const run3 = new m.TurnRunner(demon, plan, { reactionChecks:true });
log.length = 0; await run3.run();
check("reactions the GM unticked are ignored", run3.state === "done" && log.length === 1);
check("corrections are remembered (stored privately)", m.reactionsOf(kyra.actor)[0].edited === true);
await m.Store.setReactionOverrides("k", null); await m.Store.setReactionOverrides("c", null);
check("reset restores detection", m.reactionsOf(kyra.actor)[0].cats.includes("attacked"));

console.log("== Mob turns ask in a dialog ==");
let asked = 0; log.length = 0;
const run4 = new m.TurnRunner(demon, plan, { reactionChecks:true, auto:{ pickTarget:()=>null, confirmReaction: async ()=>{ asked++; return false; } } });
await run4.run();
check("unattended run asks the GM and can skip the action", asked === 1 && run4.steps[0].status === "skipped" && log.length === 0);
const run5 = new m.TurnRunner(demon, plan, { reactionChecks:true, auto:{ pickTarget:()=>null, confirmReaction: async ()=>true } });
await run5.run();
check("…or go ahead", run5.state === "done" && log.length === 1);

console.log("== Party Reactions panel layout ==");
let panelOpts = null; let answer = "cancel";
foundry.applications.api.DialogV2 = { wait: async (o) => { panelOpts = o; return answer; } };
// A level-14 sheet: lots of reactions
kyra.actor.items = Array.from({ length: 12 }, (_, i) => react(`x${i}`, `Reaction ${i}`, NIMBLE_DODGE));
await m.reactionsPanel();
check("the list sits in its own scroll area (buttons stay visible)", panelOpts.content.includes('class="ma-scroll"') && panelOpts.position.height === "auto");
check("one folded section per character, closed by default", (panelOpts.content.match(/<details class="ma-pc">/g) ?? []).length === 3 && !panelOpts.content.includes("<details class=\"ma-pc\" open"));
check("each section's header shows its reaction count", panelOpts.content.includes("12 reactions"));
answer = Object.fromEntries(kyra.actor.items.map((r) => [`k|${r.id}|attacked`, true]));
answer[`k|x0|attacked`] = false;
await m.reactionsPanel();
check("saving still works with sections folded (only the change is stored)", JSON.stringify(Object.keys(m.Store.reactionOverrides("k"))) === '["x0"]');
await m.Store.setReactionOverrides("k", null);

console.log("== Ignoring characters (from module settings) ==");
const formFrom = (html) => {
  const out = {};
  for (const [, name] of html.matchAll(/<input type="checkbox" name="([^"]+)" checked/g)) out[name] = true;
  for (const [, name, value] of html.matchAll(/<input type="number" name="([^"]+)" value="([^"]*)"/g)) out[name] = value;
  return out;
};
const settingsPage = new m.IgnoredCharactersConfig();
let page = await settingsPage._renderHTML();
check("settings page lists every player character with a box", ["c", "k", "r"].every((id) => page.includes(`name="${id}"`)));
await m.Store.setReactionOverrides("r", { re: { cats: ["provoke"], range: 10 } }); // a correction we expect to survive
const submit = m.IgnoredCharactersConfig.DEFAULT_OPTIONS.form.handler;
await submit.call(settingsPage, null, null, { object: { c: false, k: false, r: true } });
check("ticking a character in settings saves it", JSON.stringify(m.Store.ignoredPCs()) === '["r"]');
page = await settingsPage._renderHTML();
check("the settings page shows it ticked next time", page.includes('name="r" checked'));
answer = "cancel";
await m.reactionsPanel();
check("Party Reactions leaves the ignored character out entirely", !panelOpts.content.includes("Merisiel") && (panelOpts.content.match(/<details class="ma-pc">/g) ?? []).length === 2);
check("…with no ignore boxes or extra groups, just a note at the top", !panelOpts.content.includes("ignore|") && !panelOpts.content.includes("Ignored characters</b>") && panelOpts.content.includes("1 ignored character is hidden"));
rogue.center.x = 20;
const drinkAct = m.describeAct({ kind:"ability" }, { system:{ traits:{ value:["manipulate"] }, description:{ value:"" } } }, null);
check("an ignored character is never checked, even with its token in reach", !names(m.reactionWatchers(demon, drinkAct)).includes("Merisiel"));
answer = formFrom(panelOpts.content);
await m.reactionsPanel(); // saving Party Reactions while Merisiel is hidden
check("saving Party Reactions doesn't touch an ignored character's corrections", m.Store.reactionOverrides("r").re?.range === 10);
await submit.call(settingsPage, null, null, { object: { c: false, k: false, r: false } });
check("unticking in settings brings them back, corrections intact", m.Store.ignoredPCs().length === 0 && names(m.reactionWatchers(demon, drinkAct)).includes("Merisiel") && m.Store.reactionOverrides("r").re?.range === 10);
answer = "cancel";
await m.reactionsPanel();
check("with nothing ignored, no note", !panelOpts.content.includes("hidden ("));
await m.Store.setReactionOverrides("r", null); rogue.center.x = 200;

console.log(ok ? "\nALL PASS" : "\nSOME FAILED");
if (!ok) process.exitCode = 1;
