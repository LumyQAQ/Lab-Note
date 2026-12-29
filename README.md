# Lab Note · 实验笔记

软件作者：[LumyQAQ](https://github.com/LumyQAQ) · [官方仓库](https://github.com/LumyQAQ/Lab-Note)

个人使用的细胞培养与实验记录工作台。培养记录按容器和真实孔位组织，可以从某个孔查看培养日龄、操作日志、来源和关联实验。

<!-- repository-only:start -->
<picture>
  <source media="(max-width: 767px)" srcset="docs/assets/workflow.svg#mobile" width="400">
  <img src="docs/assets/workflow.svg" width="960" alt="登记容器与孔板，按来源孔追踪传代铺板，再关联冻存库位和实验记录。可用 Word 模板导出，通过本机 MCP 接入助手，或在配对手机上读写同一份记录。">
</picture>

[在线预览](https://lumyqaq.github.io/Lab-Note/) · [安装指南](https://lumyqaq.github.io/Lab-Note/#install) · [下载与签名校验](https://lumyqaq.github.io/Lab-Note/verification.html)

| 版本 | 下载 | 启动 |
| --- | --- | --- |
| macOS 便携正式版 1.9.1 | [macOS ZIP](docs/downloads/lab-note-v1.9.1.zip) | 安装 Python 3.9+，解压后双击「启动实验日记.command」 |
| Windows 便携预览版 1.9.1-preview.1 | [Windows 10 / 11 x64 ZIP](https://github.com/LumyQAQ/Lab-Note/releases/download/v1.9.1-preview.1/Lab-Note-1.9.1-preview.1-Windows-x64.zip) | 全部解压后双击 `Start-Lab-Note.cmd`，已附 Python |
| 桌面安装版 Beta 7 | [macOS Apple silicon DMG](https://github.com/LumyQAQ/Lab-Note/releases/download/v1.9.1-beta.1/Lab-Note-v1.9.1-beta.1-macOS-arm64.dmg) · [Windows x64 安装器](https://github.com/LumyQAQ/Lab-Note/releases/download/v1.9.1-beta.1/Lab-Note-v1.9.1-beta.1-Windows-x64-Setup.exe) | 安装后打开 Lab Note，已附 Python，支持应用内一键更新 |

## 桌面安装版 Beta

桌面安装版附带三份 Word 模板、WorkBuddy MCP / CLI 接入文件与应用内 Ed25519 验签更新。[Beta 7 发行说明](https://github.com/LumyQAQ/Lab-Note/releases/tag/v1.9.1-beta.1)

桌面版支持单一实例和系统托盘。托盘菜单可打开工作台、打开当前备份目录、复制 WorkBuddy MCP 配置或退出。应用通过本机 API 操作记录，退出会关闭由它启动的 Python 后端。

新安装的 macOS 数据目录为 ~/Library/Application Support/Lab Note，Windows 为 %LOCALAPPDATA%\Lab Note。若 macOS 原有 Culture Notes Share/culture.sqlite3 且标准目录没有数据库，桌面版继续使用原目录。已运行的旧便携服务须先退出。

此 Beta 未提供开发者证书签名和 Apple 公证。macOS 首次打开被拦截时，可到系统设置的隐私与安全性页面选择仍要打开；Windows SmartScreen 可选择更多信息后仍要运行。

## 近期更新

### 便携版 1.9.1 与桌面版 Beta 7

首页核对完成后自动展开当天分区，仍有待办时优先显示待核对内容。工作台支持收起侧栏、在孔位旁直接编辑、复制对象编号及在草稿中引用记录。可选的本机使用分析默认关闭，启用后可查看周报。[1.9.1 发行说明](https://github.com/LumyQAQ/Lab-Note/releases/tag/v1.9.1)

### 便携版 1.9.0 与桌面版 Beta 6

第一次打开可先用示例数据练习，再把常用操作放到首页。支持批量核对记录、整理文件、导入冻存表格和查看来源与配方版本。细胞配液计算器也可直接从工作台打开。[1.9.0 发行说明](https://github.com/LumyQAQ/Lab-Note/releases/tag/v1.9.0)


### 桌面版 Beta 5

新增桌面端应用内 Ed25519 验签一键更新（基于 `tauri-plugin-updater`），支持在工作台「数据与备份 → 程序版本与更新」、更新弹窗及系统托盘菜单直接检测、下载验签、关闭内置后端并替换重启。[Beta 5 发行说明](https://github.com/LumyQAQ/Lab-Note/releases/tag/v1.9.0-beta.2)

### 桌面版 Beta 4

完整合入正式便携版 v1.8.0–v1.8.3 的全部功能：四套低眩光主题配色、可视化动物房与基因型繁育建系、PCR / WB 排胶与结果图泳道对齐、首页四标签与侧边栏三分组、操作记录全历史检索与按日时间轴、流式分选去向追踪及全链路读写性能优化。[Beta 4 发行说明](https://github.com/LumyQAQ/Lab-Note/releases/tag/v1.9.0-beta.1)

### 便携版 1.8.3

修复移动或删除旧安装目录后再次启动仍连接旧服务的问题。启动器会切换到当前目录，恢复样式、脚本和数据接口。[1.8.3 发行说明](https://github.com/LumyQAQ/Lab-Note/releases/tag/v1.8.3)


### 便携版 1.8.2

工作台复用当前状态和历史索引，减少刷新、检索与保存时的重复读库。 流式记录区分分析和分选，可记录分选来源，追踪回收样本回铺到的容器与孔位。 [1.8.2 发行说明](https://github.com/LumyQAQ/Lab-Note/releases/tag/v1.8.2)

### 便携版 1.8.1

操作记录支持全历史搜索、日期与领域筛选、撤销筛选和分页。时间轴可按日展开，连续操作可折叠，并可从记录跳转到对应容器或实验。侧边栏按日常高频、实验与资产、溯源与系统分组。

### 便携版 1.7.3

随包脚本 `lab_note_cli.py` 可让 WorkBuddy 自动找到正在运行的本机工作台，查询待核对项目与冻存库存，登记操作，保存实验记录草稿并导出 Word。[1.7.3 发行说明](https://github.com/LumyQAQ/Lab-Note/releases/tag/v1.7.3)

### 桌面版 Beta 3 与便携版 1.7.2

桌面 Beta 3 与便携 v1.7.2 共用新的自动化设置：自动留档和自动更新检测分别开关，默认均开启，每日时间默认北京时间 22:00，可按 HH:MM 修改。更新检测在启动和每日设定时间执行，不依赖自动留档开关；关闭后停止自动检查与提醒，仍可手动检查。最新版保持静默，有适用新版本时可选择「查看下载」「稍后提醒」「以后不再提醒」，最后一项会保存关闭自动检测的设置。检查过程保留未保存的编辑，并忽略安装前旧版本留下的过期更新缓存。桌面 Beta 只提示对应平台的 DMG / EXE，便携版沿用各自 ZIP 通道。

便携 v1.7.2 同步加入明确修饰或抗性标签下的 WT 冲突保护、本机 Agent API 与 12 项 MCP 工具，以及完整 ZIP 备份导入。导入会校验摘要、数据库结构和模板，替换前备份，保留操作历史和快照，失败时回滚；发行包附带通用标准、Transwell、类器官三份 Word 模板。便携版仍在浏览器中运行。

同一版本的自动更新询问按北京时间日期去重；离线检查保留已确认的更新提示。自动任务状态异常不会阻断工作台，连续归档失败会退避重试；备份预览校验在临时库中进行，不长时间占用当前数据锁。

## Windows 本机预览版

双击 `Check-Lab-Note.cmd` 可检查解压后的启动入口、空白数据库和备份。

在解压目录的 PowerShell 中运行：

```powershell
.\Start-Lab-Note.cmd -h
.\Start-Lab-Note.cmd --status
.\Start-Lab-Note.cmd --port 8890
```

默认优先使用 8875，端口冲突时自动改用空闲端口。要切换运行中服务的端口，先执行 `Stop-Lab-Note.cmd`。记录和日志位于 `%LOCALAPPDATA%\Lab Note`。可双击 `Check-Lab-Note.cmd` 用临时库自检。

主分支包含两平台的共用源码。[Windows 预览版 1.9.1-preview.1 发行说明与附件](https://github.com/LumyQAQ/Lab-Note/releases/tag/v1.9.1-preview.1)
<!-- repository-only:end -->

[软件署名及发布校验](AUTHORS.md)

## macOS 本机运行

主机需要 macOS 和 Python 3.9 或更新版本。程序使用 Python 标准库和 SQLite。

1. 下载并解压本地版 ZIP，或下载整个仓库。
2. 双击根目录的 **启动实验日记.command**。也可以在仓库或解压目录中运行下面的命令。

   ```sh
   python3 app/launch.py
   ```

3. 启动器会打开浏览器并显示实际使用的本机地址。首次打开是空白记录，点击「当前培养 → 新增容器」开始填写。

### macOS 首次打开时的 Gatekeeper 提示

便携版提供作者的 Ed25519 发布签名，未使用 Apple Developer ID 签名，也未经 Apple 公证。浏览器下载的 ZIP 可能带有隔离标记（`com.apple.quarantine`）。若首次双击 `启动实验日记.command` 或 `更新培养工作台.command` 时提示「无法验证开发者」或「无法检查是否包含恶意软件」，请先按[官方验签说明](https://lumyqaq.github.io/Lab-Note/verification.html)核验原始 ZIP。若系统明确报告文件有害或已损坏，请停止打开并重新获取官方包。

1. **在系统设置中放行。** 点「完成」关闭提示，再进入「系统设置 → 隐私与安全性」。在「安全性」中找到刚才尝试打开的脚本，点「仍要打开」，按提示验证身份，再点「打开」。[Apple 官方说明](https://support.apple.com/102445)
2. **在终端清除隔离标记。** 将下方引号内的路径换成本次验签后解压得到的 `Lab-Note` 文件夹的完整路径。命令会递归处理这个文件夹，完成后再双击启动脚本。

   ```sh
   xattr -dr com.apple.quarantine "/实际解压路径/Lab-Note"
   ```

3. **从终端获取便携包。** 用 `git clone https://github.com/LumyQAQ/Lab-Note.git` 克隆官方仓库后，可从 `docs/downloads/` 取对应版本的 ZIP 和签名。也可用下面的 `curl` 命令从官方 Release 下载 v1.9.1 的 ZIP。

   ```sh
   curl -fLO https://github.com/LumyQAQ/Lab-Note/releases/download/v1.9.1/lab-note-v1.9.1.zip
   ```

   终端直接获取的文件通常没有浏览器附加的隔离标记。验签并解压后，在包含 `app/` 的目录运行 `python3 app/launch.py`。

macOS 便携版首次安装时将数据保存在 `~/Library/Application Support/Lab Note/`。如果这个目录没有数据库，而原来的 `~/Library/Application Support/Culture Notes Share/` 已有数据库，程序会沿用原目录。默认仅监听本机地址 `127.0.0.1`，优先使用 8875，端口被占用时自动选择空闲端口。

## 手机与平板访问

1. 在电脑上启动工作台，打开「设备」控制中心，选择本机局域网地址或已连接的 Tailscale 地址。跨网访问时，两端需要加入同一个可互访的 Tailscale 网络。
2. 开启 HTTPS 共享后，按控制中心说明将本工作台的公开 CA 证书传到自己的移动设备并信任。在手机或平板上打开页面给出的 HTTPS 地址，用配对码登记设备。
3. 已配对设备可以查看和编辑电脑上的同一份记录。可在移动浏览器中添加到主屏幕，使用底部导航。断网时需要重新连接电脑才能读取或保存记录。
4. 可在电脑端撤销某台设备或停止共享。希望电脑重启并再次打开工作台后自动恢复共享时，在控制中心开启自动恢复。每份工作台单独生成证书与配对凭据。

## 可以记录什么

<!-- repository-only:start -->
![带演示数据的培养工作台，按容器展示孔位、培养日龄和待核对状态](docs/assets/workbench.png)
<!-- repository-only:end -->

| 场景 | 功能 |
| --- | --- |
| 每日培养 | 标记容器和孔位、记录 Day 0、培养基、计数、换液或半换液，核对后仍可编辑 |
| 传代与扩孔 | 保存来源到目标孔的对应关系，支持一份来源分到多个条件组 |
| 实验记录 | 流式、Western Blot / 蛋白提取与 BCA、PCR / qPCR、ELISA、发光检测及通用处理观察，可关联细胞来源和原始文件索引 |
| 冻存库存 | 建立设备、架、盒和格位，定位冻存批次，登记移位、取出、弃置和污染复核 |
| 配制与库存 | 登记药物和试剂的配制、分装与存储 |
| 历史追溯 | 查询追加操作与快照，撤销最近变更，导出日记、CSV 和数据库备份 |

服务默认按北京时间在 22:00 留存每日快照。自动留档和自动更新检测默认均开启，可在「数据与备份 → 自动留档与更新检查」独立关闭，并按 HH:MM 修改每日执行时间。自动检测开启时会在启动及每日设定时间查询对应的桌面 Beta 或便携版通道，即使关闭自动留档也照常检测；关闭自动检测后停止自动检查与提醒，仍可手动检查。已是最新版时保持静默；发现可用新版本时可选择查看下载、稍后提醒或“以后不再提醒”，最后一项会保存关闭自动检测与提醒的设置。电脑需开机并运行服务；在「数据与备份」可手动下载完整备份。程序只分发空白表单，安装页工作台配图使用合成演示数据；通用版保留观察记录和来源关联，课题专用的方法及计算模板留在原工作台。

## 文件与验证

- `app/` 包含可运行程序和本地网页。
<!-- repository-only:start -->
- `docs/` 包含 GitHub Pages 展示页、空白孔板模板及下载包。双击 `docs/index.html` 可离线预览。
<!-- repository-only:end -->
- `tests/` 使用独立临时目录核验空白启动、历史初始状态、本机访问限制和网页资源。

```sh
python3 -m unittest discover -s tests -v
```

## 检查与安装更新

打开「数据与备份 → 版本与更新」可查看已安装版本和 GitHub Release 说明。联网检查只读取官方仓库的发行信息，断网时仍可正常记录。

从 1.4.0 首次升级，请先下载备份，停止旧服务，再解压新版到新目录并启动。从 1.5.0 起，macOS 的独立解压版可双击包内的「更新培养工作台.command」升级到后续正式版。脚本先验证下载包签名、备份数据库，再替换程序。若使用了自定义数据目录，更新脚本也需传入相同的 `--data-dir`。若同一程序同时服务多个数据目录，请先停止其他实例。Windows 预览版通过此页检查新版本，下载后停止旧版、解压并运行新版。

## 本机使用分析

使用分析默认关闭。可在电脑上的「设置 → 使用分析」开启、暂停或清空。开启后会统计操作类别、耗时和提交来源，不采集输入内容或实验正文。统计保存在当前数据目录的 `Usage/`，不上传，也不随实验备份导出。明细保留 30 天，汇总和周报最多保留 180 天。

启用周报后，程序在北京时间每周一 09:00 汇总上周的使用情况。如果当时没有运行，下次启动会补生成。可以在使用分析中按周查看或下载 Markdown 文件。

## 备份与恢复

桌面版 Beta 7 与便携版 v1.9.1 均可在「数据与备份 → 导入旧版完整备份」选择旧版导出的 ZIP（最大 64 MB）。先校验 SHA-256、数据库结构与 Word 模板并显示记录数量，勾选替换确认后自动备份当前数据，再导入数据库、完整历史、胶图附件和自定义 Word 模板。导入入口仅限电脑本机，ZIP 不会上传到外部服务。导入是一次性替换，不会合并或持续同步两份数据库。请先停止旧版编辑；导入失败时程序会恢复导入前数据，若中途退出则在下次启动时检查恢复。


从旧版升级前，可在旧版的「数据与备份」下载 ZIP 并留存。新版可以读取旧库。写入压缩历史后，恢复到 1.4.0 需要使用升级前备份。

在「数据与备份」下载 ZIP。解压后，可在解压目录运行 `shasum -a 256 -c original-file.sha256` 核对数据库。将 `culture.sqlite3` 放到单独的恢复目录；若备份中包含 `word_templates/`，也复制到该恢复目录，用 `python3 app/server.py --data-dir "恢复目录" --port 8890` 打开核验。
