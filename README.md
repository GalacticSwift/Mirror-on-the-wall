# Mirror on the Wall

A browser prototype of a 2v4 asymmetrical horror game. Two killers, four survivors, one mansion. The killers have no visible body: the only way to see one is in a mirror.

Play either side in first person. Bots fill the other five places.

## Play it locally

You need [Node.js](https://nodejs.org) 20 or newer. There is nothing to install.

```bash
node tools/serve.js
```

Then open <http://localhost:8080>. Any other static file server works too. Opening `index.html` straight from disk does not, because browsers block modules there.

## The two sides

**Survivors** win by lasting until the clock runs out. Earn money from tasks, break mirrors off the Great Mirror and place them around the house, destroy the killers' hidden body parts, and read the satanic book to silence their powers. If you fall you wake in purgatory, with five minutes to solve a set of logic puzzles. Solve them and you are back. Fail and you are dead.

**Killers** win by putting all four survivors out at the same moment, or by carrying the relic from the base to the altar in the crypt. Before the match starts, each killer hides three body parts. Every one that is found costs them something: speed, sight, damage or part of their ability.

A survivor's warnings come in order: a heartbeat that quickens, then distortion around the edge of the screen, then footsteps when a killer is almost on top of you.

## Controls

| Key | Action |
|---|---|
| W A S D, mouse | Move and look |
| Shift | Sprint (survivors) |
| Hold E | Work, read, destroy, lift, curse, step through a mirror |
| Click | Attack, or use the selected item |
| 1 to 8, wheel | Choose an item |
| Q | Ability |
| Tab | Map |
| B | Shop, in the base |
| V | Speak (killers) |
| Esc | Pause |

## How it is put together

- `js/config.js`: every number that can be tuned
- `js/sim/`: the rules, with no graphics. The same seed and the same commands always give the same match
- `js/sim/bots/`: the bots, which act through the same commands as a player
- `js/view/`, `js/main.js`: everything you see and hear
- `docs/design.md`: the rules in full
- `docs/backend-contract.md`: how the two halves talk to each other

```bash
node --test
```

```bash
node tools/simulate.js 200
```

The first runs the tests. The second plays 200 matches between bots and reports how often each side wins.

## Not in this prototype

The exorcist system, online multiplayer, microphone input, touch controls, and finished art or animation. All models, textures and sounds are generated in code.

Three.js is included in `vendor/three/` under its MIT licence.
