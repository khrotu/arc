#!/usr/bin/env python3
from __future__ import annotations

import http.server
import importlib.util
import json
import sys
import threading
from pathlib import Path

TASK_DIR = Path(__file__).resolve().parents[1]
INPUTS = TASK_DIR / "inputs"
TASKS_PATH = INPUTS / "tasks.json"
HTML_DIR = TASK_DIR / "verifier_data" / "miniwob" / "html"


def fail(reason):
    print(json.dumps({"error": reason}))
    sys.exit(0)


def load_tasks():
    return json.loads(TASKS_PATH.read_text(encoding="utf-8"))["tasks"]


def start_server():
    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(HTML_DIR), **kwargs)

        def log_message(self, fmt, *args):
            pass
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv, srv.server_address[1]


def main():
    if len(sys.argv) < 3:
        fail("usage: verify_browser.py <submissionDir> <workspaceRoot>")
    submission = Path(sys.argv[1]).resolve()
    solution_path = submission / "solutions.py"
    tasks = load_tasks()
    results = []
    if not solution_path.is_file():
        for task in tasks:
            results.append({"slug": task["slug"], "passed": False, "detail": "solutions.py missing"})
        print(json.dumps({"results": results, "error": "solutions.py missing"}))
        return
    try:
        spec = importlib.util.spec_from_file_location("browser_solutions", str(solution_path))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
    except Exception as e:
        print(json.dumps({"results": [{"slug": t["slug"], "passed": False, "detail": f"import failed: {type(e).__name__}: {e}"} for t in tasks], "error": f"import failed: {e}"}))
        return
    try:
        from playwright.sync_api import sync_playwright
    except Exception as e:
        print(json.dumps({"results": [{"slug": t["slug"], "passed": False, "detail": f"playwright unavailable: {e}"} for t in tasks], "error": str(e)}))
        return
    srv, port = start_server()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-dev-shm-usage"])
            for task in tasks:
                slug = task["slug"]
                detail = ""
                passed = False
                context = browser.new_context(viewport={"width": 1280, "height": 720})
                page = context.new_page()
                page.set_default_timeout(5000)
                fn = getattr(mod, task["function"], None)
                try:
                    if not callable(fn):
                        raise AttributeError(f"missing function {task['function']}")
                    url = f"http://127.0.0.1:{port}/miniwob/{task['slug']}.html"
                    page.goto(url, wait_until="load", timeout=15000)
                    page.evaluate(
                        "(seed) => { Math.seedrandom(seed); core.EPISODE_MAX_TIME = 600000; core.startEpisodeReal(); }",
                        task["seed"],
                    )
                    page.wait_for_function("() => window.WOB_TASK_READY === true", timeout=10000)
                    fn(page)
                    page.wait_for_timeout(250)
                    info = page.evaluate("() => ({raw: window.WOB_RAW_REWARD_GLOBAL, done: window.WOB_DONE_GLOBAL, reward: window.WOB_REWARD_GLOBAL, reason: window.WOB_REWARD_REASON})")
                    passed = bool(info.get("raw", 0) > 0 and info.get("done") is True)
                    detail = json.dumps(info)
                except Exception as e:
                    detail = f"{type(e).__name__}: {e}"
                finally:
                    try:
                        context.close()
                    except Exception:
                        pass
                results.append({"slug": slug, "passed": passed, "detail": detail})
            browser.close()
    finally:
        srv.shutdown()
    print(json.dumps({"results": results}))


if __name__ == "__main__":
    main()
