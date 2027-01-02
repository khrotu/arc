from __future__ import annotations

import re

from tomlkit.container import Container
from tomlkit.exceptions import ConversionError
from tomlkit.items import AbstractTable
from tomlkit.items import AoT
from tomlkit.items import Array
from tomlkit.items import Comment
from tomlkit.items import InlineTable
from tomlkit.items import KeyType
from tomlkit.items import SingleKey
from tomlkit.items import Table
from tomlkit.items import Trivia
from tomlkit.items import Whitespace


__all__ = (
    "ConversionError",
    "to_dotted_keys",
    "to_inline_table",
    "to_standard_table",
    "to_super_table",
)


def _split_path(path):
    """Split a dotted key path into individual key names.

    Quoted keys (basic or literal) may contain dots.
    """
    if not isinstance(path, str) or not path.strip():
        raise ConversionError(path, f"Invalid key path: {path!r}")
    parts = []
    buf = []
    i = 0
    while i < len(path):
        c = path[i]
        if c in ("'", '"'):
            quote = c
            j = i + 1
            chars = []
            while j < len(path):
                if quote == '"' and path[j] == "\\" and j + 1 < len(path):
                    esc = path[j + 1]
                    mapping = {
                        "n": "\n",
                        "t": "\t",
                        "r": "\r",
                        '"': '"',
                        "\\": "\\",
                        "b": "\b",
                        "f": "\f",
                    }
                    if esc == "u" and j + 5 < len(path) + 1:
                        try:
                            chars.append(chr(int(path[j + 2 : j + 6], 16)))
                            j += 6
                            continue
                        except Exception:
                            pass
                    chars.append(mapping.get(esc, esc))
                    j += 2
                    continue
                if path[j] == quote:
                    break
                chars.append(path[j])
                j += 1
            buf.append("".join(chars))
            i = j + 1
        elif c == ".":
            parts.append("".join(buf).strip())
            buf = []
            i += 1
        else:
            buf.append(c)
            i += 1
    parts.append("".join(buf).strip())
    if any(p == "" for p in parts):
        raise ConversionError(path, f"Invalid key path: {path!r}")
    return parts


def _rebuild_map(container):
    container._map.clear()
    try:
        dict.clear(container)
    except Exception:
        pass
    table_keys = []
    for idx, (k, v) in enumerate(container._body):
        if k is None:
            continue
        # _map is keyed by SingleKey; body keys are SingleKeys in
        # parsed documents. Normalise any other key to its first part
        # for map purposes while keeping the body key untouched.
        map_key = k if isinstance(k, SingleKey) else SingleKey(k.key)
        existing = container._map.get(map_key)
        if existing is None:
            container._map[map_key] = idx
        elif isinstance(existing, tuple):
            container._map[map_key] = (*existing, idx)
        else:
            container._map[map_key] = (existing, idx)
        try:
            dict.__setitem__(container, k.key, v.value)
        except Exception:
            pass
        if isinstance(v, Table):
            table_keys.append(k)
    container._table_keys = table_keys


def _rebuild_owner(owner, container):
    _rebuild_map(container)
    if isinstance(owner, AbstractTable):
        try:
            dict.clear(owner)
        except Exception:
            pass
        for k, v in container._body:
            if k is not None:
                dict.__setitem__(owner, k.key, v)


def _indices_for(container, name):
    idx = container._map.get(SingleKey(name))
    if idx is None:
        return []
    if isinstance(idx, tuple):
        return list(idx)
    return [idx]


def _find(doc, key_path):
    return _find_parts(doc, _split_path(key_path), key_path)


def _find_parts(doc, parts, key_path):
    """Locate a target.

    Returns a dict with parent container/owner, indices, items, and
    ancestry chain. Raises ConversionError on missing/non-table parts.
    """
    if isinstance(doc, AbstractTable):
        container = doc.value
        owner = doc
    else:
        container = doc
        owner = doc
    chain = []  # (container, owner, key_name, key_obj, item)
    for pos, part in enumerate(parts):
        indices = _indices_for(container, part)
        if not indices:
            raise ConversionError(
                key_path, f"Key '{key_path}' does not exist"
            )
        items = [container._body[i][1] for i in indices]
        key_objs = [container._body[i][0] for i in indices]
        if pos == len(parts) - 1:
            return {
                "parts": parts,
                "parent_container": container,
                "owner": owner,
                "key_name": part,
                "key_obj": key_objs[0],
                "indices": indices,
                "items": items,
                "chain": chain,
            }
        # intermediate: choose an item containing the next part
        nxt = parts[pos + 1]
        chosen = None
        for idx, item in zip(indices, items):
            if isinstance(item, (Table, InlineTable)):
                if _indices_for(item.value, nxt):
                    chosen = (idx, item, key_objs[indices.index(idx)])
                    break
        if chosen is None:
            raise ConversionError(
                key_path,
                f"Key '{key_path}' has a non-table intermediate '{part}'",
            )
        idx, item, key_obj = chosen
        chain.append((container, owner, part, key_obj, item))
        container = item.value
        owner = item
    raise AssertionError("unreachable")  # pragma: no cover


