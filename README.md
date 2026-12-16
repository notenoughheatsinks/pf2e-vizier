# PF2e Vizier: Monster Advisor

A GM-only window for Foundry VTT (v13–v14, PF2e) that asks Claude to suggest a monster's turn. Version 0.3: it suggests a turn, and with one click runs the rolls for you, pausing for anything you need to do by hand.

## What it does

- Opens automatically when a hostile NPC's turn starts. You can also press **Alt+M**, or run `game.monsterAdvisor.open()` in a macro.
- Saves a snapshot of the board when each monster's turn **ends**, whether or not you asked Claude for that turn. On the monster's next turn, the window shows **what changed since then**: damage, conditions, PCs who moved, entered or left its reach, dropped, or vanished from sight. Important changes are flagged.
- **Same plan** reuses last turn's plan with no Claude call. It's turned off, with the reason shown, when something important changed, the action count is different, or a PC that plan targeted is down or gone.
- **Ask Claude** sends the creature's real options, what it can perceive, your notes, last turn's plan and the list of changes. Claude replies with a numbered plan, a reaction to hold, its reasoning, an alternative, a morale state and a line of narration. Every field is checked before it's shown, and the window warns you if the plan uses more actions than the creature has. If the API is overloaded or rate-limited, Vizier tries once more; a request that hasn't answered in 2 minutes gives up with a message instead of spinning forever.
- **Whisper to me** posts the plan to you only. **Post narration** posts the narration publicly, under your name, so a monster's name the players don't know yet isn't revealed.
- If you switch to another creature while Claude is thinking, the reply is still filed under the creature that asked, and you get a notice when it's ready.

## Running a plan (new in 0.3)

Press **Approve & run** under a plan, and Vizier works through the steps in order:

