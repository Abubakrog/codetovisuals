"""Runs a user program under sys.settrace and writes a step-by-step trace as JSON."""
import ast, collections, io, json, os, sys, time

SRC, OUT, MAX_STEPS, DEADLINE = sys.argv[1], sys.argv[2], int(sys.argv[3]), time.time() + float(sys.argv[4])
MAX_ITEMS, MAX_OBJS = 120, 500
FILE = "main.py"
source = open(SRC, encoding="utf-8").read()
steps, keep = [], {}
out_buf = io.StringIO()
out_seen = 0
skip_lines = set()
pending_exc = None
unwinding = False


def finish(error=None, truncated=None):
    sys.settrace(None)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump({"steps": steps, "error": error, "truncated": truncated, "tail": out_buf.getvalue()[out_seen:]}, f)
    os._exit(0)


def prim(k, v):
    return {"k": k, "v": v}


def snapshot(frame, event, arg):
    global out_seen
    heap = {}

    def enc(v, depth=0):
        t = type(v)
        if v is None:
            return prim("0", "None")
        if t is bool:
            return prim("b", str(v))
        if t in (int, float, complex):
            s = repr(v)
            return prim("n", s if len(s) < 60 else s[:57] + "...")
        if t is str:
            return prim("s", v if len(v) <= 200 else v[:200] + "…")
        if t in (bytes, range, bytearray):
            return prim("f", repr(v)[:80])
        oid = str(id(v))
        if oid in heap:
            return {"r": oid}
        module = getattr(t, "__module__", "")
        is_user = module == "__main__"
        is_box = isinstance(v, (list, tuple, dict, set, frozenset, collections.deque))
        if not is_user and not is_box:
            name = getattr(v, "__name__", None)
            return prim("f", name + "()" if isinstance(name, str) and callable(v) else "<" + t.__name__ + ">")
        if len(heap) >= MAX_OBJS or depth > 150:
            return prim("f", "…")
        keep[oid] = v  # keeps ids unique for the whole run
        o = heap[oid] = {"type": t.__name__}
        if isinstance(v, dict):
            o["kind"] = "map"
            o["items"] = [[enc(k, depth + 1), enc(x, depth + 1)] for k, x in list(dict.items(v))[:MAX_ITEMS]]
            o["size"] = dict.__len__(v)
        elif is_box:
            o["kind"] = "set" if isinstance(v, (set, frozenset)) else "list"
            o["items"] = [enc(x, depth + 1) for x in list(v)[:MAX_ITEMS]]
            o["size"] = len(v)
        else:
            o["kind"] = "obj"
            fields = {}
            for c in reversed(t.__mro__):
                slots = c.__dict__.get("__slots__", ())
                for s in (slots,) if isinstance(slots, str) else slots:
                    try:
                        fields[s] = object.__getattribute__(v, s)
                    except AttributeError:
                        pass
            try:
                fields.update(object.__getattribute__(v, "__dict__"))
            except AttributeError:
                pass
            o["items"] = [[k, enc(x, depth + 1)] for k, x in fields.items() if k not in ("__dict__", "__weakref__")]
        return {"r": oid}

    chain = []
    f = frame
    while f:
        if f.f_code.co_filename == FILE and not f.f_code.co_name.startswith("<") or f.f_code.co_name == "<module>" and f.f_code.co_filename == FILE or f.f_code.co_filename == FILE and f.f_code.co_name == "<lambda>":
            chain.append(f)
        f = f.f_back
    chain.reverse()
    frames = []
    for f in chain:
        top = f.f_code.co_name == "<module>"
        vs = []
        for k, v in list(f.f_locals.items()):
            if k.startswith("__") or k.startswith("."):
                continue
            if isinstance(v, type) or type(v).__name__ in ("module", "function", "builtin_function_or_method", "_GenericAlias", "_SpecialForm", "_SpecialGenericAlias"):
                if top or isinstance(v, type):
                    continue
            vs.append([k, enc(v)])
        frames.append({"name": "main" if top else f.f_code.co_name, "line": f.f_lineno, "vars": vs, "id": str(id(f))})
        keep["f" + str(id(f))] = f
    text = out_buf.getvalue()
    step = {"line": frame.f_lineno, "event": event, "frames": frames, "out": text[out_seen:]}
    if event == "return" and frame.f_code.co_name != "<module>":
        step["ret"] = enc(arg)
    step["heap"] = heap
    return step, len(text)


def record(frame, event, arg=None):
    global out_seen
    step, n = snapshot(frame, event, arg)
    out_seen = n
    steps.append(step)
    if len(steps) >= MAX_STEPS:
        finish(truncated="steps")
    if time.time() > DEADLINE:
        finish(truncated="time")


def tracer(frame, event, arg):
    global pending_exc, unwinding
    code = frame.f_code
    if code.co_filename != FILE:
        return None
    name = code.co_name
    if event == "call":
        if name != "<module>" and (name.startswith("<") and name != "<lambda>" or not code.co_flags & 2):
            return None  # comprehension or class body
        if name != "<module>":
            record(frame, "call")
        return tracer
    if event == "line":
        unwinding = False
        if name == "<module>" and frame.f_lineno in skip_lines:
            return tracer
        record(frame, "line")
    elif event == "return":
        if not (unwinding and arg is None):
            record(frame, "return", arg)
    elif event == "exception":
        unwinding = True
        if pending_exc is None or pending_exc[0] is not arg[1]:
            step, _ = snapshot(frame, "exception", None)
            step["out"] = ""
            pending_exc = (arg[1], step)
    return tracer


try:
    tree = ast.parse(source, FILE)
    code = compile(tree, FILE, "exec")
except SyntaxError as e:
    finish({"kind": "compile", "message": type(e).__name__ + ": " + str(e.msg), "line": e.lineno})

for n in tree.body:
    if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        first = min([n.lineno] + [d.lineno for d in n.decorator_list])
        skip_lines.update(range(first, n.body[0].lineno))
    elif isinstance(n, (ast.Import, ast.ImportFrom)):
        skip_lines.add(n.lineno)

sys.setrecursionlimit(900)
sys.stdin = open(0, encoding="utf-8", closefd=False)
sys.stdout = sys.stderr = out_buf
sys.argv = [FILE]
main_mod = type(sys)("__main__")
main_mod.__dict__["__builtins__"] = __builtins__
sys.modules["__main__"] = main_mod
error = None
try:
    sys.settrace(tracer)
    exec(code, main_mod.__dict__)
    sys.settrace(None)
except SystemExit:
    sys.settrace(None)
except BaseException as e:
    sys.settrace(None)
    line, tb = None, e.__traceback__
    while tb:
        if tb.tb_frame.f_code.co_filename == FILE:
            line = tb.tb_lineno
        tb = tb.tb_next
    if pending_exc:
        steps.append(pending_exc[1])
    error = {"kind": "runtime", "message": type(e).__name__ + (": " + str(e) if str(e) else ""), "line": line}
finish(error)