def _remove_indices(container, owner, indices):
    idx_set = set(indices)
    if isinstance(owner, InlineTable) and len(idx_set) > 1:
        lo, hi = min(idx_set), max(idx_set)
        for i in range(lo, hi + 1):
            k, v = container._body[i]
            if k is None and isinstance(v, Whitespace):
                idx_set.add(i)
    container._body = [
        entry for i, entry in enumerate(container._body) if i not in idx_set
    ]
    _rebuild_owner(owner, container)


def _insert_entries(container, owner, index, entries):
    container._body[index:index] = list(entries)
    _rebuild_owner(owner, container)


def _simple_section_end(container):
    """Index just after the last simple/dotted entry in a container."""
    last = 0
    for i, (k, v) in enumerate(container._body):
        if isinstance(v, (Table, AoT)) and k is not None and not k.is_dotted():
            break
        last = i + 1
    return last


def _move_top_super_entry(doc, parts):
    """Move a top-level super-table entry after simple keys.

    A super (or dotted) entry may originally sit among simple keys in
    its section container. Once a descendant becomes a concrete table
    (rendering a ``[header]``), any following simple keys in that
    section would be captured by the header on re-parsing, so the
    whole super entry is moved to the end of the simple section.
    """
    if len(parts) < 2:
        return
    try:
        found = _find_parts(doc, parts, ".".join(parts))
    except Exception:
        return
    chain = found["chain"]
    if not chain:
        return
    container, owner, name, _key_obj, item = chain[0]
    if not (isinstance(item, Table) and item.is_super_table()):
        return
    for idx in _indices_for(container, name):
        if container._body[idx][1] is item:
            entry = container._body[idx]
            del container._body[idx]
            _rebuild_owner(owner, container)
            at = _simple_section_end(container)
            container._body.insert(at, entry)
            _rebuild_owner(owner, container)
            break


def _new_key(name, sep=" = "):
    return SingleKey(name, sep=sep)


def _copy_key(key, sep=None):
    # Preserve quoting/type and original text where possible.
    new = SingleKey(key.key, t=key.t, sep=key.sep if sep is None else sep, original=key.as_string())
    new._dotted = False
    return new


def _has_aot(item):
    if isinstance(item, AoT):
        return True
    if isinstance(item, (Table, InlineTable)):
        return any(_has_aot(v) for _, v in item.value._body)
    if isinstance(item, Array):
        # Array value may contain inline tables; check recursively
        try:
            vals = item.value
        except Exception:
            vals = []
        if isinstance(vals, list):
            return any(_has_aot(v) for v in vals)
    return False


def _merged_container(items):
    cont = Container(True)
    body = []
    for it in items:
        if isinstance(it, (Table, InlineTable)):
            body.extend(it.value._body)
    cont._body = body
    _rebuild_map(cont)
    # also build dict view like a container
    return cont


def _set_trivia(item, indent=None, comment_ws=None, comment=None, trail=None):
    try:
        trivia = item.trivia
    except Exception:
        return
    if indent is not None:
        trivia.indent = indent
    if comment_ws is not None:
        trivia.comment_ws = comment_ws
    if comment is not None:
        trivia.comment = comment
    if trail is not None:
        trivia.trail = trail


