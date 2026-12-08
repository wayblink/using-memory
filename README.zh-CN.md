# using-memory

[English](README.md) · [中文](README.zh-CN.md)

> 给 coding agent 的跨会话记忆：模型必须遵守的规则、随时能查的事实，以及重启之后还在的操作流水。

每次新开会话都从零开始的 agent，会把你上周已经拍过板的决定重新讨论一遍，也会对你明确说过的约束视而不见。`using-memory` 给它四个去处，外加一条判断「新信息该写进哪个去处」的路由规则；底层就是一个 Markdown + JSONL 的普通 Git 仓库，你可以自己读、自己 diff，也可以挂到任何宿主上。它由 skill 和 `umem` CLI 两部分组成，另带 Codex、Claude Code、Pi 与 DeepSeek Harness 四套适配。

![DSH 侧边栏里的记忆面板](docs/images/panel.png)

*DeepSeek Harness 右侧栏的「记忆」标签：分作用域的规则、带项目标签的记忆索引，以及最近的操作记录——和 `umem load` 打印的是同一份快照。*

## 特性

- **分四层，不是一口大桶。** 必须被遵守的规则（`SPEC.md`、`spec/<repo>.md`）、只是有用的事实（`MEMORY.md`）、操作流水（`log/`）和长文档（`docs/`）各自独立。每层的加载时机和加载理由都不一样。
- **规则整份下发。** 被截断或被索引掉的规则会静默失效：agent 的表现就像这条规则不存在，而且没有任何报错。所以分作用域的规则在会话启动时整份注入，而区分 global / repo 两级作用域，目的就是让它短到可以整份注入。
- **读不读由任务决定。** 记忆不是每轮都注入。skill 明确写了触发条件（用户提到记忆、指向上文、接着做某个项目、任务依赖既有决策），也写了什么情况下不该插手。
- **日志写得足够宽。** 日志条目只做最低限度的过滤：命令、路径、commit SHA、失败、退出码都留下。但日志不是每个工具调用的转录，没查完的线索也不往长期记忆里塞。
- **带两道闸门的蒸馏。** 重复出现的日志可以变成一篇整理过的文档，但只能走 `maintain --distill` → `maintain --promote` → `upsert-doc` 三步，每一步都有一道模型判断；钩子永远不会自己写文档。
- **一个 CLI，所有界面共用。** Codex 和 Claude Code 的钩子、Pi 扩展、DSH bundle、可选的网页版，背后都是同一份 `scripts/memory_tool.py`。
- **计数器对得上账。** `umem status` 报的是 `STATS.json` 里的真实事件——会话数、日志条数、Stop 钩子的阻断次数——不估算、不编造「省了多少 token」。

## 安装

要求 Python 3.10+（这是网页版声明的下限；CLI 本身只依赖 `PyYAML`），以及你打算从哪个宿主用它。

在源码目录里，不带参数就是挂 Codex 和 Claude Code（默认值 `both`）：

```bash
./scripts/link.sh
```

也可以只挂指定的宿主：

```bash
./scripts/link.sh codex          # Codex skill，软链，改完即生效
./scripts/link.sh claude-code
./scripts/link.sh pi             # Pi 扩展 + skill 包
./scripts/link.sh dsh            # 挂 DSH 的 skill，并打印 bundle 目录
./scripts/link.sh all            # 四个一起装

./scripts/install.sh both        # Codex 和 Claude Code，复制安装
./scripts/install.sh all         # Codex、Claude Code、Pi、DSH
```

`link.sh` 通过软链读这份 checkout，所以改完 `SKILL.md`、脚本或参考文档，下次开会话就是新的。`install.sh` 是把文件复制过去，适合「宿主不该看见我的工作区」的场景；目标目录已存在时它拒绝覆盖，除非设了 `USING_MEMORY_INSTALL_FORCE=1`；复制时会排除 `.git`、`tests/` 这类只给开发用的文件。

