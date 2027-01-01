import { lazy, Suspense, useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router";
import { TopBar } from "./components/TopBar";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { StatusBar } from "./components/StatusBar";
import { CommandPalette } from "./components/CommandPalette";
import { NewNoteModal } from "./components/NewNoteModal";
import { Editor } from "./views/Editor";
const GraphView = lazy(() =>
  import("./views/GraphView").then((m) => ({ default: m.GraphView })),
);
import { JournalView } from "./views/JournalView";
import { NotesList } from "./views/NotesList";
import { SearchView } from "./views/SearchView";
import { TasksList } from "./views/TasksList";
import { TagBrowser } from "./views/TagBrowser";
import { Settings } from "./views/Settings";
import { useStore } from "./store";
import { useApplyTheme } from "./theme";
import { connectWebSocket } from "./api";
import { ToastRegion } from "./ui/Toast";
import { useSyncStatus } from "./stores/syncStatus";

export function AppContent() {
  useApplyTheme();
  const commandPaletteOpen = useStore((s) => s.commandPaletteOpen);
  const toggleCommandPalette = useStore((s) => s.toggleCommandPalette);
  const [newNoteOpen, setNewNoteOpen] = useState(false);
  const { pathname } = useLocation();
  const inNotes = pathname === "/notes" || pathname.startsWith("/note/");

  useEffect(() => {
    const s = useSyncStatus.getState();
    void s.refreshLocal();
    void s.refreshHub();

    // Auto-refresh hub status on an interval so pull/clash counts and the
    // in-note clash banner don't go stale. Only fire when the tab is visible
    // to avoid background polling. (F10)
    const tick = () => {
      if (document.visibilityState === "visible") {
        void useSyncStatus.getState().refreshHub();
      }
    };
    const interval = setInterval(tick, 90_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        toggleCommandPalette();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "n") {
        e.preventDefault();
        setNewNoteOpen(true);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey) return;
      if (e.key !== "l" && e.key !== "L") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) {
        return;
      }
      e.preventDefault();
      useStore.getState().toggleTheme();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  useEffect(() => {
    // Single app-level WebSocket. connectWebSocket routes vault:embedding
    // frames into the embedding-progress store (driving ActivityStrip +
    // CodeMirror overlay + GraphView node pulses) and forwards all other
    // frames to the caller. Every note change is followed by a "reindexed"
    // frame, which is skipped so one change counts once.
    connectWebSocket((msg) => {
      if (msg.type !== "reindexed") useStore.getState().noteEvent(msg);
    });
  }, []);

  return (
    <>
      <div className="flex flex-col h-screen w-screen overflow-hidden">
        <TopBar />
        <div className="flex flex-1 min-h-0">
          {inNotes && <Sidebar onNewNote={() => setNewNoteOpen(true)} />}
          <div className="flex flex-col flex-1 min-w-0">
            <TabBar />
            <main className="flex flex-1 min-h-0">
              <div className="flex-1 min-w-0">
                <Routes>
                  <Route path="/" element={<Navigate to="/graph" replace />} />
                  <Route path="/note/*" element={<Editor />} />
                  <Route
                    path="/graph"
                    element={
                      <Suspense
                        fallback={
                          <div
                            data-testid="graph-view-loading"
                            className="flex h-full w-full items-center justify-center text-text-muted text-sm"
                          >
                            Loading graph…
                          </div>
                        }
                      >
                        <GraphView />
                      </Suspense>
                    }
                  />
                  <Route path="/journal" element={<JournalView />} />
                  <Route path="/notes" element={<NotesList />} />
                  <Route path="/search" element={<SearchView />} />
                  <Route path="/tasks" element={<TasksList />} />
                  <Route path="/tags" element={<TagBrowser />} />
                  <Route path="/settings" element={<Settings />} />
                </Routes>
              </div>
            </main>
            <StatusBar />
          </div>
        </div>
      </div>
      {commandPaletteOpen && <CommandPalette />}
      <NewNoteModal open={newNoteOpen} onClose={() => setNewNoteOpen(false)} />
      <ToastRegion />
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppContent />
    </BrowserRouter>
  );
}
