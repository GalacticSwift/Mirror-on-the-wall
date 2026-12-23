# Mirror on the Wall: game design

A first-person 2v4 asymmetrical horror game set in an enclosed mansion. Four survivors protect a relic. Two killers hunt them. **Killers have no visible body except in mirrors.** Bots fill every slot the player doesn't take.

This prototype leaves out the exorcist system, so there is no possession and no repelling.

## Match flow

1. **Menu:** side, class, length (5, 10 or 30 minutes).
2. **Placement phase**, with the match clock stopped. Killers walk the empty mansion and place their three body parts anywhere except the base. The phase ends when time runs out, or as soon as a human killer has placed all three and says they are ready. Anything still unplaced, including a bot partner's parts, is then placed at random. If no person plays a killer, the survivors get a 17 s briefing instead. Survivors cannot leave the base in this phase and killers cannot enter it. Survivors may already shop and take mirrors.
3. **Match:** the clock runs.
4. **Results.**

**Survivors win** when the clock reaches zero. **Killers win** when all four survivors are out at the same moment (dead or in purgatory), or when a killer delivers the relic to the altar in their lair.

## Mirrors

- **The Great Mirror** stands in the base and starts at 100% strength. It is the source of every other mirror: a shard costs 4%, a standing mirror 10%. Neither can be taken if the strength left is lower than its cost.
- Its strength protects the base. At 100%, killers in the base move at half speed and need 30 s to lift the relic. Both fade in a straight line to no slowdown and 10 s at 0%. Mirror glue repairs 15%, up to 100%.
- **Placed mirrors** show killers in real reflections and feed the survivors' map: a killer in front of an uncursed mirror appears as a red dot. Shards reach 8 m, standing mirrors 12 m, the Great Mirror 14 m.
- **Passages:** two standing mirrors that face each other in a clear line, up to 30 m apart and within 20° of straight on, become a passage. Killers can step from one to the other, once every 10 s. Cursed mirrors still work as passages.
- **Sabotage:** a killer can curse a placed mirror. It looks normal but no longer shows killers or feeds the map until a survivor cleanses it. Sabotaging the Great Mirror costs it 5%, once every 30 s per killer.

## Warnings

Survivors feel a killer coming in this order: a heartbeat from 22 m that speeds up from 60 to 170 beats per minute, distortion around the edge of the screen from 14 m, and footsteps only within 6 m.

## Combat, purgatory and revival

A killer's attack hits one survivor in front. The survivor gets a short burst of speed and the killer slows briefly. A stunned killer cannot act, drops the relic and is then immune to stuns for 3 s.

At zero health a survivor goes to **purgatory**: a sealed room with a 5-minute timer and one pedestal per puzzle, three on the first visit, four on the second, then five. Solving all of them revives the survivor in the base with 60 health. Running out of time is permanent death. A wrong answer costs 15 s and replaces the puzzle. Items and money are kept.

Puzzle types: candles (light them all), mirror beam (guide the light), liar statues (exactly one tells the truth), rune order (arrange by clues).

Bots take 30 to 70 s per puzzle, with a 15% chance per puzzle of losing another 60 s.

## Killers

| Killer | Ability | Body parts and what destroying them does |
|---|---|---|
| Phantom | **Phase dash:** up to 8 m forward, through walls | Shroud: a faint outline shows without mirrors. Feet: speed −20%. Eyes: sight −40%. |
| Butcher | **Frenzy:** 5 s of faster movement and attacks | Arm: damage −35%. Heart: frenzy lasts half as long. Legs: speed −20%. |
| Banshee | **Scream:** survivors within 15 m are revealed to the killers and their screens blur | Tongue: range halved. Ears: cannot hear survivors. Hands: lifts the relic and sabotages at half speed. |
| Doppelganger | **Disguise:** looks like a living teammate for 10 s and silences the warnings. Mirrors still show the truth. Attacking ends it. | Face: lasts half as long. Skin: no longer silences warnings. Legs: speed −20%. |

Destroying a part takes 5 s, alerts its owner when it starts and is permanent. Parts can be seen by everyone.

## Survivors

| Survivor | Role | Ability |
|---|---|---|
| Seer | Info | **Third eye:** shows both killers on the map for 3 s |
| Scavenger | Info | Tasks 35% faster. **Sense flesh:** points to the nearest body part for 6 s |
| Vigilante | Defender | **Shove:** stuns a killer just in front for 2 s |
| Warden | Defender | Traps and fake doors at half price. **Seal the base:** no killer can enter it for 8 s |

## Money and items

Five solo tasks (6 s, $40) and two two-person tasks (8 s, $90 each) are always up around the mansion. A two-person task only progresses while two survivors hold it. A finished task reappears elsewhere after 12 s.

The shop works anywhere in the base.

| Item | Price | Effect |
|---|---|---|
| Salt | $50 | Thrown up to 6 m, stuns a killer for 3 s. Carry one, buy two per match. |
| Medkit | $60 | Restores 50 health |
| Snare trap | $75 | Holds a killer for 5 s and reveals them |
| Fake door | $100 | Placed on a wall. A killer who touches it lands in a random maze and must find the exit, then returns to where they entered. Works once. |
| Mirror glue | $100 | Great Mirror +15%, used in the base |
| Silver dagger | $220 | Three uses, stuns for 6 s at close range |

## The satanic book

It lies on one of several lecterns. Reading takes 12 s and being hit interrupts it. Killers then lose their abilities, cannot curse mirrors and cannot use passages for 40 s. An active frenzy or disguise ends at once. The book returns on a different lectern 90 s after being read.

## The relic

It rests in the base. A killer lifts it (10 to 30 s, see above), then carries it at 55% speed to the altar in the lair. A carrier cannot attack or use abilities. Stunning the carrier drops it. A dropped relic can be picked up by a killer in 1.5 s or returned by a survivor in 2 s.

## Voices

Killers can speak. Survivors within 25 m hear a garbled, demonic growl and their screen fills with static, a red pulse and corrupted subtitles.
