# 群智讯 QZTIM

> **中文名：群智讯**（Q=群、Z=智、TIM=讯；局域网群聚互通） · **英文名：QZTIM**（QZ + TIM，TIM 为即时通讯通用缩写）
> 开源、跨平台的局域网即时通讯客户端，**Ubuntu 与 Windows 均可运行**，兼容 IPMSG 协议。

![群智讯 QZTIM 应用图标](build/icon.png)

图标为程序化自绘的原创 **Q** 字母造型：白色圆环 + 斜向尾巴，环内三点代表局域网发现，尾端绿点代表在线状态。

界面为微信风格单窗口布局：Electron + 原生 HTML/CSS/JS（无前端框架、无 UI 组件库）。

## 名称与品牌

项目要与原版局域网通讯客户端在协议层互通，但**不是**其官方产品，也不使用其名称、图标或素材作为自身品牌。为便于独立开源、避免商标与版权纠纷，另起原创中英文名称：

- **群智讯**：`群` + `智` + `讯`，分别对应英文名中的 Q / Z / TIM，寓意局域网里的用户群聚、智慧互通；与任何既有产品名无字面关联；
- **QZTIM**：`QZ` + `TIM`（Instant Messaging 的通用缩写），全大写短名，适合做 GitHub 仓库名、npm 包名与可执行文件名；
- 建议仓库名：`qztim`，包名：`qztim`，appId：`top.qzyian.qztim`。

代码中「IPMSG / 兼容协议」仅用于**描述性说明协议兼容性**（fair use），不用于产品品牌。

## 已实现功能

| 功能 | 说明 |
| --- | --- |
| 网络发现 | UDP 2425 广播上线宣告、应答、下线、心跳、超时剔除；自动计算每个网卡的子网广播地址 |
| 单聊 / 广播 | 文本消息、到达回执（RECVMSG）、已读回执（READMSG）、局域网广播消息 |
| 群聊室 | 组播式群聊室：新建后随上线广播公告，局域网内其它 QZTIM 用户可搜索并主动加入；群消息用 UDP 组播「发一次全群收到」，组播被网络设备丢弃时自动降级为逐成员单播并按包号去重；成员随广播自动同步，无需逐个拉人。IPMSG 兼容客户端 / iptux 不支持群聊室，群消息会降级为带群名前缀的普通单聊消息 |
| 文件传输 | 标准 IPMSG 附件消息 + TCP GETFILEDATA 收发，带进度与文件名去重；附件字段严格按十六进制编码、条目用 `\a` 分隔，兼容 iptux / IPMSG 兼容客户端 / 飞鸽 |
| 个人资料 | 昵称（默认取系统登录用户名）、分组、头像；内置 8 个原创卡通头像，未设置时随机选一个，也支持上传自定义图片 |
| 全局快捷键 | **Ctrl + Alt + Q** 显示 / 隐藏主界面（类似微信），可在设置里「录制」任意组合，立即生效并持久化；系统托盘常驻，关闭按钮仅隐藏 |
| 兼容模式 | 本机已运行 IPMSG 兼容客户端占用 2425 时自动降级到备用端口，仍可互相发现 |
| 本地存储 | SQLite 保存联系人 / 会话 / 消息；JSON 保存配置，两者均可直接修改 |
| 中文编码 | 默认 GBK（兼容传统客户端），自动识别 UTF8OPT 与常见误编码场景 |
| 界面语言 | 中 / 英双语即时切换（设置 → 通用 → 界面语言），窗口标题、托盘、菜单、对话框与提示同步；新增语言只需在 `electron/i18n/locales/` 放一个 `<code>.json` 语言包文件 |

## 环境与运行

要求：**Ubuntu 20.04+ 或 Windows 10/11**、Node.js 18+、npm。两端共用同一份代码，运行时不需要管理员 / root 权限。

```bash
cd qztim
npm install          # 会自动生成应用图标（postinstall）
npm start            # 启动客户端（Windows / Ubuntu 相同）
npm run dev          # 启动并打开开发者工具
npm run icons        # 单独重新生成图标
npm run selftest     # 纯 Node 协议 / 存储回环自测，无需图形界面
npm run smoke        # 启动应用并读取页面状态，验证界面与局域网发现
npm run check        # 全部 JS 文件语法检查
```