def _table_to_inline(table):
    """Build a new InlineTable from a standard Table (recursively)."""
    if isinstance(table, InlineTable):
        return table
    inline = InlineTable(Container(False), Trivia(), new=True)
    seen = {}
    for k, v in table.value._body:
        if k is None:
            continue
        name = k.key
        if isinstance(v, Table):
            converted = _table_to_inline(v)
            if name in seen and isinstance(seen[name], InlineTable):
                # merge duplicate (dotted) entries
                target = seen[name]
                for kk, vv in converted.value._body:
                    if kk is not None:
                        target.append(_copy_key(kk), vv)
                continue
            key_obj = _new_key(name)
            inline.append(key_obj, converted)
            seen[name] = converted
        elif isinstance(v, AoT):
            # Caller checks and raises; convert defensively to array
            converted = _aot_to_inline_array(v)
            inline.append(_new_key(name), converted)
            seen[name] = converted
        else:
            if name in seen:
                # duplicate simple keys should not occur in valid docs
                continue
            # strip comments for inline rendering; keep trail clean
            _set_trivia(v, comment="", comment_ws="", trail="")
            if isinstance(v, InlineTable):
                # already inline; strip its own trailing comment inside
                _set_trivia(v, comment="", comment_ws="", trail="")
            inline.append(_copy_key(k), v)
            seen[name] = v
    _rebuild_owner(inline, inline.value)
    return inline


def _aot_to_inline_array(aot):
    from tomlkit.items import item as _item

    elems = []
    for tbl in aot.body:
        elems.append(_table_to_inline(tbl))
    arr = _item(elems)
    return arr


def _inline_to_standard(inline):
    """Build a new standard Table from an InlineTable (recursively)."""
    table = Table(
        Container(False),
        Trivia(indent="", comment_ws="", comment="", trail="\n"),
        False,
        is_super_table=False,
    )
    _fill_standard_from_container(table, inline.value)
    return table


def _dotted_table_to_standard(tbl):
    """Convert contents of a (dotted) super Table to a concrete Table."""
    table = Table(
        Container(False),
        Trivia(indent="", comment_ws="", comment="", trail="\n"),
        False,
        is_super_table=False,
    )
    _fill_standard_from_container(table, tbl.value)
    return table


def _fill_standard_from_container(table, source_container):
    for k, v in source_container._body:
        if k is None:
            continue
        name = k.key
        if isinstance(v, InlineTable):
            child = _inline_to_standard(v)
            _set_trivia(
                child,
                indent=v.trivia.indent if not isinstance(v, Whitespace) else "",
                comment=v.trivia.comment,
                comment_ws=v.trivia.comment_ws if v.trivia.comment else "",
                trail="\n",
            )
            _add_standard_child(table, name, child)
        elif isinstance(v, Table):
            child = _dotted_table_to_standard(v)
            _add_standard_child(table, name, child)
        elif isinstance(v, AoT):
            _set_trivia(v, trail="\n")
            _add_standard_child(table, name, v)
        else:
            _set_trivia(v, indent="", trail="\n")
            # preserve key quoting/original if present
            key_obj = _copy_key(k) if k.sep else _new_key(name)
            if not key_obj.sep:
                key_obj.sep = " = "
            _add_standard_child(table, name, v, key_obj=key_obj)
    _rebuild_owner(table, table.value)


def _add_standard_child(table, name, item, key_obj=None):
    cont = table.value
    existing_idx = _indices_for(cont, name)
    if existing_idx and isinstance(item, Table):
        existing = cont._body[existing_idx[0]][1]
        if isinstance(existing, Table):
            # merge into existing
            for kk, vv in list(item.value._body):
                if kk is None:
                    continue
                if isinstance(vv, (Table, AoT)):
                    _add_standard_child(existing, kk.key, vv)
                else:
                    _add_standard_child(existing, kk.key, vv, key_obj=kk)
            _rebuild_owner(existing, existing.value)
            _rebuild_owner(table, cont)
            return
    if key_obj is None:
        key_obj = SingleKey(name, sep="")
    # For a Table/AoT child the key is a header key; for simple, keep sep
    if isinstance(item, (Table, AoT)) and not key_obj.is_dotted():
        # header keys have empty sep and just the name
        key_obj = SingleKey(name, sep="")
        key_obj._dotted = False
    cont._body.append((key_obj, item))
    _rebuild_owner(table, cont)


