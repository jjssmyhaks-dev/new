"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Building2, CreditCard, ShieldCheck, UserPlus } from "lucide-react";

interface TopNavProps {
  businessName?: string;
  planName?: string;
  isAdmin?: boolean;
  onOpenSignup?: () => void;
}

export function TopNav({
  businessName = "Kalinga Builders",
  planName = "Free",
  isAdmin = true,
  onOpenSignup,
}: TopNavProps) {
  const pathname = usePathname();

  return (
    <header className="topbar">
      <div style={{ display: "flex", alignItems: "center", gap: 22 }}>
        <Link href="/" className="brand">
          <span className="brand-mark">KP</span>
          <span>KalingaPlan</span>
          <span className="badge badge-neutral" style={{ fontSize: 11 }}>
            Odisha MVP
          </span>
        </Link>

        <nav className="nav-links">
          <Link
            href="/"
            className={`nav-link ${pathname === "/" ? "active" : ""}`}
          >
            <Building2 size={14} style={{ display: "inline", marginRight: 5 }} />
            Studio
          </Link>
          <Link
            href="/billing"
            className={`nav-link ${pathname === "/billing" ? "active" : ""}`}
          >
            <CreditCard size={14} style={{ display: "inline", marginRight: 5 }} />
            Plans & Billing
          </Link>
          {isAdmin && (
            <Link
              href="/admin"
              className={`nav-link ${pathname === "/admin" ? "active" : ""}`}
            >
              <ShieldCheck size={14} style={{ display: "inline", marginRight: 5 }} />
              Admin
            </Link>
          )}
        </nav>
      </div>

      <div className="topbar-right">
        <span style={{ fontSize: 13, color: "var(--text-secondary)", fontWeight: 500 }}>
          {businessName}
        </span>
        <Link href="/billing" className="badge badge-accent">
          {planName} Plan
        </Link>
        {onOpenSignup && (
          <button
            id="btn-open-signup"
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onOpenSignup}
          >
            <UserPlus size={14} />
            New Account
          </button>
        )}
      </div>
    </header>
  );
}
