/**
 * Who approves a write action (`web_admin`) when no dsh host is there to ask.
 *
 * Inside dsh every action that changes state goes through the host's approval prompt. An MCP client may or may not
 * have a per-tool permission prompt of its own (Claude Code does, many do not), so the server cannot assume one. The
 * mode comes from `DSH_WEB_APPROVAL` (legacy alias `CLAUDE_WEB_APPROVAL`):
 *
 * | mode       | `web_admin`                                                                      | browser calls dsh would ask about |
 * |------------|----------------------------------------------------------------------------------|-----------------------------------|
 * | `auto`     | default: asks the user through MCP elicitation when the client supports it, otherwise refuses | refused            |
 * | `elicit`   | asks through elicitation; refuses when the client cannot be asked                | refused                           |
 * | `client`   | runs: the client's own per-tool permission prompt is the approval                | allowed (client prompt)           |
 * | `readonly` | not offered at all                                                               | refused                           |
 *
 * So a client without any approval prompt can only read unless the user opts in, and an opt-in that trusts the client
 * (`client`) is explicit. An unknown value falls back to `auto` and says so in the log.
 * @module web-search-pro/mcp/approval
 */
import { webEnv } from "./env.js";
export const APPROVAL_MODES = ['auto', 'elicit', 'client', 'readonly'];
export function approvalSetting(env) {
    const { value, name } = webEnv(env, 'APPROVAL');
    if (!value)
        return { mode: 'auto', name };
    const lowered = value.toLowerCase();
    if (APPROVAL_MODES.includes(lowered))
        return { mode: lowered, name };
    return { mode: 'auto', name, invalid: value };
}
/** The browser's standalone ask mode for an approval mode: only `client` lets ask-class browser calls through. */
export function browserAskFor(mode) {
    return mode === 'client' ? 'allow' : 'deny';
}
const ENABLE_HINT = 'Writes need the user\'s approval. Use a client that supports MCP elicitation, or have the user set DSH_WEB_APPROVAL=client in this server\'s configuration if their client asks before every web_admin call. Do not retry.';
/** The approval check `web_admin` runs before any write action. */
export function createApprover(mode, elicitor) {
    return async (action, args, signal) => {
        if (mode === 'client')
            return { ok: true, by: 'client' };
        if (mode === 'readonly')
            return { ok: false, message: `${action} not run: this server is read-only (DSH_WEB_APPROVAL=readonly)`, hint: 'Tell the user; only they can change the server configuration.' };
        if (!elicitor.supported()) {
            return { ok: false, message: `${action} not run: this client cannot be asked to approve it (no MCP elicitation)`, hint: ENABLE_HINT };
        }
        let answer;
        try {
            answer = await elicitor.confirm(approvalMessage(action, args), signal);
        }
        catch (error) {
            return { ok: false, message: `${action} not run: asking the user failed (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`, hint: ENABLE_HINT };
        }
        if (answer === 'approved')
            return { ok: true, by: 'user' };
        return { ok: false, message: `${action} not run: the user ${answer === 'declined' ? 'declined' : 'dismissed'} the approval`, hint: 'Respect the decision; do not retry the same call unless the user asks.' };
    };
}
const MAX_ARGS_CHARS = 800;
/** What the user is shown: the action and its arguments, shortened. */
export function approvalMessage(action, args) {
    let shown;
    try {
        shown = JSON.stringify(args);
    }
    catch {
        shown = '(arguments not printable)';
    }
    if (shown.length > MAX_ARGS_CHARS)
        shown = shown.slice(0, MAX_ARGS_CHARS) + '…';
    return `dsh-web wants to run ${action}, which changes stored data or the machine.\nArguments: ${shown}\nApprove?`;
}
/** The form-elicitation schema of the yes/no question. */
export const CONFIRM_SCHEMA = {
    type: 'object',
    properties: {
        approve: { type: 'boolean', title: 'Approve this action', description: 'Run the write action shown above.', default: false },
    },
    required: ['approve'],
};
/** Line for the server log and web_index. */
export function describeApproval(setting, elicitation) {
    const invalid = setting.invalid !== undefined ? ` (unknown ${setting.name} value ignored)` : '';
    switch (setting.mode) {
        case 'client': return `approval: client — web_admin runs; the client's per-tool permission prompt is the approval${invalid}`;
        case 'readonly': return `approval: readonly — web_admin is not offered${invalid}`;
        case 'elicit': return `approval: elicit — web_admin asks the user through MCP elicitation, refused when the client cannot be asked${invalid}`;
        default: return `approval: auto — web_admin asks the user through MCP elicitation${elicitation === undefined ? '' : elicitation ? ' (client supports it)' : ' (this client does not support it: writes are refused)'}${invalid}`;
    }
}
//# sourceMappingURL=approval.js.map