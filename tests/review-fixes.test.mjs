// Run with: node tests/review-fixes.test.mjs
// Regression tests for the 0.6.1 code review: each section reproduces a bug that was fixed.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
const ADVISOR = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "advisor.js");

const hooks = {};
globalThis.Hooks = { once(n, f){ (hooks[n] ??= []).push(f); }, on(n, f){ (hooks[n] ??= []).push(f); } };
const fire = async (n, ...args) => { for (const f of hooks[n] ?? []) await f(...args); };
globalThis.CONST = { TOKEN_DISPOSITIONS: { HOSTILE:-1, FRIENDLY:1 }, TOKEN_DISPLAY_MODES: { HOVER:30, ALWAYS:50 } };
globalThis.MouseEvent = class { constructor(t, i){ Object.assign(this, i); } };
const notes = [];
globalThis.ui = { notifications: { info: (m)=>notes.push(m), warn: (m)=>notes.push(m) } };

// --- dialogs on every "screen" (GM confirm dialogs and players' prompts)
const dialogs = [];
class FakeDialog {
  constructor(opts){ this.opts = opts; this.listeners = []; this.closed = false; }
  render(){ this.owner = game.user.id; dialogs.push(this); }
  addEventListener(ev, fn){ if (ev === "close") this.listeners.push(fn); }
  close(){ if (this.closed) return; this.closed = true; const prev = game.user; game.user = users[this.owner]; this.listeners.forEach(f => f()); game.user = prev; }
  async click(action){ const prev = game.user; game.user = users[this.owner]; await this.opts.submit?.(action); game.user = prev; this.close(); }
}
FakeDialog.wait = async () => null;
let settingsGets = 0;
let clones = 0;
globalThis.foundry = { applications: { api: { ApplicationV2: class {}, DialogV2: FakeDialog } },
  utils: { deepClone: (o)=>{ clones++; return JSON.parse(JSON.stringify(o)); }, randomID: () => Math.random().toString(36).slice(2, 12) } };

const users = {
  gm: { id:"gm", name:"GM", isGM:true, active:true, settings:{}, targets:{ first:()=>null, *[Symbol.iterator](){} } },
  pk: { id:"pk", name:"Kyra's player", isGM:false, active:true },
};
let m;
const store = {};
const settings = { reactionChecks:true, promptPlayers:true, autoContinueOnPass:true, announceReactions:false, actionDelay:0,
  autoDamage:false, autoOpen:false, reactionEffect:false, markReactionCards:false, model:"claude-haiku-5-5", apiKey:"k" };
const chat = [];
globalThis.ChatMessage = { create: async (d)=>chat.push(d) };
let nextTurnCalls = 0;
globalThis.game = { user: users.gm, world:{ id:"w" }, messages:{ size:0, contents:[] }, modules:{ get:()=>null },
  users: { activeGM: users.gm, filter: (fn) => Object.values(users).filter(fn) },
  socket: { emit(ch, msg) {
    const sender = game.user;
    for (const u of Object.values(users)) {
      if (u === sender || !u.active) continue;
      game.user = u; m.onSocketMessage(JSON.parse(JSON.stringify(msg))); game.user = sender;
    }
  } },
  settings: { get: (mod, k) => { if (k === "store") { settingsGets++; return store.v; } return settings[k]; },
    set: async (mod, k, v) => { if (k === "store") { store.sets = (store.sets ?? 0) + 1; store.v = JSON.parse(JSON.stringify(v)); } } },
  actors: { get: (id) => actorsById[id] ?? null, filter: (fn) => Object.values(actorsById).filter(fn) },
  combat: null,
  pf2e: { rollItemMacro: async (u) => log.push(["use", u]), actions: new Map() } };

// --- creatures
const log = [];
const react = (id, name, trigger) => ({ id, uuid:`Item.${id}`, name, _stats:{ modifiedTime:1 },
  system:{ actionType:{ value:"reaction" }, description:{ value:`<p><strong>Trigger</strong> ${trigger}</p>` } },
  toMessage: async () => {} });
