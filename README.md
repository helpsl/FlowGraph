# FlowGraph

Flow-diagram logic shared by r20 (Roll20 level scripting) and Gem (the Valkyrie's device logic).

- `src/graph.ts`: the persisted graph (nodes, edges, params). It is plain JSON and looks the same in every host.
- `src/spec.ts`: node specs (type, title, category, pins, params), also plain JSON. They are all the editor and validator need. A Luau host sends only these.
- `src/engine.ts`: `FlowEngine`, the interpreter. Hosts supply:
  - the node behaviours (`NodeDef`: match / run / evaluate);
  - a clock, a random source and a scheduler;
  - `extend` to add their own fields to each node's context.

  The engine guards against runaway exec loops and data loops.
- `src/validate.ts`: structural checks: unknown types, unset entities, bad wires, doubled data inputs.
- `src/tracer.ts`: fans runtime trace events out to the editor.
- `src/nodes/core.ts`: nodes every host gets: Branch, Once, Cooldown, Gate, Sequence, Delay, Chance, Get/Set Variable, Compare, Not.
- `src/editor/`: the React editor (`flowgraph/editor`) and its stylesheet (`flowgraph/editor/flow.css`). Hosts pass:
  - the palette (`specs`);
  - wire colours per value type;
  - an entity provider for entity params.

Consumers link it as `"flowgraph": "file:../FlowGraph"`. They must dedupe React in Vite (`resolve.dedupe: ['react', 'react-dom']`) because this folder has its own dev copy.

`npm test` runs the core tests and the conformance cases; `npm run typecheck` runs tsc.

## Conformance

`conformance/cases.json` holds engine cases that every runtime must reproduce exactly: the log, the variables, the reads and the full trace.
- The TypeScript engine runs them in `src/conformance.test.ts`.
- Gem's Luau port runs them in `FlowConformanceTest`.

If you change the engine's behaviour, record the new expectations with `npm run conformance:update`, review the diff, and port the change to Gem. The cases and their test host are described in `conformance/README.md`.
