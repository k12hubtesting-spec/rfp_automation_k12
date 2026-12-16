"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { useAppDispatch } from "@/store/hooks";
import { clearUser } from "@/store/slices/userSlice";
import {
  Radio,
  ClipboardCheck,
  Globe,
  FilterX,
  FileWarning,
  Settings,
  LogOut,
  User,
  ChevronUp,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X,
} from "lucide-react";

const SIDEBAR_STORAGE_KEY = "rfp_sidebar_collapsed";

interface NavItem {
  href: string;
  label: string;
  section: "monitoring" | "operations";
  icon: typeof Radio;
  adminOnly: boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Live RFPs", section: "monitoring", icon: Radio, adminOnly: false },
  {
    href: "/review-queue",
    label: "Review Queue",
    section: "monitoring",
    icon: ClipboardCheck,
    adminOnly: false,
  },
  {
    href: "/portals",
    label: "Tracked Portals",
    section: "monitoring",
    icon: Globe,
    adminOnly: false,
  },
  {
    href: "/filtered-hidden",
    label: "Filtered & Hidden",
    section: "operations",
    icon: FilterX,
    adminOnly: false,
  },
  {
    href: "/crawl-errors",
    label: "Crawl Errors",
    section: "operations",
    icon: FileWarning,
    adminOnly: false,
  },
  {
    href: "/settings",
    label: "Settings & Jobs",
    section: "operations",
    icon: Settings,
    adminOnly: true,
  },
];

