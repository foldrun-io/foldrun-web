// A start that was refused, said in a sentence that ends in what to do next,
// with the one button that does it when there is one (UX audit, 30 Nov 2026:
// the Run button and the first run showed "refused (402)" when the server
// sent no text). Pure: status and the server's own words in, sentence and
// fix out. The server's sentence is kept when it sent one (it knows why);
// what is added is the status wording it lacked and the button.

import { $t } from "@/i18n";

/** Why runs cannot start on this account at all, when the layout knows: no key to add, or no plan to choose. */
export type RunSupply = { kind: "key" | "plan"; /** May this person add the key? */ mayAddKey: boolean } | null;

export interface Refusal {
  text: string;
  fix?: { label: string; href: string };
}

const q = (tenant: string) => (tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : "");

/** A refusal that names the model supply (a key, a plan, a credential), whatever its wording. */
const ABOUT_SUPPLY = /\b(model|key|plan|credential|supply|provider)\b/i;

export function refusalOf(o: { status: number; text?: string | null; tenant: string; supply?: RunSupply }): Refusal {
  const { status, tenant } = o;
  const text = typeof o.text === "string" && o.text.trim() ? o.text.trim() : "";
  const supply = o.supply ?? null;
  if (supply && (status === 402 || status === 503 || (status === 403 && ABOUT_SUPPLY.test(text)))) {
    return supply.kind === "plan"
      ? { text: $t("components.refusal-model.noPlan"), fix: { label: $t("components.refusal-model.seePlans"), href: `/dashboard/billing/plans${q(tenant)}` } }
      : supply.mayAddKey
        ? { text: $t("components.refusal-model.noKey"), fix: { label: $t("components.refusal-model.addAKey"), href: `/dashboard/settings?tab=models${tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : ""}#provider` } }
        : { text: $t("components.refusal-model.noKeyAskAdmin") };
  }
  if (status === 402) {
    return { text: text || $t("components.refusal-model.noCredit"), fix: { label: $t("components.refusal-model.addCredit"), href: `/dashboard/billing${q(tenant)}` } };
  }
  if (text) return { text };
  if (status === 0) return { text: $t("components.refusal-model.offline") };
  if (status === 401) return { text: $t("components.refusal-model.signedOut"), fix: { label: $t("components.refusal-model.signIn"), href: "/login" } };
  if (status === 403) return { text: $t("components.refusal-model.notAllowed") };
  if (status === 404) return { text: $t("components.refusal-model.gone") };
  if (status === 409) return { text: $t("components.refusal-model.alreadyRunning") };
  if (status === 429) return { text: $t("components.refusal-model.tooMany") };
  if (status >= 500) return { text: $t("components.refusal-model.ours") };
  return { text: $t("components.refusal-model.other") };
}
