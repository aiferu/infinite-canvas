const { app, BrowserWindow, Menu, dialog, shell } = require("electron");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { randomBytes } = require("node:crypto");

const smoke = process.argv.includes("--smoke-test");
const reportPath = process.argv.find((arg) => arg.startsWith("--smoke-report="))?.slice(15);
const dataDir = smoke ? fs.mkdtempSync(path.join(os.tmpdir(), "infinite-canvas-smoke-")) : path.join(app.getPath("appData"), "InfiniteCanvas-GPTImageFix");
fs.mkdirSync(dataDir, { recursive: true });
app.setPath("userData", dataDir);
const resources = app.isPackaged ? process.resourcesPath : path.join(__dirname, ".stage");
const processes = [];
let window;
let quitting = false;

function stopServices() {
    quitting = true;
    for (const child of processes.reverse()) {
        if (child.exitCode !== null) continue;
        try {
            execFileSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        } catch {}
    }
}

function fail(error) {
    fs.appendFileSync(path.join(dataDir, "launcher.log"), `${error.stack || error}\n`);
    if (smoke && reportPath) fs.writeFileSync(reportPath, JSON.stringify({ ok: false, error: String(error), dataDir }));
    if (!smoke) dialog.showErrorBox("无限画布启动失败", `${error.message || error}\n\n日志目录：${dataDir}`);
    stopServices();
    app.exit(1);
}

function startService(executable, args, cwd, env, name) {
    const log = fs.openSync(path.join(dataDir, `${name}.log`), "a");
    const child = spawn(executable, args, { cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ["ignore", log, log] });
    fs.closeSync(log);
    processes.push(child);
    child.on("error", fail);
    child.on("exit", (code) => {
        if (!quitting) fail(new Error(`${name} 服务意外退出（${code}），请查看日志。`));
    });
    return child;
}

async function reservePort(port = 0) {
    const server = net.createServer();
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
    });
    const selected = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    return selected;
}

