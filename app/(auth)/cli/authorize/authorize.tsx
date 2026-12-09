"use client";

import { $rich, $t, $el } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { buttonVariants } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { LocalTime } from "@/components/local-time";
import { Field, Callout } from "@foldrun/ui/react/page";

type Request = {
  code: string;
  hostname: string;
  expiresAt: string;
  status: string;
  /** When the terminal asked, from where (an IPv4 /24 or IPv6 /48, and a
   *  country behind Cloudflare; null when not known), whether this browser
   *  is on that network, and until when it can be approved (30 Oct 2026). */
  createdAt?: string;
  requestedFrom?: string | null;
  requestedCountry?: string | null;
  sameNetwork?: boolean | null;
  approveBy?: string;
  /** One key (22 Nov 2026): whether this person may let the sign-in also
   *  call foldrun's models, and within which limits. */
  modelAccess?: { offered: boolean; dailyUsd: number | null; walletUsd: number | null };
};

const CLOCK: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
type Me = { user: { id: string; email: string; tenant: string; role: string } | null };

export function CliAuthorize() {
  const router = useRouter();
  const fromUrl = useSearchParams().get("code") ?? "";
  // Filled in from the link only when the server says this browser is on the
  // network the terminal asked from (FOL-777: the owner's own sign-in made him
  // type a code the link already held). A link opened anywhere else (one sent
  // by someone who ran `foldrun login` themselves: device-code phishing) still
  // asks for the code to be typed from the terminal.
  const [code, setCode] = useState("");
  const [me, setMe] = useState<Me["user"] | undefined>(undefined);
  // The last answer, with the code it answers. What is shown is derived from
  // it: nothing for a code that is not whole, or not yet (or not) answered.
  // The code being typed now, for a late answer to tell it is stale (an
  // answer for an older code never replaces this one's).
  const keyNow = useRef("");
  const [found, setFound] = useState<{ code: string; request: Request | null } | null>(null);
  // The code as the server reads it: a hyphen or a space makes no other code.
  const key = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const whole = key.length === 8;
  // undefined while the lookup for this code is on its way: no "no such
  // request" before the answer.
  const request = !whole ? null : found?.code === key ? found.request : undefined;
  const [error, setError] = useState<string | null>(null);
  // The refusal of a request older than five minutes, said in the page's language (FOL-777).
  const [tooOld, setTooOld] = useState(false);
  const [done, setDone] = useState<"approved" | "denied" | null>(null);
  const [busy, setBusy] = useState(false);

  // Signed in? Otherwise the login page, and back here with the code kept.
  // The login page is one of the app's own, so the router takes us there.
  useEffect(() => {
    fetch("/v1/auth/session")
      .then((r) => r.json() as Promise<Me>)
      .then((s) => {
        if (s.user) setMe(s.user);
        else router.push(`/login?next=${encodeURIComponent(`/cli/authorize?code=${fromUrl}`)}`);
      })
      .catch(() => setError($t("auth.cli-authorize-authorize.couldNotReachTheServer")));
  }, [fromUrl, router]);

  // The link's code, once signed in: kept only on the terminal's own network,
  // and never over a code the person has started typing.
  useEffect(() => {
    const linked = fromUrl.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (!me || linked.length !== 8) return;
    let live = true;
    fetch(`/v1/cli/authorize?code=${encodeURIComponent(linked)}`)
      .then(async (r) => (r.ok ? ((await r.json()) as Request) : null))
      .then((asked) => {
        if (!live || keyNow.current !== "" || asked?.sameNetwork !== true) return;
        keyNow.current = linked;
        setFound({ code: linked, request: asked });
        setCode(`${linked.slice(0, 4)}-${linked.slice(4)}`);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [me, fromUrl]);

  // What is asking, once there is a code to look up.
  useEffect(() => {
    if (!whole) return;
    fetch(`/v1/cli/authorize?code=${encodeURIComponent(code)}`)
      .then(async (r) => (r.ok ? ((await r.json()) as Request) : null))
      .then((request) => setFound((prev) => (keyNow.current === key ? { code: key, request } : prev)))
      .catch(() => setFound((prev) => (keyNow.current === key ? { code: key, request: null } : prev)));
  }, [code, key, whole]);

  async function decide(decision: "approve" | "deny") {
    setBusy(true);
    setError(null);
    setTooOld(false);
    try {
      const res = await fetch("/v1/cli/authorize", {
        method: "POST",
        // The account and the person this page named: refused if the browser has since become another.
        headers: { "content-type": "application/json", ...(me ? { "x-foldrun-account": me.tenant, "x-foldrun-as": me.id } : {}) },
        body: JSON.stringify({ code, decision, ...(me ? { shown: { role: me.role, ...(request?.modelAccess ? { models: request.modelAccess.offered === true } : {}) } } : {}), ...(decision === "approve" && request?.modelAccess?.offered ? { models: true } : {}) }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; status?: string; code?: string };
      if (res.status === 410 || body.code === "too_old") setTooOld(true);
      else if (!res.ok) setError(body.error ?? $t("auth.cli-authorize-authorize.somethingWentWrong"));
      else setDone(decision === "approve" ? "approved" : "denied");
    } catch (err) {
      setError($t("auth.cli-authorize-authorize.couldNotReachTheServer2", { v0: String(err instanceof Error ? err.message : String(err)) }));
    }
    setBusy(false);
  }

  if (!me) return <p className="text-sm text-fg-muted">…</p>;

  if (done === "approved") {
    return (
      <>
        <h1 className="mb-1 text-xl font-semibold text-fg">{$t("auth.cli-authorize-authorize.signedIn")}</h1>
        <p className="text-sm text-fg-tertiary">
          {$rich("auth.cli-authorize-authorize.yourTerminalOnIsSignedIn", { hostname: request?.hostname ?? "", span: (chunks) => <span className="font-mono">{chunks}</span>, email: me.email, span2: (chunks) => <span className="font-medium">{chunks}</span> })}
        </p>
        <p className="mt-4 text-xs text-fg-muted">
          {$t("auth.cli-authorize-authorize.theKeyItHoldsIsOn")}
        </p>
      </>
    );
  }
  if (done === "denied") {
    return (
      <>
        <h1 className="mb-1 text-xl font-semibold text-fg">{$t("auth.cli-authorize-authorize.denied")}</h1>
        <p className="text-sm text-fg-tertiary">{$t("auth.cli-authorize-authorize.theTerminalWasToldNoNothing")}</p>
      </>
    );
  }

  return (
    <>
      <h1 className="mb-1 text-xl font-semibold text-fg">{$t("auth.cli-authorize-authorize.signInTheCli")}</h1>
      <p className="mb-6 text-sm text-fg-muted">
        {$rich("auth.cli-authorize-authorize.aTerminalRanFoldrunLoginAnd", { span: (chunks) => <span className="font-mono">{chunks}</span> })}
      </p>

      <Field label={$t("auth.cli-authorize-authorize.codeShownInTheTerminal")}>
        <Input
          value={code}
          onChange={(e) => {
            const next = e.target.value.toUpperCase();
            const nextKey = next.replace(/[^A-Za-z0-9]/g, "");
            keyNow.current = nextKey;
            // Edited away from a whole code: its answer goes, and is asked
            // for again when it is whole (it may have expired meanwhile).
            if (nextKey.length !== 8) setFound(null);
            setCode(next);
          }}
          placeholder="ABCD-1234"
          autoFocus
          className="font-mono tracking-widest"
        />
      </Field>

      {request === null && whole && (
        <p className="mt-3 text-sm text-danger">{$rich("auth.cli-authorize-authorize.noSignInRequestHasThat", { span: (chunks) => <span className="font-mono">{chunks}</span> })}</p>
      )}

      {request && (
        <div className="mt-5 rounded-md border border-line bg-sunken p-4 text-sm">
          <dl className="space-y-1.5">
            <div className="flex justify-between gap-4"><dt className="text-fg-muted">{$t("auth.cli-authorize-authorize.machine")}</dt><dd className="font-mono text-fg">{request.hostname}</dd></div>
            {request.createdAt && <div className="flex justify-between gap-4"><dt className="text-fg-muted">{$t("auth.cli-authorize-authorize.askedAt")}</dt><dd className="text-fg"><LocalTime iso={request.createdAt} options={CLOCK} />{request.approveBy ? <span className="text-fg-muted">{" "}{$rich("auth.cli-authorize-authorize.canBeApprovedUntil", { localTime: $el(<LocalTime iso={request.approveBy} options={CLOCK} />) })}</span> : null}</dd></div>}
            <div className="flex justify-between gap-4"><dt className="text-fg-muted">{$t("auth.cli-authorize-authorize.askedFrom")}</dt><dd className="font-mono text-fg">{request.requestedFrom ? `${request.requestedFrom}${request.requestedCountry ? ` (${request.requestedCountry})` : ""}` : <span className="font-sans text-fg-muted">{$t("auth.cli-authorize-authorize.notKnown")}</span>}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-fg-muted">{$t("auth.cli-authorize-authorize.signsInAs")}</dt><dd className="text-fg">{me.email}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-fg-muted">{$t("auth.cli-authorize-authorize.account")}</dt><dd className="text-fg">{me.tenant}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-fg-muted">{$t("auth.cli-authorize-authorize.role")}</dt><dd className="text-fg">{me.role === "owner" ? $t("auth.cli-authorize-authorize.adminAKeyIsNeverAn") : me.role}</dd></div>
          </dl>
          {request.sameNetwork === false && (
            <Callout tone="danger" className="mt-3 p-2 text-xs">
              {$rich("auth.cli-authorize-authorize.thisRequestCameFromADifferent", { span: (chunks) => <span className="font-mono">{chunks}</span> })}
            </Callout>
          )}
          {/* koder is locked to the platform (owner, 29 Nov 2026): a sign-in that may call foldrun's models
              always does, on the plan then the wallet — said here, never asked. */}
          {request.modelAccess?.offered ? (
            <p className="mt-3 rounded-md border border-line p-3 text-xs text-fg-muted">{$t("auth.cli-authorize-authorize.modelAccessTerms")}</p>
          ) : request.modelAccess ? (
            <p className="mt-3 text-xs text-fg-muted">{$t("auth.cli-authorize-authorize.modelAccessNotOffered")}</p>
          ) : null}
          <p className="mt-3 text-xs text-fg-muted">
            {$rich("auth.cli-authorize-authorize.approvingCreatesAnApiKeyFor", { span: (chunks) => <span className="font-mono">{chunks}</span> })}
          </p>
          <div className="mt-4 flex gap-2">
            <button type="button" disabled={busy} onClick={() => decide("approve")} className={buttonVariants({ variant: "primary", size: "md" })}>
              {busy ? "…" : $t("auth.cli-authorize-authorize.yesThatSMe")}
            </button>
            <button type="button" disabled={busy} onClick={() => decide("deny")} className={buttonVariants({ variant: "secondary", size: "md" })}>
              {$t("auth.cli-authorize-authorize.deny")}
            </button>
          </div>
        </div>
      )}

      {tooOld && <p className="mt-3 text-sm text-danger">{$rich("auth.cli-authorize-authorize.tooOld", { span: (chunks) => <span className="font-mono">{chunks}</span> })}</p>}
      {error && <p className="mt-3 text-sm text-danger">{error}</p>}
    </>
  );
}
