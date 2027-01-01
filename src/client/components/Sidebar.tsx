import { useNavigate, useLocation } from "react-router";
import { useEffect, useMemo, useState } from "react";
import { ChevronsDownUp, Plus, RotateCw } from "lucide-react";
import { useStore } from "../store";
import { api } from "../api";
import { FolderTree } from "./FolderTree";
import { SyncBar } from "./SyncBar";
import { topLevelProjects } from "./FolderTree.helpers";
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
  // Project pill filter — when set, FolderTree narrows to that top-level
  // vault folder. Toggles off when the same chip is clicked again.
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  const [treeMenu, setTreeMenu] = useState<ContextMenuPosition | null>(null);
  // Bumped after "Collapse all" to force FolderTree to re-read localStorage.
  const [folderTreeKey, setFolderTreeKey] = useState(0);

  // Project chips source from the user's top-level vault folders. See
  // `topLevelProjects` for the rules (housekeeping folders excluded, both
  // ingest-v3 `projects/<p>/...` and legacy `<top>/...` layouts supported).
  const projects = useMemo(() => topLevelProjects(notes), [notes]);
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
    <nav data-testid="sidebar" className="sidebar">
      {onNewNote && (
        <div className="sidebar-section">
          <button
            type="button"
            className="sidebar-item sidebar-item--new"
            onClick={onNewNote}
          >
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="sidebar-item-label">New note</span>
          </button>
        </div>
      )}

      <div className="sidebar-section sidebar-section--projects">
        <div className="sidebar-projects-header">
          <span className="sidebar-label">Projects</span>
          <label className="sidebar-show-all">
            <input
              type="checkbox"
              checked={showAllTypes}
              onChange={(e) => setShowAllTypes(e.target.checked)}
            />
            <span>Show all types</span>
          </label>
        </div>

        {projects.length > 0 ? (
          <div
            className="sidebar-projects"
            data-testid="sidebar-projects"
            role="tablist"
            aria-label="Project filter"
          >
            {projects.map((p) => {
              const active = selectedProject === p;
              return (
                <button
                  key={p}
                  type="button"
                  className="sidebar-project-chip"
                  data-active={active ? "" : undefined}
                  data-testid={`sidebar-project-${p}`}
                  role="tab"
                  aria-selected={active}
                  onClick={() =>
                    setSelectedProject((cur) => (cur === p ? null : p))
                  }
                >
                  {p}
                </button>
              );
            })}
          </div>
        ) : null}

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
            thread={null}
            project={selectedProject}
            showAllTypes={showAllTypes}
            currentPath={location.pathname}
            onNoteClick={(p) => navigate(`/note/${p}`)}
          />
        </div>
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
          ]}
        />
      )}
    </nav>
  );
}
