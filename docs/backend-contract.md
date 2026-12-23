# Back-end contract

The back end is everything in `js/sim/`. It holds the rules of the game and knows nothing about graphics, sound, the DOM or the browser. The front end in `js/view/` reads the state and sends commands. This document is the agreement between the two. The rules themselves are in `docs/design.md`, and every number is in `js/config.js`.

## Ground rules

- Plain ES modules, Node 22 and modern browsers. No dependencies, no build step, no TypeScript. Use JSDoc for types.
- Deterministic: the only source of randomness is `state.rng`, and the only clock is `state.time`. Never use `Math.random`, `Date` or timers.
- State is one plain object, mutated in place. Everything in it except `rng` is JSON-safe (typed arrays in grids are allowed). Refer to other things by id, not by reference.
- Read numbers from `CONFIG`. Do not hard-code a tunable value.
- Anything the player should see or hear as a moment goes through `emit(state, event)`.
- Killers never earn money. Survivors never see a killer through this API except via `mirrorView`, `state.sightings`, `state.reveals` and `warningFor`.

## Space

- Positions are `{x, z}` in metres on a flat floor. `y` is up and only the front end cares about it.
- `yaw` is in radians. `yaw = 0` faces `-z`. Forward is `(-sin(yaw), -cos(yaw))`, right is `(cos(yaw), -sin(yaw))`. This matches Three.js's `rotation.y`.
- A **grid** is `{id, cols, rows, cell: 2, cells: Uint8Array}` with index `cz * cols + cx`. Cell values: `0` floor, `1` wall (blocks movement and sight), `2` low furniture (blocks movement, not sight). Outside the grid counts as wall. The centre of cell `(cx, cz)` is `((cx + 0.5) * 2, (cz + 0.5) * 2)`.
- A **zone** is a separate place with its own grid and its own coordinates: `mansion`, `maze:<fakeDoorId>`, `purgatory:<actorId>`. Things in different zones never interact, whatever their coordinates are.

## State

```js
state = {
  seed, rng, time,                 // time only goes up, including during placement
  phase,                           // 'placement' | 'match' | 'over'
  placementEndsAt,                 // state.time when placement is forced to end
  matchLength, clock,              // seconds; clock counts down during 'match' only
  playerId,                        // actor id of the human, or null for bots only
  zones: { [zoneId]: Zone },       // Zone = {id, kind: 'mansion'|'maze'|'purgatory', grid, entry?, exit?, pedestals?}
  map,                             // see "Map"
  actors: [Actor],                 // ids 's0'..'s3' then 'k0','k1'
  greatMirror: { x, z, yaw, integrity, sabotageReadyAt: {[killerId]: time} },   // integrity 0..100
  mirrors: [{ id, kind: 'shard'|'standing', x, z, yaw, cursed, ownerId }],
  passages: [{ a: mirrorId, b: mirrorId }],     // recomputed whenever mirrors change
  sightings: [{ killerId, mirrorId, x, z, until }],   // mirrorId may be 'great'
  reveals: [{ actorId, until, reason }],        // killers revealed to survivors, or survivors revealed to killers
  parts: [{ id, ownerId, type, x, z, destroyed }],
  tasks: [{ id, kind: 'solo'|'duo', name, spotId, x, z, active, progress, helpers: [actorId], respawnAt }],
  traps: [{ id, x, z, ownerId, armed }],
  fakeDoors: [{ id, x, z, yaw, ownerId, used }],
  book: { x, z, lecternId, available, respawnAt, weakenedUntil },
  relic: { x, z, where: 'home'|'carried'|'dropped', carrierId },
  baseSealedUntil,
  noises: [{ x, z, actorId, until }],           // recent survivor noise killers may hear
  events: [Event],                 // cleared at the start of every step
  result,                          // null, or {winner: 'survivors'|'killers', reason: 'time'|'wipe'|'relic', stats}
  nextId,                          // for makeId(state, prefix)
}

Actor = {
  id, side: 'survivor'|'killer', cls, name, isBot,
  zone, x, z, yaw, vx, vz,         // vx, vz = actual movement last step in m/s
  moving, sprinting,
  hp, maxHp,                       // killers have hp 1 and cannot be hurt
  status: 'alive'|'purgatory'|'dead',
  stunUntil, stunImmuneUntil, rootUntil,
  speedBoostUntil, slowUntil,      // after being hit, after landing a hit
  attackReadyAt, abilityReadyAt, abilityUntil,
  speakUntil, speakReadyAt,
  channel,                         // null or {kind, id, label, progress, duration} (seconds)
  stats,                           // counters for the results screen, see below

  // survivors
  stamina, money, items: {[itemKey]: count}, bought: {[itemKey]: count}, selected: itemKey|null,
  blurUntil, partHint: null | {partId, until},
  purgatory: null | { deadline, visits, puzzles: [Puzzle], botSolveAt: [time] },
  purgatoryVisits,

  // killers
  disguiseUntil, disguiseAs,       // survivor id being imitated
  passageReadyAt, carryingRelic,
  mazeReturn: null | {x, z, yaw},
}
```

