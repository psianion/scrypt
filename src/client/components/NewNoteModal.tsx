import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { Modal } from "@/client/ui/Modal";
import { Input } from "@/client/ui/Input";
import { Button } from "@/client/ui/Button";
import { DOC_TYPES } from "../../server/vocab/doc-types";
import { useStore } from "../store";
import { deriveProjectDocType } from "./FolderTree.helpers";
import "./NewNoteModal.css";

interface NewNoteModalProps {
  open: boolean;
  onClose: () => void;
}

/**
 * NewNoteModal — wraps the create-note form in the Wave 1 `<Modal>` primitive.
 * Same prop contract as before (`open`, `onClose`) so callers don't need to
 * change. Inputs use the Wave 0 `<Input>` primitive; actions use `<Button>`.
 * Layout chrome lives in NewNoteModal.css using design tokens.
 */
export function NewNoteModal({ open, onClose }: NewNoteModalProps) {
  const [title, setTitle] = useState("");
  const [project, setProject] = useState("");
  // "other" is also what the server files a note under when no kind is sent.
  const [kind, setKind] = useState<string>("other");
  const [tagsInput, setTagsInput] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const notes = useStore((s) => s.notes);
  // The projects that already hold notes. The inbox is left out: it is where
  // a note goes when the field is empty.
  const projects = useMemo(() => {
    const names = notes.map((n) => n.project ?? deriveProjectDocType(n.path).project);
    return [...new Set(names)].filter((p): p is string => !!p && p !== "_inbox").sort();
  }, [notes]);

  const canSubmit = title.trim().length > 0;

  async function submit() {
    setError(null);
    const tags = tagsInput
      .split(/[,\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const frontmatter: Record<string, unknown> = {};
    if (project.trim()) frontmatter.project = project.trim();
    frontmatter.doc_type = kind;
    if (tags.length > 0) frontmatter.tags = tags;

    const res = await fetch("/api/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: title.trim(),
        content: content || `# ${title.trim()}\n`,
        frontmatter,
      }),
    });
    if (!res.ok) {
      setError(`${res.status}: ${await res.text()}`);
      return;
    }
    const { path } = (await res.json()) as { path: string };
    onClose();
    navigate(`/note/${path}`);
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New note"
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={submit}
            disabled={!canSubmit}
          >
            Create &amp; open
          </Button>
        </>
      }
    >
      <div className="new-note-form">
        <label className="new-note-field">
          <span className="new-note-label">Title</span>
          <Input
            aria-label="title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <div className="new-note-grid">
          <label className="new-note-field">
            <span className="new-note-label">Project</span>
            <Input
              aria-label="project"
              list="new-note-projects"
              value={project}
              onChange={(e) => setProject(e.target.value)}
            />
            <datalist id="new-note-projects">
              {projects.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </label>
          <label className="new-note-field">
            <span className="new-note-label">Kind</span>
            <select
              aria-label="kind"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              className="new-note-select"
            >
              {DOC_TYPES.map((dt) => (
                <option key={dt} value={dt}>
                  {dt}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="new-note-field">
          <span className="new-note-label">Tags (comma-separated)</span>
          <Input
            aria-label="tags"
            value={tagsInput}
            onChange={(e) => setTagsInput(e.target.value)}
            placeholder="type:research, project:longrest, landing-page"
          />
        </label>
        <label className="new-note-field">
          <span className="new-note-label">Content (markdown)</span>
          <textarea
            aria-label="content"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={6}
            className="new-note-textarea"
          />
        </label>
        {error ? (
          <div className="new-note-error" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
