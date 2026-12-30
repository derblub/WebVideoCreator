import assert from "assert";
import AsyncLock from "async-lock";
import genericPool, { Pool as _Pool } from "generic-pool";
import VideoPreprocessor from "../preprocessor/video/VideoPreprocessor.js";
import _ from "lodash";

import Browser from "./Browser.js";
import Page from "./Page.js";
import globalConfig from "../lib/global-config.js";
import logger from "../lib/logger.js";
import poolReady from "../lib/pool-ready.js";
import { removeStaleBrowserProfiles } from "../lib/browser-profile.js";

/**
 * 资源池
 */
export default class ResourcePool {

    /**
     * @typedef {Object} PageOptions
     * @property {number} [width] - 页面视窗宽度
     * @property {number} [height] - 页面视窗高度
     * @property {string} [userAgent] - 用户UA
     * @property {number} [beginFrameTimeout=5000] - BeginFrame超时时间（毫秒）
     * @property {string} [frameFormat="jpeg"] - 帧图格式
     * @property {number} [frameQuality=80] - 帧图质量（0-100）
     */

    /**
     * @typedef {Object} BrowserOptions
     * @property {number} numPageMax - 页面资源最大数量
     * @property {number} numPageMin - 页面资源最小数量
     * @property {string} [executablePath] - 浏览器可执行文件路径
     * @property {boolean} [useGPU=true] - 是否使用GPU加速渲染
     * @property {boolean} [useAngle=true] - 3D渲染后端是否使用Angle，建议开启
     * @property {boolean} [disableDevShm=false] - 是否禁用共享内存，当/dev/shm较小时建议开启此选项
     * @property {string[]} [args] - 浏览器启动参数
     * @property {boolean} [debug=false] - 浏览器日志是否输出到控制台
     * @property {PageOptions} [pageOptions] - 页面选项
     */

    /**
     * @typedef {Object} VideoPreprocessorOptions
     * @property {number} [parallelDownloads=10] - 并行下载数量
     * @property {number} [parallelProcess=10] - 并行处理数量
     * @property {string} [videoEncoder="libx264"] - 视频编码器（必须为H264编码器）
     */

    /** @type {_Pool} - 浏览器资源池 */
    #browserPool;
    /** @type {VideoPreprocessor} - 视频预处理器 */
    #videoPreprocessor;
    /** @type {number} - 浏览器资源最大数量 */
    numBrowserMax;
    /** @type {number} - 浏览器资源最小数量 */
    numBrowserMin;
    /** @type {BrowserOptions} - 浏览器选项 */
    browserOptions = {};
    /** @type {VideoPreprocessorOptions} - 浏览器选项 */
    videoPreprocessorOptions = {};
    #warmupped = false;
    /** @type {AsyncLock} - 异步锁 (one per pool: a pool that waits for its Chrome must not hold up the others) */
    #asyncLock = new AsyncLock();
    /** @type {Set<Browser>} - Browsers whose pages are all in use; they stay on loan until a page is free again */
    #saturated = new Set();

    /**
     * 构造函数
     * 
     * @param {Object} options - 资源池选项
     * @param {number} [options.numBrowserMax=5] - 浏览器资源最大数量
     * @param {number} [options.numBrowserMin=1] - 浏览器资源最小数量
     * @param {BrowserOptions} [options.browserOptions={}] - 浏览器选项
     * @param {VideoPreprocessorOptions} [options.videoPreprocessorOptions={}] - 视频预处理器选项
     */
    constructor(options = {}) {
        assert(_.isObject(options), "ResourcePool options must provided");
        const { numBrowserMax, numBrowserMin, browserOptions, videoPreprocessorOptions } = options;
        assert(_.isUndefined(numBrowserMax) || _.isFinite(numBrowserMax), "ResourcePool options.numBrowserMax must be number");
        assert(_.isUndefined(numBrowserMin) || _.isFinite(numBrowserMin), "ResourcePool options.numBrowserMin must be number");
        assert(_.isUndefined(browserOptions) || _.isObject(browserOptions), "ResourcePool options.browserOptions must be object");
        assert(_.isUndefined(videoPreprocessorOptions) || _.isObject(videoPreprocessorOptions), "ResourcePool options.browserOptions must be object");
        this.numBrowserMax = _.defaultTo(numBrowserMax, _.defaultTo(globalConfig.numBrowserMax, 5));
        this.numBrowserMin = _.defaultTo(numBrowserMin, _.defaultTo(globalConfig.numBrowserMin, 1));
        this.browserOptions = _.defaultTo(browserOptions, {});
        this.videoPreprocessorOptions = _.defaultTo(videoPreprocessorOptions, {});
        this.#videoPreprocessor = new VideoPreprocessor(this.videoPreprocessorOptions);
        this.#createBrowserPool();
    }