Windows 下用 Git Bash / PowerShell / CMD 均可。Electron 二进制下载慢时可用国内镜像：

```bash
# Git Bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
```
```powershell
# PowerShell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install
```

## 全局快捷键与托盘

| 操作 | 效果 |
| --- | --- |
| `Ctrl + Alt + Q`（默认） | 窗口可见且聚焦 → 隐藏到托盘；否则显示并置前 |
| 点击窗口关闭按钮 | 隐藏到托盘，**不退出** |
| 双击托盘图标 / 托盘菜单 | 显示 / 隐藏主界面 |
| 托盘菜单「退出」 | 真正退出应用 |

快捷键由 `globalShortcut` 全局注册。若 `Ctrl+Alt+Q` 被其它程序占用（远程控制 / 输入法等常见），应用会依次自动尝试 `Ctrl+Alt+W`、`Ctrl+Alt+L`、`Ctrl+Alt+M`、`Ctrl+Alt+Space`，并在状态栏和设置里显示**实际生效**的组合。

**修改方式**：设置 → 通用 → 全局快捷键，点「录制」后直接按下组合键（如 `Ctrl+Alt+K`）即可，立即重新注册并写入 `config.json`，重启后仍生效；也可以手动输入 `Ctrl+Alt+K`、`Ctrl+Shift+F5` 这类格式。录制期间应用会临时注销全局快捷键，所以录制当前正在使用的组合也不会被系统拦截；新组合被占用时会自动降级到备用组合并在状态行说明。

部分 Linux 桌面环境缺少托盘实现时托盘可能不显示，但快捷键仍然有效。

## 打包与安装

已构建好的安装包在 `dist/`（v0.1.0）：

| 文件 | 平台 | 用法 |
| --- | --- | --- |
| `QZTIM-0.1.0-Setup-x64.exe` | Windows x64 | NSIS 一键安装，含开始菜单与卸载项 |
| `QZTIM-0.1.0-Portable-x64.exe` | Windows x64 | 免安装便携版，双击直接运行 |
| `QZTIM-0.1.0-amd64.deb` | Ubuntu / Debian x64 | `sudo apt install ./QZTIM-0.1.0-amd64.deb`，之后从应用菜单启动或执行 `qztim` |

deb 会把程序装到 `/opt/QZTIM`，并创建 `/usr/bin/qztim`、桌面项和 512×512 图标。

从源码重新构建（Windows 与 Ubuntu 均可）：

```bash
npm install
npm run build:win     # 产出两个 exe（仅 Windows）
npm run build:deb     # 产出 .deb（任意平台，不需 Ruby fpm）
npm run build:linux   # Ubuntu：.deb + AppImage（需系统打包工具）
```

两点实现说明：

- **Windows 无管理员权限也能打包**：electron-builder 依赖的 `winCodeSign` 工具包含 macOS 符号链接，普通权限 Windows 解压会失败。`build:win` 在构建期间临时让 `scripts/7za-proxy.js` 代理 7za、解压时跳过 `darwin/`，结束后自动还原原始 7za，不污染 `node_modules`。
- **deb 不依赖 fpm**：`scripts/build-deb.js` 直接按 `ar(debian-binary, control.tar.gz, data.tar.gz)` 规范生成，因此在 Windows 上也能产出标准可安装的 deb。

exe 未做代码签名（无证书），首次运行 Windows SmartScreen 可能提示「未知发布者」，选「更多信息 → 仍要运行」即可。Ubuntu 22.04+ 运行 AppImage 若报 FUSE 错误，先执行 `sudo apt install libfuse2`。无图形界面的服务器上跑 GUI 冒烟测试需 `xvfb-run -a npm run smoke`；验证已打包程序可用 `QZTIM_EXE=dist/win-unpacked/QZTIM.exe npm run smoke`。

## 与 IPMSG 兼容客户端互通

