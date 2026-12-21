# 财务通（Caiwutong）

> **Self-hosted lightweight reimbursement approval, mobile handwritten e-signature, and 1:1 physical-scale PDF voucher printing platform.**  
> Built with Vue 3 + TypeScript + Capacitor 6 (Web & Android APK), Fastify + Drizzle ORM + SQLite (WAL), and Playwright Chromium + `pdf-lib`. Designed for single-company private deployment via Docker (VPS + Caddy HTTPS or Intranet + Cloudflare Tunnel) with zero third-party SaaS lock-in.

---

## 核心特性

- **三类标准财务单据**：通用费用报销单（`FY`）、差旅费报销单（`CL`，支持预借旅费抵扣与超额退余款闭环）、借款/对公付款申请单（`FK`）。
- **白纸 A4 / A5 1:1 精确打印与合订**：基于物理毫米（`mm`）与 `pt` 排版，常驻 Playwright Chromium 输出矢量 PDF，支持 `pdf-lib` 一键将报销单与电子发票（图片/PDF）合订输出；内置 `print_count` 防重打计数与「复打件」水印开关。
- **手机端极速手写签名**：适配个人微信内网页（企微「微信插件」推送直达）与 Capacitor 6 独立安卓 APK；Canvas 手写板锁定 `touch-action: none`，签名以透明底 PNG 私有留档。
- **全流程防错与审计留痕**：整型「分」存储 + 中文大写金额转换、乐观锁 `version` 防连击、默认禁止自审自签、文件魔数校验 + 私有目录授权访问、不可变 `approval_logs` 审计日志。
- **极简运维与热更新**：全部状态收敛在单个 `./data` 目录；打印模板支持 `/data/templates/` 热覆盖；安卓端支持自有服务器 `/api/app/version` 私有 APK 覆盖更新。

---

## 1 分钟本地演示启动

前置要求：**Node.js >= 22**（建议 22 LTS）。

```bash
# 1. 安装依赖
npm ci

# 2. 一键启动后端（:3000）与前端 Vite 代理（:5173）
npm run dev
```

启动后浏览器访问：**`http://localhost:5173`**

系统在首次启动（`DEMO_SEED` 默认为 `true`）时会自动写入 4 个演示账号与 4 张不同状态的样例单据：

| 账号 | 密码 | 角色 | 姓名 | 典型操作 |
| :--- | :--- | :--- | :--- | :--- |
| `hr` | `demo123456` | 行政 (`hr`) | 张敏 | 新建费用/差旅/付款单、拍照/传发票 PDF、提交审批、作废与重提 |
| `finance` | `demo123456` | 财务 (`finance`) | 李会计 | 抽屉看票核验（缩放/旋转）、审核通过/驳回、催办老板、导出 PDF/台账、标记打款/收退款 |
| `boss` | `demo123456` | 老板 (`boss`) | 王总 | 查看待我签字列表、审阅发票附件、手机屏幕手写签名批复或驳回 |
| `admin` | `demo123456` | 管理员 (`admin`) | 系统管理员 | 账号与多角色管理、吊销长效会话、上传企微校验文件、系统与通知配置 |

> 登录页内置「演示角色快速体验」面板，可一键切换角色体验全流程；正式上线将 `DEMO_SEED=false` 后，登录页会在挂载时查询 `/api/health` 并自动隐藏演示面板。

---

## 局域网手机扫码体验

1. 确保电脑与手机处于同一局域网（Wi-Fi）。
2. 运行 `npm run dev` 后，终端会打印本机局域网地址（如 `http://192.168.1.10:5173`）。
3. 手机浏览器或微信直接访问 `http://<局域网IP>:5173`；或在电脑端用 `hr` / `finance` 审批推单后，点击右上角内置的 **模拟微信通知卡片**，即可直接用手机扫描卡片上的局域网直达二维码进入 `/vouchers/<id>?from=push` 体验手写签字。

> **若使用生产构建（单端口 `:3000`）在局域网 HTTP 下演示**：  
> 生产模式默认要求 HTTPS Cookie（`Secure`），纯 HTTP 局域网演示请显式设置 `COOKIE_SECURE=false`：
> ```bash
> npm run build
> NODE_ENV=production COOKIE_SECURE=false DATA_DIR=./data npm start
> ```

---

## Docker 正式部署（VPS / 内网 CF 穿透）

首先准备环境变量文件：

```bash
cp .env.example .env
# 正式上线请编辑 .env：
# - 将 DEMO_SEED 改为 false
# - 可选设置 INITIAL_ADMIN_PASSWORD（留空则在首次启动时自动生成 16 位随机密码并输出到服务端日志）
# - 将 COOKIE_SECURE 留空或设为 true（HTTPS 模式下自动启用 Secure Cookie）
# - 首次使用 admin 登录后请在「系统设置」修改密码并新建正式员工/财务/老板账号
```

### 方式一：独立公网 VPS + Caddy 自动 HTTPS

1. 将域名 A 记录解析至 VPS 公网 IP（确保开放 80 / 443 端口）。
2. 复制并修改反代配置：
   ```bash
   cp Caddyfile.example Caddyfile
   # 将 finance.example.com 替换为你的实际域名
   ```
3. 启动服务：
   ```bash
   docker compose --profile vps up -d --build
   ```

### 方式二：公司内网服务器 + Cloudflare Tunnel（CF 穿透）

