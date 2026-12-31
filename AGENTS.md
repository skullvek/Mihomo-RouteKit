# AGENTS.md — 维护说明（面向 AI 代理）

本文件是给在本仓库里动手的代理 / 自动化看的操作手册。人类用户看 [README.md](./README.md)；**先读完本文件再改代码**。本地修改源码，测试、构建与真实内核验证交给云端 CI；提交与发布按第 6、7 节执行，结果必须读取实际 CI 记录。

- 仓库：`skullvek/Mihomo-RouteKit`
- 内容：仅维护 Clash Verge Rev、FlClash 两份 Mihomo 覆写脚本，以及共用规则补丁、回归测试和文档。CI、下载入口和维护文档均只覆盖这两端。
- 定位：**只提供覆写脚本，不提供节点、订阅或任何网络接入服务**

## 1. 一句话架构

脚本保留订阅里的 `proxies` / `proxy-providers`，**重建**主策略组、主分流规则和整段 DNS，并合并本项目的 Rule Providers。保留 `sub-rules` 并解析其出站依赖。因此换机场通常不用改脚本。

有节点或 provider 时，两端均生成 **19 个固定主策略组 + 每个已确认有节点的地区 2 组**（可见聚合组 + 隐藏 `url-test`，清单未知时保留全部地区）。Clash Verge Rev / FlClash 分别生成 **99 / 101 条主规则**、**47 / 44 个项目规则集**及完整 `dns` 段。两端共用 39 个 `@meta` 上游 `.mrs`、3 个 Raw 补丁和 2 个内置规则集。桌面端另有 3 个本地 DNS 规则集。

## 2. 目录地图

| 路径 | 作用 | 关键点 |
| --- | --- | --- |
| `src/routekit.js.in` / `scripts/sync-scripts.js` | 双端模板与同步工具 | 公共逻辑只改模板，专属代码放在 `// @client cvr` 或 `// @client flclash` 与 `// @endclient` 之间 |
| `src/patch-snapshots.json` | `SKULL_CustomDirect` 与 `SKULL_CustomProxy` 的内置快照 | 发布时由 `--refresh-snapshots` 从两份补丁清单刷新，日常 `--write` 读取已有快照 |
| `Clash-Verge-Rev-mihomoScript.js` | 桌面端入口 `main(config, profileName)` | 会写 `tun` 缺省项、`mode`、`find-process-mode: strict` |
| `FlClash-mihomoScript.js` | 多平台入口 `main(config)` | QuickJS 安全：**不用 `Object.fromEntries`、`Intl`**；客户端字段一律不写 |
| `rules/direct.list` | `SKULL_CustomDirect`，先于普通服务和境内外通用分类直连 | 只写域名，一行一个 |
| `rules/proxy.list` | `SKULL_CustomProxy`，先于普通服务和境内外通用分类走 `国外流量` | 同上 |
| `rules/fake-ip-filter.list` | `SKULL_FakeIPFilter`，仅排除 Fake-IP | 不改变直连/代理去向 |
| `rules/ip-check.list` | `SKULL_IPCheck`，公网 IP 检测直接走 `全球手动` | 只写精确主机名；同步两份脚本的内置 payload，无远端下载 |
| `rules/ai-international.list` | `SKULL_ChinaAIInternational`，独立走 `国产 AI 国际版` | 只写核实的国际版精确主机名；同步两份脚本的内置 payload |
| `tests/validate.js` | `node --test` 回归 | 契约、地区裁剪、两端一致性、规则文件格式 |
| `tests/fixtures/*.json` | 5 份合成订阅 | 全部假数据，**不得写入真实订阅** |
| `tests/repair.test.js` / `tests/repair-cases.js` | 审计行为回归与共享合成输入 | 含依赖循环、同名与子规则引用；先补回归再改生产脚本 |
| `tests/compat.test.js` / `tests/compat-cases.js` | 兼容性回归 | 对 `6b876fb` 检查预期失败，候选版执行同一断言。新增合成场景在 Node、QuickJS 和 Mihomo 间共享 |
| `tests/mihomo-ci.js` / `tests/routing-ci.js` / `tests/health-ci.js` | Mihomo v1.19.33 与 v1.19.35 | 合成配置 `-t`、成员与 dialer、回环 UDP、DNS、Fake-IP、规则更新及测速 |
| `tests/dialer-performance-ci.js` / `tests/compat-delta.js` | 拨号图开销与兼容性预期 | 只转换历史输出中的已审核差异，保留候选完整配置、键序和有序诊断 |
| `tests/performance-ci.js` | 云端等价性能门禁与基准 | 固定优化前 SHA，完整输出 + 有序告警对拍（含复用 VM），构造次数门禁，计时仅作证据；有意改行为时需同步审查基线与契约 |
| `tests/engine-cases.js` + `tests/quickjs_check.py` | Node ↔ 真实 QuickJS 对照 | 只在 CI 跑（本地通常没有 `quickjs`） |
| `.github/workflows/validate.yml` | push / PR / 手动触发 | 生成一致性、Node、QuickJS、两个 Mihomo 版本及 `tests/host-ci/` 的 CVR 和 Concord 检查 |
| `.github/workflows/upstream.yml` / `tests/upstream.py` | 清单与快照等变更推送、每周及手动触发 | 检查上游 `.mrs` 可用性和格式，使用隔离 Mihomo 核对 CDN 文件分流，核对文本规则下代表域名的业务与 DNS 分流，并报告 CN / Foreign 重叠变化 |
| `assets/proxy-groups.png` | README「结构总览」用的结构图 | 组顺序或默认值变了必须重画，**图不能与脚本矛盾** |
| `README.md` | 用户文档 | 见第 5 节的同步点清单 |

