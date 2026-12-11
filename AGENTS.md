# AGENTS.md — 维护说明（面向 AI 代理）

本文件是给在本仓库里动手的代理 / 自动化看的操作手册。人类用户看 [README.md](./README.md)；**先读完本文件再改代码**。本地修改源码，测试、构建与真实内核验证交给云端 CI；提交与发布按第 6、7 节执行，结果必须读取实际 CI 记录。

- 仓库：`skullvek/Mihomo-RouteKit`
- 内容：仅维护 Clash Verge Rev、FlClash 两份 Mihomo 覆写脚本，以及共用规则补丁、回归测试和文档。CI、下载入口和维护文档均只覆盖这两端。
- 定位：**只提供覆写脚本，不提供节点、订阅或任何网络接入服务**

## 1. 一句话架构

脚本保留订阅里的 `proxies` / `proxy-providers`，**重建**主策略组、主分流规则和整段 DNS，并合并本项目的 Rule Providers。保留 `sub-rules` 并解析其出站依赖。因此换机场通常不用改脚本。

每次执行产出：**18 个固定主策略组 + 每个已确认有节点的地区 2 组**（可见聚合组 + 隐藏 `url-test`；9 个地区全有时共 36 组，单地区机场 20 组，节点清单未知则保留全部地区）、**43 个 `SKULL_*` Rule Provider**（38 个上游 `.mrs` 经 jsDelivr `@meta` + 3 个自维护 `domain/text` 经 Raw + 2 个内置规则集）、**65 / 69 条主分流规则**（Clash Verge Rev / FlClash）、完整 `dns` 段。

## 2. 目录地图

| 路径 | 作用 | 关键点 |
| --- | --- | --- |
| `Clash-Verge-Rev-mihomoScript.js` | 桌面端入口 `main(config, profileName)` | 会写 `tun` 缺省项、`mode`、`find-process-mode: strict` |
| `FlClash-mihomoScript.js` | 多平台入口 `main(config)` | QuickJS 安全：**不用 `Object.fromEntries`、`Intl`**；客户端字段一律不写 |
| `rules/direct.list` | `SKULL_CustomDirect`，先于 CN 分类直连 | 只写域名，一行一个 |
| `rules/proxy.list` | `SKULL_CustomProxy`，先于 CN 分类走 `国外流量` | 同上 |
| `rules/fake-ip-filter.list` | `SKULL_FakeIPFilter`，仅排除 Fake-IP | 不改变直连/代理去向 |
| `rules/ip-check.list` | `SKULL_IPCheck`，公网 IP 检测直接走 `全球手动` | 只写精确主机名；同步两份脚本的内置 payload，无远端下载 |
| `rules/ai-international.list` | `SKULL_ChinaAIInternational`，独立走 `国产 AI 国际版` | 只写核实的国际版精确主机名；同步两份脚本的内置 payload |
| `tests/validate.js` | `node --test` 回归 | 契约、地区裁剪、两端一致性、规则文件格式 |
| `tests/fixtures/*.json` | 5 份合成订阅 | 全部假数据，**不得写入真实订阅** |
| `tests/repair.test.js` / `tests/repair-cases.js` | 审计行为回归与共享合成输入 | 含依赖循环、同名与子规则引用；先补回归再改生产脚本 |
| `tests/mihomo-ci.js` / `tests/routing-ci.js` | 固定 v1.19.33 真实内核门禁 | 完整合成配置 `-t`、成员与 dialer、回环 UDP、DNS 和规则集更新 |
| `tests/performance-ci.js` | 云端等价性能门禁与基准 | 固定优化前 SHA，完整输出 + 有序告警对拍（含复用 VM），构造次数门禁，计时仅作证据；有意改行为时需同步审查基线与契约 |
| `tests/engine-cases.js` + `tests/quickjs_check.py` | Node ↔ 真实 QuickJS 对照 | 只在 CI 跑（本地通常没有 `quickjs`） |
| `.github/workflows/validate.yml` | push / PR / 手动触发 | 语法 → Node → QuickJS → 固定 Mihomo |
| `assets/proxy-groups.png` | README「结构总览」用的结构图 | 组顺序或默认值变了必须重画，**图不能与脚本矛盾** |
| `README.md` | 用户文档 | 见第 5 节的同步点清单 |

