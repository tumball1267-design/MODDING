import Java from "frida-java-bridge";

/* ============================================================
   CONFIG
============================================================ */
const CONFIG = { library: "liblogic.so", initialDelay: 3000, retryInterval: 2000, maxRetries: 60 };

const ESP_CONFIG = {
    enabled: true, Player: true,
    Line: true, Box: true, Name: true, Distance: true, HealthBar: true,
    Bush: true, Arrow: true,
    SkillCD: true, HeadY: 2.0, drawInterval: 80
};

const CD_SLOTS = [10, 20, 30, 40];
const CD_SPELL_IGNORE = [20010];
const CAM_CONFIG = { enabled: true, zoom: true, zoomValue: 55.0 };

const RETRI_CONFIG = {
    enabled: true, On: true, SkillId: 20020, Damage: 2000, DamageMax: 3000,
    AutoLevel: true, Range: 8.0, All: false, Targets: { 2002: true, 2003: true }
};

const DETECT = { popupSuppress: true, antiCheatSuppress: true, afkSuppress: true,
    diagnosticsSuppress: true, reconnectSuppress: true, kickPlayerBlock: true };
const DESYNC_CONFIG = { enabled: true, disableModule: true, clearIsDesynced: true,
    clearInterval: 1500, killSwitch: true, forceHashMatch: true };
const OFFLINE_CONFIG = { enabled: true, clearInterval: 500 };
const ACCOUNT_CONFIG = { enabled: true, bypassBanLogin: true, bypassShark: true,
    bypassNetEase: true, bypassAccountFlag: true, bypassCheckAccount: true, bypassLibVerify: true };
const SKIN_CONFIG = { enabled: true, battleSkin: true,
    bypassBan: true, rememberDedupMs: 5000, sendThrottleMs: 1500,
    popupBlock: true, popupSkinFailed: true, popupMd5: true, popupMapping: true };
const SKIN_POPUP_KEYS = ["popupBlock","popupSkinFailed","popupMd5","popupMapping"];

/* ==== NEW: fitur tambahan ==== */
const ONEHIT_CONFIG = {
    enabled: true, damage: 999999,
    onlyOnPlayer: true, applyToMonsters: true, applyToHeroes: true,
    reapplyMs: 500
};
const FRANCO_CONFIG = {
    enabled: true, hookSkillId: 20020, hookRange: 12.0, minRange: 3.0,
    preferLowHp: true, pullToSelf: true, autoCast: true
};
const KIMMY_CONFIG = {
    enabled: true, heroIds: [50, 10050],
    sequence: [20, 10, 0, 20], tickMs: 120,
    basicBetween: true, minRange: 2.5, maxRange: 11.0
};
const LING_CONFIG = {
    enabled: true, heroIds: [97, 10097],
    sequence: [10, 10, 20, 10, 0, 30], tickMs: 90,
    minRange: 2.0, maxRange: 9.0,
    prioritizeSquishy: true, ultOnLowHpPct: 35
};
const MANA_CONFIG = {
    enabled: true, hookAllHeroes: true,
    zeroCost: true, refillEvery: 250, refillValue: 9999
};

/* ============================================================
   PROC + LOG
============================================================ */
const PROC = Process;
if (!PROC.__ML_PATCH_HOOKS__) PROC.__ML_PATCH_HOOKS__ = {};
if (!PROC.__ML_PATCH_STARTED__) PROC.__ML_PATCH_STARTED__ = false;
if (!PROC.__ML_PATCH_READY__) PROC.__ML_PATCH_READY__ = false;

const LOG_BASENAME = "ml-patch-" + Process.id + ".log";
const LOG_CANDIDATES = [
    "/storage/emulated/0/Android/data/top.nativex.blackboxa/files/blackbox/storage/emulated/0/log/" + LOG_BASENAME,
    "/storage/emulated/0/Android/data/vax.javax.nova/files/log/" + LOG_BASENAME,
    "/sdcard/" + LOG_BASENAME,
    "/data/local/tmp/" + LOG_BASENAME
];
let logFile = null, logTried = 0;
const logPending = [];
let logBuffer = [];

function flushLog() {
    if (!logFile || !logBuffer.length) return;
    const chunk = logBuffer.join("");
    logBuffer = [];
    try { logFile.write(chunk); logFile.flush(); } catch (e) {}
}
const LOG_SYNC_UNTIL = Date.now() + 120000;
function openLogFile() {
    if (logFile) return true;
    if (logTried++ > 20) return false;
    for (const path of LOG_CANDIDATES) {
        try {
            const f = new File(path, "a");
            f.write("\n===== sesi " + new Date().toISOString() + " pid=" + Process.id + " =====\n");
            for (const l of logPending.splice(0)) f.write(l);
            f.flush(); logFile = f;
            return true;
        } catch (e) {}
    }
    return false;
}
function writeLog(level, m) {
    const line = new Date().toISOString() + " [" + level + "] " + m + "\n";
    if (!logFile && !openLogFile()) {
        logPending.push(line);
        if (logPending.length > 200) logPending.shift();
        return;
    }
    logBuffer.push(line);
    if (logBuffer.length > 500) logBuffer.shift();
    if (Date.now() < LOG_SYNC_UNTIL) flushLog();
}
function log(m) { try { console.log("[PATCH] " + m); } catch (e) {} writeLog("INFO", m); }
function error(m) { try { console.error("[PATCH ERROR] " + m); } catch (e) {} writeLog("ERROR", m); }
openLogFile();
setInterval(flushLog, 1000);

for (const p of LOG_CANDIDATES) {
    try {
        const t = File.readAllText(p.replace(LOG_BASENAME, "menu-settings.json"));
        if (!t) continue;
        const st = JSON.parse(t);
        if (typeof st.skinUnlock === "boolean") SKIN_CONFIG.enabled = st.skinUnlock;
        if (typeof st.battleSkin === "boolean") SKIN_CONFIG.battleSkin = st.battleSkin;
        for (const k of SKIN_POPUP_KEYS) if (typeof st["skinPop_"+k] === "boolean") SKIN_CONFIG[k] = st["skinPop_"+k];
        break;
    } catch (e) {}
}

/* ============================================================
   STATE
============================================================ */
const ctx = {};
const U = { orig: {}, reg: {}, warned: {}, paramCount: null, methodFlags: null };
const SRV = { classRefs: {} };

const ESP = { cfg: Object.assign({}, ESP_CONFIG), ready: false, f: {}, warned: {},
    camMain: null, w2s: null, camW: null, camH: null, scrW: null, scrH: null, listFn: null,
    cBM: null, cSE: null, cSP: null, cCam: null,
    cdStat: { reads: 0, active: 0, t: Date.now() } };

const AIM = { cfg: { Basic: true, Spell: true, Skill1: true, Skill2: true, Skill3: true, Skill4: true,
        Target: 0, RangeFOV: 60.0 },
    hooked: false, tries: 0, cands: null, inst: null };

const RETRI = { cfg: Object.assign({}, RETRI_CONFIG), Targets: Object.assign({}, RETRI_CONFIG.Targets),
    last: 0, backoff: 0, hooked: false, state: null, fLevel: undefined, timer: null };

const CAM = { ready: false, orig: 0, timer: null, getFov: null, setFov: null };
const OV = { ready: false, pending: false, dead: false, deadCount: 0, timer: null, bmp: null, cv: null, p: null, iv: null, lastErr: "",
    flags: {}, j: null, drawBmp: null, flagSize: 0, flagGapText: 0, flagGapBase: 0, flagRing: 0, flagPad: 0, flagBox: 0, flagWarned: {} };

const DESYNC = { fields: {}, stats: { onDesync: 0, flagResets: 0, killSwitches: 0, hashForced: 0 } };
const OFFLINE = { fields: {}, timer: null };
const ACCOUNT = { stats: { banBypassed: 0, sharkCleared: 0, neteaseCleared: 0, flagCleared: 0 } };

const SUP = { popupBlocked: 0, kickBlocked: 0, acBlocked: 0, afkBlocked: 0, diagBlocked: 0,
    md5Blocked: 0, desyncFwdBlocked: 0, battleCheckBlocked: 0, reconnectBlocked: 0, disconnectBlocked: 0,
    ishowBlocked: 0, skinPopupBlocked: 0 };

const SKIN = { warned: {}, byHero: {}, hero: 0, skin: 0,
    newSkin: null, skinHero: null, selfHero: null, realCheck: false,
    bpf: [], bpfPreferred: null, recent: {}, ownedCache: {},
    stats: { remembered: 0, sentDefault: 0, applied: 0, banOverrides: 0 } };

const ISHOW_BLOCK_INDEX = new Set([122, 123, 124, 197, 259, 270, 366, 385, 393]);
const ISHOW_BLOCK_EGE = new Set([...ISHOW_BLOCK_INDEX].map(v => v + 19982));
const LOGTYPE_SKIN = 67;
const LOGTYPE_MD5  = 66;

/* ============================================================
   IL2CPP HELPERS
============================================================ */
function cstr(s) { return Memory.allocUtf8String(s); }
function getExport(lib, name) {
    const a = lib.findExportByName(name);
    if (!a || a.isNull()) throw new Error("Missing: " + name);
    return a;
}
function initializeAPI(lib) {
    const api = {};
    const nf = (n, r, a) => new NativeFunction(getExport(lib, n), r, a);
    api.domainGet = nf("il2cpp_domain_get", "pointer", []);
    api.threadAttach = nf("il2cpp_thread_attach", "pointer", ["pointer"]);
    api.domainGetAssemblies = nf("il2cpp_domain_get_assemblies", "pointer", ["pointer", "pointer"]);
    api.assemblyGetImage = nf("il2cpp_assembly_get_image", "pointer", ["pointer"]);
    api.imageGetClassCount = nf("il2cpp_image_get_class_count", "pointer", ["pointer"]);
    api.imageGetClass = nf("il2cpp_image_get_class", "pointer", ["pointer", "pointer"]);
    api.classGetName = nf("il2cpp_class_get_name", "pointer", ["pointer"]);
    api.classGetMethod = nf("il2cpp_class_get_method_from_name", "pointer", ["pointer", "pointer", "int"]);
    api.classGetField = nf("il2cpp_class_get_field_from_name", "pointer", ["pointer", "pointer"]);
    api.fieldGetOffset = nf("il2cpp_field_get_offset", "int", ["pointer"]);
    api.fieldStaticGet = nf("il2cpp_field_static_get_value", "void", ["pointer", "pointer"]);
    try { api.fieldStaticSet = nf("il2cpp_field_static_set_value", "void", ["pointer", "pointer"]); } catch (e) { api.fieldStaticSet = null; }
    try { api.stringNew = nf("il2cpp_string_new", "pointer", ["pointer"]); } catch (e) {}
    try { api.objectGetClass = nf("il2cpp_object_get_class", "pointer", ["pointer"]); } catch (e) {}
    return api;
}
function attachThread() { try { ctx.api.threadAttach(ctx.api.domainGet()); } catch (e) {} }
function getField(klass, name) {
    if (!klass) return null;
    try {
        const f = ctx.api.classGetField(klass, cstr(name));
        if (f.isNull()) return null;
        return { info: f, offset: ctx.api.fieldGetOffset(f) };
    } catch (e) { return null; }
}
function getMethodPtr(klass, name, argc) {
    if (!klass) return null;
    try {
        const m = ctx.api.classGetMethod(klass, cstr(name), argc);
        if (m.isNull()) return null;
        return m.readPointer();
    } catch (e) { return null; }
}
function findClassesAll(names) {
    const found = {}; names.forEach(n => { found[n] = []; });
    try {
        attachThread();
        const domain = ctx.api.domainGet();
        const sizePtr = Memory.alloc(Process.pointerSize); sizePtr.writeU64(0);
        const asms = ctx.api.domainGetAssemblies(domain, sizePtr); if (asms.isNull()) return found;
        const count = sizePtr.readU32();
        for (let i = 0; i < count; i++) {
            const asm = asms.add(i * Process.pointerSize).readPointer(); if (asm.isNull()) continue;
            const img = ctx.api.assemblyGetImage(asm); if (img.isNull()) continue;
            const n = ctx.api.imageGetClassCount(img).toInt32();
            for (let c = 0; c < n; c++) {
                const klass = ctx.api.imageGetClass(img, ptr(c)); if (klass.isNull()) continue;
                const name = ctx.api.classGetName(klass).readUtf8String();
                if (found[name]) found[name].push(klass);
            }
        }
    } catch (e) {}
    return found;
}
function findMethodInfoStrict(klass, name, n) {
    if (!klass) return null;
    try { const m = ctx.api.classGetMethod(klass, cstr(name), n); return m.isNull() ? null : m; } catch (e) { return null; }
}
function findMethodInfo(klass, name, n) {
    if (!klass) return null;
    for (const argc of [n - 1, n, -1, n + 1]) {
        try { const m = ctx.api.classGetMethod(klass, cstr(name), argc); if (!m.isNull()) return m; } catch (e) {}
    }
    return null;
}
function findClass(name, verifyMethod, argc) {
    const key = name + ":" + (verifyMethod || "") + ":" + (argc === undefined ? "" : argc);
    if (SRV.classRefs[key] !== undefined) return SRV.classRefs[key];
    const C = findClassesAll([name]);
    const list = C[name] || [];
    let cls = null;
    if (verifyMethod && argc !== undefined) {
        for (const c of list) if (findMethodInfoStrict(c, verifyMethod, argc)) { cls = c; break; }
    }
    if (!cls) cls = list[0] || null;
    SRV.classRefs[key] = cls;
    return cls;
}
function pickClass(list, method) {
    for (const k of (list || [])) {
        try { if (!ctx.api.classGetMethod(k, cstr(method), -1).isNull()) return k; } catch (e) {}
    }
    return null;
}
const isB = t => t === "bool";
const ntype = t => isB(t) ? "uint8" : t;

