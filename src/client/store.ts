// src/client/store.ts
import { create } from "zustand";
import type { NoteMeta, Note, SearchResult, Task, WsMessage } from "../shared/types";

interface Tab {
  path: string;
  title: string;
}

interface AppState {
  // Sidebar
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;

  // Theme
  theme: "dark" | "light" | "auto";
  setTheme: (t: "dark" | "light" | "auto") => void;
  toggleTheme: () => void;

  // Notes list
  notes: NoteMeta[];
  setNotes: (notes: NoteMeta[]) => void;

  // Tabs
  tabs: Tab[];
  activeTab: string | null;
  openTab: (path: string, title: string) => void;
  closeTab: (path: string) => void;
  setActiveTab: (path: string) => void;

  // Current note
  currentNote: Note | null;
  setCurrentNote: (note: Note | null) => void;

  // Search
  searchResults: SearchResult[];
  setSearchResults: (results: SearchResult[]) => void;

  // Command palette
  commandPaletteOpen: boolean;
  toggleCommandPalette: () => void;

  // Tasks
  tasks: Task[];
  setTasks: (tasks: Task[]) => void;

  // Tags
  tags: { tag: string; count: number }[];
  setTags: (tags: { tag: string; count: number }[]) => void;

  // Vault changes pushed by the server. `vaultRevision` goes up by one per
  // changed note, so a view can list it as an effect dependency to refetch.
  vaultRevision: number;
  lastNoteEvent: WsMessage | null;
  noteEvent: (msg: WsMessage) => void;
}

export const useStore = create<AppState>((set) => ({
  sidebarCollapsed: false,
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

  theme: (typeof localStorage !== "undefined" &&
    (localStorage.getItem("scrypt.theme") as "dark" | "light" | "auto" | null)) || "dark",
  setTheme: (theme) => {
    if (typeof localStorage !== "undefined") localStorage.setItem("scrypt.theme", theme);
    set({ theme });
  },
  toggleTheme: () =>
    set((s) => {
      let next: "dark" | "light";
      if (s.theme === "auto") {
        const sysDark = typeof window !== "undefined" &&
          window.matchMedia?.("(prefers-color-scheme: dark)").matches;
        next = sysDark ? "light" : "dark";
      } else {
        next = s.theme === "dark" ? "light" : "dark";
      }
      if (typeof localStorage !== "undefined") localStorage.setItem("scrypt.theme", next);
      return { theme: next };
    }),

  notes: [],
  setNotes: (notes) => set({ notes }),

  tabs: [],
  activeTab: null,
  openTab: (path, title) =>
    set((s) => {
      const exists = s.tabs.find((t) => t.path === path);
      if (exists) return { activeTab: path };
      return { tabs: [...s.tabs, { path, title }], activeTab: path };
    }),
  closeTab: (path) =>
    set((s) => {
      const tabs = s.tabs.filter((t) => t.path !== path);
      const activeTab =
        s.activeTab === path
          ? tabs[tabs.length - 1]?.path || null
          : s.activeTab;
      return { tabs, activeTab };
    }),
  setActiveTab: (path) => set({ activeTab: path }),

  currentNote: null,
  setCurrentNote: (note) => set({ currentNote: note }),

  searchResults: [],
  setSearchResults: (results) => set({ searchResults: results }),

  commandPaletteOpen: false,
  toggleCommandPalette: () =>
    set((s) => ({ commandPaletteOpen: !s.commandPaletteOpen })),


  tasks: [],
  setTasks: (tasks) => set({ tasks }),

  vaultRevision: 0,
  lastNoteEvent: null,
  noteEvent: (msg) =>
    set((s) => ({ vaultRevision: s.vaultRevision + 1, lastNoteEvent: msg })),

  tags: [],
  setTags: (tags) => set({ tags }),
}));