## 3. 不可破坏的契约

1. **两端一致**：共同逻辑必须同时改两份脚本；仅按 3.4 保留客户端差异。
2. **绝不抛错**：任何异常必须就地降级 + `[SKULL]` 告警。Clash Verge Rev 在脚本抛错时会**丢弃整份覆写**并回退原配置，用户会看到「脚本不生效」。降级目标用 `REJECT` 而不是 `DIRECT`，避免未知流量意外直连。
3. **`console.error` 只传一个参数**（CVR 注入的 console 会静默丢弃多余参数），先拼好字符串再打印。
4. **默认值与选项集合**：

   | 组 | 类型 | 选项 | 默认 |
   | --- | --- | --- | --- |
   | `全球手动` / `自动选择` / `国外流量` | `select` / `url-test` / `select` | 无 `DIRECT` | 首位 / 全节点测速 / **`default-selected: 全球手动`** |
   | `漏网之鱼` | `select` | `国外流量`→`全球手动`→`自动选择`→`DIRECT` | `国外流量` |
   | AI 四组（含国产 AI 国际版） | `select` | 全球手动 / 自动选择 / 订阅实际地区的聚合组 | **`default-selected: 全球手动`**，无 `DIRECT` |
   | Google / GitHub / X / YouTube / 流媒体 / Telegram / WhatsApp | `select` | 上述 + `DIRECT` | **`default-selected: 全球手动`** |
   | Microsoft / Apple / 游戏平台 | `select` | 同上 | **`default-selected: DIRECT`** |
   | 地区聚合 1–9 | `select` | 该地区隐藏自动组 + 该地区全部节点；**完整且可确认的清单里没有该地区节点时不建组；未知时保留全部地区**；归属只看节点名第一个 `｜` / `|` 之前的部分，中转标签不参与判定 | 首位 |
   | 地区自动 1–9 | `url-test` | `hidden: true`，只供聚合组调用；与聚合组一一对应 | — |

   `default-selected` 是字符串成员名；`select` 组没有它就从选项第一项开始。改动默认值时必须在 `tests/validate.js` 的 `core design contracts` 里加断言。
5. **规则顺序固定**（UDP 遇到不支持 UDP 的出站会继续匹配）：
   LAN → 2 条 `PROCESS-NAME`（WhatsApp，进程查找有效时）→ NotebookLM/Gemini 固定后缀 → OpenAI/Claude/Gemini → `SKULL_ChinaAIInternational` → 本地核心代理后缀 →（仅 FlClash）`pool.ntp.org` 与 UDP/123、Cloudflare `INNER` 探针 → `SKULL_IPCheck` → `SKULL_CustomDirect` → `SKULL_CustomProxy` → `apple@cn` / `microsoft@cn` / 国内游戏与下载 CDN → 7 个游戏平台 → 10 个服务组 → `cn` → `geolocation-!cn` → 6 条 IP（`no-resolve`）→ China IP → `MATCH,漏网之鱼`。
   AI、本地核心代理后缀、IP 检测、代理补丁及 `geolocation-!cn` 每条路由后紧接同条件 `REJECT`；末尾仍保留 `MATCH,REJECT`。不要改变普通服务组可选 `DIRECT` 的契约。改顺序前先核对重叠域名。
