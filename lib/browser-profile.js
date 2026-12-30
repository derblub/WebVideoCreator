import path from "path";
import fs from "fs-extra";
import uniqid from "uniqid";

/** Directory of the Chrome profiles, relative to the working directory */
export const PROFILE_ROOT = "tmp/browser";
/** Name of a profile directory: the process that owns it and a unique part */
const PROFILE_NAME = /^profile-(\d+)-[a-z0-9]+$/;

/**
 * Creates the profile directory of one Chrome. Every Chrome has its own: several of them run at the same time, and
 * one that is killed must not leave a damaged or locked profile to the next.
 *
 * @returns {Promise<string>} - absolute path
 */
export async function createBrowserProfile() {
    const dir = path.resolve(PROFILE_ROOT, `profile-${process.pid}-${uniqid()}`);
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
 * Removes the profiles of processes that no longer run. Another process in the same working directory (e.g. the
 * previous release that still serves) keeps its profiles, however old they are; other names are never touched.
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
        const owner = Number(PROFILE_NAME.exec(name)?.[1]);
        if (!(owner > 1) || isRunning(owner))
            continue;
        await removeBrowserProfile(path.join(root, name));
        removed++;
    }
    return removed;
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