`stats` for survivors: `{tasks, earned, mirrors, cleansed, parts, stuns, downs}` (mirrors placed, parts destroyed, killers stunned, times downed). For killers: `{hits, downs, sabotages, stunned}`.

`Command`, one per actor per step. Every field is optional, and a missing command means "stand still".

```js
Command = {
  moveX, moveZ,        // -1..1 in the actor's own frame: moveZ = 1 is forward, moveX = 1 is right
  yaw,                 // absolute facing
  sprint, interact,    // held down
  action,              // pressed this step: killers attack, survivors use the selected item
  ability, speak,      // pressed this step
  select,              // itemKey to hold
  buy,                 // itemKey, including 'shard' and 'standing'
  place,               // body part type, placement phase only
  ready,               // killer asks to end the placement phase early
  puzzle,              // {index, action} while in purgatory
}
```

`Event = {type, x?, z?, zone?, actorId?, targetId?, ...}`. `actorId` is who did it, `targetId` is who it happened to. So for `hit` and `down` the actor is the killer and the target the survivor; for `stun`, `trapSprung` and `mazeEntered` the actor is the survivor responsible and the target the killer; for `revive`, `death` and `mazeEscaped` the actor is the one it happened to. `taskDone` carries `helpers`, every survivor who was paid. Include `x`, `z` and `zone` whenever the event happens somewhere. Types: `hit`, `down`, `revive`, `death`, `stun`, `swing`, `itemUsed` (`item`), `itemFailed` (`item`, `reason`), `bought` (`item`), `buyFailed` (`item`, `reason`), `mirrorPlaced` (`mirrorId`), `mirrorCursed`, `mirrorCleansed`, `greatSabotaged`, `greatRepaired`, `passageUsed` (`fromId`, `toId`), `partPlaced`, `partAttacked` (`partId`, `ownerId`, when a channel on it starts), `partDestroyed` (`partId`, `ownerId`, `part`), `bookRead`, `bookReturned`, `taskDone` (`taskId`, `pay`), `trapPlaced`, `trapSprung`, `fakeDoorPlaced`, `mazeEntered`, `mazeEscaped`, `relicLifted`, `relicDropped`, `relicReturned`, `relicDelivered`, `ability` (`ability` = class key), `speak`, `puzzleSolved` (`index`), `puzzleWrong` (`index`), `phase` (`phase`), `over`.

## Modules

### `rng.js`
`createRng(seed)` → `{next(), range(a, b), int(n), chance(p), pick(array), shuffle(array)}`. `next()` is in `[0, 1)`, `int(n)` in `0..n-1`, `shuffle` returns a new array.

### `geometry.js`
All functions take a grid.
- `cellAt(grid, x, z)` → `{cx, cz}`; `cellValue(grid, cx, cz)`; `cellCentre(cx, cz)` → `{x, z}`
- `isWalkable(grid, cx, cz)`; `isOpen(grid, x, z, radius)`: a circle fits there without touching a solid cell
- `moveCircle(grid, x, z, dx, dz, radius)` → `{x, z}`: slides along walls, never tunnels, however large the step
- `raycast(grid, x, z, dirX, dirZ, max)` → `null | {dist, x, z, nx, nz}`: first **wall** hit, with the wall's outward normal
- `lineOfSight(grid, ax, az, bx, bz)`: blocked by value `1` only
- `distance(a, b)`, `angleTo(from, to)` (a yaw), `angleDiff(a, b)` in `-π..π`, `forward(yaw)` → `{x, z}`
- `inCone(from, yaw, to, range, fullAngleDegrees)`

### `path.js`
`findPath(grid, from, to, {radius} = {})` → `[{x, z}, ...]` or `null`. A* over walkable cells with eight directions, never cutting a corner. The first point is the first place to walk to, the last is `to`. If `to` is inside a solid cell, path to the nearest walkable cell. Must be fast enough for 6 bots replanning twice a second across the whole mansion.

### `map.js`
`createMansion()` → `Map`. Hand-designed and fixed, the same in every match.

