// Next.js runs this once per server process. The boot sequence itself lives
// in the platform (foldrun-platform/src/boot.ts) so the worker can run it
// from its own entrypoint without a Next.js server around it; this hook is
// the web's call into it, plus the two one-time imports of files the web
// layer owns (users.json, keys.json).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // First, the log boundary (FOL-121): from here on this server's stdout and
  // stderr carry only lines core's ops writer builds from shaped fields —
  // Next.js' own error logging included — never an account's prompts,
  // replies, files, tool arguments or error text. Off under `next dev`.
  const { installOpsBoundary, opsLog, opsError } = await import("@/lib/ops-log.ts");
  installOpsBoundary();

  // Before anything boots: never serve with the auth bypass on where it would
  // be a cross-tenant hole (production, or a non-loopback public URL).
  const { devAuthStartupError } = await import("@/server/dev-auth-guard.ts");
  const devAuthError = devAuthStartupError(process.env);
  if (devAuthError) {
    // FOLDRUN_DEV_NO_AUTH where it would be a cross-tenant hole (the
    // sentence: server/dev-auth-guard.ts).
    opsLog("error", "web.dev_auth_bypass_refused");
    process.exit(1);
  }

  const { prepareWhenDatabaseAnswers, markBooted, startLoops, roleOf } = await import("@/platform/boot.ts");
  const { databaseEnabled } = await import("@/platform/db.ts");

  // Everything below is the boot. A web replica does not wait for it before it
  // answers: /livez says the process is up, /readyz says boot finished, and
  // a copy that cannot get a database connection (Postgres 53300 when six
  // copies filled it, 28 Nov 2026) stays alive and not ready, retrying, until
  // the database has room. Before, `register()` failed on that and the
  // copy never answered any probe (FOL-479). Any other role, and the
  // single-process shape, still finish booting before they serve.
  const startup = async () => {
    // Plug in, migrate, account keys, the platform's file imports.
    await prepareWhenDatabaseAnswers();

    if (databaseEnabled()) {
      // People first: the file's users into rows, once. Rows already there are
      // left alone — the database is authoritative from the moment it has
      // them, and a re-import must never revert a password changed since.
      try {
        const { importUsersFromFile } = await import("@/server/users.ts");
        const n = await importUsersFromFile();
        if (n) opsLog("info", "db.users_imported", { count: n });
      } catch (err) {
        opsError("db.users_import_failed", err);
      }
      // API keys: keys.json into rows, once, then renamed aside (hashes only;
      // it is what a rollback to files would read). A key already in the table
      // is never overwritten, so a re-import cannot un-revoke one.
      // Service accounts first (In/Out S2): a service key imported below is
      // refused at the A2A door while its account is not in the table.
      try {
        const { importServiceAccounts } = await import("@/server/service-accounts.ts");
        const n = await importServiceAccounts();
        if (n) opsLog("info", "db.service_accounts_imported", { count: n });
      } catch (err) {
        opsError("db.service_accounts_import_failed", err);
      }
      try {
        const { importApiKeys } = await import("@/server/auth.ts");
        const n = await importApiKeys();
        if (n) opsLog("info", "db.api_keys_imported", { count: n });
      } catch (err) {
        opsError("db.api_keys_import_failed", err);
      }
    }

    const { resumeSignupProvisioning } = await import("@/server/users.ts");
    const provision = () => resumeSignupProvisioning().catch(err => opsError("signup.provision_failed", err));
    await provision();
    setInterval(() => void provision(), 60_000).unref();

    const { pendingRestoreNotices, deliverRestoreNotice } = await import("@/server/restore-notices");
    const { withHousekeeping: noticeLease } = await import("@/platform/housekeeping");
    const notices = () => void noticeLease("restore-mail", async () => {
      for (const row of await pendingRestoreNotices()) {
        await deliverRestoreNotice(row).catch(err => opsError("backups.restore_request_not_mailed", err, { jobId: row.id }));
      }
    }).catch(err => opsError("backups.notice_sweep_failed", err));
    setTimeout(notices, 5_000).unref();
    setInterval(notices, 60_000).unref();

    const { sweepExpiredCliGrants } = await import("@/server/cli-login");
    const revokeGrants = () => void sweepExpiredCliGrants().catch(err => opsError("cli.grant_sweep_failed", err));
    revokeGrants();
    setInterval(revokeGrants, 60_000).unref();

    // A week's notice before an API key expires (server/key-expiry.ts). Every
    // role, hourly, under the housekeeping lease; each key is mailed once.
    if (process.env.FOLDRUN_DISABLE_SCHEDULER !== "1") {
      const { withHousekeeping } = await import("@/platform/housekeeping.ts");
      const { warnExpiringKeys } = await import("@/server/key-expiry.ts");
      const tick = () => void withHousekeeping("key-expiry", () => warnExpiringKeys()).catch((err) => opsError("keys.expiry_notices_failed", err));
      setTimeout(tick, 60_000).unref();
      setInterval(tick, 3_600_000).unref();
      // Warnings to accounts still calling a deprecated API route, and the
      // usage rows past keeping (server/api-deprecations.ts). Hourly, same lease.
      const { warnDeprecatedCallers } = await import("@/server/api-deprecations.ts");
      const deprecations = () => void withHousekeeping("api-deprecations", () => warnDeprecatedCallers()).catch((err) => opsError("api.deprecation_warnings_failed", err));
      setTimeout(deprecations, 90_000).unref();
      setInterval(deprecations, 3_600_000).unref();
      const { deliverProjectMoveNotices } = await import("@/server/project-move-notices.ts");
      const moves = () => void deliverProjectMoveNotices().catch((err) => opsError("project_moves.notices_failed", err));
      setTimeout(moves, 5_000).unref();
      setInterval(moves, 30_000).unref();
      // Invites that ran out unused: their makers are told, once (FOL-464).
      const { noticeExpiredInvites } = await import("@/server/invite-notices.ts");
      const invites = () => void withHousekeeping("invite-expiry", () => noticeExpiredInvites()).catch((err) => opsError("invites.expiry_notices_failed", err));
      setTimeout(invites, 120_000).unref();
      setInterval(invites, 3_600_000).unref();
    }

    const { resumeProjectOperations } = await import("@/server/project-operations");
    let cleaning = false;
    const cleanup = async () => {
      if (cleaning) return;
      cleaning = true;
      try { await resumeProjectOperations(); }
      catch (err) { opsError("project.cleanup_failed", err); }
      finally { cleaning = false; }
    };
    setTimeout(cleanup, 5_000).unref();
    setInterval(cleanup, 30_000).unref();

    // Finish reserved moves even when flow scheduling or new execution is disabled.
    if (databaseEnabled()) {
      const { runRepoPushJobs } = await import("@/server/repo-push-worker.ts");
      const { commitNextSource } = await import("@/platform/organization-repo-source");
      const { retireGitBundles } = await import("@/platform/organization-repo");
      setInterval(() => void retireGitBundles().catch(err => opsError("repo_push.retirement_failed", err)), 60_000).unref();
      let committingSource = false;
      const commitSource = async () => {
        if (committingSource) return;
        committingSource = true;
        try { await commitNextSource(); } finally { committingSource = false; }
      };
      const pushJobs = () => void Promise.all([runRepoPushJobs(), commitSource()]).catch(err => opsError("repo_push.worker_failed", err));
      setInterval(pushJobs, 2000).unref();
      const { runProjectMoveJobs } = await import("@/server/project-move-worker.ts");
      const moveJobs = () => void runProjectMoveJobs().catch((err) => opsError("project_moves.worker_failed", err));
      setTimeout(moveJobs, 5_000).unref();
      setInterval(moveJobs, 5_000).unref();
    }

    // What the hosted app runs beside itself (server/hosted-services.ts —
    // foldrun-admin's); nothing in the public edition.
    const { startHostedServices } = await import("@/server/hosted-services.ts");
    await startHostedServices();

    // Run starts that name an end customer record it here (plan limits
    // slice 1b): the role's beat, and a long silence of it resets the
    // tracking marker (foldrun-platform tracked-customers.ts).
    const { startCustomerBeats } = await import("@/platform/tracked-customers.ts");
    if (roleOf() === "web" || roleOf() === "all") startCustomerBeats(roleOf());

    // `web` serves and runs nothing. `worker` should not be a Next.js server
    // at all any more (foldrun-platform/src/worker.ts), but a worker started
    // from this image still works: the loops are the same. `all` is the
    // single-process shape, the laptop.
    if (roleOf() === "web") return markBooted();
    // The assistant reads the live foldrun-docs checkout when one is beside
    // this app; registered before the loops, which run replies in `all`.
    await import("@/server/assistant-docs");
    await startLoops();
    markBooted();
  };
  if (process.env.FOLDRUN_ROLE === "web") {
    void startup().catch((err) => {
      // Not a busy database (that is retried): a migration that failed, a
      // missing file. Fatal, as it was.
      opsError("web.boot_failed", err);
      process.exit(1);
    });
    return;
  }
  await startup();
}