def to_inline_table(key_path, doc):
    found = _find(doc, key_path)
    items = found["items"]
    # no-op if already inline (single item case normally)
    if len(items) == 1 and isinstance(items[0], InlineTable):
        return doc
    if not all(isinstance(it, Table) for it in items):
        raise ConversionError(
            key_path, f"Key '{key_path}' is not a table"
        )
    for it in items:
        if _has_aot(it):
            raise ConversionError(
                key_path,
                f"Key '{key_path}' contains an array of tables",
            )
    if len(items) == 1:
        source_table = items[0]
    else:
        merged = _merged_container(items)
        source_table = Table(merged, Trivia(), False, is_super_table=False)
    inline = _table_to_inline(source_table)
    # migrate header comment to trailing comment of the assignment
    src_trivia = items[0].trivia
    _set_trivia(
        inline,
        indent=src_trivia.indent,
        comment_ws=src_trivia.comment_ws if src_trivia.comment else "",
        comment=src_trivia.comment,
        trail=src_trivia.trail if src_trivia.trail else "\n",
    )
    # sanity: inline items should not carry newlines in trail
    parent_container = found["parent_container"]
    owner = found["owner"]
    indices = found["indices"]
    _remove_indices(parent_container, owner, indices)
    if isinstance(owner, InlineTable):
        # cannot place a standard section inside an inline table; keep
        # the inline assignment where the table was in the inline body
        insert_at = min(indices[0], len(parent_container._body))
    else:
        insert_at = _simple_section_end(parent_container)
        # If the parent is a super table, it must render a header for
        # the inline assignment to belong to it when re-parsed.
        if isinstance(owner, Table) and owner.is_super_table():
            _insert_entries(
                parent_container,
                owner,
                insert_at,
                [(_new_key(found["key_name"]), inline)],
            )
            _move_top_super_entry(doc, found["parts"])
            owner._is_super_table = False
            return doc
    _insert_entries(
        parent_container, owner, insert_at, [(_new_key(found["key_name"]), inline)]
    )
    return doc


def to_standard_table(key_path, doc):
    found = _find(doc, key_path)
    items = found["items"]
    if len(items) == 1 and isinstance(items[0], Table):
        return doc
    if not (len(items) == 1 and isinstance(items[0], InlineTable)):
        # Multiple items / dotted tables are treated as tables if they
        # are all Tables (no-op), otherwise an error.
        if items and all(isinstance(it, Table) for it in items):
            return doc
        raise ConversionError(
            key_path, f"Key '{key_path}' is not an inline table"
        )
    inline = items[0]
    table = _inline_to_standard(inline)
    src_trivia = inline.trivia
    _set_trivia(
        table,
        indent=src_trivia.indent or "",
        comment_ws=src_trivia.comment_ws if src_trivia.comment else "",
        comment=src_trivia.comment,
        trail="\n",
    )
    parent_container = found["parent_container"]
    owner = found["owner"]
    indices = found["indices"]
    _remove_indices(parent_container, owner, indices)
    if isinstance(owner, InlineTable):
        insert_at = min(indices[0], len(parent_container._body))
    else:
        insert_at = _simple_section_end(parent_container)
    _insert_entries(
        parent_container,
        owner,
        insert_at,
        [(SingleKey(found["key_name"], sep=""), table)],
    )
    _move_top_super_entry(doc, found["parts"])
    return doc


def _flatten_table(item, max_depth, depth=1, prefix=()):
    """Yield (relative_path_tuple, leaf_item) for a table item."""
    if not isinstance(item, (Table, InlineTable)):
        yield (prefix, item)
        return
    entries = [(k, v) for k, v in item.value._body if k is not None]
    if not entries:
        if prefix:
            yield (prefix, InlineTable(Container(False), Trivia(), new=True))
        return
    for k, v in entries:
        name = k.key
        path = prefix + (name,)
        if isinstance(v, (Table, InlineTable)):
            if max_depth is not None and depth >= max_depth:
                if isinstance(v, InlineTable):
                    converted = v
                    _set_trivia(converted, comment="", comment_ws="", trail="")
                else:
                    if _has_aot(v):
                        converted = _aot_to_inline_array(v) if False else _table_to_inline_with_aot(v)
                    else:
                        converted = _table_to_inline(v)
                    _set_trivia(converted, comment="", comment_ws="", trail="")
                yield (path, converted)
            else:
                # check emptiness
                if not any(kk is not None for kk, _ in v.value._body):
                    yield (
                        path,
                        InlineTable(Container(False), Trivia(), new=True),
                    )
                else:
                    yield from _flatten_table(v, max_depth, depth + 1, path)
        elif isinstance(v, AoT):
            yield (path, _aot_to_inline_array(v))
        else:
            yield (path, v)