const kyraActor = { id:"k", name:"Kyra", type:"character", alliance:"party", hasPlayerOwner:true,
  system:{ attributes:{ hp:{ value:100, max:100 } } }, conditions:{ active:[] }, itemTypes:{ condition:[], effect:[] },
  items: Object.assign([react("rs", "Reactive Strike", "A creature within your reach uses a manipulate action or a move action, makes a ranged attack, or leaves a square during a move action it's using."),
    react("nd", "Nimble Dodge", "A creature targets you with an attack and you can see the attacker.")], { get(id){ return this.find(i => i.id === id); } }),
  getReach(){ return 5; }, auras: new Map(), testUserPermission: (u, lvl) => lvl === "OWNER" && u.id === "pk" };
const strikeItem = (id) => ({ id, isRanged:false });
const mkDemon = (id, name, x, { slowed = 0 } = {}) => {
  const actor = { id, name, type:"npc", alliance:"opposition",
    system:{ attributes:{ hp:{ value:200, max:200 } }, actions:[] }, getReach(){ return 10; },
    conditions:{ active: slowed ? [{ slug:"slowed", name:"Slowed", value: slowed }] : [] },
    itemTypes:{ condition:[], effect:[], action:[], spell:[] }, items:{ get: (iid) => actor.itemTypes.action.find(i => i.id === iid) ?? null } };
  // Two Strikes with the same slug: the second one is the one Claude picked
  actor.system.actions = ["claw1", "claw2"].map((iid, n) => ({ type:"strike", slug:"claw", label:`Claw ${n + 1}`, item: strikeItem(iid),
    variants:[0,1,2].map(i => ({ roll: async (o) => { log.push(["strike", name, iid, i, o.target.name]); return rollResult(); } })),
    damage: async () => {}, critical: async () => {} }));
  return actor;
};
let rollResult = () => ({ degreeOfSuccess: 1 });
const tok = (id, name, actor, disp, x, actorId = id) => ({ id, name, actor, center:{ x, y:0 },
  document:{ disposition:disp, hidden:false, elevation:0, actorId, displayName:0, texture:{ src:"" } },
  distanceTo(o){ return Math.round(Math.abs(this.center.x - o.center.x) / 5) * 5; } });
const K = tok("k", "Kyra", kyraActor, 1, 5);
const D1 = tok("d1", "Demon 1", mkDemon("d1", "Demon 1", 0), -1, 0, "demonBase");
const D2 = tok("d2", "Demon 2", mkDemon("d2", "Demon 2", 0, { slowed: 1 }), -1, 0, "demonBase");
const demonBase = mkDemon("demonBase", "Demon", 0);
const actorsById = { k: kyraActor, demonBase };
globalThis.canvas = { scene:{ id:"s" }, tokens:{ placeables:[K, D1, D2], controlled:[], get:(id)=>[K, D1, D2].find(t => t.id === id), setTargets(){} },
  grid:{ measurePath:()=>({ distance:0 }) } };
const combat = { id:"c1", round:1, turn:0, started:true, previous:null, combatants:[], combatant:{ actorId:"d1", actor:D1.actor, token:{ object:D1 } },
  nextTurn: async () => { nextTurnCalls++; } };

const src = readFileSync(ADVISOR, "utf8")
  + "\nexport { onSocketMessage, TurnRunner, ReactionPrompts, validatePlan, askClaude, Store, recentChat, mobRun, resolveRoutineStep, routineChoices, reactionsPanel };";
const TMP = join(tmpdir(), "advisor_review_fixes_test.mjs"); writeFileSync(TMP, src);
m = await import(pathToFileURL(TMP).href);
let ok = true; const check = (label, cond) => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); ok &&= !!cond; };
const tick = () => new Promise(r => setTimeout(r, 5));
const openFor = (uid) => dialogs.filter(d => d.owner === uid && !d.closed);
const strikePlan = (ref = "claw2") => ({ refs:{ S1: ref, E1:"k" }, steps:[{ kind:"strike", ref:"S1", target_id:"E1", what:"Strike: Claw", actions:1 }] });
const advance = async () => { combat.turn++; await fire("updateCombat", combat, { turn: combat.turn }); };
const opts = { reactionChecks:true, promptPlayers:true, autoContinueOnPass:true };