## 3. 不可破坏的契约

1. **两端一致**。公共模板、两份内置清单和补丁快照是源码。用 `node scripts/sync-scripts.js --write` 同步两份独立 JS，CI 用 `--check` 比较差异。保持脚本原名与 Raw 下载地址。仅按 3.4 保留客户端差异。
2. **绝不抛错**：任何异常必须就地降级 + `[SKULL]` 告警。Clash Verge Rev 在脚本抛错时会**丢弃整份覆写**并回退原配置，用户会看到「脚本不生效」。降级目标用 `REJECT` 而不是 `DIRECT`，避免未知流量意外直连。
3. **日志限额**。每类异常最多展示 8 条样本，单次运行最多 64 条详情（含提示），正文最多 640 个 UTF-16 码元。另留一行异常汇总，提示不算异常。`console.error` 只传一个字符串，日志失败不能中断配置修复。
4. **默认值与选项集合**：

   | 组 | 类型 | 选项 | 默认 |
   | --- | --- | --- | --- |
   | `全球手动` / `自动选择` / `国外流量` | `select` / `url-test` / `select` | 无 `DIRECT` | 首位 / 全节点测速 / **`default-selected: 全球手动`** |
   | `漏网之鱼` | `select` | `国外流量`→`全球手动`→`自动选择`→`DIRECT` | `国外流量` |
   | AI 四组（含国产 AI 国际版） | `select` | 全球手动 / 自动选择 / 订阅实际地区的聚合组 | **`default-selected: 全球手动`**，无 `DIRECT` |
   | Google / GitHub / X / YouTube / 流媒体 / Telegram / WhatsApp / Microsoft / Apple / 游戏平台 | `select` | 上述 + `DIRECT` | **`default-selected: 全球手动`** |
   | `广告拦截`（游戏平台之后、地区组之前） | `select` | `REJECT` → `PASS` | **`default-selected: REJECT`** |
   | 地区聚合 1–9 | `select` | 该地区隐藏自动组 + 该地区全部节点；**完整且可确认的清单里没有该地区节点时不建组；未知时保留全部地区**；归属只看节点名第一个 `｜` / `|` 之前的部分，中转标签不参与判定 | 首位 |
   | 地区自动 1–9 | `url-test` | `hidden: true`，只供聚合组调用；与聚合组一一对应 | — |

   `default-selected` 是字符串成员名；`select` 组没有它就从选项第一项开始。改动默认值时必须在 `tests/validate.js` 的 `core design contracts` 里加断言。
