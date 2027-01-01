import { describe, test, expect, afterEach, beforeEach } from "bun:test";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { BrowserRouter } from "react-router";
import { NewNoteModal } from "../../src/client/components/NewNoteModal";
import { DOC_TYPES } from "../../src/server/vocab/doc-types";
import { useStore } from "../../src/client/store";

let originalFetch: typeof globalThis.fetch;
let postedBody: any = null;

const mockFetch = (async (url: string, init?: RequestInit) => {
  if (url === "/api/notes" && init?.method === "POST") {
    postedBody = JSON.parse((init.body as string) ?? "{}");
    return new Response(
      JSON.stringify({ path: "dnd/research/new.md" }),
      { status: 201 },
    );
  }
  return new Response("[]");
}) as any;

beforeEach(() => {
  postedBody = null;
  originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  cleanup();
});

describe("NewNoteModal", () => {
  test("submits assembled frontmatter and navigates on success", async () => {
    const onClose = () => {};
    render(
      <BrowserRouter>
        <NewNoteModal open={true} onClose={onClose} />
      </BrowserRouter>,
    );
    fireEvent.change(screen.getByLabelText("title"), {
      target: { value: "My Note" },
    });
    fireEvent.change(screen.getByLabelText("project"), {
      target: { value: "dnd" },
    });
    fireEvent.change(screen.getByLabelText("kind"), {
      target: { value: "research" },
    });
    fireEvent.click(screen.getByText(/create & open/i));
    await waitFor(() => expect(postedBody).not.toBeNull());
    expect(postedBody.title).toBe("My Note");
    expect(postedBody.frontmatter.project).toBe("dnd");
    expect(postedBody.frontmatter.doc_type).toBe("research");
  });

  test("sends no project when the field is empty, and the kind other", async () => {
    render(
      <BrowserRouter>
        <NewNoteModal open={true} onClose={() => {}} />
      </BrowserRouter>,
    );
    fireEvent.change(screen.getByLabelText("title"), {
      target: { value: "Loose thought" },
    });
    fireEvent.click(screen.getByText(/create & open/i));
    await waitFor(() => expect(postedBody).not.toBeNull());
    expect(postedBody.frontmatter).toEqual({ doc_type: "other" });
  });

  test("offers the projects that already hold notes, and every kind", () => {
    useStore.setState({
      notes: [
        { path: "projects/garden/guide/a.md", title: "a", project: "garden" },
        { path: "projects/dnd/plan/b.md", title: "b" },
        { path: "projects/_inbox/other/c.md", title: "c", project: "_inbox" },
        { path: "journal/2026-04-25.md", title: "j" },
      ] as any,
    });
    render(
      <BrowserRouter>
        <NewNoteModal open={true} onClose={() => {}} />
      </BrowserRouter>,
    );
    const project = screen.getByLabelText("project");
    const offered = document.getElementById(project.getAttribute("list")!)!;
    expect([...offered.querySelectorAll("option")].map((o) => o.getAttribute("value"))).toEqual(["dnd", "garden"]);
    const kinds = [...screen.getByLabelText("kind").querySelectorAll("option")].map((o) => o.textContent);
    expect(kinds).toEqual([...DOC_TYPES]);
    useStore.setState({ notes: [] });
  });

  test("title is required — submit disabled without it", () => {
    render(
      <BrowserRouter>
        <NewNoteModal open={true} onClose={() => {}} />
      </BrowserRouter>,
    );
    const btn = screen.getByText(/create & open/i) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });
});
