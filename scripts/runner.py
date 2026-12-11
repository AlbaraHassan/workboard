"""Runs test modules directly: fixtures, parametrize, async, classes, patches."""
import asyncio, importlib, inspect, itertools, json, logging, os, sys, tempfile, traceback, pathlib
os.environ.setdefault("ENV", "test")
sys.path.insert(0, os.getcwd())
import pytest
logging.disable(logging.CRITICAL)


class Caplog:
    text = ""; records = []; messages = []
    def set_level(self, *a, **k): pass
    def at_level(self, *a, **k):
        import contextlib
        return contextlib.nullcontext()
    def clear(self): pass


def is_fixture(obj):
    from unittest import mock
    if isinstance(obj, mock._Call):
        return False
    return hasattr(obj, "_pytestfixturefunction") or type(obj).__name__ == "FixtureFunctionDefinition"


def raw(obj):
    if type(obj).__name__ == "FixtureFunctionDefinition":
        return obj._get_wrapped_function()
    return getattr(obj, "__wrapped__", obj)


def collect(mod):
    return {n: o for n, o in vars(mod).items() if is_fixture(o)}


def conftests(module_name):
    found = {}
    parts = module_name.split(".")
    for i in range(2, len(parts)):
        try:
            found.update(collect(importlib.import_module(".".join(parts[:i]) + ".conftest")))
        except ModuleNotFoundError:
            pass
    return found


def names_of(fn):
    params = list(inspect.signature(fn).parameters)
    skip = len(getattr(fn, "patchings", []) or [])
    return [p for p in params[skip:] if inspect.signature(fn).parameters[p].default is inspect._empty]


class Ctx:
    def __init__(self, fixtures, owner=None):
        self.fx, self.cache, self.done, self.owner = fixtures, {}, [], owner
        self.mp = pytest.MonkeyPatch()

    def get(self, name, given):
        if name in given: return given[name]
        if name in self.cache: return self.cache[name]
        if name == "monkeypatch": return self.mp
        if name == "caplog": return Caplog()
        if name == "request":
            from unittest.mock import MagicMock
            req = MagicMock()
            req.node.get_closest_marker.return_value = None
            req.addfinalizer = lambda fn: None
            return req
        if name == "tmp_path": return pathlib.Path(tempfile.mkdtemp())
        if name not in self.fx: raise LookupError("fixture " + name)
        fn = raw(self.fx[name])
        args = {n: self.get(n, given) for n in names_of(fn) if n != "self"}
        if "self" in inspect.signature(fn).parameters:
            value = fn(self.owner, **args)
        else:
            value = fn(**args)
        if inspect.isgenerator(value):
            gen = value; value = next(gen); self.done.append(gen)
        self.cache[name] = value
        return value

    def close(self):
        for gen in reversed(self.done):
            try: next(gen)
            except StopIteration: pass
        self.mp.undo()


def param_sets(fn):
    marks = [m for m in getattr(fn, "pytestmark", []) if m.name == "parametrize"]
    if not marks: return [{}]
    groups = []
    for m in marks:
        names = m.args[0] if isinstance(m.args[0], (list, tuple)) else [n.strip() for n in m.args[0].split(",")]
        rows = []
        for v in m.args[1]:
            if type(v).__name__ == "ParameterSet":
                v = v.values
            else:
                v = v if len(names) > 1 else (v,)
            rows.append(dict(zip(names, v)))
        groups.append(rows)
    return [dict(itertools.chain.from_iterable(d.items() for d in c)) for c in itertools.product(*groups)]


def autouse(fixtures):
    out = []
    for n, f in fixtures.items():
        marker = getattr(f, "_pytestfixturefunction", None) or getattr(f, "_fixture_function_marker", None)
        if marker is not None and getattr(marker, "autouse", False): out.append(n)
    return out


def run_one(fn, fixtures, owner, name, results):
    for i, given in enumerate(param_sets(fn)):
        ctx = Ctx(fixtures, owner)
        label = f"{name}[{i}]" if given else name
        try:
            if owner is not None and hasattr(owner, "setup_method"):
                owner.setup_method(*([fn] if len(inspect.signature(owner.setup_method).parameters) else []))
            for a in autouse(fixtures): ctx.get(a, given)
            kwargs = {n: ctx.get(n, given) for n in names_of(fn) if n != "self"}
            out = fn(owner, **kwargs) if owner is not None else fn(**kwargs)
            if inspect.isawaitable(out): asyncio.run(out)
            results[label] = "pass"
        except BaseException as exc:
            if type(exc).__name__ == "Skipped": results[label] = "skip"
            else: results[label] = "FAIL " + "".join(traceback.format_exception_only(type(exc), exc)).strip()[:200]
        finally:
            try: ctx.close()
            except Exception: pass


def run_module(name):
    results = {}
    try:
        mod = importlib.import_module(name)
    except BaseException as exc:
        return {name + "::IMPORT": "FAIL " + repr(exc)[:200]}
    fixtures = {**conftests(name), **collect(mod)}
    for n, o in vars(mod).items():
        if n.startswith("test_") and callable(o) and not is_fixture(o):
            run_one(o, fixtures, None, f"{name}::{n}", results)
        elif n.startswith("Test") and inspect.isclass(o):
            local = {**fixtures, **{k: v for k, v in vars(o).items() if is_fixture(v)}}
            for m, f in vars(o).items():
                if m.startswith("test_"):
                    run_one(f, local, o(), f"{name}::{n}.{m}", results)
    return results


if __name__ == "__main__":
    out = {}
    for module in sys.argv[2:]:
        out.update(run_module(module))
    json.dump(out, open(sys.argv[1], "w"), indent=0, sort_keys=True)
    bad = {k: v for k, v in out.items() if v.startswith("FAIL")}
    print(f"{len(out)} run, {len(bad)} failed")