function BrandEmblem() {
  return (
    <div className="relative w-9 h-9 rounded-xl bg-gradient-to-br from-sky-400 via-blue-500 to-indigo-600 p-[1px] shadow-md shadow-sky-500/20 shrink-0">
      <div className="w-full h-full rounded-[11px] bg-slate-950/20 backdrop-blur-xs flex items-center justify-center">
        <svg
          viewBox="0 0 24 24"
          className="w-5 h-5 text-white drop-shadow-xs"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M6.5 3.75h7.25L18.25 8.25V18.5a1.75 1.75 0 0 1-1.75 1.75h-10A1.75 1.75 0 0 1 4.75 18.5v-13A1.75 1.75 0 0 1 6.5 3.75Z"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path
            d="M13.5 3.75v4.5h4.5"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M8.5 13.75l2.1 2.1 4.9-4.9"
            stroke="#bae6fd"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      <span
        className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-slate-950"
        title="Monitoring Active"
      />
    </div>
  );
}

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
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true") {
        setCollapsed(true);
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }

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

  const visibleItems = NAV_ITEMS.filter((item) => !item.adminOnly || role === "admin");
  const monitoringItems = visibleItems.filter((i) => i.section === "monitoring");
  const operationsItems = visibleItems.filter((i) => i.section === "operations");

  const isDesktopRail = collapsed && !mobileOpen;

  function renderNavGroup(title: string, items: readonly NavItem[]) {
    if (items.length === 0) return null;
    return (
      <div className="space-y-1">
        {!isDesktopRail ? (
          <div className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            {title}
          </div>
        ) : (
          <div className="mx-3 my-2 border-t border-slate-800/80" />
        )}
        {items.map((item) => {
          const Icon = item.icon;
          const active =
            item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              title={isDesktopRail ? item.label : undefined}
              className={`group relative flex items-center ${
                isDesktopRail ? "md:justify-center md:px-0 md:mx-auto md:w-11 md:h-11" : "gap-3 px-3 py-2.5"
              } rounded-xl text-[13px] font-medium whitespace-nowrap transition-all duration-150 ${
                active
                  ? "bg-gradient-to-r from-sky-500/20 via-blue-500/15 to-indigo-500/10 text-white border border-sky-400/30 shadow-xs shadow-sky-950/40"
                  : "text-slate-300/90 border border-transparent hover:bg-white/[0.06] hover:text-white"
              }`}
            >
              {active && !isDesktopRail && (
                <span className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-sky-400" />
              )}
              <Icon
                className={`w-[18px] h-[18px] shrink-0 transition-transform duration-150 ${
                  active
                    ? "text-sky-300"
                    : "text-slate-400 group-hover:text-slate-200 group-hover:scale-105"
                }`}
              />
              {!isDesktopRail && <span className="truncate">{item.label}</span>}
            </Link>
          );
        })}
      </div>
    );
  }

  return (
    <aside
      className="app-sidebar shrink-0"
      data-collapsed={collapsed ? "true" : "false"}
    >
      <div className="app-sidebar-inner border-b md:border-b-0 md:border-r border-slate-800/90 shadow-xl shadow-slate-950/20">
        {/* Brand Header & Collapse Control */}
        <div
          className={`px-3.5 py-3.5 border-b border-slate-800/80 flex items-center ${
            isDesktopRail ? "md:justify-center" : "justify-between"
          } gap-2 shrink-0`}
        >
          <Link
            href="/"
            title="Live RFPs"
            className={`flex items-center gap-3 min-w-0 ${isDesktopRail ? "md:justify-center" : ""}`}
          >
            <BrandEmblem />
            {!isDesktopRail && (
              <div className="min-w-0">
                <div className="font-semibold text-sm tracking-tight text-white truncate flex items-center gap-1.5">
                  RFP Monitor
                </div>
                <div className="text-[11px] text-slate-400 capitalize truncate">
                  {role} workspace
                </div>
              </div>
            )}
          </Link>

          {/* Desktop collapse toggle (expanded header) */}
          {!isDesktopRail && (
            <button
              type="button"
              onClick={toggleCollapsed}
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
              className="hidden md:inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] border border-transparent hover:border-slate-700/70 transition-colors cursor-pointer shrink-0"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}

          {/* Mobile menu toggle */}
          <button
            type="button"
            onClick={() => setMobileOpen((o) => !o)}
            aria-label={mobileOpen ? "Close navigation" : "Open navigation"}
            className="md:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.08] border border-slate-800 cursor-pointer"
          >
            {mobileOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>
        </div>

        {/* Desktop expand button when collapsed */}
        {collapsed && (
          <div className="hidden md:flex justify-center pt-2.5 pb-0.5">
            <button
              type="button"
              onClick={toggleCollapsed}
              title="Expand sidebar"
              aria-label="Expand sidebar"
              className="inline-flex items-center justify-center w-9 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] border border-slate-800/80 hover:border-slate-700 transition-colors cursor-pointer"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Navigation Links */}
        <nav
          className={`${
            mobileOpen ? "flex" : "hidden"
          } md:flex flex-1 p-3 flex-col gap-2 overflow-y-auto`}
        >
          {renderNavGroup("Monitoring", monitoringItems)}
          {renderNavGroup("Operations", operationsItems)}
        </nav>

        {/* Bottom User Profile & Upward Dropdown */}
        <div
          ref={menuRef}
          className={`${
            mobileOpen ? "block" : "hidden"
          } md:block p-3 border-t border-slate-800/80 shrink-0 relative`}
        >
          {menuOpen && (
            <div
              className={`absolute bottom-full mb-2 bg-slate-900/95 backdrop-blur-md border border-slate-700/80 rounded-xl shadow-2xl overflow-hidden z-40 ${
                collapsed ? "left-2 w-52" : "left-3 right-3"
              }`}
            >
              <div className="px-3.5 py-2.5 border-b border-slate-800 bg-slate-950/50">
                <div className="text-xs font-semibold text-white truncate">{displayName}</div>
                {displayEmail && (
                  <div className="text-[11px] text-slate-400 truncate">{displayEmail}</div>
                )}
              </div>
              <Link
                href="/profile"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2.5 px-3.5 py-2.5 text-sm text-slate-100 hover:bg-white/[0.07] transition-colors"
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
                className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-sm text-red-300 hover:bg-red-500/10 transition-colors cursor-pointer border-t border-slate-800"
              >
                <LogOut className="w-4 h-4" />
                Logout
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            title={isDesktopRail ? `${displayName} (${role})` : undefined}
            className={`w-full flex items-center ${
              isDesktopRail ? "md:justify-center md:p-1.5" : "gap-2.5 p-2"
            } rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-slate-800/90 hover:border-slate-700/80 transition-all cursor-pointer text-left`}
          >
            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-sky-500 to-indigo-600 text-white text-xs font-bold flex items-center justify-center shrink-0 shadow-sm ring-1 ring-white/15">
              {initials}
            </div>
            {!isDesktopRail && (
              <>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-slate-100 truncate">
                    {displayName}
                  </div>
                  {hasFullName && displayEmail && (
                    <div className="text-[11px] text-slate-400 truncate">{displayEmail}</div>
                  )}
                </div>
                <ChevronUp
                  className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
                    menuOpen ? "" : "rotate-180"
                  }`}
                />
              </>
            )}
          </button>
        </div>
      </div>
    </aside>
  );
}
