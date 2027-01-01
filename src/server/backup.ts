// src/server/backup.ts
//
// A backup is a folder named by the UTC time it was made, holding a copy of
// every file in the vault except `.scrypt`, plus a snapshot of the database
// at `.scrypt/scrypt.db`. The snapshot is made with VACUUM INTO, which reads
// one consistent state of the database while the server keeps writing to it.
import type { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { copyFile, mkdir, readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

const BACKUP_NAME = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z$/;

/** Thrown when a backup would be written into the vault it copies. */
export class BackupDirError extends Error {}

/** SCRYPT_BACKUP_DIR, or a folder next to the vault named `<vault folder name>-backups`. */
export function backupDirFor(
  vaultPath: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const vault = resolve(vaultPath);
  return env.SCRYPT_BACKUP_DIR
    ? resolve(env.SCRYPT_BACKUP_DIR)
    : join(dirname(vault), `${basename(vault)}-backups`);
}

/** Time of the newest backup in the folder, as an ISO string; null when it has none. */
export function lastBackup(backupDir: string): string | null {
  if (!existsSync(backupDir)) return null;
  // The names sort by time, so the last one is the newest.
  const newest = readdirSync(backupDir).filter((n) => BACKUP_NAME.test(n)).sort().pop();
  if (!newest) return null;
  return new Date(newest.replace(BACKUP_NAME, "$1T$2:$3:$4Z")).toISOString();
}

async function copyTree(from: string, to: string, skip?: string): Promise<number> {
  await mkdir(to, { recursive: true });
  let files = 0;
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.name === skip) continue;
    if (entry.isDirectory()) {
      files += await copyTree(join(from, entry.name), join(to, entry.name));
    } else if (entry.isFile()) {
      await copyFile(join(from, entry.name), join(to, entry.name));
      files += 1;
    }
  }
  return files;
}

/** Writes a backup and returns its folder and the number of files in it. */
export async function writeBackup(
  db: Database,
  vaultPath: string,
  backupDir: string,
  now: Date = new Date(),
): Promise<{ dir: string; files: number }> {
  const vault = resolve(vaultPath);
  const inVault = relative(vault, resolve(backupDir));
  if (inVault === "" || (!inVault.startsWith("..") && !isAbsolute(inVault))) {
    throw new BackupDirError(
      "The backup folder is inside the vault. Set SCRYPT_BACKUP_DIR to a folder outside it.",
    );
  }
  // 2027-01-01T13:45:10.000Z becomes 2027-01-01T13-45-10Z: no colons, which
  // Windows does not allow in a folder name.
  const name = `${now.toISOString().slice(0, 19).replaceAll(":", "-")}Z`;
  const dir = join(resolve(backupDir), name);
  const files = await copyTree(vault, dir, ".scrypt");
  await mkdir(join(dir, ".scrypt"), { recursive: true });
  db.run("VACUUM INTO ?", [join(dir, ".scrypt", "scrypt.db")]);
  return { dir, files: files + 1 };
}