6. **DNS 结构**：fake-ip `198.18.0.1/16` + `blacklist`（只继承订阅中同为 blacklist 的 filter）；国内域名/自定义直连走国内 DoH `#DIRECT`；默认与境外走 Cloudflare/Google DoH `#国外流量`；AI 域名、本地核心代理后缀、IP 检测的 `nameserver-policy` 与业务规则共用对应出口（IP 检测走 `#全球手动`）。`direct-nameserver` 与 `proxy-server-nameserver` 使用国内 DoH，节点域名单独解析防止循环。`direct-nameserver-follow-policy: true`，直连拨号也遵守明确 policy；未命中 policy 时回落 `direct-nameserver`。
7. **`rules/*.list` 只写域名**：`+.example.com` 匹配主域与全部子域，裸域名精确匹配。不写 `DOMAIN-SUFFIX,`、策略名或 `payload:`。CI 会校验格式、重复行、直连/代理冲突，并拒绝把共享父域整体代理（如 `mchost.guru`、`aliyuncs.com`）。
8. **provider/判环语义**：provider 先对原名/原 YAML 类型过滤，再应用 override；只有可完整枚举且过滤/改名语义可靠的 inline payload 可裁剪，HTTP/file payload 仅 fallback。正则匹配为 true/false/未知，未知不得用于删地区或认定循环。显式组成员不应用 `filter`，仅应用排除式与 AdapterType 类型；保留引用与有效执行图分离，纯组拓扑环仍须切断。`default-selected` 是偏好。畸形 `use` 必须规范化、告警，空组用 REJECT，不能只避开 JS 异常。
9. **不得提交**真实订阅 URL、节点密码、UUID、Token、Cookie；测试数据一律用 `*.example` 假域名。
10. **无缓存保护与继承边界**：`CRITICAL_PROXY_SUFFIXES`、`SKULL_IPCheck`、`SKULL_ChinaAIInternational` 的业务规则及 DNS policy 不依赖远端；HTTP `payload` 只作内置快照，会被有效缓存或下载替换。`SKULL_CustomProxy.payload` 的来源 SHA 记在 `tests/performance-ci.js`，仅在有意刷新快照时更新，不跟随普通热更新。Mihomo 会解析全部 `sub-rules`，因此脚本保留其目标旧组，改写冲突别名；`SUB-RULE` 的目标是子规则名称，不按代理组改写。订阅中的专用入站仍可指定子规则，主规则的出口约束不覆盖该链。

### 3.4 两端允许的差异

| 项 | Clash Verge Rev | FlClash |
| --- | --- | --- |
| `tun` | 只补缺失项，不强制开启 | 不写 |
| `mode` / `unified-delay` | 写入，但客户端可回写 | 不写 |
| `tcp-concurrent` / `find-process-mode` | `true` / `strict` | 不写 |
| `profile.store-selected` | `true` | 不写（FlClash 自管） |
| 系统校时 | 不追加专门规则 | `pool.ntp.org`（含国内 DoH policy）及 UDP/123 直连 |
| 内置出口 IP | 使用共享精确主机清单 | 额外匹配 `www.cloudflare.com` 的 `INNER` TCP/443 至 `全球手动`，接同条件 `REJECT`；不改普通访问和 DNS |

## 4. 改一个功能要动哪些文件

- **普通域名判错** → `rules/direct.list` 或 `rules/proxy.list`，不改脚本。新增必须脱离网络数据保护的核心域名才改两份脚本的本地声明及回归。
- **某服务需要真实 IP** → `rules/fake-ip-filter.list`（只影响 Fake-IP，不改去向）。
- **公网 IP 回显入口** → `rules/ip-check.list` + 两端 `SKULL_IPCheck.payload`。不加入共享父域、用于对比分流的探针、DNS 泄漏随机域名或公共 STUN；CI 对比内置条目和清单。
- **客户端内置 IP 检测** → 从对应发布版源码核对所有备用服务。专用主机进入共享清单；FlClash 的 Cloudflare trace 必须保留 `IN-TYPE,INNER`、TCP、精确主机名和端口 443 限定，不加入域名清单或 DNS policy。测试同目标的内核探针与普通请求出口不同；不承诺覆写能接管客户端自行直连的请求。
- **国产 AI 国际版入口** → `rules/ai-international.list` + 两端 `SKULL_ChinaAIInternational.payload`。用官方文档、地区端点或公开客户端区分国内版；未核实或共用的主机不入新组。普通代理补丁保留，供旧版和未命中内置集的主机使用。
- **`全球手动` 排序**：地区分桶 + 同地区保留订阅原顺序（`.map(...).sort(rank, country, index)`），不要再引入按名称重排——用户是按机场自己的顺序找节点的。欧洲与「其他地区」是唯一的多国混排大区，桶内用 `countryKey`（节点名开头的国旗，代理对比较，不依赖 `u` 标志）做二级分组，否则机场按线路类型排序时同国家节点会被拆开。
- **策略组结构、默认值、节点识别、DNS、TUN** → 两端公共逻辑 + `tests/validate.js` + README；策略组展示变化还需同步结构图。
- **新增服务组**：两份脚本同时加组与规则（检查规则位置），同步测试断言、README 组顺序表和结构图。
- **地区组按订阅动态出现**：`REGION_AVAILABILITY`（2.1 节，复用 `FILTER` / `REGION_EXCLUDE` 判定节点名；两者都由 `LEADING_BODY` 生成，只匹配节点名第一个 `｜` / `|` 之前的部分）→ `REGION_DEFS` / `ACTIVE_REGIONS`（4 节）→ 组列表用 `...ACTIVE_REGIONS.map(...)` 展开；`preserveDependencies` 里的 `missingRegionNames` 负责把旧组对已跳过地区组的引用改指 `国外流量`。改判定逻辑要同步两份脚本，并在 `tests/validate.js` 的 `region groups follow the subscription` 里补断言。

