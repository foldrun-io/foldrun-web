// OpenAPI request/response schemas: a team's GitHub / GitLab connections and
// a project's linked repository (FOL-767, app/v1/repos, /v1/projects/<ws>/repo).

import { type Shape, obj, str, bool, arr, nullable } from "./kit.ts";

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
    suspendedAt: nullable(str("GitHub suspended the installation")),
  },
  ["id", "provider", "brand", "host", "externalId", "createdAt"],
);

const Choice = obj({ id: str(), account: nullable(str()), accountType: nullable(str()) }, ["id"]);

const Repo = obj({ id: str(), name: str("owner/name, group/…/name"), private: bool, defaultBranch: nullable(str()) }, ["id", "name"]);

/** platform repo-links.ts RepoLink. */
const RepoLink = obj(
  { connectionId: str(), provider: str("github | gitlab"), repo: str(), repoId: str(), branch: str(), linkedBy: str(), linkedAt: str() },
  ["connectionId", "provider", "repo", "repoId", "branch", "linkedBy", "linkedAt"],
);

export const SHAPES: Record<string, Shape> = {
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
  "POST /v1/repos/webhooks/github": {
    body: { type: "object", additionalProperties: true, description: "GitHub's webhook payload, signed in X-Hub-Signature-256" },
    response: obj({ ok: bool, duplicate: bool }, ["ok"]),
  },
  "GET /v1/projects/{project}/repo": {
    response: obj({ link: nullable(RepoLink) }, ["link"]),
  },
  "PUT /v1/projects/{project}/repo": {
    body: obj({ connectionId: str(), repo: str("owner/name or group/name"), branch: str("the repository's default when left out") }, ["connectionId", "repo"]),
    response: obj({ link: RepoLink }, ["link"]),
  },
  "DELETE /v1/projects/{project}/repo": {
    response: obj({ ok: bool, unlinked: bool }, ["ok", "unlinked"]),
  },
};
