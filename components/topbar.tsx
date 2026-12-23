"use client";

// The two switchers, cloudhost's way: the account at the top of the sidebar
// (its avatar stands for it, with the plan beside the name) and the
// workspace at the start of the bar over the content ("All workspaces" or
// one workspace). Each opens a list with a find box; Enter opens the
// highlighted row.
//
// The account switcher lists every organization this person is in and is the
// one place to move between them (owner, 24 Dec 2026: not the profile menu
// too); its footer invites people.
//
// ShellData fetches the session's account and its workspaces once per
// navigation, for both: a layout's session read is not always what the
// page's is (on the box it came back empty), and a list fetched the way the
// pages read their data is the one that agrees with them.

import { dashboardJson } from "@/components/dashboard-response";
import { $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import { usePathname, useSearchParams } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { scoreHit } from "./find-model";
import { workspaceOf } from "./nav-model";
import { Avatar } from "./avatar";
import { cn } from "@foldrun/ui/react/cn";
import { Popover, PopoverContent, PopoverTrigger } from "@foldrun/ui/react/popover";
import { Chip } from "@foldrun/ui/react/page";
import { Toast } from "@foldrun/ui/react/toast";
import { menuOrganizations, openOrganization, type Membership } from "./open-organization";
import { ROLE_LABEL } from "./value-labels";

interface WorkspaceRow {
  name: string;
  agents: number;
  flows: number;
  avatar?: string | null;
}

type ShellData = { account: string; organizations: Membership[]; workspaces: WorkspaceRow[]; avatar: string | null; plan: string | null; loaded: boolean };
const Ctx = createContext<ShellData>({ account: "default", organizations: [], workspaces: [], avatar: null, plan: null, loaded: false });

export function ShellDataProvider({ account: accountProp, plan, accountAvatar = null, children }: { account: string; plan: string | null; accountAvatar?: string | null; children: ReactNode }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const urlTenant = params.get("tenant") ?? "default";
  // Kept apart: the organizations are known, and can be left for, before the projects are.
  const [who, setWho] = useState<{ account: string; organizations: Membership[]; avatar: string | null } | null>(null);
  const [projects, setProjects] = useState<{ account: string; rows: WorkspaceRow[] } | null>(null);
  useEffect(() => {
    let alive = true;
    const t = urlTenant !== "default" ? urlTenant : accountProp;
    fetch("/v1/auth/session")
      .then((r) => (r.ok ? dashboardJson(r) : {}))
      .then((d: { user?: { tenant?: string; organizationAvatar?: string | null; organizations?: Membership[] } }) => {
        const tenant = d.user?.tenant ?? t;
        if (alive) setWho({ account: tenant, organizations: d.user?.organizations ?? [], avatar: d.user?.organizationAvatar ?? null });
        return fetch("/v1/projects", { headers: { "x-foldrun-organization": tenant } })
          .then((r) => (r.ok ? dashboardJson(r) : { workspaces: [] }))
          .then((w: { workspaces?: WorkspaceRow[] }) => {
            if (alive) setProjects({ account: tenant, rows: w.workspaces ?? [] });
          });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [pathname, urlTenant, accountProp]);
  const account = who?.account ?? (urlTenant !== "default" ? urlTenant : accountProp);
  // Never one organization's projects under another's name.
  const workspaces = projects?.account === account ? projects.rows : null;
  const value: ShellData = {
    account,
    organizations: who?.organizations ?? [],
    workspaces: workspaces ?? [],
    avatar: who ? who.avatar : accountAvatar,
    plan,
    loaded: workspaces !== null,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useShellData = () => useContext(Ctx);

interface Item {
  name: string;
  href: string;
  current?: boolean;
  avatar?: string | null;
  square?: boolean;
  meta?: string;
  badge?: string;
  /** Chosen, it does this instead of following `href`. */
  onSelect?: () => void;
}

function Switcher({
  trigger,
  label,
  placeholder,
  items,
  footer,
  empty,
  triggerClassName,
  align = "start",
}: {
  trigger: ReactNode;
  label: string;
  placeholder: string;
  items: Item[];
  footer: { title: string; href: string };
  empty: string;
  triggerClassName?: string;
  align?: "start" | "stretch";
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  // A navigation closes it — adjusted during render rather than in an effect.
  const [seenPath, setSeenPath] = useState(pathname);
  if (pathname !== seenPath) {
    setSeenPath(pathname);
    if (open) setOpen(false);
  }

  // The arrows move the highlight, and the list with it.
  const highlight = (i: number) => {
    setActive(i);
    listRef.current?.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: "nearest" });
  };

  const shown = items
    .map((it) => ({ it, score: scoreHit(q, it.name) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ it }) => it);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setQ("");
          setActive(0);
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-haspopup="listbox"
          className={cn(
            "flex min-w-0 items-center gap-2 rounded-md text-sm font-medium text-fg transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus aria-expanded:bg-muted",
            align === "stretch" && "w-full",
            triggerClassName,
          )}
        >
          {trigger}
          {/* The visible name comes first in the accessible name (WCAG 2.5.3, label in name). */}
          <span className="sr-only">{$t("components.topbar.switch", { label: String(label) })}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent className={align === "stretch" ? "w-(--radix-popover-trigger-width) min-w-64" : "w-72"}>
        <div className="border-b border-line px-3">
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                highlight(Math.max(0, Math.min(shown.length - 1, active + 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                highlight(Math.max(0, active - 1));
              } else if (e.key === "Enter" && shown[active]) {
                e.preventDefault();
                listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.click();
              }
            }}
            placeholder={placeholder}
            aria-label={placeholder}
            className="h-10 w-full bg-transparent text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
          />
        </div>
        <ul ref={listRef} role="listbox" className="max-h-72 overflow-auto p-1">
          {shown.map((it, i) => (
            <li key={it.name}>
              <Choice item={it} index={i} active={i === active} onHover={() => setActive(i)} onDone={() => setOpen(false)} />
            </li>
          ))}
          {shown.length === 0 && <li className="px-3 py-6 text-center text-xs text-fg-subtle">{q ? $t("components.topbar.nothingMatches", { q: String(q) }) : empty}</li>}
        </ul>
        <Link href={footer.href} onClick={() => setOpen(false)} className="flex h-10 items-center gap-2 border-t border-line px-3 text-sm text-fg-secondary hover:bg-sunken hover:text-fg">
          <Plus className="size-4 text-fg-muted" aria-hidden />
          {footer.title}
        </Link>
      </PopoverContent>
    </Popover>
  );
}

/** One choice: a link, or a button when choosing it does something. */
function Choice({ item: it, index, active, onHover, onDone }: { item: Item; index: number; active: boolean; onHover: () => void; onDone: () => void }) {
  const row = {
    "data-index": index,
    role: "option",
    "aria-selected": !!it.current,
    // Not mouseenter: a list scrolled by the arrows under a still pointer fires it.
    onMouseMove: onHover,
    className: cn("flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-start text-sm", active && "bg-muted", it.current ? "font-medium text-fg" : "text-fg-secondary"),
  };
  const inside = (
    <>
      <Avatar name={it.name} src={it.avatar} size="xs" square={it.square} decorative />
      <span className="min-w-0 flex-1 truncate">{it.name}</span>
      {it.badge && <Chip className="h-5 px-1.5 text-[11px] font-normal">{it.badge}</Chip>}
      {it.meta && <span className="shrink-0 text-xs text-fg-subtle">{it.meta}</span>}
      {it.current && <Check className="size-4 shrink-0 text-fg" aria-hidden />}
    </>
  );
  const { onSelect } = it;
  if (onSelect) return <button type="button" {...row} onClick={() => { onDone(); onSelect(); }}>{inside}</button>;
  return <Link href={it.href} {...row} onClick={onDone}>{inside}</Link>;
}

/** The account, at the top of the sidebar. */
export function AccountSwitcher({ collapsed = false }: { collapsed?: boolean }) {
  const { account, organizations, avatar, plan } = useShellData();
  const [switchFailed, setSwitchFailed] = useState(false);
  // A session is for one organization: choosing another moves it there.
  const first = account !== "default" ? `?tenant=${account}` : "";
  const items = menuOrganizations(account, organizations).map(({ tenant, role, current }): Item => ({
    name: tenant,
    meta: role && (ROLE_LABEL[role] ?? role),
    ...(current
      ? { href: `/dashboard${first}`, current, badge: plan ?? undefined, avatar }
      : { href: "/dashboard", onSelect: () => void openOrganization(tenant).then((ok) => setSwitchFailed(!ok)) }),
  }));
  return (
    <>
    {switchFailed && <Toast onDone={() => setSwitchFailed(false)}>{$t("components.topbar.switchFailed")}</Toast>}
    <Switcher
      label={$t("common.organizationOne")}
      placeholder={$t("components.topbar.findAccount")}
      align="stretch"
      triggerClassName={cn("h-10 w-full px-2", collapsed && "justify-center px-0 [&>svg]:hidden")}
      trigger={
        <>
          <Avatar name={account} src={avatar} size="sm" decorative />
          {!collapsed && (
            <>
              <span className="truncate">{account}</span>
              {plan && <Chip className="h-5 px-1.5 text-[11px] font-normal">{plan}</Chip>}
              <span className="flex-1" />
            </>
          )}
        </>
      }
      items={items}
      footer={{ title: $t("components.topbar.invitePeople"), href: `/dashboard/settings${first}#members` }}
      empty={$t("components.topbar.accountsYouBelongToAppearHere")}
    />
    </>
  );
}

/** The workspace, at the start of the bar: "All workspaces" or one. */
export function WorkspaceSwitcher() {
  const pathname = usePathname();
  const { account, workspaces } = useShellData();
  const first = account !== "default" ? `?tenant=${account}` : "";
  const rest = account !== "default" ? `&tenant=${account}` : "";
  const workspace = workspaceOf(pathname);
  const current = workspaces.find((w) => w.name === workspace);
  return (
    <Switcher
      label={$t("common.workspaceOne")}
      placeholder={$t("components.topbar.findWorkspace")}
      triggerClassName="h-8 max-w-[18rem] px-2"
      trigger={
        workspace ? (
          <>
            <Avatar name={workspace} src={current?.avatar ?? null} size="xs" square decorative />
            <span className="truncate">{workspace}</span>
          </>
        ) : (
          <span className="truncate">{$t("components.topbar.allWorkspace")}</span>
        )
      }
      items={[
        { name: $t("components.topbar.allWorkspace"), href: `/dashboard${first}`, current: workspace === null },
        ...workspaces.map((w) => ({
          name: w.name,
          href: `/dashboard/${w.name}${first}`,
          current: w.name === workspace,
          meta: $t("components.topbar.agentsFlows", { agents: String(w.agents), flows: String(w.flows) }),
          avatar: w.avatar ?? null,
          square: true,
        })),
      ]}
      footer={{ title: $t("components.topbar.createWorkspace"), href: `/dashboard?create=project${rest}` }}
      empty={$t("components.topbar.noWorkspaceYet")}
    />
  );
}

/** Kept for callers of the old one-piece bar. */
export function TopBar() {
  return <WorkspaceSwitcher />;
}
