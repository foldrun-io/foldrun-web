import { test } from "node:test";
import assert from "node:assert/strict";
import { gitSourceOf, revisionMessage } from "../components/revision-message.ts";

// A deploy from a git push stores its source as JSON in the revision's
// message; the Files sidebar and Versions page showed it raw (20 Dec 2026).
const pushed = JSON.stringify({ source: "git", provider: "foldrun", sha: "fa4fd143354589da2a316c88c7d4888882a106c0", repo: "acme", branch: "main" });

test("a push to the organization's git reads as a sentence with the short commit", () => {
  assert.equal(revisionMessage(pushed), "Pushed with git · fa4fd14");
});

test("a push from GitHub or GitLab names the repository", () => {
  assert.equal(revisionMessage(JSON.stringify({ source: "git", provider: "github", repo: "acme/agents", sha: "0123456789" })), "Pushed from GitHub acme/agents · 0123456");
  assert.equal(revisionMessage(JSON.stringify({ source: "git", provider: "gitlab", repo: "acme/agents", sha: "0123456789" })), "Pushed from GitLab acme/agents · 0123456");
});

test("a message someone wrote, or JSON that is not a git source, is shown as written", () => {
  assert.equal(gitSourceOf("fix the writer's tone"), null);
  assert.equal(revisionMessage("fix the writer's tone"), "fix the writer's tone");
  assert.equal(revisionMessage('{"note":"kept"}'), '{"note":"kept"}');
  assert.equal(revisionMessage("{not json"), "{not json");
});