function coerceRet(ret, r) {
    switch (ret) {
        case "void": return undefined;
        case "bool": return r ? 1 : 0;
        case "pointer": return (r instanceof NativePointer) ? r : (r ? ptr(r) : NULL);
        case "uint32": return Number(r) >>> 0;
        case "int": return Number(r) | 0;
        default: return r;
    }
}
let _emptyStrCache = null;
function emptyStr() {
    if (_emptyStrCache) return _emptyStrCache;
    try { if (ctx.api && ctx.api.stringNew) { _emptyStrCache = ctx.api.stringNew(cstr("")); return _emptyStrCache; } } catch (e) {}
    return NULL;
}

/* ============================================================
   hookIl2cpp (FIX: addrKey keying untuk U.orig)
============================================================ */
function hookIl2cpp(klass, method, ret, args, impl, label) {
    if (!klass) return false;
    const mi0 = findMethodInfo(klass, method, args.length);
    if (!mi0) return false;
    const addr = mi0.readPointer();
    const addrKey = addr.toString();
    if (U.reg[addrKey]) return true;
    if (PROC.__ML_PATCH_HOOKS__[addrKey]) { U.reg[addrKey] = PROC.__ML_PATCH_HOOKS__[addrKey]; return true; }
    const pc = U.paramCount(mi0);
    const isStatic = (U.methodFlags(mi0, NULL) & 0x10) !== 0;
    const N = args.length;
    let shift = false;
    if (isStatic && pc === N - 1) shift = true;
    else if (!((!isStatic && pc === N - 1) || (isStatic && pc === N))) return false;
    const nativeArgs = shift ? args.slice(1) : args;
    const flatTypes = [], logicalSizes = [];
    for (const t of nativeArgs) {
        if (Array.isArray(t)) { logicalSizes.push(t.length); for (const sub of t) flatTypes.push(sub); }
        else { logicalSizes.push(1); flatTypes.push(t); }
    }
    flatTypes.push("pointer");
    const ntypes = flatTypes.map(ntype);

    const expandArgs = function (logical) {
        const flat = [];
        for (let i = 0; i < nativeArgs.length; i++) {
            const t = nativeArgs[i], v = logical[i], size = logicalSizes[i];
            if (size === 1) {
                if (v === undefined || v === null) flat.push(t === "pointer" ? NULL : 0);
                else if (isB(t)) flat.push(v ? 1 : 0);
                else flat.push(v);
            } else {
                const arr = Array.isArray(v) ? v : null;
                for (let j = 0; j < size; j++) {
                    const subT = t[j]; const sv = arr ? arr[j] : 0;
                    if (isB(subT)) flat.push(sv ? 1 : 0);
                    else flat.push(sv === undefined || sv === null ? 0 : sv);
                }
            }
        }
        return flat;
    };
    let origFn;
    try { origFn = new NativeFunction(addr, ntype(ret), ntypes); } catch (e) { return false; }
    const callOrig = function (logical) {
        const flat = expandArgs(logical); flat.push(NULL);
        const r = origFn.apply(null, flat);
        return isB(ret) ? !!r : r;
    };
    /* FIX: key by addrKey — dua class bisa punya nama method sama */
    if (!U.orig[addrKey]) {
        U.orig[addrKey] = function () {
            const a = Array.prototype.slice.call(arguments);
            return callOrig(shift ? a.slice(1) : a);
        };
        if (!U.orig[method]) U.orig[method] = U.orig[addrKey];
    }
    const cb = new NativeCallback(function () {
        const a = Array.prototype.slice.call(arguments);
        const flat = a.slice(0, -1);
        const logical = [];
        let fi = 0;
        for (let i = 0; i < nativeArgs.length; i++) {
            const size = logicalSizes[i], t = nativeArgs[i];
            if (size === 1) { let v = flat[fi++]; if (isB(t)) v = !!v; logical.push(v); }
            else {
                const sub = [];
                for (let j = 0; j < size; j++) { let sv = flat[fi++]; if (isB(t[j])) sv = !!sv; sub.push(sv); }
                logical.push(sub);
            }
        }
        let called = false;
        const call = function () {
            called = true;
            const x = Array.prototype.slice.call(arguments);
            return callOrig(shift ? x.slice(1) : x);
        };
        let r;
        try { r = impl.apply(null, [call].concat(shift ? [NULL].concat(logical) : logical)); }
        catch (e) { if (!called) { try { r = callOrig(logical); } catch (e2) {} } }
        return coerceRet(ret, r);
    }, ntype(ret), ntypes);
    try { Interceptor.replace(addr, cb); try { Interceptor.flush(); } catch (e) {} }
    catch (e) { error("replace " + method + ": " + e.message); return false; }
    U.reg[addrKey] = { addr, cb };
    PROC.__ML_PATCH_HOOKS__[addrKey] = { addr, cb, label };
    return true;
}

function findClassesByMethod(method, argc) {
    const api = ctx.api;
    const domain = api.domainGet();
    api.threadAttach(domain);
    const sizePtr = Memory.alloc(Process.pointerSize); sizePtr.writeU64(0);
    const assemblies = api.domainGetAssemblies(domain, sizePtr);
    const out = [];
    if (assemblies.isNull()) return out;
    const count = sizePtr.readU32();
    const nm = cstr(method);
    for (let i = 0; i < count; i++) {
        const asm = assemblies.add(i * Process.pointerSize).readPointer(); if (asm.isNull()) continue;
        const image = api.assemblyGetImage(asm); if (image.isNull()) continue;
        const n = api.imageGetClassCount(image).toInt32();
        for (let c = 0; c < n; c++) {
            const klass = api.imageGetClass(image, ptr(c)); if (klass.isNull()) continue;
            const mi = api.classGetMethod(klass, nm, (argc === undefined) ? -1 : argc);
            if (!mi.isNull()) out.push({ klass, name: api.classGetName(klass).readUtf8String(), pc: U.paramCount(mi) });
        }
    }
    return out;
}

/* ============================================================
   SELF / BATTLE
============================================================ */
const SELF = { _cLBM: null, fields: null };
let _battleEndCache = { t: 0, res: false };

function resolveSelf() {
    if (SELF._cLBM) return SELF._cLBM;
    SELF._cLBM = findClass("LogicBattleEndCtrl") || findClass("LogicBattleManager", "SGetSelfPlayer", 0) || findClass("LogicBattleManager");
    if (!SELF._cLBM) return null;
    SELF.fields = {
        instance: getField(SELF._cLBM, "Instance"),
        endBattle: getField(SELF._cLBM, "m_bStartEndBattle"),
        finalShowEnd: getField(SELF._cLBM, "m_bInFinalShowEnd"),
        inBreakBattle: getField(SELF._cLBM, "m_bInBreakBattle") || getField(SELF._cLBM, "<m_bInBreakBattle>k__BackingField")
    };
    return SELF._cLBM;
}
function getLbmInstance() {
    resolveSelf();
    if (!SELF._cLBM || !SELF.fields || !SELF.fields.instance) return NULL;
    try {
        const buf = Memory.alloc(Process.pointerSize); buf.writePointer(NULL);
        ctx.api.fieldStaticGet(SELF.fields.instance.info, buf);
        return buf.readPointer();
    } catch (e) { return NULL; }
}
function isBattleEnded() {
    const now = Date.now();
    if (now - _battleEndCache.t < 300) return _battleEndCache.res;
    resolveSelf();
    let res = false;
    try {
        const inst = getLbmInstance();
        if (!inst.isNull()) {
            for (const f of [SELF.fields.endBattle, SELF.fields.finalShowEnd, SELF.fields.inBreakBattle]) {
                if (f && inst.add(f.offset).readU8() !== 0) { res = true; break; }
            }
        }
    } catch (e) {}
    _battleEndCache = { t: now, res };
    return res;
}

let _myUidCache = { t: 0, uid: null };
let _bmIsSelfFn = undefined;
function getMyUid() {
    const now = Date.now();
    if (_myUidCache.uid && (now - _myUidCache.t) < 5000) return _myUidCache.uid;
    const cSD = findClass("SystemData");
    if (cSD) {
        for (const name of ["m_uiID", "m_uGuid", "m_lUid"]) {
            const f = getField(cSD, name);
            if (f) {
                try {
                    const buf = Memory.alloc(16); buf.writeU64(0);
                    ctx.api.fieldStaticGet(f.info, buf);
                    const u = buf.readU64();
                    if (u && u.toString() !== "0") { _myUidCache = { t: now, uid: u }; return u; }
                } catch (e) {}
            }
        }
    }
    return null;
}
function bmIsSelf(uid) {
    if (_bmIsSelfFn === undefined) {
        _bmIsSelfFn = null;
        const cBM = findClass("BattleManager");
        if (cBM) {
            const mi = findMethodInfo(cBM, "IsSelf", 1);
            if (mi) {
                try {
                    const p = mi.readPointer();
                    if ((U.methodFlags(mi, NULL) & 0x10) !== 0) _bmIsSelfFn = new NativeFunction(p, "uint8", ["uint64"]);
                } catch (e) {}
            }
        }
    }
    if (!_bmIsSelfFn) return null;
    try { return !!_bmIsSelfFn(uid); } catch (e) { return null; }
}
function isLocalUid(uid) {
    if (!uid || uid.toString() === "0") return false;
    const r = bmIsSelf(uid);
    if (r !== null) return r;
    const me = getMyUid();
    return !!me && uid.toString() === me.toString();
}

/* ============================================================
   SKIN (FIX: decideSendSkin + U.orig keying)
============================================================ */
function skinLog(m) { log("[SKIN] " + m); }
function skinOwned(id) {
    if (SKIN.ownedCache[id] !== undefined) return SKIN.ownedCache[id];
    const f1 = U.orig["IsHaveSkin"];
    if (!f1) { SKIN.ownedCache[id] = true; return true; }
    SKIN.realCheck = true;
    let owned = false;
    try { const r = f1(NULL, id); if (r && !r.isNull()) owned = true; }
    catch (e) {} finally { SKIN.realCheck = false; }
    SKIN.ownedCache[id] = owned;
    return owned;
}
function skinIsFake(id) { return SKIN_CONFIG.enabled && id > 0 && !skinOwned(id); }
function skinSelectBpf(info) {
    if (!info || info.isNull() || !SKIN.bpf.length) return null;
    if (ctx.api.objectGetClass) {
        try {
            const k = ctx.api.objectGetClass(info);
            for (const c of SKIN.bpf) if (c.klass.equals(k)) return c;
        } catch (e) {}
    }
    return SKIN.bpfPreferred;
}
function decideSendSkin(hero, skin) {
    if (!skinIsFake(skin)) return { send: skin, fake: false };
    hero = Number(hero) | 0;
    skin = Number(skin) | 0;
    if (hero > 0 && skin > 0) {
        SKIN.byHero[hero] = skin; SKIN.hero = hero; SKIN.skin = skin;
        SKIN.stats.remembered++;
    }
    SKIN.stats.sentDefault++;
    /* FIX: battleSkin=true kirim skin asli, override client-side; false kirim 0 */
    return { send: SKIN_CONFIG.battleSkin ? skin : 0, fake: true };
}

