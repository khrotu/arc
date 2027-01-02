#!/usr/bin/env python3
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
CASES = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))["cases"]


def main():
    if len(sys.argv) < 3:
        print(json.dumps({"results": [], "error": "usage: verify_loca.py <submissionDir> <workspaceRoot>"}))
        return
    submission = Path(sys.argv[1]).resolve()
    results = []
    for c in CASES:
        slug = c["slug"]
        vdir = HERE / "cases" / slug
        agent_ws = submission / slug / "workspace"
        gt_ws = vdir / "groundtruth_workspace"
        if not agent_ws.is_dir():
            results.append({"slug": slug, "passed": False, "detail": "workspace directory missing"})
            continue
        try:
            sys.path.insert(0, str(vdir))
            spec = importlib.util.spec_from_file_location(f"loca_check_{slug.replace('-', '_')}", str(vdir / "check_local.py"))
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                ok, err = mod.check_local(str(agent_ws), str(gt_ws))
            results.append({"slug": slug, "passed": bool(ok), "detail": str(err or "all checks passed")})
        except Exception as e:
            results.append({"slug": slug, "passed": False, "detail": f"verifier error: {type(e).__name__}: {e}"})
        finally:
            try:
                sys.path.remove(str(vdir))
            except ValueError:
                pass
    print(json.dumps({"results": results}))


if __name__ == "__main__":
    main()