5. **规则顺序固定**（UDP 遇到不支持 UDP 的出站会继续匹配）：
   LAN（域名 + 私有 IP `no-resolve`）→ 2 条 `PROCESS-NAME`（WhatsApp，进程查找有效时）→ NotebookLM/Gemini 固定后缀 → OpenAI/Claude/Gemini → `SKULL_ChinaAIInternational` → 本地核心代理后缀 → `cn.pool.ntp.org` 及子域（两端）→（仅 FlClash）Cloudflare `INNER` 探针 → `SKULL_IPCheck` → `SKULL_CustomDirect` → `SKULL_CustomProxy` → `SKULL_Ads` → `apple@cn` / `microsoft@cn` / 国内游戏与下载 CDN → 7 个游戏平台域名集 → 14 个国际服务域名集 → `geolocation-!cn` → `cn` → 5 条服务 IP（`no-resolve`）→ China IP（`no-resolve`）→ `MATCH,漏网之鱼`。
   WhatsApp 进程、AI、本地核心代理后缀、IP 检测、代理补丁、游戏平台、14 条国际服务域名、5 条服务 IP（`no-resolve`）及 `geolocation-!cn` 每条路由后紧接同条件 `REJECT`；末尾仍保留 `MATCH,REJECT`。不要改变普通服务组可选 `DIRECT` 的契约。改顺序前先核对重叠域名。`SKULL_ChinaIP` 仅匹配已有地址，只有未知域名时默认经 `国外流量`。`+.pool.ntp.org` 仅用于 Fake-IP 排除，UDP/123 按正常规则匹配。
   `RULE-SET,SKULL_Ads,广告拦截` 必须是单条规则。`REJECT` 拒绝连接，`PASS` 继续分流。使用 `requireProxy` 会追加同条件拒绝并阻断 `PASS`。`SKULL_Ads` 只匹配连接，DNS policy 与 Fake-IP 排除沿用原有规则。
6. **DNS 结构**
   - fake-ip `198.18.0.1/16` + `blacklist`（只继承订阅中同为 blacklist 的 filter）。
   - `default-nameserver` 使用 `https://223.5.5.5/dns-query` 和 `https://223.6.6.6/dns-query` 引导。LAN 使用 `system`，冷启动快照覆盖 `.internal` 和私网反向查询，`*.internal` 排除 Fake-IP。
   - 自定义直连及明确的 Apple CN / Microsoft CN / 国内游戏和下载 CDN 走国内 DoH `#DIRECT`。补丁之后 DNS 优先级为国内专用集合 → 21 个普通服务/游戏平台域名集合和 `SKULL_Foreign` → `SKULL_China`。
   - 国际服务、境外及默认查询走 Cloudflare/Google DoH `#国外流量`，手动切换业务组为 `DIRECT` 时也遵循该策略。AI 域名、本地核心代理后缀、IP 检测的 `nameserver-policy` 与业务规则共用对应出口（IP 检测走 `#全球手动`）。
   - 直连拨号复用主解析器，保留 `direct-nameserver-follow-policy: true`，省去独立 `direct-nameserver`。`proxy-server-nameserver` 单独使用国内 DoH 解析节点域名，防止循环。
