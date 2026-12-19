import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Commit, FlowEdge, FlowGraph, FlowNode, ParamValue, PinRef, Vec } from '../graph'
import { defaultParams, findPin, specMap, type Category, type NodeSpec, type ParamDef, type PinType } from '../spec'
import type { Tracer } from '../tracer'
import type { Issue } from '../validate'

// Visual language follows the WebGL2 state diagram: draggable translucent
// windows, hue-coded by category, joined by bezier arrows that start with a dot
// on the source row and end in an arrowhead on the target row.


// Choices for entity params: whatever the host's world has (r20: zones,
// markers, doors, lights; Gem: entities in the scene).
export interface EntityGroup { kind: string; label: string; items: { value: string; name: string }[] }
export interface EntityProvider {
  groups(kinds: string[]): EntityGroup[]
  known(value: string): boolean
}

export interface FlowEditorProps {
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

const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`

interface PinAnchor extends PinRef { dir: 'in' | 'out'; type: PinType }
interface PendingWire { anchor: PinAnchor; mouse: Vec; changed: boolean }
interface Menu { screen: Vec; world: Vec; connect?: PinAnchor }

// Horizontal-tangent bezier, as in the reference: leaves the source to the right
// and enters the target from the left, bowing out further for backward wires.
function wirePath(a: Vec, b: Vec) {
  const k = Math.max(50, Math.min(160, Math.abs(b.x - a.x) * 0.5 + (b.x < a.x ? 80 : 0)))
  return `M${a.x},${a.y} C${a.x + k},${a.y} ${b.x - k},${b.y} ${b.x},${b.y}`
}

function isTextField(t: EventTarget | null) {
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement
}

export function FlowEditor({ graph, specs, issues, onChange, tracer, pinColors = DEFAULT_PIN_COLORS, entities = NO_ENTITIES, pinValues }: FlowEditorProps) {
  const NODE_DEF_MAP = useMemo(() => specMap(specs), [specs])
  const WIRE_COLORS = pinColors
  const color = (t: PinType) => WIRE_COLORS[t] ?? FALLBACK_COLOR
  const rootRef = useRef<HTMLDivElement>(null)
  const worldRef = useRef<HTMLDivElement>(null)
  const graphRef = useRef(graph)
  graphRef.current = graph

  const [view, setView] = useState({ x: 40, y: 40, zoom: 1 })
  const viewRef = useRef(view)
  viewRef.current = view
  const [selected, setSelected] = useState<string[]>([])
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingWire | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)

  const issuesByNode = useMemo(() => {
    const m = new Map<string, Issue[]>()
    for (const i of issues) if (i.node) m.set(i.node, [...(m.get(i.node) ?? []), i])
    return m
  }, [issues])
  const badEdges = useMemo(() => new Set(issues.filter(i => i.edge).map(i => i.edge!)), [issues])

  const toWorld = (clientX: number, clientY: number): Vec => {
    const r = rootRef.current!.getBoundingClientRect()
    const v = viewRef.current
    return { x: (clientX - r.left - v.x) / v.zoom, y: (clientY - r.top - v.y) / v.zoom }
  }

  const pinEl = (a: PinRef & { dir: 'in' | 'out' }) =>
    worldRef.current?.querySelector<HTMLElement>(`[data-pin-node="${a.node}"][data-pin="${a.pin}"][data-dir="${a.dir}"]`)

  const anchorPos = (el: HTMLElement): Vec => {
    const w = worldRef.current!.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const z = viewRef.current.zoom
    return { x: (r.left + r.width / 2 - w.left) / z, y: (r.top + r.height / 2 - w.top) / z }
  }

  // Wires are positioned imperatively after every render, from where the pin
  // dots actually ended up in the DOM (rows can change height with content).
  useLayoutEffect(() => {
    const world = worldRef.current
    if (!world) return
    for (const e of graph.edges) {
      const a = pinEl({ ...e.from, dir: 'out' }), b = pinEl({ ...e.to, dir: 'in' })
      const d = a && b ? wirePath(anchorPos(a), anchorPos(b)) : ''
      world.querySelectorAll<SVGPathElement>(`[data-edge="${e.id}"]`).forEach(p => p.setAttribute('d', d))
    }
    const tmp = world.querySelector<SVGPathElement>('.flow-wire-pending')
    if (tmp && pending) {
      const el = pinEl(pending.anchor)
      if (el) {
        const p = anchorPos(el)
        tmp.setAttribute('d', pending.anchor.dir === 'out' ? wirePath(p, pending.mouse) : wirePath(pending.mouse, p))
      }
    }
  })

  // Flash nodes and wires as the preview runtime executes them.
  useEffect(() => tracer.subscribe(ev => {
    const world = worldRef.current
    if (!world) return
    if (ev.kind === 'edge') {
      world.querySelector(`.flow-wire[data-edge="${ev.edge}"]`)?.animate(
        [{ strokeWidth: 7, stroke: '#fde047' }, { strokeWidth: 2 }], { duration: 700, easing: 'ease-out' })
    } else if (ev.node) {
      const color = ev.kind === 'error' ? '#ef4444' : '#fde047'
      world.querySelector(`[data-node-id="${ev.node}"]`)?.animate(
        [{ boxShadow: `0 0 0 4px ${color}, 2px 2px 15px #000` }, { boxShadow: '0 0 0 0 transparent, 2px 2px 15px #000' }],
        { duration: ev.kind === 'error' ? 1500 : 700, easing: 'ease-out' })
    }
  }), [tracer])

  // Wheel zoom around the cursor. Native listener: React's wheel handlers are passive.
  useEffect(() => {
    const root = rootRef.current!
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.flow-menu')) return
      e.preventDefault()
      const r = root.getBoundingClientRect()
      const v = viewRef.current
      const zoom = Math.max(0.3, Math.min(2, v.zoom * Math.exp(-e.deltaY * 0.0015)))
      const mx = e.clientX - r.left, my = e.clientY - r.top
      setView({ zoom, x: mx - (mx - v.x) / v.zoom * zoom, y: my - (my - v.y) / v.zoom * zoom })
    }
    root.addEventListener('wheel', onWheel, { passive: false })
    return () => root.removeEventListener('wheel', onWheel)
  }, [])

  // ── graph edits ─────────────────────────────────────────────────────────────
  const update = (fn: (g: FlowGraph) => FlowGraph, commit: Commit) => onChange(fn(graphRef.current), commit)

  const setParam = (nodeId: string, name: string, value: ParamValue, commit: Commit) =>
    update(g => ({ ...g, nodes: g.nodes.map(n => n.id === nodeId ? { ...n, params: { ...n.params, [name]: value } } : n) }), commit)

  const deleteSelection = () => {
    if (selected.length) {
      const del = new Set(selected)
      update(g => ({
        nodes: g.nodes.filter(n => !del.has(n.id)),
        edges: g.edges.filter(e => !del.has(e.from.node) && !del.has(e.to.node)),
      }), 'now')
      setSelected([])
    } else if (selectedEdge) {
      update(g => ({ ...g, edges: g.edges.filter(e => e.id !== selectedEdge) }), 'now')
      setSelectedEdge(null)
    }
  }

  // Connects two pins (either order). A data input keeps only its newest wire.
  const connect = (g: FlowGraph, a: PinAnchor, b: PinAnchor): FlowGraph | null => {
    if (a.dir === b.dir || a.type !== b.type || a.node === b.node) return null
    const [out, inp] = a.dir === 'out' ? [a, b] : [b, a]
    const same = (e: FlowEdge) => e.from.node === out.node && e.from.pin === out.pin && e.to.node === inp.node && e.to.pin === inp.pin
    if (g.edges.some(same)) return g
    const edges = inp.type === 'exec' ? g.edges
      : g.edges.filter(e => !(e.to.node === inp.node && e.to.pin === inp.pin))
    return { ...g, edges: [...edges, { id: newId('e'), from: { node: out.node, pin: out.pin }, to: { node: inp.node, pin: inp.pin } }] }
  }

  const addNode = (def: NodeSpec, at: Vec, connectTo?: PinAnchor) => {
    const node: FlowNode = { id: newId('n'), type: def.type, x: Math.round(at.x), y: Math.round(at.y), params: defaultParams(def) }
    let g: FlowGraph = { ...graphRef.current, nodes: [...graphRef.current.nodes, node] }
    if (connectTo) {
      const pins = connectTo.dir === 'out' ? def.inputs : def.outputs
      const pin = pins.find(p => p.type === connectTo.type)
      if (pin) g = connect(g, connectTo, { node: node.id, pin: pin.name, dir: connectTo.dir === 'out' ? 'in' : 'out', type: pin.type }) ?? g
    }
    onChange(g, 'now')
    setSelected([node.id])
    setMenu(null)
  }

  // ── pointer interactions ────────────────────────────────────────────────────
  const startPan = (e: React.PointerEvent) => {
    const start = { x: e.clientX, y: e.clientY }, v0 = viewRef.current
    let moved = false
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true
      setView({ ...v0, x: v0.x + dx, y: v0.y + dy })
    }
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up)
      if (!moved) { setSelected([]); setSelectedEdge(null) }
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }

  const startNodeDrag = (e: React.PointerEvent, id: string) => {
    e.stopPropagation()
    const sel = e.shiftKey ? (selected.includes(id) ? selected.filter(s => s !== id) : [...selected, id])
      : selected.includes(id) ? selected : [id]
    setSelected(sel); setSelectedEdge(null)
    const startPos = new Map(graphRef.current.nodes.filter(n => sel.includes(n.id)).map(n => [n.id, { x: n.x, y: n.y }]))
    const start = { x: e.clientX, y: e.clientY }
    let moved = false
    const move = (ev: PointerEvent) => {
      const z = viewRef.current.zoom
      const dx = (ev.clientX - start.x) / z, dy = (ev.clientY - start.y) / z
      if (Math.abs(dx) + Math.abs(dy) > 2) moved = true
      if (!moved) return
      update(g => ({ ...g, nodes: g.nodes.map(n => {
        const p = startPos.get(n.id)
        return p ? { ...n, x: Math.round(p.x + dx), y: Math.round(p.y + dy) } : n
      }) }), 'none')
    }
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up)
      if (moved) update(g => g, 'now')
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }

  const startWire = (e: React.PointerEvent, anchor: PinAnchor) => {
    e.stopPropagation(); e.preventDefault()
    let from = anchor
    let changed = false
    // Grabbing a wired input picks the wire up from its source, Blueprint-style.
    if (anchor.dir === 'in') {
      const existing = [...graphRef.current.edges].reverse().find(ed => ed.to.node === anchor.node && ed.to.pin === anchor.pin)
      if (existing) {
        update(g => ({ ...g, edges: g.edges.filter(ed => ed.id !== existing.id) }), 'none')
        from = { node: existing.from.node, pin: existing.from.pin, dir: 'out', type: anchor.type }
        changed = true
      }
    }
    setPending({ anchor: from, mouse: toWorld(e.clientX, e.clientY), changed })
    const move = (ev: PointerEvent) => setPending(p => p && { ...p, mouse: toWorld(ev.clientX, ev.clientY) })
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up)
      setPending(null)
      const target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-pin]')
      if (target) {
        const t: PinAnchor = {
          node: target.dataset.pinNode!, pin: target.dataset.pin!,
          dir: target.dataset.dir as 'in' | 'out', type: target.dataset.type as PinType,
        }
        const g = connect(graphRef.current, from, t)
        if (g) { onChange(g, 'now'); return }
      } else if (!(document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.flow-node'))) {
        // Dropped on empty space: offer nodes that can take this wire.
        const r = rootRef.current!.getBoundingClientRect()
        setMenu({ screen: { x: ev.clientX - r.left, y: ev.clientY - r.top }, world: toWorld(ev.clientX, ev.clientY), connect: from })
      }
      if (changed) update(g => g, 'now')
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }

  const openMenuAt = (clientX: number, clientY: number) => {
    const r = rootRef.current!.getBoundingClientRect()
    setMenu({ screen: { x: clientX - r.left, y: clientY - r.top }, world: toWorld(clientX, clientY) })
  }

  const centerOn = (nodes: FlowNode[]) => {
    if (!nodes.length || !rootRef.current) return
    const r = rootRef.current.getBoundingClientRect()
    const minX = Math.min(...nodes.map(n => n.x)), minY = Math.min(...nodes.map(n => n.y))
    const maxX = Math.max(...nodes.map(n => n.x + 220)), maxY = Math.max(...nodes.map(n => n.y + 120))
    const zoom = Math.max(0.3, Math.min(1, Math.min(r.width / (maxX - minX + 80), r.height / (maxY - minY + 80))))
    setView({ zoom, x: r.width / 2 - (minX + maxX) / 2 * zoom, y: r.height / 2 - (minY + maxY) / 2 * zoom })
  }

  const [issueCursor, setIssueCursor] = useState(0)
  const gotoNextIssue = () => {
    const withNode = issues.filter(i => i.node || i.edge)
    if (!withNode.length) return
    const i = withNode[issueCursor % withNode.length]
    setIssueCursor(c => c + 1)
    const nodeId = i.node ?? graph.edges.find(e => e.id === i.edge)?.to.node
    const n = graph.nodes.find(n => n.id === nodeId)
    if (n) { centerOn([n]); setSelected([n.id]) }
  }

  const errors = issues.filter(i => i.level === 'error').length
  const warnings = issues.length - errors

  // ── rendering ───────────────────────────────────────────────────────────────
  const wiredInputs = useMemo(() => new Set(graph.edges.map(e => `${e.to.node}:${e.to.pin}`)), [graph.edges])

  const entityOptions = (kinds: string[]) => entities.groups(kinds).map(g => (
    <optgroup key={g.kind} label={g.label}>
      {g.items.map(e => <option key={e.value} value={e.value}>{e.name}</option>)}
    </optgroup>
  ))

  const paramEditor = (node: FlowNode, p: ParamDef) => {
    const v = node.params[p.name]
    const stop = (e: React.SyntheticEvent) => e.stopPropagation()
    switch (p.kind) {
      case 'entity': {
        const known = typeof v === 'string' && v !== '' && entities.known(v)
        return (
          <select value={String(v ?? '')} className={v && !known ? 'missing' : ''} onPointerDown={stop}
            onChange={e => setParam(node.id, p.name, e.target.value, 'now')}>
            <option value="">— choose —</option>
            {v && !known && <option value={String(v)}>(deleted)</option>}
            {entityOptions(p.entities)}
          </select>
        )
      }
      case 'enum':
        return (
          <select value={String(v)} onPointerDown={stop} onChange={e => setParam(node.id, p.name, e.target.value, 'now')}>
            {p.options.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        )
      case 'bool':
        return <input type="checkbox" checked={!!v} onPointerDown={stop}
          onChange={e => setParam(node.id, p.name, e.target.checked, 'now')} />
      case 'number':
        return <input type="number" value={Number(v)} step={p.step ?? 1} min={p.min} onPointerDown={stop}
          onChange={e => setParam(node.id, p.name, Number(e.target.value), 'later')} />
      case 'string':
        return <input type="text" value={String(v)} placeholder={p.placeholder} onPointerDown={stop}
          onChange={e => setParam(node.id, p.name, e.target.value, 'later')} />
    }
  }

  const pinDot = (node: FlowNode, pin: { name: string; type: PinType }, dir: 'in' | 'out') => (
    <span
      className={`pin-dot pin-${pin.type} pin-${dir}`}
      style={{ '--pin-color': color(pin.type) } as React.CSSProperties}
      data-pin-node={node.id} data-pin={pin.name} data-dir={dir} data-type={pin.type}
      title={`${pin.name} (${pin.type})`}
      onPointerDown={e => startWire(e, { node: node.id, pin: pin.name, dir, type: pin.type })}
    />
  )

  const renderNode = (node: FlowNode) => {
    const def = NODE_DEF_MAP[node.type]
    const nodeIssues = issuesByNode.get(node.id) ?? []
    const cls = ['flow-node', `cat-${def?.category ?? 'unknown'}`,
      selected.includes(node.id) ? 'selected' : '',
      nodeIssues.some(i => i.level === 'error') ? 'has-error' : nodeIssues.length ? 'has-warning' : ''].join(' ')
    if (!def) {
      return <div key={node.id} className={cls} data-node-id={node.id} style={{ left: node.x, top: node.y }}>
        <div className="flow-node-title" onPointerDown={e => startNodeDrag(e, node.id)}>Unknown: {node.type}</div>
      </div>
    }
    const rows = Math.max(def.inputs.length, def.outputs.length)
    const paramOnly = def.params.filter(p => !def.inputs.some(i => i.name === p.name))
    return (
      <div key={node.id} className={cls} data-node-id={node.id} style={{ left: node.x, top: node.y }}>
        <div className="flow-node-title" onPointerDown={e => startNodeDrag(e, node.id)}
          title={[def.description, ...nodeIssues.map(i => `⚠ ${i.message}`)].join('\n')}>
          {def.title}
        </div>
        <div className="flow-node-body">
          {Array.from({ length: rows }, (_, i) => {
            const inp = def.inputs[i], out = def.outputs[i]
            const inParam = inp && inp.type !== 'exec' && !wiredInputs.has(`${node.id}:${inp.name}`)
              ? def.params.find(p => p.name === inp.name) : undefined
            return (
              <div className="flow-row" key={i}>
                <div className="flow-in">
                  {inp && <>{pinDot(node, inp, 'in')}<span className="pin-label">{inp.label ?? (inp.type === 'exec' && inp.name === 'in' ? '' : inp.name)}</span>
                    {inParam && paramEditor(node, inParam)}</>}
                </div>
                <div className="flow-out">
                  {out && <>{pinValues && out.type !== 'exec' && `${node.id}:${out.name}` in pinValues &&
                    <span className="pin-value">{formatPinValue(pinValues[`${node.id}:${out.name}`])}</span>}
                    <span className="pin-label">{out.label ?? (out.type === 'exec' && out.name === 'out' ? '' : out.name)}</span>{pinDot(node, out, 'out')}</>}
                </div>
              </div>
            )
          })}
          {paramOnly.map(p => (
            <label className="flow-param" key={p.name}>
              <span>{p.label ?? p.name}</span>
              {paramEditor(node, p)}
            </label>
          ))}
          {nodeIssues.map((i, k) => <div key={k} className={`flow-issue ${i.level}`}>{i.message}</div>)}
        </div>
      </div>
    )
  }

  const edgeType = (e: FlowEdge): PinType => {
    const n = graph.nodes.find(n => n.id === e.from.node)
    return (n && NODE_DEF_MAP[n.type] && findPin(NODE_DEF_MAP[n.type], e.from.pin, 'out')?.type) || 'exec'
  }
  const typesUsed = new Set<PinType>([...graph.edges.map(edgeType), ...(pending ? [pending.anchor.type] : [])])

  return (
    <div className="flow-editor" ref={rootRef} tabIndex={0}
      style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${24 * view.zoom}px ${24 * view.zoom}px` }}
      onPointerDown={e => {
        rootRef.current?.focus({ preventScroll: true })
        if (e.button === 2) return
        if (!(e.target as HTMLElement).closest('.flow-node, .flow-menu, .flow-toolbar, .flow-wire-hit')) { setMenu(null); startPan(e) }
      }}
      onContextMenu={e => {
        if ((e.target as HTMLElement).closest('.flow-node, .flow-menu')) return
        e.preventDefault(); openMenuAt(e.clientX, e.clientY)
      }}
      onKeyDown={e => {
        if (isTextField(e.target)) return
        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); deleteSelection() }
        if (e.key === 'Escape') { setMenu(null); setSelected([]); setSelectedEdge(null) }
      }}
    >
      <div className="flow-world" ref={worldRef} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
        <svg className="flow-wires">
          <defs>
            {[...new Set([...Object.keys(WIRE_COLORS), ...typesUsed])].map(t => [t, color(t)] as const).map(([t, c]) => (
              <g key={t}>
                <marker id={`flow-arrow-${t}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto" fill={c}>
                  <path d="M 0 0 L 10 5 L 0 10 z" />
                </marker>
                <marker id={`flow-dot-${t}`} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="4" markerHeight="4" fill={c}>
                  <circle cx="5" cy="5" r="5" />
                </marker>
              </g>
            ))}
            <marker id="flow-arrow-bad" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto" fill="#ef4444">
              <path d="M 0 0 L 10 5 L 0 10 z" />
            </marker>
          </defs>
          {graph.edges.map(e => {
            const t = edgeType(e)
            const bad = badEdges.has(e.id)
            const stroke = bad ? '#ef4444' : color(t)
            return (
              <g key={e.id}>
                <path className="flow-wire-hit" data-edge={e.id}
                  onPointerDown={ev => { ev.stopPropagation(); setSelectedEdge(e.id); setSelected([]); rootRef.current?.focus() }} />
                <path className={`flow-wire${selectedEdge === e.id ? ' selected' : ''}${bad ? ' bad' : ''}`} data-edge={e.id}
                  stroke={stroke} markerStart={`url(#flow-dot-${t})`} markerEnd={bad ? 'url(#flow-arrow-bad)' : `url(#flow-arrow-${t})`} />
              </g>
            )
          })}
          {pending && <path className="flow-wire flow-wire-pending" stroke={color(pending.anchor.type)}
            markerEnd={`url(#flow-arrow-${pending.anchor.type})`} />}
        </svg>
        {graph.nodes.map(renderNode)}
      </div>

      <div className="flow-toolbar">
        <button onClick={e => { const r = (e.target as HTMLElement).getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4) }}>+ Node</button>
        <button onClick={() => centerOn(graph.nodes)} disabled={!graph.nodes.length}>Fit</button>
        <button className={`flow-issues${errors ? ' has-error' : warnings ? ' has-warning' : ''}`} onClick={gotoNextIssue}
          disabled={!issues.length} title={issues.map(i => `${i.level}: ${i.message}`).join('\n')}>
          {errors || warnings ? `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}` : 'No issues'}
        </button>
        <span className="flow-legend">
          {[...Object.keys(WIRE_COLORS), ...[...typesUsed].filter(t => !(t in WIRE_COLORS))].filter(t => typesUsed.has(t)).map(t =>
            <span key={t}><i style={{ background: color(t) }} />{t}</span>)}
        </span>
      </div>

      {graph.nodes.length === 0 && !menu && (
        <div className="flow-empty">Right-click (or “+ Node”) to add a node. Drag from a pin to wire it up.</div>
      )}

      {menu && <AddMenu specs={specs} menu={menu} onPick={def => addNode(def, menu.world, menu.connect)} onClose={() => setMenu(null)} />}
    </div>
  )
}

