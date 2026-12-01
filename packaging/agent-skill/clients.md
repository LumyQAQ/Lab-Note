# 把 Agent 接到 Lab Note

先在安装了 Lab Note 的电脑上打开工作台。技能包随附 `SKILL.md` 和 Python 3 连接脚本，两者保留原目录结构。下面的路径都属于运行 Agent 的这台电脑。网页、云端会话或独立虚拟机的 `127.0.0.1` 指向各自的环境。

## 选择客户端

| 客户端 | 接入方法 |
| --- | --- |
| 腾讯 WorkBuddy | 在「技能 → 导入技能包」选择原 ZIP，启用 `lab-note`。选择可运行本地脚本的任务。 |
| Codex | 将 ZIP 解压至项目的 `.agents/skills/lab-note/`，重新打开本地会话并调用 `$lab-note`。也可在 MCP 设置里新建本地 STDIO 服务，按工作台复制的配置填写 command、args 和 env。[官方说明](https://developers.openai.com/codex/skills/) |
| Meta Muse Code（本机终端） | 解压到项目的 `.agents/skills/lab-note/`，在受信任项目中用 `muse skills list` 确认发现了技能。也支持本地 stdio MCP。[官方说明](https://meta-models.github.io/muse-code-sdk/next/guides/extend/skills/) |
| Google Antigravity | 解压到本地项目的 `.agents/skills/lab-note/`，重新打开该项目会话。也可将下述 MCP 条目加入客户端的 `mcp_config.json`。[技能](https://antigravity.google/docs/skills) · [MCP](https://antigravity.google/docs/mcp/) |
| Claude Code / Claude Desktop | 本机 Claude Code 的项目技能放在 `.claude/skills/lab-note/`。Claude Desktop 可将工作台生成的 `lab-note` 条目合入 `claude_desktop_config.json` 的 `mcpServers` 后重启客户端。[Claude Code 技能](https://code.claude.com/docs/en/skills) · [Claude Desktop 本地 MCP](https://modelcontextprotocol.io/docs/develop/connect-local-servers) |
| 豆包电脑版（本地任务模式） | 将 ZIP 解压到 `lab-note/`，给任务授权访问这个目录。请它读取 `SKILL.md` 并在本机终端运行下方的连接检查。此路径要求当前模式可以运行本机 Python 并访问本机工作台。[豆包 PC 任务模式](https://open.doubao.com/apps-plugin/docs/development-tools/ai-assisted-development) |
| 字节 TRAE（本地 Agent） | 在「设置 → MCP」选择本地运行环境，手动添加工作台的 `lab-note` 配置。若客户端无法执行含空格的解释器路径，可把 `command` 设为本机可用的 `python3` 或 `python`，脚本的绝对路径仍放在单独的 `args` 项中。使用本机任务调用工具。[官方说明](https://docs.trae.cn/ide_add-mcp-servers) |
| 千问办公（QwenWork 桌面端） | 在「扩展 → 技能 → 安装技能」导入解压后的 `SKILL.md` 及随附目录，或将其放入 `~/.qwenworkcn/skills/lab-note/`。用具备本机 Python 和回环访问权限的任务做下方连接检查。[官方说明](https://help.aliyun.com/zh/qwenwork/skills-3) |
| 千问 Qwen Code | 在用户的 `~/.qwen/settings.json` 或项目的 `.qwen/settings.json` 中，将工作台配置的 `lab-note` 条目合入 `mcpServers`。进入本地受信任项目，在 `/mcp` 中确认连接。[官方说明](https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/mcp.md) |

使用技能目录时，解压完成后应能直接看到 `lab-note/SKILL.md` 和 `lab-note/scripts/lab_note_cli.py`。

## 首次连接

**原生 MCP**　打开 Lab Note「数据与备份 → AI 助手 / WorkBuddy 接入」，点击「一键复制 MCP 配置 JSON」。桌面版托盘菜单也有「复制 WorkBuddy MCP 配置」。这份配置适用于同一台电脑上的本地 MCP 客户端。包内的 `references/mcp-config.example.json` 供核对结构。应使用当前工作台生成的实际路径。保留其中的 Python 启动命令、脚本参数和环境变量，并把 `lab-note` 加入已有的服务器列表。Codex 的 `config.toml` 使用 `[mcp_servers.lab-note]`，把相同字段分别填入即可。客户端显示已连接后，可问「用 Lab Note 查看今天有几项待核对，只告诉我数量」。

**随包脚本**　在解压后的技能目录运行 `python3 scripts/lab_note_cli.py health`，Windows 可用 `py -3 scripts/lab_note_cli.py health`。如果系统找不到 Python，请使用工作台复制的 MCP 配置中 `command` 指定的解释器，传入解压后脚本的绝对路径与 `health`。让 Agent 只报告连接状态和版本即可。若使用自定义数据目录，设置本次会话的 `LAB_NOTE_DATA_DIR` 为该工作台的实际目录。若工具运行在云端，切换到能使用这台电脑的本地会话，再试同一命令。