7. **`rules/*.list` 只写域名**：`+.example.com` 匹配主域与全部子域，裸域名精确匹配。不写 `DOMAIN-SUFFIX,`、策略名或 `payload:`。CI 会校验格式、重复行、直连/代理冲突，并拒绝把共享父域整体代理（如 `mchost.guru`、`aliyuncs.com`）。
8. **provider/判环语义**：provider 先对原名/原 YAML 类型过滤，再应用 override；只有可完整枚举且过滤/改名语义可靠的 inline payload 可裁剪，HTTP/file payload 仅 fallback。正则匹配为 true/false/未知，未知不得用于删地区或认定循环。显式组成员不应用 `filter`，仅应用排除式与 AdapterType 类型；保留引用与有效执行图分离，纯组拓扑环仍须切断。`default-selected` 是偏好。畸形 `use` 必须规范化、告警，空组用 REJECT，不能只避开 JS 异常。
9. **不得提交**真实订阅 URL、节点密码、UUID、Token、Cookie；测试数据一律用 `*.example` 假域名。
10. **无缓存保护与继承边界**
    - `CRITICAL_PROXY_SUFFIXES`、`SKULL_IPCheck`、`SKULL_ChinaAIInternational` 的业务规则及 DNS policy 不依赖远端。
    - HTTP `payload` 只作内置快照，会被有效缓存或下载替换。`SKULL_China` 内置国内常用站点及 `.cn`、`.中国`、`.中國` 后缀。
    - 直连和代理的快照取自 `src/patch-snapshots.json`。普通热更新仅修改相应 `.list`，发布时用 `node scripts/sync-scripts.js --refresh-snapshots` 刷新两份快照。
    - `./ruleset/skull/` 下使用 `custom-v2-direct.list` 与 `custom-v2-proxy.list` 隔离旧缓存。FlClash v0.9.6 会重设路径，升级后需手动刷新这两个规则集。
    - Mihomo 会解析全部 `sub-rules`，因此脚本保留其目标旧组，改写冲突别名；`SUB-RULE` 的目标是子规则名称，不按代理组改写。订阅中的专用入站仍可指定子规则，主规则的出口约束不覆盖该链。

11. **依赖修复**。对象或四段字符串 tunnel 都要检查目标。旧组无成员来源时降级为 `REJECT`。未指定空组出口时显式设置 `empty-fallback: REJECT`，可证明生效的静态 fallback 参与拨号判环，未知清单不作为空组证明。`empty-fallback` 仅引用静态出站。子规则缺失或成环时按原条件拒绝。订阅规则集与项目重名时保留订阅原名，检查项目别名、缓存路径、主规则、DNS 和 Fake-IP 引用。
12. **特殊出站和测速**。`SPECIAL_TYPES` 同时约束手动组、自动加入的成员及地区裁剪。保留显式 `health-check.enable: false`。不同 URL 的测速组仍可能向 Mihomo 注册额外探测。

### 3.4 两端允许的差异

| 项 | Clash Verge Rev | FlClash |
| --- | --- | --- |
| DNS 策略 | `rule-set:` 前缀分层使用大小写，保持 CVR 排序后 LAN、AI、NTP、IP 检测及补丁的优先级，接 `RULe-Set` 国内专用、`RULe-sET` 国际服务和境外集合，最后是小写通用 CN。固定后缀使用 `SKULL_GeminiLocal`、`SKULL_CoreProxy` 和 `SKULL_NtpLocal` | 小写前缀和后缀键，保留原顺序 |
| `tun` | 只补缺失项，不强制开启 | 不写 |
| `mode` / `unified-delay` | 写入，但客户端可回写 | 不写 |
| `tcp-concurrent` / `find-process-mode` | `true` / `strict` | 不写 |
| `profile.store-selected` | `true` | 不写（FlClash 自管） |
| 系统校时 | `cn.pool.ntp.org` 及子域直连，国内 DoH 通过 `SKULL_NtpLocal` 指定 | 同一后缀直连，国内 DoH 通过 `+.cn.pool.ntp.org` 指定 |
| 内置出口 IP | 使用共享精确主机清单 | 额外匹配 `www.cloudflare.com` 的 `INNER` TCP/443 至 `全球手动`，接同条件 `REJECT`；不改普通访问和 DNS |