    /**
     * 预热浏览器资源池
     */
    async warmup() {
        if(this.#warmupped) return;
        await this.#asyncLock.acquire("warmup", async () => {
            if(this.#warmupped) return;
            // Profiles that a crashed process left behind; nothing waits for it
            removeStaleBrowserProfiles().catch(err => logger.error("Browser profile cleanup error:", err));
            this.#browserPool.start();
            try {
                // Fails with the create error of the first browser instead of waiting forever (lib/pool-ready.js)
                await poolReady(this.#browserPool);
            }
            finally {
                // The pool is started either way: after a failed first browser the next acquire creates one on
                // demand (a waiting client gets a new create, and its failure rejects that client)
                this.#warmupped = true;
            }
        });
    }

    /**
     * 创建浏览器资源池
     */
    #createBrowserPool() {
        this.#browserPool = genericPool.createPool({
            create: this.#createBrowser.bind(this),
            destroy: async target => target.close(),
            // An idle browser whose Chrome is gone or no longer answers is replaced on the next acquire
            validate: target => target.isHealthy()
        }, {
            max: this.numBrowserMax,
            min: this.numBrowserMin,
            testOnBorrow: true,
            autostart: false,
            acquireTimeoutMillis: globalConfig.browserAcquireTimeout,
            // Browsers above the minimum close after browserIdleTimeout. Last in, first out: otherwise the renders
            // would take turns on all of them and none would ever be idle for long.
            fifo: false,
            softIdleTimeoutMillis: globalConfig.browserIdleTimeout,
            evictionRunIntervalMillis: globalConfig.browserIdleTimeout > 0 ? Math.min(globalConfig.browserIdleTimeout, 60000) : 0,
            // generic-pool's second limit ignores the minimum (default 30 s)
            idleTimeoutMillis: Infinity
        });
        this.#browserPool.on('factoryCreateError', (error) => {
            const client = this.#browserPool._waitingClientsQueue.dequeue();
            if(!client) return logger.error(error);
            client.reject(error);
        });
    }

    /**
     * 获取可用页面资源
     * 
     * @returns {Page}
     */
    async acquirePage() {
        // With one page per browser there is nothing to share, so nobody waits for the browser start of another render
        if (_.defaultTo(this.browserOptions.numPageMax, globalConfig.numPageMax) == 1)
            return await this.#acquirePage();
        // 使用异步锁解决重入
        return await this.#asyncLock.acquire("acquirePage", () => this.#acquirePage());
    }

    /**
     * Takes a page from a browser and gives the browser back, at once or as soon as one of its pages is free.
     * 
     * @returns {Page}
     */
    async #acquirePage() {
        // 获取可用的浏览器资源
        const browser = await this.acquireBrowser();
        let page;
        try {
            // 从浏览器获取可用的页面资源
            page = await browser.acquirePage();
        }
        finally {
            // 如果浏览器页面池未饱和则释放浏览器资源供下一次获取，否则等待未饱和时释放
            // Also after a failure: a browser that stayed on loan would be lost to the pool
            this.#saturated.add(browser);
            this.pageFreed(browser);
        }
        // 返回可用页面资源
        return page;
    }

    /**
     * Gives a browser back to the pool when it has a page to spare (again). Called by the browser whenever one of its
     * pages was released or closed.
     * 
     * @param {Browser} browser - 浏览器资源
     */
    pageFreed(browser) {
        if (!this.#saturated.has(browser) || (browser.isReady() && browser.isBusy()))
            return;
        this.#saturated.delete(browser);
        // A browser that is closing (or was killed) is taken out of the pool by its close()
        if (browser.isReady() && this.#browserPool.isBorrowedResource(browser))
            this.releaseBrowser(browser).catch(err => logger.error(`Browser ${browser.id} release error:`, err));
    }

    /**
     * 获取可用浏览器资源
     * 
     * @returns {Browser}
     */
    async acquireBrowser() {
        !this.#warmupped && await this.warmup();
        return await this.#browserPool.acquire();
    }

    /**
     * 创建浏览器资源
     * 
     * @returns {Browser} - 浏览器资源
     */
    async #createBrowser() {
        const browser = new Browser(this, this.browserOptions);
        await browser.init();
        return browser;
    }

    /**
     * 释放浏览器资源
     * 
     * @param {Browser} browser - 浏览器资源
     */
    async releaseBrowser(browser) {
        await this.#browserPool.release(browser);
    }

    /**
     * 销毁浏览器资源
     * 
     * @param {Browser} browser - 浏览器资源
     */
    async destoryBrowser(browser) {
        this.#saturated.delete(browser);
        // generic-pool only destroys borrowed resources; an idle browser that closed is evicted by
        // testOnBorrow (validate) on the next acquire
        if (this.#browserPool.isBorrowedResource(browser))
            await this.#browserPool.destroy(browser);
    }

    /**
     * 判断浏览器资源池是否饱和
     * 
     * @returns {boolean} 浏览器池是否饱和
     */
    isBusy() {
        return this.#browserPool.borrowed >= this.#browserPool.max;
    }

    /**
     * 获取视频预处理器
     */
    get videoPreprocessor() {
        return this.#videoPreprocessor;
    }

}