"""Upstream CI only. Check published MRS files and audit both clients against one geosite revision."""
from concurrent.futures import ThreadPoolExecutor
from compression import zstd
import hashlib
import io
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = """
const {SCRIPTS, FLCLASH_TRACE, execute, fixture, readRuleList} = require('./tests/helpers');
const files = SCRIPTS.map(script => {
  const config = execute(script, fixture('direct-proxies'));
  const sets = Object.entries(config['rule-providers']);
  const mrs = Object.fromEntries(sets.filter(([, p]) => p.format === 'mrs')
    .map(([name, p]) => [name, [p.url, p.behavior, p['size-limit']]]));
  const local = Object.fromEntries(sets.filter(([, p]) => p.type === 'inline' && p.behavior === 'domain')
    .map(([name, p]) => [name, p.payload]));
  // A successful refresh replaces the HTTP provider's fallback payload.
  local.SKULL_CustomDirect = readRuleList('direct.list');
  local.SKULL_CustomProxy = readRuleList('proxy.list');
  const policy = Object.entries(config.dns['nameserver-policy']);
  if (script === SCRIPTS[0]) policy.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);  // CVR
  const rules = config.rules.filter(rule => !rule.startsWith('PROCESS-NAME,') && !rule.startsWith(FLCLASH_TRACE + ','));
  return {script, mrs, local, rules, policy, nameserver: config.dns.nameserver};
});
process.stdout.write(JSON.stringify(files));
"""
URL = re.compile(r'https://fastly\.jsdelivr\.net/gh/MetaCubeX/meta-rules-dat@meta/geo/(geosite|geoip)/[\w@.!-]+\.mrs')
HEADER = struct.Struct('>4sBqq')


def check(item, directory):
    name, (url, behavior, limit) = item
    match = URL.fullmatch(url)
    if not match or limit != 16 * 1024 * 1024:
        return name, 'unexpected location or size limit'
    expected = {'geosite': ('domain', 0), 'geoip': ('ipcidr', 1)}[match[1]]
    if behavior != expected[0]:
        return name, 'unexpected behavior'
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=20) as response:
                if response.status != 200:
                    raise ValueError(f'HTTP {response.status}')
                data = response.read(limit + 1)
            if not 0 < len(data) <= limit:
                raise ValueError('empty or oversized resource')
            with zstd.open(io.BytesIO(data), 'rb') as stream:
                magic, kind, count, extra = HEADER.unpack(stream.read(HEADER.size))
                if magic != b'MRS\x01' or kind != expected[1] or count <= 0 or extra < 0:
                    raise ValueError('invalid MRS header')
                # Drain the frame to detect truncation without accumulating decompressed rules.
                size = 0
                while chunk := stream.read(65536):
                    size += len(chunk)
                    if size > 128 * 1024 * 1024:
                        raise ValueError('decompressed resource exceeds audit limit')
                if size <= extra:
                    raise ValueError('missing MRS payload')
            (directory / f'{name}.mrs').write_bytes(data)
            digest = hashlib.sha256(data).hexdigest()
            print(f'{name}: {count} rules, {len(data)} bytes, sha256={digest}', flush=True)
            return name, None
        except (OSError, EOFError, ValueError, struct.error, zstd.ZstdError) as error:
            if attempt == 2:
                return name, str(error)
            time.sleep(2 ** attempt)


# Compare both lists at a single revision, not two independently cached @meta URLs.
# Text classification drift is a review signal; it does not prove installed MRS membership.
REVIEWED = '661ebff55677c4bb771bd7fa71ebd225c1e7e711'

# Reviewed against meta-rules-dat@59a27ca9d640. Keep both patterns so broadening
# an exact patch to a suffix is visible even if the representative host is unchanged.
REVIEWED_AD_OVERLAPS = {
    'SKULL_CustomDirect': {
        ('gdtimg.com', '+.gdtimg.com'),
        ('i.snssdk.com', '+.i.snssdk.com'),
    },
    'SKULL_CustomProxy': {
        ('+.wetvinfo.com', '+.htrace.wetvinfo.com'),
    },
}


