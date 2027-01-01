import { describe, test, expect, afterEach, beforeEach } from "bun:test";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { Settings } from "../../src/client/views/Settings";
import { useStore } from "../../src/client/store";
import type { SettingsStatus } from "../../src/client/api";

const STATUS: SettingsStatus = {
  vault: { path: "/home/me/vault", notes: 530 },
  embeddings: {
    model: "test-embedder",
    external: true,
    address: "127.0.0.1:8081",
    notes: 530,
    embedded: 528,
    waiting: 0,
  },
  backup: { dir: "/home/me/vault-backups", last: null },
  sync: { hub: null },
  mcp: { path: "/mcp", tools: 21 },
};

const ok = (body: unknown) => () => new Response(JSON.stringify(body));

// Answers are keyed by "METHOD url"; every request is recorded under that key.
function installFetch(answers: Record<string, () => Response>): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    calls.push(key);
    const answer = answers[key];
    return answer ? answer() : new Response("{}", { status: 404 });
  }) as typeof fetch;
  return calls;
}

beforeEach(() => {
  useStore.setState({ theme: "dark" });
});

afterEach(() => {
  cleanup();
  useStore.setState({ theme: "dark" });
  // setTheme persists its choice; keep it out of other test files.
  localStorage.removeItem("scrypt.theme");
});

