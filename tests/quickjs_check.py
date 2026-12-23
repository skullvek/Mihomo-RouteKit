"""Compare all standalone scripts against Node using a real QuickJS engine."""
import json
from pathlib import Path
import subprocess
import quickjs

ROOT = Path(__file__).resolve().parent.parent
cases = json.loads(subprocess.check_output(["node", "tests/engine-cases.js"], cwd=ROOT))
for case in cases:
    context = quickjs.Context()
    context.set_memory_limit(64 * 1024 * 1024)
    context.set_time_limit(5)
    context.eval("var diagnostics = []; var console = {error: message => diagnostics.push(String(message))};")
    # FlClash also supports hosts without this method.
    if case["script"].startswith("FlClash"):
        context.eval("Object.fromEntries = undefined;")
    context.eval((ROOT / case["script"]).read_text())

    actual = json.loads(context.eval("JSON.stringify(main(" + json.dumps(case["input"]) + "))"))
    assert actual == case["expected"], f'{case["script"]}: {case["label"]} differs from Node'
    diagnostics = json.loads(context.eval("JSON.stringify(diagnostics)"))
    assert diagnostics == case["diagnostics"], f'{case["script"]}: {case["label"]} ordered diagnostics differ from Node'
    actual_policy = actual.get("dns", {}).get("nameserver-policy", {})
    expected_policy = case["expected"].get("dns", {}).get("nameserver-policy", {})
    assert list(actual_policy) == list(expected_policy), f'{case["script"]}: {case["label"]} DNS policy order differs from Node'
print(f"QuickJS: {len(cases)} cases passed (both clients, configuration, DNS policy order and diagnostics)")
