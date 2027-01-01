# LabNexus

**LabNexus** 是一款基于 **Tauri v2 (Rust)** 与 **React 19 (TypeScript)** 构建的原生桌面端远程 JupyterLab 客户端与科学计算 AI Agent 工作台。它专为连接远程算力集群、内网 GPU 服务器以及本地科学计算环境而设计，将多标签页 Notebook/代码编辑、SSH/SOCKS5 隧道穿透、远程终端与支持 MCP 协议的 ReAct 智能体深度融合在轻量级原生桌面应用中。

> **Current Version**: `v0.11.0`

### v0.11.0 更新

- 打开 AI 助手或切换 Notebook 时，自动恢复当前笔记本最近更新的对话。点击对话标题可查看全部历史。
- 详细变更见 [v0.11.0 版本说明](docs/releases/v0.11.0.md)。

### v0.10.0 更新

- AI 助手支持按模式设置执行轮数，实时显示进度。达到上限或检测到重复操作时自动暂停，可一键继续。
- 详细变更见 [v0.10.0 版本说明](docs/releases/v0.10.0.md)。

### v0.9.0 更新

- AI 助手新增审核、增强和自动三种模式，默认使用增强模式。支持按任务授权和撤销最近的 AI 编辑。
- 详细变更见 [v0.9.0 版本说明](docs/releases/v0.9.0.md)。

### v0.8.1 更新

- 修复分屏运行代码时 Notebook 工具栏偶尔抖动的问题。
- 详细变更见 [v0.8.1 版本说明](docs/releases/v0.8.1.md)。

### v0.8.0 更新

- 支持左右并排编辑两个 Notebook。每栏都有独立的标签页，可移动标签、调整栏宽或合并回单栏。
- 详细变更见 [v0.8.0 版本说明](docs/releases/v0.8.0.md)。

### v0.7.26 更新

- 打开多个 Notebook 时，顶部标签栏会用加粗标题和蓝色背景突出当前标签。
- 详细变更见 [v0.7.26 版本说明](docs/releases/v0.7.26.md)。

### v0.7.25 更新

- 修复切回 Notebook 标签页时跳到顶部的问题，恢复切换前的光标或阅读位置。
- 详细变更见 [v0.7.25 版本说明](docs/releases/v0.7.25.md)。

### v0.7.24 更新

- 修复从终端切换到 Notebook 再切回时，光标向前偏移到 Shell 提示符内的问题。
- 详细变更见 [v0.7.24 版本说明](docs/releases/v0.7.24.md)。

### v0.7.23 更新

- 点击 Notebook 目录中的标题时，所选标题会对齐到可视区域顶部，包括同一单元格内的不同标题和文末标题。
- 详细变更见 [v0.7.23 版本说明](docs/releases/v0.7.23.md)。

### v0.7.22 更新

- 点击 Notebook 单元格左侧的蓝条，可分别折叠或展开代码和输出。鼠标移入输出区域时，左侧会显示折叠或展开箭头。
- 详细变更见 [v0.7.22 版本说明](docs/releases/v0.7.22.md)。

### v0.7.21 更新

- AI 边栏支持在回复期间追加消息。同一会话中的消息按提交顺序自动执行，停止或出错后可手动继续。
- 详细变更见 [v0.7.21 版本说明](docs/releases/v0.7.21.md)。

### v0.7.20 更新

- 退出应用时会列出未保存的 Notebook 和文本文件，可选择全部保存、不保存或取消退出。
- 详细变更见 [v0.7.20 版本说明](docs/releases/v0.7.20.md)。

### v0.7.19 更新

- 右侧 Agent 面板在新会话首轮回复完成后，使用本轮模型自动生成简短标题。
- 详细变更见 [v0.7.19 版本说明](docs/releases/v0.7.19.md)。

### v0.7.17 更新

- 在左侧文件浏览器中，将鼠标悬停在文件名上即可查看完整路径、文件大小、创建时间和修改时间。
- 详细变更见 [v0.7.17 版本说明](docs/releases/v0.7.17.md)。

### v0.7.16 更新

- 新增 Google Colab 登录和运行时管理，支持在已有 TLJH 连接中使用用户名和密码重新登录。
- 切换服务器时隐藏其他服务器的连接错误，修复无法读取已保存凭据时覆盖连接配置的问题。
- 详细变更见 [v0.7.16 版本说明](docs/releases/v0.7.16.md)。

