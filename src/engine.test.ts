import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { FlowEngine, type BaseCtx, type NodeDef } from './engine'
import type { FlowEdge, FlowNode, ParamValue, TraceEvent } from './graph'
import { CORE_NODES, EXEC_OUT } from './nodes/core'
import { defaultParams, specMap, toSpec } from './spec'
import { validateGraph } from './validate'

// A tiny host: one event node and one action that logs, plus the core nodes.
type Ev = { type: 'go'; n: number }
interface Ctx extends BaseCtx<unknown> { log: string[] }
const Go: NodeDef<Ctx, Ev> = {
  type: 'Go', title: 'On Go', category: 'event', description: '', inputs: [],
  outputs: [EXEC_OUT, { name: 'n', type: 'number' }], params: [],
  match: (_n, ev) => ev.type === 'go' ? { pin: 'out', values: { n: ev.n } } : null,
}
const Log: NodeDef<Ctx, Ev> = {
  type: 'Log', title: 'Log', category: 'action', description: '',
  inputs: [{ name: 'in', type: 'exec' }, { name: 'v', type: 'number' }], outputs: [EXEC_OUT],
  params: [{ name: 'text', kind: 'string', default: '' }, { name: 'v', kind: 'number', default: 0 }],
  run: ctx => { ctx.log.push(`${ctx.param('text')}${ctx.input('v') ?? ''}`); return 'out' },
}
const DEFS = specMap<NodeDef<Ctx, Ev>>([Go, Log, ...CORE_NODES])

function node(id: string, type: string, params: Record<string, ParamValue> = {}): FlowNode {
  return { id, type, x: 0, y: 0, params: { ...defaultParams(DEFS[type]), ...params } }
}
let edgeN = 0
const wire = (spec: string): FlowEdge => {
  const [from, to] = spec.split('>')
  const [fn, fp] = from.split('.'), [tn, tp] = to.split('.')
  return { id: `e${++edgeN}`, from: { node: fn, pin: fp }, to: { node: tn, pin: tp } }
}

function run(nodes: FlowNode[], edges: string[]) {
  const log: string[] = [], traces: TraceEvent[] = []
  const timers: { at: number; fn: () => void }[] = []
  let clock = 0, rnd = 0.5
  const engine = new FlowEngine<Ctx, Ev>({ nodes, edges: edges.map(wire) }, DEFS, {
    trace: e => traces.push(e),
    now: () => clock,
    random: () => rnd,
    schedule: (fn, ms) => { timers.push({ at: clock + ms, fn }) },
    extend: base => ({ ...base, log }),
  })
  return {
    engine, log, traces,
    go: (n = 0) => engine.dispatch({ type: 'go', n }),
    advance(ms: number) {
      clock += ms
      for (const t of timers.filter(t => t.at <= clock)) { timers.splice(timers.indexOf(t), 1); t.fn() }
    },
    setRandom(v: number) { rnd = v },
  }
}