function initSkinUnlock() {
    if (!SKIN_CONFIG.enabled) return;
    log("=== SKIN UNLOCK ===");
    const P = "pointer", U32 = "uint32", U64 = "uint64", B = "bool", I = "int";
    const cSD = findClass("SystemData");
    if (!cSD) { log("[SKIN] SystemData null, skip"); return; }

    const cCmd = findClass("CmdHeroSkin");
    if (cCmd) {
        const fId = getField(cCmd, "iId");
        const ctorPtr = getMethodPtr(cCmd, ".ctor", 0);
        if (fId && ctorPtr) {
            try {
                const ctor = new NativeFunction(ctorPtr, "void", ["pointer", "pointer"]);
                const objNew = new NativeFunction(getExport(ctx.lib, "il2cpp_object_new"), "pointer", ["pointer"]);
                const attachedTids = {};
                SKIN.newSkin = (id) => {
                    try {
                        const tid = Process.getCurrentThreadId();
                        if (!attachedTids[tid]) { ctx.api.threadAttach(ctx.api.domainGet()); attachedTids[tid] = true; }
                        const obj = objNew(cCmd); if (obj.isNull()) return NULL;
                        ctor(obj, NULL); obj.add(fId.offset).writeU32(Number(id) >>> 0); return obj;
                    } catch (e) { return NULL; }
                };
            } catch (e) {}
        }
    }
    const newSkin = SKIN.newSkin || (() => NULL);

    const cBS = findClass("BattleStructs");
    const cEl = findClass("CData_HeroCostume_Element");
    if (cBS && cEl) {
        const pCostume = getMethodPtr(cBS, "GetHeroCostumeElement", 1);
        const fHero = getField(cEl, "m_HeroId");
        if (pCostume && fHero) {
            try {
                const cf = new NativeFunction(pCostume, "pointer", ["int", "pointer"]);
                SKIN.skinHero = (id) => {
                    try { const e = cf(id, NULL); return e.isNull() ? 0 : e.add(fHero.offset).readS32(); }
                    catch (e) { return 0; }
                };
            } catch (e) {}
        }
    }

    const cCS = findClass("ChangeShow");
    if (cCS) SKIN.selfHero = getField(cCS, "iSelfHero");

    const bpfClasses = findClassesAll(["BattlePlayerInfo"]).BattlePlayerInfo || [];
    for (const cls of bpfClasses) {
        const fL = getField(cls, "lUid"), fH = getField(cls, "uiSelHero"), fS = getField(cls, "uiSkinId");
        if (fL && fH && fS) SKIN.bpf.push({ klass: cls, lUid: fL, hero: fH, skin: fS });
    }
    SKIN.bpfPreferred = SKIN.bpf.find(c => c.lUid.offset === 0x10 && c.hero.offset === 0x24 && c.skin.offset === 0x28)
        || SKIN.bpf.find(c => c.lUid.offset === 0x10) || SKIN.bpf[0] || null;

    hookIl2cpp(cSD, "GetHeroSkin", P, [P, P, U32], (call, unk, d, id) => {
        const r = call(unk, d, id); return (!r.isNull() || !id) ? r : newSkin(id);
    }, "s_GetHeroSkin");
    hookIl2cpp(cSD, "GetMCLimitSkin", P, [P, U32], (call, unk, id) => {
        const r = call(unk, id); return (!r.isNull() || !id) ? r : newSkin(id);
    }, "s_GetMCLimitSkin");
    for (const nm of ["IsHaveSkin", "IsHaveSkinForever"]) {
        hookIl2cpp(cSD, nm, P, [P, I], (call, unk, id) => {
            const r = call(unk, id);
            if (SKIN.realCheck || !r.isNull() || id <= 0) return r;
            return newSkin(id);
        }, "s_" + nm);
    }
    hookIl2cpp(cSD, "IsCanUseSkin", B, [P, I], () => true, "s_IsCanUseSkin");
    hookIl2cpp(cSD, "IsForbidSkin", B, [P, U32, B], () => false, "s_IsForbidSkin");
    hookIl2cpp(cSD, "IsForbidARSkin", B, [P, U32], () => false, "s_IsForbidARSkin");
    hookIl2cpp(cSD, "GetExpiredCardSkinLimitTime", U32, [P, U32], () => 0, "s_GetExpired");
    hookIl2cpp(cSD, "GetLeaderSkinBForbid", B, [P, U32], () => false, "s_LeaderBForbid");

    const cStar = findClass("StarMemberData");
    if (cStar) hookIl2cpp(cStar, "ContainSkin", B, [P, U32], () => false, "s_ContainSkin");

    const cUI = findClass("UIChooseHero");
    if (cUI) {
        hookIl2cpp(cUI, "ShowSkinExpiryDate", "void", [P], () => {}, "s_ShowExpiry");
        hookIl2cpp(cUI, "CanSelectSkin", B, [P, I, P], () => true, "s_CanSelectSkin");
    }
    for (const cn of ["ChooseHeroComp", "ChooseHeroCompMgr"]) {
        const c = findClass(cn);
        if (c) hookIl2cpp(c, "BFreeSkin", B, [P, I], () => true, "s_BFreeSkin_" + cn);
    }
    const cRank = findClass("UIRankHero");
    if (cRank) {
        hookIl2cpp(cRank, "RefreshSkinDic", "void", [P, U32, U32, U64], (call, t, hero, skin, uid) => {
            if (t.isNull()) return call(t, hero, skin, uid);
            const want = SKIN.byHero[hero];
            call(t, hero, (want && isLocalUid(uid)) ? want : skin, uid);
        }, "s_RefreshSkinDic");
        hookIl2cpp(cRank, "ShowSelected", "void", [P, U64, U32, U32, U32], (call, t, uid, hero, skin, pos) => {
            if (t.isNull()) return call(t, uid, hero, skin, pos);
            const want = SKIN.byHero[hero];
            call(t, uid, hero, (want && isLocalUid(uid)) ? want : skin, pos);
        }, "s_ShowSelected");
    }
    if (cCS) hookIl2cpp(cCS, "CheckTempleteSkinAvailable", B, [P, I], () => true, "s_CheckTemplete");

    const cCard = findClass("CreateHeroCard");
    if (cCard) {
        hookIl2cpp(cCard, "IsSkinEnable", B, [P, I], (call, t, id) => {
            if (!SKIN.skinHero) return call(t, id);
            return SKIN.skinHero(id) === 0 ? call(t, id) : true;
        }, "s_IsSkinEnable");
    }

    const cCHM = findClass("ChooseHeroMgr");
    if (cCHM) {
        const pickHook = (name) => hookIl2cpp(cCHM, name, "void", [P, U32, U32], (call, t, hero, skin) => {
            const d = decideSendSkin(hero, skin);
            call(t, hero, d.send);
        }, "s_" + name);
        pickHook("SendSelectHero"); pickHook("SendSelectPublicHero");
        hookIl2cpp(cCHM, "SendSelectSkin", "void", [P, U32, U32], (call, t, skin, hero) => {
            const d = decideSendSkin(hero, skin);
            call(t, d.send, hero);
        }, "s_SendSelectSkin");
    }
    if (cCS) {
        hookIl2cpp(cCS, "SendUseSkin", "void", [P, U32, B], (call, t, skin, b) => {
            if (skin && skinIsFake(skin)) {
                const mapped = SKIN.skinHero ? SKIN.skinHero(skin) : 0;
                const h = mapped || (SKIN.selfHero && !t.isNull() ? t.add(SKIN.selfHero.offset).readU32() : 0);
                const d = decideSendSkin(h, skin);
                return call(t, d.send, b);
            }
            call(t, skin, b);
        }, "s_SendUseSkin");
    }

    if (SKIN_CONFIG.battleSkin) {
        const cBRM = findClass("BattleReceiveMessage");
        if (cBRM) {
            hookIl2cpp(cBRM, "SetPlayerData", "void", [P, P, U32], (call, t, info, camp) => {
                try {
                    if (!info.isNull() && SKIN.bpf.length) {
                        const cand = skinSelectBpf(info);
                        if (cand && isLocalUid(info.add(cand.lUid.offset).readU64())) {
                            const h = info.add(cand.hero.offset).readU32();
                            const s = info.add(cand.skin.offset).readU32();
                            const want = SKIN.byHero[h];
                            if (want && want !== s && h > 0 && h < 200) {
                                info.add(cand.skin.offset).writeU32(want);
                                SKIN.stats.applied++;
                            }
                        }
                    }
                } catch (e) {}
                call(t, info, camp);
            }, "s_SetPlayerData");
            hookIl2cpp(cBRM, "OnSelectHero", I, [P, U64, I, I], (call, t, uid, hero, skin) => {
                let out = skin;
                try {
                    if (isLocalUid(uid)) {
                        const want = SKIN.byHero[hero];
                        if (want && want !== skin && hero > 0 && hero < 200) {
                            out = want; SKIN.stats.applied++;
                        }
                    }
                } catch (e) {}
                return call(t, uid, hero, out);
            }, "s_OnSelectHero");
        }
    }
    log("=== SKIN UNLOCK DONE ===");
}

