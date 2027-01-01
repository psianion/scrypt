import { useEffect, useState, type ReactNode } from "react";
import { api, type SettingsStatus } from "../api";
import { useStore } from "../store";
import "./Settings.css";

const THEMES = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "auto", label: "System" },
] as const;

function Row({
  label,
  children,
  action,
}: {
  label: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="settings-row">
      <span className="settings-label">{label}</span>
      <span className="settings-value">{children}</span>
      {action}
    </div>
  );
}

export function Settings() {
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  // undefined while loading, null when it could not be loaded.
  const [status, setStatus] = useState<SettingsStatus | null | undefined>(undefined);
  const [embedTest, setEmbedTest] = useState<{ ok: boolean; error?: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [embedNote, setEmbedNote] = useState<string | null>(null);
  const [backingUp, setBackingUp] = useState(false);
  const [backupNote, setBackupNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  function load(): Promise<void> {
    return api.settings
      .status()
      .then(setStatus)
      .catch(() => setStatus(null));
  }

  useEffect(() => {
    void load();
  }, []);

  async function testEmbedding() {
    setTesting(true);
    try {
      setEmbedTest(await api.settings.embedTest());
    } catch (err) {
      setEmbedTest({ ok: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  }

  async function embedMissing() {
    try {
      const { started } = await api.settings.embedMissing();
      setEmbedNote(
        started
          ? "Embedding started."
          : "Not started: embedding is already running or is turned off.",
      );
    } catch {
      setEmbedNote("Could not start embedding.");
    }
  }

  async function backUp() {
    setBackingUp(true);
    try {
      const { dir } = await api.settings.backup();
      setBackupNote(`Saved to ${dir}`);
      await load();
    } catch (err) {
      setBackupNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBackingUp(false);
    }
  }

  async function copyAddress(address: string) {
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      return; // no clipboard access here; the address stays on screen to select
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const mcpAddress = status ? `${window.location.origin}${status.mcp.path}` : "";

  return (
    <div data-testid="settings" className="settings">
      <div className="settings-page">
        <h1 className="settings-title">Settings</h1>

        <section className="settings-panel">
          <h2>Look</h2>
          <Row label="Theme">
            <div role="group" aria-label="Theme" className="settings-options">
              {THEMES.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  className="settings-option"
                  aria-pressed={theme === t.value}
                  onClick={() => setTheme(t.value)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </Row>
        </section>

        {status === undefined && <p className="settings-state">Loading settings.</p>}

        {status === null && (
          <div className="settings-state" role="alert">
            <span>Could not load settings.</span>
            <button
              type="button"
              className="settings-button"
              onClick={() => {
                setStatus(undefined);
                void load();
              }}
            >
              Try again
            </button>
          </div>
        )}

        {status && (
          <>
            <section className="settings-panel">
              <h2>Embeddings</h2>
              <Row label="Model">
                <span className="settings-mono">{status.embeddings.model}</span>
              </Row>
              <Row
                label="Server"
                action={
                  <button
                    type="button"
                    className="settings-button"
                    disabled={testing}
                    onClick={testEmbedding}
                  >
                    Test
                  </button>
                }
              >
                {status.embeddings.external ? (
                  <>
                    {embedTest && (embedTest.ok ? "Reachable at " : "Not reachable at ")}
                    <span className="settings-mono">
                      {status.embeddings.address ?? "SCRYPT_EMBED_URL"}
                    </span>
                  </>
                ) : (
                  <>
                    Built in
                    {embedTest && (embedTest.ok ? ". Working." : ". Not working.")}
                  </>
                )}
                {embedTest && !embedTest.ok && embedTest.error && (
                  <span className="settings-note">{embedTest.error}</span>
                )}
              </Row>
              <Row
                label="Coverage"
                action={
                  <button type="button" className="settings-button" onClick={embedMissing}>
                    Embed missing notes
                  </button>
                }
              >
                {`${status.embeddings.embedded} of ${status.embeddings.notes} notes embedded.`}
                {status.embeddings.waiting > 0 &&
                  ` ${status.embeddings.waiting} waiting to retry.`}
                {embedNote && <span className="settings-note">{embedNote}</span>}
              </Row>
            </section>

            <section className="settings-panel">
              <h2>Vault</h2>
              <Row label="Folder">
                <span className="settings-mono">{status.vault.path}</span>
              </Row>
              <Row
                label="Backup"
                action={
                  <button
                    type="button"
                    className="settings-button"
                    data-solid=""
                    disabled={backingUp}
                    onClick={backUp}
                  >
                    Back up now
                  </button>
                }
              >
                {status.backup.last
                  ? `Last backup ${new Date(status.backup.last).toLocaleString()}`
                  : "No backup has been made yet."}
                {backupNote && <span className="settings-note">{backupNote}</span>}
              </Row>
            </section>

            <section className="settings-panel">
              <h2>Sync</h2>
              <Row label="Hub">
                {status.sync.hub ? (
                  <>
                    Syncing with <span className="settings-mono">{status.sync.hub}</span>
                  </>
                ) : (
                  "No sync hub is set up. This machine keeps the only copy."
                )}
              </Row>
            </section>

            <section className="settings-panel">
              <h2>Connect over MCP</h2>
              <Row
                label="Address"
                action={
                  <button
                    type="button"
                    className="settings-button"
                    onClick={() => copyAddress(mcpAddress)}
                  >
                    {copied ? "Copied" : "Copy"}
                  </button>
                }
              >
                <span className="settings-mono">{mcpAddress}</span>
              </Row>
              <Row label="Tools">{status.mcp.tools} tools</Row>
              <p className="settings-row settings-hint">
                A token is needed only from other machines. It is set in the .env file.
              </p>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