IPMSG 客户端遵循 IP Messenger（IPMSG）协议，本项目实现的是该协议的核心子集，因此可与 IPMSG 兼容客户端 / 飞鸽传书在同一局域网互相发现、收发文本与文件。

**已对齐**

- 包格式 `版本:包号:用户名:主机名:命令字:附加数据`，默认端口 UDP/TCP 2425
- `BR_ENTRY` / `ANSENTRY` / `BR_EXIT` / `BR_ABSENCE` / `BR_ISGETLIST` 上线发现与心跳
- `SENDMSG` / `RECVMSG` 文本消息与到达回执，`READMSG` / `ANSREADMSG` 已读回执
- `SENDMSG | FILEATTACHOPT` 附件消息，`GETFILEDATA` over TCP 拉取文件
- 广播包附加数据第一段为昵称；中文默认 GBK，与简体中文版 IPMSG 兼容客户端一致

**未实现（其它客户端私有扩展）**

表情、窗口抖动、其它客户端原生「讨论组」（非群聊室）、文件夹传输、断点续传、其它客户端头像编号体系、远程协助。

**本客户端有两种群：**

1. **QZTIM 群聊室**（自建）：随上线广播公告（`QZT1` 扩展携带群 id / 名称 / 组播地址），局域网其它 QZTIM 可在「群组 → 局域网可加入的群」主动加入；群消息 UDP 组播发一次全群收到，组播被阻断时降级为逐成员单播并按包号去重，成员随广播自动同步。QZTIM ↔ QZTIM 完整收发文本与文件。

2. **IPMSG 兼容客户端加密群**（与 IPMSG 兼容客户端互通）：在「群组 → ＋ 加入兼容加密群」输入 IPMSG 兼容客户端里显示的群号（如 `332464220`）即可加入。走 该客户端私有加密组播 `226.81.9.8:2425`，blowfish-CBC 加密（IV=0，key 为发送方 MAC 的 12 位 ASCII），明文格式 `QUNMSGMARK#<群号hex>_<序号>#<正文>{*}`，群号 `332464220` 对应 hex `13D1005C`。兼容加密群里发的消息 QZTIM 可直接看到，QZTIM 发的消息 IPMSG 兼容客户端也能显示。

- QZTIM → IPMSG 兼容客户端 / iptux **单聊**：消息用标准 IPMSG 包，中文默认 GBK；附件按 iptux 兼容格式（十六进制字段 + `\a` 分隔）发送，对方可正常接收。
- **前提**：本机需能收到 `226.81.9.8` 组播；若IPMSG 兼容客户端正独占 2425 端口，QZTIM 的监听会降级，退出IPMSG 兼容客户端后重启 QZTIM 即可恢复接收（发送不受影响）。部分网络设备丢弃组播时无法接收兼容加密群消息。

> 组播地址默认 `239.255.42.42`，可在「设置 → 网络」修改（需重启）；若交换机 / WiFi 阻断组播，会自动走单播兜底，功能不受影响。

本客户端之间的头像通过广播包私有扩展段（`QZT1` + JSON）分发，解析侧同时兼容旧版 `LNQ1` / `LQF1` 标记，IPMSG 兼容客户端会忽略该段；若某版本客户端显示异常，可在「设置 → 网络」关闭「广播包携带昵称/头像扩展」。

> 已在真实办公局域网（Windows + IPMSG 兼容客户端环境）验证：可发现 60+ 台 IPMSG 兼容客户端，中文昵称、IP、主机名解析正常。另有多项回环自测覆盖编解码、发现、附件解析、TCP 文件传输、持久化与更名兼容。IPMSG 兼容客户端各版本文件传输实现有差异，若原版收不到文件，可先用飞鸽传书或另一个 QZTIM 客户端验证标准链路。

### 网络配置要点