def _table_to_inline_with_aot(table):
    # Like _table_to_inline but AoT becomes an array of inline tables
    inline = InlineTable(Container(False), Trivia(), new=True)
    seen = {}
    for k, v in table.value._body:
        if k is None:
            continue
        name = k.key
        if isinstance(v, Table):
            converted = _table_to_inline_with_aot(v)
            if name in seen and isinstance(seen[name], InlineTable):
                target = seen[name]
                for kk, vv in converted.value._body:
                    if kk is not None:
                        target.append(_copy_key(kk), vv)
                continue
            inline.append(_new_key(name), converted)
            seen[name] = converted
        elif isinstance(v, AoT):
            converted = _aot_to_inline_array(v)
            inline.append(_new_key(name), converted)
            seen[name] = converted
        else:
            _set_trivia(v, comment="", comment_ws="", trail="")
            inline.append(_copy_key(k), v)
            seen[name] = v
    _rebuild_owner(inline, inline.value)
    return inline


def _make_dotted_entry(path_names, leaf, key_objs=None):
    """Build a (first_key, super_table) body entry for a dotted path."""
    # path_names: tuple of names, len>=2 normally (prefix+leaf), len==1
    # means a plain assignment (not used for dotted flattening target
    # itself, but handle generically)
    if len(path_names) == 1:
        key_obj = _new_key(path_names[0])
        _set_trivia(leaf, indent="", trail="\n")
        return (key_obj, leaf)
    # build nested super tables from the leaf upwards
    _set_trivia(leaf, indent="", trail="\n")
    # innermost container holds last key -> leaf
    current_item = leaf
    current_key_name = path_names[-1]
    for idx in range(len(path_names) - 2, -1, -1):
        name = path_names[idx]
        cont = Container(True)
        key_obj = SingleKey(current_key_name, sep=" = " if current_item is leaf else "")
        if idx < len(path_names) - 2:
            key_obj._dotted = True
        # for leaf key, preserve original sep if leaf came from a key
        if current_item is leaf and key_objs is not None:
            # key_objs aligned with path_names if provided
            try:
                orig = key_objs[idx + 1]
                key_obj = _copy_key(orig)
                if not key_obj.sep:
                    key_obj.sep = " = "
            except Exception:
                pass
        cont._body = [(key_obj, current_item)]
        _rebuild_map(cont)
        super_table = Table(
            cont, Trivia(indent="", comment_ws="", comment="", trail="\n"),
            False, is_super_table=True,
        )
        current_item = super_table
        current_key_name = name
    first_key = SingleKey(path_names[0], sep="")
    first_key._dotted = True
    return (first_key, current_item)