async function waitFor(url) {
    for (let attempt = 0; attempt < 120; attempt++) {
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
            if (response.ok) {
                await response.body?.cancel();
                return;
            }
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("本地服务启动超时，请查看日志。");
}

function external(url) {
    if (["https:", "http:"].includes(new URL(url).protocol)) void shell.openExternal(url);
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on("second-instance", () => {
        if (window) {
            window.restore();
            window.show();
            window.focus();
        }
    });
    app.on("before-quit", stopServices);
    app.on("will-quit", () => {
        if (!quitting) stopServices();
    });
    app.on("window-all-closed", () => app.quit());
    app.whenReady()
        .then(async () => {
            // Keep a fixed browser origin so local canvas data and API configuration survive restarts.
            const port = await reservePort(smoke ? 0 : 43123).catch(() => {
                throw new Error("端口 43123 已被占用，请关闭占用该端口的程序后重试。");
            });
            const apiPort = await reservePort();
            const backendDir = path.join(dataDir, "backend");
            fs.mkdirSync(backendDir, { recursive: true });
            const configFile = path.join(backendDir, ".env");
            if (!fs.existsSync(configFile)) fs.writeFileSync(configFile, `JWT_SECRET=${randomBytes(32).toString("hex")}\n`);
            startService(
                path.join(resources, "infinite-canvas-server.exe"),
                [],
                backendDir,
                {
                    PORT: String(apiPort),
                    GIN_MODE: "release",
                    STORAGE_DRIVER: "sqlite",
                    DATABASE_DSN: "data/infinite-canvas.db",
                    CANVAS_VIDEO_FFMPEG_PATH: path.join(resources, "ffmpeg.exe"),
                },
                "backend",
            );
            await waitFor(`http://127.0.0.1:${apiPort}/api/health`);
            startService(
                process.execPath,
                [path.join(resources, "web", "server.js")],
                path.join(resources, "web"),
                {
                    ELECTRON_RUN_AS_NODE: "1",
                    NODE_ENV: "production",
                    HOSTNAME: "127.0.0.1",
                    PORT: String(port),
                    API_BASE_URL: `http://127.0.0.1:${apiPort}`,
                    NEXT_TELEMETRY_DISABLED: "1",
                },
                "frontend",
            );
            const origin = `http://127.0.0.1:${port}`;
            await waitFor(`${origin}/canvas`);
            window = new BrowserWindow({
                width: 1440,
                height: 960,
                minWidth: 960,
                minHeight: 640,
                show: false,
                title: "无限画布 · GPT Image 修复版",
                icon: path.join(resources, "icon.ico"),
                webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
            });
            Menu.setApplicationMenu(
                Menu.buildFromTemplate([
                    { label: "文件", submenu: [{ label: "打开数据目录", click: () => shell.openPath(dataDir) }, { type: "separator" }, { label: "退出", role: "quit" }] },
                    {
                        label: "视图",
                        submenu: [
                            { label: "重新加载", role: "reload" },
                            { label: "实际大小", role: "resetZoom" },
                            { label: "放大", role: "zoomIn" },
                            { label: "缩小", role: "zoomOut" },
                            { label: "全屏", role: "togglefullscreen" },
                        ],
                    },
                ]),
            );
            window.webContents.setWindowOpenHandler(({ url }) => {
                external(url);
                return { action: "deny" };
            });
            window.webContents.on("will-navigate", (event, url) => {
                if (new URL(url).origin !== origin) {
                    event.preventDefault();
                    external(url);
                }
            });
            window.webContents.on("render-process-gone", (_event, details) => {
                if (!quitting) fail(new Error(`页面进程退出：${details.reason}`));
            });
            await window.loadURL(`${origin}/canvas`);
            if (!smoke) {
                window.show();
                return;
            }
            await new Promise((resolve) => setTimeout(resolve, 2500));
            const result = await window.webContents.executeJavaScript(`(async () => {
            const health = await fetch('/api/health');
            const settings = await fetch('/api/settings');
            localStorage.setItem('desktop-smoke', 'ok');
            return { title: document.title, health: health.status, settings: settings.status,
                storage: localStorage.getItem('desktop-smoke'), body: document.body.innerText.slice(0, 500) };
        })()`);
            if (result.health !== 200 || result.settings !== 200 || result.storage !== "ok" || !result.title.includes("无限画布")) throw new Error(JSON.stringify(result));
            await window.webContents.executeJavaScript(`(() => {
            const button = [...document.querySelectorAll('button')].find((item) => !item.disabled && item.innerText.trim() === '新建画布');
            if (!button) throw new Error('新建画布按钮未就绪');
            button.click();
        })()`);
            for (let attempt = 0; attempt < 80 && !window.webContents.getURL().startsWith(`${origin}/canvas/`); attempt++) {
                await new Promise((resolve) => setTimeout(resolve, 250));
            }
            result.canvasURL = window.webContents.getURL();
            if (!result.canvasURL.startsWith(`${origin}/canvas/`)) throw new Error("创建画布后未进入编辑器。");
            await waitFor(result.canvasURL);
            await new Promise((resolve) => setTimeout(resolve, 2000));
            await window.loadURL(`${origin}/canvas`);
            for (let attempt = 0; attempt < 80; attempt++) {
                result.canvasPersisted = await window.webContents.executeJavaScript("document.body.innerText.includes('无限画布 1')");
                if (result.canvasPersisted) break;
                await new Promise((resolve) => setTimeout(resolve, 250));
            }
            if (!result.canvasPersisted) throw new Error("重新加载后未找到已保存的画布。");
            if (reportPath) {
                fs.writeFileSync(reportPath, JSON.stringify({ ok: true, ...result, dataDir, port, apiPort, pids: processes.map((child) => child.pid) }, null, 2));
                fs.writeFileSync(`${reportPath}.png`, (await window.webContents.capturePage()).toPNG());
            }
            app.quit();
        })
        .catch(fail);
}
