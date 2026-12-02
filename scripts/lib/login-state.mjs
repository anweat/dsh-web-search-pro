/**
 * The pure and file-system parts of scripts/save-login.mjs, split out so they can be tested without a browser: where the login state
 * goes, whether that place is inside a git work tree, how a fresh state is merged into an existing file, and how it is written
 * (directory 0700, file 0600, one `.bak`). Nothing here opens a browser or touches the network.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** The login page of each platform the script knows, and the registrable domains whose cookies and storage belong to it. */
export const SITES = {
  zhihu: { page: 'https://www.zhihu.com/signin', domains: ['zhihu.com'] },
  weibo: { page: 'https://weibo.com/login.php', domains: ['weibo.com', 'weibo.cn'] },
  douban: { page: 'https://accounts.douban.com/passport/login', domains: ['douban.com'] },
  tieba: { page: 'https://tieba.baidu.com', domains: ['baidu.com'] },
  douyin: { page: 'https://www.douyin.com', domains: ['douyin.com'] },
  kuaishou: { page: 'https://www.kuaishou.com', domains: ['kuaishou.com'] },
  xiaohongshu: { page: 'https://www.xiaohongshu.com', domains: ['xiaohongshu.com'] },
}

export const DEFAULT_FILE_NAME = 'login-state.json'

/** dsh-browser's auth directory: `<DSH_HOME or ~/.dsh>/data/browser/auth`. */
export function defaultAuthDir(env = process.env, home = homeOf(env)) {
  const base = env.DSH_HOME && env.DSH_HOME.trim() ? env.DSH_HOME.trim() : path.join(home, '.dsh')
  return path.join(base, 'data', 'browser', 'auth')
}

export function homeOf(env = process.env) {
  return env.HOME || env.USERPROFILE || os.homedir()
}

/** The usage line, for `--help` and for the argument errors. */
export const USAGE = 'node scripts/save-login.mjs [platform] [output.json] [--force]\nnode scripts/save-login.mjs --url <登录页> --domains <域名1,域名2> [output.json] [--force]'

const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/

/** A comma list of domains as an array (lower case, no leading dot, no repeats); `{ error }` for an empty list or an entry that is no host name. */
export function parseDomains(value) {
  const list = [...new Set(String(value ?? '').split(',').map(d => d.trim().toLowerCase().replace(/^\./, '')).filter(Boolean))]
  if (!list.length) return { error: '--domains 要给出至少一个域名，例如 --domains wiki.corp,sso.corp' }
  const bad = list.find(d => !DOMAIN_PATTERN.test(d))
  if (bad) return { error: '--domains 里的「' + bad + '」不是域名（只写主机名，不带 http:// 和路径）' }
  return { domains: list }
}

/**
 * `[platform] [output.json] [--force]`, or `--url <login page> --domains <d1,d2> [output.json] [--force]` for an own platform
 * (platforms.*): then there is no platform, the page to open is the URL, and only the cookies and storage of those domains are saved.
 * The output path is optional: an explicit one wins over the default place.
 * Returns `{ error }` for an unknown flag, a flag without its value, `--url` without `--domains` (or the reverse), or too many arguments.
 */
