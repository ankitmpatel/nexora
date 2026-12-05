/**
 * Hands a "describe with AI" request from the New workflow modal to the editor's assistant dock.
 * Kept in sessionStorage (not the URL) so the description stays out of history and server logs,
 * and in its own module so the agents page doesn't pull in the editor bundle.
 */
const key = (workflowId: string) => `agentflow.assistantPrompt.${workflowId}`;

/** Name given to workflows created from a description; the assistant renames them. */
export const AI_PLACEHOLDER_NAME = "Untitled workflow";

export function queueAssistantPrompt(workflowId: string, prompt: string) {
  try {
    sessionStorage.setItem(key(workflowId), prompt);
  } catch {
    // storage unavailable: the user can still type the request in the dock
  }
}

/** Read the queued prompt without removing it; call clearAssistantPrompt once it has been sent. */
export function peekAssistantPrompt(workflowId: string): string | null {
  try {
    return sessionStorage.getItem(key(workflowId));
  } catch {
    return null;
  }
}

export function clearAssistantPrompt(workflowId: string) {
  try {
    sessionStorage.removeItem(key(workflowId));
  } catch {
    // ignore
  }
}