### v0.7.15 更新

- 双击顶部菜单栏的空白区域或中央标志可最大化窗口，再次双击可恢复原来的窗口大小。
- 详细变更见 [v0.7.15 版本说明](docs/releases/v0.7.15.md)。

### v0.7.14 更新

- 修复 macOS 钥匙串迁移时清理旧条目会误删新建 Touch ID 凭据的问题。
- 详细变更见 [v0.7.14 版本说明](docs/releases/v0.7.14.md)。

### v0.7.13 更新

- 启动时恢复的 Notebook 会等待对应的 Jupyter 服务器连接成功，再自动加载。加载失败时会显示原因并提供重试入口。
- 详细变更见 [v0.7.13 版本说明](docs/releases/v0.7.13.md)。

### v0.7.12 更新

- Notebook 重连时若 Jupyter 服务器不可用，会提示先恢复服务器连接。
- 详细变更见 [v0.7.12 版本说明](docs/releases/v0.7.12.md)。

### v0.7.11 更新

- 启动时恢复上次打开的 Notebook 标签页。
- 合并同一服务器的钥匙串凭据，按需读取 AI API Key，macOS 签名版支持 Touch ID。
- 详细变更见 [v0.7.11 版本说明](docs/releases/v0.7.11.md)。

### v0.7.10 更新

- Notebook 断开连接后点击「重启内核」时，会提示先重新连接。
- 详细变更见 [v0.7.10 版本说明](docs/releases/v0.7.10.md)。

### v0.7.9 更新

- Notebook 支持「另存为」，可将当前编辑内容保存到同一 Jupyter 服务器的新路径，并自动打开副本。
- 详细变更见 [v0.7.9 版本说明](docs/releases/v0.7.9.md)。

### v0.7.8 更新

- 拖动 Notebook 单元格左侧的手柄即可调整顺序，插入线会标出松开后的位置。
- 详细变更见 [v0.7.8 版本说明](docs/releases/v0.7.8.md)。

### v0.7.7 更新

- Notebook 工具栏在中间栏宽度不足时自动切换为图标，拉宽后恢复文字。
- 详细变更见 [v0.7.7 版本说明](docs/releases/v0.7.7.md)。

### v0.7.6 更新

- Notebook 正文支持嵌套章节折叠。保存 Notebook 时，折叠状态写入与 JupyterLab 兼容的单元格元数据。
- 修复在 Notebook 中使用中文输入法编辑 Markdown 标题时，焦点可能跳到其他单元格的问题。
- 详细变更见 [v0.7.6 版本说明](docs/releases/v0.7.6.md)。

### v0.7.5 更新

- 应用会记住大纲编号按钮的上次状态，重新打开后在左侧目录和 Notebook 正文中恢复。
- 详细变更见 [v0.7.5 版本说明](docs/releases/v0.7.5.md)。

### v0.7.4 更新

- AI 历史会话支持按轮删除，ChatGPT 订阅设置支持调整等待下一段回复的超时。
- 详细变更见 [v0.7.4 版本说明](docs/releases/v0.7.4.md)。

### v0.7.3 更新

- 修复远程 AI 长回复在持续接收数据时仍被截断的问题。每次收到新数据后，读取超时会重新计时。
- 详细变更见 [v0.7.3 版本说明](docs/releases/v0.7.3.md)。

### v0.7.2 更新

- 修复 AI 右边栏历史消息无法选中文字的问题，可拖选并复制用户提问和助手回复中的文字。
- 详细变更见 [v0.7.2 版本说明](docs/releases/v0.7.2.md)。

### v0.7.1 更新

- 修复 AI 聊天输入法确认候选词时误发送，以及 ChatGPT 拒绝 Notebook 工具名导致请求失败的问题。
- 详细变更见 [v0.7.1 版本说明](docs/releases/v0.7.1.md)。

### v0.7.0 更新

- 修复 ChatGPT 登录后模型列表可能因超时而为空的问题，支持在设置页查看错误原因并重新加载。
- 详细变更见 [v0.7.0 版本说明](docs/releases/v0.7.0.md)。

### v0.6.19 更新

