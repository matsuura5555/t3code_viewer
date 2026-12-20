import json
import sqlite3
import webbrowser
import sys
from urllib.request import urlopen
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote

HOME = Path.home() / ".t3" / "userdata"
WEB = Path(__file__).parent
PORT = 8731
PREFIX = "orchestration_v2_projection_"


def model_effort(model):
    options = model.get("options") or []
    if isinstance(options, list):
        options = {o.get("id"): o.get("value") for o in options if isinstance(o, dict)}
    if isinstance(options, dict):
        for key in ("reasoningEffort", "effort"):
            value = options.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
    return None


def usage_totals(db):
    totals = {}
    daily = {}
    for tid, provider, day, archived, raw in db.execute(f"""
            SELECT v.thread_id, COALESCE(NULLIF(pt.driver,''), pt.provider, t.default_provider),
                   date(v.completed_at,'localtime'), t.archived_at IS NOT NULL OR p.archived_at IS NOT NULL,
                   v.payload_json
            FROM {PREFIX}provider_turns v
            JOIN {PREFIX}threads t ON t.thread_id=v.thread_id
            JOIN projection_projects p ON p.project_id=t.project_id
            LEFT JOIN {PREFIX}provider_threads pt ON pt.provider_thread_id=v.provider_thread_id
            WHERE v.completed_at IS NOT NULL AND v.status!='running'
              AND t.deleted_at IS NULL AND p.deleted_at IS NULL"""):
        values = json.loads(raw).get("turnTokenUsage") or {}
        incoming, outgoing = values.get("inputTokens"), values.get("outputTokens")
        usage = totals.setdefault(tid, dict(tokens=0, measured=0, missing=0))
        bucket = daily.setdefault((provider, day, archived), dict(
            provider=provider, day=day, archived=bool(archived),
            input=0, output=0, measured=0, missing=0))
        if values.get("usageStatus") == "complete" and all(
                type(value) is int and value >= 0 for value in (incoming, outgoing)):
            usage["tokens"] += incoming + outgoing
            usage["measured"] += 1
            bucket["input"] += incoming
            bucket["output"] += outgoing
            bucket["measured"] += 1
        else:
            usage["missing"] += 1
            bucket["missing"] += 1
    return totals, list(daily.values())


def snapshot(home=HOME):
    env = (home / "environment-id").read_text().strip()
    with closing(sqlite3.connect((home / "statev2.sqlite").as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("BEGIN")
        projects = dict(db.execute("SELECT project_id,title FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL"))
        usage, daily = usage_totals(db)
        requests = {}
        for tid, kind in db.execute(f"""SELECT thread_id,kind FROM {PREFIX}runtime_requests
                WHERE resolved_at IS NULL AND status IN ('pending','open','waiting','requested')"""):
            label = "質問" if kind == "user_input" else "承認" if "approval" in kind else "要確認"
            requests.setdefault(tid, set()).add(label)
        rows = db.execute(f"""
            SELECT t.thread_id,t.project_id,t.title,t.default_provider,t.payload_json,
                   r.status,r.payload_json,t.updated_at
            FROM {PREFIX}threads t
            LEFT JOIN {PREFIX}runs r ON r.run_id = (
                SELECT run_id FROM {PREFIX}runs WHERE thread_id=t.thread_id
                ORDER BY ordinal DESC LIMIT 1)
            WHERE t.deleted_at IS NULL AND t.archived_at IS NULL ORDER BY t.updated_at DESC""")
        nodes = {}
        for tid, pid, title, provider, raw, status, run, updated in rows:
            if pid not in projects:
                continue
            data = json.loads(raw)
            line = data.get("lineage") or {}
            model = (json.loads(run) if run else {}).get("modelSelection") or data.get("modelSelection") or {}
            issues = [dict(key=issue.get("displayKey") or issue["key"], scope=issue.get("scope", ""))
                      for issue in data.get("issues") or [] if issue.get("key")]
            nodes[tid] = dict(issues=issues, usage=usage.get(tid), id=tid, pid=pid, title=title or "無題", provider=provider,
                model=model.get("model"), effort=model_effort(model), parent=line.get("parentThreadId"), root=line.get("rootThreadId"),
                relation=line.get("relationshipToParent"), status=status or "idle",
                updated=updated, alerts=sorted(requests.get(tid, [])),
                url=f"t3code://threads/{quote(env,safe='')}/{quote(tid,safe='')}", children=[])
    return dict(projects=projects, nodes=forest(nodes), daily=daily)


def forest(nodes):
    # Break a malformed cycle once, retaining every session.
    seen = set()
    for node in nodes.values():
        path = set()
        while node["id"] not in seen:
            path.add(node["id"])
            parent = node["parent"]
            if parent in path or parent not in nodes:
                if parent:
                    node["detached"] = True
                    node["parent"] = None
                break
            node = nodes[parent]
        seen.update(path)
    roots = []
    for node in nodes.values():
        if node["parent"]:
            nodes[node["parent"]]["children"].append(node["id"])
        else:
            roots.append(node["id"])
    ordered = []
    stack = [(key, 1, key) for key in reversed(roots)]
    while stack:
        key, depth, top = stack.pop()
        node = nodes[key]
        node.update(depth=depth, top=top, pending=int(bool(node["alerts"]) or node["status"] == "waiting"),
                    errors=int(node["status"] == "failed"))
        ordered.append(node)
        stack.extend((child, depth+1, top) for child in reversed(node["children"]))
    for node in reversed(ordered):
        if node["parent"]:
            parent = nodes[node["parent"]]
            parent["pending"] += node["pending"]
            parent["errors"] += node["errors"]
    return ordered


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get("Host") not in (f"127.0.0.1:{PORT}", f"localhost:{PORT}"):
            return self.send_error(403)
        if self.path == "/data":
            try:
                content = json.dumps(snapshot(), ensure_ascii=False).encode()
            except (OSError, sqlite3.Error, ValueError):
                return self.send_error(503)
            mime = "application/json"
        elif self.path in ("/", "/app.js", "/style.css"):
            mime, name = {"/": ("text/html", "index.html"), "/app.js": ("text/javascript", "app.js"),
                          "/style.css": ("text/css", "style.css")}[self.path]
            content = (WEB / name).read_bytes()
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src data:; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        try:
            with urlopen(f"http://127.0.0.1:{PORT}/", timeout=2) as response:
                same = response.read(65536) == (WEB / "index.html").read_bytes()
        except OSError:
            same = False
        if same and "--no-browser" not in sys.argv:
            webbrowser.open(f"http://127.0.0.1:{PORT}/")
            sys.exit()
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        PORT = server.server_port
    with server:
        url = f"http://127.0.0.1:{PORT}/"
        print(url, flush=True)
        print("Keep this window open. Press Ctrl+C to stop.", flush=True)
        if "--no-browser" not in sys.argv:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
