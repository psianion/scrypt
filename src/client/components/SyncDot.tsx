import "./SyncDot.css";
import { useSyncStatus, type DotState } from "../stores/syncStatus";

export function SyncDot({ state }: { state: DotState }) {
  // With no hub to push to, every note would count as not pushed.
  const hubConfigured = useSyncStatus((s) => s.hubConfigured);
  if (!hubConfigured || state === "in_sync") return <span className="sync-dot sync-dot--placeholder" aria-hidden="true" />;
  const label = state === "clash" ? "Clash" : "Not pushed";
  return <span className={`sync-dot sync-dot--${state}`} title={label} role="img" aria-label={label} />;
}
