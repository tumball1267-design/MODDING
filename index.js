/* dump_cs.js — portable IL2CPP dumper, Frida Gadget 17.x, all Android ABIs
 * Targets: arm64-v8a, armeabi-v7a, x86, x86_64
 * Author: Forge
 */

/* ==================== CONFIG ==================== */
var ENABLE = true;
var PKG = "vax.javax.nova";
var TARGET_LIB = "liblogic.so";
var MAX_ATTEMPTS = 120;
var POLL_INTERVAL_MS = 1000;
var SETTLE_ATTEMPTS = 5;
var DUMP_GAME_ASSEMBLIES_FIRST = true;
var ONLY_GAME_ASSEMBLIES = false;
/* ================================================ */

function log(msg) { console.log("[dump_cs] " + msg); }

var ARCH = Process.arch;                 // arm64 | arm | ia32 | x64
var PTR_SIZE = Process.pointerSize;      // 4 | 8
var IS_ARM32 = ARCH === "arm";
var IS_64BIT = PTR_SIZE === 8;

/* ---------- Export resolution (Frida 17 safe) ---------- */
var symbolCache = null;

function findExport(lib, name) {
    // Frida 17: findExportByName on Module instance
    try {
        if (typeof lib.findExportByName === "function") {
            var p = lib.findExportByName(name);
            if (p !== null) return p;
        }
    } catch (e) {}

    // Fallback: enumerateSymbols (some builds strip direct lookup)
    if (symbolCache === null) {
        symbolCache = {};
        try {
            lib.enumerateSymbols().forEach(function (s) {
                if (s.type !== "function") return;
                if (s.name.indexOf("il2cpp_") !== 0) return;
                if (s.address.isNull()) return;
                symbolCache[s.name] = s.address;
            });
        } catch (e) {
            // enumerateSymbols may be absent on stripped builds — leave cache empty
        }
    }
    return symbolCache[name] || null;
}

var API = {
    domain_get: ["pointer", []],
    domain_get_assemblies: ["pointer", ["pointer", "pointer"]],
    thread_attach: ["pointer", ["pointer"]],
    thread_detach: ["void", ["pointer"]],
    free: ["void", ["pointer"]],
    assembly_get_image: ["pointer", ["pointer"]],
    image_get_name: ["pointer", ["pointer"]],
    image_get_class_count: ["size_t", ["pointer"]],
    image_get_class: ["pointer", ["pointer", "size_t"]],
    class_get_name: ["pointer", ["pointer"]],
    class_get_namespace: ["pointer", ["pointer"]],
    class_get_parent: ["pointer", ["pointer"]],
    class_get_flags: ["int", ["pointer"]],
    class_is_enum: ["bool", ["pointer"]],
    class_is_valuetype: ["bool", ["pointer"]],
    class_get_fields: ["pointer", ["pointer", "pointer"]],
    class_get_methods: ["pointer", ["pointer", "pointer"]],
    class_get_properties: ["pointer", ["pointer", "pointer"]],
    field_get_name: ["pointer", ["pointer"]],
    field_get_type: ["pointer", ["pointer"]],
    field_get_offset: ["size_t", ["pointer"]],
    field_get_flags: ["int", ["pointer"]],
    field_static_get_value: ["void", ["pointer", "pointer"]],
    method_get_name: ["pointer", ["pointer"]],
    method_get_flags: ["uint32", ["pointer", "pointer"]],
    method_get_param_count: ["uint32", ["pointer"]],
    method_get_param: ["pointer", ["pointer", "uint32"]],
    method_get_param_name: ["pointer", ["pointer", "uint32"]],
    method_get_return_type: ["pointer", ["pointer"]],
    property_get_name: ["pointer", ["pointer"]],
    property_get_get_method: ["pointer", ["pointer"]],
    property_get_set_method: ["pointer", ["pointer"]],
    type_get_name: ["pointer", ["pointer"]]
};

var REQUIRED = [
    "domain_get", "domain_get_assemblies", "thread_attach",
    "assembly_get_image", "image_get_name", "image_get_class_count", "image_get_class",
    "class_get_name", "class_get_namespace", "type_get_name"
];

function loadApi(lib) {
    var il2cpp = {};
    var missing = [];
    Object.keys(API).forEach(function (key) {
        var addr = findExport(lib, "il2cpp_" + key);
        if (addr !== null) {
            il2cpp[key] = new NativeFunction(addr, API[key][0], API[key][1], { exceptions: "steal" });
        } else if (REQUIRED.indexOf(key) !== -1) {
            missing.push("il2cpp_" + key);
        }
    });
    return { il2cpp: il2cpp, missing: missing };
}

