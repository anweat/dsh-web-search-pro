/**
 * The Chrome profile OpenCLI drives. Each Chrome profile with the Browser Bridge extension is one OpenCLI "profile" with its own logins;
 * the root option `--profile <alias|contextId>` (before the subcommand) picks it. Pure and import-free: the settings card (client bundle),
 * the standalone route and the dsh-browser route share it.
 * @module web-search-pro/cli/opencli-profile
 */

/** Why a configured `opencliProfile` cannot be used (undefined = fine or unset). */
export function opencliProfileProblem(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') return 'opencliProfile must be a string'
  const text = value.trim()
  if (text === '') return undefined
  if (text.length > 64) return 'opencliProfile is longer than 64 characters'
  if (/\s/.test(text)) return 'opencliProfile must not contain whitespace'
  if (text.startsWith('-')) return 'opencliProfile must not start with "-"'
  return undefined
}

/** The configured profile when it is set and valid. */
export function opencliProfileOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || opencliProfileProblem(value)) return undefined
  return value.trim() || undefined
}

/** The root argv of a command that talks to the browser: `--profile X` when a profile is configured, nothing otherwise. */
export function opencliProfileArgs(value: unknown): string[] {
  const profile = opencliProfileOf(value)
  return profile ? ['--profile', profile] : []
}

export interface OpencliConnectProblem {
  kind: 'profile_required' | 'profile_disconnected'
  /** The profile named by the "is not connected" message. */
  profile?: string
  message: string
  hint: string
}

const REQUIRED_RE = /multiple browser bridge profiles are connected|choose one with --profile/i
const DISCONNECTED_RE = /browser profile "([^"]+)" is not connected/i

/**
 * Splits the profile cases off OpenCLI's BROWSER_CONNECT (exit 69) by its message: several profiles are connected and none is chosen, or the
 * chosen one is not connected. Everything else under that code (no extension, daemon down) returns undefined and keeps the generic handling.
 */
export function classifyOpencliConnect(message: string | undefined): OpencliConnectProblem | undefined {
  if (!message) return undefined
  const gone = DISCONNECTED_RE.exec(message)
  if (gone) {
    const profile = gone[1]!
    return {
      kind: 'profile_disconnected', profile,
      message: 'opencli: 选定的 Chrome profile "' + profile + '" 没有连接（这不是登录问题）',
      hint: '打开该 Chrome profile 并确认已启用 OpenCLI 扩展，或在 wsp 设置 `opencliProfile` 里改成已连接的 profile（`opencli profile list` 可以查看）',
    }
  }
  if (REQUIRED_RE.test(message)) {
    return {
      kind: 'profile_required',
      message: 'opencli: OpenCLI 连着多个 Chrome profile，但没有选定用哪个（这不是登录问题）',
      hint: '在 wsp 设置 `opencliProfile` 里填 profile 的别名或 id（`opencli profile list` 可以查看），或运行 `opencli profile use <名字>` 设默认',
    }
  }
  return undefined
}