console.log("== 1. A run from a finished turn doesn't come back to life ==");
game.combat = combat;
let run = new m.TurnRunner(D1, strikePlan("claw"), opts);
await run.run();
check("the run waits at a reaction check, Kyra's player is asked", run.state === "waiting" && openFor("pk").length === 1);
await advance();
check("the GM ends the turn: the run stops", run.state === "stopped" && run.current?.result?.includes("turn moved on"));
check("…and the player's prompt closes", openFor("pk").length === 0);
game.user = users.pk; game.socket.emit("x", { type:"answer", id: run.current?.prompt?.id, actorId:"k", declared:null }); game.user = users.gm;
await tick();
check("a late 'No reaction' doesn't make the demon attack", log.length === 0 && run.state === "stopped");

dialogs.length = 0; log.length = 0;
store.v = { w:{ routines:{ demonBase:{ steps:[{ key:"strike:claw1" }], actions:3, targeting:"nearest", repeat:true } } } };
m.Store._cache = null;
combat.combatant = { actorId:"d1", actor:D1.actor, token:{ object:null } }; // a selected group, not the current creature
canvas.tokens.controlled = [D1, D2];
const mob = m.mobRun(3, { endTurn: true });
await tick();
const confirm = openFor("gm")[0];
check("a mob turn pauses at a reaction check with a dialog", !!confirm && log.length === 0);
await advance(); await mob;
check("the turn moves on mid-mob: it stops, without attacking", log.length === 0);
check("…Demon 2 never acts, and the tracker isn't advanced again", !log.some(l => l[1] === "Demon 2") && nextTurnCalls === 0);
check("…and the confirm dialog is closed", confirm.closed);
canvas.tokens.controlled = [];

console.log("== 2. Mob Routine caps each creature at its own actions ==");
dialogs.length = 0; log.length = 0; chat.length = 0;
settings.reactionChecks = false;
const turnNow = () => ({ ...combat }); // runs start on the current turn
canvas.tokens.controlled = [D1, D2];
await m.mobRun(3);
check("Demon 1 makes 3 Strikes", log.filter(l => l[1] === "Demon 1").length === 3);
check("Demon 2 is slowed 1: only 2", log.filter(l => l[1] === "Demon 2").length === 2);
check("the recap says why", chat.some(c => c.content.includes("Slowed 1") && c.content.includes("2 of 3")));
canvas.tokens.controlled = [];
settings.reactionChecks = true;

console.log("== 3. Moving past a PC asks their player ==");
dialogs.length = 0; log.length = 0;
run = new m.TurnRunner(D1, { refs:{}, steps:[{ kind:"move", ref:"stride", what:"Stride", target:"next to Kyra", actions:1 }] }, opts);
await run.run();
check("Kyra's player is asked about Reactive Strike", openFor("pk").length === 1 && openFor("pk")[0].opts.buttons.some(b => b.label === "Reactive Strike"));
check("the window says to move the token and that players are asked", run.current.result.startsWith("Move the token") && run.current.result.includes("Players are being asked"));
await openFor("pk")[0].click("pass"); await tick();
check("everyone passing doesn't mark the move done (the GM still moves it)", run.state === "waiting" && run.current.status === "waiting" && run.current.result.includes("Kyra: no reaction"));
await run.continue(() => {});
check("Continue finishes the move", run.state === "done");
dialogs.length = 0;
run = new m.TurnRunner(D1, { refs:{}, steps:[{ kind:"move", ref:"stride", what:"Stride", target:"", actions:1 }] }, opts);
await run.run();
await openFor("pk")[0].click("react:rs"); await tick();
check("a declared reaction shows in the window", run.state === "waiting" && run.current.result.includes("Reaction declared"));
await hooks.updateCombat[0]({ combatant:{ actorId:"k", actor: kyraActor, token:{ object:null } }, previous:null, round:combat.round, turn:combat.turn, id:"c1" }, { turn: combat.turn });
run.stop(() => {});