/* ============================================================
   POPUP / ISHOW / RECONNECT / OFFLINE / ANTICHEAT / DESYNC / ACCOUNT
============================================================ */
function initPopupBlockAll() {
    if (!DETECT.popupSuppress) return;
    log("=== POPUP BLOCK ===");
    const cBRM = findClass("BattleReceiveMessage");
    if (!cBRM) return;
    const getMethods = new NativeFunction(getExport(ctx.lib, "il2cpp_class_get_methods"), "pointer", ["pointer", "pointer"]);
    const getName = new NativeFunction(getExport(ctx.lib, "il2cpp_method_get_name"), "pointer", ["pointer"]);
    const iter = Memory.alloc(Process.pointerSize); iter.writePointer(NULL);
    const patterns = [
        { re: /Desync|FrameHash|OutOfSync|DesyncLog|DesyncOper|CheckHash/i, c: "miscBlocked", name: "desync" },
        { re: /BattleCheck|IllegalFrame|Illegal_FramePacket/i, c: "battleCheckBlocked", name: "battlecheck" },
        { re: /DisConnect|Disconnect/i, c: "disconnectBlocked", name: "disc" },
        { re: /Kickout|ForceLogout|ForceClose|ForceBackHome|ForceOffline|ForceQuit/i, c: "kickBlocked", name: "kick" },
        { re: /BanAccount|AccountBan|AccountWarn|AccountViolation|RoleBan|Notify_Ban|AccountFlag|Shark|NetEase|Notify_Verify/i, c: "kickBlocked", name: "ban" },
    ];
    const seen = new Set();
    for (let i = 0; i < 2000; i++) {
        let mi; try { mi = getMethods(cBRM, iter); } catch (e) { break; }
        if (mi.isNull()) break;
        let nm; try { nm = getName(mi).readUtf8String(); } catch (e) { continue; }
        if (!nm || !nm.startsWith("on_")) continue;
        if (seen.has(nm)) continue; seen.add(nm);
        const pat = patterns.find(p => p.re.test(nm));
        if (!pat) continue;
        for (const sig of [["pointer","pointer"], ["pointer"], ["pointer","pointer","pointer"], []]) {
            if (hookIl2cpp(cBRM, nm, "void", sig, () => { SUP[pat.c]++; }, pat.name + "_" + nm)) break;
        }
    }
    for (const [nm, c] of [["on_Notify_Battle_DesyncHashForward", "desyncFwdBlocked"],
                           ["on_Battle_DisConnect_SC", "disconnectBlocked"],
                           ["on_Notify_BattleCheck_SC", "battleCheckBlocked"]]) {
        for (const sig of [["pointer","pointer"], ["pointer"]]) {
            if (hookIl2cpp(cBRM, nm, "void", sig, () => { SUP[c]++; }, "kg_" + nm)) break;
        }
    }
    log("=== POPUP BLOCK DONE ===");
}
const SKIN_POP_RE = /OnMD5Failed|OnSkinFailed|MappingMd5NotMatch|SkinFail|SkinCheckFail|SkinMD5Fail/i;
function skinPopupOn(nm) {
    if (!SKIN_CONFIG.popupBlock) return false;
    if (/SkinFail|SkinCheckFail/i.test(nm)) return SKIN_CONFIG.popupSkinFailed;
    if (/MD5Fail/i.test(nm)) return SKIN_CONFIG.popupMd5;
    return SKIN_CONFIG.popupMapping;
}
function initIShowBlock() {
    const master = DETECT.popupSuppress;
    log("=== ISHOW BLOCK ===");
    const getMethods = new NativeFunction(getExport(ctx.lib, "il2cpp_class_get_methods"), "pointer", ["pointer", "pointer"]);
    const getName = new NativeFunction(getExport(ctx.lib, "il2cpp_method_get_name"), "pointer", ["pointer"]);
    const C = findClassesAll(["_ISHOW", "ISHOW", "BattleData", "BattleData+_ISHOW", "EventProxy",
        "EventProxyManager", "BattleEventProxy", "IshowMgr", "IshowManager", "ShowEventMgr", "IShowUnity", "IShowUnityMgr"]);
    const classesToScan = [];
    for (const k of Object.keys(C)) for (const c of C[k]) if (c && !classesToScan.includes(c)) classesToScan.push(c);
    let totalHooked = 0;
    for (const klass of classesToScan) {
        const iter = Memory.alloc(Process.pointerSize); iter.writePointer(NULL);
        const methods = [];
        for (let i = 0; i < 1000; i++) {
            let mi; try { mi = getMethods(klass, iter); } catch (e) { break; }
            if (mi.isNull()) break;
            let nm; try { nm = getName(mi).readUtf8String(); } catch (e) { continue; }
            if (nm && (/^ISHOW_/.test(nm) || /^IShowUnity_/.test(nm) || SKIN_POP_RE.test(nm))) methods.push(nm);
        }
        for (const nm of methods) {
            if (SKIN_POP_RE.test(nm)) {
                for (const sig of [[], ["pointer"], ["int"], ["pointer","pointer"], ["pointer","pointer","pointer"]]) {
                    if (hookIl2cpp(klass, nm, "void", sig, (call, ...rest) => {
                        if (skinPopupOn(nm)) { SUP.ishowBlocked++; SUP.skinPopupBlocked++; return; }
                        return call.apply(null, rest);
                    }, "ishow_" + nm)) { totalHooked++; log("[ishow] popup skin hook: " + nm); break; }
                }
                continue;
            }
            if (!master) continue;
            if (!/DesyncLog_OnDesync|DesyncLog_OnDesyncOper|DesyncLog_SendFrameHash|SetFlyTip|ShowBossAwardTip|ShowSystemTips/i.test(nm)) continue;
            for (const sig of [[], ["pointer"], ["int"], ["pointer","pointer"], ["pointer","pointer","pointer"]]) {
                if (hookIl2cpp(klass, nm, "void", sig, () => { SUP.ishowBlocked++; }, "ishow_" + nm)) { totalHooked++; break; }
            }
        }
    }
    log("[ishow] hooks=" + totalHooked);
    log("=== ISHOW BLOCK DONE ===");
}
function initPopupSuppression() {
    if (!DETECT.popupSuppress) return;
    const cGRM = findClass("GameReceiveMessage");
    if (cGRM) {
        for (const n of ["OnNotify_ServerError","Notify_ServerError","OnServerError","ShowServerError"]) {
            for (const s of [["pointer","pointer"],["pointer"]]) {
                if (hookIl2cpp(cGRM, n, "void", s, () => { SUP.popupBlocked++; }, "popup_" + n)) break;
            }
        }
    }
}
function initReconnectPrevention() {
    if (!DETECT.reconnectSuppress) return;
    const cSRC = findClass("SmallReconnetComp") || findClass("SmallReconnectComp_MLBB") || findClass("SmallReconnectComp");
    if (cSRC) {
        for (const args of [[], ["pointer"]]) {
            hookIl2cpp(cSRC, "CheckShouldBattleReconnect", "bool", args, (call, ...rest) => {
                if (isBattleEnded()) { SUP.reconnectBlocked++; return false; }
                return call.apply(null, rest);
            }, "rc1");
            hookIl2cpp(cSRC, "CheckCanReconnect", "bool", args, (call, ...rest) => {
                if (isBattleEnded()) { SUP.reconnectBlocked++; return false; }
                return call.apply(null, rest);
            }, "rc2");
        }
    }
}
function initOfflineModeBypass() {
    if (!OFFLINE_CONFIG.enabled) return;
    const cSSUI = findClass("ShowSceneUIManager");
    if (!cSSUI) return;
    for (const n of ["_IsOfflineMode","IsOfflineMode","_bOfflineBattle","m_bOfflineManagerRun"]) {
        const f = getField(cSSUI, n); if (f) OFFLINE.fields[n] = f;
    }
    const zeroBuf = Memory.alloc(16);
    const zeroOffline = () => {
        if (!ctx.api.fieldStaticSet) return;
        for (const f of Object.values(OFFLINE.fields)) {
            try { zeroBuf.writeU8(0); ctx.api.fieldStaticSet(f.info, zeroBuf); } catch (e) {}
        }
    };
    zeroOffline();
    OFFLINE.timer = setInterval(zeroOffline, OFFLINE_CONFIG.clearInterval);
}
function initAntiCheatSuppression() {
    if (!DETECT.antiCheatSuppress) return;
    /* FIX: urutan signature dibalik — 1-arg dulu */
    const cACR = findClass("AntiCheatReporter");
    if (cACR) {
        let hooked = false;
        for (const args of [["pointer"], ["pointer", "pointer"]]) {
            if (hookIl2cpp(cACR, "ReportSkillInfo", "void", args, () => { SUP.acBlocked++; }, "ac")) {
                hooked = true; break;
            }
        }
        if (!hooked) log("[ac] ReportSkillInfo tidak ketemu");
    }
    const cAFK = findClass("CheatAfkReporter");
    if (cAFK) {
        hookIl2cpp(cAFK, "GetdDuplicatePosNum", "int", ["pointer"], () => { SUP.afkBlocked++; return 0; }, "afk_dup");
        hookIl2cpp(cAFK, "CheckCondition", "bool", ["pointer"], () => { SUP.afkBlocked++; return false; }, "afk_cond");
    }
    const cDiag = findClass("BattleDiagnosticsReportData");
    if (cDiag) {
        hookIl2cpp(cDiag, "GetReportString", "pointer", ["pointer"], () => { SUP.diagBlocked++; return emptyStr(); }, "diag");
        hookIl2cpp(cDiag, "CalcReportData", "void", ["pointer"], () => { SUP.diagBlocked++; }, "diag_calc");
    }
    const cBRM = findClass("BattleReceiveMessage");
    if (cBRM) {
        hookIl2cpp(cBRM, "on_Notify_BattleCheck_SC", "void", ["pointer","pointer"], () => { SUP.battleCheckBlocked++; }, "bcheck");
        hookIl2cpp(cBRM, "on_Notify_Battle_DesyncHashForward", "void", ["pointer","pointer"], () => { SUP.desyncFwdBlocked++; }, "dfwd");
    }
}
/* FIX: 22 dan 38 dihapus — 22=time sync, 38=unknown. 1503 bukan ban code */
const KILL_SWITCH_TYPES = { 500: 1, 508: 1, 496: 1 };
function initDesyncBypass() {
    if (!DESYNC_CONFIG.enabled) return;
    log("=== DESYNC ===");
    const B = "bool", V = "void", P = "pointer", U32 = "uint32", U64 = "uint64", I = "int";
    if (DESYNC_CONFIG.killSwitch) {
        const cLCAD = findClass("LogicControlActivityData");
        if (cLCAD) {
            for (const mName of ["IsSwitchOpen", "IsSwitchOn"]) {
                for (const variant of [
                    () => hookIl2cpp(cLCAD, mName, B, [P, I], (call, self, t1) => {
                        if (KILL_SWITCH_TYPES[t1]) { DESYNC.stats.killSwitches++; return false; }
                        return call(self, t1);
                    }, "dl_sw_" + mName),
                    () => hookIl2cpp(cLCAD, mName, B, [P, I, I], (call, self, t1, t2) => {
                        if (KILL_SWITCH_TYPES[t1]) { DESYNC.stats.killSwitches++; return false; }
                        return call(self, t1, t2);
                    }, "dl_sw2_" + mName)
                ]) if (variant()) break;
            }
        }
    }
    const cDL = findClass("DesyncLog");
    if (cDL) {
        for (const n of ["IsDesynced","IsEnabled","IsInited","EnableHash","EnableCheckFrame",
                         "EnableCheckFrameAll","EnableDesyncOper","LogHashA","LogHashB"]) {
            const f = getField(cDL, n); if (f) DESYNC.fields[n] = f;
        }
        const zeroBuf = Memory.alloc(16);
        const zeroFlags = () => {
            if (!ctx.api.fieldStaticSet) return;
            for (const fn of ["IsEnabled","EnableHash","EnableCheckFrame","EnableCheckFrameAll","IsDesynced","EnableDesyncOper"]) {
                const f = DESYNC.fields[fn]; if (!f) continue;
                try { zeroBuf.writeU64(0); ctx.api.fieldStaticSet(f.info, zeroBuf); } catch (e) {}
            }
        };
        if (DESYNC_CONFIG.disableModule) zeroFlags();
        if (DESYNC_CONFIG.clearIsDesynced)
            setInterval(() => { DESYNC.stats.flagResets++; zeroFlags(); }, DESYNC_CONFIG.clearInterval);

        const guardLogType = (call, ...rest) => {
            if (!DESYNC_CONFIG.forceHashMatch) return call.apply(null, rest);
            const t = typeof rest[0] === "number" ? rest[0]
                    : typeof rest[1] === "number" ? rest[1] : -1;
            if (t === LOGTYPE_SKIN || t === LOGTYPE_MD5) { DESYNC.stats.hashForced++; return; }
            return call.apply(null, rest);
        };
        hookIl2cpp(cDL, "SendHash", V, [P, U32], guardLogType, "dl_send");
        hookIl2cpp(cDL, "SendHash", V, [U32], guardLogType, "dl_send_static");
        hookIl2cpp(cDL, "CheckFrame", B, [P, U32, U64, U64, U64], () => true, "dl_check");
        hookIl2cpp(cDL, "CheckFrame", B, [U32, U64, U64, U64], () => true, "dl_check_static");
        hookIl2cpp(cDL, "OnDesync", V, [P, U32, U64, U64, U64, B], () => { DESYNC.stats.onDesync++; }, "dl_ondesync");
        hookIl2cpp(cDL, "OnDesync", V, [U32, U64, U64, U64, B], () => { DESYNC.stats.onDesync++; }, "dl_ondesync_static");
    }
    log("=== DESYNC DONE ===");
}
function initAccountBypass() {
    if (!ACCOUNT_CONFIG.enabled) return;
    log("=== ACCOUNT ===");
    const B = "bool", V = "void", P = "pointer", I = "int", U64 = "uint64";

    /* FIX: 1503 dihapus (session-expired), 1017/1018 ditambah */
    const BAN_CODES = new Set([1015, 1016, 1004, 1017, 1018, 1020]);
    const ACK_FIELDS = {
        shark:   ["m_iSharkBan", "m_bSharkBan", "sharkFlag", "m_SharkFlag"],
        netease: ["m_iNeteaseBan", "m_bNeteaseBan", "neteaseFlag", "m_NetEaseFlag"],
        account: ["m_iAccountFlag", "m_bAccountFlag", "accountFlag", "m_AccountFlag"]
    };
    const ACK_FALLBACK = { shark: 0xEC, netease: 0xF0, account: 0x6C };
    function ackOffset(ackClass, key) {
        if (ackClass) {
            for (const nm of ACK_FIELDS[key]) {
                const f = getField(ackClass, nm);
                if (f) return f.offset;
            }
        }
        return ACK_FALLBACK[key];
    }

    const cNLSA = findClass("NLLoginServerAuth");
    if (cNLSA) {
        let ackClass = null;
        for (const cn of ["LoginAck", "SrvLoginAck", "LoginAck_SC", "LoginResultAck"]) {
            ackClass = findClass(cn);
            if (ackClass) break;
        }
        const offShark = ackOffset(ackClass, "shark");
        const offNetease = ackOffset(ackClass, "netease");
        const offAccount = ackOffset(ackClass, "account");
        log("[acct] ack offsets: shark=0x" + offShark.toString(16) +
            " netease=0x" + offNetease.toString(16) +
            " account=0x" + offAccount.toString(16) +
            (ackClass ? " (field-driven)" : " (fallback)"));

        hookIl2cpp(cNLSA, "on_Login_Auth_SC", V, [P, I, P], (call, self, rsp, ack) => {
            let newRsp = rsp;
            if (ACCOUNT_CONFIG.bypassBanLogin && BAN_CODES.has(rsp)) {
                newRsp = 0; ACCOUNT.stats.banBypassed++;
                log("[acct] ban code " + rsp + " -> 0");
            }
            if (ack && !ack.isNull()) {
                if (ACCOUNT_CONFIG.bypassShark)      { try { ack.add(offShark).writeU32(0);   ACCOUNT.stats.sharkCleared++; } catch (e) {} }
                if (ACCOUNT_CONFIG.bypassNetEase)    { try { ack.add(offNetease).writeU32(0); ACCOUNT.stats.neteaseCleared++; } catch (e) {} }
                if (ACCOUNT_CONFIG.bypassAccountFlag){ try { ack.add(offAccount).writeU32(0); ACCOUNT.stats.flagCleared++; } catch (e) {} }
            }
            return call(self, newRsp, ack);
        }, "acct_login");
    }
    const cLCSD = findClass("LoginConfigScoreData");
    if (cLCSD) {
        if (ACCOUNT_CONFIG.bypassCheckAccount) hookIl2cpp(cLCSD, "CheckAccount", B, [P, U64, P], () => true, "acct_check");
        if (ACCOUNT_CONFIG.bypassLibVerify)    hookIl2cpp(cLCSD, "DecodeLibLogicVerifyConfig", V, [P], () => {}, "acct_libver");
    }
    const cCLA = findClass("ClientLoginAuthInfo");
    if (cCLA) hookIl2cpp(cCLA, "UseEncrypt", B, [P], () => false, "acct_enc");
}