- 点击目录右上角的编号按钮，可在左侧目录与 Notebook 正文中同步显示或隐藏标题层级序号。
- 详细变更见 [v0.6.19 版本说明](docs/releases/v0.6.19.md)。

### v0.6.18 更新

- 文件浏览器将服务器名称与四个操作图标合并为一行，可切换列表视图、选择排序字段、反转排序方向和调整目录与文件的排列方式。
- 详细变更见 [v0.6.18 版本说明](docs/releases/v0.6.18.md)。

### v0.6.17 更新

- 文件浏览器支持在紧凑列表和详细列表之间切换，保留目录展开状态和当前排序。
- 详细列表按列显示文件名、大小和修改时间，点击列标题可排序，再次点击可反转顺序。
- 详细变更见 [v0.6.17 版本说明](docs/releases/v0.6.17.md)。

### v0.6.16 更新

- 文件浏览器新增详细列表，可查看文件大小和最后修改时间。
- 支持按文件名、修改时间或大小升降序排列，并可选择目录优先、文件优先或混合排序。
- 详细变更见 [v0.6.16 版本说明](docs/releases/v0.6.16.md)。

### v0.6.15 更新

- 从远程终端侧栏新建会话后，列表会立即显示新终端并结束加载，无需切换侧栏。
- 详细变更见 [v0.6.15 版本说明](docs/releases/v0.6.15.md)。

### v0.6.14 更新

- Notebook 显示和复制纯文本输出时会过滤终端控制序列，修复 pip 安装日志中出现方块和控制码的问题。
- 详细变更见 [v0.6.14 版本说明](docs/releases/v0.6.14.md)。

### v0.6.13 更新

- 从标签栏或终端面板新建终端时，Shell 会直接进入当前服务器文件浏览器选中的子目录。
- 详细变更见 [v0.6.13 版本说明](docs/releases/v0.6.13.md)。

### v0.6.12 更新

- 远程终端在首次连接和重连后会同步实际行列数，修复因远端换行位置与窗口不一致而出现的光标错位，尤其是在编辑含中文的长命令时。
- 详细变更见 [v0.6.12 版本说明](docs/releases/v0.6.12.md)。

### v0.6.11 更新

- Notebook 工具栏支持临时切换内核，可在选择时或稍后将当前内核保存为文件的默认内核。
- 详细变更见 [v0.6.11 版本说明](docs/releases/v0.6.11.md)。

### v0.6.10 更新

- 打开 Notebook 时，自动匹配远端 Jupyter 已注册的内核；多个 Python 环境可选时，可手动选择并随文件保存。
- 详细变更见 [v0.6.10 版本说明](docs/releases/v0.6.10.md)。

### v0.6.9 更新

- 刷新左侧文件浏览器时，保留目录的展开状态并更新已展开目录的内容。
- 左右边栏都关闭时，Notebook 内容铺满中间编辑区。
- 详细变更见 [v0.6.9 版本说明](docs/releases/v0.6.9.md)。

### v0.6.8 更新

- Notebook 的 PNG、JPEG 和 SVG 输出支持独立缩放。
- 恢复 Markdown 预览中的有序列表序号和无序列表圆点。
- 详细变更见 [v0.6.8 版本说明](docs/releases/v0.6.8.md)。

### v0.6.7 更新

- 修复双击 Notebook 底部最后一个 Markdown 单元格后末行被遮挡的问题。
- 改进 Markdown 行内 LaTeX 公式的渲染，兼容公式两端的空格。
- 详细变更见 [v0.6.7 版本说明](docs/releases/v0.6.7.md)。

### v0.6.6 更新

- 修复 Notebook 中文粗体和 LaTeX 公式的显示。
- 详细变更见 [v0.6.6 版本说明](docs/releases/v0.6.6.md)。

### v0.6.5 更新

- 后台检测 SSH 和 SOCKS5 连接是否断开，服务器列表会同步状态并显示重新连接按钮。
- 详细变更见 [v0.6.5 版本说明](docs/releases/v0.6.5.md)。

### v0.6.4 更新

- Notebook 的 HTML 输出会根据内容调整高度，表格按可用宽度换行，输出背景随主题切换。
- 详细变更见 [v0.6.4 版本说明](docs/releases/v0.6.4.md)。

