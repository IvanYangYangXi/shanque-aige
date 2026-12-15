# 山雀 Hub

## 打开 Hub

在 Windows 上双击引擎根目录的 `Open-Shanque-Launcher.cmd`。默认访问 [本机 Hub](http://127.0.0.1:7274/)。只检查启动状态时可执行 `Open-Shanque-Launcher.cmd --check`。

源码首次使用需要 Node.js 24 及以上版本和仓库指定的 pnpm。在引擎根目录执行 `pnpm install` 和 `pnpm build`。构建产物和本机配置不进 Git。首次缺少构建但已安装依赖时，启动脚本会尝试构建。更新源码后需重新构建并重启 Hub。

脚本支持 `SHANQUE_NODE` 指定 Node 的绝对路径，支持 `SHANQUE_HUB_PORT` 指定空闲端口。默认配置目录为引擎根目录下的 `.aige/hub`，包含本机登记表、最近工程和启动器凭据。不要分享该目录。通过此入口启动的新工程后台关闭空闲自动退出。

## 管理工程

1. 在「引擎」中选择「登记引擎」，输入本机可信的、已经构建好的引擎根目录。应包含带版本号的 `package.json`、`packages/cli/dist/aige.mjs` 和编辑器构建。后台需要支持通过 `core.info` 返回构建指纹。
2. 在「工程」中选择「添加工程」，填写含 `project.json` 的工程目录。未绑定工程使用默认引擎，启动前检查工程版本要求。
3. 选择「绑定版本」并核对版本号和指纹。切换构建前先保存并停止工程。Hub 不会在版本不符时强行复用运行中的后台。
4. 选择「启动工程」。以后通过 Hub 打开和重启时均使用指定构建。移除引擎登记只影响本机登记表，磁盘文件会保留。

## GitHub 在线安装与更新

「引擎」页可以选择 **预编译 ZIP** 或 **Git 源码**，再点「检查更新」。同一版本的更新并排安装，原来的构建和工程绑定保留。没有已发布的安装包时，选择 Git 源码。切换安装方式不会自动下载。

| 方式 | 版本来源 | 要求 |
|---|---|---|
| 预编译 ZIP | 官方 GitHub Releases 的正式 vX.Y.Z，按版本倒序，排除草稿、预发布和缺少配对清单的资产 | Windows x64。首次可直接下载 Release 里的 shanque-engine-win32-x64.zip，解压到可写目录，双击 Open-Shanque-Launcher.cmd。包内附 Node 运行时，不需要 Git 和 pnpm。 |
| Git 源码 | main 稳定开发线、release/X.Y 维护线、固定的数字标签。排除未合入的功能和修复分支。 | Git、Node.js 24+、pnpm 12 和网络。复核提交后按锁文件构建，校验 CLI 与清单版本。 |

ZIP 安装会核对平台、版本、长度、SHA-256、包内清单及 CLI，然后登记。清单和包来自同一官方发布页，摘要验证用于检查完整性，不是独立签名。Release API 首次查询最近 50 条，限流时尝试 latest 正式包清单。维护分支和正式版本的规则见 [分支与发布规范](git-release.md)。

### 用户或 Agent 使用命令行

在引擎根目录执行（便携包可将 node 换成 `.\runtime\node.exe`）。list 输出 JSON；install 返回引擎位置及指纹。Git 安装可加 `--commit <完整提交号>` 固定查询时的选择；远端变化后拒绝安装。默认与根目录 Hub 共享登记表，AIGE_USER_DIR 可覆盖。

```sh
node packages/cli/dist/aige.mjs engine list --source git
node packages/cli/dist/aige.mjs engine install main --source git
node packages/cli/dist/aige.mjs engine list --source zip
# 仅在上一步列出了对应正式版本时使用，以下版本为示例
node packages/cli/dist/aige.mjs engine install v0.2.1 --source zip
```

安装完成后，可设为默认，或逐个升级工程。Hub 自身仍由原来的入口运行；更新当前启动器需重新构建并重启。多台机器协作时请登记匹配的构建，版本号相同不代表指纹相同。

## 工程升级、完整备份与回退

先保存并停止后台，暂停其他工具写入。维护期间需要工程父目录可写。新版 Core 启动与 Hub 维护共用互斥文件。

| 操作 | 行为 |
|---|---|
| 绑定版本 | 在工程要求范围内选择构建；只备份上一份版本锁为 shanque.engine.json.bak。 |
| 完整备份 | 将普通文件、隐藏文件、未跟踪资产、空目录、.git 和 .aige 全部复制到工程旁的 `.<工程目录名>.shanque-backups/<编号>/files/`，以 SHA-256 核对内容。 |
| 升级工程 | 完整备份后，在独立副本上写入目标版本和锁，运行目标 Core 的 project.validate。校验通过且原工程未变化后才更新原工程的 project.json 和 shanque.engine.json。支持同版本换构建和向上升级。 |
| 回退 | 按时间、原因、版本、文件数与大小选择还原点。先验证副本，再将原工程整体保留为“回退前”还原点，最后恢复所选目录。新增文件不会混入旧工程。 |

支持 `aige.project/1`，不自动转换未知的工程格式或迁移外部依赖。版本范围支持准确版本、星号、完整三段数字的 ^ 或 ~ 范围。回退按原样恢复版本锁；未绑定的工程仍跟随默认引擎，若默认版本已变，可按备份中的指纹重新绑定。旧引擎缺失时应重新登记，备份本身不含引擎。

完整备份包括本地缓存与配置，请妥善保管。遇到符号链接、目录联接、特殊文件会停止操作。升级时建议另外预留两份工程的空间。备份不自动清理。异常断电后先确认无运行中的 Core 或维护任务，检查同级维护文件 `.<工程目录名>.shanque-maintenance` 内记录的 PID 和备份目录。原目录缺失时，将最近一次回退前的 files/ 复制回原路径，核实后再移除遗留维护文件。

## 与 Agent 共用

执行 `node tools/mcp-install.mjs print --hub` 生成与根目录入口共享配置的命令与环境变量。详见 [Agent 接入](08-Agent接入与创作流程.md)。旧版启动器可能忽略工程版本锁，请通过新版 Hub 打开绑定工程。

## 验证

- `pnpm build`、`pnpm check`：类型、分层、测试、技能版本与工具引用。
- `node tools/e2e-agent.mjs`：临时配置下验证四种导出格式、真实 MCP 工具发现和 Skills 的安装与卸载。
- `node tools/e2e-hub.mjs`：联网下载官方 main，在临时目录验证安装、重复安装、升级、启动、运行保护与回退。