```js
Map = {
  grid,                                   // id 'mansion', about 41 x 31 cells
  rooms: [{id, name, x0, z0, x1, z1}],    // metres, interior floor area
  baseRoomId: 'base', lairRoomId: 'lair',
  doors: [{id, cx, cz, x, z, axis}],      // one-cell doorways in walls. axis 'x' or 'z' = direction you walk through
  greatMirror: {x, z, yaw},               // against a base wall, facing into the room
  relicHome: {x, z}, altar: {x, z},       // base, lair
  survivorSpawns: [4 poses], killerSpawns: [2 poses],   // base, lair. pose = {x, z, yaw}
  lecterns: [{id, x, z, yaw}],            // at least 4, in different rooms, the library first
  taskSpots: [{id, x, z, kind}],          // at least 14 solo and 6 duo, spread out, none in the base or lair
  props: [{kind, cx, cz, yaw}],           // for every cell of value 2: 'table'|'bed'|'crate'|'bath'|'stove'|'pew'|'desk'
}
```
Helpers: `roomAt(map, x, z)` → room or `null`; `inBase(map, x, z)`; `inLair(map, x, z)`.

### `state.js`
`createState({seed, lengthMinutes, player, killers})`, `getActor(state, id)`, `makeId(state, prefix)`, `emit(state, event)`, `gridOf(state, actor)`, `livingSurvivors(state)`, `killers(state)`, `isStunned(state, actor)`, `isRooted(state, actor)`, `isWeakened(state)` (the book), `isActive(state, actor)` (status alive), `stun(state, killer, seconds, sourceId)`: respects immunity, cancels the channel, drops the relic, emits `stun`, returns whether it worked.

- `player` is `null` or `{side, cls}`. `killers` is an optional pair of class keys for testing.
- The four survivors are always one of each class. The player takes the actor with their class. The two killers are always different classes.

### `mirrors.js`, `senses.js`, `items.js`, `objectives.js`, `killers.js`, `survivors.js`, `relic.js`, `purgatory.js`, `combat.js`
Rules modules. Each may export any of these hooks, and `world.js` calls them:

- `init(state)`: once, at the end of `createMatch`
- `interactions(state, actor)` → `[Interaction]`: what this actor could do by holding E, whether or not it is in reach
- `complete(state, actor, interaction)`: the hold finished
- `hold(state, actor, interaction, dt)`: called every step instead of the normal timer when `interaction.shared` is true
- `update(state, dt)`: once per step, after all actors have moved

```js
Interaction = {
  kind, id,            // together they identify the target
  x, z, reach,         // reach defaults to the side's interactReach
  label,               // 'Destroy the Butcher\'s Heart'
  duration,            // seconds to hold
  priority,            // higher wins when several are in reach, default 0
  blocked,             // optional reason it cannot be done now, shown to the player
  shared,              // optional, the module tracks progress itself
}
```

