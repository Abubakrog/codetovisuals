import com.sun.jdi.*;
import com.sun.jdi.connect.*;
import com.sun.jdi.event.*;
import com.sun.jdi.request.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;

/** Steps a compiled Java program through JDI and writes a trace as JSON. */
public class Tracer {
    static final int MAX_ITEMS = 120, MAX_OBJS = 500;
    static final String[] LIB = {"java.*", "javax.*", "jdk.*", "sun.*", "com.sun.*"};
    static int maxSteps, steps = 0;
    static StringBuilder out = new StringBuilder("{\"steps\":[");
    static VirtualMachine vm;
    static InputStream pout, perr;
    static ByteArrayOutputStream pending = new ByteArrayOutputStream();
    static Set<String> userClasses = new LinkedHashSet<>();
    static String errMsg, truncated;
    static int errLine;

    public static void main(String[] a) throws Exception {
        String cp = a[0], mainClass = a[1], outFile = a[2];
        maxSteps = Integer.parseInt(a[3]);
        long deadline = System.currentTimeMillis() + (long) (Double.parseDouble(a[4]) * 1000);
        LaunchingConnector lc = Bootstrap.virtualMachineManager().defaultConnector();
        Map<String, Connector.Argument> args = lc.defaultArguments();
        args.get("main").setValue(mainClass);
        args.get("options").setValue("-cp \"" + cp + "\" -Xshare:auto -Xss512k -Xmx256m -Dstdout.encoding=UTF-8 -Dfile.encoding=UTF-8 -XX:-StackTraceInThrowable");
        vm = lc.launch(args);
        Process p = vm.process();
        pout = p.getInputStream();
        perr = p.getErrorStream();
        try (OutputStream in = p.getOutputStream()) { in.write(System.in.readAllBytes()); } catch (IOException ignored) {}
        EventRequestManager rm = vm.eventRequestManager();
        ClassPrepareRequest cpr = rm.createClassPrepareRequest();
        for (String s : LIB) cpr.addClassExclusionFilter(s);
        cpr.enable();
        ExceptionRequest er = rm.createExceptionRequest(null, false, true);
        er.enable();
        boolean done = false;
        while (!done) {
            EventSet set = vm.eventQueue().remove(40);
            drain();
            if (System.currentTimeMillis() > deadline) { truncated = "time"; break; }
            if (set == null) continue;
            for (Event e : set) {
                if (e instanceof ClassPrepareEvent c) {
                    ReferenceType t = c.referenceType();
                    userClasses.add(t.name());
                    if (t.name().equals(mainClass)) {
                        Method m = t.methodsByName("main").get(0);
                        rm.createBreakpointRequest(m.location()).enable();
                    }
                } else if (e instanceof BreakpointEvent b) {
                    b.request().disable();
                    record(b.thread(), b.location(), "line", null);
                    StepRequest sr = rm.createStepRequest(b.thread(), StepRequest.STEP_LINE, StepRequest.STEP_INTO);
                    for (String s : LIB) sr.addClassExclusionFilter(s);
                    sr.enable();
                    MethodExitRequest mx = rm.createMethodExitRequest();
                    mx.addThreadFilter(b.thread());
                    for (String s : LIB) mx.addClassExclusionFilter(s);
                    mx.enable();
                } else if (e instanceof MethodExitEvent m) {
                    if (!m.method().returnTypeName().equals("void")) record(m.thread(), m.location(), "return", m.returnValue());
                } else if (e instanceof StepEvent s) {
                    record(s.thread(), s.location(), "line", null);
                } else if (e instanceof ExceptionEvent x) {
                    ObjectReference ex = x.exception();
                    Value msg = field(ex, "detailMessage");
                    errMsg = ex.referenceType().name() + (msg instanceof StringReference r ? ": " + r.value() : "");
                    for (StackFrame f : x.thread().frames()) if (isUser(f.location())) { errLine = f.location().lineNumber(); break; }
                    record(x.thread(), x.location(), "exception", null);
                } else if (e instanceof VMDeathEvent || e instanceof VMDisconnectEvent) done = true;
                if (steps >= maxSteps) { truncated = "steps"; done = true; }
            }
            if (!done) set.resume();
        }
        try { if (truncated != null) vm.exit(0); else vm.resume(); } catch (Exception ignored) {}
        try { if (truncated == null) p.waitFor(1500, java.util.concurrent.TimeUnit.MILLISECONDS); drain(); } catch (Exception ignored) {}
        p.destroyForcibly();
        out.append("],\"tail\":"); str(out, takeOut());
        out.append(",\"truncated\":"); str(out, truncated);
        out.append(",\"error\":");
        if (errMsg == null) out.append("null");
        else { out.append("{\"kind\":\"runtime\",\"line\":").append(errLine).append(",\"message\":"); str(out, errMsg); out.append('}'); }
        Files.writeString(Path.of(outFile), out.append('}'));
        Runtime.getRuntime().halt(0);
    }

