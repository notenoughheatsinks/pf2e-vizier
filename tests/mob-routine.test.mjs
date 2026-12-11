// Run with: node tests/mob-routine.test.mjs
// Loads scripts/advisor.js with mocked Foundry/PF2e globals and checks Mob Routine.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
const ADVISOR = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "advisor.js");

globalThis.Hooks = { once(){}, on(){} };
globalThis.CONST = { TOKEN_DISPOSITIONS: { SECRET:-2, HOSTILE:-1, NEUTRAL:0, FRIENDLY:1 } };
globalThis.MouseEvent = class { constructor(type, init){ Object.assign(this, init); } };
const warnings = [];
globalThis.ui = { notifications: { info: ()=>{}, warn: (m)=>warnings.push(m) } };
globalThis.foundry = { applications: { api: { ApplicationV2: class {}, DialogV2: { wait: async ()=>null } } }, utils: { deepClone: (o)=>JSON.parse(JSON.stringify(o)) } };
const store = {}; const settings = { knowledge:"observed", autoDamage:true };
const log = []; const chat = [];
globalThis.ChatMessage = { create: async (d)=>chat.push(d) };
globalThis.game = { user:{ isGM:true, id:"gm1", name:"GM", settings:{ showCheckDialogs:false, showDamageDialogs:false }, targets: Object.assign(new Set(), { first(){ return [...this][0]; } }) }, world:{ id:"w1" },
  settings:{ get:(m,k)=> k==="store" ? store.v : settings[k], set: async (m,k,v)=>{ if(k==="store") store.v = JSON.parse(JSON.stringify(v)); }, register(){} },
  messages:{ contents:[], size:0 }, actors:{ get:(id)=>actorsById[id] ?? null }, combat:null,
  pf2e:{ rollItemMacro: async (u)=>log.push(["use", u]), actions: new Map([["trip",{ use: async (o)=>log.push(["trip", o.actors[0].name, o.target?.name, o.multipleAttackPenalty]) }]]) } };

const mkGiant = (name, id = name) => {
  const actor = { id, name, type:"npc", alliance:"opposition", level:15,
    system:{ attributes:{ hp:{ value:197, max:197 } }, actions:[] }, getReach(){ return 10; },
    conditions:{ active:[] }, itemTypes:{ action:[], spell:[], condition:[], effect:[] }, items:{ get:(id)=>actor.itemTypes.action.find(i=>i.id===id) } };
  actor.system.actions = [{ type:"strike", slug:"scythe", label:"Corrosive Scythe", variants:[0,1,2].map(i => ({ roll: async (o)=>{ log.push(["strike", name, i, o.target.name]); return { degreeOfSuccess: 2 }; } })),
    damage: async ()=>log.push(["damage", name]), critical: async ()=>{}, item:{ isRanged:false } }];
  actor.itemTypes.action = [{ id:"mess", uuid:`Actor.${name}.Item.mess`, name:"Moldy Mess", system:{ actionType:{value:"action"}, actions:{value:2}, traits:{value:[]}, frequency:null, selfEffect:null } }];
  return actor;
};
const pc = (name) => ({ name, type:"character", alliance:"party", system:{ attributes:{ hp:{ value:100, max:100 } } }, conditions:{ active:[] }, itemTypes:{ condition:[], effect:[] } });
const mkToken = (id, name, actor, disp, x, actorId = id) => ({ id, name, actor, center:{ x, y:0 },
  document:{ disposition:disp, hidden:false, elevation:0, actorId, texture:{src:""} },
  distanceTo(o){ return Math.round(Math.abs(this.center.x - o.center.x) / 5) * 5; } });
const base = mkGiant("Giant", "giantBase");
const actorsById = { giantBase: base };
const G1 = mkToken("g1", "Giant 1", mkGiant("Giant 1"), -1, 0, "giantBase");
const G2 = mkToken("g2", "Giant 2", mkGiant("Giant 2"), -1, 100, "giantBase");
const K = mkToken("k", "Kyra", pc("Kyra"), 1, 10);
const Z = mkToken("z", "Ezren", pc("Ezren"), 1, 90);
globalThis.canvas = { scene:{id:"s"}, tokens:{ placeables:[G1,G2,K,Z], controlled:[], get:(id)=>[G1,G2,K,Z].find(t=>t.id===id) }, grid:{ measurePath:()=>({distance:0}) } };

const src = readFileSync(ADVISOR, "utf8") + "\nexport { routineChoices, buildRoutinePlan, mobPickTarget, mobRun, Store };";
const TMP = join(tmpdir(), "advisor_mob_test.mjs"); writeFileSync(TMP, src);
const m = await import(pathToFileURL(TMP).href);
let ok = true; const check = (label, cond) => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); ok &&= !!cond; };