两个脚本都会往 `~/.local/bin` 装一个 `umem` 包装脚本（用 `UMEM_BIN_DIR` 可改位置），这样你可以直接 `umem <命令>`，不必敲 `python3 <skill>/scripts/memory_tool.py <命令>`：

```bash
export PATH="$HOME/.local/bin:$PATH"   # 需要的话写进 shell profile
umem --help
```

有两个宿主的装法不一样。**Pi** 是把 `packages/pi` 链到 `<agent-dir>/extensions/umem` 和 `<agent-dir>/skills/umem`，不走 skill 目录树（见 [references/pi-integration.md](references/pi-integration.md)）。**DeepSeek Harness** 的 skill 通过 `~/.agents/skills/using-memory` 暴露，而 `packages/dsh` 那个 bundle（`umem` 工具、`/umem` 命令，加上 DSH 自己的事件钩子）要在 **插件 → 添加插件** 里填 `packages/dsh` 的绝对路径来安装（见 [references/dsh-integration.md](references/dsh-integration.md)）。

### 首次初始化

第一次安装或链接时，脚本会检查 `~/.skills/using-memory/config.yaml`（或 `USING_MEMORY_CONFIG` 指向的文件）。没有配置且终端可交互，就会启动：

```bash
umem setup
```

它会依次问记忆仓库路径、可选的 Git 远端、命名空间和机器 ID。给了远端就克隆或拉取；没给就在本地初始化一个 Git 仓库、铺好命名空间目录、写配置文件，并打印之后添加远端的命令。也可以非交互地跑：

```bash
umem setup --path ~/.memories --namespace main --machine-id local-main
umem setup --path ~/.memories --remote git@github.com:you/memories.git --namespace main --machine-id local-main
```

有些第三方 skill 安装器只复制 skill 目录、不会执行 `scripts/install.sh`，这种情况下手动跑一次 `umem setup`。自动化安装里想跳过这一步，设 `USING_MEMORY_SKIP_SETUP=1`。

全新初始化写的是保守的钩子默认值：

```yaml
logging:
  silent_summary: false
  detail_turn_interval: 20
  hard_gate:
    memory_prompt: true
    important_interval: true

session_archive:
  enabled: false
  mode: pointer
  auto_load: false
  index_events: true
```

保存的规则仍然会在会话启动时注入；静默自动摘要和会话指针归档默认关闭，需要时再打开。老配置缺这些字段时继承同一套默认值；想把某台机器的调优固定下来，就把 [examples/config.example.yaml](examples/config.example.yaml) 里的整段抄过去。

## 用法

### 什么时候读记忆

这个 skill 不是每轮都跑的钩子。出现下面几种情况才用它：用户明确问记忆相关的事；提示里出现记忆类词（记一下、偏好、上次、继续、恢复、日志、提交、构建、部署、钩子）；任务依赖持久化的偏好、决策或项目现状；或者不读就只能靠猜用户以前的选择。

打招呼、一次性的问题、简单命令、本身上下文就足够的独立编码任务，都不该触发它。真读的时候，顺序是固定的：

1. 每个已配置仓库的 `<namespace>/SPEC.md`、当前仓库的 `<namespace>/spec/<repo>.md`，以及 `<namespace>/MEMORY.md`。
2. 每个仓库的 `<namespace>/docs/index.json`；只有元数据命中的文档才会被真正读进来。
3. 主仓库的 `<namespace>/log/YYYY-MM-DD.jsonl`，默认只读今天和昨天；要更宽的窗口得显式给 `--log-days`、`--log-from` / `--log-to` 或 `--log-query`。

`<namespace>/STATS.json` 永远不进快照——它是本机计数，只有 `status` 会按需读。

### 读命令

