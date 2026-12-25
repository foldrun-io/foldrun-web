// Every API operation is reached by the CLI and by the dashboard — or is
// listed here, with why it is not. The rule: a feature ships in the API, the
// dashboard, the CLI and the docs (the docs half is tests/consistency.test.ts).
// scripts/surface-coverage.mjs finds the calls; this holds the exceptions.
//
// A new route fails here until something calls it from both sides or it is
// listed below with a reason a reviewer can check. An exception that is no
// longer needed (the call now exists) fails too, so the list cannot rot.
//
//   node --import ./tests/register.mjs --test tests/surface-coverage.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { operations, cliReach, dashboardReach } from "../scripts/surface-coverage.mjs";
import { billingPresent, isBillingRoute } from "./billing-files.ts";

const SESSION = "a person's own sign-in, profile or security — session only, a key is refused";
const CALLBACK = "called by something else holding its own proof, not by a person: ";

/** Operations the CLI does not call, and why. */
const NOT_IN_CLI: Record<string, string> = {
  "GET /v1/organization/project-moves": "The Inbox lists incoming and sent offers. The CLI reads individual move receipts.",
  "POST /v1/organization/project-moves/[id]/decision": "The dashboard handles offer decisions and requires a fresh browser sign-in to accept.",

  // Feedback (4 Dec 2026): koder sends reports and lists the person's own; the CLI half lands in a follow-up. Take
  // these out in the same change as the CLI's call.
  "GET /v1/feedback": "koder sends reports (POST); listing what was sent is not in the CLI yet",
  // 16 Dec 2026: Claude Desktop's own sign-in (Interactive sign-in, server/oauth-sign-in.ts); the CLI signs in
  // with /v1/signin/authorize and /token (src/oauth-login.mjs) and signs out with DELETE /v1/keys.
  "GET /v1/signin/authorize": "`foldrun login` opens it in the browser (src/oauth-login.mjs authorizeUrl), never fetches it, so this scan does not see it",
  "POST /v1/signin/device": "Claude Desktop's sign-in (the device grant it speaks); the CLI's `foldrun login` uses /v1/signin/authorize",
  "GET /v1/signin/verify": "the link Claude Desktop opens; the CLI's own sign-in link is /v1/signin/authorize",
  "POST /v1/signin/revoke": "Claude Desktop's sign-out (RFC 7009); `foldrun logout` revokes its key with DELETE /v1/keys",
  // FOL-690: koder's shared mode and `foldrun sessions shared send|watch` follow it through sharedStream(url, flags)(path, …)
  // in commands.mjs, a curried call this scan cannot evaluate. Take it out if the CLI calls it through remoteFetch.
  "GET /v1/projects/[workspace]/sessions/[context]/owner": "whether a session is registered: scripts ask it; foldrun code registers with POST and needs no read",
  // FOL-402: called by `foldrun doctor` from src/road-probe.mjs, which this scan (commands.mjs) does not read.
  "GET /v1/network/bytes": "`foldrun doctor`'s road test downloads it, from src/road-probe.mjs (credential-free, timed by phase)",
  "POST /v1/network/bytes": "`foldrun doctor`'s road test uploads to it, from src/road-probe.mjs (credential-free, timed by phase)",
  "GET /v1/signup/spots": "the sign-up page's panel reads it from a browser (places left, nothing else); `foldrun signup status` shows the same through GET /v1/signup",
  "GET /v1/signup/waitlist/estimate": "the sign-up page shows the range to a person who joined the waiting list; the mail carries their place, no CLI verb reads it",
  "GET /v1/pricing": "the public catalogue for foldrun.io and foldrun.ir, which read it from a browser; `foldrun usage rates` shows the same figures through the account's own /v1/organization/usage/rates",
  "POST /v1/billing/partner/plans/offer": CALLBACK + "foldrun.ir's signed storefront calls (coding plans); people buy at foldrun.ir",
  "POST /v1/billing/partner/signups": CALLBACK + "foldrun.ir's signed storefront calls (a sign-up link for a customer with no account); the person opens the account on /signup",
  "POST /v1/billing/partner/plans": CALLBACK + "foldrun.ir's signed storefront calls (coding plans); people buy at foldrun.ir",
  "POST /v1/organization/close": "closing an account is the owner's, in person, in Settings",
  "POST /v1/oauth/handoff/[id]": "accepting a terminal-started connection is a signed-in person's, in the browser; the CLI opens the page (/v1/oauth/start answers its URL)",
  ...Object.fromEntries(
    [
      "POST /v1/auth/email", "POST /v1/auth/forgot", "POST /v1/auth/login", "POST /v1/auth/login/code", "POST /v1/auth/login/code/verify", "POST /v1/auth/logout",
      "POST /v1/auth/mfa/disable", "POST /v1/auth/mfa/enable", "POST /v1/auth/mfa/setup", "POST /v1/auth/mfa/verify",
      "POST /v1/auth/password", "POST /v1/auth/reset", "GET /v1/auth/session", "POST /v1/auth/session",
      "GET /v1/auth/sessions", "DELETE /v1/auth/sessions", "DELETE /v1/auth/identities", "POST /v1/auth/signup",
      "GET /v1/auth/verify", "POST /v1/auth/verify", "POST /v1/auth/verify/resend",
      "POST /v1/organization/transfer",
      "PATCH /v1/me/onboarding",
    ].map((op) => [op, SESSION]),
  ),
  // Passkeys (FOL-766) are WebAuthn: only a browser holds and asks the authenticator for a site; a terminal has neither.
  ...Object.fromEntries(
    ["GET /v1/auth/passkeys", "POST /v1/auth/passkeys", "POST /v1/auth/passkeys/register/options", "DELETE /v1/auth/passkeys/[id]", "POST /v1/auth/passkeys/signin/options", "POST /v1/auth/passkeys/signin/verify"].map((op) => [
      op,
      "a passkey is WebAuthn: only a browser can ask the device's authenticator for this site, so passkeys are added, removed and used in the dashboard (Profile → Passkeys, the sign-in page)",
    ]),
  ),
  // Mobile numbers (FOL-531), as cloudhost D49: the CLI signs in through the browser (`foldrun login`), where no code is
  // typed into a terminal, and a person's ways in (address, password, passkeys, number) are changed in the browser.
  ...Object.fromEntries(
    ["POST /v1/auth/signup/code", "POST /v1/auth/signup/code/verify", "GET /v1/auth/phone", "POST /v1/auth/phone", "DELETE /v1/auth/phone", "POST /v1/auth/phone/verify"].map((op) => [
      op,
      "a mobile number signs in and is added in the browser (the sign-in and sign-up pages, Profile → Mobile number); `foldrun login` approves the terminal from a browser that signed in that way",
    ]),
  ),
  "GET /v1/mcp/oauth/authorize": "an AI app's OAuth sign-in, approved by a person in the browser at /mcp/authorize; the CLI signs in with `foldrun login` and serves MCP with `foldrun mcp`",
  "POST /v1/mcp/oauth/authorize": "an AI app's OAuth sign-in, approved by a person in the browser at /mcp/authorize",
  "POST /v1/mcp/oauth/register": CALLBACK + "an AI app registering itself for OAuth (RFC 7591)",
  "GET /v1/oauth/client-metadata": CALLBACK + "an authorization server reading foldrun's client ID metadata document when a person connects an MCP server (FOL-677)",
  "POST /v1/mcp/oauth/token": CALLBACK + "an AI app trading its code or refresh token for tokens",
  "POST /v1/mcp/oauth/revoke": CALLBACK + "an AI app handing back its own token (RFC 7009); people end a connection with DELETE /v1/mcp/connections/[id]",
  "GET /v1/avatars/[kind]/[id]": "a picture, shown and uploaded in the browser",
  "PUT /v1/avatars/[kind]/[id]": "a picture, shown and uploaded in the browser",
  "DELETE /v1/avatars/[kind]/[id]": "a picture, shown and uploaded in the browser",
  "GET /v1/cli/authorize": "the browser's half of `foldrun login`",
  "GET /v1/auth/providers": "`foldrun login --with` asks the device route straight away, which answers 404 when the provider is not offered; the list is for other clients",
  "POST /v1/cli/authorize": "the browser's half of `foldrun login`",
  "GET /v1/approve/[tenant]/[workspace]/[runId]": CALLBACK + "the signed approve link in an approval email (`foldrun approve` uses /runs/<id>/approve)",
  "POST /v1/approve/[tenant]/[workspace]/[runId]": CALLBACK + "the signed approve link in an approval email (`foldrun approve` uses /runs/<id>/approve)",
  "POST /v1/inbound/[id]": CALLBACK + "webhook, inbound email, wait event or keyed A2A RPC",
  "GET /v1/inbound/[id]": CALLBACK + "a sender's URL check, answered by the flow's webhook.before hooks (`foldrun hook test` tries one)",
  // FOL-94: `foldrun billing credit` is retired with it — it answers 404 to all.
  "POST /v1/billing": "answers 404 to every caller: credit by hand is the platform console's capped adjustment",
  "GET /v1/billing/confirm": CALLBACK + "Stripe Checkout's return",
  "POST /v1/billing/stripe": CALLBACK + "Stripe's signed webhook",
  "GET /v1/billing/partner/topups/rate": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "POST /v1/billing/partner/topups/quote": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "POST /v1/billing/partner/topups": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "GET /v1/billing/partner/topups": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "GET /v1/billing/partner/topups/[id]": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "POST /v1/billing/partner/topups/[id]/authority": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "POST /v1/billing/partner/topups/[id]/paid": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "POST /v1/billing/partner/topups/[id]/failed": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "POST /v1/unsubscribe": CALLBACK + "the one-click unsubscribe in a mail",
  "GET /v1/oauth/callback": CALLBACK + "an OAuth provider's redirect",
  "GET /v1/repos/callback/[provider]": CALLBACK + "GitHub's or GitLab's redirect after connecting",
  "GET /v1/git/[tenant]/info/refs": "Git discovers refs on clone and push.",
  "POST /v1/git/[tenant]/git-upload-pack": "Git requests the negotiated objects on clone and fetch.",
  "POST /v1/git/[tenant]/git-receive-pack": "Git sends the new main and its objects on push.",
  "POST /v1/repos/webhooks/gitlab": CALLBACK + "GitLab repository push webhook",
  "POST /v1/repos/webhooks/github": CALLBACK + "GitHub's signed webhook",
  "POST /v1/repos/connections/confirm": "finishing a connection is the signed-in browser's: the dashboard posts what the callback put in its URL fragment (`foldrun team git connect` prints the URL that leads there)",
  "GET /v1/metrics": CALLBACK + "a Prometheus scrape",
  "GET /s/[token]": CALLBACK + "a share link, opened by whoever has it",
  "HEAD /s/[token]": CALLBACK + "a share link, opened by whoever has it",
  // Reached, by a path the scanner cannot evaluate.
  "POST /v1/projects/[workspace]/agents": "`foldrun agent new --platform`: platformScaffold, `/v1/projects/${ws}/${kind}`",
  "POST /v1/projects/[workspace]/flows": "`foldrun flow new --platform`: platformScaffold, `/v1/projects/${ws}/${kind}`",
  "POST /v1/projects/[workspace]/deploy": "`foldrun deploy`: the URL is built from the platform's origin",
  "PATCH /v1/projects/[workspace]/flows/draft": "an alias so a flow named draft stays editable; `flow set` reaches it as /flows/${flow}",
  "DELETE /v1/projects/[workspace]/flows/draft": "an alias so a flow named draft stays editable; `flow rm` reaches it as /flows/${flow}",
};

