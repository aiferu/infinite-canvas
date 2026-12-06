import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const desktop = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(desktop);
const stage = path.join(desktop, ".stage");
const build = path.join(desktop, ".build");
const run = (command, args, cwd = root) => {
    const result = spawnSync(command, args, { cwd, stdio: "inherit", windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
};
if (process.platform !== "win32" || process.arch !== "x64") throw new Error("请在 Windows x64 上构建。");
for (const dir of [stage, build]) fs.mkdirSync(dir, { recursive: true });
if (!process.argv.includes("--skip-web-build")) run("bun", ["run", "build"], path.join(root, "web"));
if (!fs.existsSync(path.join(root, "web/.next/standalone/server.js"))) throw new Error("缺少 Next.js standalone 构建产物。");
fs.cpSync(path.join(root, "web/.next/standalone"), path.join(stage, "web"), { recursive: true, dereference: true });
fs.cpSync(path.join(root, "web/.next/static"), path.join(stage, "web/.next/static"), { recursive: true, dereference: true });
fs.cpSync(path.join(root, "web/public"), path.join(stage, "web/public"), { recursive: true, dereference: true });

// Build the existing Go entry point with a loopback-only listener for this desktop package.
const originalMain = path.join(root, "main.go");
const main = fs.readFileSync(originalMain, "utf8");
const listener = 'router.New().Run(":" + config.Cfg.Port)';
if (main.split(listener).length !== 2) throw new Error("Go 入口已变化，请更新桌面监听地址覆盖。");
const overlayMain = path.join(build, "main.go");
fs.writeFileSync(overlayMain, main.replace(listener, 'router.New().Run("127.0.0.1:" + config.Cfg.Port)'));
const overlay = path.join(build, "overlay.json");
fs.writeFileSync(overlay, JSON.stringify({ Replace: { [originalMain]: overlayMain } }));
run("go", ["build", "-mod=readonly", "-trimpath", `-overlay=${overlay}`, "-ldflags=-s -w", "-o", path.join(stage, "infinite-canvas-server.exe"), "."]);

const ffmpeg = fs
    .readFileSync(path.join(root, "service/canvas_ffmpeg_assets.txt"), "utf8")
    .split(/\r?\n/)
    .find((line) => line.startsWith("windows/amd64 "))
    .split(/\s+/);
const ffmpegPath = path.join(stage, "ffmpeg.exe");
if (!fs.existsSync(ffmpegPath)) {
    const response = await fetch(ffmpeg[3]);
    if (!response.ok) throw new Error(`FFmpeg download: ${response.status}`);
    fs.writeFileSync(ffmpegPath, Buffer.from(await response.arrayBuffer()));
}
const bytes = fs.readFileSync(ffmpegPath);
if (bytes.length !== Number(ffmpeg[1]) || createHash("sha256").update(bytes).digest("hex") !== ffmpeg[2]) throw new Error("FFmpeg 校验失败。");

const require = createRequire(path.join(root, "web/package.json"));
await require("sharp")(path.join(root, "web/public/logo.svg")).resize(256, 256).png().toFile(path.join(build, "icon.png"));
// Use the system icon encoder instead of maintaining a custom ICO implementation.
const iconScript = path.join(build, "icon.ps1");
fs.writeFileSync(
    iconScript,
    `Add-Type -AssemblyName System.Drawing
$bitmap = [System.Drawing.Bitmap]::new((Join-Path $PSScriptRoot 'icon.png'))
$icon = [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
$file = [System.IO.File]::Create((Join-Path $PSScriptRoot 'icon.ico'))
try { $icon.Save($file) } finally { $file.Dispose(); $icon.Dispose(); $bitmap.Dispose() }
`,
);
run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", iconScript]);
fs.copyFileSync(path.join(build, "icon.ico"), path.join(stage, "icon.ico"));
fs.copyFileSync(path.join(root, "LICENSE"), path.join(stage, "LICENSE.txt"));
fs.copyFileSync(path.join(desktop, "README.md"), path.join(stage, "README.md"));
const source = fs.readFileSync(path.join(root, "web/src/services/api/image.ts"));
fs.writeFileSync(
    path.join(stage, "build-manifest.json"),
    JSON.stringify(
        {
            version: JSON.parse(fs.readFileSync(path.join(desktop, "package.json"))).version,
            sourceCommit: spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim(),
            imageSourceSha256: createHash("sha256").update(source).digest("hex"),
            architecture: "electron+go-sidecar+next-standalone",
            localFix: "OpenAI GPT Image multi-reference multipart image[]",
        },
        null,
        2,
    ),
);
run(process.execPath, [path.join(desktop, "node_modules/electron-builder/out/cli/cli.js"), "--win", "nsis", "--x64", "--publish", "never"], desktop);
