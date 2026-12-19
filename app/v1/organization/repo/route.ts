import { disabledGitResponse } from "@/server/organization-git-setting";
import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireAccountWide } from "@/server/api";
import { apiOrigin, publicOrigin } from "@/server/auth-flows";
import { brandApiOrigin, hostBrand } from "@/server/brand";
import { organizationRepo } from "@/platform/organization-repo";
import { loadOrganizationMain } from "@/platform/organization-repo-source";
import { withGit } from "@/platform/git-rpc";

export async function GET(req: NextRequest) {
  const disabled = disabledGitResponse();
  if (disabled) return disabled;
  try {
    const { tenant } = await requireAccountWide(req, "project:read");
    try {
      let head = await organizationRepo(tenant);
      if (!head.mainSha) head = await withGit(null, req.signal, git => loadOrganizationMain(git, tenant));
      const origin = new URL(brandApiOrigin(hostBrand(req)) ?? apiOrigin() ?? publicOrigin(req));
      const hosted = !origin.port && /^(?:api|dash)\.(?:foldrun\.(?:io|dev)|cloudagent\.ir)$/.test(origin.hostname);
      const cloneUrl = (hosted ? "https://" + origin.hostname.replace(/^[^.]+/, "git") + "/" : origin.origin + "/v1/git/") + encodeURIComponent(tenant) + ".git";
      return NextResponse.json({ organization: tenant, cloneUrl, bytes: head.bytes, main: head.mainSha });
    } catch {
      return NextResponse.json({ error: "Organization repository temporarily unavailable" }, { status: 503, headers: { "retry-after": "5" } });
    }
  } catch (error) { return errorResponse(error); }
}
