# Lab Note v1.8.0-beta.1 桌面安装版

本次提供 macOS Apple silicon DMG 和 Windows x64 NSIS 安装器。现有 v1.7.1 正式便携 ZIP 与 Windows 便携预览包继续保留。

- 原生窗口、唯一实例和系统托盘。菜单支持打开工作台、打开当前备份目录、复制 WorkBuddy MCP 配置和退出。
- 两端均附带 Python 运行环境、三个原始 Word 模板及 WorkBuddy 技能包。
- 本机 Agent API 提供六个读取接口和六个受控写接口，MCP 提供对应的 12 个工具。写入经过事务校验、风险确认和撤销记录。
- 应用退出时关闭后端 stdin 并等待其退出。运行状态文件按进程所有权清理。
- 有基因修饰或抗性标签时，移除冲突的 WT 标注；普通非基因修饰操作可与 WT 并存。

## 安装与数据

macOS 打开 DMG，将 Lab Note 拖入应用程序；Windows 运行 Setup.exe 安装。

新安装在 macOS 使用 ~/Library/Application Support/Lab Note，Windows 使用 %LOCALAPPDATA%\Lab Note。若 macOS 的标准目录没有数据库且检测到旧 Culture Notes Share 便携目录，将继续使用原目录。原有便携服务运行时请先退出该服务。

Beta 尚未经过开发者证书签名或 Apple 公证。macOS 首次打开被系统拦截时，可在系统设置的隐私与安全性中选择“仍要打开”；Windows SmartScreen 可选择“更多信息 → 仍要运行”。请从此官方发布页下载，并用随附 SHA-256 文件核对安装器。

AI 助手接口仅在电脑本机、携带有效 Token 时可访问。客户端对返回数据的处理由所用 AI 工具及其设置决定。

## 验证

构建工作流在 macOS 和 Windows 分别检查包内资源、空白数据目录冷启动、MCP 工具发现、唯一实例和优雅退出。测试均使用独立临时目录。原实验记录与配对凭据未进入安装包。
