# PF2e Monster Advisor

A GM-only window for Foundry VTT (v13–v14, PF2e) that asks Claude to suggest a monster's turn. Version 0.1.1, the "Advisor" stage: it suggests a turn, and you carry it out.

## What it does

- Opens automatically when a hostile NPC's turn starts (or press **Alt+M**, or run `game.monsterAdvisor.open()` in a macro).
- Saves a snapshot of the creature's situation every time it acts. On its next turn, the window shows **what changed**: damage taken, new conditions, PCs who moved, went down or appeared, and allies lost. Major changes are flagged.
- **Same plan** reuses last turn's plan with no Claude call, for when little has changed.
- **Ask Claude** sends the creature's real options (Strikes, actions, reactions, spells), what it can see, your notes, its plan from last turn and the list of changes. Claude replies with a numbered plan, a reaction to hold, its reasoning, an alternative, a morale state and a line of narration.
- **Whisper to me** posts the plan to chat for you only. **Post narration** posts the narration publicly, as you, so a monster's name the players don't know yet isn't revealed.

## Notes you can give it

- **Standing orders**: saved on the creature's world actor and shared by every copy. For example: "Fights to the death. Protects the Tar Root."
- **Fight notes**: saved on the current combat and shared by every monster. For example: "The Exemplar resists fire. Spore Spray is recharging."
- **This turn**: a one-off note for this turn only.

## What gets sent to Claude

Only this creature's own statblock, plus what it can perceive: visible tokens, distances, health described in bands like "badly wounded", visible conditions, who acts next, and the last 12 public chat messages. Whispers and GM-only rolls are never sent. In settings you can switch to "Everything" to also send exact PC HP, AC, saves and resistances.

## Settings (Configure Settings → PF2e Monster Advisor)

- **Claude API key**: stored only in your browser, and hidden from players.
- **Model**: Sonnet (recommended), Haiku (fastest and cheapest) or Opus (strongest).
- **What monsters know**: "observed" or "everything".
- **Table guidance**: your house style, sent with every request.
- **Open on hostile NPC turns**, **Ask automatically on major changes** (off by default) and **Include recent public chat**.

## Installing on The Forge

The Forge installs custom modules from a manifest URL:

1. Create a public GitHub repo named `pf2e-monster-advisor`.
2. In `module.json`, replace `notenoughheatsinks` in the three URLs with your GitHub username.
3. Make a release. Attach `module.json` and a `module.zip` of this folder, with `module.json` at the top level of the zip.
4. In Foundry, go to **Install Module** and paste `https://github.com/<you>/pf2e-monster-advisor/releases/latest/download/module.json`.

Or test it first in a local Foundry install by copying this folder into `Data/modules/`.

## Known limits (v0.1)

- It suggests; it doesn't move tokens or roll. The Mob Routine macro can do the rolling.
- Recharge abilities and prepared spell slots aren't tracked. Add those to Fight notes or This turn.
- It can't see walls or terrain. Mention cover, chokepoints and difficult terrain in notes.
- Not yet tested in a live game. If something breaks, check the browser console (F12) for lines starting with `pf2e-monster-advisor`.