### v0.6.3 更新

- 左侧服务器列表用插头图标表示重新连接，用拔出插头图标表示断开连接。
- 详细变更见 [v0.6.3 版本说明](docs/releases/v0.6.3.md)。

### v0.6.2 更新

- Notebook 内容区可独立缩放，支持工具栏、快捷键和 macOS 触控板双指捏合。
- 详细变更见 [v0.6.2 版本说明](docs/releases/v0.6.2.md)。

### v0.6.1 更新

- 可在服务器列表编辑连接配置，保存后在下次连接时生效。
- 修复服务器断开后无法关闭 Notebook 标签的问题。
- 详细变更见 [v0.6.1 版本说明](docs/releases/v0.6.1.md)。

### v0.6.0 更新

- 支持直接使用 `~/.ssh/config` 中的主机别名连接 Jupyter，也可在远程 Python 或 Conda 环境中一键启动并连接 Jupyter。
- 详细变更见 [v0.6.0 版本说明](docs/releases/v0.6.0.md)。

### v0.5.1 更新

- 修复 Notebook 单元格已有输出但左侧执行序号仍为空的问题。
- 详细变更见 [v0.5.1 版本说明](docs/releases/v0.5.1.md)。

### v0.5.0 更新

- AI 设置默认使用 `deepseek-flash` 和 Responses API，统一模型与思考模式配置，完善流式输出和多轮工具调用。
- 新增 ChatGPT 登录与多账号管理，可通过符合条件的订阅使用授权模型，并查看用量入口。
- 新增 AI 独立代理，API Key 与 ChatGPT 分别配置系统代理、手动代理或直连，支持 HTTP / HTTPS / SOCKS5 / SOCKS5H 和连接测试。
- 详细变更与使用说明见 [v0.5.0 版本说明](docs/releases/v0.5.0.md) 及下方 AI 配置章节。

---

## 核心特性 (Key Features)

### 1. 混合 Jupyter 连接与内网穿透 (Hybrid Connectivity & Proxy Tunneling)
- **远程服务器管理**：支持连接标准 Jupyter Server（Token 认证）与 JupyterHub / TLJH（用户名 + 密码登录），支持一键重连、断开与服务重启。
- **全链路 SOCKS5 / SSH `-D` 代理支持**：连接 Jupyter 时可填写 `~/.ssh/config` 中的 Host 别名，由 LabNexus 自动启动 SSH 隧道，也可填写已有的 SOCKS5 代理。REST API、Kernel WebSocket（含 TLS）与 Terminal WebSocket 均使用该代理。
- **远程 Jupyter 一键启动**：在连接面板选择「通过 SSH 启动」，填写 SSH 别名和可选的远端 Python 路径，例如 `~/miniconda3/envs/research/bin/python`。远端 Linux 或 macOS 的该环境需已安装 Jupyter。LabNexus 使用远端回环地址和随机端口启动并连接服务，停止连接时回收该次启动的进程。
- **本地 Jupyter 自动检测与托管**：自动探测本机 `jupyter lab` / `jupyter notebook` 环境，支持一键以随机空闲端口启动本地服务，并在断开或退出时自动回收进程。
- **系统级凭据安全存储**：在 macOS 下自动将远程服务器 Token/密码与 AI API Key 托管至系统钥匙串（**macOS Keychain**），落盘配置文件自动脱敏并限制为 `0600` 权限。

### 2. 多标签页 IDE 工作台 (Multi-Tab Scientific Workbench)
- **交互式 Notebook 编辑器 (`.ipynb`)**：
  - 基于 **CodeMirror 6** 的 Python / Markdown 语法高亮编辑器；
  - 完整支持 `stream`、`execute_result`、`display_data`（PNG / JPEG / SVG 图像、HTML 表格、LaTeX 公式）与 ANSI 错误堆栈渲染；
  - 长输出自动折叠（展开全部 / 一键复制输出）、单元格增删/上下移动/类型切换、单步运行、全部运行、中断/重启内核、一键清除所有输出；
  - 自动解析 Markdown 标题生成 **目录大纲（Table of Contents）**，点击即可平滑定位至目标单元格。