## 4. 改一个功能要动哪些文件

- **普通域名判错** → `rules/direct.list` 或 `rules/proxy.list`，不改脚本。需要脱离下载或缓存的核心后缀才改模板中的 `GEMINI_SUFFIXES` 或 `CRITICAL_PROXY_SUFFIXES`，并补充回归。阿里云中国区的 `cn.alibabacloud.com` 和 `account-cn.alibabacloud.com` 精确直连，国际站和国际控制台分别收录到代理清单。
- **某服务需要真实 IP** → `rules/fake-ip-filter.list`（只影响 Fake-IP，不改去向）。
- **广告误拦** → 用 `PASS` 和新连接复核 `SKULL_Ads`（`category-ads-all.mrs`）。需要固定出口的精确主机可放入直连或代理补丁。修改时检查补丁优先级、服务重叠、TCP/UDP 和开关恢复分流。
- **公网 IP 回显入口** → `rules/ip-check.list` + 两端 `SKULL_IPCheck.payload`。不加入共享父域、用于对比分流的探针、DNS 泄漏随机域名或公共 STUN；CI 对比内置条目和清单。
- **客户端内置 IP 检测** → 从对应发布版源码核对所有备用服务。专用主机进入共享清单；FlClash 的 Cloudflare trace 必须保留 `IN-TYPE,INNER`、TCP、精确主机名和端口 443 限定，不加入域名清单或 DNS policy。测试同目标的内核探针与普通请求出口不同；不承诺覆写能接管客户端自行直连的请求。
- **国产 AI 国际版入口** → `rules/ai-international.list` + 两端 `SKULL_ChinaAIInternational.payload`。用官方文档、地区端点或公开客户端区分国内版；未核实或共用的主机不入新组。普通代理补丁保留，供旧版和未命中内置集的主机使用。
- **`全球手动` 排序**：地区分桶 + 同地区保留订阅原顺序（`.map(...).sort(rank, country, index)`），不要再引入按名称重排——用户是按机场自己的顺序找节点的。欧洲与「其他地区」是唯一的多国混排大区，桶内用 `countryKey`（节点名开头的国旗，代理对比较，不依赖 `u` 标志）做二级分组，否则机场按线路类型排序时同国家节点会被拆开。
- **策略组结构、默认值、节点识别、DNS、TUN** → 两端公共逻辑 + `tests/validate.js` + README；策略组展示变化还需同步结构图。
- **新增服务组**时在模板内添加组与规则，核对规则位置，同步断言、README 组顺序表和结构图。
- **地区裁剪**。`REGION_KEYS` 由 `REGION_DEFS` 派生。`REGION_AVAILABILITY` 与手动排序按最终名称复用 `manualRegionRank`。分类与地区的 `filter`、`exclude` 共用 `leadingPatterns`，仅匹配首个 `｜` 或 `|` 之前的部分。`ACTIVE_REGIONS` 决定展示的组，`missingRegionNames` 将已跳过地区的旧引用改指 `国外流量`。修改时补 `tests/validate.js` 的地区回归。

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
node scripts/sync-scripts.js --check
node --test tests/validate.js tests/repair.test.js tests/compat.test.js
node tests/performance-ci.js
node tests/dialer-performance-ci.js
python -m pip install quickjs==1.19.4
python tests/quickjs_check.py
node tests/mihomo-ci.js "$RUNNER_TEMP/mihomo/mihomo" "$MIHOMO_VERSION"
bash tests/host-ci/check.sh cvr
bash tests/host-ci/check.sh concord

# 打印每个 fixture 实际建出的地区组，确认裁剪逻辑
node -e 'const {execute,SCRIPTS,fixture}=require("./tests/helpers");for(const f of SCRIPTS){for(const n of ["direct-proxies","provider-only","mixed-provider"]){const c=execute(f,fixture(n));console.log(f,n,c["proxy-groups"].length,c["proxy-groups"].map(g=>g.name).filter(x=>/聚合$|^其他地区$/.test(x)).join(","));}}'

