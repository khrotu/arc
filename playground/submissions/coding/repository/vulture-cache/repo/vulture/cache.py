import hashlib
import importlib
import importlib.metadata
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

__version__ = "1"
__all__ = [
    "__version__",
    "clear_cache",
    "get_cache_path",
    "get_runtime_signature",
    "load_cache",
    "normalize_path",
    "save_cache",
]


def normalize_path(path):
    """Normalize a file path for use as a cache key."""
    try:
        resolved = Path(path).resolve()
    except Exception:
        resolved = Path(path).absolute()
    result = str(resolved)
    if os.name == "nt" or str(getattr(sys, "platform", "")).startswith("win"):
        result = result.lower()
    return result


def get_cache_path(cache_dir):
    """Return the path to the main cache file inside *cache_dir*."""
    return Path(cache_dir) / "cache.json"


def _metadata_path(cache_path, suffix):
    return cache_path.parent / (cache_path.name + suffix)


def _vulture_version():
    try:
        return importlib.metadata.version("vulture")
    except Exception:
        try:
            from vulture.version import __version__ as _v

            return _v
        except Exception:
            return "unknown"


def get_runtime_signature():
    """Return the current runtime signature used for invalidation."""
    version = _vulture_version()
    return {
        "cache_version": __version__,
        "__version__": __version__,
        "version": __version__,
        "python_version": sys.version,
        "sys_version": sys.version,
        "vulture_version": version,
        "package_version": version,
    }


def _corruption_warning():
    print(
        "Warning: cache is corrupted or unreadable; performing a full scan.",
        file=sys.stderr,
    )


def load_cache(cache_dir):
    """Load the cache from *cache_dir*.

    Returns the cache dict, or an empty dict if there is no cache or
    the cache is corrupted/unreadable (after printing a warning in
    the latter case).
    """
    cache_path = get_cache_path(cache_dir)
    if not cache_path.is_file():
        return {}
    try:
        data_bytes = cache_path.read_bytes()
        meta_path = _metadata_path(cache_path, ".meta")
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if not isinstance(meta, dict):
            raise ValueError("invalid cache metadata")
        expected = meta.get("sha256")
        if not expected:
            raise ValueError("missing cache checksum")
        actual = hashlib.sha256(data_bytes).hexdigest()
        if actual != expected:
            raise ValueError("cache checksum mismatch")
        data = json.loads(data_bytes.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("invalid cache structure")
        if not isinstance(data.get("modules"), dict):
            raise ValueError("invalid cache structure")
    except Exception:
        _corruption_warning()
        return {}
    return data


def _atomic_write(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(path.parent), prefix=path.name + ".tmp.", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(payload)
            f.flush()
            try:
                os.fsync(f.fileno())
            except Exception:
                pass
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except Exception:
            pass
        raise


def save_cache(cache_dir, data):
    """Atomically save *data* as the cache in *cache_dir*.

    Also writes ``cache.json.bak`` (a copy of the cache) and
    ``cache.json.meta`` (containing the SHA-256 checksum).
    """
    cache_path = get_cache_path(cache_dir)
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    payload = (json.dumps(data, sort_keys=True, indent=2) + "\n").encode("utf-8")
    _atomic_write(cache_path, payload)
    _atomic_write(_metadata_path(cache_path, ".bak"), payload)
    meta = json.dumps(
        {"sha256": hashlib.sha256(payload).hexdigest()}, sort_keys=True
    ).encode("utf-8")
    _atomic_write(_metadata_path(cache_path, ".meta"), meta)
    return cache_path


def clear_cache(cache_dir):
    """Remove all contents of the cache directory."""
    path = Path(cache_dir)
    if not path.is_dir():
        return
    for child in list(path.iterdir()):
        try:
            if child.is_dir() and not child.is_symlink():
                shutil.rmtree(child)
            else:
                child.unlink()
        except FileNotFoundError:
            continue


def build_cache_data(modules, cache_settings=None):
    signature = get_runtime_signature()
    return {
        "modules": modules,
        "version": __version__,
        "cache_version": __version__,
        "python_version": sys.version,
        "vulture_version": signature["vulture_version"],
        "signature": signature,
        "runtime_signature": dict(signature),
        "cache_settings": cache_settings if cache_settings is not None else {},
        "settings": cache_settings if cache_settings is not None else {},
    }
