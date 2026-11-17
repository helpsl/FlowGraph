import type { FlowNode, ParamValue } from './graph'

// What a node looks like, as plain JSON: enough for the editor and the
// validator. Hosts whose behaviour lives elsewhere (Gem registers its nodes in
// Luau) send only these.

export type Category = 'event' | 'flow' | 'data' | 'action'

// 'exec' pins carry control flow; every other type names a kind of value. The
// host decides which value types exist (r20: token, number, bool, string).
export type PinType = string
export const EXEC = 'exec'

export interface PinDef { name: string; type: PinType; label?: string }

export type ParamDef =
  | { name: string; label?: string; kind: 'entity'; entities: string[] }
  | { name: string; label?: string; kind: 'number'; default: number; min?: number; step?: number }
  | { name: string; label?: string; kind: 'string'; default: string; placeholder?: string }
  | { name: string; label?: string; kind: 'bool'; default: boolean }
  | { name: string; label?: string; kind: 'enum'; options: string[]; default: string }

export interface NodeSpec {
  type: string
  title: string
  category: Category
  description: string
  inputs: PinDef[]
  outputs: PinDef[]
  // A data input with a param of the same name uses the param when unwired.
  params: ParamDef[]
}

export type SpecMap = Record<string, NodeSpec>

export const specMap = <S extends NodeSpec>(list: S[]): Record<string, S> => Object.fromEntries(list.map(d => [d.type, d]))

export function defaultParams(def: NodeSpec): Record<string, ParamValue> {
  const out: Record<string, ParamValue> = {}
  for (const p of def.params) out[p.name] = p.kind === 'entity' ? '' : p.default
  return out
}

export function findPin(def: NodeSpec, name: string, dir: 'in' | 'out'): PinDef | undefined {
  return (dir === 'in' ? def.inputs : def.outputs).find(p => p.name === name)
}

// The JSON-only part of a node definition (drops behaviour functions).
export function toSpec(def: NodeSpec): NodeSpec {
  const { type, title, category, description, inputs, outputs, params } = def
  return { type, title, category, description, inputs, outputs, params }
}

export type { FlowNode }