function AddMenu({ specs, menu, onPick, onClose }: { specs: NodeSpec[]; menu: Menu; onPick(def: NodeSpec): void; onClose(): void }) {
  const [q, setQ] = useState('')
  const c = menu.connect
  const fits = (d: NodeSpec) => !c || (c.dir === 'out' ? d.inputs : d.outputs).some(p => p.type === c.type)
  const list = specs.filter(d => fits(d) && `${d.title} ${d.category}`.toLowerCase().includes(q.toLowerCase()))
  const groups = (Object.keys(CATEGORY_LABEL) as Category[]).map(cat => [cat, list.filter(d => d.category === cat)] as const)
    .filter(([, ds]) => ds.length)
  return (
    <div className="flow-menu" style={{ left: menu.screen.x, top: menu.screen.y }} onPointerDown={e => e.stopPropagation()}>
      <input autoFocus placeholder={c ? `Connect ${c.type}…` : 'Search nodes…'} value={q} onChange={e => setQ(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') onClose()
          if (e.key === 'Enter' && list[0]) onPick(list[0])
        }} />
      <div className="flow-menu-list">
        {groups.map(([cat, ds]) => (
          <div key={cat}>
            <div className={`flow-menu-cat cat-${cat}`}>{CATEGORY_LABEL[cat]}</div>
            {ds.map(d => <button key={d.type} title={d.description} onClick={() => onPick(d)}>{d.title}</button>)}
          </div>
        ))}
        {!groups.length && <div className="flow-menu-none">No matching nodes</div>}
      </div>
    </div>
  )
}