def fetch_text(url, limit):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=20) as response:
                data = response.read(limit + 1)
            if not data or len(data) > limit:
                raise ValueError('empty or oversized classification response')
            return data.decode('utf-8')
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def parse_domains(name, lines):
    exact, suffix = set(), set()
    for line in lines:
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        host = line.removeprefix('+.').lower()
        if not re.fullmatch(r'[a-z0-9_.-]+', host) or host.startswith('.'):
            raise ValueError(f'{name}: unsupported domain pattern {line!r}')
        (suffix if line.startswith('+.') else exact).add(host)
    if not exact and not suffix:
        raise ValueError(f'{name}: empty domain list')
    return exact, suffix


def matching_patterns(host, rules):
    exact, suffix = rules
    if host in exact:
        yield host
    while host:
        if host in suffix:
            yield '+.' + host
        host = host.partition('.')[2]


def matches(host, rules):
    return any(matching_patterns(host, rules))


def load_geosites(revision, manifest):
    def load(name):
        filename = manifest[name][0].rsplit('/', 1)[1].removesuffix('.mrs')
        url = f'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/{revision}/geo/geosite/{filename}.list'
        return name, parse_domains(name, fetch_text(url, 16 * 1024 * 1024).splitlines())

    names = [name for name, (_, behavior, _) in manifest.items() if behavior == 'domain']
    with ThreadPoolExecutor(max_workers=4) as pool:
        return dict(pool.map(load, names))


def overlap(domains):
    cn, foreign = domains['SKULL_China'], domains['SKULL_Foreign']
    candidates = cn[0] | cn[1] | foreign[0] | foreign[1]
    return {host for host in candidates if matches(host, cn) and matches(host, foreign)}


def ad_overlaps(patch, ads):
    # The more specific host witnesses each intersection, whichever side owns it.
    candidates = patch[0] | patch[1] | ads[0] | ads[1]
    return {(entry, ad) for host in candidates
            for entry in matching_patterns(host, patch)
            for ad in matching_patterns(host, ads)}