## 5. README 同步点

行为变更通常要同步这几处，漏一处就会出现文档与代码矛盾：

1. 核心特性表
2. 默认分流逻辑表
3. 「结构总览」图与图下说明
4. 常用国际服务 / 游戏平台 / 基础组 / AI 组小节
5. 快速开始的两行版本表
6. 版本说明句（「两份脚本顶部版本标识当前统一为 …」，在快速开始的版本表下方）
7. 必要时 `assets/proxy-groups.png` 重新出图（顺序、默认值、组数变化时）

README 记录当前用法与行为。维护变更通过 Git 提交说明记录，可从 [GitHub 提交历史](https://github.com/skullvek/Mihomo-RouteKit/commits/main/) 查阅。

## 6. 验证

本轮及当前维护工作流只修改本地源码；测试、构建与真实内核执行均交给云端 CI，不在本机运行。下面是 CI/审核命令；不得把新增验证代码当成已通过。

```bash
node --check Clash-Verge-Rev-mihomoScript.js
node --check FlClash-mihomoScript.js
node --test tests/validate.js tests/repair.test.js
node tests/performance-ci.js

# 打印每个 fixture 实际建出的地区组，确认裁剪逻辑
node -e 'const {execute,SCRIPTS,fixture}=require("./tests/helpers");for(const f of SCRIPTS){for(const n of ["direct-proxies","provider-only","mixed-provider"]){const c=execute(f,fixture(n));console.log(f,n,c["proxy-groups"].length,c["proxy-groups"].map(g=>g.name).filter(x=>/聚合$|^其他地区$/.test(x)).join(","));}}'

# 打印两端实际生效的默认项，别只看代码
node -e 'const {execute,SCRIPTS}=require("./tests/helpers");for(const f of SCRIPTS){const c=execute(f,require("./tests/fixtures/direct-proxies.json"));console.log(f,c["proxy-groups"].filter(g=>g["default-selected"]).map(g=>g.name+"="+g["default-selected"]).join(", "));}'
```

- QuickJS 对照需要 `python -m pip install quickjs`；Hermes 自带 venv 通常装不了，**交给 CI**（`gh run list -R skullvek/Mihomo-RouteKit -L 3`），并在汇报里说明「CI 通过」而不是「本地通过」。
- CI 下载固定 `v1.19.33` Linux amd64 `.gz` 内核，运行 `node tests/mihomo-ci.js "$RUNNER_TEMP/mihomo/mihomo"`。完整合成配置保留规则/DNS 引用但使用本地规则文件；`-t` 必须同时满足退出码和 `test is successful` 日志。
- 运行态检查输出 dialer 与 `/proxies` 成员，含 HTTP fallback 切换日本/美国。副本关闭 DNS/TUN/NTP/入站端口、移除远端规则、MATCH REJECT、禁用测速（组转 select / provider health-check 关闭）；只从回环合成服务器以显式 DIRECT 下载，每个子进程 finally 停止并 wait，失败留配置/日志。CI 不连真实节点；远端规则可达性、客户端后处理、TUN/DNS 泄露仍需设备验证。

## 7. 版本号与提交

- 版本标识在两份脚本顶部：`// Version: YYYY.MM.DD-rN`。
- **行为变更**（规则、默认值、DNS、组结构）→ 两端统一 bump 版本，并更新 README 的两行版本表与版本说明句。
- **纯文档 / 纯测试** → 不动版本号。
- 提交信息用 `feat:` / `fix:` / `docs:` / `test:` 前缀，一句话说清改了什么。
- 获授权提交发布时直接推 `main`，不走 PR；推完报告 commit id、`git ls-remote origin main` 与 CI 结果。
- 避免改写已推送的历史；确实需要时用 `--force-with-lease`，并在汇报里明确说明。

## 8. 已知坑

- **CRLF 仓库**：`.gitattributes` 里是 `*.md text`。多行 `patch` 的 `old_string` 容易因 CRLF 失配——按单行锚点改，或用 Python 在字节层替换，改完断言「无孤立 LF」。
- **README 整篇 diff**：若某次提交把 README 存成 CRLF 二进制（`git ls-files --eol` 显示 `i/-text`），diff 会变成 900+ 行噪声。修法是 `.gitattributes` 标 `*.md text` 后重新 add；必要时 amend 并用 `--force-with-lease`。
- **`direction LR/TB` 写在 subgraph 里会被忽略**（父图为 `LR` 时），表现为加不加 `direction` 的 `viewBox` 完全一致——要变布局就拆子图，别跟渲染器较劲。
- **Mermaid 10 与 11 的布局宽度不同**：GitHub 用 10.x，本地验证要以 10.9.1 为准；宽度尽量压在 950px 以内，否则被缩成小字。
- **GitHub 的 Mermaid 在跨域 iframe 里渲染**：页面 DOM 查不到图内 `<svg>` 是正常的，判断标准是 `iframe[src*="markdown/mermaid"]` 的数量。
- **客户端会在脚本之后回写自己的设置**：`mode`、`unified-delay`、顶层 `ipv6`、`find-process-mode`、TUN 全部以 App 为准，脚本里写了也可能被覆盖——不要承诺「脚本已强制」。
- **别写死 36 组**：地区组数量由订阅节点决定——`direct-proxies.json` 只有香港 / 美国 → 22 组，`provider-only.json` 只有 NRT → 20 组，`mixed-provider.json` 是新加坡 + 台湾 → 22 组。断言组数前先看 fixture 里到底有哪些地区；远端/file fallback、未知或畸形 inline 清单、不确定 regexp2/改名都会退回 9 个地区全保留。
- **WhatsApp `PROCESS-NAME`**：依赖宿主能查到桌面进程；没有进程信息时靠 `whatsapp.mrs` 域名和 `facebook.mrs` Meta 网段，未识别的 P2P UDP 回落通用规则。
- **FlClash 的 DNS 覆写**：客户端 DNS 字段覆写或追加系统 DNS 会改变结果；排查时检查最终生效配置，不以脚本输出代替。

## 8.1 地区归属的两个易错点

- **中转标签**：`🇯🇵日本01｜HK｜三网优化` 的第二个字段是中转入口，出口是日本。`REGION_PATTERN_BODY` 的字母边界必须是 `[^A-Za-z｜|]`，把 `｜` / `|` 加回去就会让中转地（香港）抢走整批节点。
- **未收录国旗**：`🇧🇷巴西01｜HK｜…` 的开头没有已知地区标识，按设计归「其他地区」，不进香港聚合；新增地区时同步 `REGION_KEYS`、`REGION_DEFS` 与 `tests/validate.js` 的 `relay tags never hijack the node's own region`。

## 9. 不要做的事

- 不要为了让测试通过去改测试断言（除非契约本身被有意修改，并在提交信息里说明）。
- 不要无条件保留机场原策略组；只有 `preserveDependencies()` 判定被引用的才保留，并隐藏。
- 不要在 AI 组、`国外流量` 里加 `DIRECT`，也不要让 AI 组引用可切到 `DIRECT` 的上级组。
- 不要整体代理共享父域（`mchost.guru`、`aliyuncs.com`、`tencentcloudapi.com` 等）。
- 不要在 README 里贴真实订阅、节点名、截图中的凭据。
