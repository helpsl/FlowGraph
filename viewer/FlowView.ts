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
const MONO = 'ui-monospace, monospace'

const normalise = (g: Partial<FlowGraph> | undefined): FlowGraph => ({
  nodes: (Array.isArray(g?.nodes) ? g!.nodes : []).map(n => ({ ...n, params: n.params && !Array.isArray(n.params) ? n.params : {} })),
  edges: Array.isArray(g?.edges) ? g!.edges : [],
})

function span(style: Partial<CSSStyleDeclaration>) {
  const el = document.createElement('span')
  Object.assign(el.style, style)
  return el
}

export class FlowView {
  readonly element = document.createElement('div')
  private call: Call
  private specs: NodeSpec[] = []
  private graphs: GraphInfo[] = []
  private path: string | undefined
  private graph: FlowGraph | null = null
  private rate = 10
  private vars: Record<string, number> = {}
  private values: Record<string, unknown> = {}   // "node:pin" -> live value (get_flow_values)
  private active = true
  private pins: DevicePin[] = []                 // a wired device's pins (get_flow_values)
  private note = ''
  private tracer = createTracer()
  private saveTimer?: ReturnType<typeof setTimeout>
  private saveDue?: () => void                   // the save the timer will make
  private generation = 0                         // bumped when the path changes: stale replies are dropped
  private stopFollowing = () => {}
  private destroyed = false

  private bar = document.createElement('div')
  private select = document.createElement('select')
  private selectKey = ''
  private pathText = span({ opacity: '0.7' })
  private addButton = document.createElement('button')
  private rateLabel = document.createElement('label')
  private rateInput = document.createElement('input')
  private varsText = span({ fontFamily: MONO, opacity: '0.8' })
  private unpowered = span({ color: '#f0a030' })
  private pinsText = span({ fontFamily: MONO, opacity: '0.85' })
  private noteText = span({ color: '#f0a030' })
  private editor: FlowEditor | null = null

