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
export declare const APPROVAL_MODES: readonly ["auto", "elicit", "client", "readonly"];
export type ApprovalMode = typeof APPROVAL_MODES[number];
export interface ApprovalSetting {
    mode: ApprovalMode;
    /** The variable the mode came from. */
    name: string;
    /** The raw value when it was not a known mode (the mode is then `auto`). */
    invalid?: string;
}
export declare function approvalSetting(env: NodeJS.ProcessEnv): ApprovalSetting;
/** The browser's standalone ask mode for an approval mode: only `client` lets ask-class browser calls through. */
export declare function browserAskFor(mode: ApprovalMode): 'allow' | 'deny';
export type ApprovalVerdict = {
    ok: true;
    by: 'client' | 'user';
} | {
    ok: false;
    message: string;
    hint: string;
};
/** The client side of elicitation, as the server sees it (server.ts wires it to the MCP SDK). */
export interface Elicitor {
    /** True when the connected client declared form elicitation. */
    supported(): boolean;
    /** Ask a yes/no question; resolves to whether the user approved. */
    confirm(message: string, signal?: AbortSignal): Promise<'approved' | 'declined' | 'cancelled'>;
}
export type Approver = (action: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<ApprovalVerdict>;
/** The approval check `web_admin` runs before any write action. */
export declare function createApprover(mode: ApprovalMode, elicitor: Elicitor): Approver;
/** What the user is shown: the action and its arguments, shortened. */
export declare function approvalMessage(action: string, args: Record<string, unknown>): string;
/** The form-elicitation schema of the yes/no question. */
export declare const CONFIRM_SCHEMA: {
    readonly type: "object";
    readonly properties: {
        readonly approve: {
            readonly type: "boolean";
            readonly title: "Approve this action";
            readonly description: "Run the write action shown above.";
            readonly default: false;
        };
    };
    readonly required: readonly ["approve"];
};
/** Line for the server log and web_index. */
export declare function describeApproval(setting: ApprovalSetting, elicitation: boolean | undefined): string;
