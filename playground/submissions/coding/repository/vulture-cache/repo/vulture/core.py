import ast
import contextlib
import hashlib
import io
import json
import os
import pkgutil
import re
import string
import sys
from fnmatch import fnmatch, fnmatchcase
from functools import partial
from pathlib import Path

from vulture import lines, noqa, utils
from vulture.config import InputError, make_config
from vulture.reachability import Reachability
from vulture.utils import ExitCode

DEFAULT_CONFIDENCE = 60

IGNORED_VARIABLE_NAMES = {"object", "self"}
PYTEST_FUNCTION_NAMES = {
    "setup_module",
    "teardown_module",
    "setup_function",
    "teardown_function",
}
PYTEST_METHOD_NAMES = {
    "setup_class",
    "teardown_class",
    "setup_method",
    "teardown_method",
}

ERROR_CODES = {
    "attribute": "V101",
    "class": "V102",
    "function": "V103",
    "import": "V104",
    "method": "V105",
    "property": "V106",
    "variable": "V107",
    "unreachable_code": "V201",
}


def _get_unused_items(defined_items, used_names):
    unused_items = [
        item for item in set(defined_items) if item.name not in used_names
    ]
    unused_items.sort(key=lambda item: item.name.lower())
    return unused_items


def _is_special_name(name):
    return name.startswith("__") and name.endswith("__")


def _match(name, patterns, case=True):
    func = fnmatchcase if case else fnmatch
    return any(func(name, pattern) for pattern in patterns)


def _is_test_file(filename):
    return _match(
        filename.resolve(),
        ["*/test/*", "*/tests/*", "*/test*.py", "*[-_]test.py"],
        case=False,
    )


def _assigns_special_variable__all__(node):
    assert isinstance(node, ast.Assign)
    return isinstance(node.value, (ast.List, ast.Tuple)) and any(
        target.id == "__all__"
        for target in node.targets
        if isinstance(target, ast.Name)
    )


def _ignore_class(filename, class_name):
    return _is_test_file(filename) and "Test" in class_name


def _ignore_import(filename, import_name):
    """
    Ignore star-imported names since we can't detect whether they are used.
    Ignore imports from __init__.py files since they're commonly used to
    collect objects from a package.
    """
    return filename.name == "__init__.py" or import_name == "*"


def _ignore_function(filename, function_name):
    return (
        function_name in PYTEST_FUNCTION_NAMES
        or function_name.startswith("test_")
    ) and _is_test_file(filename)


def _ignore_method(filename, method_name):
    return _is_special_name(method_name) or (
        (method_name in PYTEST_METHOD_NAMES or method_name.startswith("test_"))
        and _is_test_file(filename)
    )


def _ignore_variable(filename, varname):
    """
    Ignore _ (Python idiom), _x (pylint convention) and
    __x__ (special variable or method), but not __x.
    """
    return (
        varname in IGNORED_VARIABLE_NAMES
        or (varname.startswith("_") and not varname.startswith("__"))
        or _is_special_name(varname)
    )


class Item:
    """
    Hold the name, type and location of defined code.
    """

    __slots__ = (
        "confidence",
        "filename",
        "first_lineno",
        "last_lineno",
        "message",
        "name",
        "typ",
    )

    def __init__(
        self,
        name,
        typ,
        filename,
        first_lineno,
        last_lineno,
        message="",
        confidence=DEFAULT_CONFIDENCE,
    ):
        self.name: str = name
        self.typ: str = typ
        self.filename: Path = filename
        self.first_lineno: int = first_lineno
        self.last_lineno: int = last_lineno
        self.message: str = message or f"unused {typ} '{name}'"
        self.confidence: int = confidence

    @property
    def size(self):
        assert self.last_lineno >= self.first_lineno
        return self.last_lineno - self.first_lineno + 1

    def get_report(self, add_size=False):
        if add_size:
            line_format = "line" if self.size == 1 else "lines"
            size_report = f", {self.size:d} {line_format}"
        else:
            size_report = ""
        return (
            f"{utils.format_path(self.filename)}:{self.first_lineno:d}: "
            f"{self.message} ({self.confidence}% confidence{size_report})"
        )

    def get_whitelist_string(self):
        filename = utils.format_path(self.filename)
        if self.typ == "unreachable_code":
            return f"# {self.message} ({filename}:{self.first_lineno})"
        prefix = ""
        if self.typ in ["attribute", "method", "property"]:
            prefix = "_."
        return (
            f"{prefix}{self.name}  # unused {self.typ} "
            f"({filename}:{self.first_lineno:d})"
        )

    def _tuple(self):
        return self.filename, self.first_lineno, self.name

    def __repr__(self):
        return repr(self.name)

    def __eq__(self, other):
        return self._tuple() == other._tuple()

    def __hash__(self):
        return hash(self._tuple())


