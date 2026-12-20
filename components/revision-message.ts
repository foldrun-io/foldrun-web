import { fromPlatformEnglish } from "@/components/value-labels";
import { $t } from "@/i18n";

/** A deploy from a git push records where it came from as JSON in the
 *  revision's message (server/project-deploy.ts). Read it back, or null for
 *  a message someone wrote. */
export function gitSourceOf(message: string): { provider: string; repo?: string; sha?: string } | null {
  if (!message.startsWith("{")) return null;
  try {
    const v = JSON.parse(message) as { source?: unknown; provider?: unknown; repo?: unknown; sha?: unknown };
    if (v?.source !== "git" || typeof v.provider !== "string") return null;
    return { provider: v.provider, repo: typeof v.repo === "string" ? v.repo : undefined, sha: typeof v.sha === "string" ? v.sha : undefined };
  } catch {
    return null;
  }
}

/** A revision's message as a reader sees it: a git push as a sentence, the
 *  first revision's note (core's own words) in the reader's language, and
 *  anything else as it was written. */
export function revisionMessage(message: string): string {
  const git = gitSourceOf(message);
  if (!git) return fromPlatformEnglish("historyNote", message);
  const sha = (git.sha ?? "").slice(0, 7);
  if (git.provider === "github") return $t("components.revision-message.fromGithub", { repo: git.repo ?? "", sha });
  if (git.provider === "gitlab") return $t("components.revision-message.fromGitlab", { repo: git.repo ?? "", sha });
  return $t("components.revision-message.gitPush", { sha });
}
