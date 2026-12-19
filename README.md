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
- `src/editor/`: the editor (`flowgraph/editor`) and its stylesheet (`flowgraph/editor/flow.css`). It is plain DOM, with no framework: see [The editor](#the-editor).
- `viewer/`: the flow viewer for live hosts (Gem): one script, `flow-viewer.js`, with the editor and its stylesheet inside.

## Using it

The package is built JavaScript with its types (`dist/`), so an app's own compiler settings never reach FlowGraph's code. It has no dependencies.

- From a release: each GitHub release (tag `v1.2.3`) has attached:
  - the package, `flowgraph-1.2.3.tgz`;
  - the viewer, `flow-viewer.js`, for a page that loads it with a script tag (see `viewer/main.ts`);
  - the editor's stylesheet, `flow.css`.

  Install the package by its URL (`npm install https://github.com/helpsl/FlowGraph/releases/download/v1.2.3/flowgraph-1.2.3.tgz`), or unpack it into the app, as spider-net does (`scripts/update-flowgraph.ts` there).
- From a checkout: link it (`"flowgraph": "file:../FlowGraph"`) and run `npm run build` here after each change.

`npm run build` builds the package into `dist/`; `npm test` runs the core tests and the conformance cases; `npm run typecheck` runs tsc. `npm run build:viewer` builds the viewer into `dist-viewer/`. The Build workflow runs all of them on main, and attaches the package, the viewer and the stylesheet to each release.

## The editor

```ts
import { FlowEditor } from 'flowgraph/editor'
import 'flowgraph/editor/flow.css'

let graph = load()
const editor = new FlowEditor(document.getElementById('flow')!, {
  graph, specs, issues: validateGraph(graph, specMap(specs)), tracer,
  onChange(g, commit) {
    graph = g
    editor.update({ graph, issues: validateGraph(graph, specMap(specs)) })
    if (commit !== 'none') save(graph, commit)   // 'now', or 'later' while a field is typed in
  },
})
```

- `new FlowEditor(parent, options)` appends the editor (`editor.element`, a `.flow-editor`) to `parent`. Give it a size: it fills its box.
- The editor never changes the graph itself: it calls `onChange` with a new one, and shows what the host sends back with `update`.
- `update(options)` takes any of the options: the graph, the issues, `pinValues`, the specs, colours or entities. It redraws only what changed, so a field being typed in keeps its focus and caret, and an open list stays open.
- Options:
  - `specs`, the palette, in menu order;
  - `issues`, from `validateGraph`;
  - `tracer`, whose events flash the nodes and wires;
  - `pinColors`, the wire colours per value type (the legend's order);
  - `entities`, the choices for entity params;
  - `pinValues`, live values of data outputs, keyed `nodeId:pin`.
- `destroy()` removes it and stops its listeners.

## Conformance

`conformance/cases.json` holds engine cases that every runtime must reproduce exactly: the log, the variables, the reads and the full trace.
- The TypeScript engine runs them in `src/conformance.test.ts`.
- Gem's Luau port runs them in `FlowConformanceTest`.

If you change the engine's behaviour, record the new expectations with `npm run conformance:update`, review the diff, and port the change to Gem. The cases and their test host are described in `conformance/README.md`.
