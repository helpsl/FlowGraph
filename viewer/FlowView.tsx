import { useEffect, useMemo, useRef, useState } from 'react'
import { FlowEditor, formatPinValue } from '../src/editor'
import type { Commit, FlowGraph, TraceEvent } from '../src/graph'
import { specMap, type NodeSpec } from '../src/spec'
import { createTracer } from '../src/tracer'
import { validateGraph } from '../src/validate'

// A live host's device graphs, through its flow tools (Gem's MCP plugin):
// list_flow_graphs, get_flow_specs, get_flow_graph, set_flow_graph,
// get_flow_trace. The page keeps nothing: every edit goes to the host, which
// saves it with its scene.

export type Call = (tool: string, args?: Record<string, unknown>) => Promise<any>

interface DevicePin { name: string; kind: string; dir: string; live?: boolean; value?: unknown; present?: boolean }
interface GraphInfo { path: string; rate: number; nodes: number; edges: number; error?: string | false }
interface TraceEntry { seq: number; graph: string; kind: 'node' | 'edge' | 'error'; node?: string; edge?: string; message?: string }

const POLL_MS = 200
const STATE_MS = 500
const SAVE_MS = 400

const normalise = (g: Partial<FlowGraph> | undefined): FlowGraph => ({
  nodes: (Array.isArray(g?.nodes) ? g!.nodes : []).map(n => ({ ...n, params: n.params && !Array.isArray(n.params) ? n.params : {} })),
  edges: Array.isArray(g?.edges) ? g!.edges : [],
})

export function FlowView({ call, initialPath }: { call: Call; initialPath?: string }) {
  const [specs, setSpecs] = useState<NodeSpec[]>([])
  const [graphs, setGraphs] = useState<GraphInfo[]>([])
  const [path, setPath] = useState<string | undefined>(initialPath)
  const [graph, setGraph] = useState<FlowGraph | null>(null)
  const [rate, setRate] = useState(10)
  const [vars, setVars] = useState<Record<string, number>>({})
  const [values, setValues] = useState<Record<string, unknown>>({})   // "node:pin" -> live value (get_flow_values)
  const [active, setActive] = useState(true)
  const [pins, setPins] = useState<DevicePin[]>([])   // a wired device's pins (get_flow_values)
  const [note, setNote] = useState('')
  const tracer = useMemo(() => createTracer(), [])
  const save = useRef<{ timer?: ReturnType<typeof setTimeout>; graph?: FlowGraph }>({})

  const refreshList = async () => setGraphs((await call('list_flow_graphs')).graphs ?? [])

  useEffect(() => {
    call('get_flow_specs').then(r => setSpecs(r.specs ?? [])).catch(e => setNote(String(e)))
    refreshList().catch(() => {})
  }, [call])

  // Load the chosen device's graph.
  useEffect(() => {
    setGraph(null); setVars({}); setValues({}); setPins([]); setNote('')
    if (!path) return
    let live = true
    call('get_flow_graph', { path }).then(r => {
      if (!live) return
      if (!r.component) { setNote(`${path} has no flow graph yet.`); return }
      setGraph(normalise(r.component.graph))
      setRate(Number(r.component.rate) || 10)
      if (r.error) setNote(String(r.error))
    }).catch(e => setNote(String(e)))
    return () => { live = false }
  }, [path, call])

  // Follow the runtime: trace events flash the editor; variables refresh.
  useEffect(() => {
    if (!path || !graph) return
    let live = true, since = -1
    const poll = async () => {
      while (live) {
        try {
          if (since < 0) since = (await call('get_flow_trace', { since: 1e15, limit: 1 })).seq
          const r = await call('get_flow_trace', { since, path, limit: 500 })
          since = r.seq
          for (const e of (r.entries ?? []) as TraceEntry[]) {
            const ev: TraceEvent = e.kind === 'node' ? { kind: 'node', node: e.node! }
              : e.kind === 'edge' ? { kind: 'edge', edge: e.edge! } : { kind: 'error', node: e.node, message: e.message ?? '' }
            tracer.emit(ev)
            if (e.kind === 'error') setNote(`${e.node ?? 'graph'}: ${e.message}`)
          }
        } catch { /* the host is restarting; keep trying */ }
        await new Promise(r => setTimeout(r, POLL_MS))
      }
    }
    const state = setInterval(() => {
      call('get_flow_graph', { path }).then(r => setVars(r.state?.vars ?? {})).catch(() => {})
      // Live values on the pins (hosts without get_flow_values: none shown).
      call('get_flow_values', { path }).then(r => {
        setValues(r.values ?? {}); setActive(r.active !== false); setPins(Array.isArray(r.pins) ? r.pins : [])
      }).catch(() => {})
    }, STATE_MS)
    poll()
    return () => { live = false; clearInterval(state) }
  }, [path, graph !== null, call, tracer])

  const push = (g: FlowGraph, r = rate) => call('set_flow_graph', { path, graph: g, rate: r })
    .then(() => { setNote(''); refreshList() }).catch(e => setNote(String(e)))

  const onChange = (g: FlowGraph, commit: Commit) => {
    setGraph(g)
    if (commit === 'none') return
    clearTimeout(save.current.timer)
    save.current.graph = g
    save.current.timer = setTimeout(() => push(save.current.graph!), commit === 'now' ? 0 : SAVE_MS)
  }

  const specList = useMemo(() => specs, [specs])
  const issues = useMemo(() => graph ? validateGraph(graph, specMap(specs)) : [], [graph, specs])
  const known = graphs.some(g => g.path === path)

  return (
    <div className="flow-view" style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: 6 }}>
      <div className="flow-view-bar" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <select value={known ? path : ''} onChange={e => setPath(e.target.value || undefined)}>
          <option value="">{known || !path ? '— device graphs —' : path}</option>
          {graphs.map(g => <option key={g.path} value={g.path}>{g.path.split('/').slice(-2).join('/')} ({g.nodes})</option>)}
        </select>
        <span style={{ opacity: 0.7 }}>{path ?? 'Pick a device graph, or select an entity in the Inspector and open Flow again.'}</span>
        {path && !graph && <button onClick={() => { const g = { nodes: [], edges: [] }; setGraph(g); push(g) }}>Add a flow graph here</button>}
        {graph && <label>rate <input type="number" min={0.1} step={1} value={rate} style={{ width: 60 }}
          onChange={e => { const r = Number(e.target.value) || 10; setRate(r); push(graph, r) }} /> /s</label>}
        {graph && <span style={{ fontFamily: 'ui-monospace, monospace', opacity: 0.8 }}>
          {Object.entries(vars).map(([k, v]) => `${k}=${Math.round(v * 1000) / 1000}`).join('  ')}</span>}
        {graph && !active && <span style={{ color: '#f0a030' }}>unpowered: not running</span>}
        {graph && pins.length > 0 && <span style={{ fontFamily: 'ui-monospace, monospace', opacity: 0.85 }} title="This device's pins on the wiring">
          pins: {pins.map(p => p.kind === 'power' ? `${p.name} ${p.live ? 'live' : 'dead'}`
            : p.dir === 'in' ? `${p.name}=${p.present ? formatPinValue(p.value) : 'absent'}` : `${p.name}→${formatPinValue(p.value)}`).join('  ')}</span>}
        {note && <span style={{ color: '#f0a030' }}>{note}</span>}
      </div>
      {graph && <FlowEditor graph={graph} specs={specList} issues={issues} onChange={onChange} tracer={tracer} pinValues={values} />}
    </div>
  )
}