| 命令 | 作用 |
|---|---|
| `umem load` | 打印快照：规则、长期记忆、最近的日志窗口、命中的文档。可按日期、日志窗口、文档类型、项目、主题过滤。 |
| `umem search <query>` | 在 `docs/*.md`、`MEMORY.md` 和命名空间日志里做全文搜索。`--project` / `--topic` 收窄范围，只要给了任一轴，搜索就只走日志。 |
| `umem maintain` | 修 `docs/index.json`，报告失效的 `files` 引用和损坏的日志行。`--distill` 与 `--promote` 是蒸馏流水线里只读的两步。 |
| `umem stats` | 统计日志和 `MEMORY.md` 里的标签分布。 |
| `umem status` | 基于 `STATS.json` 的累计面板。 |
| `umem export` | 导出 Markdown 摘要到 stdout 或 `--dest FILE`。 |

### 写命令

| 命令 | 作用 |
|---|---|
| `umem write-log` | 追加一条 JSONL 日志。必填 `--date --tag --text`；`--project` / `--topic` 不给会自动路由。 |
| `umem write-memory` | 追加一条 `MEMORY.md` 条目——`fact`、`decision` 或 `lesson`，可带一个或多个项目。 |
| `umem write-preference` | 追加一条规则。`--scope global` 写 `SPEC.md`，`--scope <repo>` 写 `spec/<repo>.md`，`--scope auto` 读当前 Git 仓库名。 |
| `umem update-preference` | 按行号原地改写一条规则；`--expect` 会在该行自你上次读过之后被改动时拒绝执行。 |
| `umem remove-preference` | 按行号删除一条规则，同样有 `--expect` 保护。 |
| `umem upsert-doc` | 写一篇 `docs/*.md` 并更新 `index.json`；`[[log:YYYY-MM-DD#L<n>]]` 回链会合并进去。 |
| `umem remove-doc` | 删掉一篇文档**和**它的索引条目；`--dry-run` 可预览。撤销靠 `git checkout -- docs/<rel>`。 |
| `umem setup` | 写本机配置。 |

所有命令都接受 `--config` 和 `--json`。参数拿不准时以 `umem <命令> --help` 为准，完整参数表在 [references/cli-reference.md](references/cli-reference.md)。

### 钩子

共享适配层 `scripts/hooks/memory_hook_common.py` 通过 `~/.claude/settings.json` 接 Claude Code，通过 `~/.codex/hooks.json` 接 Codex。两边调的是同一个 `run()`，所以钩子逻辑改一次，两个宿主同时生效。

| 事件 | 行为 |
|---|---|
| **SessionStart** | 注入记忆协议提醒、分作用域规则的紧凑摘要；到点的话再附上蒸馏候选。 |
| **UserPromptSubmit** | 提示里出现记忆关键词就置一个当轮标志，并在置位时输出提醒。不影响会话级计数器。 |
| **PostToolUse** / **PostToolBatch** | 维护 `important_events` 与 `memory_written` 两个标志。 |
| **Stop** / **SubagentStop** | 分层节流。`stop_hook_active` 时直接返回 `{}`。最后一条消息里已经包含记忆写入则放行。否则从 transcript 里数真实的人类回合，在硬闸门触发、或距上次写入的增量达到 `logging.detail_turn_interval`（默认 `20`）时阻断一次，并给一句短理由。静默的 `level=summary` 追加只在 `logging.silent_summary: true` 时发生；`session_archive.enabled: true` 会往 `<namespace>/sessions/index.jsonl` 追加一条冷指针。 |
| **PreCompact** | 已停用。早期阻断上下文压缩会导致流水线挂住；现在处理函数无条件返回 `{}`，新装不要再接这个事件。 |

阻断理由特意写得很短（约 200 字符）——它是让模型去调 `write-log` 的扳机，不是复述自己工具历史的地方。

Codex 这边先打开功能开关：

```toml
[features]
codex_hooks = true
```

