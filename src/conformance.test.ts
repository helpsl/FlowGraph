import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runCase, type Case } from './conformance'

const { cases } = JSON.parse(readFileSync(new URL('../conformance/cases.json', import.meta.url), 'utf8')) as { cases: Case[] }

describe('conformance (TypeScript engine)', () => {
  for (const c of cases) it(c.name, () => {
    assert.ok(c.expect, 'no expect: run npm run conformance:update')
    assert.deepEqual(runCase(c), c.expect)
  })
})
