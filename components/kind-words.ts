// What one of each kind is called, and the create dialog's line about it, in
// the page's language. Core's KINDS holds the same words in English for the
// CLI and the API; a page reads them from here.
import { $t } from "@/i18n";
import { KINDS, type Kind } from "@/lib/kinds";

export function kindOne(k: Kind): string {
  const said: Record<string, string> = {
    agents: $t("components.kind-words.agentsOne"),
    evals: $t("components.kind-words.evalsOne"),
    flows: $t("components.kind-words.flowsOne"),
    tools: $t("components.kind-words.toolsOne"),
    hooks: $t("components.kind-words.hooksOne"),
    knowledge: $t("components.kind-words.knowledgeOne"),
    memory: $t("components.kind-words.memoryOne"),
    skills: $t("components.kind-words.skillsOne"),
    scripts: $t("components.kind-words.scriptsOne"),
  };
  return said[k] ?? KINDS[k].one;
}

export function kindHint(k: Kind): string {
  const said: Record<string, string> = {
    agents: $t("components.kind-words.agentsHint"),
    evals: $t("components.kind-words.evalsHint"),
    flows: $t("components.kind-words.flowsHint"),
    tools: $t("components.kind-words.toolsHint"),
    hooks: $t("components.kind-words.hooksHint"),
    knowledge: $t("components.kind-words.knowledgeHint"),
    memory: $t("components.kind-words.memoryHint"),
    skills: $t("components.kind-words.skillsHint"),
    scripts: $t("components.kind-words.scriptsHint"),
  };
  return said[k] ?? KINDS[k].hint;
}
