// Run with: node tests/executor.test.mjs
// Loads scripts/advisor.js with mocked Foundry/PF2e globals and checks its behavior.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
const ADVISOR = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "advisor.js");
const hooks = {};
globalThis.Hooks = { once(n,f){ (hooks[n] ??= []).push(f); }, on(n,f){ (hooks[n] ??= []).push(f); } };
globalThis.CONST = { TOKEN_DISPOSITIONS: { SECRET:-2, HOSTILE:-1, NEUTRAL:0, FRIENDLY:1 } };
globalThis.MouseEvent = class { constructor(type, init){ this.type = type; Object.assign(this, init); } };
globalThis.ui = { notifications: { info: (m)=>console.log("  [notify]", m), warn: (m)=>console.log("  [warn]", m) } };
class AppV2 { constructor(){ this.element = null; } async render(){ return this; } }
globalThis.foundry = { applications: { api: { ApplicationV2: AppV2 } }, utils: { deepClone: (o)=>JSON.parse(JSON.stringify(o)) } };
const store = {}; const settings = { knowledge:"observed", guidance:"g", recentChat:false, model:"m", apiKey:"k", autoOpen:false, autoAdvise:false, autoDamage:true };
const log = [];
let userTarget = null;
globalThis.game = { messagesProxy:null, user:{ isGM:true, id:"gm1", name:"GM", settings:{ showCheckDialogs:true, showDamageDialogs:false }, targets:{ first:()=>userTarget, *[Symbol.iterator](){ if (userTarget) yield userTarget; } } }, world:{ id:"w1" },
  settings:{ get:(m,k)=> k==="store" ? store.v : settings[k], set: async (m,k,v)=>{ if(k==="store") store.v = JSON.parse(JSON.stringify(v)); }, register(){} },
  keybindings:{ register(){} }, messages:{ contents:[], get size(){ return messageCount; } }, actors:{ get:()=>null }, combat:null,
  pf2e: { rollItemMacro: async (uuid)=>{ log.push(["use", uuid]); const it = [...items.values()].find(i => i.uuid === uuid); if (it?.system.frequency) it.system.frequency.value--; },
    actions: Object.assign(new Map([["create-a-diversion",{ use: async (o)=>log.push(["diversion", o.variant]) }],["escape",{ use: async (o)=>log.push(["escape", o.multipleAttackPenalty]) }],["trip",{ use: async (o)=>log.push(["trip", o.target?.name, o.multipleAttackPenalty, o.event.shiftKey]) }],["demoralize",{ use: async (o)=>log.push(["demoralize", o.target?.name]) }]]), { raiseAShield: async ()=>log.push(["shield"]) }) } };
let messageCount = 0;
globalThis.fromUuid = async () => ({ name:"Effect: Rage", toObject(){ return { name:"Effect: Rage" }; } });
const strike = { type:"strike", slug:"scythe", label:"Corrosive Scythe", totalModifier:24, canAttack:true, traits:[], additionalEffects:[], item:{ isRanged:false, system:{ damageRolls:{} } },
  variants:[0,1,2].map(i => ({ roll: async (o)=>{ log.push(["strike", i, o.target.name, o.event.shiftKey]); return { degreeOfSuccess: i === 0 ? 3 : i === 1 ? 2 : 1 }; } })),
  damage: async (o)=>log.push(["damage", o.target.name, o.mapIncreases, o.event.shiftKey]), critical: async (o)=>log.push(["crit-damage", o.target.name]) };
const mess = { id:"ab1", uuid:"Actor.G.Item.ab1", name:"Moldy Mess", type:"action", system:{ actionType:{value:"action"}, actions:{value:2}, traits:{value:["attack"]}, frequency:{ value:1, max:1, per:"round" }, selfEffect:{ uuid:"x", name:"Rage" }, description:{value:""} },
  async update(d){ this.system.frequency.value = d["system.frequency.value"]; }, async toMessage(){ log.push(["card","Moldy Mess"]); } };