console.log("== Routine choices ==");
const choices = m.routineChoices(G1.actor).map(c => `${c.key}:${c.cost}`);
check("offers Strikes, abilities and runnable basic actions", choices.includes("strike:scythe:1") && choices.includes("ability:mess:2") && choices.includes("basic:trip:1"));
check("leaves out by-hand actions like Ready", !choices.some(c => c.startsWith("basic:ready")));

console.log("== Building plans from routines ==");
const strikeOnly = { steps:[{ key:"strike:scythe" }], repeat:true };
let plan = m.buildRoutinePlan(G1, strikeOnly, 3, K);
check("repeat fills 3 actions with 3 Strikes aimed at the target", plan.steps.length === 3 && plan.steps.every(s => s.kind === "strike" && s.target_id === "T") && plan.refs.T === "k");
plan = m.buildRoutinePlan(G1, { steps:[{ key:"ability:mess" }, { key:"strike:scythe" }], repeat:true }, 3, K);
check("2-action ability + Strike fits 3 actions", plan.steps.map(s => s.what).join("|") === "Moldy Mess|Strike: Corrosive Scythe");
plan = m.buildRoutinePlan(G1, { steps:[{ key:"ability:mess" }], repeat:true }, 1, K);
check("an ability too costly for the budget is left out", plan.steps.length === 0);
plan = m.buildRoutinePlan(G1, { steps:[{ key:"strike:scythe" }], repeat:false }, 3, K);
check("without repeat the routine runs once", plan.steps.length === 1);
plan = m.buildRoutinePlan(G1, { steps:[{ key:"strike:missing" }, { key:"strike:scythe" }], repeat:false }, 2, K);
check("a step the creature no longer has is ignored", plan.steps.length === 1);

console.log("== Targeting ==");
check("nearest", m.mobPickTarget(G1, "nearest")?.name === "Kyra" && m.mobPickTarget(G2, "nearest")?.name === "Ezren");
const a = m.mobPickTarget(G1, "spread"), b = m.mobPickTarget(G1, "spread");
check("spread rotates between enemies", a && b && a !== b);
check("in-reach filter excludes far enemies", m.mobPickTarget(G2, "nearest", { inReach: true })?.name === "Ezren" && !m.mobPickTarget(mkToken("g3","Giant 3", mkGiant("Giant 3"), -1, 50, "giantBase"), "nearest", { inReach: true }));

console.log("== Running a mob turn ==");
await m.mobRun(3);
check("no routine set: warns instead of acting", warnings.some(w => w.includes("Set one up")));
await m.Store.setRoutine("giantBase", { steps:[{ key:"strike:scythe", name:"Strike" }], actions:3, targeting:"nearest", repeat:true });
canvas.tokens.controlled = [G1, G2];
log.length = 0; chat.length = 0;
await m.mobRun(2);
const strikes = log.filter(l => l[0] === "strike");
check("both selected giants strike twice", strikes.filter(l => l[1]==="Giant 1").length === 2 && strikes.filter(l => l[1]==="Giant 2").length === 2);
check("attack penalty restarts for each creature", JSON.stringify(strikes.map(l => l[2])) === JSON.stringify([0,1,0,1]));
check("each attacks its nearest enemy", strikes.filter(l => l[1]==="Giant 1").every(l => l[3]==="Kyra") && strikes.filter(l => l[1]==="Giant 2").every(l => l[3]==="Ezren"));
check("damage rolled on hits", log.filter(l => l[0]==="damage").length === 4);
check("recap whispered to you when several acted", chat.length === 1 && chat[0].whisper[0] === "gm1" && chat[0].content.includes("4 hit"));

console.log("== Unattended problems ==");
Z.actor.system.attributes.hp.value = 0; // Ezren drops before Giant 2 acts; Kyra is 90 ft away
log.length = 0; chat.length = 0;
canvas.tokens.controlled = [G2];
await m.mobRun(2);
check("out of reach with no one else in reach: steps skipped, not rolled", log.filter(l => l[0]==="strike").length === 0);
check("the recap explains what was skipped", chat.length === 1 && chat[0].content.includes("Skipped") && chat[0].content.includes("reach"));
Z.actor.system.attributes.hp.value = 100;

console.log("== Current combatant takes priority ==");
game.combat = { id:"c1", round:1, turn:0, combatant:{ token:{ object: G1 } }, combatants:[], scene:{ id:"other" }, nextTurn: async ()=>log.push(["next-turn"]) };
canvas.tokens.controlled = [G2];
log.length = 0;
await m.mobRun(1, { endTurn: true });
check("runs the creature whose turn it is, not the selection", log.some(l => l[0]==="strike" && l[1]==="Giant 1") && !log.some(l => l[1]==="Giant 2"));
check("endTurn advances the tracker", log.some(l => l[0]==="next-turn"));

console.log(ok ? "\nALL PASS" : "\nSOME FAILED");
if (!ok) process.exitCode = 1;
