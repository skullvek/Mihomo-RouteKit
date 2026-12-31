<div align="center">

# Mihomo RouteKit

**面向 Clash Verge Rev 和 FlClash 的独立分流脚本。**

**换机场，不换代理组，不换分流习惯。**

[![Clash Verge Rev](https://img.shields.io/badge/Clash%20Verge%20Rev-支持-2f81f7)](./Clash-Verge-Rev-mihomoScript.js)
[![FlClash](https://img.shields.io/badge/FlClash-支持-5b6ee1)](./FlClash-mihomoScript.js)
[![Mihomo](https://img.shields.io/badge/内核-Mihomo-orange)](https://github.com/MetaCubeX/mihomo)
[![Validate scripts](https://github.com/skullvek/Mihomo-RouteKit/actions/workflows/validate.yml/badge.svg)](https://github.com/skullvek/Mihomo-RouteKit/actions/workflows/validate.yml)

[快速开始](#快速开始) · [仓库目录](#仓库目录与日常维护) · [代理组架构](#代理组架构) · [分流规则](#分流规则) · [DNS](#dns-设计) · [客户端差异](#客户端差异) · [常见问题](#注意事项)

</div>

> [!IMPORTANT]
> 本仓库只提供 **Mihomo 配置覆写脚本**，不提供代理节点、机场订阅、网络接入或任何售卖服务。Raw 地址是脚本源码地址，**不是订阅地址**。

---

## 项目简介

不同机场往往自带完全不同的代理组、规则和 DNS。每次更换订阅，都重新整理一遍配置既费时，也容易让 AI、DNS、国内直连等关键策略出现偏差。

本项目采用统一覆写思路：

> **保留订阅中的 `proxies` / `proxy-providers`，重建主策略组、主分流规则和 DNS，添加本项目的 Rule Providers。被引用的旧策略组及其传递依赖会保留并隐藏。**

因此，只要新订阅能够正常提供节点，通常无需修改脚本，就可以继续使用同一套代理组结构和分流逻辑。

### 核心特性

| 能力 | 默认行为 |
| --- | --- |
| 国内流量 | 局域网、明确的国内服务和其余命中大陆域名或 IP 规则的流量走 `DIRECT`。境内外通用分类重叠时，优先按境外处理 |
| 基础分流 | `全球手动` / `自动选择` / `国外流量` / `漏网之鱼` 四个基础组；`国外流量` 首次默认 `全球手动`，`漏网之鱼` 默认落 `国外流量` |
| 公网 IP 检测 | 收录的网页、回显 API 及进入内核的客户端内置检测走 `全球手动`；不受 `国外流量` 选项影响 |
| AI 服务 | ChatGPT、Claude、Gemini / NotebookLM、国产 AI 国际版分别分流，**不提供 `DIRECT` 路径**；四组首次默认 `全球手动` |
| 常用国际服务 | Google、GitHub、X、YouTube、流媒体（Netflix / Disney+ / Prime Video / HBO Max / Spotify / TikTok）、Telegram、WhatsApp（域名 + Meta 网段 + 可识别的桌面进程，LAN 优先）、Microsoft、Apple 各有独立策略组，首次默认 `全球手动`。已收录的 Google 中国站、Apple CN 和 Microsoft CN 优先直连 |
| 游戏平台 | 首次默认 `全球手动`，已收录的国内游戏与下载 CDN 优先直连 |
| 广告拦截 | 两端默认拒绝命中广告规则的连接。切换到 `PASS` 后，新连接继续按服务和地区分流。详见[广告拦截](#广告拦截) |
| 地区节点 | 香港、澳门、台湾、新加坡、韩国、日本、美国、欧洲、其他地区；节点清单完整时，仅为有节点的地区建组；支持自动测速与手动选择 |
| 节点整理 | 过滤公告 / 流量提示等伪节点；静态节点先去重再裁剪地区；内联节点按地区分桶、同地区保留订阅原顺序；欧洲与「其他地区」再按国家分组 |
| Provider | 补齐缺失的健康检查参数，保留显式的 `enable: false`。自动测速组可能另行探测 |
| DNS | 国内域名使用国内 DoH，国际服务、境外及未分类查询默认通过代理访问境外 DoH。直连拨号也遵循域名解析策略 |
| 兼容性 | 处理旧组、子规则、两种 tunnel 写法及规则集重名；畸形 `proxy-providers` / Fake-IP 条目 / CVR tun 降级并告警。高频告警按类型采样并保留总数 |
| 执行效率 | 节点改名/去重后只排序一次；地区单次分类；单次执行内复用正则预处理和编译结果；无节点 dialer 时跳过有效成员图（仍修复引用与纯组循环） |
| TUN 管理 | Clash Verge Rev 仅补齐缺失的 TUN 默认项；FlClash 的 VPN / TUN 由 App 管理 |

## 快速开始

### 选择对应脚本

| 客户端 | 平台 | 脚本版本 | 脚本 |
| --- | --- | --- | --- |
| **Clash Verge Rev** | Windows / macOS / Linux | `2026.12.31-r3` | [`Clash-Verge-Rev-mihomoScript.js`](./Clash-Verge-Rev-mihomoScript.js) |
| **FlClash** | Android / Windows / macOS / Linux | `2026.12.31-r3` | [`FlClash-mihomoScript.js`](./FlClash-mihomoScript.js) |

> 两份脚本顶部版本标识当前统一为 `2026.12.31-r3`，并非每次补丁提交都修改版本标识。

> **从旧版升级**时，客户端可能恢复已保存的选择。要让国际服务走代理，请在规则模式下检查 `Microsoft`、`Apple` 和 `游戏平台`，将仍选为 `DIRECT` 的组切到 `全球手动`。已收录的中国区服务和国内游戏下载仍优先直连。两端请手动刷新 `SKULL_CustomDirect` 和 `SKULL_Ads`，避免旧缓存继续放行广告子域。FlClash 用户请同时刷新 `SKULL_CustomProxy`。
>
> 脚本需要内核支持 `include-all`、`exclude-type`、Rule Providers、`.mrs` 等特性。[Clash Verge Rev v2.6.0](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.6.0) 使用 Mihomo v1.19.35。[FlClash v0.9.6](https://github.com/concord-net/FlClash/releases/tag/v0.9.6) 已切换到 [Concord](https://github.com/concord-net/concord/tree/1a5fa60285bc2a864a5cd539c55a81f13b31eba0)。请按客户端选脚本，Mihomo 测试结果不能直接用于判断 Concord 的兼容性。

### Clash Verge Rev

1. 正常导入机场订阅。
2. 打开 `订阅` → **全局扩展脚本**。
3. 选择 **Script**，不要放进 Merge 覆写。
4. 将 [`Clash-Verge-Rev-mihomoScript.js`](./Clash-Verge-Rev-mihomoScript.js) 全文复制进去并保存。
5. 刷新订阅。
6. 代理页出现 `全球手动`、`自动选择`、`国外流量`、`漏网之鱼`、服务组和地区聚合组，即表示脚本已执行。

### FlClash

v0.9.6 仍通过 `main(config)` 调用脚本。下面沿用「扩展 → 脚本」的订阅绑定流程，菜单名称和位置可能随平台、版本变化，旧版可能显示「覆写」。

> [!IMPORTANT]
> **JS 脚本需要绑定到已有机场订阅。** 新版「自定义配置」页面中，带有「规则 / 外部资源 / DNS / 更多」和右上角「导入」按钮的入口用于导入完整 YAML 配置；将本脚本放到那里会提示「此文件不是可导入的配置」。请按下面的脚本入口操作。

1. 正常导入并选中机场订阅，客户端运行模式选择 **规则**。本仓库脚本处理订阅提供的节点，不单独提供节点。
2. 回到 **配置列表**，Android 长按机场订阅卡片打开菜单，选择 **扩展**；桌面端可右键打开菜单。操作对象是已有的机场订阅。
3. 将 **扩展模式**切换为 **脚本**，点击 **前往配置脚本**。
4. 在标题为 **脚本** 的管理页面，点击右上角 **＋ → 通过URL导入**，粘贴下面的地址；也可选择「通过文件导入」，或选择「从零开始」后粘贴 [`FlClash-mihomoScript.js`](./FlClash-mihomoScript.js) 全文保存。

   ```text
   https://raw.githubusercontent.com/skullvek/Mihomo-RouteKit/main/FlClash-mihomoScript.js
   ```

5. 导入完成后，返回该订阅的扩展页面，**选中刚保存的脚本**，确认其显示选中状态，再返回并重新应用配置。只保存脚本、未绑定订阅不会生效。
6. 检查 **DNS 字段覆写**：v0.9.0 起已移除旧的 DNS 总覆写开关，改为按选中字段应用；要完整采用脚本的 DNS 策略，应取消客户端中已选的 DNS 覆写字段，避免重写上游、policy、fallback 与 Fake-IP 设置。这里是取消字段覆写，**保留脚本生成的 `dns.enable: true`**。旧版仍有 DNS 覆写总开关时，关闭该覆写开关。
7. 在 **进阶配置 → 网络** 中关闭 **追加系统 DNS**。v0.9.6 开启该选项时会在脚本之后设置 `dns.append-system: true`，使系统 DNS 也可能参与普通解析。保留 LAN 专用的 `system` policy。
8. 代理页应显示 19 个固定主策略组（基础 / AI / 服务 / 广告拦截），外加订阅里实际存在节点的地区聚合组（最多 9 个），每个地区聚合组对应一个隐藏地区测速组。首次加载时，`国外流量`、四个 AI 组和十个服务组均应选中 `全球手动`，`广告拦截` 默认选中 `REJECT`。若当前订阅已经保存过选择，客户端会优先恢复它。

TUN / Android VPN、运行模式、顶层 IPv6 与进程识别由 FlClash 客户端设置控制；没有完整 IPv6 代理链路时，在 App 中关闭 IPv6。桌面 TUN 的严格路由请在客户端中设置并检查最终配置。

脚本管理也可从 **进阶配置 → 脚本** 打开；导入后仍需完成第 5 步的订阅绑定。出现下载错误、配置格式提示或保存后不生效时，见下方[导入排查](#flclash-导入排查)。

v0.9.6 源码：[脚本管理与导入](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/views/config/scripts.dart)、[订阅脚本绑定](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/views/profiles/extend/script.dart)、[脚本执行器](https://github.com/concord-net/FlClash/blob/v0.9.6/plugins/rust_api/rust/src/script/mod.rs)、[配置后处理](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/common/task.dart)。导入、节点、规则下载和 VPN 的最终效果以设备为准。

### Raw 地址

```text
https://raw.githubusercontent.com/skullvek/Mihomo-RouteKit/main/Clash-Verge-Rev-mihomoScript.js
https://raw.githubusercontent.com/skullvek/Mihomo-RouteKit/main/FlClash-mihomoScript.js
```

> Raw 地址适合复制或同步脚本源码。脚本更新后，需要重新加载 / 刷新对应覆写，客户端才会使用新版本。

## 仓库目录与日常维护

| 目录 / 文件 | 用途 | 日常使用时需要做什么 |
| --- | --- | --- |
| [`Clash-Verge-Rev-mihomoScript.js`](./Clash-Verge-Rev-mihomoScript.js) | 桌面端覆写入口 | 将全文放入 Clash Verge Rev 全局扩展脚本 |
| [`FlClash-mihomoScript.js`](./FlClash-mihomoScript.js) | FlClash 多平台扩展入口 | 从脚本管理导入后，在机场订阅的「扩展 → 脚本」中选中 |
| [`src/routekit.js.in`](./src/routekit.js.in) 和 [`scripts/sync-scripts.js`](./scripts/sync-scripts.js) | 双端公共源码及生成工具 | 仅供维护，不导入客户端 |
| [`src/patch-snapshots.json`](./src/patch-snapshots.json) | 随脚本发布的直连与代理补丁快照 | 供脚本同步工具读取 |
| [`rules/`](./rules/) | 三份远端补丁及公网 IP 检测、国产 AI 国际版清单 | 直连、代理、Fake-IP 补丁由内核自动下载；另外两份清单随脚本内置 |
| [`.github/`](./.github/workflows/validate.yml) | GitHub Actions 自动验证配置 | 每次提交自动运行，无需导入客户端 |
| [`tests/`](./tests/) | 示例订阅与脚本回归测试 | 修改脚本时验证行为，无需导入客户端 |
| [`assets/`](./assets/) | README 插图（策略组结构图） | 结构变化时替换对应 PNG，文件名与 README 引用保持一致 |
| [`AGENTS.md`](./AGENTS.md) | 维护说明（面向 AI 代理） | 改脚本 / 规则 / 文档前先读：契约、验证命令、README 同步点 |

**普通使用只需复制对应客户端的 JS 脚本。** 无需手动下载其它目录或放入客户端。远端补丁引用 `rules/` 中对应文件，公网 IP 检测和国产 AI 国际版清单内置在脚本中；`.github/`、`tests/`、`assets/` 分别用于自动验证、回归测试与 README 插图；`AGENTS.md` 记录维护规范。

### 什么情况下改哪个文件？

- **确认某个域名应直连，但上游分类有误（或该服务会拦截 VPN / 机房出口，例如 Wise）：** 修改 [`rules/direct.list`](./rules/direct.list)。
- **确认某个域名应代理，但上游分类遗漏：** 修改 [`rules/proxy.list`](./rules/proxy.list)。
- **确认某个服务需要真实 IP 才能正常工作：** 修改 [`rules/fake-ip-filter.list`](./rules/fake-ip-filter.list)；这只排除 Fake-IP，不改变直连 / 代理去向。
- **增减公网 IP 检测入口**时修改 [`rules/ip-check.list`](./rules/ip-check.list)，只收录精确主机名。
- **增减国产 AI 国际版入口**时修改 [`rules/ai-international.list`](./rules/ai-international.list)，只收录可核实的国际版精确主机名。
- **调整策略组、节点识别或 DNS 逻辑**时修改 `src/routekit.js.in`。`// @client` 标记区分两端专属内容。

修改公共源码或两份内置清单后，维护者用 `node scripts/sync-scripts.js --write` 同步根目录的两份 JS。日常同步读取现有快照，发布时用 `node scripts/sync-scripts.js --refresh-snapshots` 从直连与代理清单刷新快照。常规 CI 用 `--check` 检查两份 JS 与源码的一致性。

域名补丁的[格式与优先级](#自维护补丁3-个)见下文。远端补丁默认每 24 小时检查更新，也可在客户端手动刷新；修改 JS（含内置清单）后需重新加载脚本并应用对应覆写配置。

---

## 默认分流逻辑

| 流量类型 | 默认去向 | 说明 |
| --- | --- | --- |
| LAN / 其余匹配中国大陆域名与 IP 的流量 | `DIRECT` | IP 规则只匹配已有的真实地址。重叠域名先看专用规则，再按境外优先处理 |
| ChatGPT / Claude / Gemini / NotebookLM | 对应 AI 组 | AI 组只提供代理路径；首次默认 `全球手动` |
| WorkBuddy / CodeBuddy、MiniMax Code、千问新加坡和美国 API 等已收录国际入口 | `国产 AI 国际版` | 可与 `国外流量` 分开选节点；国内版和共享主机不纳入新组 |
| [公网 IP 检测](./rules/ip-check.list) | `全球手动` | 只匹配已收录主机名，早于国内外通用分类；不支持 UDP 时拒绝 |
| 命中 `SKULL_Ads` 的广告域名 | `广告拦截` → `REJECT` | 自定义直连和代理补丁优先。选 `PASS` 可关闭拦截 |
| 已收录的 Google 中国站、Apple CN / Microsoft CN / 国内游戏与下载 CDN | `DIRECT` | 中国区补丁与专用规则优先于通用服务和游戏平台规则 |
| Google / GitHub / X / YouTube / 流媒体 / Telegram / WhatsApp / Microsoft / Apple | 对应服务组 | 首次默认 `全球手动`，也可手动选择 `自动选择`、地区聚合组或 `DIRECT` |
| WhatsApp 进程与 Meta 网段 | `WhatsApp` | 可识别时优先匹配桌面进程，仅 LAN 域名与私有 IP 规则在前；`facebook.mrs` 的 Meta 网段规则在后面的 IP 阶段 |
| 游戏平台 | `游戏平台` | 两端均覆盖 Steam / Epic / Battle.net / EA / Ubisoft / Riot / Xbox。首次默认 `全球手动`，可手动直连 |
| 关键代理例外 / 其他明确国外域名 | `国外流量` | `today.ai` 及其子域有本地规则；匹配这些代理规则后，不支持 UDP 则拒绝 |
| Wise 汇款域名 | `DIRECT` | 直连补丁中的境外例外，使用国内 DoH 解析 |
| 无法分类的流量 | `漏网之鱼` | 默认走 `国外流量`，保留手动 `DIRECT` 兜底 |



## 工作原理与配置规模

```mermaid
flowchart TD
    A["机场订阅"] --> B["两端覆写脚本"]
    B --> C["策略组：19 固定 + 地区组"]
    B --> D["99 / 101 条主分流规则"]
    E["39 个上游规则集"] --> D
    F["3 个远端补丁与 2 份共享内置清单"] --> D
    I["桌面端 3 个本地 DNS 规则集"] --> G
    F --> G["Fake-IP 与 DNS 分流"]
    E -->|参与 DNS 的域名集| G
    D --> H["客户端配置"]
    G --> H
    C --> H
```

> 两份脚本固定定义 19 个主策略组（基础 4 + AI 4 + 服务 10 + 广告拦截 1），当节点清单可确认时，只为实际有节点的地区各建 2 组（可见聚合组 + 隐藏自动组）：9 个地区共 37 组，1 个地区共 21 组；无法枚举全部节点时保留所有地区。订阅节点、provider、listener、tunnel、NTP、Rule Provider 或子规则仍引用的旧组会额外保留并隐藏。

### 默认配置规模

| 项目 | Clash Verge Rev | FlClash |
| --- | --- | --- |
| 脚本定义策略组 | **21–37**（按订阅地区数） | **21–37** |
| 主界面可见组 | **20–28** | **20–28** |
| 隐藏地区测速组 | **1–9** | **1–9** |
| 主分流规则 | **99** | **101** |
| `SKULL_*` Rule Providers | **47** | **44** |

上表按至少有一个地区节点的常见订阅计；可确认没有可用节点时仅保留固定组。

---

## 代理组架构

### 结构总览

![两端扩展脚本的策略组结构：主界面最多 28 个策略组，广告拦截排在游戏平台之后，默认 REJECT，选 PASS 继续分流](assets/proxy-groups.png)

> 两端策略组结构一致。图中是保留 9 个地区时的主界面顺序，另有 9 个隐藏地区测速组。`国外流量`、四个 AI 组及十个服务组首次均默认 `全球手动`，`广告拦截` 默认 `REJECT`。节点清单可确认时，无节点的地区不建组。

### 主界面显示顺序（两端一致）

| 顺序 | 策略组 |
| --- | --- |
| 01–04 基础 | `全球手动` → `自动选择` → `国外流量` → `漏网之鱼` |
| 05–08 AI | `ChatGPT` → `Claude` → `Gemini / NotebookLM` → `国产 AI 国际版` |
| 09–18 服务 | `Google` → `GitHub` → `X` → `YouTube` → `流媒体` → `Telegram` → `WhatsApp` → `Microsoft` → `Apple` → `游戏平台` |
| 19 广告拦截 | `广告拦截` → `REJECT`（开启）或 `PASS`（关闭） |
| 20+ 地区 | 按订阅实际地区依次出现：`香港聚合` → `澳门聚合` → `台湾聚合` → `新加坡聚合` → `韩国聚合` → `日本聚合` → `美国聚合` → `欧洲聚合` → `其他地区`；缺哪个地区就跳过哪一组 |

每个出现的地区聚合组都带一个对应的隐藏地区自动测速组。有专属规则的服务仍由各自策略组控制。

### 基础组（4 个）

| 代理组 | 类型 | 用途 |
| --- | --- | --- |
| `全球手动` | `select` | 手动选择节点；已收录的公网 IP 检测直接走此组；过滤伪节点；内联节点按地区分桶、同地区保留订阅原顺序 |
| `自动选择` | `url-test` | 全节点自动测速，默认 `600s`、容差 `80ms`、Lazy 模式 |
| `国外流量` | `select` | 一般国外流量的统一出口，只允许代理路径；首次默认选中 `全球手动` |
| `漏网之鱼` | `select` | 最终 `MATCH` 落点，默认首选 `国外流量`，同时保留手动 `DIRECT` 兜底 |

`国外流量`、AI 组和服务组都先列 `全球手动`、再列 `自动选择`。`漏网之鱼` 的选项依次为 `国外流量`、`全球手动`、`自动选择`、`DIRECT`。

国内流量不经过额外的“国内直连”策略组：命中相关规则后直接落到 `DIRECT`。

### AI 组（4 个）

- `ChatGPT`
- `Claude`
- `Gemini / NotebookLM`
- `国产 AI 国际版`

AI 组选项仅包含：

```text
全球手动
自动选择
各地区聚合组
```

四个 AI 组均设置 `default-selected: 全球手动`。Clash Verge Rev 通过 `profile.store-selected` 保留已有选择，FlClash 由客户端自身保存并恢复。

**不包含 `DIRECT`，也不引用任何可以再切换到 `DIRECT` 的上级策略组。** 这样可避免 AI 服务因持久化选择或上级组设置而间接直连。

#### 国产 AI 国际版

单独为国产 AI 的已收录国际站、登录和 API 入口选节点，不需要改变 `国外流量`。对应域名的 DNS 也使用此组。典型入口如下，完整范围见 [`rules/ai-international.list`](./rules/ai-international.list)。

| 服务 | 核对入口 |
| --- | --- |
| WorkBuddy / CodeBuddy | [WorkBuddy 国际版](https://www.workbuddy.ai/document/term)、[CodeBuddy 国际站登录](https://www.codebuddy.ai/docs/cli/quickstart) |
| MiniMax | [MiniMax Code 国际版登录](https://code.minimax.io/docs/cli/quick-start)、[M Plan / 国际 API](https://platform.minimax.io/docs/m-plan/other-tools)；另收录国际 CLI 使用的 `account.minimax.io` 与 `agent.minimax.io`，国际主站与产品站 `minimax.io` / `www.minimax.io` / `design.minimax.io`，以及 US Hosting 端点 `api-us.minimax.io` 与 US West 端点 `api-uw.minimax.io` |
| Qoder | [官方登录和连接域名](https://docs.qoder.com/troubleshooting/common-issue.md) |
| Qwen / 阿里云 Model Studio | 千问新加坡 `ap-southeast-1.maas.qianwenaiapi.com` 和美国 `us-east-1.maas.qianwenaiapi.com` 按精确主机名分流。[Qwen Code 登录](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth)、[QwenCloud 国际端点](https://docs.qwencloud.com/developer-guides/getting-started/regions)、[Model Studio 分区端点](https://www.alibabacloud.com/help/en/model-studio/base-url) |
| Z.ai / 智谱 | [GLM Coding Plan 国际入口](https://docs.z.ai/devpack/quick-start) |
| Moonshot / Kimi | [Kimi 国际开放平台与 API](https://platform.kimi.ai/docs/api/overview) |
| TRAE / Coze | [TRAE 国际站](https://www.trae.ai/)、[Coze 国际 API](https://www.coze.com/open/playground/list_conversations) |

只匹配精确主机名，不接管企业定制入口、共用登录或 CDN、未核实的桌面后端。`workbuddy.cn`、`copilot.tencent.com`、`api.minimaxi.com`、`zchat.z.ai`、`api.moonshot.cn` 等不进入新组，仍按原规则判断。若国内版和国际版共用同一主机名，Mihomo 无法按网页路径区分，不把这类主机整体划入新组。

旧版仍可使用 `rules/proxy.list` 里的普通代理补丁；新脚本会先匹配此内置清单。应用脚本后，在规则模式访问已收录入口，连接记录应显示 `RuleSet(SKULL_ChinaAIInternational) → 国产 AI 国际版`。

### 常用国际服务（9 个）

`Google` · `GitHub` · `X` · `YouTube` · `流媒体` · `Telegram` · `WhatsApp` · `Microsoft` · `Apple`

这些服务组允许：

```text
全球手动 / 自动选择 / 各地区聚合组 / DIRECT
```

九个常用国际服务组均设置 `default-selected: 全球手动`，可手动切换到 `DIRECT`。

`流媒体` 聚合 Netflix、Disney+、Prime Video、HBO Max（含 `max.com`）、Spotify、TikTok 六个规则集，Netflix 另有一条 IP 规则。

**WhatsApp** 使用 `whatsapp.mrs` 域名、`facebook.mrs` 的 Meta 网段（通话中继与 CDN，`no-resolve`）和桌面端两条 `PROCESS-NAME` 规则（`WhatsApp.exe` / `WhatsApp`）。进程可识别时，进程规则仅次于 LAN 域名与私有 IP 规则；无法识别时，按域名与 IP 分流，未知 P2P 对端可能落到 `漏网之鱼`。Apple 中国区、Microsoft 中国区由专门规则优先于相应服务组匹配。

### 游戏平台（两端均支持）

`游戏平台` 组覆盖 Steam、Epic Games、Battle.net（Blizzard）、EA、Ubisoft、Riot 和 Xbox 的域名规则。选项依次是全球手动、自动选择、各地区聚合组、`DIRECT`，首次默认 `全球手动`。

两端均让 `category-games@cn` 和 `category-game-platforms-download@cn` 先于游戏平台规则直连，涵盖已收录的国内游戏域名及下载 CDN。此组依靠域名规则；未知下载域名或直连 IP 不保证命中，下载前可在客户端连接页面检查实际策略。

### 广告拦截

在客户端的**规则模式**下，打开「游戏平台」下方的「广告拦截」。切换后请断开旧连接再试，尤其是复用会话的应用。

| 选项 | 命中广告域名时的行为 |
| --- | --- |
| `REJECT`（首次默认） | 拒绝该连接，日志中可查看 `RuleSet(SKULL_Ads)` 和 `广告拦截[REJECT]` |
| `PASS` | 继续匹配后面的规则。例如同时属于 Google 和广告清单的域名会继续进入 `Google` 组 |

`SKULL_Ads` 使用 MetaCubeX 的 [category-ads-all.mrs](https://github.com/MetaCubeX/meta-rules-dat/blob/meta/geo/geosite/category-ads-all.mrs)，每 24 小时检查更新。更新失败时使用有效缓存。首次下载失败且没有缓存时，连接继续按后续规则分流，可在网络恢复后手动刷新 `SKULL_Ads`。

拦截发生在连接阶段，DNS 仍按原有域名策略解析。此功能适用于内核能识别域名的独立广告请求。广告和正文共用同一主机时，域名规则无法区分两者，网页也可能保留广告空位。

`gdtimg.com`、`cnzz.com`、`snssdk.com` 和曾用于内容接口的 `i.snssdk.com` 仅按精确主机名优先直连。`qzs.gdtimg.com`、`w.cnzz.com`、`pangolin.snssdk.com` 等子域命中广告清单时由开关处理。选择 `PASS` 后，命中国内分类的请求直连。WeTV 的 `+.wetvinfo.com` 代理补丁覆盖 `htrace.wetvinfo.com`，该主机优先走 `国外流量`。

广告开关只作用于主分流规则。订阅中引用的同名节点或旧组会使用独立别名。若订阅缺少对应出站，脚本将该引用改为 `REJECT` 并告警。Fake-IP 排除项中指向项目广告集的引用会被忽略，订阅自带的同名规则集仍可供其原有排除项使用。

**排查误拦**时，先切换到 `PASS` 再重试登录、支付或播放。若功能恢复，切回 `REJECT` 并核对日志中的命中域名。维护者可将确认需要固定出口的精确主机名加入 [直连补丁](./rules/direct.list) 或 [代理补丁](./rules/proxy.list)。两份补丁优先于广告拦截，也会指定该主机的 DNS 出口。

### 地区聚合组（1–9 个，可见）

```text
香港聚合
澳门聚合
台湾聚合
新加坡聚合
韩国聚合
日本聚合
美国聚合
欧洲聚合
其他地区
```

每个地区聚合组都是 `select`：

```text
地区聚合
├── 地区自动        ← 隐藏 url-test 子组，默认第一项
├── 该地区节点 01
├── 该地区节点 02
└── ...
```

这样主界面只展示一个地区入口，同时兼顾自动测速和手动选节点。

**这 9 个地区组不是固定出现的。** 脚本在覆写时先扫描订阅节点，只有真正存在该地区节点的地区才建组：机场只卖新加坡时，主界面只有 `新加坡聚合`，`香港聚合` / `日本聚合` / … / `其他地区` 都不会出现，AI 组、服务组与 `国外流量` 的选项也随之收缩。

- 静态节点按名称去重，同名时保留第一条名称和类型为字符串的定义。地区裁剪与 `全球手动` 都按这份清单筛选节点。
- 确定性裁剪时，地区判定正则与优先级沿用地区组自身的 `filter` / `exclude-filter`；未知清单则保守保留入口，个别组可能暂时为空。
- 清单可确认时，`其他地区` 只在存在无法归类的节点（例如土耳其、巴西）时出现；清单未知时也保留。
- 只有 payload 可完整枚举、字段有效、改名可预测且过滤语义可确认的 `type: inline` provider，才用于确定性裁剪。`filter` / `exclude-filter` / `exclude-type` 先匹配原始名称和 YAML 类型，前后缀改名只影响后续地区归属；地区优先级不变。
- HTTP/file provider 即使带 payload，也只是 fallback，不能当成完整清单；存在任何未知清单、正则改名或无法可靠模拟的 regexp2 表达式（例如 `\p{L}`、Unicode `\w`、.NET 语法、JS 编译失败）时，保守保留全部 9 个地区组，等待内核加载成员。这样远端更新到日本、美国等地区后仍有对应入口。
- 跳过地区时会往客户端日志打一行 `[SKULL] 订阅里没有这些地区的节点，已跳过对应策略组：…`，便于确认是“机场没这个地区”还是“识别没匹配上”。

### 隐藏地区自动组（1–9 个）

`香港自动` · `澳门自动` · `台湾自动` · `新加坡自动` · `韩国自动` · `日本自动` · `美国自动` · `欧洲自动` · `其他自动`

这些组与可见的地区聚合组一一对应，全部设置 `hidden: true`，只供对应聚合组调用，不占用主策略组列表空间。

---

## 节点识别、过滤与排序

### 地区优先级

当前统一顺序为：

**香港 → 澳门 → 台湾 → 新加坡 → 韩国 → 日本 → 美国 → 欧洲 → 其他**

归属只看节点名第一个 `｜` / `|` **之前**的部分：机场常见的 `🇯🇵日本01｜HK｜三网优化` 里，第二个字段是中转入口而不是出口，不参与判定。开头没有已知地区标识的节点（例如 `🇧🇷巴西01｜HK｜…`、`🇹🇷 土耳其01｜三网优化`）一律归入「其他地区」，不会被中转地抢走；同一段里命中多个地区标识时，仍只归入优先级最高的那个，避免一个节点重复出现在多个地区组。

### 识别范围

地区规则同时支持中文、繁体中文、emoji 国旗、英文国家/城市名称、常见机场代码和缩写。

| 地区 | 机场代码 |
| --- | --- |
| 香港 | `HKG`（原已支持） |
| 台湾 | `TPE` / `TSA` / `KHH` |
| 新加坡 | `SIN` / `XSP` |
| 韩国 | `ICN` / `GMP` |
| 日本 | `NRT` / `HND` / `KIX` / `CTS` / `FUK` |

机场代码按字母边界匹配，支持 `SIN02`、`NRT Premium 01` 等命名，不会把 `SINGLE` 误判为新加坡；分隔符 `｜` / `|` 不算字母边界，所以 `…｜HK｜…` 这种中转标签也不会被当成香港。

美国识别支持 `United States`、`US`、`USA` 和美国国旗。仅含 `America`、`North America`、`South America` 或 `Latin America` 的节点归入「其他地区」。美国城市名还覆盖 Los Angeles、San Jose、Seattle、New York、Phoenix、Salt Lake City、San Francisco、Dallas、Chicago、Las Vegas、Ashburn、Boston、Miami、Denver、Houston、Austin、Washington D.C. 等常见节点名。

欧洲识别覆盖英国、德国、法国、荷兰、西班牙、意大利、瑞士、瑞典、芬兰、挪威、波兰、爱尔兰、奥地利、比利时、捷克、丹麦、葡萄牙、希腊、冰岛、卢森堡等常见区域标识，并支持 Vienna / Brussels / Prague / Copenhagen / Lisbon / Athens / Reykjavik 等城市名。

### 伪节点过滤

`全球手动`、`自动选择` 和地区组会排除明显的机场信息节点，例如：

```text
到期 / 过期 / 剩余流量 / 流量重置 / 套餐信息
官网 / 网址 / 订阅地址 / 更新订阅 / 刷新订阅 / 公告 / 通知 / 教程 / 客服邮箱
TG / Telegram 交流群、群组、频道标签（后接分隔符、账号或行尾）
Expire / Traffic Remaining / Website ...
```

过滤规则刻意避免简单匹配“流量”两个字，以减少误伤“香港01｜不限流量”这类真实节点。新增 `USED: 12 GB` / `TOTAL: 100 GB` 和 `EMAIL:` / `Panel:` / `Channel:` / `Author:` / `工单：` 等明确标签；不单独过滤“机场”或普通节点名里的 `Panel` / `Channel`。`客服邮箱：…`、`节点不通请更新订阅`、`TG交流群 | @…`、`TG频道 | @…` 等明确提示也会被排除；`土耳其 | 三网优化`、`香港 TG 专线 01` 等真实线路仍保留。两端使用相同的匹配表达式，覆盖内联节点和 provider 动态节点的策略组筛选。

### 全球手动排序

对 `config.proxies` 中的内联节点：

1. 保留旧依赖使用的特殊出站定义，将 `direct`、`pass`、`compatible`、`reject`、`reject-drop`、`pass-rule`、`dns`、`rematch` 排除在普通节点候选之外。自动选择和地区组也按内核的出站类型过滤。
2. 过滤机场伪节点
3. 按地区优先级分桶（香港 → … → 其他）
4. 同一地区内**保留订阅原顺序**，不按名称重排
5. 欧洲与「其他地区」是多国混排的大区，桶内再按节点名开头的国旗做二级分组，同一国家连在一起

机场怎么排，`全球手动` 就怎么排：`🇸🇬新加坡双 ISP …` 在订阅里排在 `🇸🇬新加坡原生 IP …` 前面，就仍然排在前面；机场改名、加节点也不会让同一地区的顺序跳变。欧洲（`🇩🇪` / `🇬🇧` / `🇳🇱` …）与「其他地区」（`🇧🇷` / `🇹🇷` …）按国家相邻，国家内部仍按订阅顺序；香港 / 澳门 / 台湾 / 新加坡 / 韩国 / 日本 / 美国这七个大区本身就是单一国家，不再二次拆分。

若订阅使用 `proxy-providers`，`全球手动` 通过 `use` 动态引用 provider；provider 内部节点顺序由 Mihomo 运行时管理。

---

## Proxy Provider Health Check

脚本遍历现有 `proxy-providers`，按以下规则补齐 `health-check`。

- `health-check.enable` 缺失时补为 `true`；若机场显式设置为 `false`，则保留原值并记录告警
- 测速 URL 缺失、非字符串或全为空白时使用 `https://www.gstatic.com/generate_204`
- `interval` 缺失或不是正的安全整数时使用 `600` 秒
- 缺少 lazy 时使用 `true`
- 仅当使用默认 `generate_204` 且原配置没有声明状态码时补 `expected-status: 204`
- **不会覆盖机场已经自定义的 URL / interval / timeout 等有效配置**

**关闭 provider 自测后仍可能出现测速请求。** 全局和地区自动组共用一个 `url-test` 地址。Mihomo 会忽略与 provider 自测地址相同的附加任务，但地址不同时可能注册组测速任务并激活探测间隔。详见[测速注册逻辑](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/adapter/provider/healthcheck.go#L68-L101)。Concord 和客户端手动测速的行为需单独确认。

---

## 分流规则

Clash Verge Rev 有 **99 条**、FlClash 有 **101 条**主分流规则。内核按顺序匹配，处理 UDP 时会跳过不支持 UDP 的出站。

| 阶段 | 内容 | 目标 | 条数 |
| --- | --- | --- | ---: |
| 1 | `private` 局域网域名与私有 IP 段（`no-resolve`） | `DIRECT` | 2 |
| 进程 | `PROCESS-NAME`：`WhatsApp.exe` / `WhatsApp` | `WhatsApp`，各带同条件 `REJECT` | 4 |
| 2 | Gemini 主站、NotebookLM、AI Studio 和 API 共 7 个固定后缀 | `Gemini / NotebookLM`，随后是同条件 `REJECT` | 14 |
| 3 | `openai` / `anthropic` / `google-gemini` | 三个 AI 组，随后各有同条件 `REJECT` | 6 |
| 国产 AI 国际版 | `SKULL_ChinaAIInternational` 内置精确主机名 | `国产 AI 国际版`，随后是同条件 `REJECT` | 2 |
| 核心代理例外 | `today.ai` 及其子域名，不依赖下载 | `国外流量`，随后是同条件 `REJECT` | 2 |
| 校时（两端） | `cn.pool.ntp.org` 及子域名 | `DIRECT` | 1 |
| 内置检测（FlClash） | `www.cloudflare.com` 的 `INNER` TCP/443 探针 | `全球手动`，随后是同条件 `REJECT` | 2 |
| 公网 IP 检测 | `SKULL_IPCheck` 内置精确主机名 | `全球手动`，随后是同条件 `REJECT` | 2 |
| 补丁 | `SKULL_CustomDirect` / `SKULL_CustomProxy` | `DIRECT` / `国外流量`，代理补丁带同条件 `REJECT` | 3 |
| 广告 | `SKULL_Ads` | `广告拦截`，选 `PASS` 时继续到后续规则 | 1 |
| 4 | `apple@cn` / `microsoft@cn` / 国内游戏平台与下载 CDN | `DIRECT` | 4 |
| 5 | 七个平台域名规则 | `游戏平台`，各带同条件 `REJECT` | 14 |
| 6 | YouTube / Google / GitHub / Microsoft / Apple / Telegram / WhatsApp / X / Netflix / Disney+ / Prime Video / HBO Max / Spotify / TikTok | 对应服务组，各带同条件 `REJECT` | 28 |
| 7 | `geolocation-!cn` | `国外流量`，随后是同条件 `REJECT` | 2 |
| 8 | `cn` 中国大陆域名 | `DIRECT` | 1 |
| 9 | Google / Telegram / Twitter / 流媒体 / Meta IP | 对应目标，`no-resolve`，各带同条件 `REJECT` | 10 |
| 10 | China IP | `DIRECT`，`no-resolve` | 1 |
| 末 | `MATCH` | `漏网之鱼` → `REJECT` | 2 |
|  | **Clash Verge Rev / FlClash 合计** |  | **99 / 101** |

### 关键优先级

- LAN 域名、私有 IP（`no-resolve`）、AI、本地核心代理例外和 IP 检测位于自定义补丁之前；私有 IP 提前至 WhatsApp 进程规则之前，避免局域网纯 IP 通信被进程规则截走
- 两端均在 AI 和核心代理规则之后直连 `cn.pool.ntp.org` 及其子域。`ntp.aliyun.com` 等已收录国内校时服务走直连补丁。其他校时请求（包括 UDP/123）按域名或已有 IP 分流
- 自定义直连先于自定义代理，二者均优先于普通服务及 CN/Foreign 通用分类；CI 拒绝两个文件中的重叠规则
- 广告规则排在两份补丁之后、国内专用集合和普通服务之前。LAN、WhatsApp 进程、AI、核心代理、校时及 IP 检测等前置规则先匹配
- `gemini.google.com`、`gemini.google` 和原有的 NotebookLM、AI Studio、API 后缀共用本地路由与 DNS 保护。即使 Gemini 规则下载失败、Google 规则可用，这些入口仍先匹配 `Gemini / NotebookLM`。
- AI、核心代理例外、IP 检测、代理补丁、WhatsApp 进程规则、游戏平台、14 条国际服务域名、5 条服务 IP（`no-resolve`）和 `geolocation-!cn` 在新会话匹配时，所选出口若向内核报告不支持 UDP，对应流量会被拒绝，不再串组或降到中国 IP / 兜底直连。当服务组或游戏平台选为 `DIRECT` 时，`DIRECT` 原生支持 UDP，不会触发后续 `REJECT`。未分类流量仍按 `漏网之鱼` 选择处理，跳过该组后由最后一条 `MATCH,REJECT` 接管
- `google.cn`、`www.google.cn` 等已收录主机通过直连补丁优先于 Google 组。`apple@cn` 和 `microsoft@cn` 优先于相应的通用服务规则
- 国内游戏域名及下载 CDN 均位于七个平台的通用规则之前；Xbox 位于通用 Microsoft 之前
- `geolocation-!cn` 优先于通用 `cn`。同时命中二者且没有更早规则的域名，其业务和 DNS 都经 `国外流量`
- `SKULL_ChinaIP` 只匹配已有的大陆 IP。如果只有未识别的域名，连接就交给 `漏网之鱼`，默认经 `国外流量`

`no-resolve` 只禁止规则主动查 DNS。正常 Fake-IP 还原后会清除假地址，但 hosts、真实地址映射或只嗅探而未替换目标时，已有的私网地址仍可先命中 LAN。已选节点声明支持 UDP 但实际不可达时，内核不会因超时重新匹配；能否回退 TCP 取决于应用。Mihomo 的部分入站会复用同一 UDP 会话，切换策略后请断开旧连接再复测。

### 用「全球手动」检测出口 IP

在**规则模式**下，Ping0、IPPure、IP.SB、IPCheck.ing、IP138、IPinfo、ipify 等已收录入口会直接经 `全球手动` 当前选择的节点连接。换节点后用新连接复测，在客户端连接记录中确认 `RuleSet(SKULL_IPCheck) → 全球手动`。`国外流量` 可继续选其它节点或自动测速，无需改动。

[IP.NET.COFFEE](https://ip.net.coffee/) 的「我的 IP 查询」页面及其回显源（`2026.ip138.com`、`my.ip.cn`、`myip.ipip.net`）均已纳入清单；「分流出口 IP 汇总」中的独立探针仍按各自原有规则分流。

**应用内置检测同样使用「全球手动」：**

- **Clash Verge Rev 首页「IP 信息」**：已纳入 [v2.6.0 的检测服务](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.6.0/src/services/api.ts#L41-L139)，包括 `ip.api.skk.moe`。客户端自身的检测请求须经系统代理或 TUN 等方式进入 Mihomo。
- **FlClash 仪表盘出口 IP**：收录了 `api.country.is`、旧版使用的 `api.myip.com` 等专用 API。[v0.9.6 出口检测](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/core/service_probe.dart#L174-L180) 访问 `www.cloudflare.com/cdn-cgi/trace` 时，按 `INNER`、TCP、精确主机名和端口 443 四项限定出口；普通 Cloudflare 网页和 DNS 规则不变。

使用规则模式并启动代理后，给「全球手动」和「国外流量」选择不同出口，再刷新应用内的 IP 卡片。只切换「国外流量」不应改变检测结果。客户端未启用代理时的直连检测、指定单个节点的检测、绕过 Mihomo 的请求及全局/直连模式，不由这条规则接管。

网页和专用 API 只匹配[清单](./rules/ip-check.list)中的精确主机名，不改变 IP111 / IP233 国内外对比探针，也不整体接管 Cloudflare 等共享域名。多卡片工具应看站点自有的回显结果；DNS、WebRTC 和其它网站的测试结果可能对应不同出口。同一主机名也可能被 DDNS 等后台程序调用，域名规则不会区分这些用途。

---

## Rule Providers

两端共用 **44 个** `SKULL_*` Rule Providers。39 个来自 [MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat)，使用 `.mrs` 格式并通过 jsDelivr 拉取；3 个 `domain/text` 补丁集通过 GitHub Raw 拉取。这 42 个远端规则集经 `国外流量` 下载，默认更新间隔 `86400s`。`SKULL_IPCheck` 和 `SKULL_ChinaAIInternational` 随脚本内置（`type: inline`），无需下载或缓存。Clash Verge Rev 另有 `SKULL_GeminiLocal`、`SKULL_CoreProxy` 和 `SKULL_NtpLocal` 三个本地 DNS 规则集，合计 **47 个**，不增加远端请求。

### 自维护补丁（3 个）

| 文件 | Provider | 用途 |
| --- | --- | --- |
| [`rules/direct.list`](./rules/direct.list) | `SKULL_CustomDirect` | 包括 Google 中国站指定主机、国内镜像与专用 CDN、上海迪士尼、蚂蚁数科、`chatglm.cn`、`cnbeta.com`、国内校时及千问国内精确主机。Wise 汇款域名作为境外直连例外单独收录 |
| [`rules/proxy.list`](./rules/proxy.list) | `SKULL_CustomProxy` | 国内厂商的国际服务与关联资源，覆盖 AI、办公、影音、跨境电商、出行和国际云接口，见下表 |
| [`rules/fake-ip-filter.list`](./rules/fake-ip-filter.list) | `SKULL_FakeIPFilter` | 追加 Fake-IP 兼容排除；初始为 NTP 与 Microsoft 联网检测 |

三个文件使用 **域名文本格式**，每行只写域名，不写 `DOMAIN-SUFFIX,`、策略组或 YAML `payload:`：

```text
# 以下仅为格式示例，不要把示例域名加入正式规则
+.example.com
api.example.net
```

`+.example.com` 匹配主域和全部子域；`api.example.net` 仅匹配该域名。修改前确认分流需求，避免添加公共顶级域、泛匹配或过大的 CDN 后缀；CI 校验格式、重复行及直连/代理冲突。

`SKULL_CustomDirect` 和 `SKULL_CustomProxy` 同时接入 DNS policy，优先于普通服务及境内外通用分类。直连补丁使用国内 DoH，代理补丁经 `国外流量` 使用境外 DoH，AI 查询优先跟随对应 AI 组。

上述三份普通补丁可独立热更新。修改对应 `.list` 后，等待内核更新或手动刷新规则集。直连与代理补丁采用发布快照，**有效缓存或成功下载的内容会替换对应快照**。这两份清单的新条目在下次刷新快照后随脚本内置。

无有效缓存且下载失败时，两端使用发布时的完整直连和代理补丁快照。脚本还内置基础 LAN 域名（含 `.internal` 与私网地址反向查询域名）、私有 IP 段、`SKULL_China` 中的 `.cn` / `.中国` / `.中國` 和国内常用站点，以及 GitHub、OpenAI、Claude、Gemini 与 NotebookLM 的关键入口。其他上游条目依赖缓存或下载。Gemini 固定后缀、`today.ai`、公网 IP 检测和国产 AI 国际版采用独立的本地规则与 DNS policy。

> [!IMPORTANT]
> **仓库地址迁移：** 两份脚本及安装链接均指向 `skullvek/Mihomo-RouteKit`。使用旧版的用户请更新脚本并重新应用配置，再更新规则集；只更新订阅不会改写已导入脚本的下载地址。

国内厂商的海外服务按主机名和云服务地域分流。已收录的国产 AI 国际版主机先命中其独立组。阿里云中国区的 `cn.alibabacloud.com` 和 `account-cn.alibabacloud.com` 精确直连，国际站、国际控制台和已收录的海外地域接口走代理。蚂蚁数科 `antdigital.com` 及其子域走直连补丁。

| 范围 | 代理补丁覆盖 |
| --- | --- |
| AI / 开发 | WorkBuddy、CodeBuddy 国际站；Qoder 官网及 `qoder.sh` API；Qwen 的 `qwen.ai` / `qwenlm.ai` / `qwenlm.io`；Z.ai；MiniMax 的 `minimax.io`；Moonshot 的 `moonshot.ai` |
| TRAE 国际版 | `trae.ai`、`traeapi.us`，及精确主机 `trae-api-sg.mchost.guru` |
| Coze 国际版 | `coze.com` 与 `cozecdn.com` |
| 办公 / 协作 | Lark 的 `larksuite.com` / `larksuitecdn.com` / `larkoffice.com`；`wps.com` / `wpsoffice.com`；`voovmeeting.com` |
| 创作 / 影音 | `klingai.com`、`wetv.vip`、`wetvinfo.com`、`wetv.qq.com`、`iq.com`、`bilibili.tv`、`biliintl.com`、`joox.com`、`capcut.com` |
| 关联资源 | 字节海外资源、哔哩哔哩国际版 CDN、`tiktokrow-cdn.com`、`global.market.xiaomi.com`、`pikpakdrive.com`、`pikpak.me` |
| 国际云 | 阿里云国际站、腾讯云国际站、国际百炼接口及已收录的境外地域端点，包括阿里云 API 和 OSS、腾讯云 COS、百度智能云香港 API、华为云国际控制台和 ECS、IAM、OBS |
| Today AI | `today.ai` 及子域；本地规则优先，列表条目保留供旧版脚本更新使用 |
| 跨境电商 / 出行 | AliExpress、淘宝海外、Lazada、Trip.com 以及清单收录的地区站与专用 CDN |
| 分类重叠 | `1drv.ms` 与 `www.oracle.com` 仅精确匹配，走代理补丁，不扩大到 `.ms` 或整个 Oracle 域 |

补丁不整体代理 `mchost.guru`、`alibabacloud.com`、`qianwenaiapi.com`、`aliyuncs.com`、`myqcloud.com`、`tencentcloudapi.com` 等共享父域；`workbuddy.cn`、`copilot.tencent.com`、`qoder.cn`、`trae.com.cn`、`coze.cn`、`chatglm.cn`、`bigmodel.cn`、`minimaxi.com`、`moonshot.cn`、`wps.cn` 及北京地域百炼接口继续按正常规则处理。可灵的国内 / 全球页面若共用 `klingai.com` 下的同一主机，也会一起经代理；域名规则不能按 URL 路径区分版本。新增资源域名是对已筛查范围的例外，不代表完整覆盖每个应用将来使用的全部 CDN。

**客户端更新：** 更新对应脚本并重新应用配置，再刷新 `SKULL_CustomDirect` 和 `SKULL_CustomProxy`。普通例外的连接应显示 `RuleSet(SKULL_CustomProxy) → 国外流量`；`today.ai` 会优先命中本地后缀规则。若仍走 `SKULL_China → DIRECT`，检查生效脚本、规则缓存和下载地址。

如将脚本迁移到其他仓库，也应同时发布规则文件并修改对应 JS 中的 `CUSTOM_RULE_BASE`；只复制 JS 不会自动改为读取新位置的补丁。

### 上游域名规则（两端均为 32 个）

```text
private
cn
geolocation-!cn
category-ads-all
openai
anthropic
google-gemini
google
github
microsoft
microsoft@cn
apple@cn
apple
telegram
whatsapp
x
youtube
netflix
disney
primevideo
hbo
spotify
tiktok
category-games@cn
category-game-platforms-download@cn
steam
epicgames
blizzard
ea
ubisoft
riot
xbox
```

### IP 规则（7 个）

```text
private
cn
google
telegram
twitter
netflix
facebook
```

脚本将规则集缓存放在 `./ruleset/skull/`。此版本给直连与代理补丁启用新文件名，防止升级时旧缓存优先于新快照。

```text
./ruleset/skull/custom-v2-direct.list
./ruleset/skull/custom-v2-proxy.list
```

FlClash v0.9.6 会按订阅、名称和 URL 重新指定缓存文件，升级后可能继续使用旧缓存。请手动刷新 `SKULL_CustomDirect` 和 `SKULL_CustomProxy`。

机场原有 `rule-providers` 会被合并保留，以避免其被节点、provider 或其他配置引用时产生依赖断裂；脚本自己的主分流规则只引用 `SKULL_*` 系列。

---

## DNS 设计

两份脚本均采用：

```yaml
enable: true
ipv6: false
prefer-h3: false
respect-rules: true
enhanced-mode: fake-ip
fake-ip-range: 198.18.0.1/16
fake-ip-filter-mode: blacklist
```

### DNS 出口

| 用途 | 上游 | 出口 |
| --- | --- | --- |
| 引导解析（`default-nameserver`） | `https://223.5.5.5/dns-query` / `https://223.6.6.6/dns-query` | 直连 AliDNS DoH |
| 默认 / 国外域名 | Cloudflare DoH / Google DoH | `#国外流量` |
| Gemini 固定后缀与 `SKULL_Gemini` | Cloudflare DoH / Google DoH | `#Gemini / NotebookLM` |
| `SKULL_OpenAI` / `SKULL_Claude` | Cloudflare DoH / Google DoH | `#ChatGPT` / `#Claude` |
| LAN / 私有域名 | 系统 DNS | `system` |
| 其余中国域名 / 自定义直连 / Apple CN / Microsoft CN | AliDNS DoH / DNSPod DoH | `#DIRECT` |
| `cn.pool.ntp.org` 及子域名（两端） | AliDNS DoH / DNSPod DoH | `#DIRECT` |
| `SKULL_ChinaAIInternational` 国产 AI 国际版主机 | Cloudflare DoH / Google DoH | `#国产 AI 国际版` |
| 本地核心代理后缀（`today.ai` 及子域） | Cloudflare DoH / Google DoH | `#国外流量` |
| `SKULL_IPCheck` 公网 IP 检测主机 | Cloudflare DoH / Google DoH | `#全球手动` |
| 自定义代理 | Cloudflare DoH / Google DoH | `#国外流量` |
| 国内游戏与下载 CDN | AliDNS DoH / DNSPod DoH | `#DIRECT` |
| 普通国际服务、游戏平台与 `geolocation-!cn`（不含先命中的国内特例） | Cloudflare DoH / Google DoH | `#国外流量` |
| 直连拨号解析 | 复用主解析器与 `nameserver-policy` | 按域名选出口，未命中时经 `#国外流量` |
| 代理节点域名（`proxy-server-nameserver`） | AliDNS DoH / DNSPod DoH | `DIRECT` |

**同一域名命中多份规则时，DNS 策略的顺序会影响解析出口。** [Clash Verge Rev v2.6.0 的脚本结果转换](https://github.com/clash-verge-rev/clash-verge-rev/blob/v2.6.0/crates/clash-verge-profile-script/src/lib.rs#L179-L196) 可能把映射按键名排序。桌面端利用 [Mihomo 对 `rule-set:` 前缀的大小写兼容](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/config/config.go#L1342-L1415)，让 LAN、AI、IP 检测和自定义补丁在排序后仍先于通用国内分类。请保留前缀大小写及规则集原名。例如 `chat.qwen.ai` 应跟随 `国产 AI 国际版`，`ip.cn` 应跟随 `全球手动`。FlClash 继续使用小写前缀及原始后缀策略。

两端在自定义补丁之后，按 **Apple CN / Microsoft CN / 国内游戏与下载 CDN → 普通国际服务、游戏平台与 `geolocation-!cn` → 通用 CN** 的顺序匹配业务和 DNS。境外分类与通用 CN 重叠时，业务默认走代理，查询经 `国外流量` 访问境外 DoH。

### 直连拨号和节点解析

- 直连拨号复用主解析器，配置保留 `direct-nameserver-follow-policy: true`，省去独立的 `direct-nameserver`。即使把服务组或 `漏网之鱼` 切为 `DIRECT`，国际域名和未分类域名的本地解析仍需可用代理。
- 已明确的国内域名和 Wise 等直连例外使用国内 DoH，局域网私有域名使用系统 DNS。
- 代理服务器域名单独使用国内 DoH 解析，避免 `nameserver → 国外流量 → 节点域名解析` 形成循环依赖。

FlClash v0.9.0+ 应取消已选的 DNS 覆写字段，并关闭“追加系统 DNS”；保留脚本生成的 `dns.enable: true`。旧版有 DNS 总覆写开关时关闭该覆写开关，详见[快速开始](#flclash)。

### Fake-IP Filter

两端均合并 `rule-set:SKULL_FakeIPFilter`、订阅中兼容的 blacklist 和脚本固定排除项，去重后输出。订阅原为 whitelist / rule 模式时不继承其列表，避免把不同语义直接套入 blacklist。

两份脚本均内置局域网（含 `*.localdomain`、`*.internal`、`+.home.arpa`）、时间同步（含 `time.*.org`、`ntp.*.org`、`+.pool.ntp.org`、`+.ntp.org.cn`）、QQ、微信与企业微信本地登录校验（`localhost.ptlogin2.qq.com`、`localhost.sec.qq.com`、`localhost.weixin.qq.com`、`localhost.work.weixin.qq.com`）和 Windows 网络检测的基础排除项。远端补丁 [`rules/fake-ip-filter.list`](./rules/fake-ip-filter.list) 收录其中部分固定域名，可独立追加。远端更新失败不会移除脚本本地基础项。排除 Fake-IP 后，连接仍按路由规则选择出口。

---

## 旧策略组依赖兼容

新版脚本不会无条件保留机场原代理组，但会检查以下对象中的策略组引用：

- 节点 `dialer-proxy`
- `proxy-providers` 的 `proxy` / `override.dialer-proxy`
- Rule Providers 的 `proxy`
- listeners
- `tunnels` 的对象 `proxy` 或 `tcp/udp,address,target,proxy` 简写中的第四项。三段式保持原样。
- NTP 的 `dialer-proxy`
- 继承的 `sub-rules` 中的出站目标，包括暂未被任何入站使用的子规则

只有真正被引用的旧组及其传递依赖会被保留，并统一设置 `hidden: true`。

`listeners.rule` 和 `SUB-RULE` 引用子规则名称。有效规则保留原条件、参数和顺序，出站名称随依赖更新。目标缺失或形成自环、互环时，仅把相应引用改成同条件的 `REJECT`。主分流的优先级和代理保护规则不自动覆盖这些专用链。

与脚本主组重名的旧组和静态节点分别使用 `__SKULL_DEP__...` 和 `__SKULL_NODE__...` 别名。旧组按原名保留自动加入节点的 `filter` 匹配结果，以及显式成员和自动成员的 `exclude-filter` 匹配结果。Mihomo 合并显式成员与 provider 时，脚本逐段修正多段 `filter`，保留原来的排序优先级。遇到无法确认的正则语法时会记录告警，并保留对应表达式交给内核匹配。

遇到名称冲突、循环依赖或缺失引用时，脚本会修复相应字段并记录告警。

- 重复名称：跳过重复项
- 旧组与订阅节点重名：改用 `__SKULL_OLD__...` 作为隐藏组保留
- 代理 provider 与策略组同名，或使用内核保留名 `default` 时，生成 `__SKULL_PROVIDER__...` 别名并同步更新相关 `use`
- 旧组的 `proxies` 和节点的 `dialer-proxy` 引用静态出站。无法解析的目标回落 `REJECT`，动态 provider 成员通过 `use` 加入组
- 依赖成环或指向不存在的目标：切断该引用并替换为 `REJECT`；纯组引用环单独切断，保证配置可加载
- 显式 `proxies` 只应用组的 `exclude-filter` / AdapterType `exclude-type`，组 `filter` 不影响它们；自动成员再应用 `filter`。已被排除的成员不会触发误切，`default-selected` 只表示偏好，不是执行边
- 对无法确认的自定义 regexp2 排除式，不据此认定节点在组内，不破坏合法 dialer；可确定的节点/组/provider 循环仍按 REJECT 降级
- 规范化旧组 `use` 和 `proxies`。没有有效成员来源的旧组回落 `REJECT`。旧组未指定有效空组出口时默认 `REJECT`，避免过滤后隐式直连。明确生效的静态空组出口也参与拨号判环。`empty-fallback` 跟随重命名的静态节点，指向组或不存在的出站时改为 `REJECT`。
- 订阅规则集与项目同名时，保留订阅定义及其引用，项目规则集使用 `__SKULL_RULE__...` 别名并同步更新路由与 DNS。项目规则缓存遇到订阅 `rule-providers` 或 `proxy-providers` 已指定的相同路径时改用独立文件。
- provider 显式关闭 `health-check`：遵循原设置，不改写

> [!NOTE]
> 客户端在脚本执行失败时可能中止或放弃本次覆写，因此脚本优先采用“就地降级 + 日志告警”，而不是直接抛错。对于无法安全解析的依赖，降级目标使用 `REJECT` 而不是 `DIRECT`，避免未知流量意外直连。

日志带 `[SKULL]` 前缀。每类异常最多展示 8 条样本，一次运行最多输出 64 条详情（含提示），长文本按 640 个 UTF-16 码元截断。出现异常时另留一条总数汇总，有省略时列出分类计数。清理无效 provider 后提前返回时也会输出汇总。日志接口不可用时仍继续生成配置。

- 畸形输入降级：非映射的 `proxy-providers`、兼容 blacklist 模式下 `fake-ip-filter` 的非字符串条目、缺失或不兼容的规则集引用，以及 Clash Verge Rev 非对象 `tun` 会被忽略或按缺失项补齐，并记录 `[SKULL]` 告警，避免把畸形值原样交给内核。

---

## 客户端差异

| 项目 | Clash Verge Rev | FlClash |
| --- | --- | --- |
| 固定组 + 地区组 / 主规则 / `SKULL_*` Rule Providers | 19–37 / 99 / 47 | 19–37 / 101 / 44 |
| 地区自动测速组 | 0–9 个，全部隐藏 | 同 Clash Verge Rev |
| 自动测速间隔 | 600s | 600s |
| 节点排序 | 地区分桶 + 订阅原顺序 | 同一套逻辑，兼容 QuickJS |
| provider 引用 | `use: providerNames` | `use: providerNames` |
| `find-process-mode` | 写入 `strict` | 不写入，以 App 为准 |
| 顶层 `ipv6` | 不强制覆盖 | 不强制覆盖 |
| TUN | 为缺失项补默认值，不强制开启 | 不覆写 `config.tun`，App 管理 |
| Fake-IP Filter | 补丁 + blacklist + 基础项 + Windows 检测 | 同 Clash Verge Rev |
| 校时专用规则 | `cn.pool.ntp.org` 及子域直连并使用国内 DoH | 同 Clash Verge Rev |
| 应用内置出口 IP | 使用共享精确域名清单 | 共享清单，加 `INNER` TCP/443 Cloudflare 探针规则 |
| 选择持久化 | `profile.store-selected` | App 保存并恢复选择 |

客户端会在脚本执行之后继续应用自身设置，最终生效值应结合 App 和订阅覆写检查。

---

## 常规增强参数

### Clash Verge Rev

```yaml
mode: rule
unified-delay: true
tcp-concurrent: true
find-process-mode: strict
profile:
  store-selected: true
  store-fake-ip: true
```

> Clash Verge Rev 会在扩展脚本之后继续应用部分客户端侧配置，因此 `mode`、`unified-delay` 等最终值仍以客户端当前设置为准；`tcp-concurrent` / `find-process-mode` 则可由脚本写入。

TUN 会在客户端原配置基础上**补缺失项**：

```yaml
stack: mixed
auto-route: true
auto-detect-interface: true
strict-route: true
dns-hijack:
  - any:53
  - tcp://any:53
```

脚本**不会强制开启 TUN**，`enable` 仍服从客户端现有状态。

> TUN 相关字段最终仍受 Clash Verge Rev 客户端设置控制。脚本只为缺失项补默认值，不强行覆盖用户已经明确设置的值。

**TUN 模式下的 DNS 泄露排查：** 若开启 TUN 后 DNS 检测仍显示意外的本地解析器，先检查 Clash Verge Rev 的「TUN 模式 / 严格路由」选项及**最终生效配置**中的 `tun.strict-route`、`tun.auto-route`、`tun.dns-hijack`。当客户端明确写入 `strict-route: false` 时，脚本中的默认 `true` 不会替用户覆盖它。在 Windows 上开启严格路由有助于限制 DNS 请求绕过 TUN，但结果仍可能受到浏览器安全 DNS（DoH）、IPv6、操作系统及其他网络软件影响，不能据此承诺绝对无 DNS 泄露。

### FlClash

脚本不写入 `mode`、顶层 `ipv6`、`unified-delay`、`tcp-concurrent`、`find-process-mode` 或 `tun`，保留订阅已有值，由 FlClash 在后处理阶段应用客户端设置。脚本启用 DNS 并设置 DNS 层 `ipv6: false`，不代表系统 IPv6 / VPN 路由也已关闭。

脚本仅合并 `profile.store-fake-ip: true`；FlClash 将 `store-selected` 设为 `false`，由客户端自己的订阅选择记录恢复策略组。不要通过改写脚本反复强制重置用户的选择。


---

## 使用示例

### ChatGPT 固定美国线路

进入：

```text
ChatGPT → 美国聚合
```

默认先使用隐藏的 `美国自动` 选择低延迟美国节点；也可以继续进入 `美国聚合` 手动选择具体节点。

### Apple 中国区直连，国际服务走代理

保持 `Apple → 全球手动`，国际服务使用所选代理节点。如手动切到 `DIRECT`，国际域名的 DNS 仍经 `国外流量`。

中国区 Apple 业务由 `apple@cn` 规则提前直接 `DIRECT`，不受 `Apple` 组选择影响。

### 国内流量

LAN、中国区 Apple 和 Microsoft、已收录的国内游戏及下载 CDN 优先直连。其他域名同时命中境内外通用分类时优先走代理。纯 IP 连接若命中大陆网段且未命中更早规则，则直接 `DIRECT`。

### 更换机场

无需修改脚本。只要新的订阅能正常提供 `proxies` 或 `proxy-providers`，刷新后脚本会重新生成统一结构。

---

## 注意事项

### FlClash 导入排查

| 现象 | 对应环节 | 处理方法 |
| --- | --- | --- |
| 提示「此文件不是可导入的配置」，页面有「规则 / 外部资源 / DNS / 更多」 | 自定义配置导入按 YAML 校验内容；JS 放入该入口会被拒绝 | 返回配置列表，在机场订阅的「扩展 → 脚本 → 前往配置脚本」中，通过URL或文件导入 JS，再返回选中它 |
| 长按卡片后没有「扩展」选项 | 当前卡片可能是「自定义配置」，而非机场订阅 / 文件配置 | 找到正常提供节点的机场订阅卡片，或先导入机场订阅，再绑定脚本 |
| 提示 HTTP 404、下载失败或内容为空 | 下载地址或下载网络需要检查；不能仅凭此判断脚本兼容性 | 用同一设备的浏览器打开 Raw 地址，确认能看到 `function main(config)`；核对账号、分支、文件名和大小写，必要时换节点重试 |
| 脚本已保存，但代理组没有变化 | 脚本可能未绑定、配置未重新应用，或订阅没有节点 | 在机场订阅的扩展页切换到「脚本」并选中它，重新应用配置；同时检查原订阅是否正常提供节点 |

地址和浏览器内容均正常、App 仍无法下载时，可将 `.js` 下载到本地后，在 **脚本管理 → ＋ → 通过文件导入** 中加载，或使用「从零开始」粘贴全文。两种方式都需要回到订阅的扩展页选中脚本；以后更新脚本时需重新导入或替换内容。

Raw 下载错误与配置格式校验是不同环节。若已出现「此文件不是可导入的配置」，先核对导入入口及实际下载内容；给 URL 增加参数不会把 JavaScript 变为完整 YAML 配置。

<details>
<summary><b>配置里没有任何节点会怎样？</b></summary>

当 `proxies` 和 `proxy-providers` 同时为空时，脚本直接返回原配置，不执行覆写，避免订阅获取失败时破坏配置。

</details>

<details>
<summary><b>为什么最终策略组数量超过脚本定义数量？</b></summary>

两份脚本固定定义 19 个主策略组，外加地区聚合组与同样数量的隐藏自动组，全部地区保留时共 37 组。若订阅还引用了旧策略组（包括子规则中的出站目标），必要的旧组会额外保留并隐藏。

</details>

<details>
<summary><b>为什么 provider 节点没有按“全球手动”的地区顺序排列？</b></summary>

JavaScript 排序只能直接处理 `config.proxies` 中已经展开的节点。`proxy-providers` 中的节点由 Mihomo 运行时加载，`全球手动` 通过 `use` 动态引用，provider 内顺序由内核管理。

</details>

<details>
<summary><b>为什么地区组里还有一个“XX自动”？</b></summary>

这是设计行为。可见的地区组是 `select` 聚合组，第一项是隐藏的 `url-test` 自动测速子组，后面才是该地区全部节点，从而同时保留自动和手动两种用法。

</details>

<details>
<summary><b>规则集首次加载失败怎么办？</b></summary>

无有效缓存又下载失败时，有内置条目的远端规则集会使用它们；没有内置条目的规则集不参与匹配。Gemini 固定后缀、`today.ai`、公网 IP 检测和国产 AI 国际版的内置规则不依赖下载。恢复连接后可在客户端手动更新远端规则集。

</details>

<details>
<summary><b>规则集提示体积超限，或者担心上游内容变化？</b></summary>

两份脚本都为项目定义的远端 Rule Provider 设置了 `size-limit`（16 MiB）。超限的响应会被内核拒绝加载；规则继续使用此前的有效缓存或内置快照（如有）。

另外，规则集 URL 指向 `meta-rules-dat` 的 **`@meta` 可变分支**，上游改动会在下一个 `interval`（86400s）到期时静默生效。需要确定性时，把脚本里的 `RULESET_REF` 改成固定 tag 或 commit SHA 即可——**改完必须清空一次规则集缓存**，否则会继续使用已下载的旧文件。

</details>


<details>
<summary><b>为什么 Clash Verge Rev 开启 TUN 后仍可能发生 DNS 泄露，打开严格路由又恢复正常？</b></summary>

脚本设置的 `dns.respect-rules: true`、`tun.dns-hijack` 和 `tun.strict-route` 默认值不能代替客户端的实际系统路由。Clash Verge Rev 的 TUN 设置可能在扩展脚本执行之后生效；若客户端关闭严格路由，部分系统 DNS 请求可能绕过 TUN，因此外部测试仍看到非预期解析器。打开严格路由后，这些请求更有可能遵循 TUN 路由，检测结果因而改善。

建议按以下顺序检查：

1. 在 Clash Verge Rev 的 TUN 设置中开启**严格路由**，确认 TUN 已启用，且最终配置中 `strict-route: true`。
2. 检查最终 `tun.dns-hijack` 包含 `any:53` / `tcp://any:53`，并确认脚本的 `dns` 段没有被其他覆写覆盖。
3. 在相同节点、相同浏览器和网络环境下重新进行 DNS 泄露测试；必要时排查浏览器独立 DoH、IPv6 和其他 VPN / 网络过滤软件。

检查 DNS 泄露时，应把查询名与实际出口对应起来。国内域名、Wise、代理节点和引导查询会使用国内 DoH，LAN 使用系统 DNS。未分类和普通国际域名的本地查询应经 `国外流量`。严格路由有助于降低绕行风险，浏览器独立 DoH 等仍需单独核查。

</details>

<details>
<summary><b>为什么部分 Android 系统应用仍显示使用代理？</b></summary>

`cn.pool.ntp.org` 及其子域有前置直连规则，`ntp.aliyun.com` 等国内主机由直连补丁处理。其他校时请求和应用流量按正常规则分流。`+.pool.ntp.org` 出现在 Fake-IP 排除清单中，只表示返回真实地址。若有误判，请检查脱敏后的目标域名与命中规则。

</details>

<details>
<summary><b>IPv6 为什么被关闭？</b></summary>

两端都设置 DNS 层 `ipv6: false`，避免向不具备完整 IPv6 代理或路由能力的网络返回不可用的 AAAA 结果。脚本不关闭系统 IPv6；顶层设置由客户端和订阅控制。

</details>

---

## 自动验证与维护

[常规工作流](./.github/workflows/validate.yml) 在 push、pull request 和手动触发时运行。以下是检查范围，实际通过情况以对应提交的 Actions 记录为准。

- 公共模板、内置清单、补丁快照与两份 JS 一致性。对 `6b876fb` 和当前脚本使用同一批回归断言，区分基线的预期失败与候选版结果。
- Rule Provider / 策略组 / DNS 引用完整性、下载 URL 结构与本仓库文件映射、规则文件格式及冲突；国际服务域名覆盖、共享父域与国内版的排除边界
- AI 与国外流量的代理约束、普通服务的可选出口、各组默认选择和两端一致性；国产 AI 国际版独立选组及国内版排除，公网 IP 检测和国产 AI 国际版的精确域名、内置条目与 DNS 出口
- Node 与 QuickJS 的合成输出和 DNS 顺序对照。另用固定的 CVR 脚本环境和 Concord 源码检查兼容性，避免把 Mihomo 的结果当作新版 FlClash 的实测。
- 广告拦截检查 TCP 和 UDP 新连接在 `REJECT`、`PASS` 之间切换后的实际路由、服务重叠和补丁优先级。Mihomo 回环测试覆盖首次下载失败、已有 MRS 缓存、刷新返回 404、文件损坏及恢复下载。Concord 使用真实选择器和路由预览核对切换前后的规则与完整出站链，终端节点为合成数据。
- Mihomo v1.19.33 和 v1.19.35 分别校验 Linux amd64 下载包 SHA-256 和内核版本。保留规则、DNS 及 tunnel 依赖进行合成配置 `-t`，同时检查退出码和 `test is successful` 日志。
- 性能门禁：以固定优化前提交为基线，用 [`compat-delta.js`](./tests/compat-delta.js) 明列有意变化，严格对比完整配置和有序诊断（新 VM / 复用 VM）；1000 节点静态、inline 和带拨号配置的负载有动态 `RegExp` 构造次数上限。另以 500 节点纯拨号链检查遍历次数上限，并覆盖通向节点环和组环的链路；同 runner 预热后交替测量 9 次中位数，上传 `routekit-performance` 数据，不把网络延迟或带宽算作提速
- 隔离运行态 `/proxies` 校验排除成员、类型/Unicode、provider 改名过滤/类型排除、HTTP fallback 更新后的日本/美国成员与畸形 `use`；另行断言脚本输出 dialer，避免仅检查成员遗漏误切
- 独立检查桌面端键排序后的 DNS、直连拨号复用解析缓存、代理 DNS 失败时的出口、私网反向解析、Gemini 下载失败时的路由、Fake-IP 过滤和真实 `url-test` 的启动请求。拨号图覆盖多层共享组、混合 provider 和 200 层旧组链，工作量和耗时另存到 `routekit-dialer-performance`。

验证由云端 CI 执行（本轮不运行本地测试、构建或内核），命令如下：

```bash
node --check Clash-Verge-Rev-mihomoScript.js
node --check FlClash-mihomoScript.js
node scripts/sync-scripts.js --check
node --test tests/validate.js tests/repair.test.js tests/compat.test.js
node tests/performance-ci.js
node tests/dialer-performance-ci.js
python -m pip install quickjs==1.19.4
python tests/quickjs_check.py
# 每个内核任务分别设置 MIHOMO_VERSION，先核对下载包 SHA-256
node tests/mihomo-ci.js "$RUNNER_TEMP/mihomo/mihomo" "$MIHOMO_VERSION"
# 两个独立的 Rust 兼容性任务
bash tests/host-ci/check.sh cvr
bash tests/host-ci/check.sh concord
```

成员检查禁用测速并关闭 DNS、TUN 和入站。分流检查使用回环 SOCKS、DNS 和 HTTP 服务，验证 UDP 拒绝、出口选择、DNS 优先级与规则刷新。Fake-IP 副本保留 `respect-rules` 和策略组标签，境外查询由回环 HTTP CONNECT 代理内的 DNS/TCP 应答器接收，不向公网转发。分开的 DNS 应答器记录查询名和记录类型，对选定场景检查没有误投其他上游，覆盖 Fake-IP 的 A、AAAA、SVCB 和 HTTPS 行为。Fake-IP 和测速分别使用独立内核副本，测速服务只接收回环请求。临时内核在 `finally` 中停止并等待回收，失败时上传合成配置和日志。

[上游规则检查](./.github/workflows/upstream.yml) 每周一运行，也支持手动触发。推送直连、代理、公网 IP 检测、国产 AI 国际版清单或补丁快照的改动时会自动运行。

工作流检查 CDN 上 39 个 `.mrs` 文件的体积、压缩帧和头部类型，并记录各文件的 SHA-256。Mihomo v1.19.35 从本地加载这批文件，用两端的规则逐个核对代表域名的 HTTPS 分流。测试请求只走回环接口，所有出口均由拒绝连接的标记组代替。

另用同一上游提交的 32 份域名文本规则核对两端的分流与 DNS 策略。代表域名的出口与预期不符时，检查会失败。`cn.list` 与 `geolocation-!cn.list` 相对审核快照新增的重叠域名会触发提醒。工作流摘要也列出直连、代理补丁与广告清单的重叠，区分精确主机和域名后缀，新增交集时提醒维护者复核。真实节点、客户端后处理、设备 DNS、TUN / VPN 和用户网络下的规则下载仍需实测。

---

## 问题反馈

如果遇到脚本不生效、节点分类错误、规则命中异常或 DNS 行为异常，可通过 [GitHub Issues](https://github.com/skullvek/Mihomo-RouteKit/issues) 反馈。

建议同时提供：

- 客户端名称与版本
- 内核名称与版本（Mihomo 或 Concord）
- 当前脚本版本
- TUN / 严格路由、DNS 覆写及浏览器安全 DNS 等相关开关状态（如适用）
- 相关日志中的 `[SKULL]` 告警
- 已脱敏的配置片段或节点名称示例

> [!CAUTION]
> **不要上传订阅 URL、节点密码、UUID、Token、Cookie 或其他凭据。**

---

## 致谢

- [HenryChiao/MIHOMO_YAMLS](https://github.com/HenryChiao/MIHOMO_YAMLS) — 自维护补丁、地区机场代码与规则工程化思路
- [MetaCubeX/mihomo](https://github.com/MetaCubeX/mihomo) — Mihomo 内核
- [MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat) — GeoSite / GeoIP `.mrs` 规则集
- [Koolson/Qure](https://github.com/Koolson/Qure) · [0xWans/Qure](https://github.com/0xWans/Qure) · [lobehub/lobe-icons](https://github.com/lobehub/lobe-icons) — 图标资源
- Twitter 及其他贡献者的 [Twemoji 盾牌图标](https://github.com/twitter/twemoji/blob/v14.0.2/assets/72x72/1f6e1.png) 用于广告拦截组，采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可。

---

## 免责声明

本项目仅用于 Mihomo 配置研究、学习与个人网络配置管理。

使用者应自行确保：

- 遵守所在国家或地区的法律法规
- 遵守网络服务提供商及相关平台的服务条款
- 自行判断第三方 Rule Provider 的可用性与安全性
- 自行承担配置修改造成的网络异常

**本项目不提供任何代理节点、机场订阅或相关网络服务。**