/* ============================================================
   ESP HELPERS
============================================================ */
const eOk = (o, f) => !!f && !!o && !o.isNull();
const eInt = (o, f) => eOk(o, f) ? o.add(f.offset).readS32() : 0;
const eBool = (o, f) => eOk(o, f) ? o.add(f.offset).readU8() !== 0 : false;
const ePtr = (o, f) => eOk(o, f) ? o.add(f.offset).readPointer() : NULL;
const eVec3 = (o, f) => {
    if (!eOk(o, f)) return [0, 0, 0];
    const p = o.add(f.offset);
    return [p.readFloat(), p.add(4).readFloat(), p.add(8).readFloat()];
};
function eStr(o, f) {
    if (!eOk(o, f)) return "";
    const s = o.add(f.offset).readPointer();
    if (s.isNull()) return "";
    const len = s.add(0x10).readS32();
    if (len <= 0 || len > 256) return "";
    return s.add(0x14).readUtf16String(len);
}
function eStatic(f) {
    const buf = Memory.alloc(Process.pointerSize); buf.writePointer(NULL);
    ctx.api.fieldStaticGet(f.info, buf);
    return buf.readPointer();
}
function eList(list) {
    if (!list || list.isNull()) return [];
    try {
        const itemsPtr = list.add(0x10).readPointer();
        const size = list.add(0x18).readS32();
        if (!itemsPtr.isNull() && size > 0 && size < 500) {
            const out = [];
            for (let i = 0; i < size; i++) {
                try { const item = itemsPtr.add(0x20 + i * Process.pointerSize).readPointer();
                    if (item && !item.isNull()) out.push(item); } catch (e) {}
            }
            if (out.length > 0) return out;
        }
    } catch (e) {}
    const api = ctx.api;
    if (!ESP.listFn && api.objectGetClass) {
        try {
            const k = api.objectGetClass(list);
            const pc = getMethodPtr(k, "get_Count", 0);
            const pi = getMethodPtr(k, "get_Item", 1);
            if (pc && pi) ESP.listFn = {
                count: new NativeFunction(pc, "int", ["pointer", "pointer"]),
                item: new NativeFunction(pi, "pointer", ["pointer", "int", "pointer"])
            };
        } catch (e) {}
    }
    if (ESP.listFn) {
        try {
            const n = ESP.listFn.count(list, NULL);
            const out = [];
            for (let i = 0; i < n && i < 256; i++) {
                try { out.push(ESP.listFn.item(list, i, NULL)); } catch (e) {}
            }
            return out;
        } catch (e) {}
    }
    return [];
}

function initESP() {
    if (ESP.ready) return true;
    if (!ctx.api) return false;
    const C = findClassesAll(["BattleManager", "ShowEntity", "ShowPlayer", "Camera", "Screen", "ShowCoolDownComp"]);
    const cBM = (C.BattleManager || [])[0] || null;
    const cSE = (C.ShowEntity || [])[0] || null;
    const cSP = (C.ShowPlayer || [])[0] || null;
    const cCam = pickClass(C.Camera, "WorldToScreenPoint");
    const cScr = pickClass(C.Screen, "get_height");
    if (!cBM || !cSE || !cCam) return false;
    ESP.cBM = cBM; ESP.cSE = cSE; ESP.cSP = cSP; ESP.cCam = cCam;
    const F = ESP.f;
    F.instance = getField(cBM, "Instance");
    F.localPlayer = getField(cBM, "m_LocalPlayerShow");
    F.players = getField(cBM, "m_ShowPlayers");
    F.monsters = getField(cBM, "m_ShowMonsters");
    F.pos = getField(cSE, "m_vCachePosition");
    F.roleName = getField(cSE, "m_RoleName");
    F.bDeath = getField(cSE, "m_bDeath");
    F.bSameCamp = getField(cSE, "m_bSameCampType");
    F.isPlayer = getField(cSE, "IsPlayer");
    F.hp = getField(cSE, "m_Hp");
    F.hpMax = getField(cSE, "m_HpMax");
    F.id = getField(cSE, "m_ID");
    F.grass = getField(cSE, "m_iGrassId");
    F.heroName = cSP ? getField(cSP, "m_HeroName") : null;
    F.heroId = cSP ? getField(cSP, "m_iOriginHeroId") : null;
    F.cd = getField(cSE, "m_ShowCoolDownComp");
    try {
        const cCD = (C.ShowCoolDownComp || [])[0];
        const pCur = cCD ? getMethodPtr(cCD, "GetCurCD", 2) : null;
        if (pCur) ESP.curCD = new NativeFunction(pCur, "uint32", ["pointer", "int", "uint8", "pointer"]);
        const pAll = cCD ? getMethodPtr(cCD, "GetAllIDs", 0) : null;
        if (pAll) ESP.cdAll = new NativeFunction(pAll, "pointer", ["pointer", "pointer"]);
    } catch (e) { error("[cd] init: " + e.message); }
    if (["instance","localPlayer","players","pos","bDeath","bSameCamp","hp","hpMax"].filter(k => !F[k]).length) return false;
    const pMain = getMethodPtr(cCam, "get_main", 0);
    const pW2S = getMethodPtr(cCam, "WorldToScreenPoint", 1);
    if (!pMain || !pW2S) return false;
    const V3 = ["float", "float", "float"];
    ESP.camMain = new NativeFunction(pMain, "pointer", ["pointer"]);
    ESP.w2s = new NativeFunction(pW2S, V3, ["pointer", V3, "pointer"]);
    const pPW = getMethodPtr(cCam, "get_pixelWidth", 0);
    const pPH = getMethodPtr(cCam, "get_pixelHeight", 0);
    if (pPW && pPH) {
        ESP.camW = new NativeFunction(pPW, "int", ["pointer", "pointer"]);
        ESP.camH = new NativeFunction(pPH, "int", ["pointer", "pointer"]);
    }
    if (cScr) {
        const pw = getMethodPtr(cScr, "get_width", 0);
        const ph = getMethodPtr(cScr, "get_height", 0);
        if (pw) ESP.scrW = new NativeFunction(pw, "int", ["pointer"]);
        if (ph) ESP.scrH = new NativeFunction(ph, "int", ["pointer"]);
    }
    ESP.ready = true;
    log("ESP siap (Line+Box+Name+Dist+HP+Bush+Arrow)");
    return true;
}
function espSize(cam) {
    if (ESP.camW && ESP.camH) return [ESP.camW(cam, NULL), ESP.camH(cam, NULL)];
    return [ESP.scrW ? ESP.scrW(NULL) : 0, ESP.scrH ? ESP.scrH(NULL) : 0];
}

function collectESP() {
    const cfg = ESP.cfg;
    if (!cfg.Player) return [];
    try {
        if (!initESP()) return [];
        ctx.api.threadAttach(ctx.api.domainGet());
        const F = ESP.f;
        const bm = eStatic(F.instance);
        if (bm.isNull()) return [];
        const lp = ePtr(bm, F.localPlayer);
        if (lp.isNull()) return [];
        const self = eVec3(lp, F.pos);
        const list = ePtr(bm, F.players);
        if (list.isNull()) return [];
        const cam = ESP.camMain(NULL);
        if (cam.isNull()) return [];
        const SZ = espSize(cam);
        const W = SZ[0], H = SZ[1];
        if (!(H > 0)) return [];

        let selfScrX = 0, selfScrY = 0, selfOk = false;
        if (cfg.Line || cfg.Arrow) {
            const sp = ESP.w2s(cam, self, NULL);
            if (sp[2] > 0) { selfScrX = sp[0]; selfScrY = H - sp[1]; selfOk = true; }
        }

        const res = [];
        for (const enemy of eList(list)) {
            if (!enemy || enemy.isNull()) continue;
            if (F.isPlayer && !eBool(enemy, F.isPlayer)) continue;
            if (eBool(enemy, F.bSameCamp)) continue;
            if (eBool(enemy, F.bDeath)) continue;
            const hp = eInt(enemy, F.hp), maxHp = eInt(enemy, F.hpMax);
            if (hp <= 0 || maxHp <= 0) continue;
            const pos = eVec3(enemy, F.pos);
            const sp = ESP.w2s(cam, pos, NULL);
            if (!(sp[2] > 0)) continue;
            const sx = sp[0], sy = H - sp[1];
            if (sx < 0 || sx > W || sy < 0 || sy > H) continue;
            const dx = pos[0] - self[0], dz = pos[2] - self[2];
            const dist = Math.floor(Math.sqrt(dx * dx + dz * dz));
            const inBush = F.grass ? (eInt(enemy, F.grass) !== 0) : false;
            const hs = ESP.w2s(cam, [pos[0], pos[1] + cfg.HeadY, pos[2]], NULL);
            let boxH = (hs[2] > 0) ? Math.abs((H - hs[1]) - sy) : 0;
            if (!(boxH > 4)) boxH = H / 8.5;
            const boxW = boxH * 0.5;
            const headY = sy - boxH;
            const e = { sx, sy, hp, maxHp, dist, inBush, pos };
            if (cfg.Line) { if (selfOk) e.line = [selfScrX, selfScrY, sx, sy]; }
            if (cfg.Box) e.box = [sx - boxW / 2, headY, sx + boxW / 2, sy];
            if (cfg.HealthBar) {
                const pct = Math.max(0, Math.min(1, hp / maxHp));
                const hbH = Math.max(5, H / 150);
                e.hpBar = { x: sx + boxW / 2, y: sy + Math.max(7, H / 80), w: boxW * 1.25, h: hbH, pct, color: "red" };
            }
            if (cfg.Name) {
                const rn = eStr(enemy, F.roleName);
                const hn = eStr(enemy, F.heroName);
                const txt = (hn ? "[" + hn + "] " : "") + (rn || "");
                if (txt) { e.name = txt; e.nameX = sx; e.nameY = headY - 14; }
            }
            if (cfg.Distance) { e.distText = dist + "M"; e.distX = sx; e.distY = sy + 20; }
            if (cfg.Arrow && selfOk) {
                const ang = Math.atan2(sy - selfScrY, sx - selfScrX);
                const al = 18, spread = 0.55;
                e.arrow = {
                    hx: selfScrX, hy: selfScrY, tx: sx, ty: sy,
                    lx: sx - al * Math.cos(ang - spread), ly: sy - al * Math.sin(ang - spread),
                    rx: sx - al * Math.cos(ang + spread), ry: sy - al * Math.sin(ang + spread)
                };
            }
            if (cfg.SkillCD && ESP.curCD && F.cd) {
                try {
                    let hid2 = F.heroId ? eInt(enemy, F.heroId) : 0;
                    if (!(hid2 > 0 && hid2 < 1000)) hid2 = F.id ? eInt(enemy, F.id) : 0;
                    const cdp = ePtr(enemy, F.cd);
                    if (!cdp.isNull()) {
                        let ids = [];
                        if (ESP.cdAll) {
                            const lst = ESP.cdAll(cdp, NULL);
                            if (!lst.isNull()) {
                                const arr = lst.add(0x10).readPointer(), n = lst.add(0x18).readS32();
                                if (!arr.isNull() && n > 0 && n < 200) for (let q = 0; q < n; q++) ids.push(arr.add(0x20 + q * 4).readS32());
                            }
                        }
                        const rawCD = function (sid) {
                            const ms = ESP.curCD(cdp, sid, 0, NULL) >>> 0;
                            return (ms > 0 && ms < 3600000) ? ms : 0;
                        };
                        const readCD = function (sid) { return Math.ceil(rawCD(sid) / 1000); };
                        const items = []; let spellAt = -1;
                        if (hid2 > 0 && hid2 < 1000) {
                            for (let q = 0; q < CD_SLOTS.length; q++) {
                                const sh = hid2 * 100 + CD_SLOTS[q], lg = 2000000 + sh;
                                items.push(Math.ceil(Math.max(rawCD(sh), rawCD(lg)) / 1000));
                            }
                        }
                        let spellId = 0;
                        for (let q = 0; q < ids.length; q++) {
                            const sid = ids[q];
                            if (sid >= 20000 && sid < 21000 && CD_SPELL_IGNORE.indexOf(sid) < 0 && (!spellId || sid < spellId)) spellId = sid;
                        }
                        if (spellId) { spellAt = items.length; items.push(readCD(spellId)); }
                        if (items.length) {
                            const tz = Math.max(20, H / 42);
                            e.skills = { x: sx, y: (e.name ? e.nameY - tz : headY - 12) - Math.max(10, H / 90), items, spellAt };
                        }
                    }
                } catch (ec) { if (!ESP.warned.cd) { ESP.warned.cd = true; error("[cd] baca CD: " + ec.message); } }
            }
            if (e.hpBar) e.conn = [sx, sy, e.hpBar.x, e.hpBar.y + e.hpBar.h / 2];
            res.push(e);
        }
        return res;
    } catch (e) {
        if (!ESP.warned.collect) { ESP.warned.collect = true; error("[esp] collect: " + e.message); }
        return [];
    }
}

