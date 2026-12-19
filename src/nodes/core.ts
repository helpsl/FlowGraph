import type { BaseCtx, NodeDef } from '../engine'
import type { PinDef } from '../spec'

// Nodes every host gets: flow control, variables and simple data. They use
// only BaseCtx, so they run unchanged in r20, Gem or a test.

export const EXEC_IN: PinDef = { name: 'in', type: 'exec' }
export const EXEC_OUT: PinDef = { name: 'out', type: 'exec' }

export const num = (v: unknown) => typeof v === 'number' ? v : Number(v) || 0

type Core = NodeDef<BaseCtx<unknown>, never>

export const Branch: Core = {
  type: 'Branch', title: 'Branch', category: 'flow',
  description: 'Continues on "true" or "false" depending on the condition.',
  inputs: [EXEC_IN, { name: 'cond', type: 'bool', label: 'condition' }],
  outputs: [{ name: 'true', type: 'exec' }, { name: 'false', type: 'exec' }],
  params: [{ name: 'cond', kind: 'bool', default: false }],
  run: ctx => ctx.input('cond') ? 'true' : 'false',
}

export const Once: Core = {
  type: 'Once', title: 'Once', category: 'flow',
  description: 'Lets execution through the first time only, until "reset" fires.',
  inputs: [EXEC_IN, { name: 'reset', type: 'exec' }], outputs: [EXEC_OUT], params: [],
  run: ctx => {
    if (ctx.entry === 'reset') { ctx.state.done = false; return null }
    if (ctx.state.done) return null
    ctx.state.done = true
    return 'out'
  },
}

export const Cooldown: Core = {
  type: 'Cooldown', title: 'Cooldown', category: 'flow',
  description: 'Passes through at most once per cooldown period; otherwise continues on "blocked".',
  inputs: [EXEC_IN], outputs: [EXEC_OUT, { name: 'blocked', type: 'exec' }],
  params: [{ name: 'seconds', kind: 'number', default: 6, min: 0, step: 1 }],
  run: ctx => {
    const now = ctx.now()
    const last = typeof ctx.state.last === 'number' ? ctx.state.last : -Infinity
    if (now - last < num(ctx.param('seconds')) * 1000) return 'blocked'
    ctx.state.last = now
    return 'out'
  },
}

export const Gate: Core = {
  type: 'Gate', title: 'Gate', category: 'flow',
  description: 'Passes "in" through only while open. Open, close or toggle it from other paths.',
  inputs: [EXEC_IN, { name: 'open', type: 'exec' }, { name: 'close', type: 'exec' }, { name: 'toggle', type: 'exec' }],
  outputs: [EXEC_OUT],
  params: [{ name: 'startOpen', label: 'start open', kind: 'bool', default: true }],
  run: ctx => {
    const open = typeof ctx.state.open === 'boolean' ? ctx.state.open : !!ctx.param('startOpen')
    if (ctx.entry === 'open') { ctx.state.open = true; return null }
    if (ctx.entry === 'close') { ctx.state.open = false; return null }
    if (ctx.entry === 'toggle') { ctx.state.open = !open; return null }
    return open ? 'out' : null
  },
}

export const Sequence: Core = {
  type: 'Sequence', title: 'Sequence', category: 'flow',
  description: 'Runs each output in order; each branch finishes before the next starts.',
  inputs: [EXEC_IN],
  outputs: [{ name: 'then1', type: 'exec' }, { name: 'then2', type: 'exec' }, { name: 'then3', type: 'exec' }],
  params: [],
  run: () => ['then1', 'then2', 'then3'],
}

export const Delay: Core = {
  type: 'Delay', title: 'Delay', category: 'flow',
  description: 'Waits, then continues.',
  inputs: [EXEC_IN], outputs: [EXEC_OUT],
  params: [{ name: 'seconds', kind: 'number', default: 1, min: 0, step: 0.5 }],
  run: ctx => ({ delayMs: num(ctx.param('seconds')) * 1000, pin: 'out' }),
}