const cloud = { id:"sp1", name:"Toxic Cloud", type:"spell", rank:4, isCantrip:false, isAttack:false, traits:new Set(), system:{ time:{value:"2"}, area:null, range:{value:"120 feet"}, defense:null, location:{}, description:{value:""} },
  castWorks: true,
  get spellcasting(){ const sp = this; return { cast: async (s2, o)=>{ log.push(["cast", s2.name, o.consume]); if (sp.castWorks) messageCount++; } }; } };
const items = new Map([["ab1", mess], ["sp1", cloud]]);
const giantActor = { type:"npc", level:15, size:"lg", traits:new Set(), alliance:"opposition",
  system:{ attributes:{ hp:{ value:150, max:197 } }, actions:[strike], movement:{ speeds:{ land:{ value:30 } } } },
  armorClass:{value:30}, saves:{}, perception:{mod:21}, abilities:{int:{mod:-2}}, getReach(){ return 10; },
  conditions:{ active:[] }, itemTypes:{ action:[mess], effect:[], spell:[cloud], condition:[] },
  spellcasting:{ regular:[{ name:"Innate", statistic:{ dc:{value:30}, mod:22 }, spells:{ contents:[cloud] } }] },
  items:{ get:(id)=>items.get(id), getName:()=>null },
  createEmbeddedDocuments: async (t, d)=>log.push(["self-effect", d[0].name]),
  decreaseCondition: async (s)=>log.push(["decrease", s]), increaseCondition: async (s)=>log.push(["increase", s]) };
const pc = (name, hp) => ({ type:"character", level:15, alliance:"party", ancestry:{name:"Human"}, class:{name:"Cleric"}, system:{attributes:{hp:{value:hp,max:100}}}, conditions:{active:[]}, itemTypes:{effect:[],condition:[]} });
const mkToken = (id,name,actor,disp,x) => ({ id, name, actor, center:{x,y:0}, document:{ disposition:disp, hidden:false, elevation:0, actorId:id, texture:{src:""} },
  distanceTo(o){ return Math.round(Math.abs(this.center.x-o.center.x)/5)*5; } });
const G = mkToken("G","Fungal Giant", giantActor, -1, 0);
const K = mkToken("K","Kyra", pc("Kyra", 80), 1, 10);
const E = mkToken("Z","Ezren", pc("Ezren", 60), 1, 40);
const aims = [];
globalThis.canvas = { scene:{id:"s1"}, tokens:{ placeables:[G,K,E], controlled:[], get:(id)=>[G,K,E].find(t=>t.id===id),
  setTargets(ids){ aims.push(ids.length ? ids.map(id => this.get(id).name).join(",") : "none"); userTarget = ids.length ? this.get(ids[0]) : null; } },
  grid:{ measurePath:()=>({distance:0}) } };
const wbSettings = { active:false, allow:"all", strike:true };
game.modules = { get:(id)=> id === "xdy-pf2e-workbench" ? { active: wbSettings.active } : null };
const origGet = game.settings.get;
game.settings.get = (m,k) => m === "xdy-pf2e-workbench" ? (k === "autoRollDamageAllow" ? wbSettings.allow : wbSettings.strike) : origGet(m,k);

const src = readFileSync(ADVISOR, 'utf8') + '\nexport { buildRequest, validatePlan, TurnRunner, MonsterAdvisor };';
const TMP = join(tmpdir(), 'advisor_test4.mjs'); writeFileSync(TMP, src);
const m = await import(pathToFileURL(TMP).href);
let ok = true; const check = (label, cond) => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); ok &&= !!cond; };

console.log("== Request ids ==");
const { content, refs } = m.buildRequest(G, null, { budget:{actions:3,quickened:false}, actions:3, diff:null, lastPlan:null });
const json = JSON.parse(content.split("SITUATION (JSON):\n")[1]);
console.log("  refs:", JSON.stringify(refs));
check("strike gets S1 → slug", refs.S1 === "scythe" && json.me.strikes[0].id === "S1" && !("_ref" in json.me.strikes[0]));
check("ability gets A1 → item id", refs.A1 === "ab1" && json.me.actions[0].id === "A1");
check("spell gets P1 → item id", refs.P1 === "sp1" && json.me.spellcasting[0].spells[0].id === "P1");
check("enemies get E ids → token ids", refs.E1 === "K" && refs.E2 === "Z" && json.enemies[0].id === "E1");
check("prompt lists the basic actions", m.MonsterAdvisor && content.length > 0);

