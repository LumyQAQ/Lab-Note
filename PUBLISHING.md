# 将展示页发布到 GitHub Pages

仅将本目录作为公开仓库。正式工作台及其数据目录留在本地。展示页是静态 HTML、CSS 和 JavaScript，所有资源使用相对路径，适用于仓库的子路径。GitHub Pages 提供展示和下载；正式记录由读者自己启动的本机工作台保存。

1. 打开 [LumyQAQ/Lab-Note](https://github.com/LumyQAQ/Lab-Note) 仓库，按本目录的文件清单，把程序及展示页连同 `.gitignore` 和 `docs/.nojekyll` 提交到 `main` 分支。
2. 打开仓库的 **Settings → Pages**。在 **Build and deployment** 中选 **Deploy from a branch**，分支选 **main**，目录选 **/docs**，保存。
3. 部署完成后，在 Pages 设置中打开 **Visit site** 获得分享地址。分别检查 Windows 预览版和 macOS 正式版的下载、对应签名以及空白孔板的选孔交互。
4. 将真实 Pages 链接添加到仓库 **About → Website**。默认的 GitHub 项目站点地址下，展示页会自动显示返回该仓库的 GitHub 链接。

本地验证版本时间线时，在本目录执行 `python3 -m http.server 8900 --bind 127.0.0.1 --directory docs`，然后打开 <http://127.0.0.1:8900/>。更新应用后，执行 `python3 scripts/build_release.py` 重制下载包。新增程序文件时，先更新脚本中的打包清单，再验证解压后的启动入口并提交新版本。

[GitHub 官方发布源设置](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

重新发布时，按 [软件署名与发布校验](AUTHORS.md) 为确切版本的 ZIP 生成签名，再提交下载包、校验和和签名。

Windows 与 macOS 共用主分支的应用源码。Windows 预览包由 `packaging/build_windows_local.py` 使用校验过的 Python x64 嵌入包构建，以 GitHub Release 的预发布附件分发。两平台分别签署 ZIP，并在 Windows 附件发布后运行仓库的 Windows 自检工作流。

新增单位字段时，按物理量配置多个常用选项，并保留自定义输入。修改表单后运行 `node tests/test_unit_choices.cjs`，检查空白工作台各实验表单的单位选项。

发布前在仓库根目录运行 `python3 -B -m unittest discover -s tests` 和 `node --test tests/*.cjs`。安装 playwright-core 后，可设置 `LAB_NOTE_BROWSER_TEST=1`、`LAB_NOTE_BROWSER_EXECUTABLE` 和 `LAB_NOTE_APP_ROOT`，对解压后的下载包运行冻存库存浏览器测试。


## 每次发版同步更新 Pages 时间线

程序版本简介包括时间线的标题和要点，以及 GitHub Release 的「本次更新」。这里仅记录随该版本交付的功能、修复和兼容性变化。官网排版、截图、下载入口和发版工具的改动记在相应的 Git 提交或 PR 中。安装、升级和验签指引另列一节。

1. 在发布改动中同步编辑 `docs/releases.json`，按基础版本号从新到旧排序。每代只有一条记录，包括 `version`、发行日期 `date`、标题 `title` 和逐项列出公开版新增与修复的 `highlights`。后续同代的 Windows 预览包更新在原条目中。
2. 已发布的平台分别填写 `mac` 和 `win` 的 `tag`、`release_url`、`download_url`。说明链接指向该标签的 Release，下载链接指向已签名的 ZIP。尚未发布的平台填 `null`。核对附件大小和 SHA-256，并从下载入口打开对应签名和摘要。
3. 更新 `docs/index.html` 中两个平台的静态版本号和下载入口，并核对 `docs/verification.html` 的版本、文件名、签名和验签命令。保留此前各代的记录和下载链接。
4. 本地启动 HTTP 服务，打开 `/#changelog`，验证最新一代的说明和两个平台的下载，再展开早期版本。分别在 GitHub Releases API 正常及请求被阻断时刷新，核对在线合并和静态归档均能显示。
5. 推送至 `main` 后等待 GitHub Pages 部署成功，到正式安装页复核版本时间线、下载和验签入口。[线上版本演进](https://lumyqaq.github.io/Lab-Note/#changelog)

Windows 共享或证书代码变更时，先在待发布提交的验证分支运行 Windows 工作流，勾选 `source_preflight`。它会构建临时预览包并用随包 Python 验证 Windows 网卡发现、HTTPS 证书和启动入口。发布后再使用默认选项校验 GitHub 上的实际 ZIP。


## 桌面 Beta 构建与验收

桌面安装器使用 `desktop-tauri/` 和 `build-desktop-beta.yml`。版本同步先运行：

```bash
python3 scripts/prepare_release.py --desktop 1.8.3-beta.1
# 仅核对一致性：
python3 scripts/prepare_release.py --check
```

`publish-beta` 以 `needs: build-desktop` 为硬闸门，仅在 macOS 与 Windows 两端全部单测（Python 并行预检 + Node/Playwright + Rust `cargo test`）与实际安装位置冒烟自检全部通过后才会创建预发布，并在发布后立即于 GitHub 内网拉取线上公开链接逐个复核 SHA-256（无需再从本机慢速代理重复下载大包校验）。支持两种高速发版路径（均避免对同一 commit 编译两遍）：

1. **单次直发 / 草稿发布（最快，省去二次构建）**：直接以 `publish_release=true`（如需人工确认再公开可加 `publish_draft=true`）触发工作流，两端验收全绿后直接创建预发布并完成线上 SHA-256 复核，不会把 Beta 标记为稳定版 `latest`。
2. **预检后 15 秒复用产物发布（零重编译）**：若先在验证分支以 `publish_release=false` 跑预检并检查 artifact，确认无误合入同一 commit 到 `main` 后，只需传 `publish_release=true` 与 `publish_from_run_id=<预检 Run ID>`。工作流会自动校验该 Run 属于本仓库同一工作流、结论为 `success` 且 `head_sha` 与当前 `github.sha` 完全一致，随后直接复用已验证的 DMG/EXE 与 `BUILD-*.json` 发布并做线上下载校验。

仅修改 `desktop-tauri/` 桌面壳而未改动 `app/*` 核心逻辑时，可只发桌面 Beta，不必每次同步发布 `v1.7.x` 便携包。

发布时核对应用 `VERSION`、Tauri 配置和标签一致（`prepare_release.py --check`），更新桌面 Beta 的 Release 说明和 `docs/releases.json` 的 `desktop` 条目。便携包 `mac`/`win` 条目继续使用各自的稳定发行路径。原安装器下载后可通过随附 `Desktop-SHA256SUMS.txt` 核对 SHA-256。

资源仅由 scripts/build_release.py 的显式 app 文件清单加 VERSION、AUTHORS.md 组成，再加入哈希锁定的内嵌 Python。请保持三份 app/templates/*.docx、app/mcp/lab_note_mcp.py、app/integrations/workbuddy/lab-note-skill/SKILL.md 都在清单内。生成的 node_modules、target、resources 和任何运行数据均不提交。


完整备份导入相关版本还须运行 `tests/test_backup_import.py` 与 `tests/test_backup_import_ui.cjs`。双端安装后报告必须包含 `backup_import: true`，验证已安装资源的内嵌 Python 能从真实导出的完整 ZIP 预览并恢复记录，同时保留导入前备份。校验旧格式、损坏文件、并发修改与失败恢复，始终使用临时合成数据。


## 同源双通道版本

主分支的 `VERSION` 对应桌面 Beta。构建 macOS 正式便携包时，显式执行 `python3 scripts/build_release.py --version 1.7.2`；构建器只替换包内 VERSION，不修改源码树版本，也不会覆盖既有发行 ZIP。Windows 便携包保留独立 preview 版本。各发行标签对应同一应用源码提交；包内 VERSION 按桌面 Beta、正式便携版和 Windows 便携预览版分别写入并校验。发布前同时检查正式、预览和 Beta 的更新通道隔离。

自动任务相关发版还须确认安装后报告中的 `automation_settings` 与 `automatic_update_optout` 均为 true；检查备份导入后本机自动任务偏好保持不变。


## 发布 Agent 通用技能包

在仓库根目录运行 `python3 scripts/build_workbuddy_skill.py --edition agent`。该命令用 `packaging/agent-skill/` 的通用说明和已发布的本机连接脚本生成 `docs/downloads/lab-note-agent-skill.zip`、单独可读的 Markdown 及 `agent-skill.json`。将这三份文件与安装页一起提交。先核对 ZIP 根目录的 `SKILL.md`、客户端指南、脚本和元数据 SHA-256，再从解压目录用临时工作台验证 `health`。上一版 WorkBuddy 的下载地址继续用于已有分享链接。

桌面版使用递增的 Beta 代数展示。每次发版在 `docs/releases.json` 的桌面条目填写唯一的 `generation`，同步更新工作台可见名称、安装页与测试。Git 标签、更新清单及资产路径继续使用 SemVer。
