/**
 * Waits for a promise, but no longer than a limit.
 *
 * A Chrome that is alive but no longer answers (stopped, deadlocked) never settles the commands sent to it before
 * puppeteer's protocol timeout, which is minutes. Everything that must not wait that long goes through here.
 * The promise itself is not cancelled; a rejection after the limit is swallowed, so it is never unhandled.
 *
 * @template T
 * @param {Promise<T>} promise - work to wait for
 * @param {number} ms - limit in milliseconds; 0 or less waits without a limit
 * @param {string} message - message of the error at the limit
 * @returns {Promise<T>} - the outcome of `promise`, or a rejection with a WithinTimeoutError
 */
export default async function within(promise, ms, message) {
    if (!(ms > 0))
        return await promise;
    promise.catch(() => {});
    let timer;
    const limit = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new WithinTimeoutError(`${message} within ${ms} ms`)), ms);
    });
    try {
        return await Promise.race([promise, limit]);
    }
    finally {
        clearTimeout(timer);
    }
}

/** The limit of within() was reached */
export class WithinTimeoutError extends Error {
    name = "WithinTimeoutError";
}
