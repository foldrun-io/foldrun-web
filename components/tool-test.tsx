"use client";

// "Does this tool actually work?"
//
// Before this, the answer arrived mid-flow: the agent would quietly not use the
// tool and say something plausible instead, and you'd go looking for a bug in
// the prompt. A wrong base URL, an unset secret and a typo'd script path all
// look identical from the outside.
//
// So the button really calls it — a real request, a real process, a real MCP
// handshake — and shows what came back, including *which* secrets are unset.
// Never their values.

import { $rich, $t } from "@/i18n";
import { useState } from "react";
import { Check, Play, X } from "lucide-react";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { Callout } from "@foldrun/ui/react/page";
import { Select } from "@foldrun/ui/react/select";
import type { TestOperation } from "@/server/graphql-ops";

interface Result {
  ok: boolean;
  transport: "http" | "script" | "mcp";
  summary: string;
  detail: string;
  ms: number;
  missingSecrets: string[];
}

export function ToolTest({
  workspace,
  tenant,
  tool,
  /** http tools get a path box: `base:` alone is often not a real endpoint. */
  transport,
  /** script tools get one box per declared arg — a script that needs `--title`
   *  and is called without it hasn't failed, it hasn't been tested. */
  scriptArgs = [],
  /** websocket tools (FOL-681) get one message box: the test opens the
   *  socket, sends it if one is typed, and shows what comes back. */
  /** graphql tools: the named operations; the test runs one of the queries
   *  with its variables (never a mutation). Empty or absent: the tool has
   *  no list, and its test reads the schema. grpc tools: their methods in
   *  the same shape (grpc-ops.ts), reads as "query"; empty: reflection. */
  graphqlOps,
  stale = false,
}: {
  workspace: string;
  tenant: string;
  tool: string;
  transport: "http" | "script" | "mcp" | "graphql" | "websocket" | "grpc" | null;
  scriptArgs?: string[];
  graphqlOps?: TestOperation[];
  /** The editor above has unsaved changes. A test runs the file on disk, so
   *  without this the loop went: edit, Test, "still broken", five minutes of
   *  staring — because the fix was never saved. */
  stale?: boolean;
}) {
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [probePath, setProbePath] = useState("");
  const [args, setArgs] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const queries = (graphqlOps ?? []).filter((o) => o.kind === "query");
  const grpc = transport === "grpc";
  // A gRPC test needs no method (it checks the server answers), so none is
  // picked until someone picks one.
  const [operation, setOperation] = useState(grpc ? "" : queries[0]?.name ?? "");
  const picked = queries.find((o) => o.name === operation);
  // Only the picked operation's own variables, and only those typed in: an
  // empty box is a variable left out, not an empty string.
  const sentArgs = (): Record<string, string> =>
    transport === "graphql" || grpc
      ? Object.fromEntries((picked?.variables ?? []).filter((v) => (args[v.name] ?? "") !== "").map((v) => [v.name, args[v.name]]))
      : args;

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(`/v1/projects/${workspace}/tools/${tool}/test`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
        body: JSON.stringify({
          path: probePath,
          args: sentArgs(),
          ...((transport === "graphql" || grpc) && picked ? { operation: picked.name } : {}),
          // An empty box sends nothing: the test only listens.
          ...(transport === "websocket" && message !== "" ? { message } : {}),
        }),
      });
      const data = await res.json();
      setResult(
        res.ok
          ? data
          : { ok: false, transport: transport === "graphql" || transport === "websocket" || grpc || !transport ? "http" : transport, summary: data.error ?? `${res.status}`, detail: "", ms: 0, missingSecrets: [] },
      );
    } catch (err) {
      setResult({
        ok: false,
        transport: transport === "graphql" || transport === "websocket" || grpc || !transport ? "http" : transport,
        summary: err instanceof Error ? err.message : String(err),
        detail: "",
        ms: 0,
        missingSecrets: [],
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {transport === "script" && scriptArgs.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          {scriptArgs.map((a) => (
            <label key={a} className="flex flex-col gap-1.5">
              <span className="font-mono text-xs text-fg-muted">--{a}</span>
              <Input
                value={args[a] ?? ""}
                onChange={(e) => setArgs((prev) => ({ ...prev, [a]: e.target.value }))}
                spellCheck={false}
                className="font-mono text-[13px]"
              />
            </label>
          ))}
        </div>
      )}

      {transport === "graphql" && (graphqlOps?.length ? (
        queries.length ? (
          <div className="space-y-3">
            <Select
              value={operation}
              onChange={(e) => setOperation(e.target.value)}
              aria-label={$t("components.tool-test.graphqlOperation")}
              className="max-w-[18rem] font-mono text-[13px]"
            >
              {queries.map((o) => (
                <option key={o.name} value={o.name}>{o.name}</option>
              ))}
            </Select>
            {picked && picked.variables.length > 0 && (
              <div className="grid gap-3 sm:grid-cols-2">
                {picked.variables.map((v) => (
                  <label key={v.name} className="flex flex-col gap-1.5">
                    <span className="font-mono text-xs text-fg-muted">${v.name}: {v.type}</span>
                    <Input
                      value={args[v.name] ?? ""}
                      onChange={(e) => setArgs((prev) => ({ ...prev, [v.name]: e.target.value }))}
                      spellCheck={false}
                      className="font-mono text-[13px]"
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-fg-muted">{$t("components.tool-test.graphqlNoQuery")}</p>
        )
      ) : (
        <p className="text-xs text-fg-muted">{$t("components.tool-test.graphqlSchemaHint")}</p>
      ))}

      {transport === "websocket" && (
        <div className="space-y-1.5">
          <Input
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={$t("components.tool-test.websocketMessage")}
            aria-label={$t("components.tool-test.websocketMessage")}
            spellCheck={false}
            className="font-mono text-[13px]"
          />
          <p className="text-xs text-fg-muted">{$t("components.tool-test.websocketHint")}</p>
        </div>
      )}
      {grpc && (graphqlOps?.length ? (
        <div className="space-y-3">
          {queries.length ? (
            <>
              <Select
                value={operation}
                onChange={(e) => setOperation(e.target.value)}
                aria-label={$t("components.tool-test.grpcMethod")}
                className="max-w-[22rem] font-mono text-[13px]"
              >
                <option value="">{$t("components.tool-test.grpcNoMethod")}</option>
                {queries.map((o) => (
                  <option key={o.name} value={o.name}>{o.name}</option>
                ))}
              </Select>
              {picked ? (
                picked.variables.length > 0 && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {picked.variables.map((v) => (
                      <label key={v.name} className="flex flex-col gap-1.5">
                        <span className="font-mono text-xs text-fg-muted">{v.name}: {v.type}</span>
                        <Input
                          value={args[v.name] ?? ""}
                          onChange={(e) => setArgs((prev) => ({ ...prev, [v.name]: e.target.value }))}
                          spellCheck={false}
                          className="font-mono text-[13px]"
                        />
                      </label>
                    ))}
                  </div>
                )
              ) : (
                <p className="text-xs text-fg-muted">{$t("components.tool-test.grpcHealthHint")}</p>
              )}
            </>
          ) : (
            <p className="text-xs text-fg-muted">{$t("components.tool-test.grpcNoRead")}</p>
          )}
        </div>
      ) : (
        <p className="text-xs text-fg-muted">{$t("components.tool-test.grpcReflectionHint")}</p>
      ))}

      <div className="flex flex-wrap items-center gap-2">
        {transport === "http" && (
          <Input
            value={probePath}
            onChange={(e) => setProbePath(e.target.value)}
            placeholder={$t("components.tool-test.pathToTry")}
            aria-label={$t("components.tool-test.pathToTry2")}
            spellCheck={false}
            className="w-56 font-mono text-[13px]"
          />
        )}
        <Tooltip label={stale ? $t("components.tool-test.saveFirstATestRunsThe") : undefined}>
          <span className="inline-flex">
            <Button
              variant="primary"
              size="md"
              onClick={run}
              disabled={busy || stale}
            >
              <Play /> {busy ? $t("components.tool-test.calling") : $t("components.tool-test.test")}
            </Button>
          </span>
        </Tooltip>
        {stale && (
          <span className="text-xs text-warning">{$t("components.tool-test.saveFirstTheTestRunsWhat")}</span>
        )}
      </div>

      {result && (
        <p className={`flex items-start gap-1.5 text-sm font-medium ${result.ok ? "text-success" : "text-danger"}`}>
          {result.ok ? <Check className="mt-0.5 size-4 shrink-0" aria-hidden /> : <X className="mt-0.5 size-4 shrink-0" aria-hidden />}
          <span className="min-w-0 break-words">
            {result.summary}
            <span className="ms-1.5 font-normal text-fg-subtle">{$t("components.tool-test.ms", { ms: String(result.ms) })}</span>
          </span>
        </p>
      )}

      {result?.missingSecrets.length ? (
        <Callout tone="warning" className="px-3 py-2 text-xs">
          {$rich("components.tool-test.unsetSecrets", { length: result.missingSecrets.length, join: result.missingSecrets.join(", "), span: (chunks) => <span className="font-mono">{chunks}</span> })}
        </Callout>
      ) : null}

      {result?.detail ? (
        <pre className="max-h-80 overflow-auto rounded-md border border-line bg-sunken p-3 font-mono text-xs leading-relaxed text-fg-secondary">
          {result.detail}
        </pre>
      ) : null}
    </div>
  );
}