- **多格式文件查看与编辑**：
  - **代码与配置文件**：支持 `.py`、`.sh`、`.yaml`、`.toml`、`.txt` 等文本文件的在线编辑与 `Cmd/Ctrl + S` 保存、自动换行切换；
  - **JSON 工具**：支持在线编辑、语法校验与一键格式化（Format JSON）；
  - **Markdown 文档**：支持源码编辑与渲染预览双模式切换；
  - **数据表格 (`.csv` / `.tsv`)**：自动解析分隔符并以冻结表头的结构化数据表预览，同时支持切换查看原始文本；
  - **远程图像查看器**：通过后端二进制读取与 Base64 Data URL 转换，支持在 SOCKS5 代理或鉴权环境下直接预览远程服务器上的 `.png` / `.jpg` / `.svg` / `.webp` / `.gif` 图像。
- **远程文件资源管理器**：支持目录懒加载、内联新建 Notebook / 空文件 / 文件夹、内联重命名与二次确认删除。
- **远程终端 (`xterm.js`)**：支持多终端会话并发管理、窗口尺寸自适应（`ResizeObserver`）以及随工作台明暗主题实时同步终端配色。

### 3. ReAct 科学计算 AI Agent 与 MCP 生态
- **混合大模型策略 (Hybrid LLM Strategy)**：
  - **远程 API（OpenAI / DeepSeek 兼容）**：默认使用 **Responses API**，原生支持 `deepseek-flash`（DeepSeek V4.1 Flash）与 `gpt-6.1-sol`：
    - 统一模型字段，按模型能力设置思考模式和深度；保留 Chat Completions 供旧服务兼容。
    - 适配文本、推理摘要 / DeepSeek 推理文本、并行函数调用和 Token 用量的流式事件。
    - 本地保存并回传完整 Responses 输出条目，包括加密推理与消息 phase，维持工具调用多轮上下文；按模型和接口地址隔离回传。
    - 使用 `store: false` 和完整本地历史实现无状态接续；失败、截断或缺失完成事件时不会执行部分工具调用。
  - **本地模型（Ollama / llama.cpp）**：支持本地模型推理、工具调用能力自适应降级，以及远程/本地服务商之间的 **指数退避重试 + 熔断器（Circuit Breaker）自动容错切换**。
- **内置科学计算工具与外部 MCP 扩展**：
  - 内置 Notebook 单元格读写、远程内核代码执行、远程文件读写等工具；
  - 支持挂载外部 **MCP (Model Context Protocol)** 服务器（支持 `stdio` 与 `Streamable HTTP` 传输协议），保存配置时自动连接并发现工具。
- **分级安全护栏 (Risk-Aware Tool Approval)**：
  - 工具调用按风险等级（`safe` / `compute` / `mutation` / `sensitive` / `high` / `critical`）分类；
  - 输入框左下角可切换执行模式。新会话默认使用**增强模式**，允许 AI 在目标 Notebook 中新增、修改单元格和保存整个文档。**自动模式**还允许删除单元格。**审核模式**下这些操作都需授权。模式随消息提交，切换后不改变已提交任务。
  - 三种模式均允许查看目录和单元格（含源码和部分输出）。普通 Python 代码在当前内核运行，首次需授权。选择「本次任务允许」只覆盖这条消息内的同类调用，选择「本次会话允许」可跨消息复用。授权按模式、服务器、Notebook、内核、工具类别及文件路径区分。高风险代码、重启内核和外部 MCP 工具逐次确认。风险识别依赖启发式规则，无法隔离 Python 对文件和网络的访问。
  - 「撤销 AI 编辑」可恢复最近一次任务连续编辑前的单元格。手动修改、运行输出变化或关闭编辑器后该快照失效。撤销后需保存才能写回文件，内核状态和外部文件不受影响。
- **执行轮数与暂停**
  - 在 AI 设置的「可靠性」页分别设置审核、增强和自动模式的最大执行轮数，默认值为 20、50 和 100，范围为 1–500。每轮是一次模型决策，可包含多个工具调用。助手顶部显示当前轮数和上限。
  - 用完轮数或连续三次出现相同的工具调用与结果（含一至三轮的重复序列、重复报错）时，助手会在本轮结束后暂停。点击「调整轮数上限」可以修改并保存设置。
  - 「继续执行」沿用原会话、Notebook 和模式，从最新工具结果继续，按最新设置重新计轮。单次及任务授权需要重新确认。暂停入口仅在当前应用进程中保留。后续消息会等待当前任务完成。选择「结束任务」后，如有排队消息，可手动恢复队列。