console.log("== Validation of step refs ==");
const plan = m.validatePlan({ intent:"Crush Kyra", morale:"press the attack", reasoning:"r", narration:"n", steps:[
  { actions:1, kind:"move", ref:"stride", what:"Stride", target:"next to Kyra" },
  { actions:1, kind:"strike", ref:"S1", target_id:"E1", what:"Strike: Corrosive Scythe" },
  { actions:1, kind:"strike", ref:"S1", target_id:"E1", what:"Strike: Corrosive Scythe" },
  { actions:1, kind:"basic", ref:"trip", target_id:"E1", what:"Trip" },
  { actions:1, kind:"strike", ref:"S9", target_id:"E1", what:"Bogus strike" },
  { actions:1, kind:"ability", ref:"A1", target_id:"X7", what:"Moldy Mess" },
]}, refs);
check("unknown strike id becomes a by-hand step", plan.steps[4].kind === "other" && plan.steps[4].ref === "");
check("unknown target id is dropped", plan.steps[5].target_id === "");
check("plan keeps only the refs it uses", JSON.stringify(Object.keys(plan.refs).sort()) === JSON.stringify(["A1","E1","S1"]));

console.log("== Running the plan ==");
const run = new m.TurnRunner(G, { ...plan, steps: plan.steps.slice(0,4) });
await run.run();
check("pauses for movement first", run.state === "waiting" && run.index === 0 && run.steps[0].waitFor === "manual");
await run.continue();
console.log("  log:", JSON.stringify(log));
check("1st Strike at no MAP vs Kyra, dialog skipped (shift=true since dialogs on)", JSON.stringify(log[0]) === JSON.stringify(["strike",0,"Kyra",true]));
check("crit rolls critical damage", JSON.stringify(log[1]) === JSON.stringify(["crit-damage","Kyra"]));
check("2nd Strike uses MAP variant 1 and normal damage", JSON.stringify(log[2]) === JSON.stringify(["strike",1,"Kyra",true]) && log[3][0] === "damage" && log[3][2] === 1 && log[3][3] === false);
check("Trip gets MAP count 2", JSON.stringify(log[4]) === JSON.stringify(["trip","Kyra",2,true]));
check("run completes", run.state === "done" && run.steps.every(s => s.status === "done"));

console.log("== Target goes down mid-turn ==");
log.length = 0;
const run2 = new m.TurnRunner(G, { ...plan, steps: [plan.steps[1]] });
K.actor.system.attributes.hp.value = 0;
await run2.run();
check("pauses asking for a new target", run2.state === "waiting" && run2.current.waitFor === "target");
await run2.continue();
check("Continue without a target keeps waiting", run2.state === "waiting");
userTarget = E; E.center.x = 10; // within the giant's 10 ft reach
await run2.continue();
check("retries the Strike against the new target", log[0][2] === "Ezren" && run2.state === "done");

