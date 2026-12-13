import { useEffect, useState } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { MessageSquare, Trash2 } from "lucide-react";

import {
  deleteSession,
  getActiveSessionId,
  listSessions,
  OPEN_CHAT_EVENT,
  relativeTime,
  SESSIONS_EVENT,
  setActiveSessionId,
  type ChatSession,
} from "@/lib/chat-store";
import { cn } from "@/lib/utils";

export function ChatHistory({ onNavigate }: { onNavigate?: (() => void) | undefined }) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const navigate = useNavigate();
  const { location } = useRouterState();

  useEffect(() => {
    const sync = () => {
      setSessions(listSessions());
      setActive(getActiveSessionId());
    };
    sync();
    window.addEventListener(SESSIONS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(SESSIONS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const open = (id: string) => {
    setActiveSessionId(id);
    if (location.pathname === "/") {
      window.dispatchEvent(new CustomEvent(OPEN_CHAT_EVENT, { detail: id }));
    } else {
      void navigate({ to: "/" });
    }
    onNavigate?.();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="px-3 pb-2 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
        Recent chats
      </p>
      {sessions.length === 0 ? (
        <p className="px-3 text-xs text-muted-foreground">No saved chats yet.</p>
      ) : (
        <ul className="-mx-1 min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1">
          {sessions.map((s) => {
            const isActive = s.id === active && location.pathname === "/";
            return (
              <li key={s.id} className="group relative">
                <button
                  type="button"
                  onClick={() => open(s.id)}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-md px-2.5 py-1.5 pr-8 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                    isActive
                      ? "bg-accent text-accent-foreground"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                  )}
                >
                  <MessageSquare className="mt-0.5 size-3.5 shrink-0" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{s.title}</span>
                    <span className="block text-[11px] opacity-70">{relativeTime(s.updatedAt)}</span>
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Delete chat ${s.title}`}
                  onClick={() => deleteSession(s.id)}
                  className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
