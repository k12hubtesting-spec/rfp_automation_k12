"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { useAppDispatch } from "@/store/hooks";
import { clearUser } from "@/store/slices/userSlice";
import {
  LayoutDashboard,
  AlertTriangle,
  School,
  Ban,
  Activity,
  LogOut,
  FileSearch,
  User,
  ChevronUp,
  FilterX,
} from "lucide-react";

const NAV_ITEMS = [
  { href: "/", label: "Changes", icon: LayoutDashboard, adminOnly: false },
  { href: "/needs-review", label: "Needs Review", icon: AlertTriangle, adminOnly: false },
  { href: "/schools", label: "Schools", icon: School, adminOnly: false },
  { href: "/filtered", label: "Filtered Reports", icon: FilterX, adminOnly: false },
  { href: "/errors", label: "Attention", icon: Ban, adminOnly: false },
  { href: "/admin", label: "Workspace", icon: Activity, adminOnly: true },
];

export interface SidebarProps {
  role: "admin" | "member" | string;
  displayName: string;
  displayEmail: string;
  hasFullName: boolean;
  initials: string;
}

export function Sidebar({
  role,
  displayName,
  displayEmail,
  hasFullName,
  initials,
}: SidebarProps) {
  const pathname = usePathname();
  const dispatch = useAppDispatch();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onClickOutside);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onClickOutside);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  return (
    <aside className="app-sidebar md:w-64 shrink-0">
      <div className="app-sidebar-inner md:w-64 md:fixed md:top-0 md:left-0 md:h-screen md:max-h-screen z-30 bg-slate-900 text-slate-100 border-b md:border-b-0 md:border-r border-slate-800 flex flex-col justify-between">
        {/* Brand Header */}
        <div className="px-4 py-4 border-b border-slate-800/80 flex items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-400/30 flex items-center justify-center shrink-0">
              <FileSearch className="w-4 h-4 text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-sm tracking-tight text-white truncate">
                RFP Monitor
              </div>
              <div className="text-[11px] text-slate-400 capitalize truncate">
                {role} workspace
              </div>
            </div>
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 p-3 flex md:flex-col gap-1 overflow-x-auto md:overflow-y-auto">
          {NAV_ITEMS.filter((item) => !item.adminOnly || role === "admin").map((item) => {
            const Icon = item.icon;
            const active =
              item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-all ${
                  active
                    ? "bg-sky-600 text-white shadow-sm"
                    : "text-slate-300 hover:bg-slate-800/80 hover:text-white"
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? "text-white" : "text-slate-400"}`} />
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* Bottom User Profile & Upward Dropdown */}
        <div ref={menuRef} className="p-3 border-t border-slate-800/80 shrink-0 relative">
          {menuOpen && (
            <div className="absolute bottom-full left-3 right-3 mb-2 bg-slate-900 border border-slate-700/90 rounded-xl shadow-2xl overflow-hidden z-40">
              <Link
                href="/profile"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2.5 px-3.5 py-2.5 text-sm text-slate-100 hover:bg-slate-800 transition-colors"
              >
                <User className="w-4 h-4 text-sky-400" />
                Profile
              </Link>
              <button
                type="button"
                onClick={() => {
                  dispatch(clearUser());
                  void signOut({ callbackUrl: "/login" });
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-sm text-red-300 hover:bg-slate-800 transition-colors cursor-pointer border-t border-slate-800"
              >
                <LogOut className="w-4 h-4" />
                Logout
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            className="w-full flex items-center gap-2.5 p-2 rounded-xl bg-slate-900/70 hover:bg-slate-800/90 border border-slate-800/80 transition-colors cursor-pointer text-left"
          >
            <div className="w-8 h-8 rounded-full bg-sky-600 text-white text-xs font-bold flex items-center justify-center shrink-0 shadow-sm">
              {initials}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-slate-100 truncate">{displayName}</div>
              {hasFullName && displayEmail && (
                <div className="text-[11px] text-slate-400 truncate">{displayEmail}</div>
              )}
            </div>
            <ChevronUp
              className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
                menuOpen ? "" : "rotate-180"
              }`}
            />
          </button>
        </div>
      </div>
    </aside>
  );
}