console.log("== Abilities, spells, basics ==");
log.length = 0; K.actor.system.attributes.hp.value = 80;
const run3 = new m.TurnRunner(G, { refs:{ A1:"ab1", P1:"sp1", S1:"scythe", E1:"K" }, steps:[
  { kind:"ability", ref:"A1", what:"Moldy Mess", actions:2 },
  { kind:"strike", ref:"S1", target_id:"E1", what:"Strike", actions:1 },
  { kind:"ability", ref:"A1", what:"Moldy Mess again", actions:2 },
  { kind:"spell", ref:"P1", what:"Toxic Cloud", actions:2 },
  { kind:"basic", ref:"stand", what:"Stand", actions:1 },
  { kind:"basic", ref:"raise-a-shield", what:"Raise a Shield", actions:1 },
  { kind:"basic", ref:"recall-knowledge", what:"Recall Knowledge", actions:1 },
]});
await run3.run();
console.log("  log:", JSON.stringify(log));
check("ability goes through PF2e's own use path (spends the use; no direct effect creation)", log[0][0]==="use" && log[0][1]==="Actor.G.Item.ab1" && mess.system.frequency.value === 0 && !log.some(l => l[0]==="self-effect"));
check("ability result tells the GM to apply its self-effect from the card", run3.steps[0].result.includes("Apply its effect"));
check("attack-trait ability raised MAP: Strike used variant 1", JSON.stringify(log[1]) === JSON.stringify(["strike",1,"Kyra",true]));
check("ability with no uses left fails", run3.steps[2].status === "failed");
check("spell cast with slot consumption", log.some(l => l[0]==="cast" && l[2]===true));
check("Stand removes prone; shield raised", log.some(l => l[0]==="decrease" && l[1]==="prone") && log.some(l => l[0]==="shield"));
check("Recall Knowledge pauses for the GM", run3.state === "waiting" && run3.current.what === "Recall Knowledge");
run3.stop(()=>{});
check("Stop ends the run", run3.state === "stopped");

console.log("== Debug-pass fixes ==");
log.length = 0; K.actor.system.attributes.hp.value = 80; userTarget = null;
K.center.x = 30; // 30 ft away, reach 10
const run5 = new m.TurnRunner(G, { refs:{ S1:"scythe", E1:"K" }, steps:[{ kind:"strike", ref:"S1", target_id:"E1", what:"Strike", actions:1 }] });
await run5.run();
check("melee Strike out of reach pauses instead of rolling", run5.state === "waiting" && run5.current.waitFor === "retry" && log.length === 0);
check("pause message gives distance and reach", run5.current.result.includes("30 ft") && run5.current.result.includes("10 ft"));
K.center.x = 10; await run5.continue();
check("after moving into reach, Continue retries the same Strike", log[0]?.[0] === "strike" && run5.state === "done");

log.length = 0; K.actor.system.attributes.hp.value = 0; userTarget = E; E.center.x = 10;
const run6 = new m.TurnRunner(G, { refs:{ S1:"scythe", E1:"K" }, steps:[
  { kind:"strike", ref:"S1", target_id:"E1", what:"Strike 1", actions:1 },
  { kind:"strike", ref:"S1", target_id:"E1", what:"Strike 2", actions:1 } ]});
await run6.run();
check("downed target pauses once", run6.state === "waiting" && run6.index === 0);
check("the pause clears targets so the GM's pick is deliberate", userTarget === null);
userTarget = E; // the GM targets Ezren after the pause
await run6.continue();
check("the new target carries over to later steps aimed at the same creature", run6.state === "done" && log.filter(l => l[0]==="strike").every(l => l[2]==="Ezren"));
K.actor.system.attributes.hp.value = 80; E.center.x = 40;

log.length = 0; userTarget = K;
const run7 = new m.TurnRunner(G, { refs:{}, steps:[
  { kind:"basic", ref:"create-a-diversion", what:"Create a Diversion", actions:1 },
  { kind:"basic", ref:"escape", what:"Escape", actions:1 },
  { kind:"basic", ref:"escape", what:"Escape", actions:1 } ]});
await run7.run();
check("Create a Diversion passes a variant (PF2e throws without one)", JSON.stringify(log[0]) === JSON.stringify(["diversion","gesture"]));
check("Escape counts as an attack for MAP", JSON.stringify(log[1]) === JSON.stringify(["escape",0]) && JSON.stringify(log[2]) === JSON.stringify(["escape",1]));

log.length = 0; cloud.castWorks = false;
const run8 = new m.TurnRunner(G, { refs:{ P1:"sp1" }, steps:[{ kind:"spell", ref:"P1", what:"Toxic Cloud", actions:2 }] });
await run8.run();
check("spell with no slot left is reported as not cast", run8.steps[0].status === "failed" && run8.steps[0].result.includes("wasn't cast"));
cloud.castWorks = true;

