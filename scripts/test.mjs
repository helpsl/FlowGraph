// Runs every src/**/*.test.ts with Node's built-in test runner (node:test).
// Vite, already used for the app, transpiles the TypeScript on the fly.
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runnerImport } from 'vite'

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(d =>
  d.isDirectory() ? walk(join(dir, d.name)) : d.name.endsWith('.test.ts') ? [join(dir, d.name)] : [])

for (const file of walk('src')) await runnerImport(resolve(file))