- **AI 消息队列**
  - Agent 回复期间，按 Enter 或点击“加入队列”可追加消息。同一会话按提交顺序逐条执行，每条消息使用提交时选中的 Notebook 上下文。可在输入框上方移除待执行消息。
  - 切换会话或收起边栏后，队列继续执行。停止任务或遇到错误时，剩余消息会暂停，点击“继续执行”可恢复。退出应用后不会保留待执行消息。
  - 支持随时取消正在运行的 Agent 任务，并可一键联动向远程 Jupyter 内核发送中断信号（`Stop Agent & Interrupt Kernel`）。
- **科学工作流技能 (Skills)、领域知识库 (Knowledge Base) 与审计追踪 (Traces)**：
  - 内置科研数据分析、代码调试等结构化工作流技能（支持 `/skill_id` 快捷调用）；
  - 内置基于 SQLite 的本地领域知识库（支持中英文分词检索与可信度分级注入）；
  - 完整记录每次 ReAct 执行的步骤时间线、输入/输出 Token 消耗、思维链字符数与耗时，并对日志中的敏感凭据自动脱敏。

### 4. 现代化 UI、主题与双语国际化
- **统一视觉语言**：全工作台采用 `lucide-react` 矢量图标体系、可折叠手风琴侧边栏（Accordion）与底部实时内核/单元格遥测状态栏。
- **双主题与快捷键自定义**：内置 **JupyterLab Light（浅色）** 与 **JupyterLab Dark（深色）** 主题，支持自定义运行单元格快捷键。
- **中英文双语界面 (`zh-CN` / `en`)**：在 **设置 → 全局设置 → 界面语言（Settings → Global Settings → Interface language）** 中可即时切换简体中文或 English，首次启动自动匹配系统语言。

---

## 系统架构 (Architecture)

```mermaid
flowchart LR
  subgraph Frontend["React 19 + TypeScript Workbench"]
    UI["WorkbenchLayout / Tabs / StatusBar"]
    NB["NotebookEditor & FileViewer (CodeMirror 6)"]
    TERM["TerminalPanel (xterm.js)"]
    AGENT_UI["AgentChatPanel / Modals / Settings"]
  end

  subgraph Backend["Tauri v2 Rust Core (src-tauri)"]
    IPC["Tauri IPC Commands & Events"]
    JUP["Jupyter Client / Kernel WS / Terminal WS"]
    LOCAL["Local Jupyter Spawner & Detector"]
    ENGINE["ReAct Agent Engine & Session Store"]
    LLM["Unified LLM Client (DeepSeek / OpenAI / Ollama)"]
    MCP["Builtin Tools & External MCP Client"]
    KB["SQLite Knowledge & Audit Trace Store"]
  end

  Frontend <-->|"Tauri IPC / Stream Events"| IPC
  IPC --> JUP
  IPC --> LOCAL
  IPC --> ENGINE
  ENGINE --> LLM
  ENGINE --> MCP
  ENGINE --> KB
  JUP <-->|"HTTP / WebSocket (Direct or SOCKS5)"| Remote["Remote / Local Jupyter Server"]
```

### 目录结构 (Project Structure)

```text
labnexus/
├── src/                        # 前端源码 (React 19 + TypeScript + Tailwind CSS v4)
│   ├── components/
│   │   ├── agent/              # ReAct AI 助手面板、工具授权弹窗、知识库、技能与执行追踪查看器
│   │   ├── common/             # 顶部多标签栏 (WorkbenchTabs)、状态栏 (StatusBar)、欢迎页
│   │   ├── explorer/           # 服务器连接面板、本地 Jupyter 面板、远程文件资源管理器
│   │   ├── notebook/           # Notebook 编辑器、单元格组件、输出渲染器、大纲目录
│   │   ├── settings/           # 全局设置与 AI 模型/MCP/容错配置弹窗
│   │   ├── terminal/           # 远程终端会话选择器与 xterm.js 终端面板
│   │   └── viewer/             # 多格式文件查看与编辑器 (Code/JSON/Markdown/CSV/Image)
│   ├── hooks/                  # Jupyter、Kernel、Terminal、Agent 状态管理 Hooks
│   ├── i18n/                   # 中英文国际化字典与响应式语言切换
│   ├── layouts/                # IDE 主工作台布局 (WorkbenchLayout)
│   └── services/               # Tauri IPC 通信封装与全局设置持久化
└── src-tauri/                  # Rust 后端源码 (Tauri v2)
    └── src/
        ├── agent/              # ReAct 引擎、LLM 客户端、配置管理、MCP 协议、知识库与审计日志
        ├── jupyter/            # Jupyter REST 客户端、Kernel/Terminal WebSocket、本地服务管理
        └── commands/           # Tauri IPC 命令导出
```

