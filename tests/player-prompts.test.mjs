// Run with: node tests/player-prompts.test.mjs
// Simulates the GM's client and two players' clients over a fake module socket:
// prompts reach the right players, passing auto-continues, declaring interrupts.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
const ADVISOR = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "advisor.js");

const hooks = {};
globalThis.Hooks = { once(n, f){ (hooks[n] ??= []).push(f); }, on(n, f){ (hooks[n] ??= []).push(f); } };
globalThis.CONST = { TOKEN_DISPOSITIONS: { HOSTILE:-1, FRIENDLY:1 }, TOKEN_DISPLAY_MODES: { HOVER:30, ALWAYS:50 } };
globalThis.MouseEvent = class { constructor(t, i){ Object.assign(this, i); } };
const notes = [];
globalThis.ui = { notifications: { info: (m)=>notes.push(m), warn(){} } };

// --- fake dialogs (one list for every "screen")
const dialogs = [];
class FakeDialog {
  constructor(opts){ this.opts = opts; this.listeners = []; this.closed = false; }
  render(){ this.owner = game.user.id; dialogs.push(this); }
  addEventListener(ev, fn){ if (ev === "close") this.listeners.push(fn); }
  close(){ if (this.closed) return; this.closed = true; const prev = game.user; game.user = users[this.owner]; this.listeners.forEach(f => f()); game.user = prev; }
  async click(action){ const prev = game.user; game.user = users[this.owner]; await this.opts.submit?.(action); game.user = prev; this.close(); }
}
globalThis.foundry = { applications: { api: { ApplicationV2: class {}, DialogV2: FakeDialog } }, utils: { deepClone: (o)=>JSON.parse(JSON.stringify(o)), randomID: () => Math.random().toString(36).slice(2, 12) } };

// --- users and a socket that delivers to every other client
const users = {
  gm: { id:"gm", name:"GM", isGM:true, active:true, settings:{}, targets:{ first:()=>null, *[Symbol.iterator](){} } },
  pk: { id:"pk", name:"Kyra's player", isGM:false, active:true },
  ps: { id:"ps", name:"Seelah's player", isGM:false, active:true },
};
const posted = [];
let m; // module under test
globalThis.game = { user: users.gm, world:{ id:"w" }, combat:null, messages:{ size:0 }, modules:{ get:()=>null },
  users: { filter: (fn) => Object.values(users).filter(fn) },
  socket: { emit(ch, msg) {
    const sender = game.user;
    for (const u of Object.values(users)) {
      if (u === sender || !u.active) continue;
      game.user = u; m.onSocketMessage(JSON.parse(JSON.stringify(msg))); game.user = sender;
    }
  } },
  settings:{ get:(mod,k)=> k==="store" ? store.v : undefined, set: async (mod,k,v)=>{ store.v = JSON.parse(JSON.stringify(v)); } },
  actors:{ get:(id)=>({ k: kyra.actor, c: champ.actor })[id] ?? null, filter:()=>[] } };
const store = {};
globalThis.ChatMessage = { create: async (d)=>posted.push(d) };

const react = (id, name, trigger) => ({ id, uuid:`Item.${id}`, name, _stats:{ modifiedTime:1 },
  system:{ actionType:{ value:"reaction" }, description:{ value:`<p><strong>Trigger</strong> ${trigger}</p>` } },
  toMessage: async () => posted.push({ card: name, by: game.user.id }) });
const pcActor = (id, name, owner, items, aura) => ({ id, name, type:"character", alliance:"party",
  system:{ attributes:{ hp:{ value:100, max:100 } } }, conditions:{ active:[] }, itemTypes:{ condition:[], effect:[] },
  items: Object.assign(items, { get: (iid) => items.find(i => i.id === iid) }), getReach(){ return 5; },
  auras: new Map(aura ? [["champions-aura", { radius: aura }]] : []),
  testUserPermission: (u, lvl) => lvl === "OWNER" && u.id === owner });
const tok = (id, name, actor, disp, x) => ({ id, name, actor, center:{ x, y:0 }, document:{ disposition:disp, hidden:false, elevation:0, actorId:id, displayName:0 },
  distanceTo(o){ return Math.round(Math.abs(this.center.x - o.center.x) / 5) * 5; } });