- **Strikes** roll against the planned target, with the multiple attack penalty applied automatically (agile included), then roll damage on a hit or crit (you can turn that off in settings).
- **Abilities** go through PF2e's own "use" path: they spend a use if they have a frequency and post their card. If the ability has a self-effect, apply it with the card's **Apply** button. Resolve saves and damage from the card as usual.
- **Spells** are cast through the creature's spellcasting entry, spending the slot or innate use, and post their card. If there's no slot or use left, the step is marked as not cast.
- **Trip, Grapple, Shove, Disarm, Reposition, Escape, Demoralize, Feint, Seek, Take Cover** and **Create a Diversion** (Gesture) roll through PF2e's own actions. Attack-trait ones use and raise the multiple attack penalty.
- **Stand**, **Drop Prone** and **Raise a Shield** apply their effects directly.
- **Movement** and anything else (Interact, Ready, Recall Knowledge, Sustain, or a step Claude couldn't tie to a real option) **pauses** with a note. Do it yourself, then press **Continue**.

If a planned target is down or gone when its step comes up, the run pauses. Target someone else and press **Continue** (later steps aimed at the same creature switch too), or **Skip** the step. If a melee Strike or Trip/Grapple/Shove target is out of reach, the run pauses with the distance; move the token and press **Continue** to try again. **Stop** ends the run. When the run finishes on the creature's own turn, **End turn** advances the tracker.

Roll dialogs are skipped during a run, whatever your PF2e dialog settings.

**Targets:** each step starts by clearing your targets, then targets exactly the creature that step is aimed at, so no roll, chat card or other module uses a target left over from an earlier step. When a step pauses for a new target, your targets are cleared so your next pick is deliberate, and the run clears them when it ends. A Strike or maneuver with no planned target pauses and asks, instead of using whatever happens to be targeted.

**Pacing:** Vizier waits 3 seconds between actions (setting: **Pause between actions**), and between creatures in a mob turn.

**PF2e Workbench:** if Workbench's *Autoroll damage for strikes that hit* is on for the GM, Vizier leaves damage to Workbench instead of rolling it twice.

## Reaction checks (new in 0.4; player prompts in 0.5)

When a run or mob turn reaches an action a PC could react to, Vizier **stops and waits for you to press Continue**. It also posts a public chat line naming who can react, so players get the prompt too. Actions nobody can react to keep the normal pace.

- **Being attacked or damaged:** Nimble Dodge, Shield Block. Shield Block only counts while that PC's shield is raised and not broken.
- **An ally being hit:** Retributive Strike and other champion's-aura reactions use the champion's **current** aura size from their sheet, so Expand Aura counts and a switched-off aura doesn't. Vizier checks that both the ally and the monster are inside the aura, and notes whether the monster is also in the champion's reach (needed for the Strike part).
- **Moving or manipulating nearby, or a ranged attack:** Reactive Strike, checked against that PC's reach.
- **Spellcasting** and **saving throws** nearby.

Demoralize, Feint and other non-attacks don't set off reactions that need an attack. Movement is already a by-hand step: its pause lists who can react and asks their players, but it never carries on by itself, since you still move the token.

### Players declare their own reactions (new in 0.5)

At a reaction check, each eligible PC's **logged-in owner** gets a pop-up on their own screen, with a sound. For example: *"An enemy is about to attack Kyra. Kyra can react: [Nimble Dodge] [No reaction]"*.

- **Declaring** a reaction posts its card to chat and **interrupts the run**. Your window shows who declared what, so you can resolve it, then press **Continue**, or **Skip** if it stops the action.
- **If everyone asked passes,** the run continues by itself. Closing the pop-up counts as passing.
- **You can always Continue** without waiting for anyone, and that closes the players' pop-ups.
- **PCs with no one logged in,** and NPC allies, stay with you. If one of them could react, the run waits for you even when every player passes.
- **One reaction per round:** a PC who declares isn't asked again until their own turn starts. Everything resets when combat ends.
- **The turn moves on:** if you advance the combat tracker while a run is waiting (or mid-run), the run stops and any open prompts close, so a late answer can't make the creature act after its turn.

### Reaction Used effect (new in 0.6)

When a character declares a reaction, Vizier puts a **Reaction Used** effect on them (the PF2e reaction icon, shown on their token), so the whole table can see who has reacted. Vizier takes it off at the **start of that character's next turn**, and from everyone when the encounter ends.

- **What counts as declaring:** answering a Vizier prompt, or posting one of their reaction cards to chat during an encounter (from the sheet or a macro). That catches reactions players use without being asked.
- **Vizier respects it:** a character with the effect isn't checked or prompted until it comes off. Delete it by hand to give a reaction back.
- **By hand:** the **Vizier: Toggle Reaction Used** macro marks or unmarks the selected tokens, monsters included. The effect is also in the **Vizier Effects** compendium, so you or your players can drag it onto a sheet.
- Vizier removes the effect itself rather than using a PF2e duration, because a round-based duration would clear it a turn early or late depending on initiative order. It shows as "unlimited" on the sheet for that reason.
- With two GMs logged in, only the active GM adds and removes it.

Settings: **Mark used reactions with an effect** and **Count reaction cards posted in chat** (both on by default). Reactions noticed in chat are still counted with the effect switched off; there's just nothing on the token.

Settings: **Ask players to declare reactions** and **Continue automatically when every player passes** (both on by default). The prompts use the module's own socket, so players need Vizier enabled too, which it is once it's active in the world.

**Party Reactions** (the shield button in the window, or the compendium macro) lists every PC's reactions, their Trigger lines, and what Vizier thinks triggers them. Tick or untick triggers, or set a range, to correct it. Your corrections are saved privately and used from then on. Each character is folded down to one line (click to open), and the list scrolls. Retired or dead PCs whose sheets you keep can be ignored from **Configure Settings → PF2e Vizier → Ignored characters**: they're left out of Party Reactions and never checked or prompted, and their corrections are kept if you bring them back. Reactions are read from the sheets locally, so **reaction checks cost no Claude tokens**.

Settings: **Reaction checks** (on by default) and **Announce reaction checks in chat** (on by default). The chat line shows the monster's name only if its nameplate is visible to players.

## Mob Routine: the same turn, every turn (new in 0.3)

For minions you don't need Claude for. The module includes a **Vizier Macros** compendium; drag these onto your hotbar or Stream Deck:

| Macro | What it does |
|---|---|
| **Vizier: Mob Routine Setup** | Select one token, then pick up to four steps its creature type repeats each turn: Strikes, abilities, spells, or basic actions like Trip and Demoralize. Also set default actions, targeting (nearest, spread out, random, or all on one PC) and whether to repeat steps to fill leftover actions. Every copy of that creature shares the routine. |
| **Vizier: Mob Turn** | Runs the routine for the creature whose turn it is (or the selected tokens), after asking how many actions to spend. |
| **Vizier: Mob Turn (1, 2 or 3 actions)** | Same, with no dialog. Make it one button press per turn. |
| **Vizier: Mob Turn (3 actions, end turn)** | Runs it, then advances the combat tracker. |
| **Vizier: Open Advisor** | Opens the Monster Advisor window. |
| **Vizier: Party Reactions** | Lists every PC's reactions and what triggers them; correct any Vizier got wrong. |
| **Vizier: Toggle Reaction Used** | Marks the selected tokens as having used their reaction, or gives it back. Removed automatically at the start of each creature's next turn. |

A mob turn uses the same runner as **Approve & run**, but it doesn't wait in a window. Each creature spends at most its own actions, so a slowed or stunned copy does less than the rest (the recap says why). Reaction checks pop up a small dialog (Continue or Skip this action). If a target is down or out of reach, it picks another enemy in reach; if there's none, it skips the step. A recap of hits, misses and anything skipped is whispered to you when several creatures acted or something was skipped.

From a macro or the console: `game.monsterAdvisor.mobSetup()`, `game.monsterAdvisor.mobRun(actions, { endTurn })`.

## Action counts

These follow PF2e's condition rules:

- **Stunned** with a duration means it can't act.
- **Stunned N** overrides slowed.
- **Paralyzed**, **petrified**, **unconscious** and **dying** mean it can't act.
- **Quickened** adds one action that Claude must flag as limited to what its source allows.

You can always change the action count yourself.

## Notes you can give it (private to you)

- **Standing orders**: shared by every copy of a creature. For example: "Fights to the death. Protects the Tar Root."
- **Fight notes**: shared by every monster in this combat. For example: "The Exemplar resists fire. Spore Spray is recharging."
- **This turn**: a one-off note for this turn only.

## Privacy

Orders, notes, Mob Routines, reaction corrections, plans and snapshots are stored **only in your browser** (Foundry client storage). They're never written to actors or the combat, so players' browsers never receive them. The last ten encounters are kept. The flip side: they don't follow you to a different browser or computer.

## What gets sent to Claude

- This creature's own statblock.
- What it can perceive of **the combatants in the current encounter** (or tokens within 240 ft when there's no encounter): distance, health described in bands like "badly wounded", and visible conditions. Allies get the same level of detail.
- Invisible, undetected and unnoticed PCs show as "unknown" for position and health. Hidden PCs get a rough distance.
- Who acts next.
- Up to 12 **public** chat messages **from this scene since the encounter began**. Whispers, blind rolls and GM rolls are never sent.

In settings you can switch to "Everything" to also send exact PC HP, AC, saves and resistances.

## Settings (Configure Settings → PF2e Vizier)

- **Claude API key**: stored only in your browser, and hidden from players.
- **Model**: Sonnet (recommended), Haiku (fastest and cheapest) or Opus (strongest). Sonnet 5.5 and Opus 5.5 don't accept a forced tool call, so Vizier asks them with `tool_choice: auto` and a strict tool schema instead; Haiku gets the forced call.
- **What monsters know**: "observed" or "everything".
- **Table guidance**: your house style, sent with every request.
- **Mark used reactions with an effect** and **Count reaction cards posted in chat**: see Reaction Used effect above.
- **Ignored characters**: a checklist of player characters for Vizier to leave out of reaction checks and Party Reactions (retired or dead PCs).
- **Open on hostile NPC turns**, **Ask automatically on major changes** (off by default), **Roll damage automatically on hits** (on by default; skipped when PF2e Workbench auto-rolls Strike damage), **Pause between actions** (3 seconds by default) and **Include recent public chat**.

## Installing

The Forge (or any Foundry host) installs from a manifest URL, which must be publicly downloadable:

1. Make a GitHub release. Attach `module.json` and a `module.zip` with `module.json` at the top level of the zip.
2. In Foundry, go to **Install Module** and paste `https://github.com/notenoughheatsinks/pf2e-vizier/releases/latest/download/module.json`.

While the repo is private, The Forge can't download it. Test locally by copying this folder into `Data/modules/pf2e-vizier/`, or make the repo public when you're ready.

## Releasing a new version

A GitHub Actions workflow (`.github/workflows/release.yml`) builds and publishes the release:

1. Bump `version` in `module.json` (for example to `0.2.1`) and commit.
2. Either tag and push (`git tag v0.2.1 && git push origin main v0.2.1`), or on GitHub go to **Releases → Draft a new release**, type `v0.2.1` as a new tag on `main`, and **Publish**.
3. The workflow checks that the tag matches the version, builds `module.zip`, and publishes a release with `module.json` and `module.zip` attached. In Foundry, **Check for Updates** then finds the new version.

## Development

Run the tests with `node tests/<name>.test.mjs` (api, executor, mob-routine, player-prompts, privacy-and-turns, reaction-effect, reactions, review-fixes). They load the module with mocked Foundry and PF2e objects. The **Tests** workflow runs them on every push.

The macro and effect compendiums are built from the JSON files in `packs-src/` by `node tools/build-packs.mjs` (after `npm install --no-save @foundryvtt/foundryvtt-cli`). The release workflow does this automatically.

## Known limits

- It doesn't move tokens yet; movement steps pause for you.
- It doesn't roll reactions.
- Recharge abilities and prepared spell slots aren't tracked. Add those to Fight notes or This turn.
- It can't see walls, terrain or special senses. Mention cover, chokepoints and senses in notes.
- Turn-end snapshots are recorded only when the turn advances in the combat tracker on your client.
- Not yet tested in a live game. If something breaks, check the browser console (F12) for lines starting with `pf2e-vizier`.
