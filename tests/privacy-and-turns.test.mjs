// Run with: node tests/privacy-and-turns.test.mjs
// Loads scripts/advisor.js with mocked Foundry/PF2e globals and checks its behavior.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
const ADVISOR = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "advisor.js");
const hooks = {};
globalThis.Hooks = { once(n,f){ (hooks[n] ??= []).push(f); }, on(n,f){ (hooks[n] ??= []).push(f); } };
globalThis.CONST = { TOKEN_DISPOSITIONS: { SECRET:-2, HOSTILE:-1, NEUTRAL:0, FRIENDLY:1 } };
globalThis.ui = { notifications: { info: (m)=>console.log("  [notify]", m), warn: (m)=>console.log("  [warn]", m) } };
class AppV2 { constructor(){ this.element = null; } async render(){ this.rendered = (this.rendered??0)+1; return this; } }
globalThis.foundry = { applications: { api: { ApplicationV2: AppV2 } }, utils: { deepClone: (o)=>JSON.parse(JSON.stringify(o)) } };
const store = {}; const settings = { knowledge:"observed", guidance:"g", recentChat:false, model:"m", apiKey:"k", autoOpen:false, autoAdvise:false };
globalThis.game = { user:{ isGM:true, id:"gm1", name:"GM" }, world:{ id:"w1" },
  settings:{ get:(m,k)=> k==="store" ? store.v : settings[k], set: async (m,k,v)=>{ if(k==="store") store.v = JSON.parse(JSON.stringify(v)); }, register(){} },
  keybindings:{ register(){} }, messages:{ contents:[] }, actors:{ get:()=>null }, combat:null };
const mkActor = (o) => ({ type:o.type ?? "npc", level:15, size:"lg", traits:new Set(), alliance:o.alliance ?? null,
  system:{ attributes:{ hp:{ value:o.hp ?? 100, max:100 } }, actions:[], movement:{ speeds:{ land:{ value:30 } } } },
  armorClass:{value:30}, saves:{}, perception:{mod:10}, abilities:{int:{mod:0}}, getReach(){ return 5; },
  conditions:{ active:o.conds ?? [] }, itemTypes:{ action:[], effect:[], spell:[], condition:o.conds ?? [] }, spellcasting:{ regular:[] } });
const mkToken = (id,name,actor,disp,x) => ({ id, name, actor, center:{x,y:0}, document:{ disposition:disp, hidden:false, elevation:0, actorId:id, texture:{src:""} },
  distanceTo(o){ return Math.round(Math.abs(this.center.x-o.center.x)/5)*5; } });
const A = mkToken("A","Giant A", mkActor({}), -1, 0);
const B = mkToken("B","Giant B", mkActor({}), -1, 100);
const P = mkToken("P","Kyra", mkActor({ type:"character", alliance:"party" }), 1, 5);
const combat = { id:"c1", round:2, turn:0, turns:[], combatants:[{tokenId:"A"},{tokenId:"B"},{tokenId:"P"}], scene:{id:"s1"}, _stats:{createdTime:0}, previous:null, combatant:null };
game.combat = combat;
globalThis.canvas = { scene:{id:"s1"}, tokens:{ placeables:[A,B,P], controlled:[], get:(id)=>[A,B,P].find(t=>t.id===id) }, grid:{ measurePath:()=>({distance:0}) } };
globalThis.ChatMessage = { create: async (d)=>{ console.log("  [chat]", JSON.stringify({speaker:d.speaker, whisper:d.whisper})); } };
let release; 
globalThis.fetch = async () => { await new Promise(r => release = r); return { ok:true, json: async()=>({ content:[{ type:"tool_use", name:"propose_turn", input:{ intent:"Smash Kyra", steps:[{actions:"<img src=x onerror=alert(1)>", what:"Strike"},{actions:7,what:"Stride"}], reasoning:"r", morale:"rage!!", narration:"n" } }] }) }; };

const src = readFileSync(ADVISOR, 'utf8') + '\nexport { MonsterAdvisor, Store, actionBudget, diffSnapshots, takeSnapshot, validatePlan, turnKeyFor };';
const TMP = join(tmpdir(), 'advisor_test3.mjs'); writeFileSync(TMP, src);
const m = await import(pathToFileURL(TMP).href);
let ok = true; const check = (label, cond) => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); ok &&= !!cond; };

