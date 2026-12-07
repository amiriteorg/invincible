/**
 * A notification's link to a workflow run, where its question is answered (FORK.md, "Push"): `/workflows/<environment>/<run>`,
 * as the server's push sender makes it. Anything else is no link, as upstream's thread links are read.
 */
export function normalizeWorkflowRunDeepLink(value: string): string | null {
  if (
    value.trim() !== value ||
    value.startsWith("//") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return null;
  }
  const parts = value.split("/");
  if (parts.length !== 4 || parts[0] !== "" || parts[1] !== "workflows") return null;
  try {
    const environmentId = decodeURIComponent(parts[2] ?? "");
    const runId = decodeURIComponent(parts[3] ?? "");
    if (environmentId === "" || runId === "") return null;
    return `/workflows/${encodeURIComponent(environmentId)}/${encodeURIComponent(runId)}`;
  } catch {
    return null;
  }
}
