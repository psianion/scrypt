// tests/server/backup.test.ts
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { initSchema } from "../../src/server/db";
import {
  BackupDirError,
  backupDirFor,
  lastBackup,
  writeBackup,
} from "../../src/server/backup";

describe("backup", () => {
  let db: Database;
  let vault: string;
  let backups: string;

  beforeEach(() => {
    db = new Database(":memory:");
    initSchema(db);
    db.query(`INSERT INTO notes (path, title, content_hash) VALUES ('a.md', 'A', 'h')`).run();
    vault = mkdtempSync(join(tmpdir(), "scrypt-backup-"));
    backups = `${vault}-backups`;
    mkdirSync(join(vault, "projects", "garden"), { recursive: true });
    mkdirSync(join(vault, ".scrypt", "embed-cache"), { recursive: true });
    writeFileSync(join(vault, "a.md"), "# A\n");
    writeFileSync(join(vault, "projects", "garden", "beds.md"), "# Beds\n");
    writeFileSync(join(vault, ".scrypt", "embed-cache", "model.bin"), "weights");
    writeFileSync(join(vault, ".scrypt", "scrypt.db"), "the live database file");
  });

  afterEach(() => {
    db.close();
    for (const dir of [vault, backups]) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        /* the run root is removed after the suite */
      }
    }
  });

  test("the default folder sits next to the vault, and the setting overrides it", () => {
    expect(backupDirFor(vault, {})).toBe(join(dirname(vault), `${basename(vault)}-backups`));
    const elsewhere = join(dirname(vault), "elsewhere");
    expect(backupDirFor(vault, { SCRYPT_BACKUP_DIR: elsewhere })).toBe(elsewhere);
  });

  test("copies the notes into a folder named by the UTC time", async () => {
    const made = await writeBackup(db, vault, backups, new Date("2027-01-01T13:45:10.250Z"));
    expect(made.dir).toBe(join(backups, "2027-01-01T13-45-10Z"));
    expect(readFileSync(join(made.dir, "a.md"), "utf8")).toBe("# A\n");
    expect(readFileSync(join(made.dir, "projects", "garden", "beds.md"), "utf8")).toBe("# Beds\n");
    // Two notes and the database snapshot.
    expect(made.files).toBe(3);
  });

  test("leaves out .scrypt runtime files and snapshots the database instead", async () => {
    const made = await writeBackup(db, vault, backups);
    expect(existsSync(join(made.dir, ".scrypt", "embed-cache"))).toBe(false);
    const copy = new Database(join(made.dir, ".scrypt", "scrypt.db"), { readonly: true });
    try {
      expect(copy.query(`SELECT path FROM notes`).all()).toEqual([{ path: "a.md" }]);
    } finally {
      copy.close();
    }
  });

  test("lastBackup is the time of the newest backup folder", async () => {
    expect(lastBackup(backups)).toBe(null);
    await writeBackup(db, vault, backups, new Date("2027-01-01T13:45:10Z"));
    await writeBackup(db, vault, backups, new Date("2027-01-02T08:00:00Z"));
    mkdirSync(join(backups, "notes-by-hand"));
    expect(lastBackup(backups)).toBe("2027-01-02T08:00:00.000Z");
  });

  test("refuses a folder inside the vault", async () => {
    await expect(writeBackup(db, vault, join(vault, "backups"))).rejects.toBeInstanceOf(
      BackupDirError,
    );
    await expect(writeBackup(db, vault, vault)).rejects.toBeInstanceOf(BackupDirError);
    expect(existsSync(join(vault, "backups"))).toBe(false);
  });
});
