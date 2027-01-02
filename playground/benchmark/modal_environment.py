from __future__ import annotations

import json
import os
import pathlib
import shutil
import subprocess
import tarfile
import time
from pathlib import Path

import modal

UBUNTU_IMAGE = "ubuntu:24.04"
BENCHMARK_DIR = Path(__file__).resolve().parent
PLAYGROUND_ROOT = BENCHMARK_DIR.parent
ARC_ROOT = PLAYGROUND_ROOT.parent
EXTENSION_ROOT = ARC_ROOT / "packages" / "arc"
RESULTS_VOLUME_NAME = "arc-playground-results"
RESULTS_MOUNT = "/outputs"

def _ignore_playground(path: Path) -> bool:
    candidate = Path(path)
    if any(part == "__pycache__" for part in candidate.parts):
        return True
    if candidate.suffix in {".pyc", ".pyo"}:
        return True
    if candidate.is_absolute():
        try:
            rel = candidate.relative_to(PLAYGROUND_ROOT)
        except ValueError:
            return False
    else:
        rel = candidate
    return bool(rel.parts and rel.parts[0] in {"results", "submissions"})


if modal.is_local():
    if not (EXTENSION_ROOT / "dist" / "extension-core.js").exists():
        raise RuntimeError(
            "Arc extension bundle is missing. Run `pnpm build:ext` from the Arc repository root before using the Modal harness."
        )

    image = (
        modal.Image.from_registry(UBUNTU_IMAGE, add_python="3.12")
        .workdir("/workspace/arc/playground")
        .apt_install(
            "bash",
            "build-essential",
            "ca-certificates",
            "curl",
            "g++",
            "gcc",
            "git",
            "gnupg",
            "latexmk",
            "libgl1",
            "make",
            "poppler-utils",
            "sqlite3",
            "tar",
            "texlive-fonts-recommended",
            "texlive-latex-base",
            "texlive-latex-extra",
            "texlive-latex-recommended",
            "texlive-pictures",
            "unzip",
            "xz-utils",
        )
        .run_commands(
            "curl -fsSL https://deb.nodesource.com/setup_24.x | bash -",
            "apt-get install -y nodejs",
            "curl -fsSL https://go.dev/dl/go1.24.0.linux-amd64.tar.gz | tar -C /usr/local -xz",
            "ln -sf /usr/local/go/bin/go /usr/local/bin/go",
            "ln -sf /usr/local/go/bin/gofmt /usr/local/bin/gofmt",
            "if ! command -v python >/dev/null; then ln -sf \"$(command -v python3)\" /usr/local/bin/python; fi",
            "if ! command -v python3 >/dev/null; then ln -sf \"$(command -v python)\" /usr/local/bin/python3; fi",
            "npm install -g --no-audit --no-fund @opencode/cli@2.7.0 @kilocode/cli@7.11.3",
            "mkdir -p /opt/arc-bench/pi && cd /opt/arc-bench/pi && npm init -y >/dev/null && npm install --no-audit --no-fund --ignore-scripts @earendil-works/pi-coding-agent@1.2.0 && ln -sf /opt/arc-bench/pi/node_modules/.bin/pi /usr/local/bin/pi",
            "python --version && python3 --version && pip --version && node --version && go version && opencode --version && kilo --version && pi --version",
        )
        .env(
            {
                "PYTHONDONTWRITEBYTECODE": "1",
                "PYTHONUNBUFFERED": "1",
                "LANG": "C.UTF-8",
                "LC_ALL": "C.UTF-8",
                "PLAYWRIGHT_BROWSERS_PATH": "/opt/ms-playwright",
            }
        )
        .uv_pip_install(
            "Cython",
            "numpy",
            "scipy",
            "pandas",
            "playwright",
            "email-validator",
            "Babel",
            "scikit-learn",
            "sympy",
            "h5py",
            "openpyxl",
            "xlrd",
            "python-docx",
            "python-pptx",
            "pdfplumber",
            "pypdf",
            "reportlab",
            "rdflib",
            "pyshacl",
            "PyYAML",
            "psutil",
            "rdkit",
            "pytest==8.4.1",
            "pytest-timeout",
            "pytest-cov",
            "pytest-benchmark",
            "hypothesis>=6.135.26",
            "freezegun",
            "pint",
            "six",
            "attrs>=25.4.0",
            "python-dateutil",
            "harbor-rewardkit==0.2.4",
        )
        .run_commands(
            "python -m playwright install --with-deps chromium && chmod -R a+rX /opt/ms-playwright",
        )
        .add_local_dir(str(PLAYGROUND_ROOT), remote_path="/workspace/arc/playground", copy=True, ignore=_ignore_playground)
        .add_local_dir(str(EXTENSION_ROOT / "dist"), remote_path="/workspace/arc/packages/arc/dist", copy=True)
        .add_local_file(str(EXTENSION_ROOT / "package.json"), remote_path="/workspace/arc/packages/arc/package.json", copy=True)
        .add_local_dir(str(EXTENSION_ROOT / "assets"), remote_path="/workspace/arc/packages/arc/assets", copy=True)
        .add_local_dir(str(EXTENSION_ROOT / "resources"), remote_path="/workspace/arc/packages/arc/resources", copy=True)
        .add_local_file(
            str(BENCHMARK_DIR / "harnesses" / "oppi.ts"),
            remote_path="/opt/arc-bench/pi/oppi.ts",
            copy=True,
        )
    )
