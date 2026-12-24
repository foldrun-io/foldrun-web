// "Build it with your own coding agent": the text a person copies into Claude
// Code, Codex, Cursor or koder. Its words are the messages (agent-prompt.json);
// this file only fills them in. The docs page coding-agents.md shows the same
// text for foldrun and CloudAgent, `foldrun guide --prompt` prints the one in
// that page, and tests/agent-prompt.test.ts holds the three together.
//
// What the person wrote goes to their clipboard and nowhere else: this file
// calls no server, and the text holds no key, organization or email.

import { $t, brandWords, docsHref } from "@/i18n";
import { WORKSPACE_NAME } from "@/components/assistant-model";

/** As much as the assistant's box takes: one text goes to either. */
export const WANT_MAX = 8000;

/** A project's name goes into commands: only one the platform would take. */
export function promptName(name: string | undefined): string | null {
  const n = name?.trim() ?? "";
  return WORKSPACE_NAME.test(n) ? n : null;
}

/** The person's words as a quote: every line marked, so none can pass for a
 *  step, and no hidden character (a terminal's escape, a direction override).
 *  The joiners Persian needs stay. */
export function quoted(text: string): string {
  const lines = text
    .slice(0, WANT_MAX)
    .split(/\r\n|[\n\r\u0085\u2028\u2029\v\f]/)
    .map((l) => l.replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "").trimEnd());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines.at(-1)) lines.pop();
  return lines.map((l) => (l ? `> ${l}` : ">")).join("\n");
}

const code = (s: string) => `\`${s}\``;

export interface PromptFacts {
  /** The dashboard's address, where the person signs in. */
  app: string;
  project?: string;
  /** The project is on the platform already: pulled, not made. */
  exists?: boolean;
  /** What it should do, in the person's words. */
  want?: string;
  /** The person's timezone, when the page knows it; otherwise the coding agent asks. */
  zone?: string;
}

/** The whole prompt, in this page's language and brand. */
export function agentPrompt({ app, project, exists, want, zone }: PromptFacts): string {
  const words = brandWords();
  const cli = words.cli;
  const known = promptName(project);
  const name = known ?? "NAME";
  const base = app.replace(/\/+$/, "");
  const quote = quoted(want ?? "");
  const ask = known
    ? quote
      ? $t("agent-prompt.text.askRest", { name: code(name) })
      : $t("agent-prompt.text.askWant", { name: code(name) })
    : quote
      ? $t("agent-prompt.text.askName", { name })
      : $t("agent-prompt.text.askBoth", { name });
  const start = { docs: code(`${cli} docs coding-agents`), docsUrl: pageUrl(base, "coding-agents") };
  return [
    $t("agent-prompt.text.intro"),
    "",
    `${ask} ${zone && /^[A-Za-z][\w+\-/]{1,63}$/.test(zone) ? $t("agent-prompt.text.zone", { zone }) : $t("agent-prompt.text.askZone")}`,
    $t("agent-prompt.text.install", {
      install: words.install ? code(words.install) : pageUrl(base, "koder"),
      installDocs: pageUrl(base, "koder"),
      login: code(`${cli} login --url ${base}`),
    }),
    known && exists
      ? $t("agent-prompt.text.pull", { ...start, pull: code(`${cli} pull ${name}`), folder: code(`projects/${name}/`) })
      : $t("agent-prompt.text.make", { ...start, name: code(name), projects: code(`${cli} projects`), pull: code(`${cli} pull ${name}`), init: code(`${cli} init ${name} --project ${name}`) }),
    $t("agent-prompt.text.check", { check: code(`${cli} check`) }),
    $t("agent-prompt.text.deploy", { deploy: code(`${cli} deploy ${name}`), yes: code("--yes") }),
    $t("agent-prompt.text.secrets", { secretsUrl: `${base}/dashboard/${name}/settings?tab=secrets` }),
    $t("agent-prompt.text.test", { test: code(`${cli} invoke FLOW --to ${name} --test --wait`), outward: code("outward: true"), testFlag: code("--test") }),
    $t("agent-prompt.text.finish", { projectUrl: `${base}/dashboard/${name}`, pull: code(`${cli} pull ${name}`) }),
    ...(quote ? ["", $t("agent-prompt.text.quoted"), quote] : []),
  ].join("\n");
}

/** docsHref, whole: a brand with no docs site answers with the dashboard's own page. */
function pageUrl(app: string, slug: string): string {
  const href = docsHref(slug);
  return href.startsWith("/") ? `${app}${href}` : href;
}