class Vulture(ast.NodeVisitor):
    """Find dead code."""

    def __init__(
        self,
        verbose=False,
        ignore_names=None,
        ignore_decorators=None,
        cache_dir=None,
        cache_settings=None,
    ):
        self.verbose = verbose

        def get_list(typ):
            return utils.LoggingList(typ, self.verbose)

        self.defined_attrs = get_list("attribute")
        self.defined_classes = get_list("class")
        self.defined_funcs = get_list("function")
        self.defined_imports = get_list("import")
        self.defined_methods = get_list("method")
        self.defined_props = get_list("property")
        self.defined_vars = get_list("variable")
        self.unreachable_code = get_list("unreachable_code")

        self.used_names = utils.LoggingSet("name", self.verbose)

        if isinstance(cache_settings, dict):
            if ignore_names is None and "ignore_names" in cache_settings:
                ignore_names = cache_settings["ignore_names"]
            if (
                ignore_decorators is None
                and "ignore_decorators" in cache_settings
            ):
                ignore_decorators = cache_settings["ignore_decorators"]
        self.ignore_names = ignore_names or []
        self.ignore_decorators = ignore_decorators or []

        if cache_dir is True:
            cache_dir = ".vulture-cache"
        self.cache_dir = Path(cache_dir) if cache_dir else None
        if cache_settings is None:
            self.cache_settings = {}
        else:
            try:
                self.cache_settings = json.loads(
                    json.dumps(cache_settings, sort_keys=True)
                )
            except Exception:
                self.cache_settings = dict(cache_settings)
        self._cache_stats = {"scanned": set(), "reused": set()}

        self.filename = Path()
        self.code = []
        self.exit_code = ExitCode.NoDeadCode
        self.noqa_lines = {}

        report = partial(
            self._define,
            collection=self.unreachable_code,
            confidence=100,
        )
        self.reachability = Reachability(report=report)

    def _effective_cache_settings(self):
        settings = dict(self.cache_settings or {})
        settings.setdefault("ignore_names", list(self.ignore_names or []))
        settings.setdefault(
            "ignore_decorators", list(self.ignore_decorators or [])
        )
        try:
            return json.loads(json.dumps(settings, sort_keys=True))
        except Exception:
            return settings

    _DEFINED_ATTRS = (
        "defined_attrs",
        "defined_classes",
        "defined_funcs",
        "defined_imports",
        "defined_methods",
        "defined_props",
        "defined_vars",
    )

    def _scan_file_isolated(self, code, filename):
        """Scan one file, capturing its defined items and used names.

        The captured items are also merged into the global collections,
        preserving the original scanning behaviour.
        """
        saved_defined = {
            attr: getattr(self, attr) for attr in self._DEFINED_ATTRS
        }
        saved_used = self.used_names
        saved_unreachable_len = len(self.unreachable_code)
        fresh_defined = {
            attr: utils.LoggingList(saved_defined[attr].typ, self.verbose)
            for attr in self._DEFINED_ATTRS
        }
        for attr, lst in fresh_defined.items():
            setattr(self, attr, lst)
        self.used_names = utils.LoggingSet("name", self.verbose)
        exit_before = self.exit_code
        err_buf = io.StringIO()
        try:
            with contextlib.redirect_stderr(err_buf):
                self.scan(code, filename=filename)
        finally:
            fresh_used = set(self.used_names)
            fresh_map = {
                attr: list(lst) for attr, lst in fresh_defined.items()
            }
            # unreachable_code is reported via a callback bound to the
            # original list, so capture its delta from that list.
            fresh_map["unreachable_code"] = list(
                self.unreachable_code[saved_unreachable_len:]
            )
            for attr, lst in fresh_defined.items():
                saved_defined[attr].extend(lst)
                setattr(self, attr, saved_defined[attr])
            self.used_names = saved_used
            self.used_names.update(fresh_used)
        captured_err = err_buf.getvalue()
        if captured_err:
            print(captured_err, file=sys.stderr, end="")
        has_error = bool(captured_err) or self.exit_code != exit_before
        return fresh_map, fresh_used, captured_err, has_error

    @staticmethod
    def _extract_imports(code):
        try:
            tree = ast.parse(code)
        except Exception:
            return []
        names = []
        seen = set()

        def add(name):
            if name and name not in seen:
                seen.add(name)
                names.append(name)

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    add(alias.name)
            elif isinstance(node, ast.ImportFrom):
                if node.level:
                    # Relative import: record the module and the
                    # imported names as candidates.
                    if node.module:
                        add(node.module)
                    for alias in node.names:
                        add(alias.name)
                elif node.module and node.module != "__future__":
                    add(node.module)
        return names

    def scan(self, code, filename=""):
        filename = Path(filename)
        self.code = code.splitlines()
        self.noqa_lines = noqa.parse_noqa(self.code)
        self.filename = filename

        def handle_syntax_error(e):
            text = f' at "{e.text.strip()}"' if e.text else ""
            self._log(
                f"{utils.format_path(filename)}:{e.lineno}: {e.msg}{text}",
                file=sys.stderr,
                force=True,
            )
            self.exit_code = ExitCode.InvalidInput

        try:
            node = ast.parse(
                code, filename=str(self.filename), type_comments=True
            )
        except SyntaxError as err:
            handle_syntax_error(err)
        except ValueError as err:
            # ValueError is raised if source contains null bytes.
            self._log(
                f'{utils.format_path(filename)}: invalid source code "{err}"',
                file=sys.stderr,
                force=True,
            )
            self.exit_code = ExitCode.InvalidInput
        else:
            # When parsing type comments, visiting can throw SyntaxError.
            try:
                self.visit(node)
            except SyntaxError as err:
                handle_syntax_error(err)

        # Reset the reachability internals for every module to reduce memory
        # usage.
        self.reachability.reset()

    def scavenge(self, paths, exclude=None):
        def prepare_pattern(pattern):
            if not any(char in pattern for char in "*?["):
                pattern = f"*{pattern}*"
            return pattern

        exclude = [prepare_pattern(pattern) for pattern in (exclude or [])]

        def exclude_path(path):
            return _match(path, exclude, case=False)

        paths = [Path(path) for path in paths]
        self._cache_stats = {"scanned": set(), "reused": set()}
        modules = []
        for module in utils.get_modules(paths):
            if exclude_path(module):
                self._log("Excluded:", module)
                continue
            modules.append(module)

        if self.cache_dir is None:
            for module in modules:
                self._log("Scanning:", module)
                try:
                    module_string = utils.read_file(module)
                except utils.VultureInputException as err:
                    self._log(
                        f"Error: Could not read file {module} - {err}\n"
                        f"Try to change the encoding to UTF-8.",
                        file=sys.stderr,
                        force=True,
                    )
                    self.exit_code = ExitCode.InvalidInput
                else:
                    self.scan(module_string, filename=module)
                    from vulture import cache as _cache

                    self._cache_stats["scanned"].add(
                        _cache.normalize_path(module)
                    )
            self._scan_whitelists(exclude_path)
            return

        self._scavenge_with_cache(modules, exclude_path)

    def _scan_whitelists(self, exclude_path, whitelist_cache=None):
        unique_imports = {item.name for item in self.defined_imports}
        for import_name in unique_imports:
            path = Path("whitelists") / (import_name + "_whitelist.py")
            if exclude_path(path):
                self._log("Excluded whitelist:", path)
            else:
                try:
                    if whitelist_cache is not None and import_name in whitelist_cache:
                        module_data = whitelist_cache[import_name]
                    else:
                        module_data = pkgutil.get_data("vulture", str(path))
                    self._log("Included whitelist:", path)
                except OSError:
                    # Most imported modules don't have a whitelist.
                    continue
                if module_data is None:
                    continue
                module_string = module_data.decode("utf-8")
                if self.cache_dir is None:
                    self.scan(module_string, filename=path)
                else:
                    self._scan_file_isolated(module_string, filename=path)

    def _get_whitelist_data(self, import_name, whitelist_cache, exclude_path):
        if import_name in whitelist_cache:
            return whitelist_cache[import_name]
        path = Path("whitelists") / (import_name + "_whitelist.py")
        if exclude_path(path):
            whitelist_cache[import_name] = None
            return None
        try:
            data = pkgutil.get_data("vulture", str(path))
        except Exception:
            data = None
        whitelist_cache[import_name] = data
        return data

    def _whitelist_hashes_for(self, import_names, whitelist_cache, exclude_path):
        result = {}
        for name in import_names:
            data = self._get_whitelist_data(
                name, whitelist_cache, exclude_path
            )
            result[name] = (
                hashlib.sha256(data).hexdigest() if data is not None else None
            )
        return result

    @staticmethod
    def _serialize_item(item):
        return {
            "name": item.name,
            "typ": item.typ,
            "type": item.typ,
            "filename": str(item.filename),
            "first_lineno": item.first_lineno,
            "lineno": item.first_lineno,
            "last_lineno": item.last_lineno,
            "message": item.message,
            "confidence": item.confidence,
        }

    def _apply_cached_entry(self, entry):
        defined = entry.get("defined") or {}
        typ_to_attr = {
            "attribute": "defined_attrs",
            "class": "defined_classes",
            "function": "defined_funcs",
            "import": "defined_imports",
            "method": "defined_methods",
            "property": "defined_props",
            "variable": "defined_vars",
            "unreachable_code": "unreachable_code",
        }
        # Support flat defined_items as a fallback.
        if not defined and entry.get("defined_items"):
            for ser in entry["defined_items"]:
                defined.setdefault(ser.get("typ") or ser.get("type"), []).append(ser)
        for typ, items in defined.items():
            attr = typ_to_attr.get(typ)
            if attr is None:
                continue
            collection = getattr(self, attr)
            for ser in items:
                item = Item(
                    ser["name"],
                    typ,
                    Path(ser.get("filename", "")),
                    int(ser.get("first_lineno", ser.get("lineno", 1))),
                    int(ser.get("last_lineno", ser.get("first_lineno", 1))),
                    message=ser.get("message", ""),
                    confidence=int(ser.get("confidence", DEFAULT_CONFIDENCE)),
                )
                collection.append(item)
        self.used_names.update(entry.get("used_names") or entry.get("used") or [])
        if entry.get("has_error") or entry.get("error_message"):
            self.exit_code = ExitCode.InvalidInput
            msg = entry.get("error_message")
            if msg:
                if msg.endswith("\n"):
                    sys.stderr.write(msg)
                else:
                    print(msg, file=sys.stderr)

    def _cache_data_valid(self, data):
        if not data or not isinstance(data, dict):
            return False
        from vulture import cache as _cache

        current_sig = _cache.get_runtime_signature()
        # Top-level signature fields, if present, must match.
        checks = [
            (data.get("version"), _cache.__version__),
            (data.get("cache_version"), _cache.__version__),
            (data.get("python_version"), sys.version),
            (data.get("vulture_version"), current_sig["vulture_version"]),
        ]
        for stored, expected in checks:
            if stored is not None and stored != expected:
                return False
        for sig_key in ("signature", "runtime_signature"):
            sig = data.get(sig_key)
            if sig is None:
                continue
            if not isinstance(sig, dict):
                return False
            for key, expected in current_sig.items():
                if key in sig and sig[key] != expected:
                    return False
        stored_settings = data.get("cache_settings", data.get("settings"))
        if stored_settings is not None:
            try:
                stored_norm = json.loads(
                    json.dumps(stored_settings, sort_keys=True)
                )
            except Exception:
                return False
            if stored_norm != self._effective_cache_settings():
                return False
        return True

    def _scavenge_with_cache(self, modules, exclude_path):
        from vulture import cache as _cache

        effective_settings = self._effective_cache_settings()
        loaded = _cache.load_cache(self.cache_dir)
        cached_modules = {}
        if loaded and self._cache_data_valid(loaded):
            cached_modules = loaded.get("modules") or {}

        whitelist_cache = {}
        infos = []
        for module in modules:
            self._log("Scanning:", module)
            try:
                module_string = utils.read_file(module)
            except utils.VultureInputException as err:
                self._log(
                    f"Error: Could not read file {module} - {err}\n"
                    f"Try to change the encoding to UTF-8.",
                    file=sys.stderr,
                    force=True,
                )
                self.exit_code = ExitCode.InvalidInput
                continue
            try:
                raw = Path(module).read_bytes()
                file_hash = hashlib.sha256(raw).hexdigest()
            except Exception:
                file_hash = hashlib.sha256(
                    module_string.encode("utf-8")
                ).hexdigest()
            norm = _cache.normalize_path(module)
            entry = cached_modules.get(norm)
            if not isinstance(entry, dict):
                entry = None
            infos.append(
                {
                    "path": module,
                    "norm": norm,
                    "code": module_string,
                    "hash": file_hash,
                    "entry": entry,
                }
            )

        def entry_import_names(entry):
            names = []
            for n in entry.get("imports") or []:
                if n not in names:
                    names.append(n)
            # defined import top-level names drive whitelist lookup
            defined = entry.get("defined") or {}
            for ser in defined.get("import", []):
                nm = ser.get("name")
                if nm and nm not in names:
                    names.append(nm)
            return names

        def candidate_names_for_path(path):
            p = Path(path)
            names = set()
            stem = p.stem
            if p.name == "__init__.py":
                names.add(p.parent.name)
                base_parts = list(p.parent.parts)
            else:
                names.add(stem)
                base_parts = list(p.parent.parts) + [stem]
            for k in (2, 3):
                if len(base_parts) >= k:
                    names.add(".".join(base_parts[-k:]))
            try:
                rel = p.resolve().relative_to(Path.cwd().resolve())
                parts = list(rel.parent.parts) + [rel.stem]
                if rel.name == "__init__.py":
                    parts = list(rel.parent.parts)
                for k in range(1, len(parts) + 1):
                    names.add(".".join(parts[-k:]))
            except Exception:
                pass
            return names

        def resolve_dependencies(import_names):
            deps = set()
            mod_strs = [
                str(m).replace(os.sep, "/") for m in modules
            ]
            for name in import_names:
                if not name or "." not in name and "/" not in name:
                    candidates = [name + ".py", name + "/__init__.py"]
                else:
                    rel = name.replace(".", "/")
                    candidates = [rel + ".py", rel + "/__init__.py"]
                for cand in candidates:
                    for mod, mod_str in zip(modules, mod_strs):
                        if mod_str.endswith("/" + cand) or mod_str == cand:
                            deps.add(_cache.normalize_path(mod))
                            break
            return sorted(deps)

        changed = set()
        dirty = set()
        for info in infos:
            entry = info["entry"]
            if entry is None or entry.get("hash") != info["hash"]:
                changed.add(info["norm"])
                dirty.add(info["norm"])
            else:
                # whitelist-hash check
                stored_wl = entry.get("whitelist_hashes") or {}
                names = entry_import_names(entry)
                current_wl = self._whitelist_hashes_for(
                    names, whitelist_cache, exclude_path
                )
                # Only consider names present in the stored record;
                # a missing record is treated as no whitelist info.
                mismatch = False
                for key, stored_hash in stored_wl.items():
                    if current_wl.get(key, None) != stored_hash:
                        # Names which are not top-level whitelist keys
                        # have hash None in both by construction.
                        if key in current_wl:
                            mismatch = True
                            break
                info["whitelist_hashes"] = current_wl
                if mismatch:
                    dirty.add(info["norm"])

        # Reverse dependency propagation from changed/dirty files.
        importers_by_path = {}
        importers_by_name = {}
        for info in infos:
            entry = info["entry"]
            if not entry:
                continue
            importer = info["norm"]
            for dep in entry.get("dependencies") or []:
                importers_by_path.setdefault(dep, set()).add(importer)
            for name in entry_import_names(entry):
                importers_by_name.setdefault(name, set()).add(importer)
                importers_by_name.setdefault(name.split(".")[0], set()).add(
                    importer
                )
        affected = set(dirty)
        queue = list(dirty)
        path_by_norm = {info["norm"]: info["path"] for info in infos}
        while queue:
            current = queue.pop()
            neighbours = set(importers_by_path.get(current, set()))
            changed_path = path_by_norm.get(current)
            if changed_path is not None:
                for cand_name in candidate_names_for_path(changed_path):
                    neighbours.update(importers_by_name.get(cand_name, set()))
                    neighbours.update(
                        importers_by_name.get(cand_name.split(".")[0], set())
                    )
            for nb in neighbours:
                if nb not in affected:
                    affected.add(nb)
                    queue.append(nb)

        new_modules = {}

        def save_partial():
            data = _cache.build_cache_data(new_modules, effective_settings)
            _cache.save_cache(self.cache_dir, data)

        try:
            for info in infos:
                norm = info["norm"]
                module = info["path"]
                entry = info["entry"]
                if (
                    norm not in affected
                    and entry is not None
                    and entry.get("hash") == info["hash"]
                ):
                    try:
                        self._apply_cached_entry(entry)
                    except Exception:
                        # Malformed entry: fall through to a fresh scan
                        pass
                    else:
                        # Refresh resolved dependencies / whitelist
                        # hashes against the current file set.
                        refreshed = dict(entry)
                        names = entry_import_names(entry)
                        refreshed["dependencies"] = resolve_dependencies(
                            [
                                n
                                for n in (entry.get("imports") or [])
                                if "." in n or True
                            ]
                        )
                        refreshed["whitelist_hashes"] = info.get(
                            "whitelist_hashes"
                        ) or self._whitelist_hashes_for(
                            names, whitelist_cache, exclude_path
                        )
                        new_modules[norm] = refreshed
                        self._cache_stats["reused"].add(norm)
                        continue
                # Fresh scan (isolated capture)
                fresh_map, fresh_used, captured_err, has_error = (
                    self._scan_file_isolated(info["code"], filename=module)
                )
                import_names = self._extract_imports(info["code"])
                storage_imports = []
                for n in import_names:
                    for cand in (n, n.split(".")[0]):
                        if cand not in storage_imports:
                            storage_imports.append(cand)
                # defined import names (aliases/top-level) also drive
                # whitelist lookups
                wl_names = []
                for ser in self._serialize_item_list(fresh_map.get("defined_imports", [])):
                    nm = ser.get("name")
                    if nm and nm not in wl_names:
                        wl_names.append(nm)
                for n in import_names:
                    root = n.split(".")[0]
                    if root not in wl_names:
                        wl_names.append(root)
                defined_ser = {}
                flat = []
                for attr, lst in fresh_map.items():
                    typ = (
                        lst[0].typ
                        if lst
                        else {
                            "defined_attrs": "attribute",
                            "defined_classes": "class",
                            "defined_funcs": "function",
                            "defined_imports": "import",
                            "defined_methods": "method",
                            "defined_props": "property",
                            "defined_vars": "variable",
                            "unreachable_code": "unreachable_code",
                        }[attr]
                    )
                    ser_list = [self._serialize_item(it) for it in lst]
                    defined_ser[typ] = ser_list
                    flat.extend(ser_list)
                new_entry = {
                    "hash": info["hash"],
                    "sha256": info["hash"],
                    "content_hash": info["hash"],
                    "defined": defined_ser,
                    "defined_items": flat,
                    "used_names": sorted(fresh_used),
                    "used": sorted(fresh_used),
                    "imports": storage_imports,
                    "dependencies": resolve_dependencies(import_names),
                    "whitelist_hashes": self._whitelist_hashes_for(
                        wl_names, whitelist_cache, exclude_path
                    ),
                    "error_message": captured_err.strip() or None,
                    "has_error": bool(has_error),
                    "filename": str(module),
                    "path": norm,
                }
                new_modules[norm] = new_entry
                self._cache_stats["scanned"].add(norm)
            self._scan_whitelists(exclude_path, whitelist_cache)
        except KeyboardInterrupt:
            try:
                save_partial()
            except Exception:
                pass
            raise
        save_partial()

    @staticmethod
    def _serialize_item_list(items):
        return [
            {
                "name": it.name,
                "typ": it.typ,
                "type": it.typ,
                "filename": str(it.filename),
                "first_lineno": it.first_lineno,
                "last_lineno": it.last_lineno,
                "message": it.message,
                "confidence": it.confidence,
            }
            for it in items
        ]

    def get_unused_code(
        self, min_confidence=0, sort_by_size=False
    ) -> list[Item]:
        """
        Return ordered list of unused Item objects.
        """
        if not 0 <= min_confidence <= 100:
            raise ValueError("min_confidence must be between 0 and 100.")

        def by_name(item):
            return str(item.filename).lower(), item.first_lineno

        def by_size(item):
            return item.size, *by_name(item)

        unused_code = (
            self.unused_attrs
            + self.unused_classes
            + self.unused_funcs
            + self.unused_imports
            + self.unused_methods
            + self.unused_props
            + self.unused_vars
            + self.unreachable_code
        )

        confidently_unused = [
            obj for obj in unused_code if obj.confidence >= min_confidence
        ]

        return sorted(
            confidently_unused, key=by_size if sort_by_size else by_name
        )

    def report(
        self, min_confidence=0, sort_by_size=False, make_whitelist=False
    ):
        """
        Print ordered list of Item objects to stdout.
        """
        for item in self.get_unused_code(
            min_confidence=min_confidence, sort_by_size=sort_by_size
        ):
            self._log(
                item.get_whitelist_string()
                if make_whitelist
                else item.get_report(add_size=sort_by_size),
                force=True,
            )
            self.exit_code = ExitCode.DeadCode
        return self.exit_code

    @property
    def unused_classes(self):
        return _get_unused_items(self.defined_classes, self.used_names)

    @property
    def unused_funcs(self):
        return _get_unused_items(self.defined_funcs, self.used_names)

    @property
    def unused_imports(self):
        return _get_unused_items(self.defined_imports, self.used_names)

    @property
    def unused_methods(self):
        return _get_unused_items(self.defined_methods, self.used_names)

    @property
    def unused_props(self):
        return _get_unused_items(self.defined_props, self.used_names)

    @property
    def unused_vars(self):
        return _get_unused_items(self.defined_vars, self.used_names)

    @property
    def unused_attrs(self):
        return _get_unused_items(self.defined_attrs, self.used_names)

    def _log(self, *args, file=None, force=False):
        if self.verbose or force:
            file = file or sys.stdout
            try:
                print(*args, file=file)
            except UnicodeEncodeError:
                # Some terminals can't print Unicode symbols.
                x = " ".join(map(str, args))
                print(x.encode(), file=file)

    def _add_aliases(self, node):
        """
        We delegate to this method instead of using visit_alias() to have
        access to line numbers and to filter imports from __future__.
        """
        assert isinstance(node, (ast.Import, ast.ImportFrom))
        for name_and_alias in node.names:
            # Store only top-level module name ("os.path" -> "os").
            # We can't easily detect when "os.path" is used.
            name = name_and_alias.name.partition(".")[0]
            alias = name_and_alias.asname
            self._define(
                self.defined_imports,
                alias or name,
                node,
                confidence=90,
                ignore=_ignore_import,
            )
            if alias is not None:
                self.used_names.add(name_and_alias.name)

    def _define(
        self,
        collection,
        name,
        first_node,
        last_node=None,
        message="",
        confidence=DEFAULT_CONFIDENCE,
        ignore=None,
    ):
        def ignored(lineno):
            return (
                (ignore and ignore(self.filename, name))
                or _match(name, self.ignore_names)
                or noqa.ignore_line(self.noqa_lines, lineno, ERROR_CODES[typ])
            )

        last_node = last_node or first_node
        typ = collection.typ
        first_lineno = lines.get_first_line_number(first_node)

        if ignored(first_lineno):
            self._log(f'Ignoring {typ} "{name}"')
        else:
            collection.append(
                Item(
                    name,
                    typ,
                    self.filename,
                    first_lineno,
                    lines.get_last_line_number(last_node),
                    message=message,
                    confidence=confidence,
                )
            )

    def _define_variable(self, name, node, confidence=DEFAULT_CONFIDENCE):
        self._define(
            self.defined_vars,
            name,
            node,
            confidence=confidence,
            ignore=_ignore_variable,
        )

    def visit_arg(self, node):
        """Function argument"""
        self._define_variable(node.arg, node, confidence=100)

    def visit_AsyncFunctionDef(self, node):
        return self.visit_FunctionDef(node)

    def visit_Attribute(self, node):
        if isinstance(node.ctx, ast.Store):
            self._define(self.defined_attrs, node.attr, node)
        elif isinstance(node.ctx, ast.Load):
            self.used_names.add(node.attr)

    def visit_BinOp(self, node):
        """
        Parse variable names in old format strings:

        "%(my_var)s" % locals()
        """
        if (
            utils.is_ast_string(node.left)
            and isinstance(node.op, ast.Mod)
            and self._is_locals_call(node.right)
        ):
            self.used_names |= set(re.findall(r"%\((\w+)\)", node.left.value))

    def visit_Call(self, node):
        # Count getattr/hasattr(x, "some_attr", ...) as usage of some_attr.
        if isinstance(node.func, ast.Name) and (
            (node.func.id == "getattr" and 2 <= len(node.args) <= 3)
            or (node.func.id == "hasattr" and len(node.args) == 2)
        ):
            attr_name_arg = node.args[1]
            if utils.is_ast_string(attr_name_arg):
                self.used_names.add(attr_name_arg.value)

        # Parse variable names in new format strings:
        # "{my_var}".format(**locals())
        if (
            isinstance(node.func, ast.Attribute)
            and utils.is_ast_string(node.func.value)
            and node.func.attr == "format"
            and any(
                kw.arg is None and self._is_locals_call(kw.value)
                for kw in node.keywords
            )
        ):
            self._handle_new_format_string(node.func.value.value)

    def _handle_new_format_string(self, s):
        def is_identifier(name):
            return bool(re.match(r"[a-zA-Z_][a-zA-Z0-9_]*", name))

        parser = string.Formatter()
        try:
            names = [name for _, name, _, _ in parser.parse(s) if name]
        except ValueError:
            # Invalid format string.
            names = []

        for field_name in names:
            # Remove brackets and their contents: "a[0][b].c[d].e" -> "a.c.e",
            # then split the resulting string: "a.b.c" -> ["a", "b", "c"]
            vars = re.sub(r"\[\w*\]", "", field_name).split(".")
            for var in vars:
                if is_identifier(var):
                    self.used_names.add(var)

    @staticmethod
    def _is_locals_call(node):
        """Return True if the node is `locals()`."""
        return (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "locals"
            and not node.args
            and not node.keywords
        )

    def visit_ClassDef(self, node):
        for decorator in node.decorator_list:
            if _match(
                utils.get_decorator_name(decorator), self.ignore_decorators
            ):
                self._log(
                    f'Ignoring class "{node.name}" (decorator whitelisted)'
                )
                break
        else:
            self._define(
                self.defined_classes, node.name, node, ignore=_ignore_class
            )

    def visit_FunctionDef(self, node):
        decorator_names = [
            utils.get_decorator_name(decorator)
            for decorator in node.decorator_list
        ]

        first_arg = node.args.args[0].arg if node.args.args else None

        if "@property" in decorator_names:
            typ = "property"
        elif (
            "@staticmethod" in decorator_names
            or "@classmethod" in decorator_names
            or first_arg == "self"
        ):
            typ = "method"
        else:
            typ = "function"

        if any(
            _match(name, self.ignore_decorators) for name in decorator_names
        ):
            self._log(f'Ignoring {typ} "{node.name}" (decorator whitelisted)')
        elif typ == "property":
            self._define(self.defined_props, node.name, node)
        elif typ == "method":
            self._define(
                self.defined_methods, node.name, node, ignore=_ignore_method
            )
        else:
            self._define(
                self.defined_funcs, node.name, node, ignore=_ignore_function
            )

    def visit_Import(self, node):
        self._add_aliases(node)

    def visit_ImportFrom(self, node):
        if node.module != "__future__":
            self._add_aliases(node)

    def visit_Name(self, node):
        if (
            isinstance(node.ctx, (ast.Load, ast.Del))
            and node.id not in IGNORED_VARIABLE_NAMES
        ):
            self.used_names.add(node.id)
        elif isinstance(node.ctx, (ast.Param, ast.Store)):
            self._define_variable(node.id, node)

    def visit_Assign(self, node):
        if _assigns_special_variable__all__(node):
            assert isinstance(node.value, (ast.List, ast.Tuple))
            for elt in node.value.elts:
                if utils.is_ast_string(elt):
                    self.used_names.add(elt.value)

    def visit_MatchClass(self, node):
        for kwd_attr in node.kwd_attrs:
            self.used_names.add(kwd_attr)

    def visit(self, node):
        # Visit children nodes first to allow recursive reachability analysis.
        self.generic_visit(node)

        self.reachability.visit(node)

        method = "visit_" + node.__class__.__name__
        visitor = getattr(self, method, None)
        if self.verbose:
            lineno = getattr(node, "lineno", 1)
            line = self.code[lineno - 1] if self.code else ""
            self._log(lineno, ast.dump(node), line)
        if visitor:
            visitor(node)

        # There isn't a clean subset of node types that might have type
        # comments, so just check all of them.
        type_comment = getattr(node, "type_comment", None)
        if type_comment is not None:
            mode = (
                "func_type"
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
                else "eval"
            )
            self.visit(
                ast.parse(type_comment, filename="<type_comment>", mode=mode)
            )

    def generic_visit(self, node):
        """Called if no explicit visitor function exists for a node."""
        for _, value in ast.iter_fields(node):
            if isinstance(value, list):
                for item in value:
                    if isinstance(item, ast.AST):
                        self.visit(item)
            elif isinstance(value, ast.AST):
                self.visit(value)


def main():
    try:
        config = make_config()
    except InputError as e:
        print(e, file=sys.stderr)
        sys.exit(ExitCode.InvalidCmdlineArguments)

    cache_enabled = config.get("cache") or config.get("cache_clear")
    cache_dir = config.get("cache_dir", ".vulture-cache/") if cache_enabled else None
    if config.get("cache_clear"):
        from vulture import cache as _cache

        _cache.clear_cache(config.get("cache_dir", ".vulture-cache/"))
    vulture = Vulture(
        verbose=config["verbose"],
        ignore_names=config["ignore_names"],
        ignore_decorators=config["ignore_decorators"],
        cache_dir=cache_dir,
        cache_settings={
            "ignore_names": config["ignore_names"],
            "ignore_decorators": config["ignore_decorators"],
        },
    )
    vulture.scavenge(config["paths"], exclude=config["exclude"])
    sys.exit(
        vulture.report(
            min_confidence=config["min_confidence"],
            sort_by_size=config["sort_by_size"],
            make_whitelist=config["make_whitelist"],
        )
    )