const SERVER = (page: string) => `the page renders it on the server, from the function the route calls: ${page}`;
const SEEN = (where: string) => `reached by a call the scanner cannot evaluate: ${where}`;

/** Operations the dashboard does not call through /v1, and why. */
const NOT_IN_DASHBOARD: Record<string, string> = {
  "POST /v1/organization/repo/land": "An agent's land onto main, called by the agent with its own key (CLI or git); the dashboard shows each land beside pushes in the project's repository deploys.",
  "GET /v1/billing/coding-plan": SERVER("Billing → Plans reads the plan with liveCodingPlanOf (step 8, 17 Dec 2026)"),
  "GET /v1/messages/batches": SERVER("Usage → Batches uses listBatches for the signed-in team"),
  "POST /v1/messages/batches": "Submission takes a model key and a Messages payload through the API or CLI",
  "GET /v1/messages/batches/[id]": SERVER("Usage → Batches opens getBatch and batchView"),
  "DELETE /v1/messages/batches/[id]": "The dashboard manages processing and downloads; permanent deletion is a gateway API operation",
  "POST /v1/messages/batches/[id]/cancel": SERVER("The Batches detail form calls cancelBatch for the signed-in team"),
  "GET /v1/messages/batches/[id]/results": SERVER("The Batches download streams batchResults for the signed-in team"),
  "GET /v1/schemas/[kind]": "External YAML editors download this schema. The dashboard imports the same field definitions from core.",
  "POST /v1/auth/providers/[provider]/device": "the terminal's device sign-in (`foldrun login --with github|gitlab`); the browser signs in through /auth/<provider> and its callback",
  "POST /v1/auth/providers/[provider]/device/token": "polled by `foldrun login --with github|gitlab`; the browser's sign-in ends at /auth/<provider>/callback",
  "GET /v1/auth/providers": "the sign-in pages read the same list on the server (offeredProviders), with no request to make",
  // Feedback (4 Dec 2026): reports come from koder; the foldrun team reads them in the operator console.
  "POST /v1/feedback": "koder sends feedback, bug and crash reports from the terminal; the dashboard has nothing to report from",
  "GET /v1/feedback": "what a person sent from koder, listed by koder; the foldrun team reads every report in the operator console",
  // 6 Dec 2026: a lookup by the ids a client was handed on its own replies; the Usage page lists calls by day.
  "GET /v1/organization/usage/calls": "a lookup by the call ids a client got back on its own replies (koder's status line, foldrun usage --calls --ids); the Usage page shows the same calls by day",
  // FOL-550: the Runs page renders the shared session on the server, from the same function the route answers with.
  "GET /v1/projects/[workspace]/shared-agent": "the Runs page renders the shared session on the server (components/shared-agent-panel.tsx, currentShared), the view this route answers",
  "POST /v1/projects/[workspace]/shared-agent/revision": "publishing a person's own folder as the next revision is the CLI's (`foldrun sessions shared pull` / `publish`); the dashboard downloads the code",
  // Session messages (19 Nov 2026): sent and read where the conversation is
  // held — foldrun code, scripts; a run's page lists the ones its turn
  // included, from the run record (no call to these routes).
  "GET /v1/projects/[workspace]/sessions/[context]/messages": SERVER("[workspace]/runs/page.tsx → SessionMessagesPanel (a conversation's messages with other sessions, FOL-307)"),
  "POST /v1/projects/[workspace]/sessions/[context]/messages": "sent from foldrun code (/send) or a script (foldrun sessions send); the dashboard has no conversation to send from",
  // A session is registered when it is made, by foldrun code as the person signed in (messaging plan, design 1).
  "POST /v1/projects/[workspace]/sessions/[context]/owner": "registered by foldrun code when it makes a conversation; the dashboard makes none",
  "GET /v1/projects/[workspace]/sessions/[context]/owner": "asked by scripts and foldrun code; the dashboard shows no ownership yet",
  // FOL-466: what a koder session's owner allowed is set where the session runs (koder's /sessions trust).
  "GET /v1/projects/[workspace]/sessions/[context]/trust": "a koder session's grants, listed by koder's /sessions trust; the dashboard shows no session ownership yet",
  "POST /v1/projects/[workspace]/sessions/[context]/trust": "granted from koder (/sessions trust <id>) by the session's owner; the dashboard has no session to grant from",
  "DELETE /v1/projects/[workspace]/sessions/[context]/trust": "revoked from koder (/sessions untrust <id>) by the session's owner; the dashboard has no session to revoke from",
  "POST /v1/projects/[workspace]/sessions/[context]/messages/take": "a turn on a person's own computer (foldrun code) marks the messages it carried used; the dashboard makes no such turn",
  "GET /v1/projects/[workspace]/sessions": SERVER("[workspace]/runs/page.tsx → listSessions (the Conversations panel)"),
  "POST /v1/billing/partner/plans/offer": CALLBACK + "foldrun.ir's signed storefront calls (coding plans); people buy at foldrun.ir",
  "POST /v1/billing/partner/signups": CALLBACK + "foldrun.ir's signed storefront calls (a sign-up link for a customer with no account); the person opens the account on /signup",
  "POST /v1/billing/partner/plans": CALLBACK + "foldrun.ir's signed storefront calls (coding plans); people buy at foldrun.ir",
  "POST /v1/billing/coding-plan": SEEN("billing/plans/coding-plan.tsx passes the method in"),
  "PATCH /v1/billing/coding-plan": SEEN("billing/plans/coding-plan.tsx passes the method in (the monthly spending limit)"),
  "DELETE /v1/billing/coding-plan": SEEN("billing/plans/coding-plan.tsx passes the method in"),
  "POST /v1/extract": "a file sent whole from the caller's own machine (the CLI's `foldrun text`, a script); the dashboard extracts a file already in storage — Storage → a file → Extract text (POST …/storage/extract, components/file-browser.tsx)",
  "POST /v1/projects/[workspace]/snapshots": "a folder from the caller's own machine, sent by the CLI or an AI app over MCP; a browser has no folder to send",
  "GET /v1/projects/[workspace]/snapshots": "listed by whoever sends them (foldrun snapshot list, a script); the dashboard sends none and shows none",
  "DELETE /v1/projects/[workspace]/snapshots": "deleted by whoever sends them (foldrun snapshot rm, a script); the dashboard sends none and shows none",
  // The In/Out doors (owner, 6 Dec 2026): the Connections pages render on the server from the functions the routes answer with.
  "GET /v1/projects/[workspace]/connections": SERVER("[workspace]/connections/page.tsx → teamConnections (server/connections.ts)"),
  "GET /v1/organization/connections": SERVER("library/connections/page.tsx → teamConnections (server/connections.ts)"),
  "GET /v1/organization/ways-in": SERVER("library/connections/page.tsx and [workspace]/connections/page.tsx → waysIn (server/connections.ts)"),
  "GET /v1/organization/api": SERVER("settings/page.tsx → apiFactsFor"),
  "GET /v1/organization/jobs": SERVER("settings pages → defaultsOf and the JOBS headings, read on the server"),
  "GET /v1/organization/pause": SERVER("settings/page.tsx and layout.tsx → pauseView / adminState"),
  "GET /v1/projects/[workspace]/pause": SERVER("[workspace]/settings/page.tsx → pauseView"),
  "GET /v1/projects/[workspace]/evals/[evalName]/grades": SERVER("[workspace]/evals/page.tsx → readGrades / summariseGrades for each grader card"),
  "GET /v1/projects/[workspace]/proposals": SERVER("[workspace]/evals/page.tsx and inbox → listProposals + settleProposal"),
  "GET /v1/projects/[workspace]/proposals/[id]": SERVER("[workspace]/evals/page.tsx → listProposals, each settled as it is read"),
  "GET /v1/projects/[workspace]/runs/[runId]/files": SERVER("[workspace]/runs/[runId]/page.tsx → listRunOutputs, handed to live-run.tsx's Out column"),
  "GET /v1/projects/[workspace]/runs/[runId]/trace": SERVER("live-run.tsx → RunTree builds the same tree with core trace-tree.ts from the run it already polls"),
  "GET /v1/insights": SERVER("observe/page.tsx → cachedAccountInsights"),
  "GET /v1/observe": SERVER("observe/page.tsx → accountObservation"),
  "GET /v1/projects/[workspace]/evals/trends": SERVER("[workspace]/observe/page.tsx → evalTrends, the Evals by change table"),
  // Support cases (26 Dec 2026): the pages read on the server; components/support-cases.tsx sends through one function.
  "GET /v1/support-cases": SERVER("help/cases/page.tsx → listCases"),
  "GET /v1/support-cases/[id]": SERVER("help/cases/[id]/page.tsx → readCase"),
  "POST /v1/support-cases": SEEN("components/support-cases.tsx passes the path in"),
  "POST /v1/support-cases/[id]/messages": SEEN("components/support-cases.tsx passes the path in"),
  "POST /v1/support-cases/[id]/close": SEEN("components/support-cases.tsx passes the path in"),
  "POST /v1/support-cases/[id]/reopen": SEEN("components/support-cases.tsx passes the path in"),
  "GET /v1/issues": SERVER("issues/page.tsx, page.tsx and [workspace]/page.tsx → accountIssues"),
  "GET /v1/issues/[id]": SERVER("issues/page.tsx → accountIssues (one card per issue, #id)"),
  "GET /v1/organization/backups": SERVER("settings/backups/page.tsx → listBackups, backupPolicy"),
  "GET /v1/organization/backups/requests": SERVER("settings/backups/page.tsx → listRestoreRequests"),
  "GET /v1/organization/flags": SERVER("settings/page.tsx → effectiveFlags"),
  "GET /v1/organization/limits": SERVER("billing/plans/limits-card.tsx (hosted) → limitsBody, the reader the route answers with"),
  "GET /v1/organization/beta": SERVER("settings/page.tsx → betaProgram + effectiveFlags (the Beta features card)"),
  "GET /v1/organization/model": SERVER("settings/page.tsx and model-key.tsx → describeAccountModel"),
  "PUT /v1/organization/model": SEEN("settings/model-key.tsx passes the method in"),
  "DELETE /v1/organization/model": SEEN("settings/model-key.tsx passes the method in"),
  "GET /v1/organization/providers": SERVER("settings/page.tsx → providersInUse, lastProviderCheck"),
  "GET /v1/approve/[tenant]/[workspace]/[runId]": CALLBACK + "the signed approve link in an approval email; the run page approves through /runs/<id>/approve",
  "POST /v1/approve/[tenant]/[workspace]/[runId]": CALLBACK + "the signed approve link in an approval email; the run page approves through /runs/<id>/approve",
  "POST /v1/auth/login": SEEN("app/(auth)/auth-form.tsx"),
  "POST /v1/auth/signup": SEEN("app/(auth)/auth-form.tsx"),
  "GET /v1/auth/verify": CALLBACK + "the link in a confirmation email",
  "GET /v1/avatars/[kind]/[id]": SEEN("avatarUrl() as an <img> src"),
  "GET /v1/billing": SERVER("billing pages → walletSummary, readLedger"),
  // FOL-94: no caller is credited here any more — it answers 404 to all; the
  // platform's operator credits through the operator console's adjustment.
  "POST /v1/billing": "answers 404 to every caller: credit by hand is the platform console's capped adjustment",
  "GET /v1/billing/details": SERVER("billing/details/page.tsx → billingDetails"),
  "GET /v1/billing/invoices": SERVER("billing/invoices/page.tsx → listInvoices, receiptUrlFor (server/billing-invoices.ts)"),
  "POST /v1/billing/stripe": CALLBACK + "Stripe's signed webhook",
  "GET /v1/billing/partner/topups/rate": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "POST /v1/billing/partner/topups/quote": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "POST /v1/billing/partner/topups": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "GET /v1/billing/partner/topups": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "GET /v1/billing/partner/topups/[id]": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "POST /v1/billing/partner/topups/[id]/authority": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "POST /v1/billing/partner/topups/[id]/paid": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "POST /v1/billing/partner/topups/[id]/failed": CALLBACK + "foldrun.ir's signed storefront calls (Toman top-ups); people pay at foldrun.ir, linked from Billing",
  "GET /v1/changelog": SERVER("whats-new/page.tsx → releases, apiChangelog"),
  "POST /v1/cli/login": "the CLI's half of `foldrun login`",
  "GET /v1/signin/authorize": "the start of an app's OAuth sign-in (the CLI's `foldrun login`, src/oauth-login.mjs), opened in the browser",
  "POST /v1/signin/device": "Claude Desktop's own sign-in (Interactive sign-in): Desktop calls it, not the CLI",
  "GET /v1/signin/verify": "the link Claude Desktop opens, on to the dashboard's approval page",
  "POST /v1/signin/token": "an app collecting the key its sign-in made (the CLI, Claude Desktop); a browser signs in with its own session",
  "POST /v1/signin/revoke": "Claude Desktop's sign-out (RFC 7009); `foldrun logout` revokes its key with DELETE /v1/keys",
  "GET /v1/cli/login/[id]": "the CLI's half of `foldrun login`",
  "POST /v1/cli/organization": "a CLI sign-in for another of the person's teams (FOL-689); a browser moves with the account menu",
  "GET /v1/healthz": "for monitors and load balancers",
  "GET /v1/network/bytes": "bytes for `foldrun doctor` to time a download with (FOL-402): a test of the terminal's road to the API, which a browser tab has no use for",
  "POST /v1/network/bytes": "bytes for `foldrun doctor` to time an upload with (FOL-402): a test of the terminal's road to the API, which a browser tab has no use for",
  "GET /v1/metrics": CALLBACK + "a Prometheus scrape",
  "GET /v1/status/history": "the public status page's, served with CORS",
  "GET /v1/signup/spots": SERVER("(auth)/signup/page.tsx → signupModesNow; the animated panel (FOL-770, UI later) calls the route from the browser"),
  "GET /v1/signup/waitlist/estimate": SERVER("(auth)/signup/page.tsx; the waiting-list panel (FOL-770, UI later) calls the route from the browser"),
  "GET /v1/signup": SERVER("(auth)/signup/page.tsx → signupModesNow, the same resolver (server/signup.ts); the route is the public site's, served with CORS"),
  "POST /v1/inbound/[id]": CALLBACK + "webhook, inbound email, wait event or keyed A2A RPC",
  "GET /v1/inbound/[id]": CALLBACK + "a sender's URL check, answered by the flow's webhook.before hooks (the hook's Test tries one)",
  "GET /v1/keys": SERVER("settings/page.tsx → listApiKeys"),
  "POST /v1/organization/knowledge": SEEN("components/create.tsx (New in the library)"),
  "POST /v1/organization/tools": SEEN("components/create.tsx (New in the library)"),
  "POST /v1/organization/hooks": SEEN("components/create.tsx (New in the library)"),
  "POST /v1/organization/memory": SEEN("components/create.tsx (New in the library)"),
  "POST /v1/organization/skills": SEEN("components/create.tsx (New in the library)"),
  "GET /v1/organization/gallery": SERVER("library/page.tsx → galleryDrift"),
  "GET /v1/me": "who the caller is — the dashboard has the session itself",
  "GET /v1/mcp/connections": SERVER("settings/page.tsx → listGrants, the Connected AI apps list"),
  "POST /v1/mcp/oauth/register": CALLBACK + "an AI app registering itself for OAuth (RFC 7591)",
  "GET /v1/oauth/client-metadata": CALLBACK + "an authorization server reading foldrun's client ID metadata document when a person connects an MCP server (FOL-677)",
  "POST /v1/mcp/oauth/token": CALLBACK + "an AI app trading its code or refresh token for tokens",
  "POST /v1/mcp/oauth/revoke": CALLBACK + "an AI app handing back its own token (RFC 7009); people end a connection with DELETE /v1/mcp/connections/[id]",
  "POST /v1/mcp": "an MCP client's endpoint (Claude, Cursor, Codex), opened by a key and never a session; the MCP page (In) shows how to connect one",
  "GET /v1/me/onboarding": SERVER("dashboard/page.tsx → onboardingFor"),
  "GET /v1/oauth/callback": CALLBACK + "an OAuth provider's redirect",
  "GET /v1/repos/callback/[provider]": CALLBACK + "GitHub's or GitLab's redirect after connecting",
  "GET /v1/git/[tenant]/info/refs": "Git discovers refs on clone and push.",
  "POST /v1/git/[tenant]/git-upload-pack": "Git requests the negotiated objects on clone and fetch.",
  "POST /v1/git/[tenant]/git-receive-pack": "Git sends the new main and its objects on push.",
  "POST /v1/repos/webhooks/gitlab": CALLBACK + "GitLab repository push webhook",
  "POST /v1/repos/webhooks/github": CALLBACK + "GitHub's signed webhook",
  "GET /v1/oauth/clients": SERVER("settings/page.tsx → listOAuthClients"),
  "GET /v1/schedule": SERVER("dashboard/page.tsx and settings → upcoming"),
  "GET /v1/organization": SERVER("settings/page.tsx → listMembers"),
  "GET /v1/organization/invites": SERVER("settings/page.tsx → listInvites"),
  "GET /v1/organization/usage": SERVER("usage/page.tsx → accountUsage"),
  "GET /v1/organization/usage/rates": SERVER("usage/page.tsx (Rates tab) → billing().meterRates and catalogue, the functions the route calls"),
  "GET /v1/pricing": SERVER("usage/page.tsx (Rates tab) → billing().catalogue; the route is foldrun.io and foldrun.ir's, served with CORS"),
  "GET /v1/organization/usage/history": SERVER("usage/page.tsx → spendHistory"),
  "GET /v1/organization/diagnostics": SERVER("diagnostics/page.tsx → gatewaySummary (FOL-581)"),
  "GET /v1/organization/diagnostics/calls": SERVER("diagnostics/page.tsx → recentGatewayCalls (FOL-581)"),
  "GET /v1/organization/diagnostics/trace": SERVER("diagnostics/page.tsx → traceView (FOL-581)"),
  "GET /v1/organization/usage/members": SERVER("usage/page.tsx → membersUsage (FOL-596; the Usage page section follows)"),
  "GET /v1/organization/usage/budget": SERVER("limits/page.tsx → accountBudgetStanding, workspaceBudgetStanding"),
  "DELETE /v1/projects/[workspace]": SEEN("[workspace]/settings/page.tsx (Delete workspace)"),
  "GET /v1/customers": SERVER("settings/page.tsx (API keys → Customers) → customerLimits, listBlocked"),
  "GET /v1/customers/usage": SERVER("settings/page.tsx (API keys → Customers) → spendByCustomer"),
  // FOL-683: account webhook subscriptions.
  "GET /v1/webhooks": SERVER("settings/page.tsx (API → Webhook subscriptions) → listSubscriptions, withEndpoint"),
  "GET /v1/webhooks/[id]": SERVER("settings/page.tsx (API → Webhook subscriptions) lists each in full; one by id is the CLI's (`foldrun webhooks subscriptions show`)"),
  // FOL-687: the run socket is a program's channel; the dashboard's run page follows a run over the SSE stream it already reads.
  "GET /v1/projects/[workspace]/socket": "a WebSocket for programs (a key or token, never the cookie); the run page follows the same events over …/runs/[runId]/stream, and the CLI's `logs --follow --ws` opens it",
  "GET /v1/asyncapi.json": "a machine-readable document for code generators and `foldrun api spec --asyncapi`; the docs link it",
  "GET /v1/projects/[workspace]/agents": SERVER("[workspace] pages → listAgents"),
  "POST /v1/projects/[workspace]/assets": SEEN("components/create.tsx (New asset)"),
  "POST /v1/projects/[workspace]/deploy": "the dashboard writes one file at a time through /source and takes packages through /import",
  "POST /v1/projects/[workspace]/evals": SEEN("components/create.tsx (New eval)"),
  "GET /v1/projects/[workspace]/flows": SERVER("[workspace] pages → listFlows"),
  "POST /v1/projects/[workspace]/flows": SEEN("components/create.tsx (New flow)"),
  "PATCH /v1/projects/[workspace]/flows/draft": "an alias so a flow named draft stays editable",
  "DELETE /v1/projects/[workspace]/flows/draft": "an alias so a flow named draft stays editable",
  "GET /v1/projects/[workspace]/hooks/[flow]": SERVER("[workspace]/settings/page.tsx → webhookPath"),
  "GET /v1/projects/[workspace]/runtimes": SERVER("[workspace]/page.tsx → workspaceRuntimeReport"),
  "GET /v1/projects/[workspace]/shares": SERVER("[workspace]/storage → server/storage-browser.ts listShares"),
  "DELETE /v1/projects/[workspace]/storage": SEEN("components/file-browser.tsx (Delete)"),
  "GET /v1/projects/[workspace]/storage/preview": SEEN("components/file-browser.tsx (Preview)"),
  "GET /v1/skills": "The project Skills page and the team Library already manage this same skill source.",
  "POST /v1/skills": "The project Skills page and the team Library already manage this same skill source.",
  "GET /v1/skills/[id]": "The project Skills page and the team Library already manage this same skill source.",
  "DELETE /v1/skills/[id]": "The project Skills page and the team Library already manage this same skill source.",
  "GET /v1/skills/[id]/versions": "Publication versions are an SDK and CLI operation. The dashboard shows source revisions in Versions.",
  "POST /v1/skills/[id]/versions": "Publication versions are an SDK and CLI operation. The dashboard shows source revisions in Versions.",
  "GET /v1/skills/[id]/versions/[version]": "Publication versions are an SDK and CLI operation. The dashboard shows source revisions in Versions.",
  "DELETE /v1/skills/[id]/versions/[version]": "Publication versions are an SDK and CLI operation. The dashboard shows source revisions in Versions.",
  // The Files API (16 Dec 2026): Anthropic's /v1/files over a project's storage. Each file is a stored file under api-files/<id>/, which the Storage page lists, opens and deletes through the storage routes.
  "GET /v1/files": "Anthropic's Files API for programs; the Storage page lists the same files under api-files/ (…/storage)",
  "POST /v1/files": "Anthropic's Files API for programs; the Storage page uploads through …/storage",
  "GET /v1/files/[id]": "Anthropic's Files API for programs; the Storage page shows each file under api-files/<id>/",
  "DELETE /v1/files/[id]": "Anthropic's Files API for programs; the Storage page deletes the file under api-files/<id>/ (…/storage DELETE)",
  "GET /v1/files/[id]/content": "Anthropic's Files API for programs; the Storage page downloads the file under api-files/<id>/ (…/storage/download)",
  "GET /s/[token]": CALLBACK + "a share link, opened by whoever has it",
  "HEAD /s/[token]": CALLBACK + "a share link, opened by whoever has it",
};

