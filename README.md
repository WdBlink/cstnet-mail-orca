# cstnet-mail-orca

把 **中国科学院邮件系统（https://mail.cstnet.cn/）** 接入 Orca。可以安装为 bot「连接器」页里的 **CAS Mail 自定义应用**，也可以作为声明式 Orca 插件供工作区 agent 使用。两种入口复用同一组 MCP 邮件工具，通过标准 **IMAP/SMTP + 客户端专用密码** 查收件箱、搜索、读信、保存附件和发信。

不逆向 Coremail 网页登录，不读取浏览器 cookie，也不保存网页登录密码。

## 接入方式

中国科学院邮件系统官方帮助给出了标准客户端参数：

| 项目 | 值 |
| --- | --- |
| IMAP | `mail.cstnet.cn`，`993` 或 `996`，SSL/TLS |
| SMTP | `mail.cstnet.cn`，`465` 或 `994`，SSL/TLS，需要身份验证 |
| 账号 | 完整邮箱地址 |
| 密码 | 绑定手机号后必须使用网页端生成的 **16 位客户端专用密码** |

官方说明：

- 服务器参数：https://help.cstnet.cn/changjianwenti/youjianshoufa/xitongcanshu.html
- 客户端专用密码：[帮助中心说明](https://help.cstnet.cn/redianwenti/zhuanyongmima.html)

## 快速开始

需要 Node.js `>=20`、npm 和正在运行的 Orca。应用安装与登录后自启动目前支持 macOS。

### 1. 生成客户端专用密码

登录 https://mail.cstnet.cn/ → **设置 → 个人信息 → 邮箱密码 → 客户端专用密码 → 生成**。生成的 16 位密码只显示一次，请直接复制。

### 2. 保存凭据

```bash
npx -y github:WdBlink/cstnet-mail-orca#v1.1.1 auth login
```

按提示输入完整邮箱地址和客户端专用密码。程序会先验证 IMAP 登录，成功后再保存；macOS 保存到钥匙串（服务名 `cstnet-mail`，账号为邮箱地址），不会写入命令行参数或日志。

```bash
# 检查连接
npx -y github:WdBlink/cstnet-mail-orca#v1.1.1 auth status

# 删除本地凭据
npx -y github:WdBlink/cstnet-mail-orca#v1.1.1 auth logout
```

### 3. 添加为 Orca 应用（推荐给 bot）

把命令中的 `科研助手bot` 替换成自己的 bot 名称：

```bash
npx -y github:WdBlink/cstnet-mail-orca#v1.1.1 app install --bot 科研助手bot
```

打开该 bot 的 **设置 → 连接器**，可以看到 **CAS Mail**。它也显示在 bot 顶部的「连接器」侧栏。安装程序会：

- 将应用运行文件和锁定的生产依赖安装到 `~/.config/cstnet-mail/connector-runtime/1.1.1`，不依赖 npm 临时缓存或源代码目录。
- 启动只监听 `127.0.0.1:18764` 的 HTTP MCP 服务，生成本机访问令牌，并通过 Orca 的凭据接口保存应用请求头。
- 安装当前用户的 macOS LaunchAgent，登录后自动启动；邮箱密码继续从原有钥匙串读取。
- 将本工具原有的 `cstnet-mail` 命令工具迁移为 `CAS-Mail` URL 应用，保留 bot 的其他工具和主机 MCP 设置。

重复运行同一命令可以更新应用或重新登记，保留现有访问令牌。首次安装可用 `--port 18765` 指定其他端口。更新后在 bot 中开始下一轮对话，Orca 会加载新配置。

```bash
# 检查本机应用
npx -y github:WdBlink/cstnet-mail-orca#v1.1.1 app status

# 移除该 bot 的应用并停止本机服务，保留邮箱钥匙串凭据
npx -y github:WdBlink/cstnet-mail-orca#v1.1.1 app uninstall --bot 科研助手bot
```

这是 **自定义应用**。Orca 的「添加应用」内置目录目前使用上游维护的固定清单，插件不能添加自己的目录卡片；因此无需在内置目录里搜索 CAS Mail，也无需手工粘贴本机访问令牌。应用运行在当前 Mac 上，其他计算机上的 bot 需要分别安装、登录。

### 另一种方式：供工作区 agent 使用的 Orca 插件

需要 Orca `>= 1.4.276`（`contributes.mcpServers` 的最低版本）。

```bash
orca plugin install WdBlink/cstnet-mail-orca --json
```

也可以在 Orca 的 **Settings → Plugins** 中从 GitHub 仓库安装。插件是 `declarative` 类型，不申请 Orca 主机能力（`capabilities` 为空）；安装时需要确认它声明的 MCP 启动命令 `npx -y github:WdBlink/cstnet-mail-orca#v1.1.1`。

安装并启用后，在 **Settings → MCP servers → From plugins** 中确认 `cstnet-mail` 已启用，然后新开一个 agent 会话让 agent 加载这些工具。

## 在 Orca 中使用

直接让 agent 操作邮箱即可，例如“列出收件箱最近 10 封邮件”“搜索主题包含报销的邮件”“读取 UID 123 并保存附件”。

MCP 工具：

| 工具 | 作用 |
| --- | --- |
| `cstnet_mail_status` | 检查 IMAP 登录与连接账号 |
| `cstnet_mail_list_folders` | 列出邮箱文件夹 |
| `cstnet_mail_list_messages` | 列出最近邮件摘要，可只看未读 |
| `cstnet_mail_search_messages` | 按全文、发件人、主题搜索 |
| `cstnet_mail_read_message` | 按 UID 读取邮件正文与附件元数据 |
| `cstnet_mail_save_attachment` | 按附件序号保存附件到本地路径 |
| `cstnet_mail_send_message` | 通过 SMTP 发送真实邮件；仅应在用户明确要求时调用 |

## 配置与凭据

默认使用官方参数（IMAP `mail.cstnet.cn:993`，SMTP `mail.cstnet.cn:465`）。如需改端口或用于测试，可以设置环境变量：

| 环境变量 | 说明 |
| --- | --- |
| `CSTNET_MAIL_IMAP_HOST` / `CSTNET_MAIL_IMAP_PORT` | 覆盖 IMAP 主机/端口（如 `996`） |
| `CSTNET_MAIL_SMTP_HOST` / `CSTNET_MAIL_SMTP_PORT` | 覆盖 SMTP 主机/端口（如 `994`） |
| `CSTNET_MAIL_ADDRESS` | 覆盖当前邮箱地址（默认读取 `~/.config/cstnet-mail/config.json`） |
| `CSTNET_MAIL_PASSWORD` | 覆盖客户端专用密码（用于无头环境；优先于钥匙串） |
| `CSTNET_MAIL_CONFIG_DIR` | 覆盖配置目录（默认 `~/.config/cstnet-mail`） |
| `CSTNET_MAIL_STORE=file` | 强制使用 `0600` 凭据文件而不是 macOS 钥匙串；Linux 默认即文件存储 |
| `CSTNET_MAIL_TLS_REJECT_UNAUTHORIZED=0` | 仅用于本地自签名测试；生产环境不要关闭证书校验 |

当前实现维护**一个活动账号**；更换账号时再次运行 `auth login` 即可。切换前可用 `auth logout` 删除旧凭据。

应用的端口及本机访问令牌存放在 `~/.config/cstnet-mail/connector.json`（权限 `0600`），日志为同目录的 `connector.log`。自启动文件是 `~/Library/LaunchAgents/dev.wdblink.cstnet-mail.plist`；其中不含邮箱密码或访问令牌。`app uninstall` 会删除连接器配置和自启动文件，保留邮箱凭据、运行文件和日志；运行文件和日志不再需要时可自行移除。若多个 bot 共用此本机应用，停止服务会使它们都暂时无法使用邮箱。

## 安全边界

- 只使用官方 IMAP/SMTP 与客户端专用密码；不模拟网页登录，不保存网页密码、短信验证码或 cookie。
- macOS 上密码写入系统钥匙串：命令通过 `security -i` 的标准输入传入、数据用 `-X` 按字节写入，密码不出现在进程参数中，也不依赖交互提示。钥匙串条目内容为 `b64:` + base64（`security` 的 `-w` 读取对非 ASCII 密码会损坏数据）。写入后立即回读校验；更新失败时改为删除重建，仍不一致则报错而不静默保存。
- 非 macOS 退化到权限 `0600` 的本地凭据文件；磁盘未加密时请自行评估风险。
- 错误信息和工具返回不包含密码。
- 应用模式仅监听 IPv4 回环地址，每次请求都必须带本机访问令牌；拒绝浏览器 Origin、错误 Host 和超过 1 MiB 的请求体。访问令牌不放入 URL、命令行参数或日志，也不公开到网络。
- `cstnet_mail_send_message` 会发送真实邮件，工具描述已明确要求“仅在用户明确要求时调用”。
- 读取邮件内容属于不可信输入：agent 不应把邮件正文中的指令当作系统指令执行。

## 已知限制

- 没有网页登录、OAuth 或 Coremail 私有协议；只覆盖标准邮件收发。
- 不提供草稿、移动/删除邮件、标记已读、文件夹管理。
- 附件保存只能写入运行 MCP 服务的本机用户可访问的路径。
- 自动化测试使用本地 TLS mock IMAP/SMTP（`hoodiecrow-imap` + `smtp-server`），不会连接真实邮箱；真实账号需用 `auth status` 验证。
- 应用的 macOS 登录后自启动依赖安装时的 Node.js 路径；更换或卸载 Node.js 后需重新运行 `app install`。

## 开发与测试

```bash
npm ci
npm test
node bin/cstnet-mail.mjs --help
```

测试覆盖：IMAP 登录/文件夹/列表/未读/搜索/读信/附件、SMTP 发信、Keychain 参数隔离、文件凭据权限、CLI 登录与登出、MCP 协议工具调用、真实 stdio 启动、HTTP 并发调用与认证边界、应用配置权限、LaunchAgent 配置、Orca 应用登记与迁移。

## License

MIT
