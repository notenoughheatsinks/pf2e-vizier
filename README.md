# PF2e Vizier: Monster Advisor

A GM-only window for Foundry VTT (v13–v14, PF2e) that asks Claude to suggest a monster's turn. Version 0.2: it suggests a turn, and you carry it out.

## What it does

- Opens automatically when a hostile NPC's turn starts. You can also press **Alt+M**, or run `game.monsterAdvisor.open()` in a macro.
- Saves a snapshot of the board when each monster's turn **ends**, whether or not you asked Claude for that turn. On the monster's next turn, the window shows **what changed since then**: damage, conditions, PCs who moved, entered or left its reach, dropped, or vanished from sight. Important changes are flagged.
- **Same plan** reuses last turn's plan with no Claude call. It's turned off, with the reason shown, when something important changed, the action count is different, or a PC that plan targeted is down or gone.
- **Ask Claude** sends the creature's real options, what it can perceive, your notes, last turn's plan and the list of changes. Claude replies with a numbered plan, a reaction to hold, its reasoning, an alternative, a morale state and a line of narration. Every field is checked before it's shown, and the window warns you if the plan uses more actions than the creature has.
- **Whisper to me** posts the plan to you only. **Post narration** posts the narration publicly, under your name, so a monster's name the players don't know yet isn't revealed.
- If you switch to another creature while Claude is thinking, the reply is still filed under the creature that asked, and you get a notice when it's ready.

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

Orders, notes, plans and snapshots are stored **only in your browser** (Foundry client storage). They're never written to actors or the combat, so players' browsers never receive them. The last ten encounters are kept. The flip side: they don't follow you to a different browser or computer.

## What gets sent to Claude

- This creature's own statblock.
- What it can perceive of **the combatants in the current encounter** (or tokens within 240 ft when there's no encounter): distance, health described in bands like "badly wounded", and visible conditions. Allies get the same level of detail.
- Invisible, undetected and unnoticed PCs show as "unknown" for position and health. Hidden PCs get a rough distance.
- Who acts next.
- Up to 12 **public** chat messages **from this scene since the encounter began**. Whispers, blind rolls and GM rolls are never sent.

In settings you can switch to "Everything" to also send exact PC HP, AC, saves and resistances.

## Settings (Configure Settings → PF2e Vizier)

- **Claude API key**: stored only in your browser, and hidden from players.
- **Model**: Sonnet (recommended), Haiku (fastest and cheapest) or Opus (strongest).
- **What monsters know**: "observed" or "everything".
- **Table guidance**: your house style, sent with every request.
- **Open on hostile NPC turns**, **Ask automatically on major changes** (off by default) and **Include recent public chat**.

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

## Also in this repo

`macros/` holds the **Mob Routine** macros (Setup and Run): per-creature routines that roll Strikes with the multiple attack penalty and damage, and post ability cards.

## Known limits

- It suggests; it doesn't move tokens or roll.
- Recharge abilities and prepared spell slots aren't tracked. Add those to Fight notes or This turn.
- It can't see walls, terrain or special senses. Mention cover, chokepoints and senses in notes.
- Turn-end snapshots are recorded only when the turn advances in the combat tracker on your client.
- Not yet tested in a live game. If something breaks, check the browser console (F12) for lines starting with `pf2e-vizier`.
