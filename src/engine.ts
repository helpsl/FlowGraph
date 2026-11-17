import type { FlowEdge, FlowGraph, FlowNode, ParamValue, TraceEvent } from './graph'
import type { NodeSpec } from './spec'

// Guards against graphs that loop forever (e.g. a Sequence wired into itself).
export const MAX_STEPS = 500
export const MAX_DATA_DEPTH = 32

// What every node's behaviour gets. V is the host's value type (what travels
// on data wires); hosts extend the context with their own fields (r20: host,
// level; Gem: the device).
export interface BaseCtx<V = unknown> {
  node: FlowNode
  entry: string                                  // which exec input fired
  input(name: string): V                         // wired value, else same-named param
  param(name: string): ParamValue
  state: Record<string, number | boolean>        // this node's persistent state
  vars: Record<string, number>
  setOutput(name: string, value: V): void
  error(message: string): void
  now(): number                                  // ms
  random(): number                               // [0, 1)
}

// Exec output pin(s) to continue from, in order; null stops this path.
export type RunResult = string | string[] | null | { delayMs: number; pin: string }

// A node spec plus its behaviour. Methods (not properties) so that generic
// nodes written against BaseCtx fit any host's richer context.
export interface NodeDef<C = BaseCtx<any>, E = never> extends NodeSpec {
  // Event nodes: which exec output fires for an event, plus data outputs.
  match?(node: FlowNode, ev: E): { pin: string; values: Record<string, unknown> } | null
  run?(ctx: C): RunResult
  // Pure data nodes are evaluated on demand when something reads their output.
  evaluate?(ctx: C): Record<string, unknown>
  // Extra static checks shown as warnings in the editor.
  check?(node: FlowNode): string | null
}

// Persistent interpreter state; plain JSON so a host can keep it anywhere.
// Hosts may store more fields on the same object (r20: disabledZones).
export interface EngineState {
  vars: Record<string, number>
  nodes: Record<string, Record<string, number | boolean>>
}

export interface EngineOptions<C> {
  state?: EngineState                            // mutated in place
  trace?(e: TraceEvent): void
  now?(): number
  random?(): number
  schedule?(fn: () => void, ms: number): void    // for Delay
  extend?(base: BaseCtx<any>): C                 // adds the host's context fields
}

interface Frame { outputs: Map<string, Record<string, unknown>> }
interface Work { node: string; pin: string; edge?: string }

const key = (node: string, pin: string) => `${node}\u0000${pin}`

export class FlowEngine<C extends BaseCtx<any> = BaseCtx, E = never> {
  private nodes = new Map<string, FlowNode>()
  private outgoing = new Map<string, FlowEdge[]>()
  private incoming = new Map<string, FlowEdge>()
  readonly state: EngineState
  private defs: Record<string, NodeDef<C, E>>
  private opts: EngineOptions<C>
  private trace: (e: TraceEvent) => void

  constructor(graph: FlowGraph, defs: Record<string, NodeDef<C, E>>, opts: EngineOptions<C> = {}) {
    this.defs = defs
    this.opts = opts
    this.state = opts.state ?? { vars: {}, nodes: {} }
    this.trace = opts.trace ?? (() => {})
    for (const n of graph.nodes) this.nodes.set(n.id, n)
    for (const e of graph.edges) {
      const k = key(e.from.node, e.from.pin)
      const list = this.outgoing.get(k) ?? []
      list.push(e)
      this.outgoing.set(k, list)
      // Data inputs take a single wire; exec inputs may have many but are never pulled.
      if (!this.incoming.has(key(e.to.node, e.to.pin))) this.incoming.set(key(e.to.node, e.to.pin), e)
    }
  }

  // Offers the event to every event node; each match runs from its pin.
  dispatch(ev: E) {
    for (const node of this.nodes.values()) {
      const m = this.defs[node.type]?.match?.(node, ev)
      if (!m) continue
      this.start(node.id, [m.pin], m.values)
    }
  }

