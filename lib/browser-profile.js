import { createHash } from "crypto";
import os from "os";
import path from "path";
import fs from "fs-extra";
import uniqid from "uniqid";

/** Directory of the Chrome profiles, relative to the working directory */
export const PROFILE_ROOT = "tmp/browser";
/** This machine or container: a process id says nothing about a process on another one that shares the directory */
const HOST = createHash("sha256").update(os.hostname()).digest("hex").slice(0, 8);
/** Name of a profile directory: host and process that own it, and a unique part */
const PROFILE_NAME = /^profile-([0-9a-f]{8})-(\d+)-[a-z0-9]+$/;

/**
 * Creates the profile directory of one Chrome. Every Chrome has its own: several of them run at the same time, and
 * one that is killed must not leave a damaged or locked profile to the next.
 *
 * @returns {Promise<string>} - absolute path
 */
export async function createBrowserProfile() {
    const dir = path.resolve(PROFILE_ROOT, `profile-${HOST}-${process.pid}-${uniqid()}`);
    await fs.ensureDir(dir);
    return dir;
}

/**
 * Removes a profile directory. Chrome's helper processes may still write a last file while they exit, hence the retries.
 *
 * @param {string} dir - path from createBrowserProfile()
 */
export async function removeBrowserProfile(dir) {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/**
 * Removes the profiles of processes of this host that no longer run. Another process in the same working directory
 * (e.g. the previous release that still serves) keeps its profiles, however old they are. Other names and the profiles
 * of other hosts (containers that share the directory) are never touched.
 *
 * @returns {Promise<number>} - number of removed profiles
 */
export async function removeStaleBrowserProfiles() {
    const root = path.resolve(PROFILE_ROOT);
    const names = await fs.readdir(root).catch(err => {
        if (err.code == "ENOENT")
            return [];
        throw err;
    });
    let removed = 0;
    for (const name of names) {
        const [, host, pid] = PROFILE_NAME.exec(name) || [];
        if (host !== HOST)
            continue;
        const dir = path.join(root, name);
        const owner = Number(pid);
        // In a container the process id is often the same after a restart: then only the age tells the predecessor's
        // profiles from those of this process and its worker threads
        if (owner == process.pid ? !await isOlderThanProcess(dir) : isRunning(owner))
            continue;
        await removeBrowserProfile(dir);
        removed++;
    }
    return removed;
}

async function isOlderThanProcess(dir) {
    const stats = await fs.stat(dir).catch(() => null);
    return !!stats && stats.mtimeMs < Date.now() - process.uptime() * 1000;
}

function isRunning(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        // EPERM: it runs, but belongs to another user
        return err.code == "EPERM";
    }
}