然后在 `~/.codex/hooks.json` 里把 `SessionStart`、`UserPromptSubmit`、`PostToolUse`、`Stop` 指向 `~/.codex/skills/using-memory/scripts/hooks/codex_memory_hook.py`。Claude Code 这边，`SessionStart` 指向 `claude_session_start_hook.py`（这样启动时既有 `using-superpowers` 也有 `using-memory`），`UserPromptSubmit`、`PostToolUse`、`PostToolBatch`、`ConfigChange`、`Stop` 指向 `claude_memory_hook.py`。都不要加 `PreCompact`。完整的 JSON 示例和冒烟方法在 [references/machine-setup.md](references/machine-setup.md)。

如果拉下来的更新动了钩子行为，重启宿主之前先重跑 `./scripts/link.sh` 或 `./scripts/install.sh both`——复制安装不会自动拿到新的辅助脚本。

### 网页版（可选）

`web/` 是一个独立的 FastAPI 服务，读同一个仓库、同一份 `config.yaml`。上方截图里的面板来自 DSH bundle；网页版让你在普通标签页里看到同一份数据：

```bash
cd web
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
memory-web --open          # http://127.0.0.1:8765
```

页面有：`/` 面板，`/logs` 日志（可按标签、级别、来源、项目、主题过滤），`/search?q=…` 搜索，`/docs` 文档（按类型和格式过滤），以及单篇文档的编辑、原文和下载路由。同一个进程还暴露 `/api/v1`：`POST` 写日志、记忆、规则、文档，`GET load`、`search`、`health`——`remote.endpoint` 转发的就是这套接口。配了 `remote.token` 之后，非回环地址访问 `/api/v1` 必须带 `Authorization: Bearer <token>`；回环调用豁免，本地 CLI 转发不受影响。

## 配置

`umem` 按这个顺序找配置：

1. `USING_MEMORY_CONFIG` 指向的路径。
2. `~/.skills/using-memory/config.yaml`。

两者都没有时，`load` 进入 `no_memory` 模式并提示需要初始化；写命令仍然要求存在可写的主根。最小配置长这样：

```yaml
version: 1
memory_roots:
  - path: /absolute/path/to/memory-repo
    role: primary
    writable: true
    namespace: main
    machine_id: local-main
    priority: 100

defaults:
  read_today: true
  read_yesterday: true
  load_docs_on_demand: true
```

有两个地方特别容易写错。`path` 是**包含**命名空间目录的父目录：`path: ~/.memories` 配 `namespace: main`，而不是 `path: ~/.memories/main`——后者会被写命令拒绝，免得拼出 `main/main/log/`。另外默认只有主根可写，其他根是只读上下文，这正是团队共享仓库该有的样子。

可选的 HTTP 后端：

```yaml
remote:
  endpoint: http://127.0.0.1:8765
  token: change-me
```

配了 `remote.endpoint` 之后，`load`、`search`、`write-log`、`write-memory`、`write-preference`、`upsert-doc` 会先打 `/api/v1`。规则编辑（`update-preference` / `remove-preference`）只走本地，且在有远端时拒绝执行。连接失败、超时、HTTP 5xx 会退回本地文件并在 stderr 警告；HTTP 4xx 直接当命令错误。注意这跟 `umem setup --remote` 是两件事，后者是同步仓库用的 Git 地址。

带注释的完整示例在 [examples/config.example.yaml](examples/config.example.yaml)。

## 实现说明

### 四层记忆

| 层 | 内容 | 文件 | 生命周期 |
|---|---|---|---|
| 全局规则 | 在所有项目里都适用的约束——模型必须**遵守**的 | `<namespace>/SPEC.md` | 精挑，极窄 |
| 仓库规则 | 只在一个仓库里适用的约束 | `<namespace>/spec/<repo>.md` | 精挑，极窄 |
| 知识 | 稳定事实、已确认的决策、经验教训——模型**检索**的 | `<namespace>/MEMORY.md` | 精挑，窄 |
| 操作 | 按时间顺序发生的事 | `<namespace>/log/YYYY-MM-DD.jsonl` | 只追加，宽 |

