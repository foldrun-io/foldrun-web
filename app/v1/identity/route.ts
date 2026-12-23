// What a cloud's trust policy needs to trust this account's keyless
// identities: the issuer, and the subject each agent's tokens carry. Read by
// the Connections form and `foldrun identity`.

import { projectQuery } from "@/server/body";
import { NextRequest } from "next/server";
import { versionedJson } from "@/server/api-version";
import { requireTenant, errorResponse } from "@/server/api";
import { oidcIssuer, subjectTemplate, TOKEN_SECONDS } from "@/platform/oidc-issuer";

export async function GET(req: NextRequest) {
  try {
    const tenant = await requireTenant(req);
    const issuer = oidcIssuer();
    const ws = projectQuery(req);
    return versionedJson(req, {
      enabled: issuer !== null,
      issuer,
      // Account, workspace and agent, in this order — pin at least the account.
      subject: subjectTemplate(tenant, ws || undefined),
      tokenSeconds: TOKEN_SECONDS,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