def to_dotted_keys(key_path, doc, max_depth=None):
    found = _find(doc, key_path)
    items = found["items"]
    if not all(isinstance(it, (Table, InlineTable)) for it in items):
        raise ConversionError(
            key_path, f"Key '{key_path}' is not a table"
        )
    if max_depth is not None and max_depth < 0:
        raise ConversionError(
            key_path, f"Invalid max_depth for '{key_path}'"
        )
    # Determine insertion container and prefix path, walking up
    # ancestry to the nearest section-like ancestor (root, a concrete
    # table, an AoT element table, or an inline table).
    chain = found["chain"]  # list of (container, owner, name, key, item)
    parts = found["parts"]
    # ancestry owners from root down to target's parent:
    # chain[i] corresponds to parts[i] item, its owner is parent owner.
    # The target's parent owner is found["owner"].
    insertion_container = found["parent_container"]
    insertion_owner = found["owner"]
    prefix_parts = [found["key_name"]]
    insert_index = found["indices"][0]
    if not isinstance(found["owner"], InlineTable):
        # walk up while owner is a super table
        owner = found["owner"]
        level = len(parts) - 1  # index in parts of target key
        # chain entries are for parts[0..len-2]
        while isinstance(owner, Table) and owner.is_super_table():
            if level == 0:
                break
            # move up one level: owner becomes parent of owner
            parent_entry = chain[level - 1]
            # parent_entry: (container_of_owner_key, owner_of_owner, name, key, owner_item)
            insertion_container = parent_entry[0]
            insertion_owner = parent_entry[1]
            prefix_parts.insert(0, parent_entry[2])
            insert_index = _indices_for(insertion_container, parent_entry[2])[0]
            owner = insertion_owner
            level -= 1
    # Flatten target (merged if multiple)
    if len(items) == 1:
        flat_source = items[0]
    else:
        merged = _merged_container(items)
        flat_source = Table(merged, Trivia(), False, is_super_table=False)
    if max_depth == 0:
        leaves = [((), _table_to_inline_with_aot(flat_source))]
    else:
        leaves = list(_flatten_table(flat_source, max_depth))
    # If target was empty, _flatten yields nothing; represent as empty
    # inline assignment at the target path itself.
    entries = []
    full_prefix = tuple(prefix_parts)
    if not leaves:
        entries.append(_make_dotted_entry(full_prefix, InlineTable(Container(False), Trivia(), new=True)))
    else:
        for rel_path, leaf in leaves:
            full = full_prefix + rel_path
            if len(full) == 1:
                # e.g. flattening a table whose parent is itself is not
                # expected; fall back to plain assignment
                entries.append(_make_dotted_entry(full, leaf))
            else:
                entries.append(_make_dotted_entry(full, leaf))
    # Header comment migration
    header_comment = items[0].trivia.comment if hasattr(items[0], "trivia") else ""
    comment_entry = None
    if header_comment:
        comment_entry = (
            None,
            Comment(
                Trivia(
                    indent="",
                    comment_ws="",
                    comment=header_comment,
                    trail="\n",
                )
            ),
        )
    if insertion_container is found["parent_container"] and insertion_owner is found["owner"]:
        # replace target entries in their parent
        _remove_indices(insertion_container, insertion_owner, found["indices"])
        at = min(insert_index, len(insertion_container._body))
    else:
        # remove target from its own parent; insert dotted entries in
        # the ancestor container at the ancestor entry's index
        _remove_indices(found["parent_container"], found["owner"], found["indices"])
        at = insert_index
        # indices in insertion container may have shifted if the
        # target's parent is inside it and entries were removed;
        # recompute insert position as the ancestor entry index
        ancestor_name = prefix_parts[0]
        idxs = _indices_for(insertion_container, ancestor_name)
        if idxs:
            at = idxs[0]
    if comment_entry is not None:
        entries = [comment_entry] + entries
    if isinstance(insertion_owner, InlineTable):
        # Inside an inline table, assignments are comma-separated on
        # one line: leaves must not carry a newline trail.
        def _strip_trails(entry):
            _k, v = entry
            if isinstance(v, Table):
                for sub in v.value._body:
                    if sub[0] is not None:
                        _strip_trails(sub)
            else:
                _set_trivia(v, trail="", comment_ws="")

        comma_entries = []
        for n, entry in enumerate(entries):
            if entry[0] is not None:
                _strip_trails(entry)
            if n:
                comma_entries.append((None, Whitespace(",")))
                comma_entries.append((None, Whitespace(" ")))
            comma_entries.append(entry)
        entries = comma_entries
    _insert_entries(insertion_container, insertion_owner, at, entries)
    return doc


def _logical_dotted_path(key, value):
    """Return tuple path for a body entry if it is a dotted entry."""
    if key is None:
        return None
    if isinstance(key, SingleKey) and key.is_dotted() and isinstance(value, Table):
        path = [key.key]
        cur = value
        while isinstance(cur, Table):
            dotted_children = [
                (k, v)
                for k, v in cur.value._body
                if k is not None and k.is_dotted()
            ]
            if len(dotted_children) != 1:
                break
            # only follow if there is exactly one keyed child and it is dotted
            keyed = [(k, v) for k, v in cur.value._body if k is not None]
            if len(keyed) != 1:
                break
            k, v = keyed[0]
            path.append(k.key)
            if not isinstance(v, Table):
                break
            cur = v
        return tuple(path)
    return None


def _merge_dotted_prefix_in_container(doc, container, owner, remaining_parts, full_path):
    """Merge dotted entries in container along remaining_parts[:-1].

    Returns (parent_container, parent_owner) for grouping the last part.
    """
    if len(remaining_parts) == 1:
        return container, owner
    first = remaining_parts[0]
    indices = [
        i
        for i, (k, v) in enumerate(container._body)
        if k is not None and k.key == first and k.is_dotted() and isinstance(v, Table)
    ]
    if not indices:
        raise ConversionError(full_path, f"No matching entries for '{full_path}'")
    if len(indices) > 1:
        # merge all matching super tables into the first
        first_idx = indices[0]
        merged_body = []
        for i in indices:
            merged_body.extend(container._body[i][1].value._body)
        merged_cont = Container(True)
        merged_cont._body = merged_body
        _rebuild_map(merged_cont)
        merged_table = Table(
            merged_cont, Trivia(indent="", trail="\n"), False, is_super_table=True
        )
        merged_table.name = first
        first_key = container._body[first_idx][0]
        _remove_indices(container, owner, indices)
        _insert_entries(container, owner, first_idx, [(first_key, merged_table)])
        indices = [first_idx]
        table_item = merged_table
    else:
        table_item = container._body[indices[0]][1]
    return _merge_dotted_prefix_in_container(
        doc, table_item.value, table_item, remaining_parts[1:], full_path
    )