长文档（`docs/*.md`）是第五个存放处，但不是快照的第五层：`docs/index.json` 每次都读，文档本身只在任务命中索引时才读。项目结构快照——按项目维护的文件索引——曾经也在这里，现在拆到了独立的 skill `using-anatomy`。

知识文件和两份规则文件的区别，不在于写的是什么，而在于**什么时候必须生效**。规则必须在问题出现之前就已经生效，所以整份下发；知识可以压成标题列表、按需打开，因为缺失最多只影响当时那一轮。判断一条新信息该写哪里，也用同一把尺子：写错会让每一轮都受影响的，是规则；只会误导一轮的，是知识。把某个仓库专属的规则写进 `SPEC.md`，等于让其他所有项目在每一轮都替它付代价。

### 记忆仓库结构

仓库根只是 Git checkout，记忆文件从 `<namespace>/` 开始：

```text
memory-repo/
+-- main/
    +-- SPEC.md                  # 全局规则
    +-- spec/
    |   +-- project-alpha.md     # 单个仓库的规则
    +-- MEMORY.md
    +-- STATS.json               # 本机计数，不自动加载
    +-- docs/
    |   +-- index.json
    |   +-- writing-rules.md
    +-- log/
        +-- 2026-05-06.jsonl
```

`namespace` 是单层路径段，缺省为 `main`。多台机器共用一个 Git 仓库时，取一个稳定的值——用户名、机器 ID、环境名都行。`docs/index.json` 记着每篇文档的标题、类型、标签、修改时间和关联项目，这是「不注入文档也能按需加载」的前提。

### 一条日志长什么样

一行一个 JSON 对象：

```json
{"ts":"2026-05-06T18:30:00+08:00","date":"2026-05-06","tag":"lesson","level":"summary","source":"user","text":"insight sentence","confidence":8,"files":["deploy.py"],"project":"using-memory","topic":"hooks"}
```

`text` 才是条目本体。`operation`、`build`、`deploy`、`test`、`debug`、`fix`、`decision` 这类标签下，它应当是一小篇 Markdown：`## 标题`、`Context`、`Operations`、`Result`、`Decisions` / `Open` 五段，`level=detail` 写 800–3000 字符，`level=summary` 写 300–800。只有一句话的条目通常意味着上下文、操作或结果被省掉了，三天后就是废纸。失败和被跳过的步骤必须明确写进 `Result`：一条隐瞒失败的日志比没有日志更糟，因为下一个会话会信它。

`files` 是索引不是正文：一个文件一项、放 JSON 数组。把多个路径拼成一个字符串会让 `maintain` 的失效引用检测失灵。

### 日志的两个轴

每条日志都可以带 `project` 和 `topic` 两个可选轴，都是小写 `[a-z0-9._-]`、1–64 字符：

- `project` 从 cwd 目录名自动路由，退化时取第一个 `--files` 路径的父目录名。
- `topic` 从文本关键词自动路由（`hook`、`build`、`deploy`、`test` 等）；`commit` / `deploy` / `release` / `build` / `test` 这几个标签直接短路成自身。

两个字段只在有值时写，老条目不会被 null 污染。过滤是「同轴 OR、异轴 AND」：

```bash
umem load --project spark-ann
umem load --project spark-ann --topic build
umem search "regression" --project spark-ann
```

`search` 只要带任一轴就会收窄到只搜日志，因为文档和 `MEMORY.md` 目前还不带这两个字段。

### 从日志到文档：蒸馏流水线

把日志提拔成文档，是唯一一条从操作记录里长出新文档的路径，它分三步、两道闸门：

```text
log/*.jsonl --[1] distill--> 候选桶 --[2] promote--> 提示词 --[3] upsert-doc--> docs/*.md
```

