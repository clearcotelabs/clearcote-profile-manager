// Where a team's files live. The folder the team already shares (Dropbox, OneDrive, Google Drive, Syncthing, a
// network drive) is the first kind; anything that can list, read, create and delete files can be another.
//
// Paths are relative, with "/". A missing file or folder is null or [], never an error; an error means the
// place itself cannot be used right now.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export interface Space {
  /** Names in a folder, files and folders alike; [] when it does not exist. */
  list(dir: string): Promise<string[]>;
  read(file: string): Promise<Buffer | null>;
  /** Write a new file. False when there is one already: nothing here is ever overwritten. */
  create(file: string, data: Buffer): Promise<boolean>;
  /** A file, or a folder with everything in it. */
  remove(file: string): Promise<void>;
  /** Call back when something may have changed; returns the stop function. A hint only, polling decides. */
  watch(cb: () => void): () => void;
}

/** More than any file of ours is, login archives included (logins.ts). */
const MAX_FILE = 280 * 1024 * 1024;
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException)?.code ?? "";
const GONE = new Set(["ENOENT", "ENOTDIR"]);
const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);

export function folderSpace(root: string): Space {
  const at = (p: string) => path.join(root, ...p.split("/"));
  return {
    async list(dir) {
      try {
        return await fs.promises.readdir(at(dir));
      } catch (e) {
        if (GONE.has(codeOf(e))) return [];
        throw e;
      }
    },
    async read(file) {
      try {
        const st = await fs.promises.stat(at(file));
        if (!st.isFile() || st.size > MAX_FILE) return null;
        return await fs.promises.readFile(at(file));
      } catch (e) {
        if (GONE.has(codeOf(e))) return null;
        throw e;
      }
    },
    async create(file, data) {
      const dest = at(file);
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      if (fs.existsSync(dest)) return false;
      // Whole or not at all: a reader (or the sync tool) never sees half a file under its real name.
      const tmp = `${dest}.${crypto.randomBytes(4).toString("hex")}.part`;
      await fs.promises.writeFile(tmp, data);
      for (let i = 0; ; i++) {
        try {
          await fs.promises.rename(tmp, dest);
          return true;
        } catch (e) {
          // A sync tool or an antivirus has the new file open for a moment (Windows).
          if (BUSY.has(codeOf(e)) && i < 10) {
            await new Promise((r) => setTimeout(r, 50 * (i + 1)));
            continue;
          }
          await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
          throw e;
        }
      }
    },
    async remove(file) {
      await fs.promises.rm(at(file), { force: true, recursive: true, maxRetries: 3 });
    },
    watch(cb) {
      try {
        const w = fs.watch(root, { recursive: true }, () => cb());
        w.on("error", () => w.close()); // the drive went away: the poll carries on
        return () => w.close();
      } catch {
        return () => undefined; // network drives and some systems deliver no events
      }
    },
  };
}
