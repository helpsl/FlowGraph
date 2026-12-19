import type { Commit, FlowEdge, FlowGraph, FlowNode, ParamValue, PinRef, Vec } from '../graph'
import { defaultParams, findPin, specMap, type Category, type NodeSpec, type ParamDef, type PinType, type SpecMap } from '../spec'
import type { Tracer } from '../tracer'
import type { Issue } from '../validate'

// Visual language follows the WebGL2 state diagram: draggable translucent
// windows, hue-coded by category, joined by bezier arrows that start with a dot
// on the source row and end in an arrowhead on the target row.
//
// Plain DOM, no framework: the editor builds its elements once and patches
// them on each update (a node's fields keep their focus, caret and open list
// while the host sends the graph back on every keystroke or drag).

// Choices for entity params: whatever the host's world has (r20: zones,
// markers, doors, lights; Gem: entities in the scene).
export interface EntityGroup { kind: string; label: string; items: { value: string; name: string }[] }
export interface EntityProvider {
  groups(kinds: string[]): EntityGroup[]
  known(value: string): boolean
}

export interface FlowEditorOptions {
  graph: FlowGraph
  specs: NodeSpec[]                                  // the palette, in menu order
  issues: Issue[]
  onChange(graph: FlowGraph, commit: Commit): void   // 'none' = transient (mid-drag)
  tracer: Tracer
  pinColors?: Record<PinType, string>                // wire colours; legend order
  entities?: EntityProvider
  // Live values of data outputs, keyed "nodeId:pin" (a host running the graph
  // fills it): shown beside the pin. Absent keys show nothing.
  pinValues?: Record<string, unknown>
}

// A live value, short: numbers to 3 significant figures, bools as on/off.
export function formatPinValue(v: unknown): string {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : Number(v.toPrecision(3)).toString()
  const s = String(v)
  return s.length > 12 ? s.slice(0, 11) + '…' : s
}

export const DEFAULT_PIN_COLORS: Record<PinType, string> = {
  exec: '#e5e7eb', number: '#22d3ee', bool: '#f87171', string: '#f472b6',
}
const FALLBACK_COLOR = '#a3a3a3'
const CATEGORY_LABEL: Record<Category, string> = { event: 'Events', flow: 'Flow', data: 'Data', action: 'Actions' }
const NO_ENTITIES: EntityProvider = { groups: () => [], known: () => false }
const SVG = 'http://www.w3.org/2000/svg'

