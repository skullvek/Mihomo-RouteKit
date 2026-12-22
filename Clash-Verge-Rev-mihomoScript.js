// Clash Verge Rev 全局扩展脚本
// Version: 2026.12.22-r1
// 生成自 src/routekit.js.in；维护者请使用 scripts/sync-scripts.js。
// 目标：国内直连、国外代理；AI 强制代理；常用国际服务独立；地区聚合（自动测速 + 手动节点，按订阅实际地区动态出现）。
// 用法：订阅 -> 全局扩展脚本（Script）

function main(config, profileName) {
  if (!config || typeof config !== "object" || Array.isArray(config)) return {};
  const oldGroups = Array.isArray(config["proxy-groups"])
    ? config["proxy-groups"]
    : [];
  // ---------- 0. 基础检查：保留机场 proxies / proxy-providers ----------
  const directProxyCount = Array.isArray(config.proxies) ? config.proxies.length : 0;
  const rawProviders = config["proxy-providers"];
  const malformedProviders = rawProviders != null &&
    (typeof rawProviders !== "object" || Array.isArray(rawProviders));
  let providers = malformedProviders ? {} : rawProviders;
  const providerNames = [];

  const TEST_URL = "https://www.gstatic.com/generate_204";
  const INTERVAL = 600;
  const RULE_INTERVAL = 86400;
  // 防呆上限（字节）：超过该体积的规则集视为异常响应，内核会拒绝加载。
  // 分流不会因此中断（匹配不到的规则集返回 false 并继续匹配后续规则），但该条规则会失效。

  const RULESET_SIZE_LIMIT = 16 * 1024 * 1024;
  const SPECIAL_TYPES = ["Direct", "Pass", "Compatible", "Reject", "RejectDrop", "PassRule", "Dns", "Rematch"];
  const GROUP_EXCLUDE_TYPES = SPECIAL_TYPES.join("|");
  const specialTypes = new Set(SPECIAL_TYPES.map((type) => type.toLowerCase()));
  const isProxyCandidate = (proxy) =>
    proxy && !specialTypes.has(String(proxy.type || "").toLowerCase().replace(/-/g, ""));

  // 订阅字段类型防御：listeners / tunnels / inline payload 正常是数组，畸形订阅可能写成对象。
  // 直接 for...of 会抛错，异常逃出 main() 后整份覆写会被客户端丢弃（CVR 回退原配置）。
  const asArray = (value) => (Array.isArray(value) ? value : []);

  // ---------- 诊断收集 ----------
  // 详情限量、截断长文本，为汇总留出一条；宿主日志失败不应取消本次覆写。
  const DETAIL_LIMIT = 64;
  const CATEGORY_LIMIT = 8;
  const MESSAGE_LIMIT = 640; // UTF-16；即使全是中文，编码也低于 2 KiB。
  const issueCounts = new Map();
  let issueCount = 0;
  let detailCount = 0;
  let omittedCount = 0;
  let logUnavailable = false;
  const writeLog = (message) => {
    if (logUnavailable) return;
    try {
      console.error(`[SKULL] ${message}`);
    } catch (_) {
      logUnavailable = true;
    }
  };
  const note = (message) => {
    if (detailCount >= DETAIL_LIMIT) {
      omittedCount += 1;
      return;
    }
    if (logUnavailable) return;
    detailCount += 1;
    if (message.length > MESSAGE_LIMIT) {
      // 为省略号预留一个码元，截断处避开 UTF-16 代理对。
      const end = MESSAGE_LIMIT - 1;
      const last = message.charCodeAt(end - 1);
      message = message.slice(0, last >= 0xD800 && last <= 0xDBFF ? end - 1 : end) + "…";
    }
    writeLog(message);
  };
  const report = (category, message) => {
    issueCount += 1;
    const count = (issueCounts.get(category) || 0) + 1;
    issueCounts.set(category, count);
    if (count <= CATEGORY_LIMIT) note(message);
    else omittedCount += 1;
  };

  if (malformedProviders) {
    providers = config["proxy-providers"] = {};
    report("代理提供者", "原配置的 proxy-providers 不是映射，已忽略");
  }

  for (const name of Object.keys(providers || {})) {
    const provider = providers[name];
    if (!provider || typeof provider !== "object" || Array.isArray(provider) ||
        (provider.type === "inline" && !Array.isArray(provider.payload))) {
      delete providers[name];
      report("代理提供者", "已移除无效的代理提供者定义或 inline 清单");
      continue;
    }
    providerNames.push(name);
  }
  const providerCount = providerNames.length;
  if (directProxyCount === 0 && providerCount === 0) return config;
  if (Array.isArray(config.proxies)) {
    config.proxies = config.proxies.filter((proxy) => {
      if (proxy && typeof proxy.name === "string" && typeof proxy.type === "string") return true;
      report("节点类型", "已忽略名称或类型无效的静态节点");
      return false;
    });
  } else if (config.proxies != null) {
    delete config.proxies;
    report("节点类型", "原配置的 proxies 不是数组，已忽略");
  }
  for (const key of ["listeners", "tunnels"]) {
    if (config[key] != null && !Array.isArray(config[key])) {
      delete config[key];
      report("入站", `原配置的 ${key} 不是数组，已忽略`);
    }
  }

  // provider 自身的探测设置和自动组的共用测速 URL 是两套任务。
  // 保留有效设置，不把 provider 自测的 URL 传播到脚本生成的测速组。
  const ensureProviderHealthCheck = (provider) => {
    if (!provider || typeof provider !== "object" || Array.isArray(provider)) {
      return;
    }

    const current =
      provider["health-check"] &&
      typeof provider["health-check"] === "object" &&
      !Array.isArray(provider["health-check"])
        ? provider["health-check"]
        : {};

    // 保留 provider 的开关。Mihomo 的测速组还可能注册不同 URL 的附加任务。
    const enable =
      typeof current.enable === "boolean" ? current.enable : true;

    const url = typeof current.url === "string" && current.url.trim() ? current.url : TEST_URL;
    provider["health-check"] = {
      ...current,
      enable,
      url,
      interval:
        Number.isSafeInteger(current.interval) && current.interval > 0
          ? current.interval
          : INTERVAL,
      lazy:
        typeof current.lazy === "boolean"
          ? current.lazy
          : true
    };

    if (!enable) {
      report("健康检查",
        `provider 显式关闭了健康检查（health-check.enable=false），已保留原设置；` +
          `自动测速组仍可能按组 URL 探测这些节点`
      );
    }

    // 仅默认 generate_204 配套补 204；自定义 URL 保持原有状态码语义。
    if (current["expected-status"] == null) {
      delete provider["health-check"]["expected-status"];
      if (url === TEST_URL) {
        provider["health-check"]["expected-status"] = 204;
      }
    }
  };

  for (const name of providerNames) {
    ensureProviderHealthCheck(providers[name]);
  }
  // provider 内的直连出站可能是旧组依赖，因此保留原定义；在新组的 exclude-type 中过滤。

  // 仅排除明确的信息/提醒节点，避免误伤“香港01｜不限流量”等正常节点。
  const PSEUDO_PATTERN_BODY =
    "到期|过期|剩余(?:流量|时间|天数|[:：]|\\s*\\d)|流量(?:剩余|到期|重置|[:：]\\s*\\d)|套餐(?:到期|剩余|信息|[:：])|官网(?:地址)?|网址|订阅(?:到期|更新|地址)|(?:更新|刷新)\\s*订阅|(?:下次|距离).*重置|公告(?:[:：]|$)|通知(?:[:：]|$)|提示(?:[:：]|$)|教程(?:[:：]|$)|使用说明|使用须知|客服(?:邮箱|邮件|电邮)?\\s*(?:[:：]|$)|(?:^|[^A-Za-z])(?:TG|Telegram)\\s*(?:交流[群组]|群组|群|频道)\\s*(?:[:：|｜@]|$)|联系(?:客服)?|有超时|超时.*重启|请.*重启网络|重启.*网络|Expire(?:d)?(?:\\s*[:：]|\\s*\\d|$)|Traffic(?:\\s*(?:Left|Remaining)|[:：]\\s*\\d)|Remaining(?:\\s*Traffic)?|Website(?:\\s*[:：]|$)|(?:^|[^A-Za-z])(?:USED|TOTAL)(?:\\s*[:：]\\s*\\d)|(?:^|[^A-Za-z])(?:EMAIL|Panel|Channel|Author)\\s*[:：]|工单\\s*[:：]";

  const EXCLUDE = `(?i)(${PSEUDO_PATTERN_BODY})`;

  // ---------- 1. 图标 ----------
  const ICON = {
    foreign:
      "https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/Global.png",

    manual:
      "https://fastly.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/Proxy.png",

    auto:
      "https://fastly.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/Auto.png",

    final:
      "https://fastly.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/Final.png",

    chatgpt:
      "https://fastly.jsdelivr.net/gh/lobehub/lobe-icons@master/packages/static-png/light/openai.png",
    claude:
      "https://fastly.jsdelivr.net/gh/lobehub/lobe-icons@master/packages/static-png/light/claude-color.png",
    gemini:
      "https://fastly.jsdelivr.net/gh/lobehub/lobe-icons@master/packages/static-png/light/gemini-color.png",
    chinaAIInternational:
      "https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/AI.png",

    google:
      "https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/Google_Search.png",
    github:
      "https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/GitHub.png",
    microsoft:
      "https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/Microsoft.png",
    apple:
      "https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/Apple.png",
    telegram:
      "https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/Telegram.png",
    x:
      "https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/Twitter(X).png",
    youtube:
      "https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/YouTube.png",
    media:
      "https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/Streaming.png",
    whatsapp:
      "https://fastly.jsdelivr.net/gh/0xWans/Qure@master/IconSet/Color/WhatsApp.png",
    games:
      "https://fastly.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/Game.png",

    hk: "https://flagcdn.com/w160/hk.png",
    mo: "https://flagcdn.com/w160/mo.png",
    tw: "https://flagcdn.com/w160/tw.png",
    kr: "https://flagcdn.com/w160/kr.png",
    sg: "https://flagcdn.com/w160/sg.png",
    jp: "https://flagcdn.com/w160/jp.png",
    us: "https://flagcdn.com/w160/us.png",
    eu: "https://flagcdn.com/w160/eu.png",

    // 美化：其他地区
    other:
      "https://fastly.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/World_Map.png"
  };

  // ---------- 2. 节点地区筛选 ----------
  // 同一套地区规则同时用于 Mihomo filter、其他地区排除和全球手动排序，避免三份规则漂移。
  const REGION_PATTERN_BODY = {
    hk: "🇭🇰|香港|Hong ?Kong|(?:^|[^A-Za-z｜|])HK(?:G)?(?:[0-9]|[^A-Za-z]|$)",
    mo: "🇲🇴|澳门|澳門|Macao|Macau|(?:^|[^A-Za-z｜|])MO(?:[0-9]|[^A-Za-z]|$)",
    tw: "🇹🇼|台湾|台灣|Taiwan|Taipei|(?:^|[^A-Za-z｜|])(?:TW(?:N)?|TPE|TSA|KHH)(?:[0-9]|[^A-Za-z]|$)",
    kr: "🇰🇷|韩国|韓國|Korea|Seoul|(?:^|[^A-Za-z｜|])(?:KR|KOR|ICN|GMP)(?:[0-9]|[^A-Za-z]|$)",
    sg: "🇸🇬|新加坡|狮城|獅城|Singapore|(?:^|[^A-Za-z｜|])(?:SG(?:P)?|SIN|XSP)(?:[0-9]|[^A-Za-z]|$)",
    jp: "🇯🇵|日本|东京|東京|大阪|Japan|Tokyo|Osaka|(?:^|[^A-Za-z｜|])(?:JP(?:N)?|NRT|HND|KIX|CTS|FUK)(?:[0-9]|[^A-Za-z]|$)",
    us: "🇺🇸|美国|美國|美[.·|｜_\\s-]|United ?States|America|Los ?Angeles|洛杉矶|洛杉磯|San ?Jose|圣何塞|聖何塞|Seattle|西雅图|西雅圖|New ?York|纽约|紐約|Phoenix|凤凰城|鳳凰城|Salt ?Lake(?: ?City)?|盐湖城|鹽湖城|San ?Francisco|旧金山|舊金山|Dallas|达拉斯|達拉斯|Chicago|芝加哥|Las ?Vegas|拉斯维加斯|拉斯維加斯|Ashburn|阿什本|Boston|波士顿|波士頓|Miami|迈阿密|邁阿密|Denver|丹佛|Houston|休斯顿|休士頓|Austin|奥斯汀|奧斯汀|Washington ?D\\.?C\\.?|华盛顿(?:特区)?|華盛頓(?:特區)?|(?:^|[^A-Za-z｜|])(?:LAX|SJC|SEA|NYC|PHX|SLC|SFO|DFW|ORD|LAS|IAD|BOS|MIA|DEN|IAH|HOU|DCA|US|USA)(?:[0-9]|[^A-Za-z]|$)",
    // 挪威保留国旗/中文/英文/NOR；不使用易与 No.01 编号混淆的两字母 NO。
    eu: "🇪🇺|🇬🇧|🇩🇪|🇫🇷|🇳🇱|🇪🇸|🇮🇹|🇨🇭|🇸🇪|🇫🇮|🇳🇴|🇵🇱|🇮🇪|🇦🇹|🇧🇪|🇨🇿|🇩🇰|🇵🇹|🇬🇷|🇮🇸|🇱🇺|欧洲|歐洲|Europe|European|英国|英國|法国|法國|德国|德國|荷兰|荷蘭|西班牙|意大利|瑞士|瑞典|芬兰|挪威|Norway|波兰|爱尔兰|奥地利|比利时|捷克|丹麦|葡萄牙|希腊|冰岛|卢森堡|维也纳|布鲁塞尔|布拉格|哥本哈根|里斯本|雅典|雷克雅未克|London|Paris|Frankfurt|Amsterdam|Madrid|Milan|Zurich|Stockholm|Helsinki|Oslo|Warsaw|Dublin|Vienna|Brussels|Prague|Copenhagen|Lisbon|Athens|Reykjavik|(?:^|[^A-Za-z｜|])(?:EU|UK|GB|GBR|DE|DEU|FR|FRA|NL|NLD|ES|ESP|IT|ITA|CH|CHE|SE|SWE|FI|FIN|NOR|PL|POL|IE|IRL|AT|AUT|BE|BEL|CZ|CZE|DK|DNK|PT|PRT|GR|GRC)(?:[0-9]|[^A-Za-z]|$)"
  };

  // 地区优先级同时定义“全球手动”排序和地区组互斥关系。
  // 归属只看节点名第一个 ｜ / | 之前的部分：中转标签（“🇯🇵日本01｜HK｜…”）不参与判定；
  // 同一段里命中多个地区（如“香港→美国”）时，仍只归入优先级最高的那个。
  const REGION_KEYS = ["hk", "mo", "tw", "sg", "kr", "jp", "us", "eu"];

  // 地区归属只看节点名第一个 ｜ / | 之前的部分：后面的中转标签（“🇯🇵日本01｜HK｜…”）
  // 不参与判定，中转地不再把节点抢到别的地区；开头没有已知地区标识
  // （含 🇧🇷 这类未收录国旗）的节点一律归「其他地区」。
  // 两端使用同一套 QuickJS 安全的地区表达式，不依赖 Object.fromEntries。
  const leadingPatterns = REGION_KEYS.map((key) => `^(?:[^｜|]*)(?:${REGION_PATTERN_BODY[key]})`);
  const FILTER = {};
  const REGION_EXCLUDE = {};
  REGION_KEYS.forEach((key, index) => {
    FILTER[key] = `(?i)(${leadingPatterns[index]})`;
    REGION_EXCLUDE[key] = index === 0 ? EXCLUDE
      : `(?i)(${PSEUDO_PATTERN_BODY}|${leadingPatterns.slice(0, index).join("|")})`;
  });
  const MANUAL_REGION_TESTS = leadingPatterns.map((pattern) => new RegExp(pattern, "i"));
  const OTHER_EXCLUDE = `(?i)(${PSEUDO_PATTERN_BODY}|${leadingPatterns.join("|")})`;
  const PSEUDO_NODE_RE = new RegExp(`(?:${PSEUDO_PATTERN_BODY})`, "i");

  // ---------- 2.1 地区可用性 ----------
  // 机场只卖部分地区时，空的地区组照样占位，切过去等于断网。
  // 这里按节点名判断“这个地区到底有没有节点”，只给有节点的地区建组。
  // provider 远端节点在扩展脚本阶段枚举不到：只要有一处无法确认就退回“全部保留”，
  // 宁可多显示一个空组，也不误删有节点的地区。
  // 三值匹配：true / false / null（无法证明与 regexp2 等价）。
  // 未知只允许保守保留地区，不能据此确认循环。自建地区表达式由脚本控制。
  // 缓存仅限本次 main；保留逐名称、逐 trusted 的三值安全检查。
  // 表达式无 g/y 标志，可复用；编译失败缓存为 null，仍表示未知而非不匹配。
  const compiledPatterns = new Map();
  const patternMatches = (pattern, name, trusted = false) => {
    if (!pattern) return false;
    if (typeof pattern !== "string" || typeof name !== "string") return null;
    let unknown = false;
    for (const part of pattern.split("`")) {
      const flags = part.indexOf("(?i)") === 0 ? "i" : "";
      const body = flags ? part.slice(4) : part;
      if (!trusted) {
        // 只推断可确认的共同子集；不靠加 u 标志假装支持 .NET/Unicode。
        const unescaped = body.replace(/\\[\\.^$|?*+()[\]{}\/-]/g, "");
        if (/\\|\(\?(?!:)|\[\^|\-\[|\.|[\uD800-\uDFFF]/.test(unescaped) ||
            (/[$^]/.test(body) && /[\r\n\u2028\u2029]/.test(name)) ||
            (flags && /[^\x00-\x7F]/.test(body + name))) {
          unknown = true;
          continue;
        }
      }
      let expression = compiledPatterns.get(part);
      if (expression === undefined) {
        try {
          expression = new RegExp(body, flags);
        } catch (_) {
          expression = null;
        }
        compiledPatterns.set(part, expression);
      }
      if (expression === null) unknown = true;
      else if (expression.test(name)) return true;
    }
    return unknown ? null : false;
  };

  const memberStatus = (proxy, options, forGroup = false, explicit = false, trusted = false) => {
    const include = explicit || !options.filter ? true : patternMatches(options.filter, proxy.name, trusted);
    const exclude = patternMatches(options["exclude-filter"], proxy.name, trusted);
    if ((proxy.type != null && typeof proxy.type !== "string") ||
        (options["exclude-type"] != null && typeof options["exclude-type"] !== "string")) return null;
    const rawType = (proxy.type || "").toLowerCase();
    // provider 按原 YAML 类型，组按 AdapterType.String() 类型排除。
    const type = forGroup
      ? ({ ss: "shadowsocks", ssr: "shadowsocksr", select: "selector" }[rawType] || rawType.replace(/-/g, ""))
      : rawType;
    const excludedType = String(options["exclude-type"] || "").toLowerCase().split("|").includes(type);
    if (include === false || exclude === true || (type && excludedType)) return false;
    if (include === null || exclude === null || (options["exclude-type"] && !type)) return null;
    return true;
  };

  // 按最终名称复用裁剪 / 手动排序的分类；改名后的节点仍重新分类。
  const regionRanks = new Map();
  const manualRegionRank = (name) => {
    const cached = regionRanks.get(name);
    if (cached !== undefined) return cached;
    const index = MANUAL_REGION_TESTS.findIndex((expression) => expression.test(name));
    const rank = index < 0 ? MANUAL_REGION_TESTS.length : index;
    regionRanks.set(name, rank);
    return rank;
  };

  const predictableOverride = (override) =>
    typeof override === "object" && !Array.isArray(override) &&
    [override["proxy-name"], override["override-expr"]].every(
      (value) => value === undefined || (Array.isArray(value) && !value.length)
    ) && [override["additional-prefix"], override["additional-suffix"]].every(
      (value) => value === undefined || typeof value === "string"
    );
  const overriddenName = (proxy, override) =>
    `${override["additional-prefix"] || ""}${proxy.name}${override["additional-suffix"] || ""}`;

  // 只有完整、可预测的 inline 清单可以证明某地区不存在。
  // HTTP/file payload 是 fallback，不代表稍后加载的远端/文件清单。
  const collectKnownNodes = () => {
    const names = [];
    for (const proxy of asArray(config.proxies)) {
      if (!isProxyCandidate(proxy) || typeof proxy.name !== "string" || !proxy.name) continue;
      if (!PSEUDO_NODE_RE.test(proxy.name)) names.push(proxy.name);
    }
    let complete = true;
    for (const providerName of providerNames) {
      const provider = providers[providerName];
      if (!provider || provider.type !== "inline" || !Array.isArray(provider.payload)) {
        complete = false;
        continue;
      }
      const override = provider.override || {};
      if (!predictableOverride(override)) {
        complete = false;
        continue;
      }
      for (const proxy of provider.payload) {
        if (!proxy || typeof proxy.name !== "string" || !proxy.name ||
            typeof proxy.type !== "string" || !proxy.type) {
          complete = false;
          continue;
        }
        // 内核先过滤原始 name/type，再应用 override；地区归属才看最终名。
        const accepted = memberStatus(proxy, provider);
        if (accepted === null) complete = false;
        if (accepted !== true || !isProxyCandidate(proxy)) continue;
        const name = overriddenName(proxy, override);
        if (!PSEUDO_NODE_RE.test(name)) names.push(name);
      }
    }
    return { names, complete };
  };

  const REGION_AVAILABILITY = (() => {
    const known = collectKnownNodes();
    if (!known.complete) {
      return { unknown: true, keys: REGION_KEYS.slice(), other: true };
    }
    // names 已排除伪节点；首个匹配地区等价于 filter + 高优先级排除。
    // 单次分类复用已编译表达式，不再逐地区重复扫描/构造组合正则。
    const ranks = new Set();
    for (const name of known.names) {
      ranks.add(manualRegionRank(name));
      if (ranks.size === REGION_KEYS.length + 1) break;
    }
    return {
      unknown: false,
      keys: REGION_KEYS.filter((key, index) => ranks.has(index)),
      other: ranks.has(REGION_KEYS.length)
    };
  })();

  // 欧洲与「其他地区」是多国混排的大区：这两个桶再按节点名开头的国旗做二级分组，
  // 让同一国家的节点连在一起；其余大区本身就是单一国家，不再拆。
  // 用代理对判断国旗（不依赖 u 标志），QuickJS / Boa 都能跑。
  const COUNTRY_SORT_FROM = REGION_KEYS.indexOf("eu");
  const countryKey = (name) => {
    if (typeof name !== "string" || name.length < 4) return "";
    if (name.charCodeAt(0) !== 0xD83C) return "";
    const low = name.charCodeAt(1);
    return low >= 0xDDE6 && low <= 0xDDFF ? name.slice(0, 4) : "";
  };

  // 同地区内保留订阅原顺序：机场怎么排，「全球手动」就怎么排，不再按名称重排。
  // 唯一例外是欧洲 / 其他地区这类多国混排的桶，先按国家分组，组内再保持订阅顺序。

  const getManualProxyNames = () => Array.isArray(config.proxies)
    ? config.proxies
        .filter(isProxyCandidate)
        .map((proxy) => proxy && proxy.name)
        .filter(
          (name) =>
            typeof name === "string" &&
            name.length > 0 &&
            !PSEUDO_NODE_RE.test(name)
        )
        .map((name, index) => {
          const rank = manualRegionRank(name);
          return {
            name,
            index,
            rank,
            country: rank >= COUNTRY_SORT_FROM ? countryKey(name) : ""
          };
        })
        .sort((a, b) =>
          (a.rank - b.rank) ||
          (a.country < b.country ? -1 : a.country > b.country ? 1 : 0) ||
          (a.index - b.index)
        )
        .map((entry) => entry.name)
    : [];

  // ---------- 3. 工具函数 ----------
  const select = (name, icon, proxies) => ({
    name,
    type: "select",
    icon,
    proxies
  });

  const SPEED_TEST = { url: TEST_URL, interval: INTERVAL, tolerance: 80, lazy: true, "expected-status": 204 };
  const regionAuto = (name, icon, filter, excludeFilter = EXCLUDE) => ({
    name,
    type: "url-test",
    icon,
    // 底层地区测速组仅供地区聚合组调用，不在主界面显示。
    hidden: true,
    "include-all": true,
    "exclude-type": GROUP_EXCLUDE_TYPES,
    filter,
    "exclude-filter": excludeFilter,
    ...SPEED_TEST,
    "empty-fallback": "REJECT"
  });

  // 地区聚合组：首项为该地区自动测速，同时保留该地区全部节点供手动切换。
  const regionAggregate = (
    name,
    autoName,
    icon,
    filter,
    excludeFilter = EXCLUDE
  ) => ({
    name,
    type: "select",
    icon,
    proxies: [autoName],
    "include-all": true,
    "exclude-type": GROUP_EXCLUDE_TYPES,
    filter,
    "exclude-filter": excludeFilter,
    "empty-fallback": "REJECT"
  });

  // 规则集版本锚点。@meta 是可变分支，远端内容随时可能变化，等于把分流裁决权
  // 一次性外包给 jsDelivr 上的一条可写分支。需要确定性时改成固定 tag 或 commit SHA，
  // 例如 "2026.09.20" 或 40 位 commit，改完必须清空一次规则集缓存。
  const RULESET_REF = "meta";
  const RULESET_HOST = "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat";

  const DOMAIN_BASE = `${RULESET_HOST}@${RULESET_REF}/geo/geosite/`;

  const IP_BASE = `${RULESET_HOST}@${RULESET_REF}/geo/geoip/`;

  // 远端 Rule Provider 显式经“国外流量”下载，避免更新规则集时出现额外直连路径。
  // 若代理暂时不可用，Mihomo 会继续使用本地已缓存的规则集；首次运行仍需至少一个可用代理节点。
  const RULESET_DOWNLOAD_PROXY = "国外流量";

  const domainProvider = (file, payload) => ({
    type: "http",
    behavior: "domain",
    format: "mrs",
    path: `./ruleset/skull/${file}`,
    url: DOMAIN_BASE + file,
    ...(payload ? { payload } : {}),
    interval: RULE_INTERVAL,
    proxy: RULESET_DOWNLOAD_PROXY,
    "size-limit": RULESET_SIZE_LIMIT
  });

  // 自维护的小型域名补丁：domain/text 同时支持分流和 DNS rule-set 引用。
  // 使用 Raw 地址避免 CDN 的分支缓存延迟；这三份补丁可独立热更新。
  const CUSTOM_RULE_BASE =
    "https://raw.githubusercontent.com/skullvek/Mihomo-RouteKit/main/rules/";
  const customDomainProvider = (file, payload) => ({
    type: "http",
    behavior: "domain",
    format: "text",
    path: `./ruleset/skull/custom-${file}`,
    url: CUSTOM_RULE_BASE + file,
    ...(payload ? { payload } : {}),
    interval: RULE_INTERVAL,
    proxy: RULESET_DOWNLOAD_PROXY,
    "size-limit": RULESET_SIZE_LIMIT
  });

  const ipProvider = (file, payload) => ({
    type: "http",
    behavior: "ipcidr",
    format: "mrs",
    path: `./ruleset/skull/ip-${file}`,
    url: IP_BASE + file,
    ...(payload ? { payload } : {}),
    interval: RULE_INTERVAL,
    proxy: RULESET_DOWNLOAD_PROXY,
    "size-limit": RULESET_SIZE_LIMIT
  });

  // ---------- 4. 策略组 ----------
  // 地区描述表：顺序即主界面顺序，也是 AI / 服务组 / 国外流量 的选项来源。
  // 只有订阅里真的存在节点的地区才进入 ACTIVE_REGIONS（判定见 2.1）。
  const REGION_DEFS = [
    { key: "hk", aggregate: "香港聚合", auto: "香港自动", icon: ICON.hk, filter: FILTER.hk, exclude: REGION_EXCLUDE.hk },
    { key: "mo", aggregate: "澳门聚合", auto: "澳门自动", icon: ICON.mo, filter: FILTER.mo, exclude: REGION_EXCLUDE.mo },
    { key: "tw", aggregate: "台湾聚合", auto: "台湾自动", icon: ICON.tw, filter: FILTER.tw, exclude: REGION_EXCLUDE.tw },
    { key: "sg", aggregate: "新加坡聚合", auto: "新加坡自动", icon: ICON.sg, filter: FILTER.sg, exclude: REGION_EXCLUDE.sg },
    { key: "kr", aggregate: "韩国聚合", auto: "韩国自动", icon: ICON.kr, filter: FILTER.kr, exclude: REGION_EXCLUDE.kr },
    { key: "jp", aggregate: "日本聚合", auto: "日本自动", icon: ICON.jp, filter: FILTER.jp, exclude: REGION_EXCLUDE.jp },
    { key: "us", aggregate: "美国聚合", auto: "美国自动", icon: ICON.us, filter: FILTER.us, exclude: REGION_EXCLUDE.us },
    { key: "eu", aggregate: "欧洲聚合", auto: "欧洲自动", icon: ICON.eu, filter: FILTER.eu, exclude: REGION_EXCLUDE.eu },
    { key: "other", aggregate: "其他地区", auto: "其他自动", icon: ICON.other, filter: "(?i)^.*$", exclude: OTHER_EXCLUDE }
  ];

  const regionEnabled = (region) =>
    region.key === "other"
      ? REGION_AVAILABILITY.other
      : REGION_AVAILABILITY.keys.indexOf(region.key) >= 0;

  const ACTIVE_REGIONS = REGION_DEFS.filter(regionEnabled);
  const REGION_GROUPS = ACTIVE_REGIONS.map((region) => region.aggregate);

  if (!REGION_AVAILABILITY.unknown) {
    const skippedRegions = REGION_DEFS.filter((region) => !regionEnabled(region));
    if (skippedRegions.length > 0) {
      note(
        `订阅里没有这些地区的节点，已跳过对应策略组：${skippedRegions.map((region) => region.aggregate).join("、")}；当前保留：${REGION_GROUPS.join("、") || "无"}`
      );
    }
  }

  // AI 和国外流量同样只提供代理选项，服务组另允许显式选 DIRECT。
  const CHINA_AI_INTERNATIONAL_GROUP = "国产 AI 国际版";
  const GEMINI_GROUP = "Gemini / NotebookLM";
  const PROXY_OPTIONS = ["全球手动", "自动选择", ...REGION_GROUPS];
  const proxyOnlySelect = (name, icon) => ({
    ...select(name, icon, PROXY_OPTIONS),
    "default-selected": "全球手动"
  });
  const SERVICE_OPTIONS = [...PROXY_OPTIONS, "DIRECT"];
  const serviceSelect = (name, icon, defaultSelected = "全球手动") => ({
    ...select(name, icon, SERVICE_OPTIONS),
    "default-selected": defaultSelected
  });

  config["proxy-groups"] = [
    // 1. 基础策略
    {
      name: "全球手动",
      type: "select",
      icon: ICON.manual,
      "exclude-type": GROUP_EXCLUDE_TYPES,
      // 直接节点按 香港→澳门→台湾→新加坡→韩国→日本→美国→欧洲→其他 分桶，
      // 同地区内保留订阅原顺序；provider 动态节点通过 use 引入，不参与这里的排序。
      // 不加入 DIRECT，并排除自定义直连/绕过出站。
      // proxies 在 preserveDependencies 完成节点改名/去重后一次生成。
      ...(providerNames.length > 0
        ? {
            use: providerNames,
            "exclude-filter": EXCLUDE
          }
        : {}),
      "empty-fallback": "REJECT"
    },

    {
      name: "自动选择",
      type: "url-test",
      icon: ICON.auto,
      "include-all": true,
      "exclude-type": GROUP_EXCLUDE_TYPES,
      "exclude-filter": EXCLUDE,
      ...SPEED_TEST,
      "empty-fallback": "REJECT"
    },

    proxyOnlySelect("国外流量", ICON.foreign),

    // 未被任何明确规则命中的流量默认交给“国外流量”，但保留 DIRECT 手动兜底。
    select("漏网之鱼", ICON.final, [
      "国外流量",
      "全球手动",
      "自动选择",
      "DIRECT"
    ]),

    // 2. AI：强制代理，无 DIRECT；首次默认「全球手动」
    proxyOnlySelect("ChatGPT", ICON.chatgpt),
    proxyOnlySelect("Claude", ICON.claude),
    proxyOnlySelect(GEMINI_GROUP, ICON.gemini),
    proxyOnlySelect(CHINA_AI_INTERNATIONAL_GROUP, ICON.chinaAIInternational),

    // 3. 常用国际服务
    serviceSelect("Google", ICON.google),
    serviceSelect("GitHub", ICON.github),
    serviceSelect("X", ICON.x),
    serviceSelect("YouTube", ICON.youtube),
    serviceSelect("流媒体", ICON.media),
    serviceSelect("Telegram", ICON.telegram),
    serviceSelect("WhatsApp", ICON.whatsapp),
    // Microsoft / Apple / 游戏平台首次默认 DIRECT，其余七个服务组默认「全球手动」。
    serviceSelect("Microsoft", ICON.microsoft, "DIRECT"),
    serviceSelect("Apple", ICON.apple, "DIRECT"),
    serviceSelect("游戏平台", ICON.games, "DIRECT"),

    // 4. 地区聚合：聚合组 = 地区自动测速 + 该地区全部节点
    //    只有订阅里存在节点的地区才建组，空地区不再占用主界面。
    ...ACTIVE_REGIONS.map((region) =>
      regionAggregate(region.aggregate, region.auto, region.icon, region.filter, region.exclude)
    ),

    // 5. 地区自动测速子组
    ...ACTIVE_REGIONS.map((region) =>
      regionAuto(region.auto, region.icon, region.filter, region.exclude)
    )
  ];

  // 固定后缀同时保护业务路由和 DNS，无需规则缓存或下载。
  const GEMINI_SUFFIXES = [
    "notebooklm.google", "notebooklm.google.com", "aistudio.google.com",
    "ai.google.dev", "generativelanguage.googleapis.com", "gemini.google.com", "gemini.google"
  ];
  const CRITICAL_PROXY_SUFFIXES = ["today.ai"];
  const NTP_SUFFIXES = ["pool.ntp.org"];

  // ---------- 5. Rule Providers ----------
  const inlineSuffixes = (domains) => ({
    type: "inline", behavior: "domain", format: "text",
    payload: domains.map((domain) => `+.${domain}`)
  });
  const customRuleProviders = {
    // 无缓存且下载失败时保留必须直连的域名；规则文件仍由内核正常更新。
    SKULL_CustomDirect: customDomainProvider("direct.list", [
      "+.wise.com", "+.transferwise.com", "+.wise.us", "+.wise.jobs", "+.wi.se", "+.16688.store",
      "+.shanghaidisneyresort.com", "+.qianwenaiapi.com"
    ]),
    // 随脚本发布的代理补丁快照：无有效缓存且下载失败时仍可纠正已知误判。
    // 此 payload 不是在线列表的并集；有效缓存/下载按 Mihomo 语义替换它。
    SKULL_CustomProxy: customDomainProvider("proxy.list", [
      "+.workbuddy.ai", "+.codebuddy.ai", "+.qoder.com", "+.qoder.sh",
      "+.qwen.ai", "+.qwenlm.ai", "+.qwenlm.io", "+.z.ai",
      "+.minimax.io", "+.moonshot.ai", "+.trae.ai", "+.traeapi.us",
      "trae-api-sg.mchost.guru", "+.coze.com", "+.cozecdn.com", "+.larksuite.com",
      "+.larksuitecdn.com", "+.larkoffice.com", "+.wps.com", "+.wpsoffice.com",
      "+.voovmeeting.com", "+.klingai.com", "+.wetv.vip", "+.iq.com",
      "+.bilibili.tv", "+.joox.com", "+.tiktokrow-cdn.com", "+.pikpakdrive.com",
      "+.pikpak.me", "+.alibabacloud.com", "+.tencentcloud.com", "dashscope-intl.aliyuncs.com",
      "dashscope-us.aliyuncs.com", "+.ap-southeast-1.maas.aliyuncs.com",
      "+.ap-northeast-1.maas.aliyuncs.com", "+.today.ai", "+.antdigital.com"
    ]),
    SKULL_FakeIPFilter: customDomainProvider("fake-ip-filter.list"),

    SKULL_Lan: domainProvider("private.mrs", [
      "localhost", "+.lan", "+.local", "+.home.arpa", "+.localdomain", "+.localhost",
      "localhost.ptlogin2.qq.com", "localhost.sec.qq.com", "localhost.weixin.qq.com",
      "localhost.work.weixin.qq.com"
    ]),
    SKULL_China: domainProvider("cn.mrs", [
      "+.cn", "+.xn--fiqs8s", "+.xn--fiqz9s", "www.baidu.com", "www.taobao.com", "www.bilibili.com",
      "www.dingtalk.com", "weixin.qq.com", "wx.qq.com", "www.qq.com", "dns.alidns.com", "doh.pub",
      "ntp.aliyun.com", "ntp.tencent.com"
    ]),
    SKULL_Foreign: domainProvider("geolocation-!cn.mrs"),

    SKULL_OpenAI: domainProvider("openai.mrs", [
      "+.openai.com", "+.chatgpt.com", "+.oaistatic.com", "+.oaiusercontent.com", "+.oaistatsig.com",
      "openaiapi-site.azureedge.net", "openaiassets.blob.core.windows.net",
      "openaicom-api-bdcpf8c6d2e9atf6.z01.azurefd.net", "openaicomproductionae4b.blob.core.windows.net",
      "production-openaicom-storage.azureedge.net"
    ]),
    SKULL_Claude: domainProvider("anthropic.mrs", [
      "+.anthropic.com", "+.claude.ai", "+.claude.com", "+.claudeusercontent.com", "+.claude.app"
    ]),
    SKULL_Gemini: domainProvider("google-gemini.mrs"),
    SKULL_GeminiLocal: inlineSuffixes(GEMINI_SUFFIXES),
    SKULL_CoreProxy: inlineSuffixes(CRITICAL_PROXY_SUFFIXES),
    SKULL_NtpLocal: inlineSuffixes(NTP_SUFFIXES),

    SKULL_Google: domainProvider("google.mrs"),
    SKULL_GitHub: domainProvider("github.mrs", [
      "github.com", "www.github.com", "api.github.com", "codeload.github.com",
      "objects.githubusercontent.com", "raw.githubusercontent.com", "avatars.githubusercontent.com",
      "user-images.githubusercontent.com", "release-assets.githubusercontent.com",
      "github.githubassets.com", "copilot-proxy.githubusercontent.com"
    ]),
    SKULL_Microsoft: domainProvider("microsoft.mrs"),
    SKULL_MicrosoftCN: domainProvider("microsoft@cn.mrs"),
    SKULL_AppleCN: domainProvider("apple@cn.mrs"),
    SKULL_Apple: domainProvider("apple.mrs"),
    SKULL_Telegram: domainProvider("telegram.mrs"),
    SKULL_WhatsApp: domainProvider("whatsapp.mrs"),
    SKULL_X: domainProvider("x.mrs"),
    SKULL_YouTube: domainProvider("youtube.mrs"),
    SKULL_Netflix: domainProvider("netflix.mrs"),
    SKULL_Disney: domainProvider("disney.mrs"),
    SKULL_PrimeVideo: domainProvider("primevideo.mrs"),
    SKULL_HBO: domainProvider("hbo.mrs"),
    SKULL_Spotify: domainProvider("spotify.mrs"),
    SKULL_TikTok: domainProvider("tiktok.mrs"),
    SKULL_GamesCN: domainProvider("category-games@cn.mrs"),
    SKULL_GamesDownloadCN: domainProvider("category-game-platforms-download@cn.mrs"),
    SKULL_Steam: domainProvider("steam.mrs"),
    SKULL_Epic: domainProvider("epicgames.mrs"),
    SKULL_BattleNet: domainProvider("blizzard.mrs"),
    SKULL_EA: domainProvider("ea.mrs"),
    SKULL_Ubisoft: domainProvider("ubisoft.mrs"),
    SKULL_Riot: domainProvider("riot.mrs"),
    SKULL_Xbox: domainProvider("xbox.mrs"),

    SKULL_LanIP: ipProvider("private.mrs", [
      "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
      "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16",
      "224.0.0.0/4", "240.0.0.0/4", "::1/128", "fc00::/7", "fe80::/10", "ff00::/8"
    ]),
    SKULL_ChinaIP: ipProvider("cn.mrs"),
    SKULL_GoogleIP: ipProvider("google.mrs"),
    SKULL_TelegramIP: ipProvider("telegram.mrs"),
    SKULL_MetaIP: ipProvider("facebook.mrs"),
    SKULL_XIP: ipProvider("twitter.mrs"),
    SKULL_NetflixIP: ipProvider("netflix.mrs"),

    // 与 rules/ip-check.list 同步。只匹配精确主机名，不依赖远端规则或缓存。
    SKULL_IPCheck: {
      type: "inline",
      behavior: "domain",
      format: "text",
      payload: [
        "2026.ip138.com", "2ip.io", "4.ident.me", "4.ipcheck.ing", "4.ipw.cn", "4.tnedi.me",
        "6.ident.me", "6.ipchaxun.net", "6.ipcheck.ing", "6.ipw.cn", "6.tnedi.me", "64.ipcheck.ing",
        "any.ident.me", "api-ipv4.ip.sb", "api-ipv6.ip.sb", "api.country.is", "api.ip.sb",
        "api.ipapi.is", "api.ipify.org", "api.ipquery.io", "api.myip.com", "api.seeip.org",
        "api6.ipify.org", "api64.ipify.org", "browserleaks.com", "browserleaks.io",
        "browserscan.net", "checkip.amazonaws.com", "checkip.dyndns.org", "cip.cc", "cleanip.io",
        "dnsleak.com", "dnsleaktest.com", "ds6.probe.whatismyipaddress.com", "get.geojs.io",
        "icanhazip.com", "ident.me", "ifconfig.co", "ifconfig.es", "ifconfig.io", "ifconfig.me",
        "ip-api.com", "ip-lookup.net", "ip.api.skk.moe", "ip.cn", "ip.me", "ip.net.coffee",
        "ip.ping0.cc", "ip.sb", "ip.skk.moe", "ip.tool.chinaz.com", "ip123.in", "ip138.com",
        "ipapi.co", "ipchacha.cc", "ipchacha.cn", "ipcheck.ing", "ipchicken.com", "ipcom.cc",
        "ipecho.net", "iphey.com", "ipinfo.app", "ipinfo.cv", "ipinfo.io", "ipjiance.com",
        "iplark.com", "ipleak.net", "iplocation.io", "ipok.io", "ippure.com", "ipsuper.com",
        "iptoushi.com", "ipure.dev", "ipv4.icanhazip.com", "ipv4.ip.sb", "ipv4.ipleak.net",
        "ipv4.ping0.cc", "ipv4.seeip.org", "ipv4.wtfismyip.com", "ipv6-test.com",
        "ipv6.icanhazip.com", "ipv6.ip.sb", "ipv6.ipleak.net", "ipv6.ping0.cc", "ipv6.seeip.org",
        "ipv6.wtfismyip.com", "ipv6ajax.showmyip.com", "ipw.cn", "ipwho.is", "ipx.ac",
        "m.ip138.com", "my.ip.cn", "my.ippure.com", "myexternalip.com", "myip.com", "myip.ipip.net",
        "myip.la", "myip4.ipip.net", "ping0.cc", "pixelscan.net", "showmyip.com", "tnedi.me",
        "todetect.cn", "v4.ident.me", "v4.ipv6-test.com", "v4v6.ipv6-test.com", "v6.ident.me",
        "v6.ipv6-test.com", "whatismyip.akamai.com", "whatismyip.com", "whatismyipaddress.com",
        "whatismyv6.com", "whoer.net", "wtfismyip.com", "www.browserscan.net", "www.cip.cc",
        "www.dnsleaktest.com", "www.ident.me", "www.ip.cn", "www.ip138.com", "www.iplocation.net",
        "www.iptoushi.com", "www.myip.com", "www.myip.la", "www.showmyip.com", "www.todetect.cn",
        "www.whatismyip.com", "www.whatismypublicip.com"
      ]
    },

    // 与 rules/ai-international.list 同步。仅收录已核实的国际版精确主机名。
    SKULL_ChinaAIInternational: {
      type: "inline",
      behavior: "domain",
      format: "text",
      payload: [
        "account.minimax.io", "agent.minimax.io", "ap-northeast-1.maas.qwencloudapi.com",
        "ap-southeast-1.maas.qwencloudapi.com", "api-us.minimax.io", "api-uw.minimax.io",
        "api.coze.com", "api.minimax.io", "api.moonshot.ai", "api.z.ai", "api1.qoder.sh",
        "api2.qoder.sh", "api3.qoder.sh", "chat.qwen.ai", "chat.z.ai", "code.minimax.io",
        "codebuddy.ai", "coding-intl.dashscope.aliyuncs.com", "coze.com",
        "dashscope-intl.aliyuncs.com", "dashscope-us.aliyuncs.com", "design.minimax.io",
        "docs.qoder.com", "docs.qwencloud.com", "docs.trae.ai", "docs.z.ai",
        "eu-central-1.maas.qwencloudapi.com", "home.qwencloud.com", "minimax.io",
        "platform.kimi.ai", "platform.minimax.io", "platform.moonshot.ai", "qoder.com", "qwen.ai",
        "solo.trae.ai", "token-plan.ap-southeast-1.maas.aliyuncs.com",
        "token-plan.maas.qwencloudapi.com", "trae-api-sg.mchost.guru", "trae.ai",
        "us-east-1.maas.qwencloudapi.com", "work.trae.ai", "workbuddy.ai", "www.codebuddy.ai",
        "www.coze.com", "www.minimax.io", "www.qwencloud.com", "www.trae.ai", "www.workbuddy.ai",
        "z.ai"
      ]
    }
  };

  // 保留订阅规则集原名：继承的子规则（包括嵌套逻辑）、嗅探配置等仍引用它们。
  // 冲突时只转换本脚本的规则、DNS 引用及缓存路径，不解析或重排第三方规则。
  const inheritedRuleProviders = config["rule-providers"] && typeof config["rule-providers"] === "object" &&
    !Array.isArray(config["rule-providers"]) ? config["rule-providers"] : {};
  const mergedRuleProviders = { ...inheritedRuleProviders };
  const occupiedRuleNames = new Set([...Object.keys(inheritedRuleProviders), ...Object.keys(customRuleProviders)]);
  const pathKey = (path) => {
    const components = [];
    const normalized = path.replace(/\\/g, "/").toLowerCase();
    for (const component of normalized.split("/")) {
      if (component === "" || component === ".") continue;
      if (component === ".." && components.length > 0 && components[components.length - 1] !== "..") components.pop();
      else components.push(component);
    }
    return (normalized.startsWith("/") ? "/" : "") + components.join("/");
  };
  const inheritedPaths = Object.values(inheritedRuleProviders).map((provider) => provider && provider.path);
  const occupiedRulePaths = new Set(inheritedPaths.filter((path) => typeof path === "string" && path).map(pathKey));
  const ruleAliases = new Map();
  const ruleName = (name) => ruleAliases.get(name) || name;
  for (const [name, provider] of Object.entries(customRuleProviders)) {
    let alias = name;
    if (Object.prototype.hasOwnProperty.call(inheritedRuleProviders, name)) {
      alias = `__SKULL_RULE__${name}`;
      while (occupiedRuleNames.has(alias)) alias = `_${alias}`;
      occupiedRuleNames.add(alias);
      ruleAliases.set(name, alias);
      report("规则集", `规则集「${name}」与订阅重名，脚本规则集改用「${alias}」`);
    }
    if (provider.path) {
      const originalPath = provider.path;
      const split = originalPath.lastIndexOf("/") + 1;
      const directory = originalPath.slice(0, split);
      let filename = originalPath.slice(split);
      while (occupiedRulePaths.has(pathKey(provider.path))) {
        filename = `_${filename}`;
        provider.path = directory + filename;
      }
      if (provider.path !== originalPath) report("规则集", `规则集「${alias}」的缓存路径与订阅冲突，已改用「${provider.path}」`);
      occupiedRulePaths.add(pathKey(provider.path));
    }
    mergedRuleProviders[alias] = provider;
  }
  config["rule-providers"] = mergedRuleProviders;

  // 仅保留节点、provider 等显式引用的旧组及其传递依赖。
  // 同名旧组使用稳定别名，避免覆盖脚本主组；辅助组隐藏，不加入 AI 选项。
  const preserveDependencies = () => {
    const newNames = new Set(config["proxy-groups"].map((group) => group.name));
    const builtins = new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "PASS-RULE", "COMPATIBLE", "GLOBAL"]);
    // 订阅里没有的地区组不会出现在新配置里：
    // 旧配置对它们的引用必须改指「国外流量」，否则内核会因悬空引用拒绝整份配置。
    const missingRegionNames = new Set();
    for (const region of REGION_DEFS) {
      if (!newNames.has(region.aggregate)) missingRegionNames.add(region.aggregate);
      if (!newNames.has(region.auto)) missingRegionNames.add(region.auto);
    }
    // 别名必须避开全部原名，包括尚未访问的旧组，不能等保留依赖时才检查。
    const originalProxies = Array.isArray(config.proxies) ? config.proxies : [];
    const used = new Set([
      ...newNames, ...builtins, ...providerNames,
      ...originalProxies.map((proxy) => proxy && proxy.name),
      ...oldGroups.map((group) => group && group.name)
    ]);
    const uniqueAlias = (base) => {
      let alias = base;
      while (used.has(alias)) alias = `_${alias}`;
      used.add(alias);
      return alias;
    };
    const groupNames = new Set([...newNames, ...oldGroups.map((group) => group && group.name)]);
    const providerAliases = new Map();
    for (const name of providerNames) {
      if (groupNames.has(name) || name === "default") {
        const alias = uniqueAlias(`__SKULL_PROVIDER__${name}`);
        providerAliases.set(name, alias);
        report("重名", `代理提供者「${name}」与策略组或内核保留名冲突，已重命名为「${alias}」`);
      }
    }
    if (providerAliases.size > 0) {
      const renamedProviders = Object.create(null);
      for (let index = 0; index < providerNames.length; index += 1) {
        const name = providerNames[index];
        const alias = providerAliases.get(name) || name;
        renamedProviders[alias] = providers[name];
        providerNames[index] = alias;
      }
      providers = config["proxy-providers"] = renamedProviders;
    }
    const providerNameSet = new Set(providerNames);
    const nodeAliases = new Map();
    const seenNodes = new Set();
    const nodes = new Map();
    for (let proxy of originalProxies) {
      if (!proxy || typeof proxy.name !== "string") continue;
      if (seenNodes.has(proxy.name)) {
        report("重名", `订阅中存在重复节点名「${proxy.name}」，已跳过重复项`);
        continue;
      }
      seenNodes.add(proxy.name);
      if (newNames.has(proxy.name) || builtins.has(proxy.name)) {
        const originalName = proxy.name;
        const alias = uniqueAlias(`__SKULL_NODE__${originalName}`);
        nodeAliases.set(originalName, alias);
        proxy = { ...proxy, name: alias };
        report("重名",
          `节点名「${originalName}」与内置策略或脚本策略组重名，已重命名为「${alias}」`
        );
      }
      nodes.set(proxy.name, proxy);
    }
    if (Array.isArray(config.proxies)) config.proxies = [...nodes.values()];
    // 节点名称规范化后再生成手动列表，避免重复过滤、地区识别和排序。
    const manualGroup = config["proxy-groups"][0];
    const names = getManualProxyNames();
    if (names.length > 0) manualGroup.proxies = names;
    else if (providerCount === 0) manualGroup.proxies = ["REJECT"];
    else delete manualGroup.proxies;
    const old = new Map();
    // 旧组原名 -> 因与节点重名而改用的别名，供 resolve 与 default-selected 转换。
    const preAlias = new Map();
    for (const group of oldGroups) {
      if (!group || typeof group.name !== "string") continue;
      if (preAlias.has(group.name)) continue;
      if (old.has(group.name)) {
        report("重名", `原配置中存在重复策略组「${group.name}」，已跳过重复项`);
        continue;
      }
      if (missingRegionNames.has(group.name)) {
        report("地区依赖", `原配置策略组「${group.name}」属于已跳过的地区，未保留`);
        continue;
      }
      if (builtins.has(group.name)) {
        report("重名", `原配置策略组「${group.name}」与内置策略重名，已跳过`);
        continue;
      }
      if (nodes.has(group.name)) {
        // 旧组与订阅节点重名时无法按原名保留，改用稳定别名并隐藏，避免整套脚本失效。
        const alias = uniqueAlias(`__SKULL_OLD__${group.name}`);
        preAlias.set(group.name, alias);
        old.set(alias, { ...group, name: alias, hidden: true });
        report("重名",
          `原配置策略组「${group.name}」与订阅节点重名，已重命名为「${alias}」并作为隐藏组保留`
        );
        continue;
      }
      old.set(group.name, group);
    }
    const renamed = new Map();
    const droppedReported = new Set();
    const aliases = new Set();
    const retained = [];

    // 按深度优先顺序展开旧组，先登记别名；不用 JS 调用栈承载订阅深度。
    const resolveOne = (name, pending) => {
      if (typeof name !== "string") {
        report("缺失依赖", "非字符串出站引用已替换为 REJECT");
        return "REJECT";
      }
      if (!name || builtins.has(name)) return name;
      // 旧组因与节点重名已被改名，引用需要先映射到别名。
      if (preAlias.has(name)) name = preAlias.get(name);
      // 仅改写原配置的引用；脚本自建规则集的下载策略在下方独立保留。
      if (!old.has(name) && nodeAliases.has(name)) name = nodeAliases.get(name);
      // 已跳过的地区组不存在了：旧引用改指「国外流量」，避免落到 REJECT 断流。
      if (missingRegionNames.has(name)) {
        if (!droppedReported.has(name)) {
          droppedReported.add(name);
          report("地区依赖", `原配置引用了当前订阅没有节点的地区组「${name}」，已改指「国外流量」`);
        }
        return "国外流量";
      }
      if (renamed.has(name)) return renamed.get(name);
      if (aliases.has(name)) return name;
      if (old.has(name)) {
        let alias = name;
        if (newNames.has(name)) {
          alias = uniqueAlias(`__SKULL_DEP__${name}`);
        }
        used.add(alias);
        const copy = { ...old.get(name), name: alias, hidden: true };
        // 先登记别名，引用保留与执行图判环分开，default-selected 只是偏好。
        renamed.set(name, alias);
        aliases.add(alias);
        // use 必须是 provider 名称数组；畸形字段不能原样交给内核。
        if (Array.isArray(copy.use) && providerAliases.size > 0) {
          copy.use = copy.use.map((ref) => providerAliases.get(ref) || ref);
        }
        const invalidUse = copy.use !== undefined && (!Array.isArray(copy.use) ||
          copy.use.some((ref) => typeof ref !== "string" || !providerNameSet.has(ref)));
        if (invalidUse) {
          report("旧组成员", `策略组「${alias}」的 use 非法，已规范化并在空组时回落 REJECT`);
          copy.use = asArray(copy.use).filter((ref) => typeof ref === "string" && providerNameSet.has(ref));
          if (!copy.use.length) delete copy.use;
        }
        if (copy.proxies !== undefined) {
          const refs = asArray(copy.proxies).filter((ref) => typeof ref === "string" && ref.trim());
          if (!Array.isArray(copy.proxies) || refs.length !== copy.proxies.length) {
            report("旧组成员", `策略组「${alias}」的 proxies 非法，已移除无效成员`);
          }
          copy.proxies = refs;
        }
        pending.push({ copy, invalidUse, next: 0 });
        return alias;
      }
      if (nodes.has(name) || newNames.has(name)) return name;
      report("缺失依赖", `代理依赖不存在：${name}，已替换为 REJECT`);
      return "REJECT";
    };
    const resolve = (name) => {
      const pending = [];
      const root = resolveOne(name, pending);
      while (pending.length) {
        const frame = pending[pending.length - 1];
        const copy = frame.copy;
        const refs = asArray(copy.proxies);
        if (frame.next < refs.length) {
          const index = frame.next++;
          refs[index] = resolveOne(refs[index], pending);
          continue;
        }
        if (frame.finished) {
          pending.pop();
          retained.push(copy);
          continue;
        }
        frame.finished = true;
        const alias = copy.name;
        // 未声明时内核会用 COMPATIBLE（直连）；过滤或更新造成空组也必须拒绝。
        const fallback = copy["empty-fallback"];
        if (fallback === undefined || fallback === "") {
          copy["empty-fallback"] = "REJECT";
        } else {
          const target = builtins.has(fallback) ? fallback : nodeAliases.get(fallback) || fallback;
          if (target !== "GLOBAL" && (builtins.has(target) || nodes.has(target))) copy["empty-fallback"] = target;
          else {
            copy["empty-fallback"] = "REJECT";
            report("旧组成员", `策略组「${alias}」的 empty-fallback 不是有效的静态出站，已替换为 REJECT`);
          }
        }
        if (!asArray(copy.proxies).length && !asArray(copy.use).length &&
            !copy["include-all"] && !copy["include-all-proxies"] && (!copy["include-all-providers"] || providerCount === 0)) {
          copy.proxies = ["REJECT"];
          copy["empty-fallback"] = "REJECT";
          if (!frame.invalidUse) report("旧组成员", `策略组「${alias}」没有可用的成员来源，已回落 REJECT`);
        }
        // default-selected 失效时由内核回退；只改写实际指向旧组的默认项。
        const defaultSelected = copy["default-selected"];
        if (preAlias.has(defaultSelected) || old.has(defaultSelected) || nodeAliases.has(defaultSelected) || missingRegionNames.has(defaultSelected)) {
          copy["default-selected"] = resolveOne(defaultSelected, pending);
        }
      }
      return root;
    };
    const rewrite = (object, key) => {
      if (object && object[key]) object[key] = resolve(object[key]);
    };
    for (const proxy of nodes.values()) rewrite(proxy, "dialer-proxy");
    for (const name of providerNames) {
      const provider = providers[name];
      if (!provider || typeof provider !== "object") continue;
      rewrite(provider, "proxy");
      rewrite(provider, "dialer-proxy");
      rewrite(provider.override, "dialer-proxy");
      for (const proxy of asArray(provider.payload)) rewrite(proxy, "dialer-proxy");
    }
    for (const provider of Object.values(inheritedRuleProviders)) rewrite(provider, "proxy");
    for (const listener of asArray(config.listeners)) rewrite(listener, "proxy");
    if (Array.isArray(config.tunnels)) {
      config.tunnels = config.tunnels.map((tunnel) => {
        if (typeof tunnel === "string") {
          // Mihomo / Concord: network,address,target[,proxy]，三段式无需改写。
          const parts = tunnel.split(",").map((part) => part.trim());
          if (parts.length !== 4 || !parts[3]) return tunnel;
          const target = resolve(parts[3]);
          if (target === parts[3]) return tunnel;
          parts[3] = target;
          return parts.join(",");
        }
        rewrite(tunnel, "proxy");
        return tunnel;
      });
    }
    // 内核 RawNTP 里的字段名是 dialer-proxy，不存在 ntp.proxy。
    // 原写法 "proxy" 让这段检查从未生效，而真正需要保护的 dialer-proxy 也没被覆盖到。
    rewrite(config.ntp, "dialer-proxy");
    // Mihomo 会解析所有继承的子规则（不只是当前 listener 选中的），它们也是旧组依赖根。
    const inherited = config["sub-rules"];
    if (inherited != null) {
      if (typeof inherited !== "object" || Array.isArray(inherited)) {
        report("子规则", "原配置的 sub-rules 非映射，已移除畸形字段");
        delete config["sub-rules"];
      } else {
        // 字段位置与 Mihomo v1.19.33 ParseRulePayload 一致：逻辑/正则载荷可含逗号；
        // 普通规则的出站后可跟参数（如 no-resolve / src）；SUB-RULE 引用子规则而非代理组。
        const trailingTarget = new Set([
          "NOT", "OR", "AND", "SUB-RULE", "DOMAIN-REGEX", "PROCESS-NAME-REGEX", "PROCESS-PATH-REGEX"
        ]);
        const trim = (value) => (value || "").replace(/^ +| +$/g, "");
        const subRules = Object.create(null);
        const subEdges = new Map();
        for (const [name, rules] of Object.entries(inherited)) {
          if (!name) {
            report("子规则", "原配置的子规则名称为空，已跳过");
            continue;
          }
          if (!Array.isArray(rules)) {
            report("子规则", `子规则「${name}」不是数组，已回落 REJECT`);
            subRules[name] = ["MATCH,REJECT"];
            continue;
          }
          const edges = [];
          subEdges.set(name, edges);
          subRules[name] = rules.map((line, index) => {
            const fields = typeof line === "string" ? line.split(",") : [];
            const type = trim(fields[0]).toUpperCase();
            const position = type === "MATCH" ? 1 : trailingTarget.has(type) ? fields.length - 1 : 2;
            const target = trim(fields[position]);
            if (!type || !target || (type !== "MATCH" && fields.length < 3)) {
              report("子规则", `子规则「${name}」第 ${index + 1} 条缺少规则类型或目标，已回落 REJECT`);
              return "MATCH,REJECT";
            }
            if (type === "SUB-RULE") {
              const rejectRule = `AND,(${fields.slice(1, position).map(trim).join(",")}),REJECT`;
              if (Object.prototype.hasOwnProperty.call(inherited, target)) {
                edges.push({ target, index, rejectRule });
                return line;
              }
              report("子规则", `子规则「${name}」第 ${index + 1} 条引用不存在的子规则「${target}」，已改为同条件 REJECT`);
              return rejectRule;
            }
            const resolved = resolve(target);
            if (resolved === target) return line;
            fields[position] = resolved;
            return fields.join(",");
          });
        }
        // 子规则边单独判环；仅替换回边，保留同条件拒绝及其余规则顺序。
        const active = new Set();
        const done = new Set();
        for (const name of Object.keys(subRules)) {
          if (done.has(name)) continue;
          const stack = [{ name, edges: subEdges.get(name) || [], next: 0 }];
          active.add(name);
          while (stack.length > 0) {
            const frame = stack[stack.length - 1];
            if (frame.next === frame.edges.length) {
              stack.pop();
              active.delete(frame.name);
              done.add(frame.name);
              continue;
            }
            const { target, index, rejectRule } = frame.edges[frame.next++];
            if (active.has(target)) {
              report("子规则", `子规则「${frame.name}」第 ${index + 1} 条引用「${target}」形成循环，已改为同条件 REJECT`);
              subRules[frame.name][index] = rejectRule;
            } else if (!done.has(target)) {
              active.add(target);
              stack.push({ name: target, edges: subEdges.get(target) || [], next: 0 });
            }
          }
        }
        config["sub-rules"] = subRules;
      }
    }
    for (const group of retained) config["proxy-groups"].push(group);

    // 原始组引用参与内核拓扑排序，即便排除表达式未知，也必须切断纯组环。
    // 节点 dialer 不参与此步骤；不能把被排除的节点误当成执行边。
    const groups = new Map(config["proxy-groups"].map((group) => [group.name, group]));
    const visitingGroups = new Set();
    const visitedGroups = new Set();
    for (const root of groups.values()) {
      if (visitedGroups.has(root.name)) continue;
      const stack = [{ group: root, next: 0 }];
      visitingGroups.add(root.name);
      while (stack.length) {
        const frame = stack[stack.length - 1];
        const group = frame.group;
        const refs = asArray(group.proxies);
        if (frame.next === refs.length) {
          if (!refs.length) delete group.proxies;
          visitingGroups.delete(group.name);
          visitedGroups.add(group.name);
          stack.pop();
          continue;
        }
        const index = frame.next++;
        const ref = refs[index];
        if (!groups.has(ref) || visitedGroups.has(ref)) continue;
        if (visitingGroups.has(ref)) {
          report("组循环", `策略组「${group.name}」存在纯组循环，已将引用「${ref}」替换为 REJECT`);
          refs[index] = "REJECT";
        } else {
          visitingGroups.add(ref);
          stack.push({ group: groups.get(ref), next: 0 });
        }
      }
    }
    // 只把可能成环的节点放进执行图。无 dialer 或指向内置策略的节点既不是
    // 查询目标，也不能通向其他节点；引用保留和纯组环检查仍用完整配置。
    const graphTarget = (owner) => {
      const target = owner["dialer-proxy"];
      return target && !builtins.has(target) ? target : undefined;
    };
    const dialerNodes = new Map();
    for (const [name, proxy] of nodes) {
      if (graphTarget(proxy)) dialerNodes.set(name, { proxy, owner: proxy });
    }
    for (const name of providerNames) {
      const provider = providers[name];
      if (!provider || !Array.isArray(provider.payload)) continue;
      const override = provider.override || {};
      if (!predictableOverride(override)) continue;
      // override 的空字符串也覆盖 provider / 节点的 dialer。
      const sharedOwner = typeof override["dialer-proxy"] === "string" ? override
        : provider["dialer-proxy"] ? provider : null;
      if (sharedOwner && !graphTarget(sharedOwner)) continue;
      for (const proxy of provider.payload) {
        if (!proxy || typeof proxy.name !== "string") continue;
        const owner = sharedOwner || proxy;
        if (!graphTarget(owner) || memberStatus(proxy, provider) !== true) continue;
        const effective = {
          ...proxy, name: overriddenName(proxy, override)
        };
        dialerNodes.set({}, { proxy: effective, owner, providerName: name });
      }
    }
    if (dialerNodes.size === 0) return;
    const matches = (proxy, options, explicit = false) =>
      memberStatus(proxy, options, true, explicit, newNames.has(options.name)) === true;
    // 拨号图省略了无 dialer 的终点，不能用 members.size 单独证明组为空。
    // 仅有静态 fallback 指回拨号图时才检查完整来源；未知成员不证明空组。
    const definitelyEmpty = (group, includeProxies, includeProviders, use) => {
      for (const name of asArray(group.proxies)) {
        const proxy = nodes.get(name) || groups.get(name) || { name, type: name === "GLOBAL" ? "select" : name };
        if (memberStatus(proxy, group, true, true) !== false) return false;
      }
      if (includeProxies) {
        for (const proxy of nodes.values()) {
          if (memberStatus(proxy, group, true) !== false) return false;
        }
      }
      for (const name of includeProviders ? providerNames : use) {
        const provider = providers[name];
        if (!provider || provider.type !== "inline" || !Array.isArray(provider.payload)) return false;
        const override = provider.override || {};
        if (!predictableOverride(override)) return false;
        for (const proxy of provider.payload) {
          if (!proxy || typeof proxy.name !== "string" || typeof proxy.type !== "string") return false;
          const status = memberStatus(proxy, provider);
          if (status === false) continue;
          if (status === null) return false;
          const effective = { ...proxy, name: overriddenName(proxy, override) };
          if (memberStatus(effective, group, true) !== false) return false;
        }
      }
      return true;
    };
    // 只展开拨号实际到达的组。成员资格与 dialer 出边无关，出边每次仍读取 owner。
    const groupMembers = new Map();
    const getGroupMembers = (name) => {
      const cached = groupMembers.get(name);
      if (cached) return cached;
      const group = groups.get(name);
      if (!group) return null;
      const members = new Set();
      // 显式成员只应用 excludes/type，group.filter 只影响自动加入的成员。
      for (const ref of asArray(group.proxies)) {
        if (!groups.has(ref) && !dialerNodes.has(ref)) continue;
        if (matches(nodes.get(ref) || groups.get(ref), group, true)) members.add(ref);
      }
      const includeProxies = group["include-all"] || group["include-all-proxies"];
      const includeProviders = group["include-all"] || group["include-all-providers"];
      const use = asArray(group.use);
      const usedProviders = !includeProviders && use.length ? new Set(use) : null;
      if (includeProxies || includeProviders || usedProviders) {
        for (const [id, entry] of dialerNodes) {
          const included = entry.providerName
            ? includeProviders || (usedProviders && usedProviders.has(entry.providerName))
            : includeProxies;
          if (included && matches(entry.proxy, group)) members.add(id);
        }
      }
      const fallback = group["empty-fallback"];
      if (!members.size && dialerNodes.has(fallback) && definitelyEmpty(group, includeProxies, includeProviders, use)) {
        members.add(fallback);
      }
      groupMembers.set(name, members);
      return members;
    };
    const reaches = (name, target, seen = new Set()) => {
      const pending = [name];
      while (pending.length) {
        const current = pending.pop();
        if (current === target) return true;
        if (!current || builtins.has(current) || seen.has(current)) continue;
        seen.add(current);
        const entry = dialerNodes.get(current);
        if (entry) {
          pending.push(entry.owner["dialer-proxy"]);
          continue;
        }
        const members = getGroupMembers(current);
        if (!members) continue;
        if (members.has(target)) return true;
        for (const member of members) if (!seen.has(member)) pending.push(member);
      }
      return false;
    };
    for (const [id, { proxy, owner }] of dialerNodes) {
      const target = graphTarget(owner);
      if (target && reaches(target, id)) {
        report("拨号循环", `节点「${proxy.name}」经「${target}」形成循环，已将 dialer-proxy 替换为 REJECT`);
        owner["dialer-proxy"] = "REJECT";
      }
    }
  };
  preserveDependencies();

  // ---------- 6. 分流规则 ----------
  // 内核会跳过不支持 UDP 的出站，紧随其后的同条件规则负责拒绝。
  const requireProxy = (condition, group, params = "") => [`${condition},${group}${params}`, `${condition},REJECT${params}`];
  // 优先级：LAN → 进程 → AI / 核心代理 → NTP → IP 检测 → 自定义直连/代理补丁 → 服务 → 中国域名 → 国外域名 → IP → MATCH
  // NotebookLM / Gemini 必须早于通用 Google。
  const serviceRoutes = [
    ["SKULL_Steam", "游戏平台"],
    ["SKULL_Epic", "游戏平台"],
    ["SKULL_BattleNet", "游戏平台"],
    ["SKULL_EA", "游戏平台"],
    ["SKULL_Ubisoft", "游戏平台"],
    ["SKULL_Riot", "游戏平台"],
    ["SKULL_Xbox", "游戏平台"],
    ["SKULL_YouTube", "YouTube"],
    ["SKULL_Google", "Google"],
    ["SKULL_GitHub", "GitHub"],
    ["SKULL_Microsoft", "Microsoft"],
    ["SKULL_Apple", "Apple"],
    ["SKULL_Telegram", "Telegram"],
    ["SKULL_WhatsApp", "WhatsApp"],
    ["SKULL_X", "X"],
    ["SKULL_Netflix", "流媒体"],
    ["SKULL_Disney", "流媒体"],
    ["SKULL_PrimeVideo", "流媒体"],
    ["SKULL_HBO", "流媒体"],
    ["SKULL_Spotify", "流媒体"],
    ["SKULL_TikTok", "流媒体"]
  ];
  config.rules = [
    // LAN（私有网段前置，避免桌面端 WhatsApp 进程规则截走局域网纯 IP 通信）
    "RULE-SET,SKULL_Lan,DIRECT",
    "RULE-SET,SKULL_LanIP,DIRECT,no-resolve",

    // WhatsApp 进程级接管：桌面端（find-process-mode: strict）连 P2P UDP 一起进组；
    // Android 客户端不匹配进程，由后面的 whatsapp 域名与 Meta 网段规则覆盖。
    ...requireProxy("PROCESS-NAME,WhatsApp.exe", "WhatsApp"),
    ...requireProxy("PROCESS-NAME,WhatsApp", "WhatsApp"),

    // AI
    ...GEMINI_SUFFIXES.flatMap((domain) => requireProxy(`DOMAIN-SUFFIX,${domain}`, GEMINI_GROUP)),
    ...requireProxy("RULE-SET,SKULL_OpenAI", "ChatGPT"),
    ...requireProxy("RULE-SET,SKULL_Claude", "Claude"),
    ...requireProxy("RULE-SET,SKULL_Gemini", GEMINI_GROUP),
    ...requireProxy("RULE-SET,SKULL_ChinaAIInternational", CHINA_AI_INTERNATIONAL_GROUP),
    ...CRITICAL_PROXY_SUFFIXES.flatMap((domain) => requireProxy(`DOMAIN-SUFFIX,${domain}`, "国外流量")),

    // 两端统一 NTP 校时直连；Fake-IP 排除只返回真实 IP，不决定出口。
    // 域名规则覆盖 pool 及其子域名；仅 UDP/123 直连，兼容其他校时服务器与 IP 请求。
    "DOMAIN-SUFFIX,pool.ntp.org,DIRECT",
    "AND,((NETWORK,UDP),(DST-PORT,123)),DIRECT",

    // 公网 IP 检测直接使用「全球手动」的当前节点，不经「国外流量」。
    ...requireProxy("RULE-SET,SKULL_IPCheck", "全球手动"),

    // 补丁可纠正其后的服务与国内外通用分类。
    "RULE-SET,SKULL_CustomDirect,DIRECT",
    ...requireProxy("RULE-SET,SKULL_CustomProxy", "国外流量"),

    // 中国区 Apple 必须在通用 Apple 前直连
    "RULE-SET,SKULL_AppleCN,DIRECT",
    "RULE-SET,SKULL_MicrosoftCN,DIRECT",
    // 国内游戏平台与下载 CDN 优先直连，避免大文件走代理流量。
    "RULE-SET,SKULL_GamesCN,DIRECT",
    "RULE-SET,SKULL_GamesDownloadCN,DIRECT",

    // 游戏平台先于 Microsoft，业务与 DNS 共用同一份服务清单。
    ...serviceRoutes.flatMap(([name, group]) => requireProxy(`RULE-SET,${name}`, group)),

    // 中国大陆域名优先直连
    "RULE-SET,SKULL_China,DIRECT",

    // 除上述特殊服务外，其余明确的国外域名统一交给“国外流量”
    ...requireProxy("RULE-SET,SKULL_Foreign", "国外流量"),

    // IP 规则
    ...requireProxy("RULE-SET,SKULL_GoogleIP", "Google", ",no-resolve"),
    ...requireProxy("RULE-SET,SKULL_TelegramIP", "Telegram", ",no-resolve"),
    ...requireProxy("RULE-SET,SKULL_XIP", "X", ",no-resolve"),
    ...requireProxy("RULE-SET,SKULL_NetflixIP", "流媒体", ",no-resolve"),
    ...requireProxy("RULE-SET,SKULL_MetaIP", "WhatsApp", ",no-resolve"),

    // 中国 IP 作为未知域名的最终国内兜底：允许触发 DNS 解析
    "RULE-SET,SKULL_ChinaIP,DIRECT",

    // 无法明确判断的流量
    "MATCH,漏网之鱼",
    "MATCH,REJECT"
  ];

  if (ruleAliases.size > 0) {
    config.rules = config.rules.map((rule) => {
      const prefix = "RULE-SET,";
      if (!rule.startsWith(prefix)) return rule;
      const end = rule.indexOf(",", prefix.length);
      return prefix + ruleName(rule.slice(prefix.length, end)) + rule.slice(end);
    });
  }

  // ---------- 7. DNS ----------
  // DNS 关键行为由脚本明确控制：国内公网域名使用国内 DoH 直连，LAN/私有域名使用系统 DNS，
  // 其余域名使用境外 DoH；AI 域名的 DNS 查询跟随各自 AI 策略组出口。
  //
  // 只继承 blacklist 模式的 fake-ip-filter，不继承 fallback / fallback-filter /
  // proxy-server-nameserver-policy / nameserver 等会额外改变查询路径的字段，
  // 避免机场 DNS 配置绕过脚本的分流与隐私策略。
  // 客户端 DNS 覆写仍可能在脚本执行之后覆盖同名键。
  const oldDns =
    config.dns && typeof config.dns === "object" && !Array.isArray(config.dns)
      ? config.dns
      : {};
  const oldFilterMode = oldDns["fake-ip-filter-mode"];
  const compatibleFilter = oldFilterMode == null || oldFilterMode === "blacklist";
  const rawInheritedFilter = compatibleFilter && Array.isArray(oldDns["fake-ip-filter"])
    ? oldDns["fake-ip-filter"]
    : [];
  const inheritedFilter = [];
  for (const raw of rawInheritedFilter) {
    if (typeof raw !== "string") {
      report("DNS 继承", "原 DNS fake-ip-filter 含非字符串条目，已忽略");
      continue;
    }
    const entry = raw.trim();
    if (/^rule-set:/i.test(entry)) {
      const names = entry.slice(9).split(",").map((name) => name.trim());
      const valid = names.filter((name) => {
        if (!name || !Object.prototype.hasOwnProperty.call(mergedRuleProviders, name)) return false;
        const provider = mergedRuleProviders[name];
        return provider && (provider.behavior === "domain" || provider.behavior === "classical");
      });
      if (valid.length !== names.length) report("DNS 继承", "Fake-IP 规则集缺失或类型不兼容，已忽略无效引用");
      for (const name of valid) inheritedFilter.push(`rule-set:${name}`);
    } else if (!entry || entry.includes("..") || entry.endsWith(".") || /^geosite:$/i.test(entry)) {
      report("DNS 继承", "已忽略无效的 Fake-IP 排除项");
    } else {
      inheritedFilter.push(entry);
    }
  }
  if (!compatibleFilter && Array.isArray(oldDns["fake-ip-filter"]) && oldDns["fake-ip-filter"].length > 0) {
    report("DNS 继承", `原 DNS fake-ip-filter 使用「${typeof oldFilterMode === "string" ? oldFilterMode : "未知"}」模式，与脚本 blacklist 不兼容；已使用脚本基础排除项`);
  }

  const DOMESTIC_DNS = [
    "https://dns.alidns.com/dns-query#DIRECT",
    "https://doh.pub/dns-query#DIRECT"
  ];
  const LAN_DNS = ["system"];
  const proxyDns = (group) => [
    `https://1.1.1.1/dns-query#${group}`,
    `https://8.8.8.8/dns-query#${group}`
  ];

  const dnsRuleSet = (name, prefix = "rule-set") => `${prefix}:${ruleName(name)}`;
  // 国内专用分类 > 普通国际服务及境外集合 > 通用 CN。业务 DIRECT 不代表允许国内解析。
  const serviceDns = {};
  const localPrefix = "RULe-Set";
  const foreignPrefix = "RULe-sET";
  for (const name of ["AppleCN", "MicrosoftCN", "GamesCN", "GamesDownloadCN"]) {
    serviceDns[dnsRuleSet(`SKULL_${name}`, localPrefix)] = [...DOMESTIC_DNS];
  }
  for (const [name] of serviceRoutes) {
    serviceDns[dnsRuleSet(name, foreignPrefix)] = proxyDns("国外流量");
  }
  serviceDns[dnsRuleSet("SKULL_Foreign", foreignPrefix)] = proxyDns("国外流量");

  config.dns = {
    enable: true,
    ipv6: false,
    "prefer-h3": false,
    "respect-rules": true,

    "enhanced-mode": "fake-ip",
    "fake-ip-range": "198.18.0.1/16",
    "fake-ip-filter-mode": "blacklist",

    "fake-ip-filter": [
      ...new Set([
        dnsRuleSet("SKULL_FakeIPFilter"),
        ...inheritedFilter,
        "*.lan",
        "*.local",
        "*.localdomain",
        "+.home.arpa",
        "localhost.ptlogin2.qq.com",
        "localhost.sec.qq.com",
        "localhost.weixin.qq.com",
        "localhost.work.weixin.qq.com",
        "time.*.com",
        "time.*.org",
        "time.*.gov",
        "time.*.edu.cn",
        "ntp.*.com",
        "ntp.*.org",
        "+.pool.ntp.org",
        "+.ntp.org.cn",
        "+.msftconnecttest.com",
        "+.msftncsi.com"
      ])
    ],

    // 仅用于 DNS 上游域名 bootstrap；不承担普通业务域名解析。
    "default-nameserver": [
      "223.5.5.5",
      "119.29.29.29"
    ],

    // 默认 / 境外域名：使用境外 DoH，并明确从“国外流量”出口发送，避免本地 DNS 暴露查询。
    nameserver: proxyDns("国外流量"),

    // AI 域名的 DNS 与业务流量使用相同策略组，减少 DNS 出口与业务出口不一致。
    // LAN/私有域名交给系统 DNS，避免 NAS、路由器、校园网内部域名被送往公网 DNS。
    // 国内公网域名仍使用国内 DoH，以保持 CDN / GeoDNS 结果。
    // CVR 2.6.0 通过 serde_json 的映射重排键。Mihomo 对 rule-set: 前缀不区分大小写，
    // 用按字典序递增的前缀保持各层顺序，规则集名（包括冲突别名）仍区分大小写。
    // 固定域名也用本地规则集，避免裸域名键被宿主提到 LAN 之前。
    "nameserver-policy": {
      [dnsRuleSet("SKULL_Lan", "RULE-SET")]: [...LAN_DNS],
      [dnsRuleSet("SKULL_GeminiLocal", "RULE-SEt")]: proxyDns(GEMINI_GROUP),
      [dnsRuleSet("SKULL_OpenAI", "RULE-SeT")]: proxyDns("ChatGPT"),
      [dnsRuleSet("SKULL_Claude", "RULE-Set")]: proxyDns("Claude"),
      [dnsRuleSet("SKULL_Gemini", "RULE-sET")]: proxyDns(GEMINI_GROUP),
      [dnsRuleSet("SKULL_ChinaAIInternational", "RULE-sEt")]: proxyDns(CHINA_AI_INTERNATIONAL_GROUP),
      [dnsRuleSet("SKULL_CoreProxy", "RULE-seT")]: proxyDns("国外流量"),
      [dnsRuleSet("SKULL_NtpLocal", "RULE-set")]: [...DOMESTIC_DNS],
      [dnsRuleSet("SKULL_IPCheck", "RULe-SET")]: proxyDns("全球手动"),
      [dnsRuleSet("SKULL_CustomDirect", "RULe-SEt")]: [...DOMESTIC_DNS],
      [dnsRuleSet("SKULL_CustomProxy", "RULe-SeT")]: proxyDns("国外流量"),
      ...serviceDns,
      [dnsRuleSet("SKULL_China")]: [...DOMESTIC_DNS]
    },

    // 已判定为 DIRECT 的域名默认回落到国内 DoH，避免手选直连后仍依赖境外 DNS。
    // follow-policy 让直连拨号解析也遵守上面的 nameserver-policy：LAN/私有域名走系统 DNS
    // （主机名不出局域网），AI 与自定义代理域名跟随各自策略组；未命中 policy 的域名仍回落 direct-nameserver。
    "direct-nameserver": [...DOMESTIC_DNS],
    "direct-nameserver-follow-policy": true,

    // 代理服务器域名必须独立直连解析，避免 nameserver -> 国外流量 -> 节点域名解析形成循环依赖。
    "proxy-server-nameserver": [...DOMESTIC_DNS]
  };

  // ---------- 8. TUN ----------
  // 不强制开启，保留 Clash Verge Rev 当前 TUN 开关状态。
  //
  // enable / stack / auto-route / auto-detect-interface / strict-route / dns-hijack
  // 全部属于客户端的 TUN 权威键：只要客户端生成的配置里原本存在该键，脚本写入的值
  // 都会在脚本执行之后被 enforce_tun 回写覆盖。因此这里只在键缺失时补默认值，
  // 不再无条件硬写 true——那会覆盖用户在 YAML 里显式写的 false，且多为无效动作。
  const oldTunMalformed = config.tun != null &&
    (typeof config.tun !== "object" || Array.isArray(config.tun));
  if (oldTunMalformed) report("TUN", "原配置的 tun 不是映射，已按缺失项补齐");
  const oldTun = oldTunMalformed ? {} : (config.tun || {});
  const tunDefault = (key, fallback) =>
    oldTun[key] === undefined ? fallback : oldTun[key];

  config.tun = {
    ...oldTun,

    enable: tunDefault("enable", false),
    stack: tunDefault("stack", "mixed"),
    "auto-route": tunDefault("auto-route", true),
    "auto-detect-interface": tunDefault("auto-detect-interface", true),
    "strict-route": tunDefault("strict-route", true),

    "dns-hijack": tunDefault("dns-hijack", [
      "any:53",
      "tcp://any:53"
    ])
  };

  // ---------- 9. 常规增强 ----------
  // ⚠ 其中 mode / unified-delay 属于客户端「控制面权威字段」（CONTROL_PLANE_KEYS）：
  //   脚本执行后 authoritative.enforce 会用客户端快照里的值回写覆盖，
  //   且该键在客户端配置中缺失时会被直接从最终配置里删除。
  //   所以这两行只在"订阅本身未定义该键"时才是最终值，实际行为以客户端设置为准。
  //   tcp-concurrent / find-process-mode 不在 CONTROL_PLANE_KEYS 中，
  //   客户端只在脚本**之前**经 merge_default_config 注入，脚本写入是有效的。
  config.mode = "rule";
  config["unified-delay"] = true;
  config["tcp-concurrent"] = true;
  config["find-process-mode"] = "strict";

  const oldProfile =
    config.profile && typeof config.profile === "object" && !Array.isArray(config.profile)
      ? config.profile
      : {};
  config.profile = {
    ...oldProfile,
    "store-selected": true,
    "store-fake-ip": true
  };

  if (issueCount > 0) {
    const detail = omittedCount
      ? `已省略 ${omittedCount} 条日志；分类：${[...issueCounts].map(([category, count]) => `${category} ${count}`).join("、")}`
      : "逐条原因见上方日志";
    writeLog(`本次共 ${issueCount} 处异常已按降级策略处理，${detail}`);
  }

  return config;
}