1. **端口一致**：设置里的端口必须与局域网内IPMSG 兼容客户端一致（默认 2425），修改后需重启应用。
2. **放行防火墙**：
   ```bash
   # Ubuntu
   sudo ufw allow 2425/udp
   sudo ufw allow 2425/tcp
   ```
   Windows 首次启动若弹出「Windows 安全警报」，勾选**专用网络**并允许；或管理员 PowerShell：
   ```powershell
   New-NetFirewallRule -DisplayName "QZTIM UDP 2425" -Direction Inbound -Protocol UDP -LocalPort 2425 -Action Allow
   New-NetFirewallRule -DisplayName "QZTIM TCP 2425" -Direction Inbound -Protocol TCP -LocalPort 2425 -Action Allow
   ```
3. **广播可达**：程序会同时向 `255.255.255.255` 和每个网卡的子网定向广播地址发包。跨网段、虚拟机 NAT 或无线隔离网络，需在「设置 → 额外广播地址」补充对方网段广播地址（如 `192.168.2.255`）。
4. **单实例**：应用加了单实例锁，同一台机器只运行一个实例，避免抢端口。

### 与 IPMSG 兼容客户端在同一台 Windows 机器上共存

本机已运行 IPMSG 兼容客户端时 UDP/TCP 2425 会被占用。应用启动时自动探测并进入**兼容模式**：

- 本地 UDP/TCP 改用备用端口（如 2426）作为发包源端口；
- 同时额外旁听 2425，尽可能接收 IPMSG 兼容客户端的广播；
- 广播目标端口仍为 2425，原版按源端口单播应答，双方仍可互相发现、收发文本；
- 广播扩展里带上本端文件服务端口，两个 QZTIM 客户端之间仍可互传文件。

状态栏显示「兼容模式(2426)」并弹出提示。此时**向IPMSG 兼容客户端提供文件**可能受限（它固定连 2425），但接收 IPMSG 兼容客户端文件、文本聊天、搜索发现不受影响。需要完整文件互通时，临时关闭 IPMSG 兼容客户端，或把两端改到同一自定义端口。

## 本地存储

默认数据目录：Ubuntu `~/.config/QZTIM/`，Windows `%APPDATA%\QZTIM\`；可用环境变量 `QZTIM_DATA_DIR` 覆盖（便携运行 / 自动化测试用）。

从更名前的旧版 LanQ 升级时，若新目录尚不存在会自动沿用旧数据目录，并把 `lanq.db` 复制为 `qztim.db`，历史消息与联系人不丢失；旧环境变量 `LANQ_DATA_DIR` / `LANQ_EXE` 仍兼容。

| 文件 | 内容 | 修改方式 |
| --- | --- | --- |
| `config.json` | 昵称、头像、端口、编码、目录等 | 文本编辑器直接改，重启生效 |
| `qztim.db` | SQLite：peers / messages / conversations | `sqlite3` 或 DB Browser for SQLite |

```bash
sudo apt install sqlite3
sqlite3 ~/.config/QZTIM/qztim.db ".tables"
sqlite3 ~/.config/QZTIM/qztim.db "SELECT id,peer_id,direction,type,content FROM messages ORDER BY id DESC LIMIT 20;"
```

数据库用 `sql.js`（SQLite WASM），**无需 native 编译**；写盘采用临时文件 + 原子重命名，退出时强制落盘。

## 图标与内置头像（版权说明）

- **应用图标**：`scripts/gen-icons.js` 用纯 JS 像素绘制（圆角渐变底 + 白色 Q 字母圆环 + 斜向尾巴 + 环内三节点 + 尾端在线点），生成 `build/icon.png` 与 `build/icon.ico`；界面用同一设计的 `renderer/assets/logo.svg`。
- **内置头像**：`electron/assets/avatars.js` 中 8 个卡通头像（薄荷团子、橘猫、蓝熊、青蛙、紫兔、小鸡、小机器人、熊猫）全部由圆、椭圆、矩形、路径等基本几何图形原创绘制。

两者**不含任何第三方图片、图标库、字体、emoji、卡通 IP 或商标**，与代码一同按 MIT 许可证开源，可自由用于衍生项目。用户自行上传的头像由用户自行负责权利。

## 项目结构

```
electron/
  main.js              窗口、全局快捷键、托盘、IPC、系统对话框
  hotkey.js            快捷键规范化 / 校验 / accelerator 转换（纯函数）
  preload.js           contextBridge 暴露的 API
  core.js              协议层与存储层组装、业务事件、群组发送、兼容模式端口选择
  assets/avatars.js    原创内置卡通头像
  protocol/
    constants.js       IPMSG 命令字 / 标志位
    packet.js          包编解码、GBK/UTF-8、编码纠错
    discovery.js       UDP 广播发现与在线列表
    messenger.js       文本消息、附件解析、回执
    filetransfer.js    TCP 文件服务端与下载客户端
  store/
    config.js          config.json 读写、默认昵称/头像
    db.js              sql.js 持久化（qztim.db）