describe('FlowEngine', () => {
  it('passes event values into the run', () => {
    const h = run([node('ev', 'Go'), node('l', 'Log', { text: 'n=' })], ['ev.out>l.in', 'ev.n>l.v'])
    h.go(7)
    assert.deepEqual(h.log, ['n=7'])
  })

  it('branches on data pulled through pure nodes', () => {
    const h = run([node('ev', 'Go'), node('c', 'Compare', { op: '>', b: 2 }), node('b', 'Branch'),
      node('y', 'Log', { text: 'big' }), node('n', 'Log', { text: 'small' })],
    ['ev.out>b.in', 'ev.n>c.a', 'c.result>b.cond', 'b.true>y.in', 'b.false>n.in'])
    h.go(1); h.go(5)
    assert.deepEqual(h.log, ['small0', 'big0'])
  })

  it('Once passes until reset; Gate opens and closes', () => {
    const h = run([node('ev', 'Go'), node('o', 'Once'), node('l', 'Log', { text: 'x' })], ['ev.out>o.in', 'o.out>l.in'])
    h.go(); h.go()
    assert.deepEqual(h.log, ['x0'])
    const g = run([node('ev', 'Go'), node('g', 'Gate', { startOpen: false }), node('l', 'Log', { text: 'x' })], ['ev.out>g.in', 'g.out>l.in'])
    g.go()
    assert.deepEqual(g.log, [])
    g.engine.start('ev', ['out'])                   // hosts can also start a run directly
    assert.deepEqual(g.log, [])
  })

  it('Cooldown uses the host clock; Chance the host random', () => {
    const h = run([node('ev', 'Go'), node('c', 'Cooldown', { seconds: 1 }), node('l', 'Log', { text: 'ok' }), node('b', 'Log', { text: 'no' })],
      ['ev.out>c.in', 'c.out>l.in', 'c.blocked>b.in'])
    h.go(); h.go(); h.advance(1000); h.go()
    assert.deepEqual(h.log, ['ok0', 'no0', 'ok0'])
    const r = run([node('ev', 'Go'), node('c', 'Chance', { percent: 30 }), node('p', 'Log', { text: 'p' }), node('f', 'Log', { text: 'f' })],
      ['ev.out>c.in', 'c.pass>p.in', 'c.fail>f.in'])
    r.setRandom(0.1); r.go(); r.setRandom(0.9); r.go()
    assert.deepEqual(r.log, ['p0', 'f0'])
  })

  it('Sequence finishes each branch first; Delay continues later with the event values', () => {
    const h = run([node('ev', 'Go'), node('s', 'Sequence'), node('a', 'Log', { text: 'a' }), node('a2', 'Log', { text: 'a2' }),
      node('b', 'Log', { text: 'b' }), node('d', 'Delay', { seconds: 2 }), node('late', 'Log', { text: 'late' })],
    ['ev.out>s.in', 's.then1>a.in', 'a.out>a2.in', 's.then2>b.in', 's.then3>d.in', 'd.out>late.in', 'ev.n>late.v'])
    h.go(3)
    assert.deepEqual(h.log, ['a0', 'a20', 'b0'])
    h.advance(2000)
    assert.deepEqual(h.log, ['a0', 'a20', 'b0', 'late3'])
  })

  it('variables persist in the state object', () => {
    const h = run([node('ev', 'Go'), node('s', 'SetVar', { name: 'k', mode: 'add', value: 2 }), node('l', 'Log', { text: 'k=' }), node('g', 'GetVar', { name: 'k' })],
      ['ev.out>s.in', 's.out>l.in', 'g.value>l.v'])
    h.go(); h.go()
    assert.deepEqual(h.log, ['k=2', 'k=4'])
    assert.deepEqual(h.engine.state.vars, { k: 4 })
    assert.equal(h.engine.read('g', 'value'), 4)
  })

  it('stops runaway exec loops and data loops, and reports them', () => {
    const h = run([node('ev', 'Go'), node('s', 'Sequence')], ['ev.out>s.in', 's.then1>s.in'])
    h.go()
    assert.ok(h.traces.some(t => t.kind === 'error' && /loop/.test(t.message)))
    const d = run([node('ev', 'Go'), node('n', 'Not'), node('b', 'Branch')], ['ev.out>b.in', 'n.result>n.value', 'n.result>b.cond'])
    d.go()
    assert.ok(d.traces.some(t => t.kind === 'error' && t.message === 'Data wires form a loop'))
  })

  it('reports a thrown node as an error trace instead of throwing', () => {
    const Boom: NodeDef<Ctx, Ev> = { ...Log, type: 'Boom', run: () => { throw new Error('bang') } }
    const traces: TraceEvent[] = []
    const engine = new FlowEngine<Ctx, Ev>({ nodes: [node('ev', 'Go'), { ...node('x', 'Log'), type: 'Boom' }], edges: [wire('ev.out>x.in')] },
      { ...DEFS, Boom }, { trace: e => traces.push(e), extend: b => ({ ...b, log: [] }) })
    engine.dispatch({ type: 'go', n: 0 })
    assert.ok(traces.some(t => t.kind === 'error' && t.message === 'Error: bang'))
  })
})

describe('validateGraph', () => {
  it('flags unknown types, unset and missing entities, type mismatches and doubled inputs', () => {
    const Pick: NodeDef<Ctx, Ev> = { type: 'Pick', title: 'Pick', category: 'action', description: '',
      inputs: [{ name: 'in', type: 'exec' }], outputs: [], params: [{ name: 'target', kind: 'entity', entities: ['thing'] }] }
    const specs = { ...DEFS, Pick }
    const pick = (id: string, target: string): FlowNode => ({ id, type: 'Pick', x: 0, y: 0, params: { target } })
    const g = { nodes: [node('ev', 'Go'), pick('p1', ''), pick('p2', 'thing:gone'),
      node('l', 'Log'), { id: 'u', type: 'Nope', x: 0, y: 0, params: {} }],
    edges: [wire('ev.out>p1.in'), wire('ev.n>l.v'), wire('ev.n>l.v'), wire('ev.out>l.v'), wire('ev.out>l.zzz')] }
    const msgs = validateGraph(g, specs, { entityIssue: v => v === 'thing:gone' ? 'gone' : null }).map(i => i.message)
    assert.deepEqual(msgs, ['Pick: "target" is not set', 'gone', 'Unknown node type "Nope"',
      'Input "v" has more than one wire', 'Wire connects exec to number', 'Input "v" has more than one wire', 'Wire points at a pin that does not exist'])
  })

  it("lets an 'any' pin wire to any data pin, not to exec", () => {
    const Src: NodeDef<Ctx, Ev> = { type: 'Src', title: 'Src', category: 'data', description: '', inputs: [],
      outputs: [{ name: 'v', type: 'any' }], params: [] }
    const specs = { ...DEFS, Src }
    const g = { nodes: [node('ev', 'Go'), { id: 's', type: 'Src', x: 0, y: 0, params: {} }, node('l', 'Log')],
      edges: [wire('ev.out>l.in'), wire('s.v>l.v'), wire('s.v>l.in')] }
    assert.deepEqual(validateGraph(g, specs).map(i => i.message), ['Wire connects any to exec'])
  })

  it('specs survive JSON (what a Luau host sends)', () => {
    const spec = JSON.parse(JSON.stringify(toSpec(Log)))
    assert.deepEqual(spec, toSpec(Log))
    assert.equal('run' in spec, false)
  })
})