    static void drain() {
        for (InputStream s : new InputStream[]{pout, perr}) try {
            int n;
            while ((n = s.available()) > 0) pending.write(s.readNBytes(n));
        } catch (IOException ignored) {}
    }

    static String takeOut() {
        String s = pending.toString(StandardCharsets.UTF_8).replace("\r\n", "\n");
        pending.reset();
        return s;
    }

    static boolean isUser(Location l) {
        return userClasses.contains(l.declaringType().name()) && l.lineNumber() > 0;
    }

    static final Map<Long, Integer> seen = new HashMap<>();
    static StringBuilder heap;

    static void record(ThreadReference th, Location loc, String event, Value ret) throws Exception {
        if (event.equals("line") && !isUser(loc)) return;
        drain();
        heap = new StringBuilder();
        seen.clear();
        StringBuilder fs = new StringBuilder();
        List<StackFrame> frames = th.frames();
        int line = loc.lineNumber();
        boolean first = true, outer = true;
        for (int i = frames.size() - 1; i >= 0; i--) {
            StackFrame f = frames.get(i);
            Location l = f.location();
            if (!isUser(l)) continue;
            if (event.equals("exception")) line = l.lineNumber();
            Method m = l.method();
            String name = m.name().equals("<init>") ? "new " + simple(l.declaringType().name()) : m.name().startsWith("lambda$") ? "lambda" : m.name();
            if (!first) fs.append(',');
            first = false;
            fs.append("{\"name\":"); str(fs, name);
            fs.append(",\"line\":").append(l.lineNumber()).append(",\"vars\":[");
            boolean fv = true;
            if (outer) {
                for (String cn : userClasses) for (ReferenceType t : vm.classesByName(cn)) {
                    if (!t.isInitialized()) continue;
                    for (Field g : t.fields()) {
                        if (!g.isStatic() || g.isSynthetic() || g.isEnumConstant()) continue;
                        fv = var(fs, fv, userClasses.size() > 1 ? simple(cn) + "." + g.name() : g.name(), t.getValue(g));
                    }
                }
                outer = false;
            }
            ObjectReference self = m.isStatic() ? null : f.thisObject();
            if (self != null) fv = var(fs, fv, "this", self);
            try {
                List<LocalVariable> vs = f.visibleVariables();
                Map<LocalVariable, Value> vals = f.getValues(vs);
                for (LocalVariable v : vs) {
                    if (m.name().equals("main") && v.isArgument()) continue;
                    fv = var(fs, fv, v.name(), vals.get(v));
                }
            } catch (AbsentInformationException ignored) {}
            fs.append("]}");
        }
        if (first) return;
        if (steps++ > 0) out.append(',');
        out.append("{\"line\":").append(line).append(",\"event\":\"").append(event).append("\",\"frames\":[").append(fs).append("],\"out\":");
        str(out, takeOut());
        if (ret != null || event.equals("return")) { out.append(",\"ret\":"); enc(out, ret, 0); }
        out.append(",\"heap\":{").append(heap).append("}}");
    }

    static boolean var(StringBuilder sb, boolean first, String name, Value v) {
        if (!first) sb.append(',');
        sb.append('['); str(sb, name); sb.append(','); enc(sb, v, 0); sb.append(']');
        return false;
    }

    static String simple(String n) { return n.substring(Math.max(n.lastIndexOf('.'), n.lastIndexOf('$')) + 1); }

    static void prim(StringBuilder sb, String k, String v) { sb.append("{\"k\":\"").append(k).append("\",\"v\":"); str(sb, v); sb.append('}'); }

    static final Map<String, Map<String, Field>> fieldCache = new HashMap<>();

