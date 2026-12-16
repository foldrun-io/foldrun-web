"use client";

import { $rich, $t } from "@/i18n";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { buttonVariants } from "@foldrun/ui/react/button";

export function CliCallback() {
  const params = useSearchParams();
  const code = params.get("code");
  const state = params.get("state");
  const [copied, setCopied] = useState(false);
  const mono = (chunks: React.ReactNode) => <span className="font-mono">{chunks}</span>;
  const error = params.get("error");
  // Told apart (Codex): a person who said no, a platform too busy to start one now, and a request it refused.
  if (error === "access_denied") return <p className="text-sm text-fg-tertiary">{$rich("auth.cli-callback-page.denied", { span: mono })}</p>;
  if (error === "temporarily_unavailable") return <p className="text-sm text-fg-tertiary">{$rich("auth.cli-callback-page.busy", { span: mono })}</p>;
  if (error) return <p className="text-sm text-fg-tertiary">{$rich("auth.cli-callback-page.refused", { span: mono })}</p>;
  if (!code || !state) return <p className="text-sm text-fg-tertiary">{$rich("auth.cli-callback-page.missing", { span: mono })}</p>;
  const paste = `${code}#${state}`;
  return (
    <>
      <h1 className="mb-1 text-xl font-semibold text-fg">{$t("auth.cli-callback-page.title")}</h1>
      <p className="mb-4 text-sm text-fg-muted">{$t("auth.cli-callback-page.copy")}</p>
      <pre className="overflow-x-auto rounded-md border border-line bg-sunken p-3 font-mono text-xs break-all whitespace-pre-wrap text-fg" dir="ltr">
        {paste}
      </pre>
      <button
        type="button"
        className={`mt-3 ${buttonVariants({ variant: "primary", size: "md" })}`}
        onClick={() => {
          void navigator.clipboard?.writeText(paste).then(() => setCopied(true), () => {});
        }}
      >
        {copied ? $t("auth.cli-callback-page.copied") : $t("auth.cli-callback-page.copyButton")}
      </button>
    </>
  );
}
