import { NextRequest } from "next/server";
import { arrivalNow } from "@/lib/arrival";
import { callerOf, type InboundStart } from "@/server/start-hooks";
import { assertProjectMoveAccess, projectMoveGeneration } from "@/platform/project-move-fence";
import { withDeliveryFence } from "@/lib/flow-rename-state";
import { recoverSourceIfNeeded } from "@/lib/source-lock";
import { decodeInboundId, resolveInboundTarget } from "@/lib/inbound";
import { webhookToken, hookGeneration } from "@/lib/webhook";
import { assertWorkspaceScope, errorResponse, payerOf, starterOf, refuse, requirePermission } from "@/server/api";
import { BAD_CALLBACK_TOKENS, clientIp, refuseWhenLimited } from "@/server/limits";
import { receiveWebhook } from "@/server/inbound-webhook";
import { receiveEmail } from "@/server/inbound-email";
import { receiveEvent } from "@/server/inbound-event";
import { serveRpc } from "@/server/a2a-service";

type Context = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Context) {
  return deliver(req, ctx);
}

export async function POST(req: NextRequest, ctx: Context) {
  return deliver(req, ctx);
}

async function deliver(req: NextRequest, ctx: Context) {
  // Held deliveries use arrival order even when authentication takes different amounts of time.
  const receivedAt = arrivalNow();
  try {
    if (req.method === "HEAD") return refuse("HEAD cannot deliver", 405);
    const { id } = await ctx.params;
    // Route params are decoded. Only the canonical spelling went through
    // the protocol-specific body limit, cookie stripping and rate gate.
    if (req.nextUrl.pathname !== "/v1/inbound/" + id) return refuse("invalid inbound path", 400);
    const decoded = decodeInboundId(id);
    if (!decoded) {
      const ip = clientIp(req);
      const limited = ip && await refuseWhenLimited(`inbound-refused:${ip}`, BAD_CALLBACK_TOKENS.limit, BAD_CALLBACK_TOKENS.windowSec);
      return limited || refuse("invalid inbound ID", 401);
    }
    if (decoded.kind !== "event") await recoverSourceIfNeeded(decoded.tenant, decoded.workspace);
    const receive = async () => {
      const target = resolveInboundTarget(decoded);
      if (!target) return refuse("invalid inbound ID", 401);
      if (req.method === "GET" && target.kind !== "webhook") return refuse("POST required", 405);
      await assertProjectMoveAccess(target.tenant, target.workspace, true);
      if ((target.generation ?? "") !== projectMoveGeneration(target.tenant, target.workspace)) return refuse("invalid inbound ID", 401);
      if (target.kind === "a2a") return serveRpc(req, { ...target, flow: target.name });

      // A reader may see a header-only address. It cannot deliver by itself,
      // and rotation invalidates both forms even for a sender with a key.
      const headerOnly = target.kind !== "event" && target.token.startsWith("header:");
      const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1].trim();
      let presented = (bearer ?? req.headers.get("x-foldrun-token") ?? req.nextUrl.searchParams.get("token") ?? (headerOnly ? "" : target.token)).trim();
      if (headerOnly) {
        const gen = hookGeneration(target.tenant, target.workspace, target.name);
        if (target.token !== "header:" + gen) return refuse("invalid inbound ID", 401);
        target.token = webhookToken(target.tenant, target.workspace, target.name, gen);
      }
      let start: InboundStart = { caller: { kind: "flow-token" }, startedBy: null, payer: null };
      if (bearer && /^(?:fr_|mda_|mdk_)/.test(bearer)) {
        const { tenant, actor } = await requirePermission(req, "run:start");
        if (actor.kind !== "key" || actor.requireCustomer || tenant !== target.tenant) return refuse("key cannot deliver here", 403);
        assertWorkspaceScope(actor, target.workspace);
        presented = target.token;
        if (target.kind !== "event") start = { caller: callerOf(tenant, actor), startedBy: starterOf(actor), payer: await payerOf(tenant, actor) };
        // Provider signature checks use the original URL and bytes. Customer
        // hooks and delivery files must never receive the team's API key.
        const headers = new Headers(req.headers);
        headers.delete("authorization");
        headers.delete("x-api-key");
        // By its parts: Next hands a route a wrapped request, which cannot be copied whole.
        req = new NextRequest(req.url, { method: req.method, headers, signal: req.signal, ...(req.body ? { body: req.body, duplex: "half" as const } : {}) });
      }
      if (target.kind === "event") return receiveEvent(req, target, presented);
      if (target.kind === "email") return receiveEmail(req, target, presented, receivedAt, start);
      return receiveWebhook(req, target, presented, receivedAt, start);
    };
    return await (decoded.kind === "webhook" || decoded.kind === "email"
      ? withDeliveryFence(decoded.tenant, decoded.workspace, receive)
      : receive());
  } catch (err) {
    return errorResponse(err);
  }
}