console.log("== 4. Two Strikes with the same name ==");
dialogs.length = 0; log.length = 0; settings.reactionChecks = false;
run = new m.TurnRunner(D1, strikePlan("claw2"), { ...opts, reactionChecks:false });
await run.run();
check("the Strike Claude picked (the second Claw) is the one rolled", log[0]?.[2] === "claw2");
log.length = 0;
run = new m.TurnRunner(D1, strikePlan("claw"), { ...opts, reactionChecks:false });
await run.run();
check("a plan saved before the fix (by slug) still finds a Claw", log.length === 1);
const choices = m.routineChoices(D1.actor);
check("the routine offers both Claws separately", choices.filter(c => c.key.startsWith("strike:")).length === 2);
check("a routine saved by slug still resolves", m.resolveRoutineStep(D1.actor, "strike:claw")?.key === "strike:claw1");

console.log("== 5. A roll that didn't happen adds no attack penalty ==");
log.length = 0;
const two = { refs:{ S1:"claw1", E1:"k" }, steps:[1, 2].map(() => ({ kind:"strike", ref:"S1", target_id:"E1", what:"Claw", actions:1 })) };
let first = true;
const realVariants = D1.actor.system.actions[0].variants;
D1.actor.system.actions[0].variants = realVariants.map((v, i) => ({ roll: async (o) => { if (first) { first = false; return null; } return v.roll(o); } }));
run = new m.TurnRunner(D1, two, { reactionChecks:false });
await run.run();
check("the first roll was cancelled", run.steps[0].status === "failed");
check("the second Strike rolls at no penalty", log[0]?.[3] === 0);
D1.actor.system.actions[0].variants = realVariants;

console.log("== 6. No uses left: players aren't asked about it ==");
dialogs.length = 0; settings.reactionChecks = true;
D1.actor.itemTypes.action = [{ id:"burst", uuid:"Item.burst", name:"Spore Burst", system:{ actionType:{ value:"action" }, actions:{ value:2 }, traits:{ value:["manipulate"] }, frequency:{ value:0, max:1, per:"day" }, description:{ value:"" } } }];
run = new m.TurnRunner(D1, { refs:{ A1:"burst", E1:"k" }, steps:[{ kind:"ability", ref:"A1", target_id:"E1", what:"Spore Burst", actions:2 }] }, opts);
await run.run();
check("the step fails straight away", run.steps[0].status === "failed" && run.steps[0].result.includes("no uses left"));
check("…with no prompt sent to the player", openFor("pk").length === 0);
D1.actor.itemTypes.action[0].system.frequency.value = 1;
run = new m.TurnRunner(D1, { refs:{ A1:"burst", E1:"k" }, steps:[{ kind:"ability", ref:"A1", target_id:"E1", what:"Spore Burst", actions:2 }] }, opts);
await run.run();
check("(with a use left, Reactive Strike's player is asked: the check above is a real one)", openFor("pk").length === 1);
run.stop(() => {}); D1.actor.itemTypes.action = [];

console.log("== 8. Claude's capitalization doesn't drop steps ==");
const plan = m.validatePlan({ intent:"x", morale:"press the attack", narration:"n", steps:[
  { actions:1, kind:"Basic", ref:"Trip", target_id:"e1", what:"Trip" },
  { actions:1, kind:"strike", ref:"s1", target_id:"E1", what:"Strike" },
  { actions:1, kind:"move", ref:"Step", what:"Step" },
]}, { S1:"claw1", E1:"k" });
check("'Basic'/'Trip' stays a Trip on e1", plan.steps[0].kind === "basic" && plan.steps[0].ref === "trip" && plan.steps[0].target_id === "E1");
check("'s1' stays a Strike", plan.steps[1].kind === "strike" && plan.steps[1].ref === "S1");
check("'Step' stays a Step", plan.steps[2].ref === "step");