无需公网 IP 与路由器端口映射，由 Cloudflare 自动提供 HTTPS 入口：

1. 在 Cloudflare Zero Trust 控制台创建 Tunnel，将公网域名指向内网服务 `http://app:3000`，复制生成的 Tunnel Token。
2. 在 `.env` 中填入 `CF_TUNNEL_TOKEN=<你的Token>`。
3. 启动服务：
   ```bash
   docker compose --profile cf up -d --build
   ```

### 单目录持久化与备份迁移

`docker-compose.yml` 将全部应用状态持久化在宿主机 `./data` 目录中：

```text
./data/
├── db/
│   ├── finance.db          # SQLite WAL 主数据库
│   ├── .jwt-secret         # 自动生成的 64 位 JWT 密钥（未显式配置 JWT_SECRET 时）
│   └── backups/            # 每日自动 VACUUM INTO 热备（保留近 30 天）
├── uploads/
│   ├── invoices/           # 发票原图/PDF 及缩略图（私有鉴权访问）
│   ├── signatures/         # 老板手写签名透明底 PNG
│   └── receipts/           # 财务打款或员工退款银行回单
├── verify/                 # 企微可信域名校验文件（WW_verify_*.txt）
├── templates/              # 可选：覆盖内置打印模板的自定义 HTML/CSS
└── releases/
    └── android/            # 可选：私有托管的最新安卓 APK（如 caiwutong-latest.apk）
```

日常备份或整机迁移只需定期同步打包 `./data` 目录即可完整恢复。

---

## 企业微信 + 个人微信「微信插件」推送配置

为兼顾老板跨多家企业、日常不常打开本公司企业微信的习惯，推荐启用企业微信官方「微信插件」能力：

1. 登录企业微信管理后台 → **应用管理 → 自建 → 创建应用**（如「财务审批助手」），记录 `AgentId` 和 `Secret`，并在「我的企业」获取 `CorpID`。
2. 在「财务通」管理后台 **模板与设置** 页面：
   - 填写「系统公开访问基址（`publicBaseUrl`）」，例如 `https://finance.your-company.com`；
   - 选择通知渠道为 `企业微信自建应用 (wecom)`，填入 `CorpID`、`AgentId`、`Secret`；
   - 上传企业微信后台下载的域名校验文件 `WW_verify_*.txt`（服务端将自动托管于 `GET /WW_verify_*.txt`），随后在企微应用「网页授权及 JS-SDK / 可信域名」完成校验。
3. 在「用户管理」中为需要接收通知的员工/财务/老板填写对应的企业微信 `UserID`。
4. **关键一步**：在企业微信管理后台 **我的企业 → 微信插件** 中获取关注二维码，让老板使用**个人微信扫码关注**。配置完成后，审批通知卡片会直接推送到老板的个人微信聊天列表中，点击即可直达待签单据页。

> **内网 + CF 穿透无固定出口 IP 说明**：  
> 企业微信自建应用 API 需要配置「企业可信 IP」。若内网主机没有固定公网出口 IP，可二选一：  
> 1. 在 `.env` 中配置拥有固定出口 IP 的反向代理 `WECOM_API_PROXY`；  
> 2. 在后台将通知渠道切换为 **企业微信群机器人 Webhook (`webhook`)**，免可信 IP 限制。

---

## 财务 1:1 打印模板定制

内置模板位于源码目录 [apps/server/templates/vouchers/](apps/server/templates/vouchers/)：

- `expense.html`（通用费用报销单）
- `travel.html`（差旅费报销单）
- `payment.html`（借款 / 对公付款申请单）
- `print-base.css`（A4 竖版 `210mm × 297mm` 与 A5 横版 `210mm × 148mm` 基础样式）

拿到财务真实纸质样表或 Excel 后，可在不修改业务代码与安卓 APK 的前提下直接微调列宽、行高与抬头位置。在 Docker 部署环境下，将修改后的同名文件放入宿主机 **`./data/templates/`** 目录即可热覆盖内置模板（立即生效，无需重建镜像）。

---

## 安卓 APK 构建、下载与私有更新

本仓库已配置 Capacitor 6 Android 工程（`apps/web/android`）与 GitHub Actions 云端打包流水线：

1. 在 GitHub 仓库进入 **Actions → Build Android APK**，手动点击 **Run workflow**（或推送 `v*` 标签如 `git tag v0.1.0 && git push --tags`）。
2. 构建完成后在 Workflow 运行详情页底部 **Artifacts** 下载 `caiwutong-android-debug-apk`（内含 `app-debug.apk`）。
3. **手机端使用**：安装 APK 后，在登录页底部展开「服务器连接设置」，填入公司服务器地址（如 `https://finance.your-company.com` 或局域网 `http://192.168.1.10:3000`）即可登录使用。
4. **私有热更新托管**：将新版本 APK 重命名为 `caiwutong-latest.apk` 放入服务端 `./data/releases/android/`，并同步更新 `.env` 中的 `APP_VERSION`（如 `0.2.0`），客户端启动时会自动请求 `/api/app/version` 提示下载覆盖安装。

---

## 设计文档与验证命令

- 完整架构与业务设计文档见：[docs/design.md](docs/design.md)
- 常用开发与验证命令：
  - `npm run typecheck`：全仓 TypeScript / Vue 类型检查
  - `npm test`：运行 shared / server / web 全量测试
  - `npm run build`：按依赖顺序编译全部工作区