def to_super_table(dotted_prefix, doc):
    parts = _split_path(dotted_prefix)
    # Determine base container: traverse parts[:-1] through standard
    # (non-dotted) tables from the root; stop before a dotted part.
    if isinstance(doc, AbstractTable):
        container = doc.value
        owner = doc
    else:
        container = doc
        owner = doc
    remaining = list(parts)
    traversed = []
    while len(remaining) > 1:
        name = remaining[0]
        indices = _indices_for(container, name)
        if not indices:
            raise ConversionError(
                dotted_prefix, f"No matching entries for '{dotted_prefix}'"
            )
        k0, v0 = container._body[indices[0]]
        if k0 is not None and k0.is_dotted():
            break
        if isinstance(v0, (Table, InlineTable)):
            traversed.append(name)
            container = v0.value
            owner = v0
            remaining = remaining[1:]
        else:
            raise ConversionError(
                dotted_prefix, f"No matching entries for '{dotted_prefix}'"
            )
    # Merge intermediate dotted parts in the base container
    parent_container, parent_owner = _merge_dotted_prefix_in_container(
        doc, container, owner, remaining, dotted_prefix
    )
    last = remaining[-1]
    # Find matching dotted entries in parent_container
    matches = []  # (index, key, value)
    for i, (k, v) in enumerate(parent_container._body):
        if k is None:
            continue
        if k.is_dotted() and k.key == last and isinstance(v, Table):
            matches.append(i)
        elif hasattr(k, "_keys") and len(getattr(k, "_keys", [])) > 1 and k._keys[0].key == last:
            matches.append(i)
    if not matches:
        raise ConversionError(
            dotted_prefix, f"No matching entries for '{dotted_prefix}'"
        )
    # Comment immediately preceding the first match
    header_comment = ""
    comment_index = None
    first_idx = matches[0]
    if first_idx > 0:
        pk, pv = parent_container._body[first_idx - 1]
        if pk is None and isinstance(pv, Comment):
            header_comment = pv.trivia.comment
            comment_index = first_idx - 1
    # Build the new standard table from matched dotted supers
    new_table = Table(
        Container(False),
        Trivia(
            indent="",
            comment_ws=" " if header_comment else "",
            comment=header_comment,
            trail="\n",
        ),
        False,
        is_super_table=False,
    )
    new_table.name = last
    for i in matches:
        k, v = parent_container._body[i]
        if isinstance(v, Table):
            _fill_standard_from_container(new_table, v.value)
        else:
            # DottedKey entry pointing directly at a leaf: subpath is
            # the rest of the dotted key.
            sub = [kk.key for kk in k._keys[1:]] if hasattr(k, "_keys") else []
            _set_trivia(v, indent="", trail="\n")
            if not sub:
                _add_standard_child(new_table, last, v)
            else:
                cur_table = new_table
                for subname in sub[:-1]:
                    child = Table(
                        Container(False), Trivia(trail="\n"), False, is_super_table=False
                    )
                    _add_standard_child(cur_table, subname, child)
                    cur_table = child
                _add_standard_child(cur_table, sub[-1], v, key_obj=_copy_key(k._keys[-1]))
    _rebuild_owner(new_table, new_table.value)
    # Remove matched entries and the migrated comment
    remove_idx = list(matches)
    if comment_index is not None:
        remove_idx.append(comment_index)
    _remove_indices(parent_container, parent_owner, remove_idx)
    # Insert at the end of the simple/dotted section so following
    # simple keys in the same section are not captured by the header.
    if isinstance(parent_owner, InlineTable):
        insert_at = min(first_idx, len(parent_container._body))
    else:
        insert_at = _simple_section_end(parent_container)
    _insert_entries(
        parent_container,
        parent_owner,
        insert_at,
        [(SingleKey(last, sep=""), new_table)],
    )
    _move_top_super_entry(doc, parts)
    return doc