/* ============================================================
   OVERLAY (minimal — kalau menu lama mau dipakai, sambung sendiri)
============================================================ */
const argb = (a, r, g, b) => (((a << 24) | (r << 16) | (g << 8) | b) | 0);
function ovJava() { return (typeof Java !== "undefined") && Java.available; }

function ovInit() {
    if (OV.ready || OV.pending) return OV.ready;
    if (!ovJava()) return false;
    const cam0 = ESP.camMain(NULL);
    if (!cam0 || cam0.isNull()) return false;
    const sz = espSize(cam0);
    const W = sz[0], H = sz[1];
    if (!(W > 0 && H > 0)) return false;
    OV.pending = true;
    Java.perform(function () {
        Java.scheduleOnMainThread(function () {
            try {
                let act = null;
                try { act = Java.use("com.unity3d.player.UnityPlayer").currentActivity.value; } catch (e) {}
                if (!act) {
                    Java.choose("android.app.Activity", {
                        onMatch: function (a) { if (!act && !a.isFinishing()) act = a; },
                        onComplete: function () {}
                    });
                }
                if (!act) throw new Error("no activity");
                act = Java.cast(act, Java.use("android.app.Activity"));
                const Bitmap = Java.use("android.graphics.Bitmap");
                const Cfg = Java.use("android.graphics.Bitmap$Config");
                const Canvas = Java.use("android.graphics.Canvas");
                const Paint = Java.use("android.graphics.Paint");
                const Style = Java.use("android.graphics.Paint$Style");
                const Align = Java.use("android.graphics.Paint$Align");
                const ImageView = Java.use("android.widget.ImageView");
                const Scale = Java.use("android.widget.ImageView$ScaleType");
                const LP = Java.use("android.widget.FrameLayout$LayoutParams");
                const bmp = Bitmap.createBitmap(W, H, Cfg.ARGB_8888.value);
                const cv = Canvas.$new(bmp);
                const mk = (style, color, w) => {
                    const p = Paint.$new();
                    p.setAntiAlias(true);
                    p.setStyle(style);
                    p.setColor(color);
                    if (w) p.setStrokeWidth(w);
                    return p;
                };
                const stroke = Style.STROKE.value, fill = Style.FILL.value;
                const tsz = Math.max(20, H / 42);
                const small = Math.max(16, H / 55);
                const txt = mk(fill, argb(255,255,255,255), 0);
                txt.setTextSize(tsz); txt.setTextAlign(Align.CENTER.value);
                txt.setShadowLayer(3, 0, 0, argb(255,0,0,0));
                const txtSmall = mk(fill, argb(255,255,255,200), 0);
                txtSmall.setTextSize(small); txtSmall.setTextAlign(Align.CENTER.value);
                txtSmall.setShadowLayer(3, 0, 0, argb(255,0,0,0));

                OV.p = {
                    line: mk(stroke, argb(215,255,246,225), 1.1),
                    box: mk(stroke, argb(255,220,220,220), 1.0),
                    arrow: mk(stroke, argb(210,255,90,90), 1.2),
                    bg: mk(fill, argb(200,0,0,0), 0),
                    hp: mk(fill, argb(255,75,205,75), 0),
                    txt, txtSmall,
                    green: argb(255,75,205,75), orange: argb(255,255,180,45), red: argb(255,255,55,55),
                    white: argb(255,255,255,255), bush: argb(255,120,255,120), yellow: argb(255,255,240,80)
                };
                const iv = ImageView.$new(act);
                iv.setScaleType(Scale.FIT_XY.value);
                iv.setImageBitmap(bmp);
                iv.setClickable(false); iv.setLongClickable(false);
                iv.setFocusable(false); iv.setFocusableInTouchMode(false);
                iv.setEnabled(false); iv.setSelected(false);
                try { iv.setVisibility(0); } catch (e) {}
                const decor = Java.cast(act.getWindow().getDecorView(), Java.use("android.view.ViewGroup"));
                decor.addView(iv, LP.$new(-1, -1));
                try { iv.bringToFront(); } catch (e) {}
                try { if (iv.setZ) iv.setZ(9999); } catch (e) {}
                OV.bmp = bmp; OV.cv = cv; OV.iv = iv;
                OV.ready = true;
                log("Overlay OK (" + W + "x" + H + ")");
            } catch (e) { OV.dead = true; OV.lastErr = e.message; error("[ov] " + e.message); }
            finally { OV.pending = false; }
        });
    });
    return false;
}

function ovDrawInner(list) {
    const cv = OV.cv, P = OV.p;
    OV.bmp.eraseColor(0);
    for (const e of list) {
        if (e.line) cv.drawLine(e.line[0], e.line[1], e.line[2], e.line[3], P.line);
        if (e.line2) cv.drawLine(e.line2[0], e.line2[1], e.line2[2], e.line2[3], P.line);
        if (e.arrow) {
            const a = e.arrow;
            cv.drawLine(a.hx, a.hy, a.tx, a.ty, P.arrow);
            cv.drawLine(a.tx, a.ty, a.lx, a.ly, P.arrow);
            cv.drawLine(a.tx, a.ty, a.rx, a.ry, P.arrow);
        }
        if (e.box) {
            P.box.setColor(e.inBush ? P.bush : P.white);
            cv.drawRect(e.box[0], e.box[1], e.box[2], e.box[3], P.box);
        }
        if (e.hpBar) {
            const h = e.hpBar;
            cv.drawRect(h.x, h.y, h.x + h.w, h.y + h.h, P.bg);
            P.hp.setColor(P[h.color]);
            cv.drawRect(h.x, h.y, h.x + h.w * h.pct, h.y + h.h, P.hp);
        }
        if (e.name) {
            P.txt.setColor(e.inBush ? P.bush : P.white);
            cv.drawText(e.name, e.nameX, e.nameY, P.txt);
        }
        if (e.distText) {
            P.txtSmall.setColor(P.yellow);
            cv.drawText(e.distText, e.distX, e.distY, P.txtSmall);
        }
        if (e.skills) {
            try {
                const k = e.skills, r = 6, gap = 5, sm = OV.small || 18;
                let tw = 0; const w = [];
                for (let i = 0; i < k.items.length; i++) {
                    const s = k.items[i], iw = 2 * r + (s > 0 ? gap * 0.5 + String(s).length * sm * 0.6 : 0);
                    w.push(iw); tw += iw + (i ? gap : 0) + (i === k.spellAt ? gap : 0);
                }
                let x = k.x - tw / 2;
                for (let i = 0; i < k.items.length; i++) {
                    const s = k.items[i];
                    if (i === k.spellAt) x += gap;
                    P.hp.setColor(s > 0 ? P.red : P.green);
                    cv.drawCircle(x + r, k.y, r, P.hp);
                    if (s > 0) { P.txtSmall.setColor(P.white); cv.drawText(String(s), x + 2 * r + gap * 0.5, k.y + 5, P.txtSmall); }
                    x += w[i] + gap;
                }
            } catch (es) {}
        }
        if (e.conn) cv.drawLine(e.conn[0], e.conn[1], e.conn[2], e.conn[3], P.line);
    }
    try { OV.iv.postInvalidate(); } catch (e) {}
}

function ovDraw(list) { try { ovDrawInner(list); } finally { try { OV.iv.postInvalidate(); } catch (e) {} } }

function ovStart(ms) {
    if (OV.timer) clearInterval(OV.timer);
    OV.dead = false;
    OV.timer = setInterval(function () {
        if (OV.dead) { OV.deadCount++; if (OV.deadCount % 50 === 0) OV.dead = false; return; }
        if (!OV.ready) { if (initESP()) ovInit(); return; }
        const list = collectESP();
        try { Java.performNow(function () { ovDraw(list); }); }
        catch (e) { if (!ESP.warned.draw) { ESP.warned.draw = true; error("[esp] draw: " + e.message); } }
    }, Math.max(50, ms || ESP.cfg.drawInterval));
    return true;
}

/* ============================================================
   CAM
============================================================ */
function camInit() {
    if (CAM.ready) return true;
    if (!initESP()) return false;
    const pGet = getMethodPtr(ESP.cCam, "get_fieldOfView", 0);
    const pSet = getMethodPtr(ESP.cCam, "set_fieldOfView", 1);
    if (!pGet || !pSet) return false;
    CAM.getFov = new NativeFunction(pGet, "float", ["pointer", "pointer"]);
    CAM.setFov = new NativeFunction(pSet, "void", ["pointer", "float", "pointer"]);
    CAM.ready = true;
    return true;
}
function camTick() {
    try {
        if (!camInit()) return;
        ctx.api.threadAttach(ctx.api.domainGet());
        const bm = eStatic(ESP.f.instance);
        if (bm.isNull()) { CAM.orig = 0; return; }
        const cam = ESP.camMain(NULL);
        if (!cam.isNull() && CAM_CONFIG.zoom) {
            if (CAM.orig <= 0) CAM.orig = CAM.getFov(cam, NULL);
            CAM.setFov(cam, CAM_CONFIG.zoomValue, NULL);
        }
    } catch (e) {}
}
function camStart() { if (CAM.timer) clearInterval(CAM.timer); CAM.timer = setInterval(camTick, 150); return true; }

