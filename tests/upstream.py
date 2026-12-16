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


if __name__ == '__main__':
    main()
