import { test, expect } from "bun:test";
import { resolve } from "node:path";
import { resolveStaticDir, staticFilePath } from "../../src/server/static-dir";

const input = { env: undefined, repoDist: "/repo/dist", vaultDist: "/vault/dist" };

test("an explicit SCRYPT_STATIC_DIR always wins", () => {
  expect(resolveStaticDir({ ...input, env: "/app/dist" }, () => true)).toEqual({ dir: "/app/dist", source: "env" });
  expect(resolveStaticDir({ ...input, env: "/app/dist" }, () => false)).toEqual({ dir: "/app/dist", source: "env" });
});

test("a built repo dist is used when present, so a vault outside the repo gets the UI", () => {
  expect(resolveStaticDir(input, (p) => p === "/repo/dist")).toEqual({ dir: "/repo/dist", source: "repo" });
});

test("falls back to <vault>/dist when nothing is built", () => {
  expect(resolveStaticDir(input, () => false)).toEqual({ dir: "/vault/dist", source: "vault" });
  expect(resolveStaticDir({ ...input, env: "  " }, () => false).source).toBe("vault");
});

test("a static folder written with forward slashes still holds its files", () => {
  // On Windows this reads D:/.../dist, while resolved paths use backslashes.
  const dir = resolve("dist").replaceAll("\\", "/");
  expect(staticFilePath(dir, "/assets/app.js")).toBe(resolve("dist", "assets", "app.js"));
  expect(staticFilePath(dir, "/index.html")).toBe(resolve("dist", "index.html"));
});

test("a request path that leads out of the static folder names no file", () => {
  const dir = resolve("dist");
  expect(staticFilePath(dir, "/../.env")).toBeNull();
  expect(staticFilePath(dir, "/../dist-other/app.js")).toBeNull();
});
