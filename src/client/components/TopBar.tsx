import { Link, useLocation } from "react-router";
import { Moon, Search, SlidersHorizontal, Sun } from "lucide-react";
import { useStore } from "../store";
import "./TopBar.css";

const PLACES = [
  { label: "Universe", to: "/graph" },
  { label: "Notes", to: "/notes" },
  { label: "Today", to: "/journal" },
];

export function TopBar() {
  const { pathname } = useLocation();
  const theme = useStore((s) => s.theme);
  const toggleTheme = useStore((s) => s.toggleTheme);
  const toggleCommandPalette = useStore((s) => s.toggleCommandPalette);

  // An open note belongs to the Notes place.
  const current = pathname.startsWith("/note/") ? "/notes" : pathname;

  // Mirrors how the store's toggleTheme resolves "auto".
  const dark =
    theme === "auto"
      ? window.matchMedia?.("(prefers-color-scheme: dark)").matches
      : theme === "dark";
  const nextTheme = dark ? "light" : "dark";

  return (
    <header className="top-bar" data-testid="top-bar">
      <nav className="top-bar-places" aria-label="Places">
        <span className="top-bar-wordmark">scrypt</span>
        {PLACES.map((place) => (
          <Link
            key={place.to}
            to={place.to}
            className="top-bar-place"
            aria-current={current === place.to ? "page" : undefined}
          >
            {place.label}
          </Link>
        ))}
      </nav>

      <button
        type="button"
        className="top-bar-search"
        onClick={toggleCommandPalette}
      >
        <Search size={14} strokeWidth={2} aria-hidden="true" />
        <span className="top-bar-search-label">Search</span>
        <span className="top-bar-search-hint">Ctrl K</span>
      </button>

      <Link
        to="/settings"
        className="top-bar-round"
        aria-label="Settings"
        title="Settings"
      >
        <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
      </Link>

      <button
        type="button"
        className="top-bar-round"
        aria-label={`Switch to ${nextTheme} theme`}
        title={`Switch to ${nextTheme} theme`}
        onClick={toggleTheme}
      >
        {dark ? (
          <Sun size={16} strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Moon size={16} strokeWidth={1.75} aria-hidden="true" />
        )}
      </button>
    </header>
  );
}
