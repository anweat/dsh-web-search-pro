#!/usr/bin/env node
// dsh-web-mcp: the web-search-pro MCP server over stdio.
// In a checkout (src/ present) it runs the TypeScript sources with Node's type transform (Node >= 22.19), so a
// browser loaded from another checkout's src/standalone.ts works too; a package without src/ uses lib/mcp/main.js.
// DSH_WEB_MCP_FROM_BUILD=1 forces the build. stdout belongs to the MCP protocol: nothing else is printed there.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const built = path.join(root, 'lib', 'mcp', 'main.js')
const source = path.join(root, 'src', 'mcp', 'main.ts')

if (fs.existsSync(built) && (!fs.existsSync(source) || process.env.DSH_WEB_MCP_FROM_BUILD === '1')) {
  await import(pathToFileURL(built).href)
} else {
  const child = spawn(process.execPath, ['--experimental-transform-types', '--no-warnings', source], { stdio: 'inherit', env: process.env })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
}