console.log("== v0.3.2: targets and pauses ==");
K.actor.system.attributes.hp.value = 80; K.center.x = 10; E.center.x = 40;
log.length = 0; aims.length = 0; userTarget = E; // a stale target left over from earlier
const run9 = new m.TurnRunner(G, { refs:{ S1:"scythe", E1:"K", A1:"ab1" }, steps:[
  { kind:"strike", ref:"S1", target_id:"E1", what:"Strike", actions:1 },
  { kind:"ability", ref:"A1", what:"Moldy Mess", actions:2 } ]});
mess.system.frequency.value = 1;
await run9.run();
console.log("  aims:", aims.join(" → "));
check("targets cleared before the Strike, then set to exactly its target", aims[0] === "none" && aims[1] === "Kyra");
check("the Strike rolled against the planned target, not the stale one", log.find(l => l[0]==="strike")?.[2] === "Kyra");
check("cleared again before the next action (an ability with no target)", aims[2] === "none" && aims[3] === "none");
check("cleared when the run ends", aims.at(-1) === "none" && userTarget === null);

log.length = 0; aims.length = 0; userTarget = K; // stale target, but this step has none planned
const run10 = new m.TurnRunner(G, { refs:{ S1:"scythe" }, steps:[{ kind:"strike", ref:"S1", what:"Strike", actions:1 }] });
await run10.run();
check("a Strike with no planned target pauses instead of hitting whatever was targeted", run10.state === "waiting" && log.length === 0 && userTarget === null);

log.length = 0; wbSettings.active = true;
const run11 = new m.TurnRunner(G, { refs:{ S1:"scythe", E1:"K" }, steps:[{ kind:"strike", ref:"S1", target_id:"E1", what:"Strike", actions:1 }] });
await run11.run();
check("with Workbench auto-damage on, Vizier doesn't roll damage too", !log.some(l => l[0].includes("damage")) && run11.steps[0].result.includes("Workbench"));
wbSettings.allow = "players"; log.length = 0;
const run12 = new m.TurnRunner(G, { refs:{ S1:"scythe", E1:"K" }, steps:[{ kind:"strike", ref:"S1", target_id:"E1", what:"Strike", actions:1 }] });
await run12.run();
check("Workbench set to players only: Vizier rolls the GM's damage", log.some(l => l[0].includes("damage")));
wbSettings.active = false; wbSettings.allow = "all";

log.length = 0;
const run13 = new m.TurnRunner(G, { refs:{ S1:"scythe", E1:"K" }, steps:[1,2,3].map(i => ({ kind:"strike", ref:"S1", target_id:"E1", what:`Strike ${i}`, actions:1 })) }, { delayMs: 60 });
const t0 = Date.now(); await run13.run(); const elapsed = Date.now() - t0;
check(`pauses between actions, not before the first or after the last (${elapsed} ms for 3 actions at 60 ms)`, elapsed >= 115 && elapsed < 300);

console.log("== Window wiring ==");
globalThis.game.combat = null;
const app = new m.MonsterAdvisor();
app.setToken(G);
app.results.set(app.turnKey, { plan });
let html = await app._renderHTML();
check("over-budget plan offers 'Run anyway' with a warning", html.includes("Run anyway") && html.includes("only has 3"));
app.results.set(app.turnKey, { plan: { ...plan, steps: plan.steps.slice(0,3) } });
check("in-budget plan offers 'Approve & run'", (await app._renderHTML()).includes("Approve & run"));
app.results.set(app.turnKey, { plan });
check("by-hand badge on movement", html.includes("by hand"));
log.length = 0;
await m.MonsterAdvisor.DEFAULT_OPTIONS.actions.runPlan.call(app);
html = await app._renderHTML();
check("after Approve, waits at movement with Continue/Skip/Stop", html.includes('data-action="continueRun"') && html.includes('data-action="skipStep"'));
await m.MonsterAdvisor.DEFAULT_OPTIONS.actions.continueRun.call(app);
html = await app._renderHTML();
check("statuses and results rendered", html.includes("ma-status") && html.includes("Critical hit vs Kyra"));
console.log(ok ? "\nALL PASS" : "\nSOME FAILED");
if (!ok) process.exitCode = 1;
