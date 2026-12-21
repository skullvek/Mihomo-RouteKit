"""Scheduled CI only. Check the MRS resources both scripts actually reference."""
from concurrent.futures import ThreadPoolExecutor
from compression import zstd
import io
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import time
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = """
const {SCRIPTS, execute, fixture} = require('./tests/helpers');
const files = SCRIPTS.map(script => {
  const sets = execute(script, fixture('direct-proxies'))['rule-providers'];
  return Object.fromEntries(Object.entries(sets).filter(([, p]) => p.format === 'mrs')
    .map(([name, p]) => [name, [p.url, p.behavior, p['size-limit']]]));
});
process.stdout.write(JSON.stringify(files));
"""
URL = re.compile(r'https://fastly\.jsdelivr\.net/gh/MetaCubeX/meta-rules-dat@meta/geo/(geosite|geoip)/[\w@.!-]+\.mrs')
HEADER = struct.Struct('>4sBqq')


def check(item):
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
            print(f'{name}: {count} rules, {len(data)} bytes', flush=True)
            return name, None
        except (OSError, EOFError, ValueError, struct.error, zstd.ZstdError) as error:
            if attempt == 2:
                return name, str(error)
            time.sleep(2 ** attempt)


# Compare both lists at a single revision, not two independently cached @meta URLs.
# Text classification drift is a review signal; it does not prove installed MRS membership.
REVIEWED = '35c897fd08a7e79cdc5b75a8a7a8057baa52284f'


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


def overlap(revision, manifest):
    def load(name):
        filename = manifest[name][0].rsplit('/', 1)[1].removesuffix('.mrs')
        url = f'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/{revision}/geo/geosite/{filename}.list'
        lines = fetch_text(url, 16 * 1024 * 1024).splitlines()
        exact, suffix = set(), set()
        for line in lines:
            if not line or line.startswith('#'):
                continue
            host = line.removeprefix('+.').lower()
            if not re.fullmatch(r'[a-z0-9_.-]+', host) or host.startswith('.'):
                raise ValueError(f'{name}: unsupported domain pattern, review overlap parser')
            (suffix if line.startswith('+.') else exact).add(host)
        if not exact and not suffix:
            raise ValueError(f'{name}: empty domain list')
        return exact, suffix

    def matches(host, rules):
        exact, suffix = rules
        if host in exact:
            return True
        while host:
            if host in suffix:
                return True
            host = host.partition('.')[2]
        return False

    cn, foreign = load('SKULL_China'), load('SKULL_Foreign')
    candidates = cn[0] | cn[1] | foreign[0] | foreign[1]
    return {host for host in candidates if matches(host, cn) and matches(host, foreign)}


def report_overlap(manifest):
    current = json.loads(fetch_text('https://api.github.com/repos/MetaCubeX/meta-rules-dat/commits/meta', 4 * 1024 * 1024))['sha']
    if not re.fullmatch('[0-9a-f]{40}', current):
        raise ValueError('unexpected upstream revision')
    before = overlap(REVIEWED, manifest)
    after = before if current == REVIEWED else overlap(current, manifest)
    changes = [f'CN / Foreign text overlap at `{current}`: {len(after)} representative names vs {len(before)} at `{REVIEWED}`.']
    for label, names in [('Added', after - before), ('Removed', before - after)]:
        changes.append(f'{label} ({len(names)}): ' + ', '.join(f'`{host}`' for host in sorted(names)[:100]))
    print('\n'.join(changes))
    if after - before:
        print('::warning::New CN/Foreign overlaps. Review higher-priority rules before changing any classification.')
    if os.getenv('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as summary:
            summary.write('\n\n'.join(changes) + '\n')


def main():
    if not os.environ.get('CI'):
        raise SystemExit('Only run as a dedicated upstream CI check')
    desktop, mobile = json.loads(subprocess.check_output(['node', '-e', MANIFEST], cwd=ROOT, timeout=30))
    if desktop != mobile or len(desktop) != 38 or len({v[0] for v in desktop.values()}) != 38:
        raise SystemExit('Expected the same 38 distinct MRS resources on both clients')
    with ThreadPoolExecutor(max_workers=4) as pool:
        failures = [f'{name}: {error}' for name, error in pool.map(check, desktop.items()) if error]
    if failures:
        raise SystemExit('\n'.join(failures))
    report_overlap(desktop)


if __name__ == '__main__':
    main()