/* ---------- Read helpers ---------- */
function readStr(p) {
    if (!p || p.isNull()) return "";
    try { return p.readUtf8String() || ""; } catch (e) { return "(invalid)"; }
}

function freeIfOwned(il2cpp, p) {
    if (il2cpp.free && p && !p.isNull()) {
        try { il2cpp.free(p); } catch (e) {}
    }
}

var TYPE_MAP = {
    "System.Void": "void", "System.Boolean": "bool", "System.Byte": "byte",
    "System.SByte": "sbyte", "System.Char": "char", "System.Decimal": "decimal",
    "System.Double": "double", "System.Single": "float", "System.Int32": "int",
    "System.UInt32": "uint", "System.Int64": "long", "System.UInt64": "ulong",
    "System.Object": "object", "System.Int16": "short", "System.UInt16": "ushort",
    "System.String": "string"
};

function typeName(il2cpp, typePtr) {
    if (!typePtr || typePtr.isNull()) return "void";
    var p = il2cpp.type_get_name(typePtr);
    var raw = readStr(p);
    freeIfOwned(il2cpp, p);
    return TYPE_MAP[raw] || raw.replace(/^System\./, "") || "object";
}

function genericName(name) {
    var m = name.match(/^(.+)`(\d+)$/);
    if (!m) return name;
    var params = [];
    for (var i = 1; i <= Number(m[2]); i++) params.push("T" + i);
    return m[1] + "<" + params.join(", ") + ">";
}

var ACCESS = ["internal", "private", "private protected", "internal",
              "protected", "protected internal", "public", "internal"];

function methodModifiers(flags) {
    var mods = [ACCESS[flags & 7]];
    if (flags & 0x10) mods.push("static");
    if (flags & 0x400) mods.push("abstract");
    else if (flags & 0x40) mods.push((flags & 0x20) ? "sealed override" : "virtual");
    return mods.join(" ");
}

function fieldModifiers(flags) {
    var mods = [ACCESS[flags & 7]];
    if (flags & 0x40) mods.push("const");
    else {
        if (flags & 0x10) mods.push("static");
        if (flags & 0x20) mods.push("readonly");
    }
    return mods.join(" ");
}

function classDecl(il2cpp, klass, isEnum) {
    var flags = il2cpp.class_get_flags ? il2cpp.class_get_flags(klass) : 0;
    var vis = flags & 7;
    var out = (vis === 1 || vis === 2) ? "public " : "internal ";
    if (isEnum) return out + "enum ";
    if (il2cpp.class_is_valuetype && il2cpp.class_is_valuetype(klass)) return out + "struct ";
    if (flags & 0x20) return out + "interface ";
    if ((flags & 0x80) && (flags & 0x100)) return out + "static class ";
    if (flags & 0x80) return out + "abstract class ";
    if (flags & 0x100) return out + "sealed class ";
    return out + "class ";
}

/* RVA of first MethodInfo pointer. Thumb bit masked only on 32-bit ARM. */
function methodRva(method, lib) {
    try {
        var fn = method.readPointer();
        var end = lib.base.add(lib.size);
        if (!fn.isNull() && fn.compare(lib.base) >= 0 && fn.compare(end) < 0) {
            if (IS_ARM32) fn = fn.and(ptr(1).not());
            return "0x" + fn.sub(lib.base).toString(16).toUpperCase();
        }
    } catch (e) {}
    return "0x0";
}

/* Writable paths, ordered by API-level reliability.
 * /data/data/<pkg> works without scoped-storage friction on all ABIs.
 * /sdcard is tried first for convenience when available.
 */
function openDumpFile() {
    var stamp = Date.now();
    var paths = [
        "/storage/emulated/0/Download/" + PKG + "_dump.cs",
        "/storage/emulated/0/Download/" + PKG + "_dump_" + stamp + ".cs",
        "/sdcard/Download/" + PKG + "_dump_" + stamp + ".cs",
        "/sdcard/Android/data/" + PKG + "/files/" + PKG + "_dump.cs",
        "/storage/emulated/0/Android/data/" + PKG + "/files/" + PKG + "_dump.cs",
        "/data/data/" + PKG + "/files/" + PKG + "_dump.cs",
        "/data/local/tmp/" + PKG + "_dump.cs"
    ];
    var lastErr = "no path";
    for (var i = 0; i < paths.length; i++) {
        try {
            var f = new File(paths[i], "w");
            return { file: f, path: paths[i] };
        } catch (e) {
            lastErr = e.message;
        }
    }
    throw new Error("Tidak ada path yang bisa ditulis: " + lastErr);
}

/* Enum value buffer must match base width or adjacent reads corrupt on LE ARM */
function readEnumValue(il2cpp, field, base) {
    if (!il2cpp.field_static_get_value) return "";
    var readers = {
        byte:   { size: 1, fn: "readU8"  },
        sbyte:  { size: 1, fn: "readS8"  },
        short:  { size: 2, fn: "readS16" },
        ushort: { size: 2, fn: "readU16" },
        "int":  { size: 4, fn: "readS32" },
        uint:   { size: 4, fn: "readU32" },
        long:   { size: 8, fn: "readS64" },
        ulong:  { size: 8, fn: "readU64" }
    };
    var spec = readers[base] || readers["int"];
    var buf = Memory.alloc(8);
    buf.writeU64(0);
    try {
        il2cpp.field_static_get_value(field, buf);
        return " = " + buf[spec.fn]();
    } catch (e) {
        return "";
    }
}

/* ---------- Dump ---------- */
function dumpClass(il2cpp, lib, klass, imageName, out) {
    var isEnum = !!(il2cpp.class_is_enum && il2cpp.class_is_enum(klass));
    var parent = il2cpp.class_get_parent ? il2cpp.class_get_parent(klass) : NULL;
    var parentName = parent.isNull() ? "" : " : " + genericName(readStr(il2cpp.class_get_name(parent)));

    out.push("\n// DLL: " + imageName +
        "\n// Namespace: " + readStr(il2cpp.class_get_namespace(klass)) + "\n" +
        classDecl(il2cpp, klass, isEnum) +
        genericName(readStr(il2cpp.class_get_name(klass))) + parentName + "\n{\n");

    var iter = Memory.alloc(PTR_SIZE);

    if (il2cpp.class_get_fields && il2cpp.field_get_name && il2cpp.field_get_type) {
        out.push("\t// Fields\n");
        iter.writePointer(NULL);
        var enumBase = "int";
        var field;
        while (!(field = il2cpp.class_get_fields(klass, iter)).isNull()) {
            var fName = readStr(il2cpp.field_get_name(field));
            var fType = typeName(il2cpp, il2cpp.field_get_type(field));
            var fFlags = il2cpp.field_get_flags ? il2cpp.field_get_flags(field) : 0;
            var fOff = il2cpp.field_get_offset ? Number(il2cpp.field_get_offset(field)) : 0;
            var value = "";
            if (isEnum && fName === "value__") enumBase = fType;
            if (isEnum && (fFlags & 0x40)) value = readEnumValue(il2cpp, field, enumBase);
            out.push("\t" + fieldModifiers(fFlags) + " " + fType + " " + fName + value +
                "; // 0x" + fOff.toString(16).toUpperCase() + "\n");
        }
    }

    if (!isEnum && il2cpp.class_get_properties && il2cpp.property_get_name &&
        il2cpp.property_get_get_method && il2cpp.property_get_set_method) {
        out.push("\n\t// Properties\n");
        iter.writePointer(NULL);
        var prop;
        while (!(prop = il2cpp.class_get_properties(klass, iter)).isNull()) {
            var getter = il2cpp.property_get_get_method(prop);
            var setter = il2cpp.property_get_set_method(prop);
            var pType = "unknown";
            if (!getter.isNull() && il2cpp.method_get_return_type) {
                pType = typeName(il2cpp, il2cpp.method_get_return_type(getter));
            } else if (!setter.isNull() && il2cpp.method_get_param && il2cpp.method_get_param_count) {
                var n = il2cpp.method_get_param_count(setter);
                if (n > 0) pType = typeName(il2cpp, il2cpp.method_get_param(setter, n - 1));
            }
            out.push("\t" + pType + " " + readStr(il2cpp.property_get_name(prop)) + " { " +
                (getter.isNull() ? "" : "get; ") +
                (setter.isNull() ? "" : "set; ") + "}\n");
        }
    }

    if (!isEnum && il2cpp.class_get_methods && il2cpp.method_get_name) {
        out.push("\n\t// Methods\n");
        iter.writePointer(NULL);
        var iflags = Memory.alloc(4);
        var method;
        while (!(method = il2cpp.class_get_methods(klass, iter)).isNull()) {
            var params = [];
            var count = il2cpp.method_get_param_count ? il2cpp.method_get_param_count(method) : 0;
            for (var k = 0; k < count; k++) {
                var pt = il2cpp.method_get_param
                    ? typeName(il2cpp, il2cpp.method_get_param(method, k))
                    : "object";
                var pn = il2cpp.method_get_param_name
                    ? readStr(il2cpp.method_get_param_name(method, k))
                    : "";
                params.push(pt + " " + (pn || "p" + k));
            }
            var ret = il2cpp.method_get_return_type
                ? typeName(il2cpp, il2cpp.method_get_return_type(method))
                : "void";
            var mods = il2cpp.method_get_flags
                ? methodModifiers(il2cpp.method_get_flags(method, iflags))
                : "";
            out.push("\t" + mods + " " + ret + " " + readStr(il2cpp.method_get_name(method)) +
                "(" + params.join(", ") + "); // " + methodRva(method, lib) + "\n");
        }
    }
    out.push("}\n");
}

function runDump(il2cpp, lib, images) {
    var started = Date.now();
    var isGame = function (i) { return i.name.toLowerCase().indexOf("assembly-csharp") !== -1; };
    var game = images.filter(isGame);
    var others = images.filter(function (i) { return !isGame(i); });
    var list = ONLY_GAME_ASSEMBLIES
        ? game
        : (DUMP_GAME_ASSEMBLIES_FIRST ? game.concat(others) : images);

    var total = list.reduce(function (s, i) { return s + i.classCount; }, 0);
    var target = openDumpFile();
    var done = 0;
    var failed = 0;
    var out = [];
    log("[" + ARCH + "/" + PTR_SIZE * 8 + "bit] mulai dump: " +
        total + " class, " + list.length + " DLL -> " + target.path);

    function flush() {
        if (out.length === 0) return;
        target.file.write(out.join(""));
        target.file.flush();
        out = [];
    }

    try {
        list.forEach(function (img, index) {
            out.push("\n// ===== Image " + index + ": " + img.name +
                " (" + img.classCount + " classes) =====\n");
            for (var j = 0; j < img.classCount; j++) {
                try {
                    var klass = il2cpp.image_get_class(img.handle, j);
                    if (!klass.isNull()) {
                        var part = [];
                        dumpClass(il2cpp, lib, klass, img.name, part);
                        out.push(part.join(""));
                    }
                } catch (e) {
                    failed++;
                }
                done++;
                if (out.length >= 100) flush();
                if (done % 500 === 0 || done === total) {
                    log(Math.floor(done * 100 / total) + "% (" + done + "/" + total + ")");
                }
            }
        });
    } finally {
        flush();
        target.file.close();
    }
    log("SELESAI dalam " + Math.round((Date.now() - started) / 1000) +
        "s, gagal: " + failed + " class");
    log("File: " + target.path);
}

/* ---------- Wait for lib + runtime ---------- */
function startDumper() {
    var attempt = 0;
    var seen = 0;

    function tick() {
        attempt++;
        try {
            var lib = Process.findModuleByName(TARGET_LIB);
            if (lib === null) {
                if (attempt % 10 === 1) log("Menunggu " + TARGET_LIB + " ...");
                return retry();
            }
            if (++seen <= SETTLE_ATTEMPTS) return retry();

            var api = loadApi(lib);
            if (api.missing.length > 0) {
                log("Export tidak ditemukan di " + lib.name + ": " + api.missing.join(", "));
                log("Nama export kemungkinan di-strip/diubah; dump dihentikan.");
                return;
            }
            var il2cpp = api.il2cpp;
            var domain = il2cpp.domain_get();
            if (domain.isNull()) return retry();

            var thread = il2cpp.thread_attach(domain);
            try {
                var sizePtr = Memory.alloc(PTR_SIZE);
                sizePtr.writePointer(NULL);
                var assemblies = il2cpp.domain_get_assemblies(domain, sizePtr);
                // size_t: read full pointer width, not toUInt32 (breaks >4GB arm64 counts)
                var count = Number(sizePtr.readPointer());
                if (assemblies.isNull() || count === 0) return retry();

                var images = [];
                for (var i = 0; i < count; i++) {
                    var assembly = assemblies.add(i * PTR_SIZE).readPointer();
                    if (assembly.isNull()) continue;
                    var handle = il2cpp.assembly_get_image(assembly);
                    if (handle.isNull()) continue;
                    images.push({
                        handle: handle,
                        name: readStr(il2cpp.image_get_name(handle)),
                        classCount: Number(il2cpp.image_get_class_count(handle))
                    });
                }
                runDump(il2cpp, lib, images);
            } finally {
                if (il2cpp.thread_detach) il2cpp.thread_detach(thread);
            }
        } catch (e) {
            log("Error: " + e.message + "\n" + e.stack);
        }
    }

    function retry() {
        if (attempt >= MAX_ATTEMPTS) return log("Timeout setelah " + attempt + " percobaan.");
        setTimeout(tick, POLL_INTERVAL_MS);
    }

    setTimeout(tick, POLL_INTERVAL_MS);
}

if (ENABLE) startDumper();
else log("Nonaktif (ENABLE = false)");