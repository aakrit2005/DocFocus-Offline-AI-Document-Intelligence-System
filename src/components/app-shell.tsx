import { useState, type ReactNode } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { FileStack, MessageSquarePlus, Menu, Settings } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { SettingsDialog } from "@/components/settings-dialog";
import { ChatHistory } from "@/components/chat-history";
import { setActiveSessionId } from "@/lib/chat-store";
import { useBackendHealth } from "@/hooks/use-backend-health";
import { cn } from "@/lib/utils";

export function StatusDot({ state }: { state: "online" | "offline" | "unknown" }) {
  return (
    <span className="relative flex size-2 items-center justify-center">
      <span
        className={cn(
          "size-2 rounded-full",
          state === "online" && "bg-success",
          state === "offline" && "bg-destructive",
          state === "unknown" && "bg-muted-foreground/50",
        )}
      />
    </span>
  );
}

function SidebarContent({
  onNavigate,
  onOpenSettings,
}: {
  onNavigate?: () => void;
  onOpenSettings: () => void;
}) {
  const { location } = useRouterState();
  const health = useBackendHealth();
  const state = health.isPending ? "unknown" : health.data ? "online" : "offline";

  const navItem = (to: string, label: string, icon: ReactNode) => {
    const active = location.pathname === to;
    return (
      <Link
        to={to}
        onClick={onNavigate}
        className={cn(
          "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          active
            ? "bg-accent text-accent-foreground"
            : "text-muted-foreground hover:bg-secondary hover:text-foreground",
        )}
      >
        {icon}
        {label}
      </Link>
    );
  };

  return (
    <div className="flex h-full flex-col gap-5 p-4">
      {/* DOCFOCUS wordmark logo */}
      <div className="flex items-center px-1 pt-1 h-9">
        <img
          src="/docfocus-logo.png"
          alt="DOCFOCUS"
          className="h-7 w-auto max-w-[190px] object-contain dark:invert"
        />
      </div>

      <nav className="flex flex-col gap-1">
        {/* Flat single-color button with 6-8px radius, no gradient */}
        <Link
          to="/"
          onClick={() => {
            setActiveSessionId(null);
            window.dispatchEvent(new Event("odi:new-chat"));
            onNavigate?.();
          }}
          className="flex items-center gap-2.5 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <MessageSquarePlus className="size-4" />
          New chat
        </Link>
        {navItem("/documents", "Documents", <FileStack className="size-4" />)}
        <button
          type="button"
          onClick={() => {
            onOpenSettings();
            onNavigate?.();
          }}
          className="flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Settings className="size-4" />
          Settings
        </button>
      </nav>

      <ChatHistory onNavigate={onNavigate} />

      {/* Single quiet status line in sidebar footer */}
      <div className="mt-auto border-t border-border pt-3 px-1 flex items-center gap-2 text-xs text-muted-foreground">
        <StatusDot state={state} />
        <span>
          {state === "online"
            ? "Connected"
            : state === "offline"
              ? "Disconnected"
              : "Connecting…"}
        </span>
      </div>
    </div>
  );
}

export function AppShell({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const health = useBackendHealth();
  const state = health.isPending ? "unknown" : health.data ? "online" : "offline";

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      <aside className="hidden w-64 shrink-0 border-r bg-card/60 md:block">
        <SidebarContent onOpenSettings={() => setSettingsOpen(true)} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Header without duplicate "Connected" badge */}
        <header className="flex h-12 shrink-0 items-center gap-3 border-b bg-card/70 px-4">
          <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open menu">
                <Menu className="size-5" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-72 p-0">
              <SheetTitle className="sr-only">Navigation</SheetTitle>
              <SidebarContent
                onNavigate={() => setDrawerOpen(false)}
                onOpenSettings={() => setSettingsOpen(true)}
              />
            </SheetContent>
          </Sheet>

          <h1 className="truncate text-sm font-semibold">{title}</h1>
        </header>

        {state === "offline" && (
          <div className="border-b border-destructive/20 bg-destructive/5 px-4 py-2 text-xs text-destructive">
            Backend not reachable. Please make sure the API is running.
          </div>
        )}

        <main className="min-h-0 flex-1 overflow-hidden">{children}</main>
      </div>

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </div>
  );
}