def report_overlap(current, domains, manifest, local):
    after = overlap(domains)
    pair = {name: manifest[name] for name in ('SKULL_China', 'SKULL_Foreign')}
    before = after if current == REVIEWED else overlap(load_geosites(REVIEWED, pair))
    changes = [f'CN / Foreign text overlap at `{current}`: {len(after)} representative names vs {len(before)} at `{REVIEWED}`.']
    for label, names in [('Added', after - before), ('Removed', before - after)]:
        changes.append(f'{label} ({len(names)}): ' + ', '.join(f'`{host}`' for host in sorted(names)[:100]))
    if after - before:
        print('::warning::New CN/Foreign overlaps. Review higher-priority rules before changing any classification.')
    changes.append(f'Patch / SKULL_Ads text overlaps at `{current}` (patch ↔ ad pattern)')
    for name, reviewed in REVIEWED_AD_OVERLAPS.items():
        active = ad_overlaps(parse_domains(name, local[name]), domains['SKULL_Ads'])
        added = active - reviewed
        if added:
            print(f'::warning::{len(added)} new {name} / SKULL_Ads overlaps. Review the exceptions in the job summary.')
        for label, pairs in [('New', added), ('Reviewed', active & reviewed), ('Removed', reviewed - active)]:
            if pairs:
                entries = ', '.join(f'`{entry}` ↔ `{ad}`' for entry, ad in sorted(pairs)[:100])
                changes.append(f'{name} {label} ({len(pairs)}): {entries}')
    print('\n'.join(changes))
    if os.getenv('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as summary:
            summary.write('\n\n'.join(changes) + '\n')


# Expected rule target, DNS outlet and representative hosts for ordinary HTTPS.
# Check the resulting choices so a change in the winning provider alone is harmless.
CASES = [
    ('DIRECT', 'system', ['localhost.weixin.qq.com']),
    ('DIRECT', 'DIRECT', [
        'www.baidu.com', 'www.taobao.com', 'www.bilibili.com', 'www.zhihu.com',
        'www.apple.com.cn', 'cn.bing.com', 'www.steamchina.com', 'cdn-ali.content.steamchina.com',
        'www.google.cn', 'cnpmjs.org', 'oemssl.cn.cdn.cloudflare.net', 'www.shanghaidisneyresort.com',
        'www.wise.com', 'www.antdigital.com',
        'cn.pool.ntp.org', '0.cn.pool.ntp.org', 'ntp.aliyun.com', 'ntp.tencent.com',
        'cn.alibabacloud.com', 'account-cn.alibabacloud.com', 'oss-cn-beijing.aliyuncs.com',
        'cos.ap-shanghai.myqcloud.com', 'cos.ap-shanghai.tencentcos.cn', 'cn-beijing.maas.qianwenaiapi.com',
        'bcc.bj.baidubce.com', 'console.huaweicloud.com', 'obs.cn-east-3.myhuaweicloud.com',
        'www.mihoyo.com', 'www.yuanshen.com', 'www.wps.cn', 'www.douyin.com', 'www.ctrip.com',
    ]),
    ('国外流量', '国外流量', [
        'www.wikipedia.org', 'www.cloudflare.com', 'www.ieee.org', 'www.nature.com', 'pool.ntp.org',
        'www.aliexpress.com', 'www.trip.com', 'www.alibabacloud.com', 'ecs.eu-central-1.aliyuncs.com',
        'oss-ap-southeast-1.aliyuncs.com', 'oss-us-west-1.aliyuncs.com', 'cos.ap-singapore.myqcloud.com',
        'cos.eu-frankfurt.tencentcos.cn', 'today.ai',
        'bcc.hkg.baidubce.com', 'console-intl.huaweicloud.com', 'obs.ap-southeast-3.myhuaweicloud.com',
        'www.hoyoverse.com', 'genshinimpact.com', 'honkaistarrail.com', 'zenlesszonezero.com',
        'www.wps.com', 'cdn.ibytedtos.com', 'wetv.qq.com', 'global.market.xiaomi.com',
    ]),
    ('全球手动', '全球手动', ['api.ipify.org']),
    ('国产 AI 国际版', '国产 AI 国际版', [
        'ap-southeast-1.maas.qianwenaiapi.com', 'us-east-1.maas.qianwenaiapi.com', 'api.moonshot.ai',
    ]),
    ('ChatGPT', 'ChatGPT', ['api.openai.com']),
    ('Claude', 'Claude', ['claude.ai']),
    ('Gemini / NotebookLM', 'Gemini / NotebookLM', ['gemini.google.com']),
    ('Google', '国外流量', ['www.google.com', 'scholar.google.cn']),
    ('广告拦截', '国外流量', ['doubleclick.net', 'pagead2.googlesyndication.com']),
    ('广告拦截', 'DIRECT', ['pangolin.snssdk.com', 'w.cnzz.com', 'qzs.gdtimg.com']),
    ('DIRECT', 'DIRECT', ['gdtimg.com', 'i.snssdk.com']),
    ('国外流量', '国外流量', ['htrace.wetvinfo.com']),
    ('YouTube', '国外流量', ['www.youtube.com']),
    ('GitHub', '国外流量', ['github.com']),
    ('Apple', '国外流量', ['appleid.apple.com']),
    ('Microsoft', '国外流量', ['www.microsoft.com', 'login.microsoftonline.com']),
    ('游戏平台', '国外流量', ['store.steampowered.com']),
    ('流媒体', '国外流量', ['www.netflix.com']),
    # IANA's example.org currently has no classification. The .example TLD matches private.list.
    ('漏网之鱼', '国外流量', ['example.org']),
]


def https_rules(client, domains):
    # A domain-only connection has no IP to match. A resolving IP rule would invalidate this model.
    for rule in client['rules']:
        kind, value, *args = rule.split(',')
        if kind == 'MATCH':
            yield rule, None, value
        elif kind == 'RULE-SET':
            if value in domains:
                yield rule, domains[value], args[0]
            elif client['mrs'][value][1] != 'ipcidr' or args[1:] != ['no-resolve']:
                raise ValueError(f'Cannot model {rule} for an unresolved host')
        elif kind in ('DOMAIN', 'DOMAIN-SUFFIX'):
            pattern = '+.' + value if kind == 'DOMAIN-SUFFIX' else value
            yield rule, parse_domains(rule, [pattern]), args[0]
        else:
            raise ValueError(f'Unexpected HTTPS rule: {rule}')


def dns_rules(client, domains):
    for key, servers in client['policy']:
        if key.lower().startswith('rule-set:'):
            for name in key[9:].split(','):
                yield key, domains[name], servers
        else:
            yield key, parse_domains(key, [key]), servers
    yield 'nameserver', None, client['nameserver']


def first_match(host, rules):
    for source, patterns, target in rules:
        if patterns is None or matches(host, patterns):
            return source, target
    raise ValueError(f'No fallback for {host}')


def expected_servers(outlet):
    if outlet == 'system':
        return ['system']
    hosts = ('dns.alidns.com', 'doh.pub') if outlet == 'DIRECT' else ('1.1.1.1', '8.8.8.8')
    return [f'https://{host}/dns-query#{outlet}' for host in hosts]


def check_routes(client, geosites):
    domains = geosites | {name: parse_domains(name, lines) for name, lines in client['local'].items()}
    routes = list(https_rules(client, domains))
    policies = list(dns_rules(client, domains))
    failures = []
    for expected, outlet, hosts in CASES:
        for host in hosts:
            rule, target = first_match(host, routes)
            key, servers = first_match(host, policies)
            if target != expected or servers != expected_servers(outlet):
                failures.append(f"{client['script']} {host}: expected {expected} and DNS {outlet}, "
                                f"got {rule} and {key} -> {servers}")
    print(f"{client['script']}: checked {sum(len(hosts) for _, _, hosts in CASES)} domain routes and DNS policies")
    return failures


def main():
    if not os.environ.get('CI'):
        raise SystemExit('Only run as a dedicated upstream CI check')
    clients = json.loads(subprocess.check_output(['node', '-e', MANIFEST], cwd=ROOT, timeout=30))
    desktop, mobile = clients
    manifest = desktop['mrs']
    if manifest != mobile['mrs'] or len(manifest) != 39 or len({v[0] for v in manifest.values()}) != 39:
        raise SystemExit('Expected the same 39 distinct MRS resources on both clients')
    directory = Path(tempfile.mkdtemp(prefix='mihomo-ci-upstream-', dir=os.environ['RUNNER_TEMP']))
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = pool.map(lambda item: check(item, directory), manifest.items())
        failures = [f'{name}: {error}' for name, error in results if error]
    if not failures:
        # Exercise these exact CDN bytes independently of the text revision below.
        (directory / 'audit.json').write_text(json.dumps({'clients': clients, 'cases': CASES}), encoding='utf-8')
        binary = Path(os.environ['RUNNER_TEMP']) / 'mihomo' / 'mihomo'
        core = subprocess.run(['node', 'tests/mihomo-ci.js', binary, os.environ['MIHOMO_VERSION'],
                               '--upstream', directory], cwd=ROOT)
        if core.returncode:
            failures.append('Mihomo CDN MRS route audit failed')
    # A CDN failure must still fail the run, but the independent text audit can continue.
    for failure in failures:
        print(f'::error::{failure}', flush=True)
    ref = 'https://api.github.com/repos/MetaCubeX/meta-rules-dat/git/ref/heads/meta'
    current = json.loads(fetch_text(ref, 64 * 1024))['object']['sha']
    if not re.fullmatch('[0-9a-f]{40}', current):
        raise ValueError('unexpected upstream revision')
    domains = load_geosites(current, manifest)
    report_overlap(current, domains, manifest, desktop['local'])
    for client in clients:
        failures.extend(check_routes(client, domains))
    if failures:
        raise SystemExit('\n'.join(failures))


if __name__ == '__main__':
    main()