const kyra = tok("k", "Kyra", pcActor("k", "Kyra", "pk", [react("nd", "Nimble Dodge", "A creature targets you with an attack and you can see the attacker.")]), 1, 10);
const champ = tok("c", "Seelah", pcActor("c", "Seelah", "ps", [react("rs", "Retributive Strike", "An enemy damages your ally, and both are in your champion's aura.")], 15), 1, 0);
const log = [];
const strike = { type:"strike", slug:"claw", label:"Claw", item:{ isRanged:false },
  variants:[0,1,2].map(i => ({ roll: async (o)=>{ log.push(["strike", o.target.name]); return { degreeOfSuccess: 1 }; } })) };
const demon = tok("g", "Demon", { id:"g", name:"Demon", type:"npc", alliance:"opposition", system:{ attributes:{ hp:{ value:200, max:200 } }, actions:[strike] },
  getReach(){ return 10; }, conditions:{ active:[] }, itemTypes:{ condition:[] }, items:{ get:()=>null } }, -1, 15);
globalThis.canvas = { scene:{ id:"s" }, tokens:{ placeables:[champ, kyra, demon], controlled:[], get:(id)=>[champ,kyra,demon].find(t=>t.id===id), setTargets(){} }, grid:{ measurePath:()=>({ distance:0 }) } };

const src = readFileSync(ADVISOR, "utf8") + "\nexport { onSocketMessage, TurnRunner, ReactionPrompts, reactionUsed };";
const TMP = join(tmpdir(), "advisor_prompts_test.mjs"); writeFileSync(TMP, src);
m = await import(pathToFileURL(TMP).href);
let ok = true; const check = (label, cond) => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); ok &&= !!cond; };
const tick = () => new Promise(r => setTimeout(r, 5));
const plan = () => ({ refs:{ S1:"claw", E1:"k" }, steps:[{ kind:"strike", ref:"S1", target_id:"E1", what:"Strike: Claw", actions:1 }] });
const opts = { reactionChecks:true, promptPlayers:true, autoContinueOnPass:true };
const openFor = (uid) => dialogs.filter(d => d.owner === uid && !d.closed);

console.log("== Prompts reach the right players ==");
let run = new m.TurnRunner(demon, plan(), opts);
await run.run();
check("run waits at the reaction check, nothing rolled", run.state === "waiting" && log.length === 0);
check("the GM's window says players are being asked", run.current.result.includes("Players are being asked"));
check("Kyra's player gets a prompt with Nimble Dodge", openFor("pk").length === 1 && openFor("pk")[0].opts.buttons.some(b => b.label === "Nimble Dodge"));
check("Seelah's player gets a prompt with Retributive Strike", openFor("ps").length === 1 && openFor("ps")[0].opts.buttons.some(b => b.label === "Retributive Strike"));
check("no prompt pops up on the GM's own screen", openFor("gm").length === 0);
check("prompt hides the monster's name (nameplate not visible)", openFor("pk")[0].opts.content.includes("An enemy is about to attack Kyra"));

console.log("== Everyone passes: the run carries on by itself ==");
await openFor("pk")[0].click("pass"); await tick();
check("after one pass, still waiting; GM sees who's deciding", run.state === "waiting" && run.current.result.includes("Kyra: no reaction") && run.current.result.includes("Seelah: deciding"));
await openFor("ps")[0].click("pass"); await tick();
check("after both pass, the Strike happens without the GM", run.state === "done" && log.length === 1);

console.log("== A player declares: the run is interrupted ==");
dialogs.length = 0; log.length = 0; posted.length = 0;
run = new m.TurnRunner(demon, plan(), opts);
await run.run();
await openFor("pk")[0].click("react:nd"); await tick();
check("the reaction's card is posted from the player's screen", posted.some(p => p.card === "Nimble Dodge" && p.by === "pk"));
check("the GM is notified", notes.some(n => n.includes("Kyra declares Nimble Dodge")));
check("the run stays stopped for the GM to resolve it", run.state === "waiting" && run.current.result.includes("Reaction declared") && log.length === 0);
await openFor("ps")[0].click("pass"); await tick();
check("…even after the other player passes", run.state === "waiting");
await run.continue(() => {});
check("Continue then performs the Strike", run.state === "done" && log.length === 1);