/* ============================================================
   AIM + RETRI
============================================================ */
function aimDirection(heroOut) {
    if (!initESP()) return null;
    const F = ESP.f, cfg = AIM.cfg;
    const bm = eStatic(F.instance);
    if (bm.isNull()) return null;
    const lp = ePtr(bm, F.localPlayer);
    if (lp.isNull()) return null;
    const self = eVec3(lp, F.pos);
    if (F.id) heroOut.id = eInt(lp, F.id);
    const list = ePtr(bm, F.players);
    if (list.isNull()) return null;
    let best = null, bestVal = Infinity;
    for (const pawn of eList(list)) {
        if (!pawn || pawn.isNull()) continue;
        if (eBool(pawn, F.bSameCamp)) continue;
        if (eBool(pawn, F.bDeath)) continue;
        const p = eVec3(pawn, F.pos);
        const dx = p[0] - self[0], dy = p[1] - self[1], dz = p[2] - self[2];
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist >= cfg.RangeFOV) continue;
        const hp = eInt(pawn, F.hp), maxHp = eInt(pawn, F.hpMax);
        let v = (cfg.Target === 1) ? hp : (cfg.Target === 2) ? (maxHp > 0 ? hp * 100 / maxHp : Infinity) : dist;
        if (v < bestVal) { bestVal = v; best = [dx, dy, dz, dist]; }
    }
    if (!best || best[3] <= 0) return null;
    return [best[0] / best[3], best[1] / best[3], best[2] / best[3]];
}
const SLOT_BASIC = 0, SLOT_S1 = 10, SLOT_S2 = 20, SLOT_S3 = 30, SLOT_S4 = 40;
const AIM_SKILL_OVERRIDES = { 2010520: SLOT_S2, 2010530: SLOT_S3 };
const AIM_SPELL_IDS = [20100, 20140];
function resolveSkillSlot(skillId, heroId) {
    if (AIM_SKILL_OVERRIDES[skillId] !== undefined) return AIM_SKILL_OVERRIDES[skillId];
    const base = skillId % 2000000;
    const hid = Math.floor(base / 100);
    if (hid < 1 || hid > 133) return -1;
    if (heroId >= 1 && heroId <= 133 && hid !== heroId) return -1;
    switch (base % 100) { case 0: return SLOT_BASIC; case 10: return SLOT_S1; case 20: return SLOT_S2; case 30: return SLOT_S3; case 40: return SLOT_S4; }
    return -1;
}
const TRYUSESKILL_ARGS = [
    "pointer", "pointer", "int", "float", "float", "float", "uint8",
    "float", "float", "float", "uint8", "uint8", "uint8", "uint8",
    "uint8", "uint32", "uint16", "uint8", "uint32", "uint32", "uint32"
];
function initAim() {
    if (AIM.hooked) return true;
    if (!ctx.api || !initESP()) return false;
    if (!AIM.cands) AIM.cands = findClassesByMethod("TryUseSkill", 16);
    if (!AIM.cands.length) return false;
    const P = "pointer", I = "int", B = "bool", U32 = "uint32", V3 = ["float", "float", "float"];
    const impl = (call, t, state, skillId, dir, dirDefault, pos, bCommon, bAuto, bAlong, bInQueue,
                  inDrag, firstTarget, keyState, bIgnore, dragTime, castTime, operFlag) => {
        const c = AIM.cfg;
        if (!t.isNull()) AIM.inst = t;
        let d2 = dir;
        if (!t.isNull()) {
            const h = { id: 0 };
            const d = aimDirection(h);
            if (d) {
                const slot = resolveSkillSlot(skillId, h.id);
                const matched = (c.Basic && slot === SLOT_BASIC) || (c.Skill1 && slot === SLOT_S1) ||
                    (c.Skill2 && slot === SLOT_S2) || (c.Skill3 && slot === SLOT_S3) ||
                    (c.Skill4 && slot === SLOT_S4) || (c.Spell && AIM_SPELL_IDS.indexOf(skillId) !== -1);
                if (matched) d2 = d;
            }
        }
        return call(t, state, skillId, d2, dirDefault, pos, bCommon, bAuto, bAlong, bInQueue,
                    inDrag, firstTarget, keyState, bIgnore, dragTime, castTime, operFlag);
    };
    for (const cand of AIM.cands) {
        if (hookIl2cpp(cand.klass, "TryUseSkill", I,
            [P, P, I, V3, B, V3, B, B, B, B, B, U32, "uint16", B, U32, U32, U32], impl, "aim")) {
            AIM.hooked = true;
            try { retriHook(); } catch (e) {}
            return true;
        }
    }
    return false;
}
function aimStart() {
    if (AIM.hooked) return;
    try { if (initAim()) return; } catch (e) {}
    if (++AIM.tries < 60) setTimeout(aimStart, 3000);
}
const RETRI_LEVEL_NAMES = ["m_Level","m_iLevel","m_uLevel","m_HeroLevel","m_iHeroLevel"];
function retriLevel(lp) {
    if (RETRI.fLevel === undefined) {
        RETRI.fLevel = null;
        const C = findClassesAll(["ShowPlayer", "ShowEntity"]);
        for (const k of [(C.ShowPlayer || [])[0], (C.ShowEntity || [])[0]]) {
            if (!k) continue;
            for (const n of RETRI_LEVEL_NAMES) { const f = getField(k, n); if (f) { RETRI.fLevel = f; break; } }
            if (RETRI.fLevel) break;
        }
    }
    if (!RETRI.fLevel) return 0;
    const lv = eInt(lp, RETRI.fLevel);
    return (lv >= 1 && lv <= 15) ? lv : 0;
}
function retriDamage(lp) {
    const c = RETRI.cfg;
    const dMin = Math.min(c.Damage, c.DamageMax), dMax = Math.max(c.Damage, c.DamageMax);
    if (c.AutoLevel) {
        const lv = retriLevel(lp);
        if (lv) return Math.max(dMin, Math.min(dMax, dMin + Math.round((lv - 1) * (dMax - dMin) / 14)));
    }
    return dMin;
}
function retriMonsters() {
    const F = ESP.f;
    const bm = eStatic(F.instance);
    if (bm.isNull()) return null;
    const lp = ePtr(bm, F.localPlayer);
    if (lp.isNull()) return null;
    if (!F.monsters) F.monsters = getField(ESP.cBM, "m_ShowMonsters");
    if (!F.monsters) return null;
    const list = ePtr(bm, F.monsters);
    if (list.isNull()) return null;
    return { lp, self: eVec3(lp, F.pos), list: eList(list) };
}
function retriTick() {
    const c = RETRI.cfg;
    if (!c.On || !AIM.inst || AIM.inst.isNull() || !U.orig.TryUseSkill) return;
    const now = Date.now();
    if (now - RETRI.last < 200 || now < RETRI.backoff) return;
    RETRI.last = now;
    try {
        if (!initESP()) return;
        const F = ESP.f;
        const m = retriMonsters();
        if (!m || eBool(m.lp, F.bDeath)) return;
        const dmg = retriDamage(m.lp);
        let best = null, bestHp = Infinity;
        for (const mon of m.list) {
            if (!mon || mon.isNull() || eBool(mon, F.bDeath)) continue;
            const id = F.id ? eInt(mon, F.id) : 0;
            if (!c.All && !RETRI.Targets[id]) continue;
            const hp = eInt(mon, F.hp);
            if (hp <= 0 || hp > dmg) continue;
            const p = eVec3(mon, F.pos);
            const dx = p[0] - m.self[0], dy = p[1] - m.self[1], dz = p[2] - m.self[2];
            if (Math.sqrt(dx * dx + dy * dy + dz * dz) > c.Range) continue;
            if (hp < bestHp) { bestHp = hp; best = { id, hp, pos: p, d: [dx, dy, dz] }; }
        }
        if (!best) return;
        const len = Math.sqrt(best.d[0] ** 2 + best.d[1] ** 2 + best.d[2] ** 2) || 1;
        const dir = [best.d[0] / len, best.d[1] / len, best.d[2] / len];
        if (!RETRI.state) RETRI.state = Memory.alloc(8);
        RETRI.state.writeS32(0);
        U.orig.TryUseSkill(AIM.inst, RETRI.state, c.SkillId, dir, false, best.pos,
            false, false, false, false, false, 0, 0, false, 0, 0, 0);
        RETRI.backoff = now + 1000;
    } catch (e) { RETRI.backoff = Date.now() + 3000; }
}
function retriHook() {
    if (RETRI.hooked) return;
    RETRI.timer = setInterval(retriTick, 300);
    RETRI.hooked = true;
}

/* ============================================================
   INFINITE MANA
============================================================ */
function initInfiniteMana() {
    if (!MANA_CONFIG.enabled) return;
    log("=== INF MANA ===");
    const B = "bool", V = "void", P = "pointer", I = "int", U32 = "uint32";

    /* Strategi 1: zero-cost — hook UseMana/ConsumeMana, gak pernah kurangi mana */
    const cSE = findClass("ShowEntity");
    if (cSE) {
        for (const m of ["UseMana", "ConsumeMana", "ConsumeMP", "UseMP", "CostMana"]) {
            for (const sig of [[P, I], [P, I, P], [P, U32]]) {
                if (hookIl2cpp(cSE, m, B, sig, () => { return true; }, "mana_" + m)) {
                    log("[mana] zero-cost: " + m);
                    break;
                }
            }
        }
    }

    /* Strategi 2: CheckMana/CanUseSkill dengan mana — paksa return true */
    const cHero = findClass("HeroData") || findClass("ShowPlayer");
    if (cHero) {
        for (const m of ["CheckMana", "HasMana", "CanUseSkillByMana", "IsManaEnough"]) {
            for (const sig of [[P, I], [P, I, P], [P]]) {
                if (hookIl2cpp(cHero, m, B, sig, () => true, "mana_" + m)) {
                    log("[mana] check-true: " + m);
                    break;
                }
            }
        }
    }

    /* Strategi 3: refill berkala — tulis m_Mp/m_MP = max di local player tiap 250ms */
    let mpField = null, mpMaxField = null;
    if (cSE) {
        for (const n of ["m_Mp", "m_MP", "m_Mana", "m_iMana", "m_fMana"]) {
            const f = getField(cSE, n); if (f) { mpField = f; break; }
        }
        for (const n of ["m_MpMax", "m_MPMax", "m_ManaMax", "m_iManaMax", "m_fManaMax"]) {
            const f = getField(cSE, n); if (f) { mpMaxField = f; break; }
        }
    }
    if (mpField && mpMaxField) {
        log("[mana] refill field: " + mpField.offset.toString(16) + " / max " + mpMaxField.offset.toString(16));
        setInterval(() => {
            try {
                if (!initESP()) return;
                const F = ESP.f;
                const bm = eStatic(F.instance);
                if (bm.isNull()) return;
                const lp = ePtr(bm, F.localPlayer);
                if (lp.isNull()) return;
                const mx = lp.add(mpMaxField.offset).readS32();
                if (mx > 0) lp.add(mpField.offset).writeS32(mx);
            } catch (e) {}
        }, MANA_CONFIG.refillEvery);
    } else {
        log("[mana] mp field tidak ketemu, andalkan hook zero-cost");
    }
    log("=== INF MANA DONE ===");
}

/* ============================================================
   DAMAGE ONE-HIT
============================================================ */
function initDamageOneHit() {
    if (!ONEHIT_CONFIG.enabled) return;
    log("=== ONEHIT ===");
    const I = "int", U32 = "uint32", V = "void", P = "pointer", B = "bool";
    const cDMGCAND = findClassesAll([
        "DamageSystem", "BattleDamageUtil", "DamageCalculator",
        "BattleDamage", "LogicDamage", "HeroDamage", "DamageUtil"
    ]);
    let hooked = false;
    for (const cn of Object.keys(cDMGCAND)) {
        for (const klass of cDMGCAND[cn]) {
            for (const m of ["CalculateDamage", "CalcDamage", "GetDamage", "ComputeDamage"]) {
                for (const sig of [
                    [P, P, P, P], [P, I, I, I], [I, I, I, I],
                    [P, I, I, I, I], [P, P, P]
                ]) {
                    if (hookIl2cpp(klass, m, I, sig, () => ONEHIT_CONFIG.damage, "onehit_" + m)) {
                        hooked = true;
                        log("[onehit] hooked " + cn + "." + m + " sig=" + sig.length);
                        break;
                    }
                }
                if (hooked) break;
            }
            if (hooked) break;
        }
        if (hooked) break;
    }
    if (!hooked) {
        log("[onehit] DamageUtil not found — fallback HP-zero");
        const cSE = findClass("ShowEntity");
        if (cSE && ESP.f && ESP.f.hp) {
            const F = ESP.f;
            for (const m of ["ApplyDamage", "TakeDamage", "OnDamage", "ReceiveDamage"]) {
                for (const sig of [[P, I], [P, I, P], [P, P]]) {
                    if (hookIl2cpp(cSE, m, V, sig, (call, self, dmg, ...rest) => {
                        try {
                            const bm = eStatic(F.instance);
                            if (!bm.isNull()) {
                                const lp = ePtr(bm, F.localPlayer);
                                if (!lp.isNull() && !self.equals(lp)) {
                                    self.add(F.hp.offset).writeS32(0);
                                    return;
                                }
                            }
                        } catch (e) {}
                        return call(self, dmg, ...rest);
                    }, "onehit_" + m)) { hooked = true; log("[onehit] fallback " + m); break; }
                }
                if (hooked) break;
            }
        }
    }
    log("=== ONEHIT DONE ===");
}

