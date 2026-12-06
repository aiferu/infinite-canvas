# Windows 本地修复版

此目录构建独立的 Electron 桌面安装包，包含当前仓库的 Next.js 前端、Go 后端、运行时和 FFmpeg。安装后无需另装 Node.js、Bun 或 Go。GPT Image 多参考图修复包含在前端中。

安装名称为 `Infinite Canvas GPT Image Fix`，与官方 Tauri 安装包使用不同的应用标识。它不会替换官方版本，也不自动迁移官方版本的数据。未登录画布及素材保存在此应用的浏览器存储中；登录后可使用项目现有的账号同步。API Key 仍按项目原有方式保存在浏览器本地。

## 使用

运行开始菜单或桌面的 `Infinite Canvas GPT Image Fix`。应用自动启动本地前后端，关闭窗口时停止服务。前端仅监听 `127.0.0.1:43123`；后端仅监听回环地址上的动态端口。端口 43123 被其他程序占用时会提示启动失败。

数据和日志保存在 `%APPDATA%\InfiniteCanvas-GPTImageFix`，也可通过“文件 → 打开数据目录”访问。后端数据库在该目录的 `backend\data` 中。默认本地管理员账号为 `admin`，密码为 `infinite-canvas`；首次登录后可修改。卸载保留用户数据。

## 构建

在 Windows x64 上安装 Node.js 24、Bun 1.3.14、Go 1.25 或兼容更新版本，并确保它们在当前终端 PATH 中。

```powershell
cd web
bun install --frozen-lockfile
cd ../desktop
bun install --frozen-lockfile
bun run dist:win
```

产物位于 `desktop/dist/InfiniteCanvas-0.8.5-gpt-image-fix.1-win-x64-setup.exe`。构建不发布 Release、不提交代码、不变更仓库 VERSION。Go 构建覆盖文件仅将桌面包的后端监听地址改为回环地址，不修改根目录 main.go。

已有与当前源码一致的前端构建产物时，可使用 `bun run dist:win --skip-web-build` 复用产物。首次构建需要联网下载依赖、Electron、NSIS 和 FFmpeg。

## 冒烟验证

对解包目录或安装后的主程序执行 `--smoke-test --smoke-report=C:\绝对路径\report.json`。该模式使用临时数据目录和动态端口，以隐藏窗口启动真实页面，检查标题、前后端连通性、本地存储，以及创建画布后重载恢复，输出 JSON 和 PNG 截图后退出。不会调用生图 API。

此包未进行代码签名。安装包文件名中的 `gpt-image-fix.1` 用于区分本地修复构建与官方发布版本。