  // Runs from a node's exec outputs, with its data outputs set to `values`.
  start(nodeId: string, pins: string[], values: Record<string, unknown> = {}) {
    const frame: Frame = { outputs: new Map([[nodeId, values]]) }
    this.trace({ kind: 'node', node: nodeId })
    this.execute(this.targets(nodeId, pins), frame)
  }

  // Reads a data node's output now (hosts that sample signals every tick).
  read(nodeId: string, pin: string): unknown {
    return this.pull(nodeId, pin, { outputs: new Map() }, 0)
  }

  private targets(nodeId: string, pins: string[]): Work[] {
    return pins.flatMap(p => (this.outgoing.get(key(nodeId, p)) ?? []).map(e => ({ node: e.to.node, pin: e.to.pin, edge: e.id })))
  }

  private execute(initial: Work[], frame: Frame) {
    const stack = [...initial].reverse()
    let steps = 0
    while (stack.length) {
      const w = stack.pop()!
      if (++steps > MAX_STEPS) {
        this.trace({ kind: 'error', node: w.node, message: `Stopped after ${MAX_STEPS} steps — is there a loop?` })
        return
      }
      if (w.edge) this.trace({ kind: 'edge', edge: w.edge })
      const node = this.nodes.get(w.node)
      const def = node && this.defs[node.type]
      if (!node || !def?.run) continue
      this.trace({ kind: 'node', node: node.id })

      let result: RunResult
      try {
        result = def.run(this.ctx(node, w.pin, frame, 0))
      } catch (err) {
        this.trace({ kind: 'error', node: node.id, message: String(err) })
        continue
      }
      if (result === null) continue
      if (typeof result === 'object' && !Array.isArray(result)) {
        const { delayMs, pin } = result
        if (!this.opts.schedule) { this.trace({ kind: 'error', node: node.id, message: 'This host cannot delay' }); continue }
        this.opts.schedule(() => this.execute(this.targets(node.id, [pin]), frame), delayMs)
        continue
      }
      // Reverse so the first output's whole subtree runs before the next output.
      const next = this.targets(node.id, Array.isArray(result) ? result : [result])
      for (let i = next.length - 1; i >= 0; i--) stack.push(next[i])
    }
  }

  private pull(nodeId: string, pin: string, frame: Frame, depth: number): unknown {
    const node = this.nodes.get(nodeId)
    const def = node && this.defs[node.type]
    if (!node || !def) return null
    if (def.evaluate) {
      if (depth > MAX_DATA_DEPTH) {
        this.trace({ kind: 'error', node: nodeId, message: 'Data wires form a loop' })
        return null
      }
      this.trace({ kind: 'node', node: nodeId })
      try {
        return def.evaluate(this.ctx(node, '', frame, depth + 1))[pin] ?? null
      } catch (err) {
        this.trace({ kind: 'error', node: nodeId, message: String(err) })
        return null
      }
    }
    // Exec/event nodes expose the values they produced earlier in this run.
    return frame.outputs.get(nodeId)?.[pin] ?? null
  }

  private ctx(node: FlowNode, entry: string, frame: Frame, depth: number): C {
    const state = (this.state.nodes[node.id] ??= {})
    const base: BaseCtx<unknown> = {
      node, entry, state,
      vars: this.state.vars,
      param: name => node.params[name],
      input: name => {
        const e = this.incoming.get(key(node.id, name))
        if (e) {
          this.trace({ kind: 'edge', edge: e.id })
          return this.pull(e.from.node, e.from.pin, frame, depth)
        }
        return node.params[name] ?? null
      },
      setOutput: (name, value) => {
        frame.outputs.set(node.id, { ...frame.outputs.get(node.id), [name]: value })
      },
      error: message => this.trace({ kind: 'error', node: node.id, message }),
      now: () => this.opts.now ? this.opts.now() : Date.now(),
      random: () => this.opts.random ? this.opts.random() : Math.random(),
    }
    return this.opts.extend ? this.opts.extend(base) : base as C
  }
}
