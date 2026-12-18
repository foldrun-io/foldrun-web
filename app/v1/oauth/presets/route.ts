import { NextResponse } from "next/server";
import { OAUTH_PROVIDER_PRESETS } from "@/lib/oauth-presets";

export function GET() {
  return NextResponse.json({ providers: OAUTH_PROVIDER_PRESETS }, {
    headers: { "Cache-Control": "public, max-age=3600" },
  });
}
