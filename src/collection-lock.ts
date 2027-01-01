import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { GuardError } from "./types.js";

const host = encodeURIComponent(hostname());

function abandoned(name: string): boolean {
  const match = /^(\d+)-[0-9a-f-]{36}@(.+)$/.exec(name);
  if (!match || match[2] !== host) return false;
  try {
    // Signal zero only checks whether the owner is still running.
    process.kill(Number(match[1]), 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

// Register before checking for other writers. Two concurrent starts may
// contend, but neither can miss an owner that is already writing this file.
export function claimCollectionFile(file: string) {
  const directory = path.join(path.dirname(file), `.${path.basename(file)}.backlink-guard.lock`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(directory).isDirectory()) throw new GuardError(`Invalid collection lock for ${file}`);
  const owner = `${process.pid}-${randomUUID()}@${host}`;
  // The private marker can also hold an uncheckpointed snapshot. Renaming
  // it publishes the finished file in one step on the same filesystem.
  const marker = path.join(directory, owner);
  fs.writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
  const release = () => {
    fs.rmSync(marker, { force: true });
    try {
      fs.rmdirSync(directory);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOTEMPTY" && code !== "EEXIST" && code !== "ENOENT") throw error;
    }
  };
  try {
    for (const other of fs.readdirSync(directory)) {
      if (other === owner) continue;
      if (!abandoned(other)) throw new GuardError(`Collection file is already in use: ${file}`);
      // Only remove the dead process's unique marker, never a newer writer's.
      fs.unlinkSync(path.join(directory, other));
    }
    return { stagingFile: marker, release };
  } catch (error) {
    release();
    throw error;
  }
}