# 打印两端实际生效的默认项，别只看代码
node -e 'const {execute,SCRIPTS}=require("./tests/helpers");for(const f of SCRIPTS){const c=execute(f,require("./tests/fixtures/direct-proxies.json"));console.log(f,c["proxy-groups"].filter(g=>g["default-selected"]).map(g=>g.name+"="+g["default-selected"]).join(", "));}'
```

- QuickJS 对照需要 `python -m pip install quickjs`；Hermes 自带 venv 通常装不了，**交给 CI**（`gh run list -R skullvek/Mihomo-RouteKit -L 3`），并在汇报里说明「CI 通过」而不是「本地通过」。
- CI 矩阵将 `MIHOMO_VERSION` 分别设为 `v1.19.33` 与 `v1.19.35`，校验 Linux amd64 压缩包 SHA-256 和 `-v` 输出。`-t` 保留合成 tunnel、规则与 DNS 引用，必须同时满足退出码和 `test is successful` 日志。启动运行态副本前移除 tunnel。
- 成员检查关闭 DNS、TUN、NTP、入站端口及测速，使用 `MATCH,REJECT`。分流检查通过回环 DNS、HTTP、SOCKS 验证 UDP、冷启动、排序和刷新。Fake-IP 与测速使用单独副本，测速检查同 URL 和不同 URL 的启动请求。禁止连接真实节点。每个子进程在 `finally` 停止并等待回收，失败保留合成证据。客户端后处理和设备 DNS、TUN 另行验证。

## 7. 版本号与提交

- 在 `src/routekit.js.in` 顶部维护 `// Version: YYYY.MM.DD-rN`，同步到两份脚本。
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
- **别写死 37 组**：地区组数量由订阅节点决定——`direct-proxies.json` 只有香港 / 美国 → 23 组，`provider-only.json` 只有 NRT → 21 组，`mixed-provider.json` 是新加坡 + 台湾 → 23 组。断言组数前先看 fixture 里到底有哪些地区；远端/file fallback、未知或畸形 inline 清单、不确定 regexp2/改名都会退回 9 个地区全保留。
- **WhatsApp `PROCESS-NAME`**：依赖宿主能查到桌面进程；没有进程信息时靠 `whatsapp.mrs` 域名和 `facebook.mrs` Meta 网段，未识别的 P2P UDP 回落通用规则。
- **FlClash 的 DNS 覆写**：客户端 DNS 字段覆写或追加系统 DNS 会改变结果；排查时检查最终生效配置，不以脚本输出代替。

## 8.1 地区归属的两个易错点

- **中转标签**：`🇯🇵日本01｜HK｜三网优化` 的第二个字段是中转入口，出口是日本。`REGION_PATTERN_BODY` 的字母边界必须是 `[^A-Za-z｜|]`，把 `｜` / `|` 加回去就会让中转地（香港）抢走整批节点。
- **未收录国旗**：`🇧🇷巴西01｜HK｜…` 的开头没有已知地区标识，按设计归「其他地区」，不进香港聚合；新增地区时同步 `REGION_DEFS`、`REGION_PATTERN_BODY` 与 `tests/validate.js` 的 `relay tags never hijack the node's own region`。

## 9. 不要做的事

- 不要为了让测试通过去改测试断言（除非契约本身被有意修改，并在提交信息里说明）。
- 不要无条件保留机场原策略组；只有 `preserveDependencies()` 判定被引用的才保留，并隐藏。
- 不要在 AI 组、`国外流量` 里加 `DIRECT`，也不要让 AI 组引用可切到 `DIRECT` 的上级组。
- 不要整体代理共享父域（`mchost.guru`、`alibabacloud.com`、`qianwenaiapi.com`、`aliyuncs.com`、`myqcloud.com`、`tencentcloudapi.com` 等）。
- 不要在 README 里贴真实订阅、节点名、截图中的凭据。
