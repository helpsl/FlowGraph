import { FlowEngine, type BaseCtx, type NodeDef } from './engine'
import type { FlowEdge, FlowNode, ParamValue, TraceEvent } from './graph'
import { CORE_NODES, EXEC_OUT } from './nodes/core'
import { defaultParams, specMap } from './spec'

// The conformance test host (conformance/README.md), shared by the TypeScript
// runner and the script that records expectations.

export type Step =
  | { go: number } | { cmd: string; n?: number } | { advance: number } | { random: number }
  | { start: [string, string[], Record<string, unknown>] } | { read: [string, string] }
export interface Case {
  name: string
  nodes: [string, string, Record<string, ParamValue>?][]
  edges: string[]
  steps: Step[]
  traceTail?: number
  expect?: Expect
}
export interface Expect { log: string[]; vars: Record<string, number>; reads: unknown[]; trace: string[] }

type Ev = { type: 'go'; n: number } | { type: 'cmd'; name: string; n: number }
type Ctx = BaseCtx<unknown> & { log: string[] }

const jsString = (v: unknown) => String(v)
const HOST: NodeDef<Ctx, Ev>[] = [
  { type: 'Go', title: 'Go', category: 'event', description: '', inputs: [], outputs: [EXEC_OUT, { name: 'n', type: 'number' }], params: [],
    match: (_n, ev) => ev.type === 'go' ? { pin: 'out', values: { n: ev.n } } : null },
  { type: 'Cmd', title: 'Cmd', category: 'event', description: '', inputs: [], outputs: [EXEC_OUT, { name: 'n', type: 'number' }],
    params: [{ name: 'name', kind: 'string', default: '' }],
    match: (node, ev) => ev.type === 'cmd' && ev.name === node.params.name ? { pin: 'out', values: { n: ev.n } } : null },
  { type: 'Log', title: 'Log', category: 'action', description: '', inputs: [{ name: 'in', type: 'exec' }, { name: 'v', type: 'number' }], outputs: [EXEC_OUT],
    params: [{ name: 'text', kind: 'string', default: '' }, { name: 'v', kind: 'number', default: 0 }],
    run: ctx => { const v = ctx.input('v'); ctx.log.push(`${ctx.param('text')}${v === null || v === undefined ? '' : jsString(v)}`); return 'out' } },
  { type: 'Count', title: 'Count', category: 'action', description: '', inputs: [{ name: 'in', type: 'exec' }],
    outputs: [EXEC_OUT, { name: 'n', type: 'number' }], params: [],
    run: ctx => { const n = (typeof ctx.state.n === 'number' ? ctx.state.n : 0) + 1; ctx.state.n = n; ctx.setOutput('n', n); return 'out' } },
  { type: 'Boom', title: 'Boom', category: 'action', description: '', inputs: [{ name: 'in', type: 'exec' }], outputs: [EXEC_OUT], params: [],
    run: () => { throw new Error('bang') } },
]
const DEFS = specMap<NodeDef<Ctx, Ev>>([...HOST, ...CORE_NODES])

export function runCase(c: Case): Expect {
  const nodes: FlowNode[] = c.nodes.map(([id, type, params]) =>
    ({ id, type, x: 0, y: 0, params: { ...(DEFS[type] ? defaultParams(DEFS[type]) : {}), ...(params ?? {}) } }))
  const edges: FlowEdge[] = c.edges.map((s, i) => {
    const [from, to] = s.split('>')
    const [fn, fp] = from.split('.'), [tn, tp] = to.split('.')
    return { id: `e${i + 1}`, from: { node: fn, pin: fp }, to: { node: tn, pin: tp } }
  })
  const log: string[] = [], trace: string[] = [], reads: unknown[] = []
  const timers: { at: number; seq: number; fn: () => void }[] = []
  let clock = 0, rnd = 0.5, seq = 0
  const fmt = (e: TraceEvent) => e.kind === 'node' ? `n:${e.node}` : e.kind === 'edge' ? `e:${e.edge}`
    : `x:${e.node ?? ''}:${e.message === 'Error: bang' ? '!' : e.message}`
  const engine = new FlowEngine<Ctx, Ev>({ nodes, edges }, DEFS, {
    trace: e => trace.push(fmt(e)),
    now: () => clock,
    random: () => rnd,
    schedule: (fn, ms) => { timers.push({ at: clock + ms, seq: seq++, fn }) },
    extend: base => ({ ...base, log }),
  })
  for (const s of c.steps) {
    if ('go' in s) engine.dispatch({ type: 'go', n: s.go })
    else if ('cmd' in s) engine.dispatch({ type: 'cmd', name: s.cmd, n: s.n ?? 0 })
    else if ('random' in s) rnd = s.random
    else if ('start' in s) engine.start(s.start[0], s.start[1], s.start[2])
    else if ('read' in s) reads.push(engine.read(s.read[0], s.read[1]) ?? null)
    else if ('advance' in s) {
      clock += s.advance
      for (;;) {
        const due = timers.filter(t => t.at <= clock).sort((a, b) => a.at - b.at || a.seq - b.seq)[0]
        if (!due) break
        timers.splice(timers.indexOf(due), 1)
        due.fn()
      }
    }
  }
  return { log, vars: { ...engine.state.vars }, reads, trace: c.traceTail ? trace.slice(-c.traceTail) : trace }
}
