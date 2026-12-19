// OpenAPI request/response schemas: a team's GitHub / GitLab connections and
// a project's linked repository (FOL-767, app/v1/repos, /v1/projects/<ws>/repo).

import { type Shape, obj, str, bool, int, arr, nullable } from "./kit.ts";

/** platform repo-connections.ts RepoConnection: never a token. */
const Connection = obj(
  {
    id: str(),
    tenant: str(),
    provider: str("github | gitlab"),
    brand: str("foldrun | cloudagent: whose App or application it went through"),
    host: str("github.com, or the GitLab's host"),
    externalId: str("GitHub: the installation id. GitLab: the person's id there"),
    account: nullable(str("the organization or organisation the App is installed on; the GitLab user")),
    accountType: nullable(str("User | Organization (GitHub)")),
    createdBy: str("the member who connected it (a user id)"),
    createdAt: str(),
    updatedAt: str(),
    reconnectNeeded: bool,
    suspendedAt: nullable(str("GitHub suspended the installation")),
  },
  ["id", "provider", "brand", "host", "externalId", "createdAt"],
);

const Choice = obj({ id: str(), account: nullable(str()), accountType: nullable(str()) }, ["id"]);

const Repo = obj({ id: str(), name: str("owner/name, group/…/name"), private: bool, defaultBranch: nullable(str()) }, ["id", "name"]);

/** platform repo-links.ts RepoLink. */
const RepoLink = obj(
  { connectionId: str(), provider: str("github | gitlab"), repo: str(), repoId: str(), branch: str(), path: str(), deployOnPush: bool, linkedBy: str(), linkedAt: str() },
  ["connectionId", "provider", "repo", "repoId", "branch", "linkedBy", "linkedAt"],
);

const PushDeploy = obj({ landed: bool, id: int, status: str(), sha: str(), repo: str(), branch: str(), pusher: str(), createdAt: str(), reason: nullable(str()) }, ["id", "status", "sha", "pusher", "createdAt"]);
export const SHAPES: Record<string, Shape> = {
  "POST /v1/organization/repo/land": {
    body: { oneOf: [obj({ ref: str("refs/agents/<session>") }, ["ref"]), obj({ sha: str("full agent commit ID") }, ["sha"])] },
    response: obj({ sha: str("submitted commit"), main: str("published main") }, ["sha", "main"]),
  },
  "GET /v1/organization/repo": {
    response: obj({ organization: str(), cloneUrl: str(), main: str(), bytes: int }, ["organization", "cloneUrl", "main", "bytes"]),
  },
  "GET /v1/git/{organization}/info/refs": {
    query: [{ name: "service", required: true, description: "git-upload-pack or git-receive-pack" }],
    media: { type: "application/x-git-upload-pack-advertisement", description: "Git discovery response for the requested service. Push uses application/x-git-receive-pack-advertisement." },
  },
  "POST /v1/git/{organization}/git-upload-pack": {
    bodyMedia: { type: "application/x-git-upload-pack-request", schema: { type: "string", format: "binary" } },
    media: { type: "application/x-git-upload-pack-result", description: "Git negotiation result and requested pack" },
  },
  "POST /v1/git/{organization}/git-receive-pack": {
    bodyMedia: { type: "application/x-git-receive-pack-request", schema: { type: "string", format: "binary" } },
    media: { type: "application/x-git-receive-pack-result", description: "Git receive status after publication" },
  },
  "GET /v1/repos/connections": {
    response: obj({ connections: arr(Connection, "oldest first"), offered: obj({ github: bool, gitlab: bool }, ["github", "gitlab"]) }, ["connections", "offered"]),
  },
  "POST /v1/repos/connections": {
    body: obj({ provider: str("github | gitlab"), existing: { ...bool, description: "GitHub: pick an installation your organization already has" } }, ["provider"]),
    response: obj({ url: str("where to send the browser") }, ["url"]),
  },
  "POST /v1/repos/connections/confirm": {
    body: obj({ pending: str("the sealed value the callback put in the URL fragment"), installationId: str("which of several installations") }, ["pending"]),
    response: obj({ connection: Connection, created: bool, choose: arr(Choice, "several installations and none named: choose one") }),
  },
  "DELETE /v1/repos/connections/{id}": {
    response: obj({ ok: bool, unlinked: arr(str(), "projects unlinked") }, ["ok", "unlinked"]),
  },
  "GET /v1/repos/connections/{id}/repos": {
    query: [{ name: "q", description: "part of a repository's name" }],
    response: obj({ repos: arr(Repo) }, ["repos"]),
  },
  "GET /v1/repos/callback/{provider}": {
    status: "303",
    query: [
      { name: "state", description: "the sealed state the connect URL carried" },
      { name: "code", description: "the provider's authorization code" },
      { name: "installation_id", description: "GitHub: the installation just made" },
      { name: "setup_action", description: "GitHub: install | update | request" },
    ],
    noResponse: "a 303 to Organization settings → Git, with #connect=, #error= or #requested= in the fragment",
  },
  "GET /v1/projects/{project}/repo/deploys": { response: obj({ deploys: arr(PushDeploy) }, ["deploys"]) },
  "POST /v1/projects/{project}/repo/deploys": { status: "202", body: obj({ id: int, confirmDeletes: bool }, ["id"]), response: obj({ deploy: PushDeploy }, ["deploy"]) },
  "POST /v1/repos/webhooks/gitlab": {
    query: [{ name: "hook", required: true, description: "Webhook registration ID" }],
    headers: [{ name: "X-Gitlab-Token", required: true, description: "Webhook secret" }],
    body: { type: "object", additionalProperties: true },
    response: obj({ ok: bool, queued: int, duplicate: bool }, ["ok"]),
  },
  "POST /v1/repos/webhooks/github": {
    body: { type: "object", additionalProperties: true, description: "GitHub's webhook payload, signed in X-Hub-Signature-256" },
    response: obj({ ok: bool, duplicate: bool }, ["ok"]),
  },
  "GET /v1/projects/{project}/repo": {
    response: obj({ link: nullable(RepoLink) }, ["link"]),
  },
  "PUT /v1/projects/{project}/repo": {
    body: { oneOf: [{ ...obj({ deployOnPush: bool }, ["deployOnPush"]), additionalProperties: false }, obj({ connectionId: str(), repo: str("owner/name or group/name"), branch: str("the repository's default when left out"), path: str(), deployOnPush: bool }, ["connectionId", "repo"])] },
    response: obj({ link: RepoLink }, ["link"]),
  },
  "DELETE /v1/projects/{project}/repo": {
    response: obj({ ok: bool, unlinked: bool }, ["ok", "unlinked"]),
  },
};
