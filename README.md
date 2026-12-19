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

## Using it

The package is built JavaScript with its types (`dist/`), so an app's own compiler settings, JSX runtime included, never reach FlowGraph's code. React is a peer dependency: the app provides it, and only `flowgraph/editor` needs it.

- From a release: each GitHub release (tag `v1.2.3`) has the package attached as `flowgraph-1.2.3.tgz`. Install it by its URL (`npm install https://github.com/helpsl/FlowGraph/releases/download/v1.2.3/flowgraph-1.2.3.tgz`), or unpack it into the app, as spider-net does (`scripts/update-flowgraph.ts` there).
- From a checkout: link it (`"flowgraph": "file:../FlowGraph"`) and run `npm run build` here after each change. With Vite, dedupe React (`resolve.dedupe: ['react', 'react-dom']`), since this folder has its own dev copy.

`npm run build` builds the package into `dist/`; `npm test` runs the core tests and the conformance cases; `npm run typecheck` runs tsc. The Build workflow runs all three on main, and attaches the package to each release.

## Conformance

`conformance/cases.json` holds engine cases that every runtime must reproduce exactly: the log, the variables, the reads and the full trace.
- The TypeScript engine runs them in `src/conformance.test.ts`.
- Gem's Luau port runs them in `FlowConformanceTest`.

If you change the engine's behaviour, record the new expectations with `npm run conformance:update`, review the diff, and port the change to Gem. The cases and their test host are described in `conformance/README.md`.
