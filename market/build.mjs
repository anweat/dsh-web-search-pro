#!/usr/bin/env node
/**
 * Regenerate market/index.json with DSH's reference generator (apps/plugin-market-generator), which is not published to npm.
 *
 *   node market/build.mjs --dsh ~/codeproject/dsh-dev/platform/deepseek-harness [--tag dsh-v0.3.0-rc.1]
 *
 * The generator's source is exported from the given DSH checkout at the tag (`git archive`, the checkout is not touched) into a
 * temporary directory, its two workspace dependencies are pinned to the npm releases of the same version, its dependencies are
 * installed with scripts disabled, and it runs on market/plugins.txt. It only downloads and reads packages; it never installs or
 * runs plugin code. GITHUB_TOKEN is removed from its environment, so no GitHub request is made and no star count is written.
 * The cache lives in the temporary directory; nothing but market/index.json (and market/icons/ for large icons) is written here.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback }
const dsh = opt('--dsh')
const tag = opt('--tag', 'dsh-v0.3.0-rc.1')
if (!dsh) { console.error('usage: node market/build.mjs --dsh <deepseek-harness checkout> [--tag dsh-v0.3.0-rc.1]'); process.exit(2) }

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-market-gen-'))
try {
  const archive = execFileSync('git', ['-C', dsh, 'archive', tag, 'apps/plugin-market-generator'], { maxBuffer: 64 * 1024 * 1024 })
  execFileSync('tar', ['-x', '-C', work], { input: archive })
  const app = path.join(work, 'apps/plugin-market-generator')
  const manifestPath = path.join(app, 'package.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  for (const deps of [manifest.dependencies, manifest.devDependencies]) {
    for (const [name, range] of Object.entries(deps ?? {})) if (String(range).startsWith('workspace:')) deps[name] = manifest.version
  }
  delete manifest.private
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--loglevel=error'], { cwd: app, stdio: 'inherit' })
  const env = { ...process.env }
  delete env.GITHUB_TOKEN
  execFileSync(path.join(app, 'node_modules/.bin/tsx'), [
    'src/bin.ts',
    '--input', path.join(here, 'plugins.txt'),
    '--output', path.join(here, 'index.json'),
    '--cache', path.join(work, 'cache'),
    '--title', 'anweat DSH plugins',
    '--description', 'dsh-web-search-pro (web search) and @anweat/dsh-browser (browser runtime), from npm',
  ], { cwd: app, stdio: 'inherit', env })
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