const ops: string[] = operations();

test("every API operation is reached by the CLI, or listed with why not", (t) => {
  const reach = cliReach();
  if (!reach) return t.skip("no ../foldrun-cli beside this checkout");
  const missing = ops.filter((o) => !reach.byOp.has(o) && !(o in NOT_IN_CLI));
  assert.deepEqual(missing, [], "add a CLI verb (with --help, a docs/cli.md row and a test), or list the operation in NOT_IN_CLI with the reason");
  // Billing's routes are absent from a checkout without billing, not gone.
  const stale = Object.keys(NOT_IN_CLI).filter((o) => (billingPresent || !isBillingRoute(o)) && (!ops.includes(o) || reach.byOp.has(o)));
  assert.deepEqual(stale, [], "these are listed as not in the CLI but are gone or now called — take them out of NOT_IN_CLI");
});

test("every API operation is reached by the dashboard, or listed with why not", () => {
  const reach = dashboardReach();
  const missing = ops.filter((o) => !reach.byOp.has(o) && !(o in NOT_IN_DASHBOARD));
  assert.deepEqual(missing, [], "add the page or control, or list the operation in NOT_IN_DASHBOARD with the reason");
  const stale = Object.keys(NOT_IN_DASHBOARD).filter((o) => (billingPresent || !isBillingRoute(o)) && (!ops.includes(o) || reach.byOp.has(o)));
  assert.deepEqual(stale, [], "these are listed as not in the dashboard but are gone or now called — take them out of NOT_IN_DASHBOARD");
});

test("every exception gives a reason", () => {
  for (const [op, why] of [...Object.entries(NOT_IN_CLI), ...Object.entries(NOT_IN_DASHBOARD)]) {
    assert.match(op, /^(GET|POST|PUT|PATCH|DELETE|HEAD) \//, op);
    assert.ok(why.length > 20, `${op}: say why`);
  }
});
