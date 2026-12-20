"""Read account limits without starting a model turn. Never return raw responses."""
import http.client
import json
import os
from pathlib import Path
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def window(remaining, reset):
    if type(remaining) not in (float, int) or not 0 <= remaining <= 100:
        return None
    if isinstance(reset, str) and reset:
        reset = datetime.fromisoformat(reset.replace("Z", "+00:00")).timestamp()
    return {"left": round(remaining, 1), "reset": reset or None}


def used(value, reset):
    return window(100 - value, reset) if type(value) in (int, float) else None


def parse_codex(result):
    data = (result.get("rateLimitsByLimitId") or {}).get("codex") or result["rateLimits"]
    group = {}
    for key in ("primary", "secondary"):
        item = data.get(key) or {}
        period = {300: "5h", 10080: "weekly"}.get(item.get("windowDurationMins"))
        if period:
            group[period] = used(item.get("usedPercent"), item.get("resetsAt"))
    return [group]


def parse_claude(data):
    group = {}
    for key, period in (("five_hour", "5h"), ("seven_day", "weekly")):
        item = data.get(key) or {}
        group[period] = used(item.get("utilization"), item.get("resets_at"))
    for item in data.get("limits") or []:
        period = {"weekly_all": "weekly", "five_hour": "5h"}.get(item.get("kind"))
        if period and not group.get(period):
            group[period] = used(item.get("percent"), item.get("resets_at"))
    return [group]


def parse_agy(data):
    groups = []
    for item in data["command"]["data"]["groups"]:
        group = {"name": item["name"]}
        for bucket in item["buckets"]:
            period = bucket.get("window")
            fraction = bucket.get("remaining_fraction")
            if period in ("5h", "weekly") and type(fraction) in (float, int):
                group[period] = window(100 * fraction, bucket.get("reset_time"))
        groups.append(group)
    return groups


def executable(name):
    # Do not search the download/current directory for a companion executable.
    for directory in os.get_exec_path():
        path = Path(directory) / (name + ".exe")
        if path.is_absolute() and path.is_file():
            return path
    if name == "codex":
        npm = Path(os.environ["APPDATA"]) / "npm/node_modules/@openai/codex"
        for path in npm.glob("node_modules/@openai/codex-win32-*/vendor/*/bin/codex.exe"):
            return path
    raise FileNotFoundError(name)


def codex():
    with subprocess.Popen([executable("codex"), "app-server"], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          cwd=Path.home(), creationflags=FLAGS) as proc:
        timer = threading.Timer(15, proc.kill)
        timer.start()
        try:
            def request(message):
                proc.stdin.write(json.dumps(message).encode() + b"\n")
                proc.stdin.flush()
                if "id" not in message:
                    return
                for line in proc.stdout:
                    response = json.loads(line)
                    if response.get("id") == message["id"]:
                        return response["result"]
                raise OSError()

            request(dict(id=1, method="initialize", params=dict(
                clientInfo=dict(name="t3viewer", version="0.2"))))
            request(dict(method="initialized"))
            return parse_codex(request(dict(id=2, method="account/rateLimits/read", params=None)))
        finally:
            timer.cancel()
            proc.kill()


def claude():
    home = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    auth = json.loads((home / ".credentials.json").read_text("utf8"))["claudeAiOauth"]
    conn = http.client.HTTPSConnection("api.anthropic.com", timeout=12)
    try:
        conn.request("GET", "/api/oauth/usage", headers={
            "Authorization": "Bearer " + auth["accessToken"],
            "anthropic-beta": "oauth-2025-04-20", "User-Agent": "T3CodeViewer/0.2"})
        response = conn.getresponse()
        if response.status != 200:
            raise OSError()
        return parse_claude(json.load(response))
    finally:
        conn.close()


def antigravity():
    result = subprocess.run([executable("agy"), "usage", "--json"], timeout=20,
                            capture_output=True, check=True, cwd=Path.home(), creationflags=FLAGS)
    return parse_agy(json.loads(result.stdout))


def read_provider(fn):
    try:
        return {"groups": fn(), "checked": int(time.time())}
    except FileNotFoundError:
        return {"error": "CLI またはログイン情報なし"}
    except Exception:
        # CLI errors can include sensitive account details.
        return {"error": "取得失敗・ログイン状態を確認"}


_lock = threading.Lock()
_cache = {}
_next = 0


def limits():
    global _next, _cache
    with _lock:
        if time.monotonic() >= _next:
            sources = {"codex": codex, "claudeAgent": claude, "antigravity": antigravity}
            with ThreadPoolExecutor(max_workers=3) as pool:
                _cache = dict(zip(sources, pool.map(read_provider, sources.values())))
            _next = time.monotonic() + 120
        return _cache