describe("Settings", () => {
  test("shows the sections with what the server reports", async () => {
    installFetch({ "GET /api/settings/status": ok(STATUS) });
    render(<Settings />);
    expect(screen.getByRole("heading", { name: "Settings" })).toBeDefined();
    expect(await screen.findByText("Connect over MCP")).toBeDefined();
    for (const title of ["Look", "Embeddings", "Vault", "Sync"]) {
      expect(screen.getByRole("heading", { name: title })).toBeDefined();
    }
    expect(screen.getByText("test-embedder")).toBeDefined();
    expect(screen.getByText("/home/me/vault")).toBeDefined();
    expect(screen.getByText("No backup has been made yet.")).toBeDefined();
    expect(
      screen.getByText("No sync hub is set up. This machine keeps the only copy."),
    ).toBeDefined();
    expect(screen.getByText("21 tools")).toBeDefined();
    expect(
      screen.getByText("A token is needed only from other machines. It is set in the .env file."),
    ).toBeDefined();
  });

  test("names the hub when one is set up", async () => {
    installFetch({
      "GET /api/settings/status": ok({ ...STATUS, sync: { hub: "http://100.64.0.1:3777" } }),
    });
    render(<Settings />);
    expect(await screen.findByText(/^Syncing with/)).toBeDefined();
    expect(screen.getByText("http://100.64.0.1:3777")).toBeDefined();
  });

  test("the theme options change the store", async () => {
    installFetch({ "GET /api/settings/status": ok(STATUS) });
    render(<Settings />);
    const option = (name: string) => screen.getByRole("button", { name });
    expect(option("Dark").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(option("Light"));
    expect(useStore.getState().theme).toBe("light");
    expect(option("Light").getAttribute("aria-pressed")).toBe("true");
    expect(option("Dark").getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(option("System"));
    expect(useStore.getState().theme).toBe("auto");

    fireEvent.click(option("Dark"));
    expect(useStore.getState().theme).toBe("dark");
    await screen.findByText("Connect over MCP");
  });

  test("coverage says how many notes are embedded", async () => {
    installFetch({ "GET /api/settings/status": ok(STATUS) });
    render(<Settings />);
    expect(await screen.findByText("528 of 530 notes embedded.")).toBeDefined();
  });

  test("coverage adds the notes waiting to retry", async () => {
    installFetch({
      "GET /api/settings/status": ok({
        ...STATUS,
        embeddings: { ...STATUS.embeddings, waiting: 2 },
      }),
    });
    render(<Settings />);
    expect(
      await screen.findByText("528 of 530 notes embedded. 2 waiting to retry."),
    ).toBeDefined();
  });

  test("Embed missing notes starts the walk and says so", async () => {
    const calls = installFetch({
      "GET /api/settings/status": ok(STATUS),
      "POST /api/settings/embed-missing": ok({ started: true }),
    });
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "Embed missing notes" }));
    expect(await screen.findByText("Embedding started.")).toBeDefined();
    expect(calls).toContain("POST /api/settings/embed-missing");
  });

  test("Back up now calls the endpoint, shows the folder and reloads the status", async () => {
    let made = false;
    const calls = installFetch({
      "GET /api/settings/status": () =>
        ok({
          ...STATUS,
          backup: { ...STATUS.backup, last: made ? "2027-01-01T13:45:10.000Z" : null },
        })(),
      "POST /api/backup": () => {
        made = true;
        return ok({ dir: "/home/me/vault-backups/2027-01-01T13-45-10Z", files: 531 })();
      },
    });
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "Back up now" }));
    expect(
      await screen.findByText("Saved to /home/me/vault-backups/2027-01-01T13-45-10Z"),
    ).toBeDefined();
    expect(await screen.findByText(/^Last backup /)).toBeDefined();
    expect(calls.filter((c) => c === "POST /api/backup").length).toBe(1);
    expect(calls.filter((c) => c === "GET /api/settings/status").length).toBe(2);
  });

  test("Back up now shows why a backup was refused", async () => {
    installFetch({
      "GET /api/settings/status": ok(STATUS),
      "POST /api/backup": () =>
        new Response(JSON.stringify({ error: "The backup folder is inside the vault." }), {
          status: 400,
        }),
    });
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "Back up now" }));
    expect(await screen.findByText("The backup folder is inside the vault.")).toBeDefined();
    expect(screen.getByText("No backup has been made yet.")).toBeDefined();
  });

  test("Test shows the embedding server as reachable", async () => {
    const calls = installFetch({
      "GET /api/settings/status": ok(STATUS),
      "POST /api/settings/embed-test": ok({ ok: true, dims: 1024 }),
    });
    render(<Settings />);
    expect(await screen.findByText("127.0.0.1:8081")).toBeDefined();
    expect(screen.queryByText(/eachable at/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText(/^Reachable at/)).toBeDefined();
    expect(calls).toContain("POST /api/settings/embed-test");
  });

  test("Test shows the embedding server as not reachable", async () => {
    installFetch({
      "GET /api/settings/status": ok(STATUS),
      "POST /api/settings/embed-test": ok({ ok: false, error: "connection refused" }),
    });
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "Test" }));
    expect(await screen.findByText(/^Not reachable at/)).toBeDefined();
    expect(screen.getByText("connection refused")).toBeDefined();
  });

  test("the built-in engine is named as such", async () => {
    installFetch({
      "GET /api/settings/status": ok({
        ...STATUS,
        embeddings: { ...STATUS.embeddings, external: false, address: null },
      }),
    });
    render(<Settings />);
    expect(await screen.findByText("Built in")).toBeDefined();
  });

  test("Copy writes the MCP address to the clipboard", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });
    installFetch({ "GET /api/settings/status": ok(STATUS) });
    render(<Settings />);
    const address = `${window.location.origin}/mcp`;
    expect(await screen.findByText(address)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeDefined();
    expect(written).toEqual([address]);
  });

  test("a status that cannot be loaded offers to try again", async () => {
    let fail = true;
    installFetch({
      "GET /api/settings/status": () =>
        fail ? new Response("{}", { status: 500 }) : ok(STATUS)(),
    });
    render(<Settings />);
    expect(await screen.findByText("Could not load settings.")).toBeDefined();
    // The theme does not come from the server, so it stays usable.
    expect(screen.getByRole("button", { name: "Light" })).toBeDefined();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText("Could not load settings.")).toBeNull());
    expect(await screen.findByText("Connect over MCP")).toBeDefined();
  });
});
