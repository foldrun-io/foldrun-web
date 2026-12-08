"use client";

// The dashboard's hosted chrome — the balance pill, the low-balance
// banner, and support's view-as bar — is foldrun's hosted
// business (foldrun-admin). Without it there is nothing to show. The hosted
// build replaces this file with the real components (foldrun-admin
// overlay.sh).

export function BalancePill(_: { tenant: string; /** billing.credits_per_usd; null shows dollars (FOL-669). */ creditsPerUsd?: number | null; canTopUp?: boolean }) {
  return null;
}

export function LowBalanceBanner(_: { tenant: string }) {
  return null;
}

export function SupportBanner(_: { account: string; expiresAt: string; reason: string }) {
  return null;
}
