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

/** What to do when this process exits */
const enders = new Set();

function endAll() {
    for (const end of enders)
        end();
}

/**
 * Runs a synchronous function when this process exits.
 *
 * @param {Function} end - ends one Chrome
 * @returns {Function} - takes it back
 */
export function atExit(end) {
    if (enders.size == 0)
        process.on("exit", endAll);
    enders.add(end);
    return () => {
        enders.delete(end);
        if (enders.size == 0)
            process.off("exit", endAll);
    };
}

/**
 * Kills a Chrome when this process exits.
 *
 * puppeteer does so too, but its exit handler removes entries from the list it iterates over and so skips every second
 * browser. A Chrome left behind would run on without an owner.
 *
 * @param {import("child_process").ChildProcess} [proc] - Chrome's process
 */
export function killOnExit(proc) {
    if (!proc || hasExited(proc))
        return;
    proc.once("exit", atExit(() => killBrowserProcess(proc)));
}

function hasExited(proc) {
    return proc.exitCode !== null || proc.signalCode !== null;
}
