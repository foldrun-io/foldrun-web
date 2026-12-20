"use client";

// The one face for a person, a workspace or the account: the picture when
// there is one, the initial on ink when there is not. Every place that
// draws one draws this, at one of four sizes. AvatarEditor is the same
// face with Change and Remove under it, for the pages where it is yours
// to set.

import { $t } from "@/i18n";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { buttonVariants } from "@foldrun/ui/react/button";
import { useFilePicker } from "@foldrun/ui/react/file-button";

const SIZE = {
  xs: "h-4 w-4 text-[9px]",
  sm: "h-6 w-6 text-[10px]",
  md: "h-8 w-8 text-xs",
  lg: "h-10 w-10 text-sm",
  xl: "h-16 w-16 text-xl",
} as const;

export function Avatar({
  name,
  src,
  size = "md",
  square = false,
  className = "",
  decorative = false,
}: {
  name: string;
  /** The name is written beside the avatar: an uploaded image then has no
   *  text of its own, so a screen reader does not read the name twice. */
  decorative?: boolean;
  src?: string | null;
  size?: keyof typeof SIZE;
  /** A workspace is a folder, so its face is a rounded square; people and
   *  the account are circles. */
  square?: boolean;
  className?: string;
}) {
  const shape = square ? "rounded-md" : "rounded-full";
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={decorative ? "" : name} className={`${SIZE[size]} ${shape} shrink-0 object-cover ${className}`} />;
  }
  return (
    <span className={`${SIZE[size]} ${shape} flex shrink-0 select-none items-center justify-center bg-ink font-semibold text-on-ink ${className}`} aria-hidden>
      {(name[0] ?? "?").toUpperCase()}
    </span>
  );
}

export function AvatarEditor({
  kind,
  id,
  name,
  src,
  tenant,
  square = false,
}: {
  kind: "user" | "workspace" | "account";
  id: string;
  name: string;
  src: string | null;
  tenant: string;
  square?: boolean;
}) {
  const router = useRouter();
  const picker = useFilePicker({ accept: "image/png,image/jpeg,image/webp", onFiles: ([f]) => void upload(f) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endpoint = `/v1/avatars/${kind}/${encodeURIComponent(id)}`;
  const headers = { "x-foldrun-organization": tenant };

  const upload = async (file: File) => {
    setError(null);
    if (file.size > 1024 * 1024) {
      setError($t("components.avatar.thatImageIsOver1Mb"));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(endpoint, { method: "PUT", headers: { ...headers, "content-type": file.type || "application/octet-stream" }, body: file });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `${res.status}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(endpoint, { method: "DELETE", headers });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `${res.status}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-4">
      <Avatar name={name} src={src} size="xl" square={square} />
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <button type="button" disabled={busy} onClick={picker.open} className={buttonVariants({ variant: "secondary", size: "xs" })}>
            {busy ? $t("components.avatar.working") : src ? $t("components.avatar.change") : $t("components.avatar.addAPicture")}
          </button>
          {src && (
            <button type="button" disabled={busy} onClick={() => void remove()} className={buttonVariants({ variant: "ghost", size: "xs" })}>
              {$t("components.avatar.remove")}
            </button>
          )}
          {picker.input}
        </div>
        <p className="text-xs text-fg-subtle">{$t("components.avatar.pngJpegOrWebpUpTo")}</p>
        {error && <p className="text-xs text-red-600">{error}</p>}
      </div>
    </div>
  );
}