export function parseArgs(argv) {
  const positional = []
  let force = false
  let help = false
  let url
  let domains
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const flag = /^--(url|domains)(?:=(.*))?$/.exec(arg)
    if (arg === '--force') force = true
    else if (arg === '--help' || arg === '-h') help = true
    else if (flag) {
      const value = flag[2] !== undefined ? flag[2] : argv[++i]
      if (value === undefined || value === '' || (flag[2] === undefined && value.startsWith('--'))) return { error: '--' + flag[1] + ' 后面要跟一个值' }
      if (flag[1] === 'url') url = value
      else domains = value
    }
    else if (arg.startsWith('--')) return { error: '未知参数 ' + arg + '（可用: --force, --url, --domains, --help）' }
    else positional.push(arg)
  }
  if (url !== undefined || domains !== undefined) {
    if (url === undefined) return { error: '--domains 要和 --url 一起用：node scripts/save-login.mjs --url <登录页> --domains <域名1,域名2> [output.json]' }
    if (domains === undefined) return { error: '--url 要和 --domains 一起用：只保存这些域名的登录态，不会把整个浏览器的 cookie 都存下来' }
    let page
    try { page = new URL(url) } catch { return { error: '--url 不是有效的网址：' + url } }
    if (page.protocol !== 'https:' && page.protocol !== 'http:') return { error: '--url 只能是 http 或 https 网址：' + url }
    const parsed = parseDomains(domains)
    if (parsed.error) return { error: parsed.error }
    if (positional.length > 1) return { error: '参数太多：node scripts/save-login.mjs --url <登录页> --domains <域名1,域名2> [output.json] [--force]' }
    return { which: undefined, out: positional[0], force, help, custom: { url: page.href, domains: parsed.domains } }
  }
  if (positional.length > 2) return { error: '参数太多：node scripts/save-login.mjs [platform] [output.json] [--force]' }
  return { which: positional[0] || 'all', out: positional[1], force, help }
}

/** Where the state is written: the explicit path (against the current directory), else the default file in dsh-browser's auth directory. */
export function resolveOutput(explicit, { env = process.env, home = homeOf(env), cwd = process.cwd() } = {}) {
  if (explicit) return { file: path.resolve(cwd, explicit), explicit: true }
  return { file: path.join(defaultAuthDir(env, home), DEFAULT_FILE_NAME), explicit: false }
}

