# Engine conformance

`cases.json` is run by every FlowGraph runtime: the TypeScript engine (`src/conformance.test.ts`) and Gem's Luau engine (Gem's `FlowConformanceTest`). Each must reproduce every case's `expect`.

## The test host

Every runtime implements the same test host. Its nodes:

| Node | Kind | Behaviour |
|---|---|---|
| `Go` | event, outputs `out`, `n` (number) | fires on `{ "go": n }` |
| `Cmd` | event, param `name`, outputs `out`, `n` | fires on `{ "cmd": name, "n"?: number }` when the names match |
| `Log` | action, inputs `in`, `v`; params `text`, `v` (number, 0) | logs `text` followed by `v` written as JavaScript would write it (`String(v)`), or nothing for null |
| `Count` | action | `state.n += 1`, `setOutput("n", state.n)` |
| `Boom` | action | throws `bang` |

The host's clock starts at 0. `random()` returns 0.5 until a `random` step changes it.

## Steps

| Step | Effect |
|---|---|
| `{"go": n}` | dispatches the go event |
| `{"cmd": name, "n"?: v}` | dispatches the cmd event |
| `{"advance": ms}` | moves the clock, then runs due timers in the order they were scheduled |
| `{"random": v}` | sets what `random()` returns |
| `{"start": [node, pins, values]}` | calls `engine.start` |
| `{"read": [node, pin]}` | appends `engine.read(...)` to `reads`; null if the node or pin doesn't exist |

## Expected results

- **Edges:** written `"a.out>b.in"` and given the ids `e1`, `e2`, ... in order.
- **Node params:** each node's defaults, overlaid with the params given in the case.
- **Trace entries:** `n:<node>`, `e:<edge>`, or `x:<node>:<message>`. A thrown error's message is written `!`, because each language words it differently.
- **`traceTail: k`:** keeps only the last k trace entries.
