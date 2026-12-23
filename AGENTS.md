# Working in this repo

A first-person browser horror prototype. Read `docs/design.md` for the rules of the game and `docs/backend-contract.md` for the module interfaces before changing anything.

- `js/config.js` holds every tunable number. `js/sim/` is the back end (rules, no graphics). `js/view/` is the front end.
- Plain ES modules. No dependencies, no build step, no TypeScript. Do not run `npm install`.
- `js/sim/` must stay deterministic: randomness only from `state.rng`, time only from `state.time`.
- Run `node --test` before you finish. Write the test for a rule before the rule.
- Change only the files your task lists. If the contract seems wrong or unclear, follow it as closely as you can and say so in your final message rather than changing it.
- Never skip or weaken a test to make it pass.
- Do not commit, push or switch branches. The coordinator does that.
- Two-space indentation, single quotes, semicolons, small functions, comments only where the reason isn't obvious.
