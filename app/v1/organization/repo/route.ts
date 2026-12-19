import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireAccountWide } from "@/server/api";
import { apiOrigin, installOrigin } from "@/server/auth-flows";
import { brandApiOrigin, hostBrand } from "@/server/brand";
import { organizationRepo } from "@/platform/organization-repo";
import { loadOrganizationMain } from "@/platform/organization-repo-source";
import { withGit } from "@/platform/git-rpc";

export async function GET(req: NextRequest) {
  try {
    const { tenant } = await requireAccountWide(req, "project:read");
    try {
      let head = await organizationRepo(tenant);
      if (!head.mainSha) head = await withGit(null, req.signal, git => loadOrganizationMain(git, tenant));
      const origin = new URL(brandApiOrigin(hostBrand(req)) ?? apiOrigin() ?? installOrigin() ?? req.nextUrl.origin);
      const host = { "api.foldrun.io": "git.foldrun.io", "dash.foldrun.io": "git.foldrun.io", "api.foldrun.dev": "git.foldrun.dev",
        "dash.foldrun.dev": "git.foldrun.dev", "api.cloudagent.ir": "git.cloudagent.ir", "dash.cloudagent.ir": "git.cloudagent.ir" }[origin.hostname];
      const cloneUrl = (host ? "https://" + host + "/" : origin.origin + "/v1/git/") + encodeURIComponent(tenant) + ".git";
      return NextResponse.json({ organization: tenant, cloneUrl, bytes: head.bytes, main: head.mainSha });
    } catch {
      return NextResponse.json({ error: "Organization repository temporarily unavailable" }, { status: 503, headers: { "retry-after": "5" } });
    }
  } catch (error) { return errorResponse(error); }
}
