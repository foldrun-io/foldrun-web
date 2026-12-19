import { setting } from "@/platform/settings";
import { refuse } from "./api";

export function disabledGitResponse(gitRequest?: Request) {
  if (setting("git.enabled")) return null;
  const message = "Built-in git is not enabled here";
  // Git displays a text/plain HTTP error body at the terminal.
  const gitClient = gitRequest && (/^git\//i.test(gitRequest.headers.get("user-agent") ?? "") ||
    gitRequest.headers.get("accept")?.includes("application/x-git-"));
  return gitClient ? new Response(message, { status: 404, headers: {
    "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-error-type": "not_found_error",
  } }) : refuse(message, 404);
}