---

## AI 模型配置指南 (以 DeepSeek 4.1 Flash / V4 为例)

打开左下角 **设置 (Settings) → AI 配置 (AI Configuration)**：

1. **服务商与模型 (Provider & Models)**：
   - **认证方式**：默认 API Key + `deepseek-flash`。也可选择 **ChatGPT 订阅**，点击 **Continue with ChatGPT** 在系统浏览器中登录并授权，选择该账号可用模型后保存。
   - **ChatGPT 订阅**：针对符合条件的本地应用和 Plus / Pro 账号，通过官方 OAuth 使用订阅额度或可用积分。支持多个账号、Token 自动续期、退出及用量管理；不会读取 ChatGPT 历史对话，也不会在订阅额度不足时转用付费 API Key。模型和额度以实际账号、工作区政策为准。
   - 登录凭据仅存于本机 `~/.labnexus/config/chatgpt/`，Unix 下目录权限 `0700`、文件权限 `0600`，不通过前端 IPC 返回。退出会尝试撤销续期凭据；远程撤销无法确认时会显示提示。
   - 订阅路由固定使用官方 Responses 地址，按其限制省略输出上限与采样参数；本地输出预算仅用于预留上下文。
   - **API 协议**：默认 `Responses API`，旧配置缺少协议字段时也采用 Responses。仅兼容旧服务时选择 `Chat Completions`，不会在请求失败后自动更换协议。
   - **模型预设**：点击 **DeepSeek V4.1 Flash** 或 **GPT-6.1 Sol**，填入对应服务商 API Key 后保存。切换服务商会清空旧 Key 输入，防止发给错误服务商。预设超时为 300 秒，输出预算为 65,536 Tokens。
   - **Base URL / 模型**：DeepSeek 为 `https://api.deepseek.com` / `deepseek-flash`；OpenAI 为 `https://api.openai.com/v1` / `gpt-6.1-sol`。也可填写兼容网关地址；完整 `/responses` 或旧 `/chat/completions` 地址会按选定协议规范化。
   - **思考设置**：Responses 通过 `reasoning.effort` 控制思考。同一模型完成对话和推理，只有 Chat Completions 的高级兼容选项保留独立推理模型。
     - Flash：支持 `low / high / max`，默认 `high`；关闭思考时发送 `none`。旧配置 `medium / xhigh` 按 `high` 发送。思考模式省略 `temperature`，`top_p` 限于 `0.95–1.00`；非思考模式使用 `temperature`（`0–2`），省略固定为 `1` 的 `top_p`。
     - GPT-6.1 Sol：支持 `low / medium / high / xhigh / max`，预设为 `medium`；不能关闭推理，需要更快响应时选择 `low`。工具调用必须使用 Responses API。
2. **AI 网络代理 (AI proxy)**：
   - API Key 远程模型与 ChatGPT 订阅分别配置，均支持 **跟随系统（默认） / 手动代理 / 直连**。例如可将 DeepSeek 设为直连、ChatGPT 设为手动代理。
   - 手动代理支持 `http://`、`https://`、`socks5://`、`socks5h://`，如 `http://127.0.0.1:7890` 或 `socks5h://127.0.0.1:7891`；实际端口以 VPN 客户端为准。SOCKS5H 通过代理解析域名，地址中不支持用户名密码。
   - ChatGPT 代理统一覆盖 OAuth 令牌交换、JWKS 身份校验、续期、撤销、模型目录和 Responses 推理；浏览器登录仍使用浏览器自身的系统代理或 VPN。登录回调的 `127.0.0.1` / `localhost` 应在浏览器代理中直连。
   - 保存后无需重启，新 AI 任务使用新配置；本地回环服务自动直连，Jupyter 连接仍独立配置。“直连”只关闭应用代理，无法绕过 VPN 客户端的 TUN 路由。
   - **测试连接** 使用当前表单，支持保存前测试，不发送 API Key、OAuth Token 或模型请求。ChatGPT 分别测试授权域名与 API 域名；`401` 仅确认网络可达，不代表账号或模型权限已通过验证。