1. `maintain --distill` 按 `(topic, 标签族)` 给日志分组，返回候选桶，可用 `--min-entries`、`--min-days` 过滤。只读。
2. `maintain --promote TOPIC[/FAMILY]` 重新完整读取源条目，输出一段给 subagent 的综述提示词。只读。
3. `upsert-doc` 是唯一会写的阶段，它会把 `[[log:YYYY-MM-DD#L<n>]]` 回链合并进 `## Related log entries` 一节。

**闸门 A** 是主会话判断这批候选值不值得派出去；**闸门 B** 是 subagent 判断综述出来的东西到底成不成篇——不成篇就什么都不写。已被回链引用的日志条目不会再进候选桶，所以同一批内容不会被提拔两次。钩子会在会话启动和结束时跑一次廉价的只读 distill 检查，当 `cumulative_human_turns` 又走过 100 回合、或距上次注入超过一天时，把候选摘要注入进来。

### 健康面板

`STATS.json` 是事件驱动出来的，不是估出来的：每个计数器都来自一次钩子调用或一条写命令。

```bash
umem status            # 人看的
umem status --json     # 原始字典
```

它报 `sessions`、`log_entries_user` / `log_entries_auto`、`stop_blocks`、`stop_throttled_passthrough`、`precompact_blocks`、`cumulative_human_turns`，以及蒸馏相关的时间戳。真正有用的是这个派生比值：

```text
stop_block_ratio = stop_blocks / (stop_blocks + stop_throttled_passthrough)
```

比值偏高说明模型被打断得太频繁——调大 `logging.detail_turn_interval`，或者收窄 `logging.hard_gate`；接近 0 说明钩子基本在放行。这个比值只用来诊断，不是性能结论：系统看得见自己注入了什么、拦了什么，但对真实 API 的 token 数一无所知，所以它从不报「省了多少百分比」。

Claude Code 侧还有 `~/.claude/commands/memstatus.md`，提供 `/memstatus` 斜杠命令：跑一遍面板，然后让模型给三段式解读——发生了什么、比值说明什么、下一步做哪一件具体的事。

## 延伸阅读

- [SKILL.md](SKILL.md)——运行时入口，也是给模型看的正式指令。
- [references/repo-layout.md](references/repo-layout.md)——仓库结构、文件职责、标签约定。
- [references/startup-and-write-rules.md](references/startup-and-write-rules.md)——加载顺序、文档匹配、写入路由、失败降级。
- [references/log-entry-examples.md](references/log-entry-examples.md)——一条好日志和一条坏日志对照。
- [references/distillation.md](references/distillation.md)——标签族、回链语义、钩子触发、subagent 提示词。
- [references/cli-reference.md](references/cli-reference.md)——全部参数。
- [references/machine-setup.md](references/machine-setup.md)——Codex、Claude Code、Pi 的安装、新机器初始化和冒烟测试。
- [references/pi-integration.md](references/pi-integration.md) 与 [references/dsh-integration.md](references/dsh-integration.md)——两个扩展包。
- [web/README.md](web/README.md)——页面、架构、API 转发行为。
- [examples/memory-repo/](examples/memory-repo/)——示例记忆库内容。

## 开发

skill 的版本号在 `version.txt`（当前 4.1.0），网页版侧栏那个版本标签就是读它；DSH 和 Pi 两个包各自在 `package.json` 里单独计版本。

```bash
.venv/bin/python -m pytest -q; echo EXIT:$?
```

以退出码为准，别只看摘要行。web/API 那套测试跑在 FastAPI 的 `TestClient` 上，所以 Starlette 的弃用告警会在行为正常的情况下也打出来。DSH bundle 有自己的一套纯函数测试——argv 拼装、配置块选择、快照渲染，以及写入闸门的闩锁：

```bash
node --test packages/dsh/test
```

日常改动用 `link.sh` 在 checkout 上干活；只有在想要「一份已知好状态的快照」时才用 `install.sh`。

## License

MIT。`packages/dsh` 和 `packages/pi` 在 `package.json` 里声明了它；仓库目前还没有顶层 `LICENSE` 文件。