  constructor(parent: Element, call: Call, initialPath?: string) {
    this.call = call
    this.element.className = 'flow-view'
    Object.assign(this.element.style, { display: 'flex', flexDirection: 'column', height: '100%', gap: '6px' })
    this.bar.className = 'flow-view-bar'
    Object.assign(this.bar.style, { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' })
    this.select.addEventListener('change', () => this.setPath(this.select.value || undefined))
    this.addButton.textContent = 'Add a flow graph here'
    this.addButton.addEventListener('click', () => { const g = { nodes: [], edges: [] }; this.setGraph(g); this.push(g) })
    Object.assign(this.rateInput, { type: 'number', min: '0.1', step: '1' })
    this.rateInput.style.width = '60px'
    this.rateInput.addEventListener('input', () => {
      const r = Number(this.rateInput.value) || 10
      this.rate = r
      this.push(this.graph!, r)
      this.render()
    })
    this.rateLabel.append('rate ', this.rateInput, ' /s')
    this.unpowered.textContent = 'unpowered: not running'
    this.pinsText.title = "This device's pins on the wiring"
    this.element.append(this.bar)
    parent.append(this.element)

    call('get_flow_specs').then(r => { this.specs = r.specs ?? []; this.render() }).catch(e => this.setNote(String(e)))
    this.refreshList().catch(() => {})
    this.setPath(initialPath)
  }

  /** Stops polling, and removes the view. */
  destroy() {
    this.destroyed = true
    this.generation++
    this.stopFollowing()
    this.editor?.destroy()
    this.element.remove()
  }

  private async refreshList() {
    const r = await this.call('list_flow_graphs')
    if (this.destroyed) return
    this.graphs = r.graphs ?? []
    this.render()
  }

  private setNote(note: string) { if (!this.destroyed) { this.note = note; this.render() } }

  // Load the chosen device's graph.
  private setPath(path: string | undefined) {
    this.flushSave()   // the last device's edit goes out now, before another is shown
    this.path = path
    const gen = ++this.generation
    this.vars = {}; this.values = {}; this.pins = []; this.note = ''
    this.setGraph(null)
    if (!path) return
    this.call('get_flow_graph', { path }).then(r => {
      if (gen !== this.generation) return
      if (!r.component) { this.setNote(`${path} has no flow graph yet.`); return }
      this.rate = Number(r.component.rate) || 10
      if (r.error) this.note = String(r.error)
      this.setGraph(normalise(r.component.graph))
    }).catch(e => { if (gen === this.generation) this.setNote(String(e)) })
  }

  private setGraph(g: FlowGraph | null) {
    const had = this.graph !== null
    this.graph = g
    if (had && !g) { this.stopFollowing(); this.stopFollowing = () => {} }
    if (!had && g) this.follow()
    this.render()
  }

  // Follow the runtime: trace events flash the editor; variables refresh.
  private follow() {
    const path = this.path!, call = this.call, tracer = this.tracer
    let live = true, since = -1
    const poll = async () => {
      while (live) {
        try {
          if (since < 0) since = (await call('get_flow_trace', { since: 1e15, limit: 1 })).seq
          const r = await call('get_flow_trace', { since, path, limit: 500 })
          if (!live) return
          since = r.seq
          for (const e of (r.entries ?? []) as TraceEntry[]) {
            const ev: TraceEvent = e.kind === 'node' ? { kind: 'node', node: e.node! }
              : e.kind === 'edge' ? { kind: 'edge', edge: e.edge! } : { kind: 'error', node: e.node, message: e.message ?? '' }
            tracer.emit(ev)
            if (e.kind === 'error') this.setNote(`${e.node ?? 'graph'}: ${e.message}`)
          }
        } catch { /* the host is restarting; keep trying */ }
        await new Promise(r => setTimeout(r, POLL_MS))
      }
    }
    const state = setInterval(() => {
      call('get_flow_graph', { path }).then(r => { if (live) { this.vars = r.state?.vars ?? {}; this.render() } }).catch(() => {})
      // Live values on the pins (hosts without get_flow_values: none shown).
      call('get_flow_values', { path }).then(r => {
        if (!live) return
        this.values = r.values ?? {}; this.active = r.active !== false; this.pins = Array.isArray(r.pins) ? r.pins : []
        this.render()
      }).catch(() => {})
    }, STATE_MS)
    poll()
    this.stopFollowing = () => { live = false; clearInterval(state) }
  }

  private push(g: FlowGraph, r = this.rate, path = this.path) {
    const gen = this.generation
    return this.call('set_flow_graph', { path, graph: g, rate: r })
      .then(() => { if (gen === this.generation) { this.setNote(''); this.refreshList().catch(() => {}) } })
      .catch(e => this.setNote(String(e)))
  }

  private onChange = (g: FlowGraph, commit: Commit) => {
    this.graph = g
    this.render()
    if (commit === 'none') return
    clearTimeout(this.saveTimer)
    // To the device it was made on; after a destroy too: the edit isn't lost.
    const { rate, path } = this
    this.saveDue = () => { this.saveDue = undefined; this.push(g, rate, path) }
    this.saveTimer = setTimeout(this.saveDue, commit === 'now' ? 0 : SAVE_MS)
  }

  private flushSave() {
    clearTimeout(this.saveTimer)
    this.saveDue?.()
  }

  private render() {
    if (this.destroyed) return
    const { graph, path, graphs } = this
    const known = graphs.some(g => g.path === path)

    const key = JSON.stringify([known || !path ? null : path, graphs.map(g => [g.path, g.nodes])])
    if (key !== this.selectKey) {
      this.selectKey = key
      const first = new Option(known || !path ? '— device graphs —' : path, '')
      this.select.replaceChildren(first, ...graphs.map(g => new Option(`${g.path.split('/').slice(-2).join('/')} (${g.nodes})`, g.path)))
    }
    this.select.value = known ? path! : ''
    this.pathText.textContent = path ?? 'Pick a device graph, or select an entity in the Inspector and open Flow again.'
    if (Number(this.rateInput.value) !== this.rate) this.rateInput.value = String(this.rate)
    this.varsText.textContent = Object.entries(this.vars).map(([k, v]) => `${k}=${Math.round(v * 1000) / 1000}`).join('  ')
    this.pinsText.textContent = 'pins: ' + this.pins.map(p => p.kind === 'power' ? `${p.name} ${p.live ? 'live' : 'dead'}`
      : p.dir === 'in' ? `${p.name}=${p.present ? formatPinValue(p.value) : 'absent'}` : `${p.name}→${formatPinValue(p.value)}`).join('  ')
    this.noteText.textContent = this.note

    const shown: Element[] = [this.select, this.pathText]
    if (path && !graph) shown.push(this.addButton)
    if (graph) shown.push(this.rateLabel, this.varsText)
    if (graph && !this.active) shown.push(this.unpowered)
    if (graph && this.pins.length) shown.push(this.pinsText)
    if (this.note) shown.push(this.noteText)
    // Only what changed moves, so the select and the rate field keep focus.
    for (const el of [...this.bar.children]) if (!shown.includes(el)) el.remove()
    shown.forEach((el, i) => {
      const at = this.bar.children[i]
      if (at !== el) { if (at) at.before(el); else this.bar.append(el) }
    })

    if (!graph) { this.editor?.destroy(); this.editor = null; return }
    const options = { graph, specs: this.specs, issues: validateGraph(graph, specMap(this.specs)), pinValues: this.values }
    if (!this.editor) this.editor = new FlowEditor(this.element, { ...options, onChange: this.onChange, tracer: this.tracer })
    else this.editor.update(options)
  }
}
