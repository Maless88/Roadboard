import { optionalEnv } from "@roadboard/config";
import type { CoreApiClient } from "./clients/core-api.client.js";


/** Per-request labels from the HTTP MCP request. Untrusted: display only, never used for authorization. */
export interface ToolCallContext {
  agentSlug: string;
  projectId: string | null;
}


export const EMPTY_TOOL_CALL_CONTEXT: ToolCallContext = { agentSlug: "", projectId: null };


export interface ToolApprovalOptions {
  timeoutSec: number;
  pollIntervalMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}


function parseTimeoutSec(raw: string): number {

  const value = Number(raw);

  if (!Number.isInteger(value) || value < 1 || value > 3600) {
    return 600;
  }

  return value;
}


export const TOOL_APPROVAL_TIMEOUT_SEC = parseTimeoutSec(optionalEnv("TOOL_APPROVAL_TIMEOUT_SEC", "600"));


const DEFAULT_OPTIONS: ToolApprovalOptions = {
  timeoutSec: TOOL_APPROVAL_TIMEOUT_SEC,
  pollIntervalMs: 2000,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};


type PermissionDecision =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };


type TextResponse = { content: { type: "text"; text: string }[] };


function decisionResponse(decision: PermissionDecision): TextResponse {

  // Contract verified empirically (claude 2.1.280): one text item holding the decision as JSON.
  return { content: [{ type: "text", text: JSON.stringify(decision) }] };
}


function deny(message: string): TextResponse {

  return decisionResponse({ behavior: "deny", message });
}


/**
 * Handler of the `approve_tool_permission` MCP tool (Claude Code --permission-prompt-tool).
 * Input: { tool_name, input, tool_use_id }. Creates a pending request, polls until a human
 * decides or the timeout elapses. Fails closed: every error path returns a deny.
 */
export async function requestToolApproval(
  client: CoreApiClient,
  args: Record<string, unknown>,
  context: ToolCallContext = EMPTY_TOOL_CALL_CONTEXT,
  overrides: Partial<ToolApprovalOptions> = {},
): Promise<TextResponse> {

  const options = { ...DEFAULT_OPTIONS, ...overrides };
  const timeoutMessage = `No human approved within ${options.timeoutSec} s. Do not retry this action.`;
  const toolName = args.tool_name;
  const input = args.input;

  if (typeof toolName !== "string" || !toolName || !input || typeof input !== "object" || Array.isArray(input)) {
    return deny("Invalid permission request. The action was not approved.");
  }

  const toolInput = input as Record<string, unknown>;

  try {
    const created = await client.createToolApproval({
      toolName,
      toolInput,
      agentSlug: context.agentSlug || undefined,
      projectId: context.projectId ?? undefined,
      timeoutSec: options.timeoutSec,
    });

    if ("rateLimited" in created) {
      return deny("Too many pending approvals. Do not retry.");
    }

    const deadline = options.now() + options.timeoutSec * 1000;

    while (options.now() < deadline) {
      await options.sleep(options.pollIntervalMs);
      const state = await client.getToolApproval(created.id);

      if (state.status === "approved") {
        return decisionResponse({ behavior: "allow", updatedInput: toolInput });
      }

      if (state.status === "denied") {
        return deny(`Denied by the user${state.reason ? `: ${state.reason}` : ""}.`);
      }

      if (state.status === "expired") {
        return deny(timeoutMessage);
      }
    }

    return deny(timeoutMessage);
  } catch {
    return deny("Tool approval is unavailable. The action was not approved.");
  }
}