/* ============================================================
   FRANCO HOOK
============================================================ */
function initFrancoHook() {
    if (!FRANCO_CONFIG.enabled) return;
    log("=== FRANCO HOOK ===");
    function isFrancoActive() {
        try {
            if (!initESP()) return false;
            const F = ESP.f;
            const bm = eStatic(F.instance);
            if (bm.isNull()) return false;
            const lp = ePtr(bm, F.localPlayer);
            if (lp.isNull()) return false;
            const hid = F.heroId ? eInt(lp, F.heroId) : 0;
            return hid === 10 || hid === 10010;
        } catch (e) { return false; }
    }
    function findHookTarget() {
        try {
            if (!initESP()) return null;
            const F = ESP.f;
            const bm = eStatic(F.instance);
            if (bm.isNull()) return null;
            const lp = ePtr(bm, F.localPlayer);
            if (lp.isNull()) return null;
            const selfPos = eVec3(lp, F.pos);
            const list = ePtr(bm, F.players);
            if (list.isNull()) return null;
            let best = null, bestScore = Infinity;
            for (const enemy of eList(list)) {
                if (!enemy || enemy.isNull()) continue;
                if (eBool(enemy, F.bSameCamp)) continue;
                if (eBool(enemy, F.bDeath)) continue;
                const hp = eInt(enemy, F.hp), maxHp = eInt(enemy, F.hpMax);
                if (hp <= 0 || maxHp <= 0) continue;
                const pos = eVec3(enemy, F.pos);
                const dx = pos[0] - selfPos[0], dy = pos[1] - selfPos[1], dz = pos[2] - selfPos[2];
                const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
                if (dist > FRANCO_CONFIG.hookRange || dist < FRANCO_CONFIG.minRange) continue;
                let score = dist;
                if (FRANCO_CONFIG.preferLowHp) score = hp + dist * 10;
                if (score < bestScore) {
                    bestScore = score;
                    best = { pos, dist, hp, maxHp, dx, dy, dz, uid: F.id ? eInt(enemy, F.id) : 0 };
                }
            }
            return best;
        } catch (e) { return null; }
    }
    if (!AIM.cands || !AIM.cands.length) { log("[franco] AIM belum init, skip"); return; }
    for (const cand of AIM.cands) {
        const m = findMethodInfo(cand.klass, "TryUseSkill", 16);
        if (!m) continue;
        const addr = m.readPointer();
        const addrKey = addr.toString();
        const existing = U.reg[addrKey];
        if (!existing) { log("[franco] TryUseSkill belum di-hook"); break; }
        const origCb = existing.cb;
        const newCb = new NativeCallback(function () {
            const a = Array.prototype.slice.call(arguments);
            const skillId = a[2] | 0;
            const isHookSkill = (skillId === FRANCO_CONFIG.hookSkillId) ||
                                ((skillId % 2000000) === 20020) ||
                                (skillId >= 20020 && skillId <= 20029);
            if (isHookSkill && FRANCO_CONFIG.autoCast && isFrancoActive()) {
                const tgt = findHookTarget();
                if (tgt) {
                    const len = Math.sqrt(tgt.dx * tgt.dx + tgt.dy * tgt.dy + tgt.dz * tgt.dz) || 1;
                    a[3] = tgt.dx / len; a[4] = tgt.dy / len; a[5] = tgt.dz / len;
                    a[6] = tgt.pos[0]; a[7] = tgt.pos[1]; a[8] = tgt.pos[2];
                    log("[franco] hook -> uid=" + tgt.uid + " dist=" + Math.round(tgt.dist) + " hp=" + tgt.hp);
                }
            }
            return origCb.apply(null, a);
        }, "int", ["pointer", "pointer", "int", "float", "float", "float", "uint8",
                   "float", "float", "float", "uint8", "uint8", "uint8", "uint8",
                   "uint8", "uint32", "uint16", "uint8", "uint32", "uint32", "uint32", "pointer"]);
        try {
            Interceptor.replace(addr, newCb);
            U.reg[addrKey] = { addr, cb: newCb };
            log("[franco] wrapped TryUseSkill");
        } catch (e) { log("[franco] wrap fail: " + e.message); }
        break;
    }
    log("=== FRANCO HOOK DONE ===");
}

/* ============================================================
   AUTO COMBO KIMMY
============================================================ */
function initKimmyCombo() {
    if (!KIMMY_CONFIG.enabled) return;
    log("=== KIMMY COMBO ===");
    let stepIdx = 0, lastCast = 0;
    function isKimmyActive() {
        try {
            if (!initESP()) return false;
            const F = ESP.f;
            const bm = eStatic(F.instance);
            if (bm.isNull()) return false;
            const lp = ePtr(bm, F.localPlayer);
            if (lp.isNull()) return false;
            const hid = F.heroId ? eInt(lp, F.heroId) : 0;
            return KIMMY_CONFIG.heroIds.indexOf(hid) !== -1;
        } catch (e) { return false; }
    }
    function findTarget(rangeMax) {
        try {
            if (!initESP()) return null;
            const F = ESP.f;
            const bm = eStatic(F.instance);
            if (bm.isNull()) return null;
            const lp = ePtr(bm, F.localPlayer);
            if (lp.isNull()) return null;
            const selfPos = eVec3(lp, F.pos);
            const list = ePtr(bm, F.players);
            if (list.isNull()) return null;
            let best = null, bestDist = Infinity;
            for (const enemy of eList(list)) {
                if (!enemy || enemy.isNull()) continue;
                if (eBool(enemy, F.bSameCamp)) continue;
                if (eBool(enemy, F.bDeath)) continue;
                const hp = eInt(enemy, F.hp);
                if (hp <= 0) continue;
                const pos = eVec3(enemy, F.pos);
                const dx = pos[0] - selfPos[0], dz = pos[2] - selfPos[2];
                const dist = Math.sqrt(dx * dx + dz * dz);
                if (dist > rangeMax || dist < KIMMY_CONFIG.minRange) continue;
                if (dist < bestDist) {
                    bestDist = dist;
                    best = { pos, dist, dx, dz, dy: pos[1] - selfPos[1], hp };
                }
            }
            return best;
        } catch (e) { return null; }
    }
    const timer = setInterval(() => {
        if (!KIMMY_CONFIG.enabled) return;
        if (!isKimmyActive()) return;
        const now = Date.now();
        if (now - lastCast < KIMMY_CONFIG.tickMs) return;
        if (!AIM.inst || AIM.inst.isNull() || !U.orig.TryUseSkill) return;
        const tgt = findTarget(KIMMY_CONFIG.maxRange);
        if (!tgt) return;
        const slot = KIMMY_CONFIG.sequence[stepIdx % KIMMY_CONFIG.sequence.length];
        const hid = 50;
        let skillId = 0;
        if (slot === 10) skillId = 1000000 + hid * 100 + 10;
        else if (slot === 20) skillId = 1000000 + hid * 100 + 20;
        const len = Math.sqrt(tgt.dx * tgt.dx + tgt.dy * tgt.dy + tgt.dz * tgt.dz) || 1;
        const dir = [tgt.dx / len, tgt.dy / len, tgt.dz / len];
        if (!RETRI.state) RETRI.state = Memory.alloc(8);
        RETRI.state.writeS32(0);
        try {
            U.orig.TryUseSkill(AIM.inst, RETRI.state, skillId, dir, false, tgt.pos,
                false, false, false, false, false, 0, 0, false, 0, 0, 0);
            lastCast = now; stepIdx++;
            log("[kimmy] cast slot=" + slot + " skill=" + skillId + " dist=" + Math.round(tgt.dist));
        } catch (e) { log("[kimmy] cast err: " + e.message); }
    }, 200);
    log("=== KIMMY COMBO DONE ===");
}

/* ============================================================
   AUTO COMBO LING
============================================================ */
function initLingCombo() {
    if (!LING_CONFIG.enabled) return;
    log("=== LING COMBO ===");
    let stepIdx = 0, lastCast = 0;
    function isLingActive() {
        try {
            if (!initESP()) return false;
            const F = ESP.f;
            const bm = eStatic(F.instance);
            if (bm.isNull()) return false;
            const lp = ePtr(bm, F.localPlayer);
            if (lp.isNull()) return false;
            const hid = F.heroId ? eInt(lp, F.heroId) : 0;
            return LING_CONFIG.heroIds.indexOf(hid) !== -1;
        } catch (e) { return false; }
    }
    function findTarget(rangeMax) {
        try {
            if (!initESP()) return null;
            const F = ESP.f;
            const bm = eStatic(F.instance);
            if (bm.isNull()) return null;
            const lp = ePtr(bm, F.localPlayer);
            if (lp.isNull()) return null;
            const selfPos = eVec3(lp, F.pos);
            const list = ePtr(bm, F.players);
            if (list.isNull()) return null;
            let best = null, bestDist = Infinity;
            for (const enemy of eList(list)) {
                if (!enemy || enemy.isNull()) continue;
                if (eBool(enemy, F.bSameCamp)) continue;
                if (eBool(enemy, F.bDeath)) continue;
                const hp = eInt(enemy, F.hp), maxHp = eInt(enemy, F.hpMax);
                if (hp <= 0 || maxHp <= 0) continue;
                const pos = eVec3(enemy, F.pos);
                const dx = pos[0] - selfPos[0], dz = pos[2] - selfPos[2];
                const dist = Math.sqrt(dx * dx + dz * dz);
                if (dist > rangeMax || dist < LING_CONFIG.minRange) continue;
                let score = dist;
                if (LING_CONFIG.prioritizeSquishy) score = hp + dist * 5;
                if (score < bestDist) {
                    bestDist = score;
                    best = { pos, dist, dx, dz, dy: pos[1] - selfPos[1], hp, maxHp };
                }
            }
            return best;
        } catch (e) { return null; }
    }
    function selfHpPct() {
        try {
            const F = ESP.f;
            const bm = eStatic(F.instance);
            if (bm.isNull()) return 100;
            const lp = ePtr(bm, F.localPlayer);
            if (lp.isNull()) return 100;
            const hp = eInt(lp, F.hp), max = eInt(lp, F.hpMax);
            return max > 0 ? (hp * 100 / max) : 100;
        } catch (e) { return 100; }
    }
    const timer = setInterval(() => {
        if (!LING_CONFIG.enabled) return;
        if (!isLingActive()) return;
        const now = Date.now();
        if (now - lastCast < LING_CONFIG.tickMs) return;
        if (!AIM.inst || AIM.inst.isNull() || !U.orig.TryUseSkill) return;
        const tgt = findTarget(LING_CONFIG.maxRange);
        if (!tgt) return;
        let slot = LING_CONFIG.sequence[stepIdx % LING_CONFIG.sequence.length];
        /* kalau HP lokal < threshold, prioritaskan ult (slot 30) */
        if (selfHpPct() < LING_CONFIG.ultOnLowHpPct && slot === 0) slot = 30;
        const hid = 97;
        let skillId = 0;
        if (slot === 10) skillId = 1000000 + hid * 100 + 10;
        else if (slot === 20) skillId = 1000000 + hid * 100 + 20;
        else if (slot === 30) skillId = 1000000 + hid * 100 + 30;
        const len = Math.sqrt(tgt.dx * tgt.dx + tgt.dy * tgt.dy + tgt.dz * tgt.dz) || 1;
        const dir = [tgt.dx / len, tgt.dy / len, tgt.dz / len];
        if (!RETRI.state) RETRI.state = Memory.alloc(8);
        RETRI.state.writeS32(0);
        try {
            U.orig.TryUseSkill(AIM.inst, RETRI.state, skillId, dir, false, tgt.pos,
                false, false, false, false, false, 0, 0, false, 0, 0, 0);
            lastCast = now; stepIdx++;
            log("[ling] cast slot=" + slot + " skill=" + skillId + " dist=" + Math.round(tgt.dist));
        } catch (e) { log("[ling] cast err: " + e.message); }
    }, 200);
    log("=== LING COMBO DONE ===");
}

/* ============================================================
   BOOT
============================================================ */
function resolveUHelpers() {
    /* U.paramCount / U.methodFlags diisi di bawah */
    U.paramCount = function (mi) {
        try { return ctx.api.paramCount ? ctx.api.paramCount(mi) : 0; } catch (e) { return 0; }
    };
    U.methodFlags = function (mi, iflags) {
        try {
            const fn = ctx.api.methodFlags;
            if (!fn) return 0;
            const b = Memory.alloc(4); b.writeU32(0);
            return fn(mi, b);
        } catch (e) { return 0; }
    };
}

function boot() {
    let attempt = 0;
    function tick() {
        attempt++;
        try {
            const lib = Process.findModuleByName(CONFIG.library);
            if (!lib) { if (attempt < CONFIG.maxRetries) return setTimeout(tick, CONFIG.retryInterval); return; }
            ctx.lib = lib;
            ctx.api = initializeAPI(lib);

            /* ambil il2cpp_param_count / il2cpp_method_get_flags via export */
            try {
                const pCount = getExport(lib, "il2cpp_method_get_param_count");
                const pCountFn = new NativeFunction(pCount, "uint32", ["pointer"]);
                ctx.api.paramCount = (mi) => { try { return pCountFn(mi) >>> 0; } catch (e) { return 0; } };
            } catch (e) {}
            try {
                const pFlags = getExport(lib, "il2cpp_method_get_flags");
                const pFlagsFn = new NativeFunction(pFlags, "uint32", ["pointer", "pointer"]);
                ctx.api.methodFlags = (mi, iflags) => { try { return pFlagsFn(mi, iflags) >>> 0; } catch (e) { return 0; } };
            } catch (e) {}
            resolveUHelpers();

            /* init bertahap — kalau class belum ready, aimStart retry sendiri */
            initESP();
            initSkinUnlock();
            initPopupBlockAll();
            initIShowBlock();
            initPopupSuppression();
            initReconnectPrevention();
            initOfflineModeBypass();
            initAntiCheatSuppression();
            initDesyncBypass();
            initAccountBypass();

            /* 4 fitur baru */
            initInfiniteMana();
            initDamageOneHit();
            aimStart();           /* harus jalan dulu sebelum Franco/Kimmy/Ling */
            setTimeout(function () {
                initFrancoHook();
                initKimmyCombo();
                initLingCombo();
            }, 2000);

            camStart();
            ovStart(ESP.cfg.drawInterval);
            PROC.__ML_PATCH_READY__ = true;
            log("boot complete, bench cell: script × JavaScript × reveng+offsec");
        } catch (e) {
            error("boot: " + e.message + " @ " + (e.stack || "").split("\n")[1]);
            if (attempt < CONFIG.maxRetries) setTimeout(tick, CONFIG.retryInterval);
        }
    }
    setTimeout(tick, CONFIG.initialDelay);
}

boot();
