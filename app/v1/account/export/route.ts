// Everything the account holds about itself, as one file the owner keeps.
//
//   GET /v1/account/export   → foldrun-<account>-export.json
//
// The workspaces and what is in them, an index of every run, the members,
// and the whole ledger — the charge on each line, never the platform's
// provider cost behind it, which is not the customer's. The markdown
// itself is already theirs through `foldrun pull` and the source API; this
// is the part that lives only on the platform. Owner only: the ledger is
// money and the member list is people.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission, errorResponse } from "@/server/api";
import { listWorkspaces, listFlows, listAllRuns } from "@/lib/store";
import { listMembers } from "@/server/users";
import { readLedger } from "@/platform/ledger";
import { audit } from "@/server/audit";
import { othersSessionTurnsAcross } from "@/server/session-owner";

export const dynamic = "force-dynamic";

/** A ledger line as the customer's copy holds it: the charge and what it was
 *  for. Left out, as the platform's and not theirs: `cost` (the provider
 *  cost behind the charge), `agents`, and since 30 Oct 2026 `key` (the
 *  once-only handle the ledger dedupes writes by — `pod:<kind>:<name>:…`
 *  names internals) and `pricingVersion` (the operator-settings snapshot a
 *  charge was priced at). */
function exportedLine(line: Awaited<ReturnType<typeof readLedger>>[number]) {
  // `payer` (FOL-595): a member's user id, shown by the usage-by-member
  // view when it exists (P1), not in this copy.
  const { cost: _cost, agents: _agents, key: _key, pricingVersion: _pricingVersion, payer: _payer, ...e } = line;
  return e;
}

export async function GET(req: NextRequest) {
  try {
    const caller = await requirePermission(req, "billing:manage");
    const tenant = caller.tenant;
    const workspaces = listWorkspaces(tenant).map((w) => ({ name: w.name, flows: listFlows(tenant, w.name).map((f) => f.name) }));
    const all = listAllRuns(tenant);
    // Another person's session turn keeps its summary to them (FOL-461), in the export too.
    const others = await othersSessionTurnsAcross(tenant, all, caller.actor);
    const runs = all.map((r) => ({
      id: r.id,
      workspace: r.workspace,
      flow: r.flow,
      status: r.status,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      summary: others.has(`${r.workspace}/${r.id}`) ? null : r.summary,
      ...(r.startedBy ? { startedBy: r.startedBy } : {}),
    }));
    const members = (await listMembers(tenant)).map((m) => ({ email: m.email, role: m.owner ? "owner" : m.role ?? null, workspaces: m.workspaces ?? null, since: m.createdAt }));
    const ledger = (await readLedger(tenant)).map(exportedLine);
    await audit("account.exported", { actor: caller.actor.name, tenant, detail: { runs: runs.length, ledger: ledger.length } });
    const body = { account: tenant, exportedAt: new Date().toISOString(), workspaces, members, runs, ledger };
    return new NextResponse(JSON.stringify(body, null, 2) + "\n", {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="foldrun-${tenant}-export.json"`,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