else:
    image = modal.Image.from_registry(UBUNTU_IMAGE)

app = modal.App("arc-playground-benchmark")
results_volume = modal.Volume.from_name(RESULTS_VOLUME_NAME, create_if_missing=True)


@app.function(
    image=image,
    cpu=4,
    memory=8192,
    timeout=86400,
    volumes={RESULTS_MOUNT: results_volume},
)
def run_benchmark_remote(args_json: str, run_id: str) -> dict:
    args = json.loads(args_json)
    playground = Path("/workspace/arc/playground")
    node = shutil.which("node") or "/usr/bin/node"
    env = os.environ.copy()
    env["ARC_BENCH_REMOTE"] = "1"
    env["ARC_BENCH_AGENT_UID"] = "65534"
    env["ARC_BENCH_AGENT_GID"] = "65534"
    env.setdefault("HOME", "/root")
    subprocess.run(["chmod", "-R", "a+rX", "/opt/arc-bench/pi"], check=False)
    output_dir = pathlib.Path(RESULTS_MOUNT) / run_id
    output_dir.mkdir(parents=True, exist_ok=True)
    stdout_path = output_dir / "stdout.log"
    stderr_path = output_dir / "stderr.log"
    checkpoint_dir = output_dir / "checkpoint"
    with stdout_path.open("w", encoding="utf-8") as stdout_file, stderr_path.open(
        "w", encoding="utf-8"
    ) as stderr_file:
        proc = subprocess.Popen(
            [node, str(playground / "benchmark" / "bench.mjs"), *args],
            cwd=str(playground),
            env=env,
            text=True,
            stdout=stdout_file,
            stderr=stderr_file,
        )
        last_snapshot = time.time()
        while proc.poll() is None:
            time.sleep(5)
            if time.time() - last_snapshot < 30:
                continue
            last_snapshot = time.time()
            try:
                if checkpoint_dir.exists():
                    shutil.rmtree(checkpoint_dir)
                checkpoint_dir.mkdir(parents=True)
                for name in ("results", "submissions"):
                    target = playground / name
                    if target.exists():
                        shutil.copytree(target, checkpoint_dir / name)
                results_volume.commit()
            except Exception as error:
                print(f"checkpoint snapshot failed: {error}", flush=True)
        returncode = proc.wait()
    stdout_text = stdout_path.read_text(encoding="utf-8")
    stderr_text = stderr_path.read_text(encoding="utf-8")
    artifact_path = f"{run_id}/artifacts.tar.gz"
    with tarfile.open(output_dir / "artifacts.tar.gz", "w:gz") as archive:
        for name in ("results", "submissions"):
            target = playground / name
            if target.exists():
                archive.add(target, arcname=name)
    results_volume.commit()
    return {
        "returncode": returncode,
        "stdout": stdout_text,
        "stderr": stderr_text,
        "artifact_path": artifact_path,
    }