3. **上下文与记忆 (Context & Memory)**：
   - Flash 预设上下文窗口为 `1,048,576` Tokens，最大输出 `393,216` Tokens；GPT-6.1 Sol 预设上下文为 `1,050,000` Tokens，最大输出 `128,000` Tokens。
   - 输出预算包含推理 Tokens。上下文裁剪优先保留完整工具轮次，Responses 原始条目保持完整；若当前轮次无法放入预算，将提示增大窗口或开启新会话。

参考：[Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source)、[DeepSeek Responses API](https://api-docs.deepseek.com/guides/responses_api/)、[OpenAI Responses 迁移指南](https://developers.openai.com/api/docs/guides/migrate-to-responses)、[GPT-6.1 Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol)。

---

## 开发与构建 (Development & Build)

### 环境要求 (Prerequisites)
- **Node.js** `>= 20` & **npm**
- **Rust** `>= 1.77` & **Cargo**
- Tauri v2 平台依赖（macOS Xcode Command Line Tools / Linux WebKitGTK / Windows WebView2）

### 常用命令 (Commands)

```bash
# 1. 安装前端依赖
npm install

# 2. 启动桌面端开发模式 (Vite + Tauri Dev)
npm run tauri dev

# 3. 仅运行前端类型检查与生产构建
npm run build

# 4. 运行 Rust 后端单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 5. 构建可分发的原生桌面安装包 (.dmg / .app / .msi / .deb)
npm run tauri build
```


### GitHub 自动打包

工作流：[`Build desktop installers`](https://github.com/wangliangxu/labnexus/actions/workflows/build.yml)。

- 推送到 `main`：检查版本一致性与前端构建，随后并行构建四个平台的安装包；在该次 Actions 运行页面的 **Artifacts** 中下载。
- 手动打包：在 Actions 中选择上述工作流，点击 **Run workflow**，选择分支运行。
- 推送版本标签（如 `v0.5.0`）：构建全部成功后，将安装包上传至 [Releases](https://github.com/wangliangxu/labnexus/releases) 草稿，全部上传成功后自动正式发布。版本说明优先读取 `docs/releases/<标签>.md`。

| 平台 | 架构 | 安装包 |
| --- | --- | --- |
| macOS | Apple Silicon / Intel | `.dmg` |
| Windows | x64 | `.exe`（NSIS）、`.msi` |
| Linux | x64 | `.deb`、`.AppImage` |

发布前需保持 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 与 `src-tauri/tauri.conf.json` 中的应用版本一致，标签须为 `v` 加应用版本：

```bash
# 确认版本更新已提交并推送后，为当前提交创建标签
# 当前版本为 0.11.0，后续发布请替换为新的版本号
git tag v0.11.0
git push origin v0.11.0
```

工作流使用 GitHub 自动提供的 `GITHUB_TOKEN`，无需额外配置个人访问令牌。当前产物未配置开发者证书签名，macOS 产物也未公证，安装时系统可能提示来源未验证；面向正式分发时应另行配置 Apple / Windows 代码签名。打包不包含 Python 或 Jupyter 环境，使用本地 Jupyter 功能仍需自行安装。

macOS 签名版可在读取服务器、AI 或 MCP 凭据时使用 Touch ID，指纹不可用时由系统提供密码验证。启用此功能的构建需有获授权的应用标识或钥匙串访问组。打包时通过 Tauri 的 `bundle.macOS.entitlements` 指定签名权限文件，并通过 `bundle.macOS.files` 将匹配的描述文件嵌入为 `Contents/embedded.provisionprofile`。使用同一应用标识和钥匙串访问组发布更新，可继续读取已经迁移的凭据。未签名的构建继续使用登录钥匙串。
