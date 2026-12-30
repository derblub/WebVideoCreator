/**
 * Ends a Chrome process and everything it started.
 *
 * puppeteer starts Chrome as leader of a process group of its own, so the whole group is killed; where there is no
 * such group only the process is. SIGKILL also ends a stopped process.
 *
 * @param {import("child_process").ChildProcess} [proc] - Chrome's process
 * @returns {boolean} - whether a signal was sent
 */
export function killBrowserProcess(proc) {
    const pid = proc?.pid;
    // Never signal group 0 or 1, and never the pid of a process that is gone (it may be in use again)
    if (!Number.isInteger(pid) || pid <= 1 || hasExited(proc))
        return false;
    try {
        process.kill(-pid, "SIGKILL");
        return true;
    }
    catch {
        return proc.kill("SIGKILL");
    }
}

/**
 * Waits until a process has exited.
 *
 * @param {import("child_process").ChildProcess} [proc] - Chrome's process
 * @param {number} ms - longest wait in milliseconds
 * @returns {Promise<boolean>} - whether it has exited
 */
export function browserProcessExit(proc, ms) {
    if (!proc || hasExited(proc))
        return Promise.resolve(true);
    return new Promise(resolve => {
        const onExit = () => {
            clearTimeout(timer);
            resolve(true);
        };
        const timer = setTimeout(() => {
            proc.off("exit", onExit);
            resolve(false);
        }, ms);
        proc.once("exit", onExit);
    });
}

function hasExited(proc) {
    return proc.exitCode !== null || proc.signalCode !== null;
}