const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`

interface PinAnchor extends PinRef { dir: 'in' | 'out'; type: PinType }
interface PendingWire { anchor: PinAnchor; mouse: Vec; changed: boolean }
interface Menu { screen: Vec; world: Vec; connect?: PinAnchor }
interface View { x: number; y: number; zoom: number }

// Horizontal-tangent bezier, as in the reference: leaves the source to the right
// and enters the target from the left, bowing out further for backward wires.
function wirePath(a: Vec, b: Vec) {
  const k = Math.max(50, Math.min(160, Math.abs(b.x - a.x) * 0.5 + (b.x < a.x ? 80 : 0)))
  return `M${a.x},${a.y} C${a.x + k},${a.y} ${b.x - k},${b.y} ${b.x},${b.y}`
}

function isTextField(t: EventTarget | null) {
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Record<string, string>> = {}, ...children: (Node | string)[]) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) if (v !== undefined) el.setAttribute(k, v)
  el.append(...children)
  return el
}

function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Node[]) {
  const el = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  el.append(...children)
  return el
}

const stop = (e: Event) => e.stopPropagation()

const specJsons = new WeakMap<NodeSpec, string>()
function specJson(def: NodeSpec) {
  let s = specJsons.get(def)
  if (s === undefined) specJsons.set(def, s = JSON.stringify(def))
  return s
}

// A text or number field's value as last sent or shown: an input event that
// leaves it the same ("12" to "12." in a number field) sends nothing.
const lastValue = new WeakMap<HTMLInputElement, string>()
const changed = (el: HTMLInputElement) => {
  if (lastValue.get(el) === el.value) return false
  lastValue.set(el, el.value)
  return true
}
const show = (el: HTMLInputElement, value: string) => { el.value = value; lastValue.set(el, el.value) }

// Puts el right after prev (or first in parent), touching the DOM only when it
// isn't there already: moving an element would blur a field in it, or close
// its open list.
function place(parent: Element, el: Element, prev: Element | null) {
  if ((prev ? prev.nextSibling : parent.firstChild) === el) return
  if (prev) prev.after(el)
  else parent.prepend(el)
}

// A node's elements, kept while its shape (type, and which inputs are wired)
// stays the same; everything else is patched in place.
interface NodeView {
  el: HTMLDivElement
  shape: string
  title: HTMLDivElement
  body?: HTMLDivElement
  params: Map<string, HTMLInputElement | HTMLSelectElement>   // by param name
  outs: Map<string, HTMLDivElement>                           // .flow-out cells, by output pin
  entityKeys: Map<string, string>                             // entity selects' options, as last built
  issueKey: string                                            // its .flow-issue lines, as last built
}

interface EdgeView { g: SVGGElement; hit: SVGPathElement; wire: SVGPathElement }

export class FlowEditor {
  /** The editor's own element (.flow-editor), appended to the parent it was made in. */
  readonly element: HTMLDivElement
  private o: Required<Omit<FlowEditorOptions, 'pinValues'>> & { pinValues?: Record<string, unknown> }
  private defs: SpecMap = {}
  private issuesByNode = new Map<string, Issue[]>()
  private badEdges = new Set<string>()

  private view: View = { x: 40, y: 40, zoom: 1 }
  private selected: string[] = []
  private selectedEdge: string | null = null
  private pending: PendingWire | null = null
  private menu: Menu | null = null
  private menuEl: HTMLDivElement | null = null
  private issueCursor = 0

  private world: HTMLDivElement
  private svg: SVGSVGElement
  private svgDefs: SVGDefsElement
  private defsKey = ''
  private pendingPath: SVGPathElement | null = null
  private toolbar: HTMLDivElement
  private fitButton: HTMLButtonElement
  private issuesButton: HTMLButtonElement
  private legend: HTMLSpanElement
  private legendKey = ''
  private menuShown: Menu | null = null
  private empty: HTMLDivElement
  private nodes = new Map<string, NodeView>()
  private edges = new Map<string, EdgeView>()

  private unsubscribe: () => void = () => {}
  private drags = new Set<AbortController>()

  constructor(parent: HTMLElement, options: FlowEditorOptions) {
    this.o = { ...options, pinColors: options.pinColors ?? DEFAULT_PIN_COLORS, entities: options.entities ?? NO_ENTITIES }
    this.element = h('div', { class: 'flow-editor', tabindex: '0' })
    this.svgDefs = s('defs')
    this.svg = s('svg', { class: 'flow-wires' }, this.svgDefs)
    this.world = h('div', { class: 'flow-world' }, this.svg)

    const add = h('button', {}, '+ Node')
    add.addEventListener('click', () => { const r = add.getBoundingClientRect(); this.openMenuAt(r.left, r.bottom + 4) })
    this.fitButton = h('button', {}, 'Fit')
    this.fitButton.addEventListener('click', () => this.centerOn(this.o.graph.nodes))
    this.issuesButton = h('button', {})
    this.issuesButton.addEventListener('click', () => this.gotoNextIssue())
    this.legend = h('span', { class: 'flow-legend' })
    this.toolbar = h('div', { class: 'flow-toolbar' }, add, this.fitButton, this.issuesButton, this.legend)
    this.empty = h('div', { class: 'flow-empty' }, 'Right-click (or “+ Node”) to add a node. Drag from a pin to wire it up.')
    this.element.append(this.world, this.toolbar)

    const root = this.element
    root.addEventListener('pointerdown', e => {
      root.focus({ preventScroll: true })
      if (e.button === 2) return
      if (!(e.target as Element).closest('.flow-node, .flow-menu, .flow-toolbar, .flow-wire-hit')) { this.setMenu(null); this.startPan(e) }
    })
    root.addEventListener('contextmenu', e => {
      if ((e.target as Element).closest('.flow-node, .flow-menu')) return
      e.preventDefault(); this.openMenuAt(e.clientX, e.clientY)
    })
    root.addEventListener('keydown', e => {
      if (isTextField(e.target)) return
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); this.deleteSelection() }
      if (e.key === 'Escape') { this.menu = null; this.selected = []; this.selectedEdge = null; this.render() }
    })
    // Wheel zoom around the cursor (not passive: it keeps the page from scrolling).
    root.addEventListener('wheel', e => {
      if ((e.target as Element).closest('.flow-menu')) return
      e.preventDefault()
      const r = root.getBoundingClientRect()
      const v = this.view
      const zoom = Math.max(0.3, Math.min(2, v.zoom * Math.exp(-e.deltaY * 0.0015)))
      const mx = e.clientX - r.left, my = e.clientY - r.top
      this.setView({ zoom, x: mx - (mx - v.x) / v.zoom * zoom, y: my - (my - v.y) / v.zoom * zoom })
    }, { passive: false })

    this.subscribe()
    this.derive(true, true)
    parent.append(root)
    this.render()
  }

  /** Changes what the editor shows (e.g. the graph the host got from onChange), and redraws. */
  update(options: Partial<FlowEditorOptions>) {
    const { tracer, specs, issues } = this.o
    this.o = { ...this.o, ...options }
    if (options.pinColors === undefined && 'pinColors' in options) this.o.pinColors = DEFAULT_PIN_COLORS
    if (options.entities === undefined && 'entities' in options) this.o.entities = NO_ENTITIES
    if (this.o.tracer !== tracer) { this.unsubscribe(); this.subscribe() }
    this.derive(this.o.specs !== specs, this.o.issues !== issues)
    this.render()
  }

  /** Stops the editor (its listeners, a drag under way, the tracer) and removes its element. */
  destroy() {
    this.unsubscribe()
    for (const d of this.drags) d.abort()
    this.drags.clear()
    this.element.remove()
  }

  // ── derived state ───────────────────────────────────────────────────────────
  private subscribe() {
    // Flash nodes and wires as the preview runtime executes them.
    this.unsubscribe = this.o.tracer.subscribe(ev => {
      if (ev.kind === 'edge') {
        this.world.querySelector(`.flow-wire[data-edge="${CSS.escape(ev.edge)}"]`)?.animate(
          [{ strokeWidth: 7, stroke: '#fde047' }, { strokeWidth: 2 }], { duration: 700, easing: 'ease-out' })
      } else if (ev.node) {
        const color = ev.kind === 'error' ? '#ef4444' : '#fde047'
        this.world.querySelector(`[data-node-id="${CSS.escape(ev.node)}"]`)?.animate(
          [{ boxShadow: `0 0 0 4px ${color}, 2px 2px 15px #000` }, { boxShadow: '0 0 0 0 transparent, 2px 2px 15px #000' }],
          { duration: ev.kind === 'error' ? 1500 : 700, easing: 'ease-out' })
      }
    })
  }

  private derive(specs: boolean, issues: boolean) {
    if (specs) this.defs = specMap(this.o.specs)
    if (issues) {
      this.issuesByNode = new Map()
      for (const i of this.o.issues) if (i.node) this.issuesByNode.set(i.node, [...(this.issuesByNode.get(i.node) ?? []), i])
      this.badEdges = new Set(this.o.issues.filter(i => i.edge).map(i => i.edge!))
    }
  }

  private color = (t: PinType) => this.o.pinColors[t] ?? FALLBACK_COLOR

  private toWorld(clientX: number, clientY: number): Vec {
    const r = this.element.getBoundingClientRect()
    const v = this.view
    return { x: (clientX - r.left - v.x) / v.zoom, y: (clientY - r.top - v.y) / v.zoom }
  }

  private pinEl(a: PinRef & { dir: 'in' | 'out' }) {
    return this.world.querySelector<HTMLElement>(`[data-pin-node="${CSS.escape(a.node)}"][data-pin="${CSS.escape(a.pin)}"][data-dir="${a.dir}"]`)
  }

  private anchorPos(el: HTMLElement): Vec {
    const w = this.world.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const z = this.view.zoom
    return { x: (r.left + r.width / 2 - w.left) / z, y: (r.top + r.height / 2 - w.top) / z }
  }

  private setView(v: View) { this.view = v; this.render() }
  private setMenu(m: Menu | null) { if (m !== this.menu) { this.menu = m; this.render() } }

  // ── graph edits ─────────────────────────────────────────────────────────────
  private edit(fn: (g: FlowGraph) => FlowGraph, commit: Commit) { this.o.onChange(fn(this.o.graph), commit) }

  private setParam(nodeId: string, name: string, value: ParamValue, commit: Commit) {
    this.edit(g => ({ ...g, nodes: g.nodes.map(n => n.id === nodeId ? { ...n, params: { ...n.params, [name]: value } } : n) }), commit)
  }

  private deleteSelection() {
    if (this.selected.length) {
      const del = new Set(this.selected)
      this.edit(g => ({
        nodes: g.nodes.filter(n => !del.has(n.id)),
        edges: g.edges.filter(e => !del.has(e.from.node) && !del.has(e.to.node)),
      }), 'now')
      this.selected = []
      this.render()
    } else if (this.selectedEdge) {
      const id = this.selectedEdge
      this.edit(g => ({ ...g, edges: g.edges.filter(e => e.id !== id) }), 'now')
      this.selectedEdge = null
      this.render()
    }
  }

  // Connects two pins (either order). A data input keeps only its newest wire.
  private connect(g: FlowGraph, a: PinAnchor, b: PinAnchor): FlowGraph | null {
    if (a.dir === b.dir || a.type !== b.type || a.node === b.node) return null
    const [out, inp] = a.dir === 'out' ? [a, b] : [b, a]
    const same = (e: FlowEdge) => e.from.node === out.node && e.from.pin === out.pin && e.to.node === inp.node && e.to.pin === inp.pin
    if (g.edges.some(same)) return g
    const edges = inp.type === 'exec' ? g.edges
      : g.edges.filter(e => !(e.to.node === inp.node && e.to.pin === inp.pin))
    return { ...g, edges: [...edges, { id: newId('e'), from: { node: out.node, pin: out.pin }, to: { node: inp.node, pin: inp.pin } }] }
  }

  private addNode(def: NodeSpec, at: Vec, connectTo?: PinAnchor) {
    const node: FlowNode = { id: newId('n'), type: def.type, x: Math.round(at.x), y: Math.round(at.y), params: defaultParams(def) }
    let g: FlowGraph = { ...this.o.graph, nodes: [...this.o.graph.nodes, node] }
    if (connectTo) {
      const pins = connectTo.dir === 'out' ? def.inputs : def.outputs
      const pin = pins.find(p => p.type === connectTo.type)
      if (pin) g = this.connect(g, connectTo, { node: node.id, pin: pin.name, dir: connectTo.dir === 'out' ? 'in' : 'out', type: pin.type }) ?? g
    }
    this.o.onChange(g, 'now')
    this.selected = [node.id]
    this.menu = null
    this.render()
  }

  // ── pointer interactions ────────────────────────────────────────────────────
  // Follows the pointer on the window until it's released (or the editor is destroyed).
  private drag(move: (e: PointerEvent) => void, up: (e: PointerEvent) => void) {
    const d = new AbortController()
    this.drags.add(d)
    window.addEventListener('pointermove', move, { signal: d.signal })
    window.addEventListener('pointerup', e => { d.abort(); this.drags.delete(d); up(e) }, { signal: d.signal })
  }

  private startPan(e: PointerEvent) {
    const start = { x: e.clientX, y: e.clientY }, v0 = this.view
    let moved = false
    this.drag(ev => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true
      this.setView({ ...v0, x: v0.x + dx, y: v0.y + dy })
    }, () => {
      if (!moved) { this.selected = []; this.selectedEdge = null; this.render() }
    })
  }

  private startNodeDrag(e: PointerEvent, id: string) {
    e.stopPropagation()
    const selected = this.selected
    const sel = e.shiftKey ? (selected.includes(id) ? selected.filter(s => s !== id) : [...selected, id])
      : selected.includes(id) ? selected : [id]
    this.selected = sel; this.selectedEdge = null
    this.render()
    const startPos = new Map(this.o.graph.nodes.filter(n => sel.includes(n.id)).map(n => [n.id, { x: n.x, y: n.y }]))
    const start = { x: e.clientX, y: e.clientY }
    let moved = false
    this.drag(ev => {
      const z = this.view.zoom
      const dx = (ev.clientX - start.x) / z, dy = (ev.clientY - start.y) / z
      if (Math.abs(dx) + Math.abs(dy) > 2) moved = true
      if (!moved) return
      this.edit(g => ({ ...g, nodes: g.nodes.map(n => {
        const p = startPos.get(n.id)
        return p ? { ...n, x: Math.round(p.x + dx), y: Math.round(p.y + dy) } : n
      }) }), 'none')
    }, () => {
      if (moved) this.edit(g => g, 'now')
    })
  }

  private startWire(e: PointerEvent, anchor: PinAnchor) {
    e.stopPropagation(); e.preventDefault()
    let from = anchor
    let changed = false
    // Grabbing a wired input picks the wire up from its source, Blueprint-style.
    if (anchor.dir === 'in') {
      const existing = [...this.o.graph.edges].reverse().find(ed => ed.to.node === anchor.node && ed.to.pin === anchor.pin)
      if (existing) {
        this.edit(g => ({ ...g, edges: g.edges.filter(ed => ed.id !== existing.id) }), 'none')
        from = { node: existing.from.node, pin: existing.from.pin, dir: 'out', type: anchor.type }
        changed = true
      }
    }
    this.pending = { anchor: from, mouse: this.toWorld(e.clientX, e.clientY), changed }
    this.render()
    this.drag(ev => {
      if (this.pending) { this.pending = { ...this.pending, mouse: this.toWorld(ev.clientX, ev.clientY) }; this.render() }
    }, ev => {
      this.pending = null
      this.render()
      const hit = document.elementFromPoint(ev.clientX, ev.clientY)
      const target = hit?.closest<HTMLElement>('[data-pin]')
      if (target) {
        const t: PinAnchor = {
          node: target.dataset.pinNode!, pin: target.dataset.pin!,
          dir: target.dataset.dir as 'in' | 'out', type: target.dataset.type as PinType,
        }
        const g = this.connect(this.o.graph, from, t)
        if (g) { this.o.onChange(g, 'now'); return }
      } else if (!hit?.closest('.flow-node')) {
        // Dropped on empty space: offer nodes that can take this wire.
        const r = this.element.getBoundingClientRect()
        this.setMenu({ screen: { x: ev.clientX - r.left, y: ev.clientY - r.top }, world: this.toWorld(ev.clientX, ev.clientY), connect: from })
      }
      if (changed) this.edit(g => g, 'now')
    })
  }

  private openMenuAt(clientX: number, clientY: number) {
    const r = this.element.getBoundingClientRect()
    this.setMenu({ screen: { x: clientX - r.left, y: clientY - r.top }, world: this.toWorld(clientX, clientY) })
  }

  private centerOn(nodes: FlowNode[]) {
    if (!nodes.length) return
    const r = this.element.getBoundingClientRect()
    const minX = Math.min(...nodes.map(n => n.x)), minY = Math.min(...nodes.map(n => n.y))
    const maxX = Math.max(...nodes.map(n => n.x + 220)), maxY = Math.max(...nodes.map(n => n.y + 120))
    const zoom = Math.max(0.3, Math.min(1, Math.min(r.width / (maxX - minX + 80), r.height / (maxY - minY + 80))))
    this.setView({ zoom, x: r.width / 2 - (minX + maxX) / 2 * zoom, y: r.height / 2 - (minY + maxY) / 2 * zoom })
  }

  private gotoNextIssue() {
    const withNode = this.o.issues.filter(i => i.node || i.edge)
    if (!withNode.length) return
    const i = withNode[this.issueCursor % withNode.length]
    this.issueCursor++
    const graph = this.o.graph
    const nodeId = i.node ?? graph.edges.find(e => e.id === i.edge)?.to.node
    const n = graph.nodes.find(n => n.id === nodeId)
    if (n) { this.selected = [n.id]; this.centerOn([n]) }
  }

  // ── rendering ───────────────────────────────────────────────────────────────
  private render() {
    const { graph, pinColors } = this.o
    const root = this.element, view = this.view
    root.style.backgroundPosition = `${view.x}px ${view.y}px`
    root.style.backgroundSize = `${24 * view.zoom}px ${24 * view.zoom}px`
    this.world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`

    const typesUsed = new Set<PinType>([...graph.edges.map(e => this.edgeType(e)), ...(this.pending ? [this.pending.anchor.type] : [])])
    this.renderDefs([...new Set([...Object.keys(pinColors), ...typesUsed])])
    this.renderEdges()
    this.renderNodes()
    this.renderToolbar(typesUsed)

    // The hint, then the menu, after the toolbar.
    const showEmpty = graph.nodes.length === 0 && !this.menu
    if (showEmpty !== this.empty.isConnected) {
      if (showEmpty) this.toolbar.after(this.empty)
      else this.empty.remove()
    }
    this.renderMenu()
    this.layoutWires()
  }

  private edgeType(e: FlowEdge): PinType {
    const n = this.o.graph.nodes.find(n => n.id === e.from.node)
    return (n && this.defs[n.type] && findPin(this.defs[n.type], e.from.pin, 'out')?.type) || 'exec'
  }

  private renderDefs(types: string[]) {
    const key = JSON.stringify(types.map(t => [t, this.color(t)]))
    if (key === this.defsKey) return
    this.defsKey = key
    const arrow = (id: string, fill: string) => s('marker', { id, viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '5', markerHeight: '5', orient: 'auto', fill },
      s('path', { d: 'M 0 0 L 10 5 L 0 10 z' }))
    this.svgDefs.replaceChildren(
      ...types.map(t => s('g', {},
        arrow(`flow-arrow-${t}`, this.color(t)),
        s('marker', { id: `flow-dot-${t}`, viewBox: '0 0 10 10', refX: '5', refY: '5', markerWidth: '4', markerHeight: '4', fill: this.color(t) },
          s('circle', { cx: '5', cy: '5', r: '5' })))),
      arrow('flow-arrow-bad', '#ef4444'))
  }

  private renderEdges() {
    const seen = new Set<string>()
    let prev: Element = this.svgDefs
    for (const e of this.o.graph.edges) {
      seen.add(e.id)
      let v = this.edges.get(e.id)
      if (!v) {
        const hit = s('path', { class: 'flow-wire-hit', 'data-edge': e.id })
        hit.addEventListener('pointerdown', ev => {
          ev.stopPropagation(); this.selectedEdge = e.id; this.selected = []; this.render(); this.element.focus()
        })
        const wire = s('path', { 'data-edge': e.id })
        v = { g: s('g', {}, hit, wire), hit, wire }
        this.edges.set(e.id, v)
      }
      const t = this.edgeType(e)
      const bad = this.badEdges.has(e.id)
      v.wire.setAttribute('class', `flow-wire${this.selectedEdge === e.id ? ' selected' : ''}${bad ? ' bad' : ''}`)
      v.wire.setAttribute('stroke', bad ? '#ef4444' : this.color(t))
      v.wire.setAttribute('marker-start', `url(#flow-dot-${t})`)
      v.wire.setAttribute('marker-end', bad ? 'url(#flow-arrow-bad)' : `url(#flow-arrow-${t})`)
      place(this.svg, v.g, prev)   // in the graph's order, after the markers
      prev = v.g
    }
    for (const [id, v] of this.edges) if (!seen.has(id)) { v.g.remove(); this.edges.delete(id) }

    const p = this.pending
    if (p) {
      this.pendingPath ??= s('path')
      this.pendingPath.setAttribute('class', 'flow-wire flow-wire-pending')
      this.pendingPath.setAttribute('stroke', this.color(p.anchor.type))
      this.pendingPath.setAttribute('marker-end', `url(#flow-arrow-${p.anchor.type})`)
      place(this.svg, this.pendingPath, prev)
    } else {
      this.pendingPath?.remove()
      this.pendingPath = null
    }
  }

  // Wires are positioned after every render, from where the pin dots actually
  // ended up in the page (rows can change height with content).
  private layoutWires() {
    for (const e of this.o.graph.edges) {
      const a = this.pinEl({ ...e.from, dir: 'out' }), b = this.pinEl({ ...e.to, dir: 'in' })
      const d = a && b ? wirePath(this.anchorPos(a), this.anchorPos(b)) : ''
      const v = this.edges.get(e.id)!
      v.hit.setAttribute('d', d)
      v.wire.setAttribute('d', d)
    }
    const p = this.pending
    if (p && this.pendingPath) {
      const el = this.pinEl(p.anchor)
      if (el) {
        const at = this.anchorPos(el)
        this.pendingPath.setAttribute('d', p.anchor.dir === 'out' ? wirePath(at, p.mouse) : wirePath(p.mouse, at))
      }
    }
  }

  private renderNodes() {
    const { graph } = this.o
    const wired = new Set(graph.edges.map(e => `${e.to.node}:${e.to.pin}`))
    const seen = new Set<string>()
    let prev: Element = this.svg
    for (const node of graph.nodes) {
      seen.add(node.id)
      const def = this.defs[node.type]
      // Its shape: its spec, its pins' colours, and which inline param editors
      // its unwired data inputs show. A new specs list that says the same keeps it.
      const shape = def
        ? JSON.stringify([specJson(def), [...def.inputs, ...def.outputs].map(p => this.color(p.type)), def.inputs.map(i => wired.has(`${node.id}:${i.name}`))])
        : JSON.stringify(['?', node.type])
      let v = this.nodes.get(node.id)
      if (!v || v.shape !== shape) {
        const old = v?.el
        v = this.buildNode(node, def, wired, shape)
        if (old) old.replaceWith(v.el)
        this.nodes.set(node.id, v)
      }
      this.patchNode(v, node, def)
      place(this.world, v.el, prev)   // in the graph's order, after the wires
      prev = v.el
    }
    for (const [id, v] of this.nodes) if (!seen.has(id)) { v.el.remove(); this.nodes.delete(id) }
  }

  private buildNode(node: FlowNode, def: NodeSpec | undefined, wired: Set<string>, shape: string): NodeView {
    const el = h('div', { 'data-node-id': node.id })
    const title = h('div', { class: 'flow-node-title' })
    title.addEventListener('pointerdown', e => this.startNodeDrag(e, node.id))
    el.append(title)
    const v: NodeView = { el, shape, title, params: new Map(), outs: new Map(), entityKeys: new Map(), issueKey: '' }
    if (!def) { title.textContent = `Unknown: ${node.type}`; return v }
    title.textContent = def.title

    const body = h('div', { class: 'flow-node-body' })
    const rows = Math.max(def.inputs.length, def.outputs.length)
    for (let i = 0; i < rows; i++) {
      const inp = def.inputs[i], out = def.outputs[i]
      const inCell = h('div', { class: 'flow-in' }), outCell = h('div', { class: 'flow-out' })
      if (inp) {
        inCell.append(this.pinDot(node.id, inp, 'in'), h('span', { class: 'pin-label' }, inp.label ?? (inp.type === 'exec' && inp.name === 'in' ? '' : inp.name)))
        const inParam = inp.type !== 'exec' && !wired.has(`${node.id}:${inp.name}`) ? def.params.find(p => p.name === inp.name) : undefined
        if (inParam) inCell.append(this.paramEditor(v, node.id, inParam))
      }
      if (out) {
        outCell.append(h('span', { class: 'pin-label' }, out.label ?? (out.type === 'exec' && out.name === 'out' ? '' : out.name)), this.pinDot(node.id, out, 'out'))
        v.outs.set(out.name, outCell)
      }
      body.append(h('div', { class: 'flow-row' }, inCell, outCell))
    }
    for (const p of def.params.filter(p => !def.inputs.some(i => i.name === p.name)))
      body.append(h('label', { class: 'flow-param' }, h('span', {}, p.label ?? p.name), this.paramEditor(v, node.id, p)))
    el.append(body)
    v.body = body
    return v
  }

  private pinDot(nodeId: string, pin: { name: string; type: PinType }, dir: 'in' | 'out') {
    const dot = h('span', {
      class: `pin-dot pin-${pin.type} pin-${dir}`,
      'data-pin-node': nodeId, 'data-pin': pin.name, 'data-dir': dir, 'data-type': pin.type,
      title: `${pin.name} (${pin.type})`,
    })
    dot.style.setProperty('--pin-color', this.color(pin.type))
    dot.addEventListener('pointerdown', e => this.startWire(e, { node: nodeId, pin: pin.name, dir, type: pin.type }))
    return dot
  }

  private paramEditor(v: NodeView, nodeId: string, p: ParamDef) {
    let el: HTMLInputElement | HTMLSelectElement
    switch (p.kind) {
      case 'entity':
      case 'enum': {
        const select = h('select')
        if (p.kind === 'enum') select.append(...p.options.map(o => h('option', { value: o }, o)))
        select.addEventListener('change', () => this.setParam(nodeId, p.name, select.value, 'now'))
        el = select
        break
      }
      case 'bool': {
        const box = h('input', { type: 'checkbox' })
        box.addEventListener('change', () => this.setParam(nodeId, p.name, box.checked, 'now'))
        el = box
        break
      }
      case 'number': {
        const num = h('input', { type: 'number', step: String(p.step ?? 1), min: p.min === undefined ? undefined : String(p.min) })
        num.addEventListener('input', () => { if (changed(num)) this.setParam(nodeId, p.name, Number(num.value), 'later') })
        el = num
        break
      }
      case 'string': {
        const text = h('input', { type: 'text', placeholder: p.placeholder })
        text.addEventListener('input', () => { if (changed(text)) this.setParam(nodeId, p.name, text.value, 'later') })
        el = text
        break
      }
    }
    el.addEventListener('pointerdown', stop)
    v.params.set(p.name, el)
    return el
  }

  // Everything about a node but its shape: where it is, whether it's selected,
  // its issues, its params' values (a field being typed in keeps its text when
  // the value is the same) and its outputs' live values.
  private patchNode(v: NodeView, node: FlowNode, def: NodeSpec | undefined) {
    const nodeIssues = this.issuesByNode.get(node.id) ?? []
    v.el.className = ['flow-node', `cat-${def?.category ?? 'unknown'}`,
      this.selected.includes(node.id) ? 'selected' : '',
      nodeIssues.some(i => i.level === 'error') ? 'has-error' : nodeIssues.length ? 'has-warning' : ''].join(' ')
    v.el.style.left = `${node.x}px`
    v.el.style.top = `${node.y}px`
    if (!def || !v.body) return
    v.title.title = [def.description, ...nodeIssues.map(i => `⚠ ${i.message}`)].join('\n')

    for (const p of def.params) {
      const el = v.params.get(p.name)
      if (!el) continue
      const value = node.params[p.name]
      if (p.kind === 'entity') this.patchEntitySelect(v, el as HTMLSelectElement, p, value)
      else if (p.kind === 'bool') (el as HTMLInputElement).checked = !!value
      else if (p.kind === 'number') {
        // A field being typed in keeps what's typed while it means the same
        // number ("1.50", or empty while a new one is typed).
        const input = el as HTMLInputElement
        if (Number(input.value) !== Number(value) || input.value === '' && input !== document.activeElement) show(input, String(Number(value)))
      } else if (p.kind === 'string') { if (el.value !== String(value)) show(el as HTMLInputElement, String(value)) }
      else if (el.value !== String(value)) el.value = String(value)
    }

    const values = this.o.pinValues
    for (const out of def.outputs) {
      const cell = v.outs.get(out.name)
      if (!cell) continue
      const key = `${node.id}:${out.name}`
      const shown = values && out.type !== 'exec' && key in values
      let span = cell.querySelector<HTMLSpanElement>(':scope > .pin-value')
      if (shown) {
        if (!span) { span = h('span', { class: 'pin-value' }); cell.prepend(span) }
        const text = formatPinValue(values[key])
        if (span.textContent !== text) span.textContent = text
      } else span?.remove()
    }

    const issueText = nodeIssues.map(i => `${i.level}\n${i.message}`).join('\n\n')
    if (v.issueKey !== issueText) {
      v.issueKey = issueText
      v.body.querySelectorAll(':scope > .flow-issue').forEach(el => el.remove())
      v.body.append(...nodeIssues.map(i => h('div', { class: `flow-issue ${i.level}` }, i.message)))
    }
  }

  private patchEntitySelect(v: NodeView, select: HTMLSelectElement, p: Extract<ParamDef, { kind: 'entity' }>, value: ParamValue | undefined) {
    const entities = this.o.entities
    const known = typeof value === 'string' && value !== '' && entities.known(value)
    const missing = !!value && !known
    const groups = entities.groups(p.entities)
    const key = JSON.stringify([missing ? String(value) : null, groups])
    if (v.entityKeys.get(p.name) !== key) {
      v.entityKeys.set(p.name, key)
      select.replaceChildren(
        h('option', { value: '' }, '— choose —'),
        ...(missing ? [h('option', { value: String(value) }, '(deleted)')] : []),
        ...groups.map(g => h('optgroup', { label: g.label }, ...g.items.map(e => h('option', { value: e.value }, e.name)))))
    }
    select.className = missing ? 'missing' : ''
    if (select.value !== String(value ?? '')) select.value = String(value ?? '')
  }

  private renderToolbar(typesUsed: Set<PinType>) {
    const { graph, issues, pinColors } = this.o
    this.fitButton.disabled = !graph.nodes.length
    const errors = issues.filter(i => i.level === 'error').length
    const warnings = issues.length - errors
    const b = this.issuesButton
    b.className = `flow-issues${errors ? ' has-error' : warnings ? ' has-warning' : ''}`
    b.disabled = !issues.length
    b.title = issues.map(i => `${i.level}: ${i.message}`).join('\n')
    b.textContent = errors || warnings ? `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}` : 'No issues'
    const shown = [...Object.keys(pinColors), ...[...typesUsed].filter(t => !(t in pinColors))].filter(t => typesUsed.has(t))
    const key = JSON.stringify(shown.map(t => [t, this.color(t)]))
    if (this.legendKey !== key) {
      this.legendKey = key
      this.legend.replaceChildren(...shown.map(t => {
        const swatch = h('i')
        swatch.style.background = this.color(t)
        return h('span', {}, swatch, t)
      }))
    }
  }

  // The add-node menu: built when it opens, its list filtered as the search is typed.
  private renderMenu() {
    const menu = this.menu
    if (!menu) { this.menuEl?.remove(); this.menuEl = null; this.menuShown = null; return }
    if (this.menuShown === menu) return
    this.menuEl?.remove()
    this.menuShown = menu
    const c = menu.connect
    const el = h('div', { class: 'flow-menu' })
    el.style.left = `${menu.screen.x}px`
    el.style.top = `${menu.screen.y}px`
    el.addEventListener('pointerdown', stop)
    const input = h('input', { placeholder: c ? `Connect ${c.type}…` : 'Search nodes…' })
    const list = h('div', { class: 'flow-menu-list' })
    const fits = (d: NodeSpec) => !c || (c.dir === 'out' ? d.inputs : d.outputs).some(p => p.type === c.type)
    const matches = () => this.o.specs.filter(d => fits(d) && `${d.title} ${d.category}`.toLowerCase().includes(input.value.toLowerCase()))
    const fill = () => {
      const found = matches()
      const groups = (Object.keys(CATEGORY_LABEL) as Category[]).map(cat => [cat, found.filter(d => d.category === cat)] as const)
        .filter(([, ds]) => ds.length)
      list.replaceChildren(...groups.map(([cat, ds]) => h('div', {},
        h('div', { class: `flow-menu-cat cat-${cat}` }, CATEGORY_LABEL[cat]),
        ...ds.map(d => {
          const b = h('button', { title: d.description }, d.title)
          b.addEventListener('click', () => this.addNode(d, menu.world, menu.connect))
          return b
        }))))
      if (!groups.length) list.append(h('div', { class: 'flow-menu-none' }, 'No matching nodes'))
    }
    input.addEventListener('input', fill)
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') this.setMenu(null)
      if (e.key === 'Enter') { const first = matches()[0]; if (first) this.addNode(first, menu.world, menu.connect) }
    })
    fill()
    el.append(input, list)
    this.element.append(el)
    this.menuEl = el
    input.focus()
  }
}
