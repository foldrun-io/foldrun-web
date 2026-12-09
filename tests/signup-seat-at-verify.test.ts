// A form sign-up takes its seat when its address is confirmed, not when the
// account is made (pre-prod security review, 9 Dec 2026): sign-ups with
// made-up addresses never use up the seats. A confirmation with none left
// leaves the address unconfirmed; a password reset (which proves the inbox
// too) takes the seat the same way. File-mode store.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/signup-seat-at-verify.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-seat-at-verify-"));
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_PUBLIC_URL = "https://dash.example.test";
process.env.FOLDRUN_RUN_ISOLATION = "container";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_SETUP_TOKEN;
delete process.env.FOLDRUN_RESEND_API_KEY;

const { registerPlatform } = await import("../../foldrun-core/src/platform.ts");
registerPlatform({ edition: () => "hosted" });
const { createUser, createUserWithoutPassword, findUser, setEmailVerified, redeemReset } = await import("../server/users.ts");
const { hashFingerprint } = await import("../server/auth-tokens.ts");
const seats = await import("../../foldrun-platform/src/signup-seats.ts");

const PW = "a long and unusual passphrase 42!";
const left = () => seats.seatsLeft("foldrun");
const make = (email: string, name: string) => createUser(email, PW, name, { request: "free" });
const user = async (email: string) => (await findUser(email))!;

test("a sign-up form with made-up addresses takes no seat; confirming does", async () => {
  await make("founder@example.test", "founder"); // the install's first account: no seat
  await seats.setSeats("foldrun", 1, "op");
  for (let i = 0; i < 5; i++) await make(`x${i}@example.test`, `team-x${i}`);
  assert.equal(await left(), 1, "five unconfirmed sign-ups used no seat");
  await setEmailVerified((await user("x0@example.test")).id);
  assert.equal(await left(), 0);
  assert.ok((await user("x0@example.test")).emailVerifiedAt);
  assert.equal((await user("x0@example.test")).admission, "free");
});

test("the places went before the address was confirmed: refused, still unconfirmed, no seat below zero", async () => {
  const u = await user("x1@example.test");
  await assert.rejects(setEmailVerified(u.id), (e: Error & { code?: string; status?: number }) => e.code === "signups_closed" && e.status === 409);
  assert.equal((await user("x1@example.test")).emailVerifiedAt ?? null, null);
  assert.equal(await left(), 0);
  // Confirming again once a seat is back works, and takes it.
  await seats.setSeats("foldrun", 1, "op");
  await setEmailVerified(u.id);
  assert.equal(await left(), 0);
  // Already confirmed: nothing more is taken.
  await setEmailVerified(u.id);
  assert.equal(await left(), 0);
});

test("a password reset proves the inbox too: it takes the seat, or leaves the address unconfirmed when none is left", async () => {
  const u = await user("x2@example.test");
  const claims = (p: { id: string; hash: string; email: string; recoveryGen?: number }) => ({ u: p.id, h: hashFingerprint(p.hash), e: p.email, g: String(p.recoveryGen ?? 0) });
  const none = await redeemReset(claims(u), "a second long and unusual passphrase 43!");
  assert.ok(none, "the password changed");
  assert.equal(none!.confirmedNow, false);
  assert.equal((await user("x2@example.test")).emailVerifiedAt ?? null, null, "no seat: still unconfirmed");
  await seats.setSeats("foldrun", 1, "op");
  const again = await redeemReset(claims(await user("x2@example.test")), "a third long and unusual passphrase 44!");
  assert.equal(again!.confirmedNow, true);
  assert.equal(await left(), 0);
});

test("a door that proves the address itself (provider, emailed code) takes its seat at once", async () => {
  await seats.setSeats("foldrun", 1, "op");
  await createUserWithoutPassword("p@example.test", "team-p", { request: "free" });
  assert.equal(await left(), 0);
});

test("without a seat limit nothing changes: the form sign-up is whole and confirming takes nothing", async () => {
  await seats.setSeats("foldrun", null, "op");
  await make("free@example.test", "team-free");
  await setEmailVerified((await user("free@example.test")).id);
  assert.equal(await left(), null);
});