renderer/              微信风格界面 + 原创 logo.svg
scripts/
  gen-icons.js         生成原创应用图标
  selftest.js          协议与存储回环自测
  smoke.js             GUI 冒烟测试（CDP 读取页面状态，支持 QZTIM_EXE 测打包产物）
  check.js             语法检查
  build-win.js         Windows 一键打包（含 7za 代理的安装与还原）
  7za-proxy.js         构建时代理 7za，跳过 macOS 符号链接目录
  after-pack-win.js    打包后写入 exe 图标与版本信息
  build-deb.js         纯 Node 生成 deb（先 --linux dir，再组 ar 归档）
```

## 验证结果

```
npm run check      26/26 个 JS 文件语法通过
npm run selftest   30/30 项通过（含语言包键一致性与回退、Blowfish 官方向量、兼容加密群加密包往返与真实 UDP 组播、真实 TCP 文件传输、SQLite 持久化、兼容模式、默认资料、更名兼容、iptux 附件格式兼容）
npm run smoke      PASS（界面、快捷键录制与持久化、群组创建/解散、中英语言即时切换，并输出实际发现的局域网用户）
build:win / deb    PASS（打包产物复测：exe 启动后正常上线，并发现 60+ 台 IPMSG 兼容客户端用户）
```

## 开源与免责声明

- 许可证：**MIT**，见 [LICENSE](LICENSE)。发布前请把版权行改成你的名字 / 组织名。
- 本项目是**独立的开源实现**，与「IPMSG 客户端」「飞鸽传书」及各自权利方**无任何隶属、授权或背书关系**。相关名称与商标归各自所有者所有，此处仅作协议兼容性描述。
- 未在代码中包含任何原版程序的二进制、资源文件或反编译产物；协议实现依据公开的 IPMSG 规范与自有抓包分析。
- 软件按「原样」提供，不保证与所有 IPMSG 兼容客户端版本完全互通；请勿用于传输敏感信息（协议本身不加密）。

## 常见问题

- **看不到任何人**：确认双方端口一致、防火墙已放行、处于同一广播域；点左侧刷新重新广播；必要时配置额外广播地址。
- **中文乱码**：在「设置 → 中文编码」切到与对端一致（IPMSG 兼容客户端简体中文版用 GBK）。个别机器若自身发送了误编码昵称，程序会尽量自动还原，无法完全还原时属对端编码问题。
- **快捷键无效**：可能被其它软件占用，启动时会提示；可在「设置 → 通用 → 全局快捷键」点「录制」换一个，或通过托盘菜单显示 / 隐藏。
- **群消息收不到**：群聊室成员需在线且运行 QZTIM 才能收到组播；IPMSG 兼容客户端 / iptux 用户只会收到带 `[群名]` 前缀的单聊消息。别人建群后到「群组 → 局域网可加入的群」点「加入」即可；群里没有在线成员时发送会提示「没有可发送的在线成员」。
- **iptux 收文件闪退**：已修复。附件条目严格按标准 IPMSG 编码（大小 / 时间 / 属性全用十六进制、条目间用 `\a` 分隔、文件名冒号转义、fileid 十进制），且发给普通用户的附件包不夹带任何私有段；旧版本给 iptux 发文件会闪退。
- **文件传输失败**：TCP 2425 需可达；发送方不能退出应用（文件由发送方本机提供）。
- **启动报端口占用**：本机已有 IPMSG 兼容客户端 / 飞鸽或另一个实例占用 2425，应用会自动进入兼容模式；若仍异常，关闭原版后重启。