**`mirrors.js`** also exports:
- `mirrorPose(state, actor, kind)` → `{x, z, yaw, valid, reason, links: mirrorId|null}`: where the mirror would go, 1.6 m in front, glass facing back towards the actor. `links` is the mirror it would form a passage with.
- `placeMirror(state, actor, kind)` → boolean; `takeFromGreat(state, actor, kind)` → boolean
- `findPassages(state)` → `[{a, b}]`
- `mirrorShows(state, mirror, x, z)`: is a point in front of the glass, within the cone and range, with a clear line of sight. `mirror` may be `'great'`.
- `mirrorView(state, survivor)` → `[{killerId, mirrorId}]`: killers this survivor could see right now in a reflection, by true mirror geometry (the line from the eye to the killer's mirrored position must cross the glass), with clear lines on both legs. Never via a cursed mirror.
- `liftDuration(state)`, `baseSpeedFactor(state)`, `repairGreat(state, amount)`
- `visibleKillers(state)` → `[{killerId, x, z, reason}]`: everything the survivors' map shows now, from `sightings` and `reveals`

**`senses.js`**
- `warningFor(state, survivor)` → `{distance, killerId, bpm, distortion, footsteps}`: from the nearest killer in the same zone. `bpm` 0 when out of range, otherwise 60 to 170. `distortion` and `footsteps` 0 to 1. A disguised Doppelganger with its Skin intact counts as not there.
- `canSee(state, viewer, target)`: same zone, sight range, cone, clear line. For killers, uses their sight factor. A survivor can only "see" a killer who is disguised (as a teammate) or a Phantom without its Shroud within 6 m.
- `hears(state, killer)` → recent noises this killer can hear
- `update(state, dt)`: records noises from sprinting survivors and those holding a task, part or book, each lasting 1 s

**`items.js`**: `priceFor(actor, itemKey)`, `canBuy(state, actor, itemKey)` → `{ok, reason}`, `buy(state, actor, itemKey)`, `useSelected(state, actor)`, `itemPose(state, actor, itemKey)` → pose with `valid` and `reason` for traps and fake doors. `update` springs traps and sends killers through fake doors. Survivors only buy inside the base. `shard` and `standing` go through `takeFromGreat`.

**`objectives.js`**: tasks and the book.

**`killers.js`**: `useAbility(state, killer)`, `placePart(state, killer, type)` → boolean, `partPose(state, killer)`, `partIntact(state, killer, type)`, `speedFactor`, `damageFor`, `attackCooldownFor`, `sightRange`, `hearingRange`, `handlingFactor` (each `(state, killer)`), `isDisguised(state, killer)`, `showsOutline(state, killer)` (Phantom without its Shroud).

**`survivors.js`**: `useAbility(state, survivor)`, `taskSpeedFactor(state, survivor)`.

**`relic.js`**: lifting, carrying, dropping, returning, delivering. `dropRelic(state, killer)`.

**`purgatory.js`** (no `interactions`: the front end opens puzzles itself and sends `puzzle` commands, which only count within `pedestalReach` of that pedestal): `sendToPurgatory(state, survivor)`, `applyPuzzle(state, survivor, {index, action})`. `update` handles the deadline, bots and revival.

**`combat.js`**: `attack(state, killer)`, `damage(state, survivor, amount, killerId)`.

### `interact.js`
`currentInteraction(state, actor)` → the best interaction in reach and roughly in front (within 70° either side), or `null`. `updateInteraction(state, actor, held, dt)`. Letting go, moving away, being hit or being stunned loses the progress. Killers cannot interact while carrying the relic, except to deliver it.

### `puzzles.js`
`PUZZLE_TYPES = ['candles', 'beam', 'statues', 'runes']`
- `createPuzzle(type, rng, level = 0)` → `{type, level, solved: false, data}`. JSON-safe and always solvable, never already solved.
- `applyAction(puzzle, action)` → `'ok' | 'solved' | 'wrong' | 'invalid'`. Mutates the puzzle. Solved puzzles reject everything as `'invalid'`.
- `isSolved(puzzle)`; `solve(puzzle)` → a list of actions that solves it from its current state
- `traceBeam(data)` → `{path: [{col, row}], hit}`, used by the front end to draw the beam

| Type | `data` | Actions |
|---|---|---|
| `candles` | `{size, lit: boolean[]}` | `{cell}` toggles it and its orthogonal neighbours. All lit solves it. |
| `beam` | `{cols, rows, source: {col, row, dir}, target: {col, row}, cells}`, each cell `null`, `{kind: 'mirror', turn: 0 or 1}` (`/` or `\`) or `{kind: 'block'}`; `dir` is `'n'`, `'e'`, `'s'` or `'w'` | `{cell}` flips a mirror. The beam reaching the target solves it. |
| `statues` | `{statues: [{name, text}]}`, exactly one statement true, exactly one statue consistent with that | `{choose}` a statue. A wrong choice returns `'wrong'`. |
| `runes` | `{order: [symbol], clues: [{text, ...}]}`, exactly one order satisfies every clue | `{swap: [i, j]}`, `{submit: true}`. Submitting a wrong order returns `'wrong'`. |

The answer must not be readable from `data` by name (no `answer` field). It must follow from the clues.

### `pocketRoom.js`
- `createMaze(rng, id)` → `Zone` of kind `maze` with `entry` pose and `exit: {x, z}`, sized by `CONFIG.maze`. The exit is always reachable and at least 12 cells of walking from the entry. A few loops, so it is not only dead ends.
- `createPurgatoryRoom(rng, id, count)` → `Zone` of kind `purgatory` with `entry` and `pedestals: [{x, z, yaw}]`, one per puzzle, all reachable and at least 3 m apart.

### `world.js`
- `createMatch({seed, lengthMinutes, player, killers})` → `state`
- `step(state, commands, dt = CONFIG.step)`: `commands` is `{[actorId]: Command}`

Order inside `step`: clear events, advance time and phase, then for each active actor apply select, buy, look, move, interact, action, ability, speak and place; then every module's `update`; then check for a winner. Once `phase` is `'over'`, `step` changes nothing.

### `bots/index.js`
`createBots(state)` → `{commands(state, dt)}` returning `{[actorId]: Command}` for every bot. Bots act only through commands and use only what a player in their place could know.

## Tests

`node --test` from the repo root runs everything in `tests/*.test.js`. Test behaviour through the public functions above. A rule that depends on a number should be checked against `CONFIG`, not a copied value.