console.log("== One reaction per round ==");
dialogs.length = 0;
run = new m.TurnRunner(demon, plan(), opts);
await run.run();
check("Kyra already reacted: only Seelah is asked", openFor("pk").length === 0 && openFor("ps").length === 1);
await run.continue(() => {});
const startKyrasTurn = hooks.updateCombat[0];
await startKyrasTurn({ combatant: { actorId: "k", token: { object: kyra } }, previous: null, round: 2, turn: 0 }, { turn: 0 });
check("her reaction comes back when her turn starts", !m.reactionUsed.has("k"));

console.log("== GM override and closing ==");
dialogs.length = 0; log.length = 0;
run = new m.TurnRunner(demon, plan(), opts);
await run.run();
await run.continue(() => {});
check("GM can Continue without waiting for players", run.state === "done" && log.length === 1);
check("…which closes the players' prompts", openFor("pk").length === 0 && openFor("ps").length === 0);

console.log("== Closing with the X counts as passing ==");
dialogs.length = 0; log.length = 0;
run = new m.TurnRunner(demon, plan(), opts);
await run.run();
openFor("pk")[0].close(); openFor("ps")[0].close(); await tick();
check("both dismissed: the run carries on", run.state === "done" && log.length === 1);

console.log("== Offline players and settings ==");
dialogs.length = 0; log.length = 0; users.ps.active = false;
run = new m.TurnRunner(demon, plan(), opts);
await run.run();
check("Seelah's player is offline: not asked", openFor("ps").length === 0 && openFor("pk").length === 1);
await openFor("pk")[0].click("pass"); await tick();
check("Kyra passing doesn't auto-continue: Seelah's reaction is the GM's call", run.state === "waiting" && log.length === 0);
await run.continue(() => {}); users.ps.active = true;
dialogs.length = 0; log.length = 0;
run = new m.TurnRunner(demon, plan(), { ...opts, autoContinueOnPass:false });
await run.run();
await openFor("pk")[0].click("pass"); await openFor("ps")[0].click("pass"); await tick();
check("auto-continue off: waits for the GM even when everyone passes", run.state === "waiting");
await run.continue(() => {});
dialogs.length = 0;
run = new m.TurnRunner(demon, plan(), { ...opts, promptPlayers:false });
await run.run();
check("prompts off: no player dialogs", dialogs.length === 0 && run.state === "waiting");
await run.continue(() => {});

console.log("== Mob turns ==");
dialogs.length = 0; log.length = 0;
let gmDialogClosed = false;
run = new m.TurnRunner(demon, plan(), { ...opts, auto: { pickTarget:()=>null, confirmReaction: () => {
  let resolve; const result = new Promise(r => resolve = r);
  return { result, close: () => { gmDialogClosed = true; resolve(true); } };
} } });
const done = run.run(); await tick();
await openFor("pk")[0].click("pass"); await openFor("ps")[0].click("pass"); await tick(); await done;
check("everyone passes: the GM's mob dialog closes and the action goes ahead", gmDialogClosed && run.state === "done" && log.length === 1);

console.log("== Bad or stray messages are ignored ==");
const prompt = m.ReactionPrompts.start(demon, { attack:true, target:kyra }, [{ token:kyra, names:["Nimble Dodge"], reactions:[{ id:"nd", name:"Nimble Dodge" }] }], () => {});
m.ReactionPrompts.receive({ id:"nope", actorId:"k", declared:"x" });
m.ReactionPrompts.receive({ id:prompt.id, actorId:"someone-else", declared:"x" });
check("answers for unknown prompts or PCs change nothing", prompt.answers.size === 0);
m.ReactionPrompts.receive({ id:prompt.id, actorId:"k", declared:"x".repeat(500) });
check("declared text is capped", prompt.answers.get("k").length === 80);
m.ReactionPrompts.close(prompt);
game.user = users.pk; dialogs.length = 0;
m.onSocketMessage({ type:"ask", id:"z", text:"t", asks:[{ users:["ps"], actorId:"c", actorName:"Seelah", reactions:[] }] });
game.user = users.gm;
check("a player ignores prompts meant for someone else", dialogs.length === 0);

console.log(ok ? "\nALL PASS" : "\nSOME FAILED");
if (!ok) process.exitCode = 1;