/** The git work tree a file would land in (the nearest ancestor holding `.git`, a directory or a worktree file), or undefined. */
export function gitWorkTreeOf(file, exists = fs.existsSync) {
  let dir = path.dirname(path.resolve(file))
  for (;;) {
    if (exists(path.join(dir, '.git'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/** Whether Playwright's `storageState({ indexedDB: true })` exists (added in 1.51). */
export function supportsIndexedDb(version) {
  const m = /^(\d+)\.(\d+)/.exec(String(version || ''))
  return !!m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 51))
}

/** Whether a cookie domain or a host belongs to one of the registrable domains (`.www.zhihu.com` and `zhihu.com` both belong to `zhihu.com`). */
export function belongsTo(host, domains) {
  const h = String(host || '').replace(/^\./, '').toLowerCase()
  return domains.some(d => h === d || h.endsWith('.' + d))
}

const hostOfOrigin = origin => { try { return new URL(origin).hostname } catch { return '' } }

/** A storage state, or undefined for anything that is not one. */
export function asStorageState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  if (!Array.isArray(value.cookies) || !Array.isArray(value.origins)) return undefined
  return value
}

/**
 * Merge a fresh state into the one on file: the cookies and origins that belong to the sites logged in now (`domains`) are REPLACED
 * by the fresh ones, everything else of the file is kept. A fresh cookie wins over an old one of the same name, domain and path.
 */
export function mergeStorageState(existing, fresh, domains) {
  const old = asStorageState(existing)
  const next = asStorageState(fresh) ?? { cookies: [], origins: [] }
  if (!old) return next
  const keptCookies = old.cookies.filter(c => !belongsTo(c?.domain, domains))
  const keptOrigins = old.origins.filter(o => !belongsTo(hostOfOrigin(o?.origin), domains))
  const cookies = new Map()
  for (const c of [...keptCookies, ...next.cookies]) cookies.set([c.name, c.domain, c.path].join('\u0000'), c)
  const origins = new Map()
  for (const o of [...keptOrigins, ...next.origins]) origins.set(o.origin, o)
  return { ...old, ...next, cookies: [...cookies.values()], origins: [...origins.values()] }
}

/** A fresh state without the sites the user skipped: the visitor cookies their login page left must not replace a saved login. */
export function withoutSites(fresh, domains) {
  if (!domains.length) return fresh
  return { ...fresh, cookies: (fresh.cookies ?? []).filter(c => !belongsTo(c?.domain, domains)), origins: (fresh.origins ?? []).filter(o => !belongsTo(hostOfOrigin(o?.origin), domains)) }
}

/** A fresh state reduced to the cookies and storage of `domains` (an own platform: nothing else of the browser is saved). */
export function onlyDomains(fresh, domains) {
  return { ...fresh, cookies: (fresh?.cookies ?? []).filter(c => belongsTo(c?.domain, domains)), origins: (fresh?.origins ?? []).filter(o => belongsTo(hostOfOrigin(o?.origin), domains)) }
}

/** A file mode (`0o600`) on platforms that have modes; Windows ACLs ignore it. */
function tighten(target, mode) { try { fs.chmodSync(target, mode) } catch { /* not supported here */ } }

/** The rename codes that mean "another process has the target open" (antivirus, indexer; mostly Windows) and may pass in a moment. */
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
/** Pauses between the attempts of the final rename, in ms: seven attempts, about 2 s in all. */
export const RENAME_RETRY_DELAYS = [50, 100, 200, 400, 600, 650]

const sleepSync = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

/**
 * Move the finished temporary file over the target. Busy-file codes are retried with a short backoff (the function stays sync: it
 * is a one-shot script); anything else fails at once. When it still fails the temporary file is KEPT (it holds the login the user
 * just made, mode 0600, same directory) and the error says, in Chinese, where it is and what to do.
 */
function renameWithRetry(tmp, file, rename, sleep) {
  for (let attempt = 0; ; attempt++) {
    try { rename(tmp, file); return } catch (e) {
      const code = e && e.code
      if (BUSY_CODES.has(code) && attempt < RENAME_RETRY_DELAYS.length) { sleep(RENAME_RETRY_DELAYS[attempt]); continue }
      const error = new Error(
        '登录态已取得，但没能写入 ' + file + '（' + (code || String(e)) + '）。'
        + '登录态完整地保存在临时文件 ' + tmp + '（权限 0600，保留未删）。'
        + (BUSY_CODES.has(code) ? '多半是别的程序（杀毒软件、索引服务、编辑器等）正占着目标文件：先关掉占用它的程序，' : '请先排除上面的错误，')
        + '再把临时文件改名为 ' + file + '，或重新运行本脚本。' + (fs.existsSync(file + '.bak') ? '旧文件的备份在 ' + file + '.bak。' : ''))
      error.code = code
      error.tmp = tmp
      error.file = file
      error.cause = e
      throw error
    }
  }
}

/**
 * Write the state: create the directory with mode 0700 (and tighten dsh-browser's own auth directory if it exists), merge into an
 * existing file after keeping ONE `.bak` of it, write the file with mode 0600 through a temporary file in the same directory.
 * Returns what was done. The caller has checked the git rule.
 */
export function saveLoginState({ file, fresh, domains, ownDir, rename = fs.renameSync, sleep = sleepSync }) {
  const dir = path.dirname(file)
  const created = !fs.existsSync(dir)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (created || ownDir) tighten(dir, 0o700)
  let existing
  let note = 'created'
  let unreadable = false
  if (fs.existsSync(file)) {
    try { existing = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { unreadable = true }
    fs.copyFileSync(file, file + '.bak')
    tighten(file + '.bak', 0o600)
    note = unreadable || !asStorageState(existing) ? 'replaced (the old file was not a storage state; it is kept as .bak)' : 'merged'
  }
  const merged = mergeStorageState(existing, fresh, domains)
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), { encoding: 'utf8', mode: 0o600 })
  tighten(tmp, 0o600)
  renameWithRetry(tmp, file, rename, sleep)
  tighten(file, 0o600)
  return { file, note, backup: note === 'created' ? undefined : file + '.bak', cookies: merged.cookies.length, origins: merged.origins.length }
}
