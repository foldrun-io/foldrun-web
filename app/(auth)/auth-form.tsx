"use client";

// One form, two modes. Login and signup differ by a single field and an
// endpoint, and keeping them in one component keeps their behaviour —
// errors, redirect, disabled state — from drifting apart.

import { dashboardJson } from "@/components/dashboard-response";
import { $t, currentLocale } from "@/i18n";
import { CODE_MS, lifetimeText } from "@/server/code-lifetime";
import { useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";

import { buttonVariants } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { cn } from "@foldrun/ui/react/cn";
import { Field, Callout } from "@foldrun/ui/react/page";


export function AuthForm({ mode, invite, inviteEmail, setup, link, codeSignIn }: {
  mode: "login" | "signup";
  /** Offer "email me a code" beside the password (FOL-185); set by the sign-in page when the install can send one. */
  codeSignIn?: boolean;
  invite?: string;
  /** The one address the invite is for (FOL-464): filled in and fixed, as a sign-up link's is. */
  inviteEmail?: string;
  setup?: string;
  /** A sign-up link the platform mailed: its token, and the one address it is for. */
  link?: { token: string; email: string };
}) {
  const next = useSearchParams().get("next") ?? "/dashboard";
  const [error, setError] = useState<string | null>(null);
  // A free account name the server offered when the one typed was taken.
  const [suggestion, setSuggestion] = useState<string | null>(null);
  // The second step: the password bought a challenge, not a session.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Signing in with an emailed code instead of a password: first the address,
  // then the code that came. The code replaces the password only; a second
  // factor, when one is on, still follows (the `challenge` step above).
  const [viaCode, setViaCode] = useState(false);
  const [codeAsked, setCodeAsked] = useState(false);
  const [canResend, setCanResend] = useState(false);

  async function askCode(email: string) {
    const res = await fetch("/v1/auth/login/code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    });
    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { error?: string; code?: string; minutes?: number };
      throw new Error(payload.code === "send_budget_full" && payload.minutes ? $t("auth.code-signup.busyTryLater", { minutes: payload.minutes }) : (payload.error ?? $t("auth.auth-form.somethingWentWrongTryAgain")));
    }
    setCodeAsked(true);
    setCanResend(false);
    setTimeout(() => setCanResend(true), 30_000);
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSuggestion(null);
    const data = new FormData(e.currentTarget);
    if (viaCode && !codeAsked && !challenge) {
      try {
        await askCode(String(data.get("email") ?? ""));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      setBusy(false);
      return;
    }
    const body: Record<string, string> = {
      email: String(data.get("email") ?? ""),
      password: String(data.get("password") ?? ""),
    };
    if (viaCode && codeAsked && !challenge) {
      delete body.password;
      body.code = String(data.get("code") ?? "");
    }
    if (challenge) {
      body.challenge = challenge;
      body.code = String(data.get("code") ?? "");
    }
    if (mode === "signup" && invite) body.invite = invite;
    else if (mode === "signup") body.organization = String(data.get("account") ?? "");
    if (mode === "signup" && setup) body.setup = setup;
    if (mode === "signup" && link) body.link = link.token;
    // The try/catch matters: a fetch that fails at the network level throws,
    // and an unhandled throw here left the button stuck on "…" forever with
    // no message — indistinguishable from a hang.
    try {
      const res = await fetch(challenge ? "/v1/auth/mfa/verify" : viaCode ? "/v1/auth/login/code/verify" : `/v1/auth/${mode}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        // Land inside a workspace when the answer names one — the workspace is
        // the home; the account is a drawer you visit.
        const payload = (await dashboardJson(res, "POST").catch(() => ({}))) as { workspace?: string; mfa?: boolean; challenge?: string; next?: string };
        if (payload.mfa && payload.challenge) {
          setChallenge(payload.challenge);
          setBusy(false);
          return;
        }
        // Someone who just made a new account starts in the welcome flow
        // (/dashboard/welcome): their model, what to start with, a first run.
        // A joiner lands in what their team already has.
        // A sign-up link may name where to go next — the page that asked for
        // it (foldrun.ir's payment form). It came from the server, out of the
        // signed link, and is only ever https.
        if (mode === "signup" && link && typeof payload.next === "string" && payload.next.startsWith("https://")) {
          window.location.assign(payload.next);
          return;
        }
        const target = mode === "signup" && !invite ? "/dashboard/welcome" : payload.workspace ? `/dashboard/${payload.workspace}` : "/dashboard";
        // A full navigation, not router.push: client-side nav can wedge on a
        // stale RSC cache, and after a login the whole tree changes anyway.
        // Only a same-site absolute path is honoured: `//evil.com` and
        // `/\evil.com` start with "/" but browsers resolve them off-origin, so
        // `?next=` would be a post-login open redirect. Require a single
        // leading slash followed by a non-slash, non-backslash — and no
        // control characters: browsers drop tab/CR/LF from a URL, so
        // "/\t/evil.com" passed the old test and landed on evil.com.
        // The default "/dashboard" means "wherever the sign-in says": the
        // account's first workspace.
        const safeNext = next === "/dashboard" ? target : sameOriginPath(next) ?? target;
        window.location.assign(safeNext);
        return;
      }
      const payload = (await res.json().catch(() => ({}))) as { error?: string; code?: string; suggestion?: string };
      setError(payload.error ?? $t("auth.auth-form.somethingWentWrongTryAgain"));
      if (payload.code === "name_taken" && typeof payload.suggestion === "string") setSuggestion(payload.suggestion);
    } catch (err) {
      setError($t("auth.auth-form.couldNotReachTheServer", { v0: String(err instanceof Error ? err.message : String(err)) }));
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      {challenge && (
        // The second step replaces the form: the email and password were
        // right, and the only thing left is the code.
        <Field label={$t("auth.auth-form.codeFromYourAuthenticatorApp")} hint={$t("auth.auth-form.lostTheAppABackupCode")}>
          <Input name="code" inputMode="numeric" autoComplete="one-time-code" autoFocus required placeholder={$t("auth.auth-form.123456OrABackupCode")} />
        </Field>
      )}
      {!challenge && mode === "signup" && !invite && (
        <Field label={$t("auth.auth-form.accountName")} hint={$t("auth.auth-form.lowercaseHyphensAllowedThisNamesYour")}>
          <Tooltip label={$t("auth.auth-form.lowercaseLettersDigitsAndSingleHyphens")}>
            <Input
              name="account"
              required
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              placeholder="acme"
            />
          </Tooltip>
        </Field>
      )}
      {!challenge && <Field label={$t("auth.auth-form.email")}>
        <Input
          name="email"
          type="email"
          required
          placeholder="you@example.com"
          {...(link || inviteEmail ? { defaultValue: link?.email ?? inviteEmail, readOnly: true, "aria-readonly": true } : {})}
        />
      </Field>}
      {!challenge && !viaCode && <Field label={$t("auth.auth-form.password")}>
        <Input
          name="password"
          type="password"
          required
          minLength={mode === "signup" ? 10 : 1}
          placeholder={mode === "signup" ? $t("auth.auth-form.atLeast10Characters") : ""}
        />
        {mode === "login" && (
          <a href="/forgot" className="block text-xs text-fg-muted hover:text-fg">{$t("auth.auth-form.forgotYourPassword")}</a>
        )}
      </Field>}
      {!challenge && viaCode && codeAsked && (
        <>
          <Callout tone="info">{$t("auth.auth-form.ifThatAddressCanSignIn", { lifetime: lifetimeText(CODE_MS, currentLocale()) })}</Callout>
          <Field label={$t("auth.auth-form.codeFromYourEmail")}>
            <Input name="code" inputMode="numeric" autoComplete="one-time-code" autoFocus required pattern="[0-9۰-۹٠-٩ ]{6,7}" placeholder="123 456" />
          </Field>
        </>
      )}
      {error && (
        <Callout tone="danger">{error}</Callout>
      )}
      {error && suggestion && (
        <button
          type="button"
          className={cn(buttonVariants({ variant: "secondary", size: "md" }), "w-full")}
          onClick={(e) => {
            // One click: put the free name in the field and send the form again.
            const form = e.currentTarget.closest("form");
            const field = form?.elements.namedItem("account");
            if (!form || !(field instanceof HTMLInputElement)) return;
            field.value = suggestion;
            form.requestSubmit();
          }}
        >
          {$t("auth.auth-form.useThisNameInstead", { name: suggestion })}
        </button>
      )}
      {mode === "login" && codeSignIn && !challenge && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
          <button
            type="button"
            className="hover:text-fg"
            onClick={() => {
              setViaCode(!viaCode);
              setCodeAsked(false);
              setError(null);
            }}
          >
            {viaCode ? $t("auth.auth-form.useAPasswordInstead") : $t("auth.auth-form.emailMeACodeInstead")}
          </button>
          {viaCode && codeAsked && (
            <button
              type="button"
              className="hover:text-fg disabled:opacity-50"
              disabled={!canResend || busy}
              onClick={async (e) => {
                const form = e.currentTarget.form;
                setError(null);
                try {
                  await askCode(String(new FormData(form ?? undefined).get("email") ?? ""));
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              {$t("auth.auth-form.sendANewCode")}
            </button>
          )}
        </div>
      )}
      <button
        type="submit"
        disabled={busy}
        className={cn(buttonVariants({ variant: "primary", size: "md" }), "w-full")}
      >
        {busy ? "…" : challenge ? $t("auth.auth-form.verify") : viaCode && !codeAsked ? $t("auth.auth-form.emailMeACode") : mode === "signup" ? $t("auth.auth-form.createAccount") : $t("auth.auth-form.signIn")}
      </button>
    </form>
  );
}

/** `next` as a path on this origin, or null when it would leave it. */
export function sameOriginPath(next: string): string | null {
  if (!/^\/[^/\\]/.test(next) || /[\u0000-\u001f\u007f]/.test(next)) return null;
  try {
    const u = new URL(next, window.location.origin);
    // The absolute URL, not its path: "/a/..//evil.com" resolves to a path
    // of "//evil.com", which a browser reads as another host.
    return u.origin === window.location.origin && !u.pathname.startsWith("//") ? u.href : null;
  } catch {
    return null;
  }
}
