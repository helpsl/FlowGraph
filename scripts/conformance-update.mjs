// Records each conformance case's expect from the TypeScript engine.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runnerImport } from 'vite'

const file = resolve('conformance/cases.json')
const data = JSON.parse(readFileSync(file, 'utf8'))
const { module } = await runnerImport(resolve('src/conformance.ts'))
for (const c of data.cases) c.expect = module.runCase(c)
// One case per block, compact arrays: readable diffs.
const text = JSON.stringify(data, null, 2).replace(/\[\s+([^\[\]{}]*?)\s+\]/g, (_, body) => `[${body.replace(/\s*\n\s*/g, ' ')}]`)
writeFileSync(file, text + '\n')
console.log(`recorded ${data.cases.length} cases`)