    static Value field(ObjectReference o, String name) {
        ReferenceType t = o.referenceType();
        Map<String, Field> m = fieldCache.computeIfAbsent(t.name(), k -> {
            Map<String, Field> r = new HashMap<>();
            for (Field f : t.allFields()) r.putIfAbsent(f.name(), f);
            return r;
        });
        Field f = m.get(name);
        return f == null ? null : o.getValue(f);
    }
    static int intf(ObjectReference o, String n) { return field(o, n) instanceof PrimitiveValue p ? p.intValue() : 0; }
    static ObjectReference ref(ObjectReference o, String n) { return (ObjectReference) field(o, n); }

    static void enc(StringBuilder sb, Value v, int depth) {
        if (v == null) { prim(sb, "0", "null"); return; }
        if (v instanceof BooleanValue) { prim(sb, "b", v.toString()); return; }
        if (v instanceof CharValue c) { prim(sb, "s", String.valueOf(c.value())); return; }
        if (v instanceof PrimitiveValue) { prim(sb, "n", v.toString()); return; }
        if (v instanceof StringReference s) { String t = s.value(); prim(sb, "s", t.length() > 200 ? t.substring(0, 200) + "…" : t); return; }
        if (!(v instanceof ObjectReference o)) { prim(sb, "0", "void"); return; }
        String type = o.referenceType().name();
        switch (type) {
            case "java.lang.Integer", "java.lang.Long", "java.lang.Double", "java.lang.Float", "java.lang.Short", "java.lang.Byte", "java.lang.Character", "java.lang.Boolean" -> { enc(sb, field(o, "value"), depth); return; }
            case "java.lang.StringBuilder", "java.lang.StringBuffer" -> {
                ArrayReference arr = (ArrayReference) field(o, "value");
                int n = Math.min(intf(o, "count"), 200), w = intf(o, "coder") == 0 ? 1 : 2;
                byte[] b = new byte[n * w];
                if (n > 0) { List<Value> vs = arr.getValues(0, n * w); for (int i = 0; i < b.length; i++) b[i] = ((ByteValue) vs.get(i)).value(); }
                prim(sb, "s", new String(b, w == 1 ? StandardCharsets.ISO_8859_1 : StandardCharsets.UTF_16LE));
                return;
            }
        }
        if (type.contains("$$Lambda")) { prim(sb, "f", "lambda"); return; }
        if (o.referenceType() instanceof ClassType ct && ct.isEnum()) { enc(sb, field(o, "name"), depth); return; }
        long id = o.uniqueID();
        if (seen.containsKey(id)) { sb.append("{\"r\":\"").append(id).append("\"}"); return; }
        String kind;
        List<Value[]> items = new ArrayList<>();
        List<String> names = null;
        int size = 0;
        boolean lib = false;
        for (String l : LIB) lib |= type.startsWith(l.substring(0, l.length() - 1));
        if (o instanceof ArrayReference ar) {
            kind = "list"; size = ar.length();
            if (size > 0) for (Value x : ar.getValues(0, Math.min(size, MAX_ITEMS))) items.add(new Value[]{x});
            type = simple(type.replace("[]", "")) + type.replaceAll("[^\\[\\]]", "");
        } else if (lib) {
            kind = collection(o, type, items);
            if (kind == null) { prim(sb, "f", "<" + simple(type) + ">"); return; }
            size = items.size();
            if (size > MAX_ITEMS) items = items.subList(0, MAX_ITEMS);
            type = simple(type);
        } else {
            kind = "obj"; names = new ArrayList<>();
            List<Field> fl = new ArrayList<>();
            for (Field f : o.referenceType().allFields()) if (!f.isStatic() && !f.isSynthetic()) fl.add(f);
            Map<Field, Value> vals = o.getValues(fl);
            for (Field f : fl) { names.add(f.name()); items.add(new Value[]{vals.get(f)}); }
            type = simple(type);
        }
        if (seen.size() >= MAX_OBJS || depth > 200) { prim(sb, "f", "…"); return; }
        seen.put(id, 1);
        StringBuilder me = new StringBuilder();
        me.append('"').append(id).append("\":{\"type\":"); str(me, type);
        me.append(",\"kind\":\"").append(kind).append("\",\"size\":").append(size).append(",\"items\":[");
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) me.append(',');
            Value[] it = items.get(i);
            if (names != null) { me.append('['); str(me, names.get(i)); me.append(','); enc(me, it[0], depth + 1); me.append(']'); }
            else if (it.length == 2) { me.append('['); enc(me, it[0], depth + 1); me.append(','); enc(me, it[1], depth + 1); me.append(']'); }
            else enc(me, it[0], depth + 1);
        }
        me.append("]}");
        if (heap.length() > 0) heap.append(',');
        heap.append(me);
        sb.append("{\"r\":\"").append(id).append("\"}");
    }

    static void arr(ArrayReference a, int from, int n, List<Value[]> to) {
        if (a != null && n > 0) for (Value v : a.getValues(from, n)) to.add(new Value[]{v});
    }

    static String collection(ObjectReference o, String type, List<Value[]> to) {
        switch (type) {
            case "java.util.ArrayList" -> { arr((ArrayReference) field(o, "elementData"), 0, intf(o, "size"), to); return "list"; }
            case "java.util.Stack", "java.util.Vector" -> { arr((ArrayReference) field(o, "elementData"), 0, intf(o, "elementCount"), to); return "list"; }
            case "java.util.PriorityQueue" -> { arr((ArrayReference) field(o, "queue"), 0, intf(o, "size"), to); return "list"; }
            case "java.util.Arrays$ArrayList" -> { ArrayReference r = (ArrayReference) field(o, "a"); arr(r, 0, r.length(), to); return "list"; }
            case "java.util.ImmutableCollections$ListN" -> { ArrayReference r = (ArrayReference) field(o, "elements"); arr(r, 0, r.length(), to); return "list"; }
            case "java.util.ImmutableCollections$List12" -> {
                to.add(new Value[]{field(o, "e0")});
                Value e1 = field(o, "e1");
                if (e1 != null && !e1.type().name().equals("java.lang.Object")) to.add(new Value[]{e1});
                return "list";
            }
            case "java.util.ArrayDeque" -> {
                ArrayReference r = (ArrayReference) field(o, "elements");
                int h = intf(o, "head"), t = intf(o, "tail"), n = r.length();
                for (int i = h; i != t; i = (i + 1) % n) to.add(new Value[]{r.getValue(i)});
                return "list";
            }
            case "java.util.LinkedList" -> {
                for (ObjectReference n = ref(o, "first"); n != null && to.size() <= MAX_ITEMS; n = ref(n, "next")) to.add(new Value[]{field(n, "item")});
                return "list";
            }
            case "java.util.HashMap" -> { hash(o, to); return "map"; }
            case "java.util.LinkedHashMap" -> {
                for (ObjectReference n = ref(o, "head"); n != null && to.size() <= MAX_ITEMS; n = ref(n, "after")) to.add(new Value[]{field(n, "key"), field(n, "value")});
                return "map";
            }
            case "java.util.TreeMap" -> { tree(ref(o, "root"), to); return "map"; }
            case "java.util.HashSet", "java.util.LinkedHashSet", "java.util.TreeSet" -> {
                ObjectReference m = ref(o, type.endsWith("TreeSet") ? "m" : "map");
                if (m == null) return "set";
                List<Value[]> t = new ArrayList<>();
                collection(m, m.referenceType().name(), t);
                for (Value[] e : t) to.add(new Value[]{e[0]});
                return "set";
            }
        }
        return null;
    }

    static void hash(ObjectReference o, List<Value[]> to) {
        ArrayReference t = (ArrayReference) field(o, "table");
        if (t == null) return;
        for (Value b : t.getValues())
            for (ObjectReference n = (ObjectReference) b; n != null && to.size() <= MAX_ITEMS; n = ref(n, "next")) to.add(new Value[]{field(n, "key"), field(n, "value")});
    }

    static void tree(ObjectReference n, List<Value[]> to) {
        if (n == null || to.size() > MAX_ITEMS) return;
        tree(ref(n, "left"), to);
        to.add(new Value[]{field(n, "key"), field(n, "value")});
        tree(ref(n, "right"), to);
    }

    static void str(StringBuilder sb, String s) {
        if (s == null) { sb.append("null"); return; }
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') sb.append('\\').append(c);
            else if (c < 32 || c > 126) sb.append(String.format("\\u%04x", (int) c));
            else sb.append(c);
        }
        sb.append('"');
    }
}