console.log("== 9. A request that fails or hangs ==");
const reply = { content:[{ type:"tool_use", name:"propose_turn", input:{ intent:"Bite", morale:"press the attack", narration:"n", reasoning:"r", steps:[{ actions:1, kind:"other", ref:"", what:"Bite" }] } }] };
let calls = [];
globalThis.fetch = async (url, init) => {
  calls.push(init);
  if (calls.length === 1) return { ok:false, status:529, headers:{ get: (h) => h === "retry-after" ? "0" : null }, json: async () => ({ error:{ message:"Overloaded" } }) };
  return { ok:true, status:200, json: async () => reply };
};
const p = await m.askClaude("hi", {}).catch(e => ({ error: e.message }));
check("an overloaded API is retried once, then the plan comes through", calls.length === 2 && p.intent === "Bite");
check("each request can be cancelled (it has a time limit)", calls.every(c => c.signal));
calls = [];
globalThis.fetch = async () => { calls.push(1); return { ok:false, status:529, headers:{ get:()=>"0" }, json: async () => ({ error:{ message:"Overloaded" } }) }; };
let err = await m.askClaude("hi", {}).catch(e => e.message);
check("…but only once", calls.length === 2 && err.includes("529"));
globalThis.fetch = async () => { const e = new Error("aborted"); e.name = "AbortError"; throw e; };
err = await m.askClaude("hi", {}).catch(e => e.message);
check("a request that runs out of time says so", err.includes("didn't answer within"));
check("10. the missing-key message names PF2e Vizier", readFileSync(ADVISOR, "utf8").includes("Configure Settings → PF2e Vizier.") && !readFileSync(ADVISOR, "utf8").includes("→ PF2e Monster Advisor"));

console.log("== 11. The private store is read once, not every time ==");
m.Store._cache = null; settingsGets = 0; clones = 0;
for (let i = 0; i < 50; i++) { m.Store.orders("demonBase"); m.Store.ignoredPCs(); m.Store.reactionOverrides("k"); }
check("150 reads: one parse, one copy", settingsGets === 1 && clones === 1);
await m.Store.setOrders("demonBase", "Guard the Tar Root");
check("a write is seen by the next read", m.Store.orders("demonBase") === "Guard the Tar Root" && settingsGets === 1);
check("…and saved to the browser", store.v.w.orders.demonBase === "Guard the Tar Root");

console.log("== 12–13. Recent chat ==");
const msg = (i, extra = {}) => ({ timestamp: i, speaker:{ alias:`P${i}` }, content:`<p>line ${i}</p>`, flags:{}, ...extra });
const contents = [];
for (let i = 1; i <= 3000; i++) contents.push(msg(i));
contents.push(msg(3001, { flags:{ "pf2e-vizier":{ vizier:true } }, content:"<p>Reaction check: An enemy is about to attack Kyra.</p>" }));
contents.push(msg(3002, { whisper:["gm"] }));
let reads = 0;
game.messages.contents = new Proxy(contents, { get(t, k) { if (/^\d+$/.test(String(k))) reads++; return t[k]; } });
const lines = m.recentChat({ _stats:{ createdTime: 0 } });
check("the last 12 public lines, oldest first", lines.length === 12 && lines[0].includes("line 2989") && lines[11].includes("line 3000"));
check("Vizier's own reaction-check line isn't sent back to Claude", !lines.some(l => l.includes("Reaction check")));
check("only the end of a 3,000-message log is read", reads < 30);
game.messages.contents = [];

console.log("== 14. Party Reactions saves in one write ==");
actorsById.s = { ...kyraActor, id:"s", name:"Seelah", items: Object.assign([], { get(){ return null; } }) };
FakeDialog.wait = async () => "reset";
store.sets = 0;
await m.reactionsPanel();
check("resetting two characters is one save", store.sets === 1);
delete actorsById.s;

console.log(ok ? "\nALL PASS" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
