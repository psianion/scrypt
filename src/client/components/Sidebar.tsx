import { useNavigate, useLocation } from "react-router";
import { useEffect, useState } from "react";
import { ChevronsDownUp, ListTree, Plus, RotateCw } from "lucide-react";
import { useStore } from "../store";
import { api } from "../api";
import { FolderTree } from "./FolderTree";
import { SyncBar } from "./SyncBar";
import { ContextMenu, type ContextMenuPosition } from "../ui";
import "./Sidebar.css";

const FOLDER_TREE_EXPANDED_KEY = "scrypt.sidebar.expanded";

interface SidebarProps {
  onNewNote?: () => void;
}

export function Sidebar({ onNewNote }: SidebarProps = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const notes = useStore((s) => s.notes);
  const setNotes = useStore((s) => s.setNotes);
  const collapsed = useStore((s) => s.sidebarCollapsed);
  const [showAllTypes, setShowAllTypes] = useState(false);
  const [treeMenu, setTreeMenu] = useState<ContextMenuPosition | null>(null);
  // Bumped after "Collapse all" to force FolderTree to re-read localStorage.
  const [folderTreeKey, setFolderTreeKey] = useState(0);

  const vaultRevision = useStore((s) => s.vaultRevision);

  useEffect(() => {
    let cancelled = false;
    api.notes
      .list()
      .then((list) => {
        if (!cancelled) setNotes(list);
      })
      .catch(() => {
        /* sidebar survives API errors — leave notes empty */
      });
    return () => {
      cancelled = true;
    };
  }, [setNotes, vaultRevision]);

  function reload(): void {
    api.notes
      .list()
      .then(setNotes)
      .catch(() => {});
  }

  function collapseAllFolders(): void {
    try {
      localStorage.removeItem(FOLDER_TREE_EXPANDED_KEY);
    } catch {
      /* storage disabled — ignore */
    }
    setFolderTreeKey((k) => k + 1);
  }

  if (collapsed) {
    return (
      <nav
        data-testid="sidebar"
        className="sidebar sidebar--collapsed"
        aria-hidden="true"
      />
    );
  }

  return (
    <nav data-testid="sidebar" className="sidebar" aria-label="Notes in the vault">
      {onNewNote && (
        <button
          type="button"
          className="atlas-press atlas-row sidebar-item"
          onClick={onNewNote}
        >
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="atlas-row-name">New note</span>
        </button>
      )}

      <div
        className="sidebar-tree"
        data-testid="sidebar-tree"
        onContextMenu={(ev) => {
          ev.preventDefault();
          setTreeMenu({ x: ev.clientX, y: ev.clientY });
        }}
      >
        <FolderTree
          key={folderTreeKey}
          notes={notes}
          showAllTypes={showAllTypes}
          currentPath={location.pathname}
          onNoteClick={(p) => navigate(`/note/${p}`)}
        />
      </div>

      <SyncBar />

      {treeMenu && (
        <ContextMenu
          open
          position={treeMenu}
          aria-label="Project tree actions"
          onClose={() => setTreeMenu(null)}
          items={[
            {
              id: "refresh",
              label: "Refresh",
              icon: <RotateCw size={14} strokeWidth={1.75} aria-hidden="true" />,
              onSelect: () => {
                reload();
                setTreeMenu(null);
              },
            },
            {
              id: "collapse-all",
              label: "Collapse all",
              icon: (
                <ChevronsDownUp
                  size={14}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              ),
              onSelect: () => {
                collapseAllFolders();
                setTreeMenu(null);
              },
            },
            {
              id: "show-all-types",
              label: showAllTypes ? "Hide empty kinds" : "Show all kinds",
              icon: <ListTree size={14} strokeWidth={1.75} aria-hidden="true" />,
              onSelect: () => {
                setShowAllTypes((on) => !on);
                setTreeMenu(null);
              },
            },
          ]}
        />
      )}
    </nav>
  );
}
