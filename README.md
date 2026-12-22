# RemoteDesk

**在 Mac 上通过 SSH 使用远程服务器里的 Claude Code。**

适合已经在远程开发机或计算集群上运行 Claude Code 的人。你可以在 Mac 上按项目找到昨天的对话，查看下一次文件修改的差异，再决定是否允许执行。代码和运行环境都在远端，无需把项目同步到 Mac。

![RemoteDesk 的聊天窗口，左侧按项目列出会话，右侧展示文件修改和三种审批选择](screenshot.png)

*截图来自离线演示。项目、对话、模型选项和额度均为示例。*

## 开始之前

- **本机**：macOS 13 或更高版本。预编译的 `arm64` 包适用于 Apple Silicon。当前界面为简体中文。
- **远端**：可通过 SSH 访问的 Linux 主机，已安装 Python 3.9 或更高版本、tmux 和 Claude Code。先在远端完成 Claude Code 登录，并确认允许在该主机上使用它。
- **连接**：本机的系统 SSH 客户端可以用一个已验证的别名登录，无需在终端中输入密码或验证码。RemoteDesk 不提供账号、模型额度或交互式 SSH 登录。

只想看看界面？跳到[离线预览](#离线预览)，不需要服务器。

## 首次连接

### 1. 在终端确认环境

把下方的 `my-server` 替换为你已配置的 SSH 别名。首次连接请先向服务器管理员核对主机指纹。

```sh
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes my-server 'python3 --version && tmux -V && claude --version'
```

如果能看到三个版本号，就可以继续。若命令报错，请先处理[连接问题](#常见问题)。

### 2. 安装应用

从仓库的 **Releases** 下载与 Mac 架构相符的 ZIP。要校验文件，运行下方命令，把输出与同一版本 `SHA256SUMS.txt` 里对应的值逐字比较。

```sh
shasum -a 256 RemoteDesk-2.1-macOS-arm64.zip
```

解压后将 `RemoteDesk.app` 放到「应用程序」。预编译包使用本机临时签名，未经 Apple 公证。如果系统阻止打开，可选择[从源码构建](#从源码构建)。

### 3. 选择远程项目

首次打开时，在「已验证的 SSH 别名」中填写刚才测试的别名，例如 `my-server`。**不要输入 SSH 命令、密码、私钥或 API 密钥。**

点击「保存并连接」，然后选择远程工作目录，或从侧栏打开已有会话。建议先用「按需确认」发送一个只读请求，例如：

> 请阅读当前目录的 README，说明如何运行测试。不要修改文件或执行命令。

## 日常使用

- **切换项目**：侧栏按远程工作目录分组。可以按标题、路径或会话 ID 搜索，常用会话可以置顶。
- **查看修改**：遇到文件审批时，先核对路径和差异。可以拒绝或仅允许一次。符合条件的项目内文件还可授权到本会话，从权限菜单撤销后下一轮生效。
- **选择模型**：在输入框右下角选择模型和思考强度。运行中调整从下一轮生效。可选项取决于远端 CLI。
- **查看用量**：点击输入框下方的用量，查看账号额度及重置时间。上下文占用是估计值，与账号额度分开计算。未返回的数据不会显示为零。
- **使用终端**：右上角打开远程终端。断开终端连接不会自动结束 tmux 中的进程。切回聊天前请退出该终端里的 Claude Code，避免同时写入同一会话。

### 选择权限模式

新会话默认使用「按需确认」。不同模式会改变远端 Claude Code 可以直接执行的操作。

| 模式 | 需要确认时如何处理 |
| --- | --- |
| 按需确认 | 显示工具请求，由你决定是否允许。 |
| 自动编辑 | 允许项目内文件编辑和部分常用文件操作，其他操作仍可能询问。 |
| 自动判断 | 由 Claude Code 判断风险，可能直接执行命令。 |
| 规划模式 | 先分析任务并制定计划，不直接实施修改。 |
| 不询问 | 拒绝原本需要手动批准的操作，不等于全部允许。 |

只在可信目录中工作。停止回复不会撤销已完成的操作。远端策略可能限制可用模式，详见 [Claude Code 权限说明](https://code.claude.com/docs/en/permission-modes)。

## 配置与数据

连接配置保存在 `~/Library/Application Support/RemoteDesk/config.json`。首次设置会自动创建文件。需要切换服务器时，退出应用，按[示例配置](config.example.json)修改后重新打开。

```json
{
  "sshAlias": "my-server",
  "displayName": "RemoteDesk",
  "defaultDirectory": ""
}
```

- `sshAlias`：已验证的 SSH 别名。用户名、端口、跳板机和密钥由系统 SSH 配置管理。
- `displayName`：侧栏显示名称，留空时使用 RemoteDesk。
- `defaultDirectory`：远程绝对路径或以 `~/` 开头的路径。留空时优先恢复最近使用的目录。

### 数据存放在哪里？

**Mac** 保存连接配置、项目路径、会话自定义标题、置顶和会话选项。不同 SSH 别名使用独立偏好设置。远端对话内容会通过 SSH 传到 Mac 显示。

**远程主机** 运行 Claude Code、操作项目文件并保存其会话历史。应用通过 SSH 标准输入传送 Python 连接程序，无需在服务器上另开 HTTP 端口。向模型发送的内容仍由远端 Claude Code 及其服务配置处理。

**公开反馈** 请只附复现步骤、版本和脱敏后的错误信息。不要上传完整终端日志、连接配置、真实会话、主机地址或未经检查的截图。

## 常见问题

**终端能登录，应用却无法连接。**  
应用使用非交互式 SSH。先运行上面的版本检查命令。若提示主机密钥变化，请暂停连接并向管理员核对。若提示找不到命令，请检查非交互式 SSH 的 `PATH`。

**能看到历史记录，却找不到正在运行的任务。**  
共享文件系统上的历史记录可以跨节点读取，运行进程和 tmux 会话则属于具体节点。确认当前连接的节点与启动任务的节点相同。

**会话正在终端中运行，聊天框不可用。**  
回到原终端，在 Claude Code 中输入 `/exit`，然后刷新侧栏。不要在两个窗口同时恢复同一条会话。

**某些模型、思考强度或额度没有显示。**  
先检查远端 `claude --version`。模型能力、CLI 版本和账号状态都会影响返回的选项。用量面板可手动刷新。

## 从源码构建

需要 Xcode 命令行工具、Node.js 20 或更高版本、npm 和 Python 3.9 或更高版本。在解压后的源码目录或仓库根目录运行：

```sh
npm ci --ignore-scripts
npm run build
```

产物位于 `build/RemoteDesk.app`。打开应用会读取本机已有配置，若已配置则尝试连接对应主机。

### 离线预览

完成构建后运行：

```sh
npm run preview
open preview/index.html
```

预览使用虚构数据。它不读取真实连接配置，不连接远程主机，也不向模型发送消息。

### 测试与打包

```sh
npm test
npm run test:ui
bash verify.sh
```

默认测试使用模拟数据。界面测试需要本机 Chrome。可选的 `python3 smoke.py --ssh-alias my-server` 会实际连接指定主机，并在独立的 tmux 套接字中测试终端回显。

`python3 release.py ../release` 将清单内的源码打包，在临时目录重建并测试，随后检查 ZIP 内容和解压后的应用签名。输出目录必须不存在。npm 缓存完整时可以加 `--offline`。

发布前可在本机配置目录中创建 `release-deny.txt`，每行写入一个禁止发布的标识。加上 `--require-deny` 后，词表缺失或为空会阻止打包。不要将词表放入仓库。自动检查不能替代对示例、截图和提交记录的人工复核。

## 致谢

界面使用 xterm.js、FitAddon、Marked、DOMPurify、highlight.js、jsdiff 和 Lucide。协议设计参考 [Claude Agent SDK Python](https://github.com/anthropics/claude-agent-sdk-python)，交互设计参考 [CloudCLI](https://github.com/siteboon/claudecodeui)、[Sessylph](https://github.com/Saqoosha/Sessylph) 和 [JustSessions](https://github.com/yangzichao/JustSessions)。

RemoteDesk 是独立项目，不是 Anthropic 官方客户端。

## 许可证

RemoteDesk 的自有代码和文档采用 [MIT 许可证](LICENSE)。第三方组件适用各自的许可证，相关声明随应用分发。