export const Chance: Core = {
  type: 'Chance', title: 'Chance', category: 'flow',
  description: 'Continues on "pass" with the given percent chance, otherwise "fail".',
  inputs: [EXEC_IN], outputs: [{ name: 'pass', type: 'exec' }, { name: 'fail', type: 'exec' }],
  params: [{ name: 'percent', kind: 'number', default: 50, min: 0, step: 5 }],
  run: ctx => (ctx.random() * 100 < num(ctx.param('percent')) ? 'pass' : 'fail'),
}

export const GetVar: Core = {
  type: 'GetVar', title: 'Get Variable', category: 'data',
  description: 'Reads a variable (numbers; unset variables are 0).',
  inputs: [], outputs: [{ name: 'value', type: 'number' }],
  params: [{ name: 'name', kind: 'string', default: 'counter' }],
  evaluate: ctx => ({ value: ctx.vars[String(ctx.param('name'))] ?? 0 }),
}

export const Compare: Core = {
  type: 'Compare', title: 'Compare', category: 'data',
  description: 'Compares two numbers.',
  inputs: [{ name: 'a', type: 'number' }, { name: 'b', type: 'number' }],
  outputs: [{ name: 'result', type: 'bool' }],
  params: [
    { name: 'a', kind: 'number', default: 0 },
    { name: 'op', kind: 'enum', options: ['==', '!=', '<', '<=', '>', '>='], default: '>=' },
    { name: 'b', kind: 'number', default: 0 },
  ],
  evaluate: ctx => {
    const a = num(ctx.input('a')), b = num(ctx.input('b'))
    const r = ({ '==': a === b, '!=': a !== b, '<': a < b, '<=': a <= b, '>': a > b, '>=': a >= b } as Record<string, boolean>)[String(ctx.param('op'))] ?? false
    return { result: r }
  },
}

export const Not: Core = {
  type: 'Not', title: 'Not', category: 'data',
  description: 'Inverts a condition.',
  inputs: [{ name: 'value', type: 'bool' }], outputs: [{ name: 'result', type: 'bool' }],
  params: [{ name: 'value', kind: 'bool', default: false }],
  evaluate: ctx => ({ result: !ctx.input('value') }),
}

const gate = (type: string, title: string, description: string, op: (a: boolean, b: boolean) => boolean): Core => ({
  type, title, category: 'data', description,
  inputs: [{ name: 'a', type: 'bool' }, { name: 'b', type: 'bool' }], outputs: [{ name: 'result', type: 'bool' }],
  params: [{ name: 'a', kind: 'bool', default: false }, { name: 'b', kind: 'bool', default: false }],
  evaluate: ctx => ({ result: op(!!ctx.input('a'), !!ctx.input('b')) }),
})
export const And = gate('And', 'And', 'True when both conditions are true. Chain several for more.', (a, b) => a && b)
export const Or = gate('Or', 'Or', 'True when either condition is true. Chain several for more.', (a, b) => a || b)

export const SetVar: Core = {
  type: 'SetVar', title: 'Set Variable', category: 'action',
  description: 'Sets or adds to a variable.',
  inputs: [EXEC_IN, { name: 'value', type: 'number' }], outputs: [EXEC_OUT],
  params: [
    { name: 'name', kind: 'string', default: 'counter' },
    { name: 'mode', kind: 'enum', options: ['set', 'add'], default: 'add' },
    { name: 'value', kind: 'number', default: 1 },
  ],
  run: ctx => {
    const name = String(ctx.param('name'))
    const v = num(ctx.input('value'))
    ctx.vars[name] = ctx.param('mode') === 'set' ? v : (ctx.vars[name] ?? 0) + v
    return 'out'
  },
}

export const CORE_NODES: Core[] = [Branch, Once, Cooldown, Gate, Sequence, Delay, Chance, GetVar, Compare, Not, And, Or, SetVar]