console.log("== Finding 2: late reply for A while the window shows B ==");
const app = new m.MonsterAdvisor();
app.setToken(A);
const p = app.advise();
await new Promise(r => setTimeout(r, 10));
app.setToken(B);                   // GM switches creature mid-request
release(); await p;
check("A's plan stored under A's turn key", app.results.get(m.turnKeyFor(combat, A))?.plan?.intent === "Smash Kyra");
check("B's window shows no plan", !app.current);
check("plan saved under token A in private store", !!store.v.w1.combats.c1.plans.A && !store.v.w1.combats.c1.plans.B);

console.log("== Finding 3: hostile values in the reply ==");
const plan = app.results.get(m.turnKeyFor(combat, A)).plan;
check("bad action cost coerced to 0", plan.steps[0].actions === 0);
check("oversized cost clamped to 3", plan.steps[1].actions === 3);
check("unknown morale replaced", plan.morale === "press the attack");

console.log("== Finding 1: nothing written to shared documents ==");
check("data lives in client setting only", !!store.v && !A.actor.flags && !combat.flags);

console.log("== Finding 5: action budget ==");
const c = (slug, value=null) => ({ slug, name: slug, value });
check("stunned (duration) = 0 actions", m.actionBudget(mkActor({ conds:[c("stunned")] })).actions === 0);
check("stunned 2 overrides slowed 1 = 1 action", m.actionBudget(mkActor({ conds:[c("stunned",2), c("slowed",1)] })).actions === 1);
check("slowed 1 = 2 actions", m.actionBudget(mkActor({ conds:[c("slowed",1)] })).actions === 2);
const q = m.actionBudget(mkActor({ conds:[c("quickened")] }));
check("quickened = 3 + flagged extra", q.actions === 3 && q.quickened === true);
check("paralyzed = 0", m.actionBudget(mkActor({ conds:[c("paralyzed")] })).actions === 0);

console.log("== Finding 6: reach boundary and turn-end baseline ==");
const before = m.takeSnapshot(A, combat);
P.center.x = 10; combat.round = 3;
const after = m.takeSnapshot(A, combat);
const d = m.diffSnapshots(before, after, { exactEnemyHp:false });
console.log("  ", d.lines);
check("5 → 10 ft reported as leaving reach", d.lines.some(l => l.includes("out of my reach")) && d.major);
// Simulate A's turn ending with no plan requested (played by hand)
combat.round = 3; combat.turn = 1; combat.previous = { round:3, turn:0, tokenId:"B", combatantId:"x" };
combat.combatant = { token: { object: A } };
for (const f of hooks.updateCombat) await f(combat, { turn:1 });
const rec = store.v.w1.combats.c1.records.B;
check("turn end of a hand-played creature still records a baseline", rec && rec.round === 3 && rec.plan === null);
// Rewinding a turn must not record
combat.turn = 0; combat.previous = { round:3, turn:1, tokenId:"A" };
for (const f of hooks.updateCombat) await f(combat, { turn:0 });
check("rewinding doesn't record", !store.v.w1.combats.c1.records.A);

console.log("== Same plan gating ==");
await m.Store.setRecord("c1", "A", { round:2, snapshot: before, plan:{ intent:"x", steps:[{actions:1,what:"Strike",target:"Kyra"},{actions:1,what:"Strike",target:"Kyra"}] } });
combat.round = 3; app.turnKey = null; app.setToken(A);
console.log("   blocker:", app.samePlanBlocker());
check("blocked when cost (2) ≠ budget (3) or major change", app.samePlanBlocker() !== null);

console.log("== Finding 7: chat ==");
app.setToken(A); app.results.set(app.turnKey, { plan });
await m.MonsterAdvisor.prototype.constructor; 
console.log(ok ? "\nALL PASS" : "\nSOME FAILED");
if (!ok) process.exitCode = 1;
app.results.delete(app.turnKey); const html1 = await app._renderHTML();
app.results.set(app.turnKey, { plan });
const html2 = await app._renderHTML();
check("renders without a plan", html1.includes("Ask Claude") && html1.includes("Since its last turn"));
check("renders plan, no raw HTML from reply", html2.includes("Smash Kyra") && !html2.includes("<img src=x"));
check("cost warning shown when plan exceeds budget", (await (async()=>{ app.actionCount = 2; return await app._renderHTML(); })()).includes("only has 2"));
console.log(ok ? "RENDER PASS" : "RENDER FAIL");
if (!ok) process.exitCode = 1;
