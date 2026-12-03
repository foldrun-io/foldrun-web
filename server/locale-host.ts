// Which language a page request is in, from its host and the person's
// choice. No imports: the proxy runs this before anything else.
//
// English everywhere, except on a host the install lists as Persian
// (FOLDRUN_FA_HOSTS, comma-separated), where it is Persian unless the person
// chose English there. The choice is honoured on a Persian host only, so an
// English site never changes language. Hosts are compared by name: a port in
// the setting or in the request does not matter.

export const LOCALE_COOKIE = "foldrun_locale";

const name = (host: string) => host.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");

const listed = (setting: string | undefined) => (setting ?? "").split(",").map(name).filter(Boolean);

/** The two brands on one platform (owner LOCK, 4 Dec 2026; foldrun-infra
 *  docs/cloudagent-koder-plan.md): foldrun everywhere, CloudAgent on the
 *  hosts the install lists in FOLDRUN_CLOUDAGENT_HOSTS (comma-separated). */
export type Brand = "foldrun" | "cloudagent";

export function brandForHost(host: string | null | undefined, setting = process.env.FOLDRUN_CLOUDAGENT_HOSTS): Brand {
  return !!host && listed(setting).includes(name(host)) ? "cloudagent" : "foldrun";
}

/** True on a host the install lists as Persian, or on one of CloudAgent's
 *  (Persian first, English by choice): there, and only there, a person may
 *  choose between Persian and English. */
export function offersPersian(
  host: string | null | undefined,
  setting = process.env.FOLDRUN_FA_HOSTS,
  cloudagent = process.env.FOLDRUN_CLOUDAGENT_HOSTS,
): boolean {
  return !!host && (listed(setting).includes(name(host)) || brandForHost(host, cloudagent) === "cloudagent");
}

export function localeForHost(
  host: string | null | undefined,
  choice: string | null | undefined,
  setting = process.env.FOLDRUN_FA_HOSTS,
  cloudagent = process.env.FOLDRUN_CLOUDAGENT_HOSTS,
): "en" | "fa" {
  if (!offersPersian(host, setting, cloudagent)) return "en";
  return choice === "en" ? "en" : "fa";
}
