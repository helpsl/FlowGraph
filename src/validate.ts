import type { FlowGraph, FlowNode } from './graph'
import { findPin, type NodeSpec, type ParamDef } from './spec'

export interface Issue {
  level: 'error' | 'warning'
  message: string
  node?: string
  edge?: string
}

export interface ValidateOptions {
  // For a set entity param: a message if the value no longer names anything.
  entityIssue?(value: string, param: ParamDef & { kind: 'entity' }, spec: NodeSpec): string | null
}

type Checked = NodeSpec & { check?(node: FlowNode): string | null }

// Structural checks every host shares: unknown node types, unset entity params,
// unconnected events, wires to missing pins, mismatched types, doubled data inputs.
export function validateGraph(graph: FlowGraph, specs: Record<string, Checked>, opts: ValidateOptions = {}): Issue[] {
  const issues: Issue[] = []
  const { nodes, edges } = graph
  const byId = new Map(nodes.map(n => [n.id, n]))

  for (const n of nodes) {
    const def = specs[n.type]
    if (!def) { issues.push({ level: 'error', node: n.id, message: `Unknown node type "${n.type}"` }); continue }
    for (const p of def.params) {
      if (p.kind !== 'entity') continue
      const v = n.params[p.name]
      const label = p.label ?? p.name
      if (!v) issues.push({ level: 'error', node: n.id, message: `${def.title}: "${label}" is not set` })
      else {
        const msg = opts.entityIssue?.(String(v), p, def)
        if (msg) issues.push({ level: 'error', node: n.id, message: msg })
      }
    }
    const extra = def.check?.(n)
    if (extra) issues.push({ level: 'warning', node: n.id, message: extra })
    if (def.category === 'event' && !edges.some(e => e.from.node === n.id)) {
      issues.push({ level: 'warning', node: n.id, message: `${def.title} is not connected to anything` })
    }
  }

  const dataInputs = new Set<string>()
  for (const e of edges) {
    const a = byId.get(e.from.node), b = byId.get(e.to.node)
    const pa = a && specs[a.type] && findPin(specs[a.type], e.from.pin, 'out')
    const pb = b && specs[b.type] && findPin(specs[b.type], e.to.pin, 'in')
    if (!pa || !pb) { issues.push({ level: 'error', edge: e.id, message: 'Wire points at a pin that does not exist' }); continue }
    // 'any' (a value whose type depends on what's wired, e.g. a device pin) fits any data pin, never exec.
    const fits = pa.type === pb.type || (pa.type === 'any' && pb.type !== 'exec') || (pb.type === 'any' && pa.type !== 'exec')
    if (!fits) issues.push({ level: 'error', edge: e.id, message: `Wire connects ${pa.type} to ${pb.type}` })
    if (pb.type !== 'exec') {
      const k = `${e.to.node}:${e.to.pin}`
      if (dataInputs.has(k)) issues.push({ level: 'error', edge: e.id, node: e.to.node, message: `Input "${pb.name}" has more than one wire` })
      dataInputs.add(k)
    }
  }
  return issues
}
