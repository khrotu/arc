#!/usr/bin/env python3
from __future__ import annotations

import asyncio
import json
import os
import secrets
import shutil
import sys
import tarfile
import tempfile
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
PLAYGROUND_ROOT = HERE.parent


def _collect_secret_env(args: list[str]) -> dict[str, str]:
    keys = {
        "ARC_API_KEY",
        "OPENCODE_API_KEY",
        "OPENCODE_GO_API_KEY",
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "META_MODEL_API_KEY",
        "OPENROUTER_API_KEY",
        "KILO_API_KEY",
        "HF_TOKEN",
    }
    provider = None
    for i, arg in enumerate(args):
        if arg == "--provider" and i + 1 < len(args):
            provider = args[i + 1]
        elif arg.startswith("--provider="):
            provider = arg.split("=", 1)[1]
    if provider:
        normalized = "".join(ch if ch.isalnum() else "_" for ch in provider).strip("_").upper()
        keys.add(f"{normalized}_API_KEY")
    env: dict[str, str] = {}
    for key in sorted(keys):
        value = os.environ.get(key)
        if value:
            env[key] = value
    return env


def _download_volume_file(volume: modal.Volume, remote_path: str) -> bytes:
    stream = volume.read_file(remote_path)
    if hasattr(stream, "__aiter__"):
        async def _read_async() -> bytes:
            chunks: list[bytes] = []
            async for chunk in stream:
                chunks.append(chunk)
            return b"".join(chunks)

        return asyncio.run(_read_async())
    return b"".join(stream)


def _extract_artifacts(payload: bytes) -> None:
    with tempfile.TemporaryDirectory(prefix="arc-modal-artifacts-") as tmp:
        tar_path = Path(tmp) / "artifacts.tar.gz"
        tar_path.write_bytes(payload)
        extract_dir = Path(tmp) / "extract"
        extract_dir.mkdir()
        with tarfile.open(tar_path, "r:gz") as archive:
            archive.extractall(extract_dir, filter="data")
        for name in ("results", "submissions"):
            source = extract_dir / name
            target = PLAYGROUND_ROOT / name
            if not source.exists():
                continue
            if target.exists():
                shutil.rmtree(target)
            shutil.copytree(source, target)


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, OSError):
            pass
    args = sys.argv[1:]
    run_id = f"{int(time.time())}-{secrets.token_hex(4)}"
    sys.stderr.write(f"Modal run: {run_id}\n")
    sys.stderr.flush()
    secret_env = _collect_secret_env(args)
    import modal_environment as environment

    payload = None
    download_error = None
    with environment.app.run(detach=True):
        function = environment.run_benchmark_remote
        if secret_env:
            function = function.with_options(secrets=[modal.Secret.from_dict(secret_env)])
        result = function.remote(json.dumps(args), run_id)
        artifact_path = result.get("artifact_path")
        if artifact_path:
            try:
                payload = _download_volume_file(environment.results_volume, artifact_path)
            except Exception as error:
                download_error = error
    stdout = result.get("stdout") or ""
    stderr = result.get("stderr") or ""
    if stdout:
        sys.stdout.write(stdout)
        sys.stdout.flush()
    if stderr:
        sys.stderr.write(stderr)
        sys.stderr.flush()
    if download_error is not None:
        sys.stderr.write(f"Warning: failed to download Modal artifacts: {download_error}\n")
    if payload is not None:
        try:
            _extract_artifacts(payload)
        except Exception as error:
            sys.stderr.write(f"Warning: failed to extract Modal artifacts: {error}\n")
    return int(result.get("returncode") or 0)


if __name__ == "__main__":
    raise SystemExit(main())
