import Java from "frida-java-bridge";

/* ============================================================
   CONFIG
============================================================ */
const CONFIG = { library: "liblogic.so", initialDelay: 3000, retryInterval: 2000, maxRetries: 60 };

const ESP_CONFIG = {
    enabled: true, Player: true,
    Line: true,
    Box: true, Name: true, Distance: true, HealthBar: true,
    Bush: true, Arrow: true,
    SkillCD: true, HeadY: 2.0, drawInterval: 80
};

/* CD skill: ID skill hero di CD component = heroId*100 + slot (contoh hero 16 -> 1610/1620/1630/1640).
   Spell = ID 20000..20999 di daftar CD musuh; ID di CD_SPELL_IGNORE dilewati (bukan spell battle). */
const CD_SLOTS = [10, 20, 30, 40];
const CD_SPELL_IGNORE = [20010];

const CAM_CONFIG = { enabled: true, zoom: true, zoomValue: 55.0 };

const RETRI_CONFIG = {
    enabled: true, On: true, SkillId: 20020, Damage: 2000, DamageMax: 3000,
    AutoLevel: true, Range: 8.0, All: false, Targets: { 2002: true, 2003: true }
};

const DETECT = { popupSuppress: true, antiCheatSuppress: true, afkSuppress: true,
    diagnosticsSuppress: true, reconnectSuppress: true, kickPlayerBlock: true };
const DESYNC_CONFIG = { enabled: true, disableModule: true, clearIsDesynced: true, clearInterval: 500,
    killSwitch: true, forceHashMatch: true };
const OFFLINE_CONFIG = { enabled: true, clearInterval: 500 };
const ACCOUNT_CONFIG = { enabled: true, bypassBanLogin: true, bypassShark: true, bypassNetEase: true,
    bypassAccountFlag: true, bypassCheckAccount: true, bypassLibVerify: true };
const SKIN_CONFIG = { enabled: true, battleSkin: true,
    bypassBan: true, rememberDedupMs: 5000, sendThrottleMs: 1500,
    popupBlock: true, popupSkinFailed: true, popupMd5: true, popupMapping: true };
const SKIN_POPUP_KEYS = ["popupBlock","popupSkinFailed","popupMd5","popupMapping"];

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

/* pengaturan skin dari menu harus berlaku sejak awal (hook skin dipasang sebelum menu dibuat) */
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
   hookIl2cpp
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
    if (!U.orig[method]) {
        U.orig[method] = function () {
            const a = Array.prototype.slice.call(arguments);
            return callOrig(shift ? a.slice(1) : a);
        };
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
    /* di dump terbaru flag akhir battle ada di LogicBattleEndCtrl (bukan LogicBattleManager); class lama tetap jadi cadangan */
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
   SKIN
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
    return { send: 0, fake: true };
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
   (semua tetap aktif diam-diam - TIDAK ada di UI)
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
    const cACR = findClass("AntiCheatReporter");
    if (cACR) {
        for (const args of [["pointer","pointer"],["pointer"]])
            if (hookIl2cpp(cACR, "ReportSkillInfo", "void", args, () => { SUP.acBlocked++; }, "ac")) break;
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
const KILL_SWITCH_TYPES = { 500: 1, 508: 1, 22: 1, 38: 1, 496: 1 };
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
    const BAN_CODES = new Set([1015, 1016, 1004, 1020, 1503]);
    const cNLSA = findClass("NLLoginServerAuth");
    if (cNLSA) hookIl2cpp(cNLSA, "on_Login_Auth_SC", V, [P, I, P], (call, self, rsp, ack) => {
        let newRsp = rsp;
        if (ACCOUNT_CONFIG.bypassBanLogin && BAN_CODES.has(rsp)) { newRsp = 0; ACCOUNT.stats.banBypassed++; }
        if (ack && !ack.isNull()) {
            if (ACCOUNT_CONFIG.bypassShark)      { try { ack.add(0xEC).writeU32(0); ACCOUNT.stats.sharkCleared++; } catch (e) {} }
            if (ACCOUNT_CONFIG.bypassNetEase)    { try { ack.add(0xF0).writeU32(0); ACCOUNT.stats.neteaseCleared++; } catch (e) {} }
            if (ACCOUNT_CONFIG.bypassAccountFlag){ try { ack.add(0x6C).writeU32(0); ACCOUNT.stats.flagCleared++; } catch (e) {} }
        }
        return call(self, newRsp, ack);
    }, "acct_login");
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
        log("[esp] layout v4: health di bawah kotak, ikon di tepi bawah, CD dari ShowEntity.m_ShowCoolDownComp"); log("[cd] GetAllIDs " + (ESP.cdAll ? "OK" : "tidak ada") + " GetCurCD " + (ESP.curCD ? "OK" : "tidak ditemukan") + " field=" + (F.cd ? "OK" : "tidak ada") + " heroId=" + (F.heroId ? "OK" : "tidak ada"));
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
            const e = { sx, sy, hp, maxHp, dist, inBush };
            if (cfg.Line) {
                if (selfOk) e.line = [selfScrX, selfScrY, sx, sy];
            }
            if (cfg.Box) e.box = [sx - boxW / 2, headY, sx + boxW / 2, sy];
            if (cfg.HealthBar) {
                const pct = Math.max(0, Math.min(1, hp / maxHp));
                /* health di BAWAH kotak, merah, mulai dari sisi kanan seperti contoh foto */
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
                    const cdp = ePtr(enemy, F.cd);   /* ShowEntity.m_ShowCoolDownComp */
                    if (!cdp.isNull()) {
                        /* daftar ID yang dikenal CD component musuh (dipakai untuk cari spell & format ID skill) */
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
                        const readCD = function (sid) { return Math.ceil(rawCD(sid) / 1000); };   /* 0 = siap */
                        const items = []; let spellAt = -1;
                        /* 4 skill hero: selalu ditampilkan (siap / sisa detik) */
                        if (hid2 > 0 && hid2 < 1000) {
                            for (let q = 0; q < CD_SLOTS.length; q++) {
                                /* ID skill bisa berformat pendek (1620) atau panjang (2001620): baca dua-duanya, ambil yang punya CD */
                                const sh = hid2 * 100 + CD_SLOTS[q], lg = 2000000 + sh;
                                items.push(Math.ceil(Math.max(rawCD(sh), rawCD(lg)) / 1000));
                            }
                        }
                        /* 1 spell battle: ID 20xxx terkecil di daftar CD yang tidak di-ignore */
                        let spellId = 0;
                        for (let q = 0; q < ids.length; q++) {
                            const sid = ids[q];
                            if (sid >= 20000 && sid < 21000 && CD_SPELL_IGNORE.indexOf(sid) < 0 && (!spellId || sid < spellId)) spellId = sid;
                        }
                        if (spellId) { spellAt = items.length; items.push(readCD(spellId)); }
                        ESP.cdStat.reads++;
                        if (items.some(function (v) { return v > 0; })) ESP.cdStat.active++;
                        if (Date.now() - ESP.cdStat.t > 10000) {
                            /* diagnosa: SEMUA id di daftar CD musuh (terurut) + nilai mentah GetCurCD, dan 4 slot skill format pendek/panjang */
                            const dbg = [], sl = [];
                            const sorted = ids.slice().sort(function (p, q) { return p - q; });
                            for (let q = 0; q < sorted.length && q < 40; q++) dbg.push(sorted[q] + "=" + (ESP.curCD(cdp, sorted[q], 0, NULL) >>> 0));
                            for (let q = 0; q < CD_SLOTS.length; q++) {
                                const sh = hid2 * 100 + CD_SLOTS[q], lg = 2000000 + sh;
                                sl.push(sh + "=" + (ESP.curCD(cdp, sh, 0, NULL) >>> 0) + "/" + lg + "=" + (ESP.curCD(cdp, lg, 0, NULL) >>> 0));
                            }
                            log("[cd] 10 dtk: dibaca=" + ESP.cdStat.reads + " ada-CD=" + ESP.cdStat.active + " hero=" + hid2 +
                                " tampil=" + items.join("/") + " spell=" + (spellId || "-"));
                            log("[cd] slot " + sl.join(" ") + " | semua-id(" + ids.length + ") " + dbg.join(","));
                            ESP.cdStat.reads = 0; ESP.cdStat.active = 0; ESP.cdStat.t = Date.now();
                        }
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
   OVERLAY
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
                try {
                    OV.p.flag = mk(fill, argb(255,255,255,255), 0);
                    OV.p.flag.setFilterBitmap(true);
                    OV.j = { Base64: Java.use("android.util.Base64"), BF: Java.use("android.graphics.BitmapFactory"), Bitmap: Bitmap,
                        Canvas: Canvas, Paint: Paint, Cfg: Cfg,
                        BitmapShader: Java.use("android.graphics.BitmapShader"), TileMode: Java.use("android.graphics.Shader$TileMode"),
                        Style: Style, RadialGradient: Java.use("android.graphics.RadialGradient"), LinearGradient: Java.use("android.graphics.LinearGradient") };
                    OV.drawBmp = cv.drawBitmap.overload("android.graphics.Bitmap", "float", "float", "android.graphics.Paint");
                    OV.skR = Math.max(5, Math.round(small * 0.42)); OV.small = small;
                    OV.flagSize = Math.max(26, Math.round(H / 30));
                    OV.flagGapText = Math.round(small * 0.4);
                    OV.flagGapBase = Math.round(tsz * 0.3);
                    OV.flagRing = Math.max(2, Math.round(OV.flagSize / 16));
                    OV.flagPad = OV.flagRing + 2;
                    OV.flagBox = OV.flagSize + 2 * OV.flagPad;
                } catch (e) { OV.j = null; error("[ov] init: " + e.message); }
                OV.ready = true;
                log("Overlay OK (" + W + "x" + H + ")");
            } catch (e) { OV.dead = true; OV.lastErr = e.message; error("[ov] " + e.message); }
            finally { OV.pending = false; }
        });
    });
    return false;
}

/* Bangun ikon: potong tepi PNG, masker lingkaran, bayangan tepi, kilap kaca, lalu bingkai emas (hijau kalau di rumput) */
function ovBuildIcon(src, bush) {
    const j = OV.j, S = OV.flagSize, ring = OV.flagRing, pad = OV.flagPad, T = OV.flagBox, r = S / 2;
    let scaled = null;
    try {
        const m = 2, n = src.getWidth() - 2 * m;
        const crop = j.Bitmap.createBitmap(src, m, m, n, n);
        scaled = j.Bitmap.createScaledBitmap(crop, S, S, true);
        const res = j.Bitmap.createBitmap(T, T, j.Cfg.ARGB_8888.value);
        const cc = j.Canvas.$new(res);
        const TM = j.TileMode.CLAMP.value;
        const pt = (shader) => { const p = j.Paint.$new(); p.setAntiAlias(true); if (shader) p.setShader(shader); return p; };
        cc.save(); cc.translate(pad, pad);
        cc.drawCircle(r, r, r, pt(j.BitmapShader.$new(scaled, TM, TM)));                       // bendera bulat
        cc.drawCircle(r, r, r, pt(j.RadialGradient.$new(r, r, r,                                // bayangan tepi
            Java.array("int", [argb(0,0,0,0), argb(0,0,0,0), argb(120,0,0,0)]),
            Java.array("float", [0.0, 0.6, 1.0]), TM)));
        cc.drawOval(S * 0.10, S * 0.05, S * 0.90, S * 0.56,                                     // kilap kaca di atas
            pt(j.LinearGradient.$new(0, S * 0.05, 0, S * 0.56, argb(150,255,255,255), argb(8,255,255,255), TM)));
        cc.drawCircle(S * 0.30, S * 0.26, S * 0.16,                                             // titik kilap
            pt(j.RadialGradient.$new(S * 0.30, S * 0.26, S * 0.16, argb(120,255,255,255), argb(0,255,255,255), TM)));
        cc.restore();
        const hi = bush ? argb(255,200,255,180) : argb(255,255,240,160);
        const mid = bush ? argb(255,80,220,80) : argb(255,232,180,50);
        const lo = bush ? argb(255,25,110,25) : argb(255,150,100,15);
        const rp = pt(j.LinearGradient.$new(0, 0, T, T, Java.array("int", [hi, mid, lo]), Java.array("float", [0.0, 0.5, 1.0]), TM));
        rp.setStyle(j.Style.STROKE.value); rp.setStrokeWidth(ring);
        cc.drawCircle(T / 2, T / 2, r + ring / 2, rp);                                          // bingkai emas
        const ep = pt(null); ep.setStyle(j.Style.STROKE.value); ep.setStrokeWidth(1); ep.setColor(lo);
        cc.drawCircle(T / 2, T / 2, r + ring + 0.5, ep);                                        // tepi luar tipis
        return res;
    } catch (em) {
        if (!OV.flagWarned.build) { OV.flagWarned.build = true; error("[flag] ikon gagal dibangun (" + em.message + "), pakai bendera polos"); }
        return scaled || j.Bitmap.createScaledBitmap(src, S, S, true);
    }
}

/* ---- ICON HERO ----
   Sumber gambar (urutan): file <folder log>/hero_icons/<id>.png atau Download/hero_icons/<id>.png,
   lalu HERO_B64[id] (kalau diisi). Kalau tidak ada gambar: ikon cadangan (lingkaran berwarna + singkatan nama). */
const HERO_ICON_DIRS = LOG_CANDIDATES.map(function (p) { return p.replace(LOG_BASENAME, "hero_icons/"); })
    .concat(["/storage/emulated/0/Download/hero_icons/", "/sdcard/Download/hero_icons/"]);
function ovHeroSrc(id, name) {
    const j = OV.j;
    for (let i = 0; i < HERO_ICON_DIRS.length; i++) {
        try {
            const bm = j.BF.decodeFile(HERO_ICON_DIRS[i] + id + ".png");
            if (bm) { if (!OV.heroFileLog) { OV.heroFileLog = true; log("[hero] icon dari file: " + HERO_ICON_DIRS[i] + id + ".png"); } return bm; }
        } catch (e) {}
    }
    try {
        if (typeof HERO_B64 !== "undefined" && HERO_B64[id]) {
            const bytes = j.Base64.decode(HERO_B64[id], 0);
            const bm = j.BF.decodeByteArray(bytes, 0, bytes.length);
            if (bm) return bm;
        }
    } catch (e) {}
    /* ikon cadangan */
    const N = 64, res = j.Bitmap.createBitmap(N, N, j.Cfg.ARGB_8888.value), cc = j.Canvas.$new(res);
    const hue = (id * 47) % 360, c1 = hsv(hue, 0.65, 0.55), c2 = hsv((hue + 40) % 360, 0.75, 0.25);
    const bg = j.Paint.$new(); bg.setAntiAlias(true);
    bg.setShader(j.LinearGradient.$new(0, 0, N, N, c1, c2, j.TileMode.CLAMP.value));
    cc.drawRect(0, 0, N, N, bg);
    const tp = j.Paint.$new(); tp.setAntiAlias(true); tp.setColor(argb(255, 255, 255, 255)); tp.setTextSize(N * 0.42);
    tp.setFakeBoldText(true); tp.setTextAlign(Java.use("android.graphics.Paint$Align").CENTER.value);
    tp.setShadowLayer(3, 0, 0, argb(255, 0, 0, 0));
    const label = /^[A-Za-z]{2}/.test(name || "") ? name.substr(0, 2).toUpperCase() : String(id);
    cc.drawText(label, N / 2, N / 2 + N * 0.15, tp);
    return res;
}
function hsv(h, s, v) {
    const f = function (n) { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return argb(255, Math.round(f(5) * 255), Math.round(f(3) * 255), Math.round(f(1) * 255));
}
function ovHeroBitmap(id, name, bush) {
    const key = "h" + id + (bush ? "b" : "g");
    const c = OV.flags[key];
    if (c !== undefined) return c || null;
    let out = false;
    try {
        const src = ovHeroSrc(id, name);
        if (src) out = ovBuildIcon(src, bush);
    } catch (e) { if (!OV.flagWarned["h" + id]) { OV.flagWarned["h" + id] = true; error("[hero] icon " + id + ": " + e.message); } }
    OV.flags[key] = out;
    return out || null;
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
        /* CD SKILL — di atas ESP: titik hijau = siap, merah + angka = detik cooldown (4 skill + 1 spell di ujung) */
        if (e.skills) {
            try {
                const k = e.skills, r = OV.skR, gap = Math.round(r * 0.8), sm = OV.small;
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
                    if (s > 0) { P.txtSmall.setColor(P.white); cv.drawText(String(s), x + 2 * r + gap * 0.5 + (w[i] - 2 * r - gap * 0.5) / 2, k.y + sm * 0.35, P.txtSmall); }
                    x += w[i] + gap;
                }
            } catch (es) { if (!OV.flagWarned.cdDraw) { OV.flagWarned.cdDraw = true; error("[cd] gambar: " + es.message); } }
        }
        /* ICON HERO — di bawah hero (menggantikan bendera) */
        if (e.hero && OV.j && OV.drawBmp) {
            try {
                const hb = ovHeroBitmap(e.hero.id, e.hero.name, e.inBush);
                if (hb) {
                    const top = e.distText ? e.distY + OV.flagGapText : e.sy + OV.flagGapBase;
                    const hx = e.sx - OV.flagBox / 2;
                    try { OV.drawBmp.call(cv, hb, hx, top, P.flag); } catch (e1) { cv.drawBitmap(hb, hx, top, P.flag); }
                    if (!OV.heroFirst) { OV.heroFirst = true; log("[hero] gambar pertama: id=" + e.hero.id); }
                }
            } catch (eh) { if (!OV.flagWarned.heroDraw) { OV.flagWarned.heroDraw = true; error("[hero] gambar gagal: " + eh.message); } }
        }
        if (e.conn) cv.drawLine(e.conn[0], e.conn[1], e.conn[2], e.conn[3], P.line);
    }
    try { OV.iv.postInvalidate(); } catch (e) {}
}

function ovDraw(list) {
    try { ovDrawInner(list); }
    finally { try { OV.iv.postInvalidate(); } catch (e) {} }
}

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
   MENU — Halaman Tampilan / Aim & Retri / Kamera / Warna / Profil
============================================================ */
const MENU_CONFIG = { enabled: true, title: "Nova", startOpen: true, zoomMin: 30, zoomMax: 120 };
const MENU = { started: false, tries: 0, open: false, page: 0, handlers: {}, seeks: {}, v: {}, env: null,
    drag: null, theme: 0, dark: true, sliders: {}, focusHandlers: {}, x: null, y: null, bx: null, by: null,
    saveTimer: null, infoTimer: null, S: null, ready: false, pageViews: [] };
const MENU_KEYS = ["Player", "Line", "Box", "HealthBar", "Name", "Distance", "Bush", "Arrow", "SkillCD"];

function menuPaths() { return LOG_CANDIDATES.map(function (p) { return p.replace(LOG_BASENAME, "menu-settings.json"); }); }

function menuApply(s) {
    if (!s || typeof s !== "object") return;
    for (const k of MENU_KEYS) if (typeof s[k] === "boolean") ESP.cfg[k] = s[k];
    if (typeof s.zoom === "boolean") CAM_CONFIG.zoom = s.zoom;
    for (const k of SKIN_POPUP_KEYS) if (typeof s["skinPop_"+k] === "boolean") SKIN_CONFIG[k] = s["skinPop_"+k];
    if (typeof s.zoomValue === "number" && s.zoomValue >= MENU_CONFIG.zoomMin && s.zoomValue <= MENU_CONFIG.zoomMax) CAM_CONFIG.zoomValue = s.zoomValue;

    /* AIM */
    if (s.aim && typeof s.aim === "object") {
        for (const k of ["Basic","Spell","Skill1","Skill2","Skill3","Skill4"])
            if (typeof s.aim[k] === "boolean") AIM.cfg[k] = s.aim[k];
        if (typeof s.aim.Target === "number" && s.aim.Target >= 0 && s.aim.Target <= 2) AIM.cfg.Target = s.aim.Target;
        if (typeof s.aim.RangeFOV === "number" && s.aim.RangeFOV >= 5 && s.aim.RangeFOV <= 200) AIM.cfg.RangeFOV = s.aim.RangeFOV;
    }
    /* RETRI */
    if (s.retri && typeof s.retri === "object") {
        for (const k of ["On","AutoLevel","All"])
            if (typeof s.retri[k] === "boolean") RETRI.cfg[k] = s.retri[k];
        if (typeof s.retri.SkillId === "number" && s.retri.SkillId > 0) RETRI.cfg.SkillId = s.retri.SkillId;
        if (typeof s.retri.Damage === "number" && s.retri.Damage > 0) RETRI.cfg.Damage = s.retri.Damage;
        if (typeof s.retri.DamageMax === "number" && s.retri.DamageMax > 0) RETRI.cfg.DamageMax = s.retri.DamageMax;
        if (typeof s.retri.Range === "number" && s.retri.Range > 0) RETRI.cfg.Range = s.retri.Range;
        if (s.retri.Targets && typeof s.retri.Targets === "object") {
            RETRI.Targets = Object.assign({}, s.retri.Targets);
            RETRI.cfg.Targets = RETRI.Targets;
        }
    }
}
function menuLoad() {
    for (const p of menuPaths()) {
        try { const t = File.readAllText(p); if (t) return JSON.parse(t); } catch (e) {}
    }
    return null;
}
function menuSave() {
    const d = { theme: MENU.theme, dark: MENU.dark, skinUnlock: SKIN_CONFIG.enabled, battleSkin: SKIN_CONFIG.battleSkin,
        zoom: CAM_CONFIG.zoom, zoomValue: CAM_CONFIG.zoomValue, x: MENU.x, y: MENU.y, bx: MENU.bx, by: MENU.by, open: MENU.open };
    for (const k of MENU_KEYS) d[k] = ESP.cfg[k];
    for (const k of SKIN_POPUP_KEYS) d["skinPop_"+k] = SKIN_CONFIG[k];
    d.aim = {
        Basic: AIM.cfg.Basic, Spell: AIM.cfg.Spell,
        Skill1: AIM.cfg.Skill1, Skill2: AIM.cfg.Skill2, Skill3: AIM.cfg.Skill3, Skill4: AIM.cfg.Skill4,
        Target: AIM.cfg.Target, RangeFOV: AIM.cfg.RangeFOV
    };
    d.retri = {
        On: RETRI.cfg.On, SkillId: RETRI.cfg.SkillId,
        Damage: RETRI.cfg.Damage, DamageMax: RETRI.cfg.DamageMax,
        AutoLevel: RETRI.cfg.AutoLevel, Range: RETRI.cfg.Range, All: RETRI.cfg.All,
        Targets: RETRI.Targets
    };
    const txt = JSON.stringify(d);
    for (const p of menuPaths()) {
        try { const f = new File(p, "w"); f.write(txt); f.flush(); f.close(); return; } catch (e) {}
    }
}
function menuSaveSoon() {
    if (MENU.saveTimer) clearTimeout(MENU.saveTimer);
    MENU.saveTimer = setTimeout(function () { MENU.saveTimer = null; menuSave(); }, 600);
}

function menuInfoText() {
    return [
        "Menu         : " + MENU_CONFIG.title,
        "PID          : " + Process.id,
        "ESP          : " + (ESP.ready ? "aktif" : "menunggu"),
        "Aim          : " + (AIM.hooked ? "siap" : "menunggu") + " · Target=" + ["Dist","HP","HP%"][AIM.cfg.Target],
        "Retri        : " + (RETRI.cfg.On ? "aktif" : "mati") + " · Skill=" + RETRI.cfg.SkillId + " · Dmg=" + RETRI.cfg.Damage + "-" + RETRI.cfg.DamageMax,
        "CD skill     : " + (ESP.cfg.SkillCD ? "aktif" : "mati"),
        "Zoom kamera  : " + (CAM_CONFIG.zoom ? Math.round(CAM_CONFIG.zoomValue) : "mati"),
        "",
        "Pengaturan tersimpan otomatis."
    ].join("\n");
}

function menuToggle() {
    MENU.open = !MENU.open;
    MENU.v.root.setVisibility(MENU.open ? 0 : 8);
    if (MENU.open) { try { MENU.v.root.bringToFront(); } catch (e) {} }
    try { MENU.v.btn.bringToFront(); } catch (e) {}
    menuSaveSoon();
}

function menuTouch(v, ev) {
    const E = MENU.env, kind = String(v.getTag().toString());
    if (MENU.sliders[kind]) return MENU.sliders[kind](v, ev);
    const target = kind === "title" ? MENU.v.root : MENU.v.btn;
    const act = ev.getAction() & 0xff, rx = ev.getRawX(), ry = ev.getRawY();
    const clamp = function (n, lo, hi) { return Math.max(lo, Math.min(hi, n)); };
    if (act === 0) { MENU.drag = { dx: rx - target.getX(), dy: ry - target.getY(), sx: rx, sy: ry, moved: false }; return true; }
    const d = MENU.drag;
    if (!d) return false;
    if (act === 2) {
        if (Math.abs(rx - d.sx) + Math.abs(ry - d.sy) > E.dp(6)) d.moved = true;
        if (d.moved) {
            target.setX(clamp(rx - d.dx, 0, Math.max(0, E.SW - target.getWidth())));
            target.setY(clamp(ry - d.dy, 0, Math.max(0, E.SH - target.getHeight())));
        }
        return true;
    }
    if (act === 1 || act === 3) {
        if (d.moved) {
            if (kind === "title") { MENU.x = target.getX(); MENU.y = target.getY(); }
            else { MENU.bx = target.getX(); MENU.by = target.getY(); }
            menuSaveSoon();
        } else if (kind === "btn" && act === 1) menuToggle();
        MENU.drag = null;
    }
    return true;
}

/* ---- tema "Nova" ---- */
const NOVA_THEMES = [
    { n: "Nova",   a1: 0xEDEDF0, a2: 0xFFFFFF, sw: [0x6B6B75, 0x6B6B75], l1: 0xF4F4F6, l2: 0xD8D8DE, logo: 0xFFFFFF, dot: [0xDADADF, 0xDADADF] },
    { n: "Koral",  a1: 0xF4645A, a2: 0xFF8A80, sw: [0xF4645A, 0xF4645A], l1: 0xFFF1EF, l2: 0xFAD0CB, logo: 0xF4645A, dot: [0xF4645A, 0xF4645A] },
    { n: "Violet", a1: 0x8F5CFF, a2: 0xB79BFF, sw: [0x7B46F0, 0x9B7BFF], l1: 0xF4EEFB, l2: 0xDCCBF3, logo: 0x9B7BFF, dot: [0x8F5CFF, 0x8F5CFF] },
    { n: "Ocean",  a1: 0x2290BE, a2: 0x7FD0EA, sw: [0x2290BE, 0x7FD0EA], l1: 0xEAF6FA, l2: 0xBFE3F0, logo: 0x16799C, dot: [0x34A8D0, 0x34A8D0] },
    { n: "Forest", a1: 0x4BA526, a2: 0x9AD870, sw: [0x4BA526, 0x9AD870], l1: 0xEFF8EA, l2: 0xCDE8BC, logo: 0x3B8A1E, dot: [0x58B830, 0x58B830] }
];
function novaMix(a, b, t) {
    const ch = function (s) { return Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t); };
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
function novaPalette() {
    const T = NOVA_THEMES[MENU.theme] || NOVA_THEMES[0], dk = !!MENU.dark;
    return dk ? {
        T: T, dk: true, bg1: 0x1A1A1E, bg2: 0x0A0A0C, text: 0xF4F4F6, dim: 0x8C8C94,
        card: 0x1B1B1F, cardEdge: 0x2D2D33, line: 0x2D2D33, navOn: 0x2E2E35, navEdge: 0x3E3E46,
        offTrack: 0x26262B, offEdge: 0x26262B, offKnob: 0xF2F2F4, btn: 0x1B1B1F, logo: T.logo, cardA: 235, bgA: 245
    } : {
        T: T, dk: false, bg1: T.l1, bg2: T.l2, text: 0x1E1F3D, dim: 0x6A6784,
        card: 0xFFFFFF, cardEdge: novaMix(T.a1, 0xFFFFFF, 0.78), line: novaMix(T.a1, 0xFFFFFF, 0.72), navOn: novaMix(T.a1, 0xFFFFFF, 0.80),
        navEdge: novaMix(T.a1, 0xFFFFFF, 0.52), offTrack: 0xE3DFEA, offEdge: 0xC8C2D2, offKnob: 0x1E2050, btn: 0xE2DEE8, logo: T.logo, cardA: 215, bgA: 245
    };
}

function menuBuild(saved) {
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

    const J = function (n) { return Java.use(n); };
    const JString = J("java.lang.String");
    const S = function (x) { return JString.$new(String(x)); };
    MENU.S = S;
    const TV = J("android.widget.TextView"), LL = J("android.widget.LinearLayout"), FL = J("android.widget.FrameLayout");
    const SV = J("android.widget.ScrollView"), GD = J("android.graphics.drawable.GradientDrawable");
    const VW = J("android.view.View"), VG = J("android.view.ViewGroup");
    const LLP = J("android.widget.LinearLayout$LayoutParams"), FLP = J("android.widget.FrameLayout$LayoutParams");
    const dm = act.getResources().getDisplayMetrics();
    const D = dm.density.value, SW = dm.widthPixels.value, SH = dm.heightPixels.value;
    const dp = function (n) { return Math.round(n * D); };
    MENU.env = { D: D, SW: SW, SH: SH, dp: dp };

    const rgb = function (h, a) { return argb(a === undefined ? 255 : a, (h >> 16) & 255, (h >> 8) & 255, h & 255); };
    const skins = [];
    const reg = function (fn) { skins.push(fn); try { fn(); } catch (e) { error("[menu] skin: " + e.message); } };
    const applyTheme = function () { for (let i = 0; i < skins.length; i++) { try { skins[i](); } catch (e) {} } };
    MENU.applyTheme = applyTheme;
    const shape = function (fill, stroke, strokeDp, radiusDp, oval) {
        const g = GD.$new();
        if (oval) g.setShape(1);
        g.setColor(fill);
        if (stroke) g.setStroke(Math.max(1, dp(strokeDp)), stroke);
        if (radiusDp) g.setCornerRadius(dp(radiusDp));
        return g;
    };
    const grad = function (c1, c2, orient, radiusDp, oval) {
        let g;
        try {
            const GO = J("android.graphics.drawable.GradientDrawable$Orientation");
            g = GD.$new(GO[orient].value, Java.array("int", [c1, c2]));
        } catch (e) {
            if (!MENU.gradWarned) { MENU.gradWarned = true; error("[menu] gradasi gagal, pakai warna polos: " + e.message); }
            g = GD.$new(); g.setColor(c1);
        }
        if (oval) g.setShape(1);
        if (radiusDp) g.setCornerRadius(dp(radiusDp));
        return g;
    };
    const text = function (str, size, color, bold) {
        const t = TV.$new(act);
        t.setText(S(str)); t.setTextSize(size); t.setTextColor(color);
        if (bold) t.getPaint().setFakeBoldText(true);
        return t;
    };
    const pad = function (v, l, t, r, b) { v.setPadding(dp(l), dp(t), dp(r), dp(b)); };

    const uid = Date.now().toString(36) + Process.id;
    const ClickL = Java.registerClass({
        name: "dev.menu.Click" + uid, implements: [J("android.view.View$OnClickListener")],
        methods: { onClick: function (v) { try { const h = MENU.handlers[String(v.getTag().toString())]; if (h) h(v); } catch (e) { error("[menu] click: " + e.message); } } }
    });
    const TouchL = Java.registerClass({
        name: "dev.menu.Touch" + uid, implements: [J("android.view.View$OnTouchListener")],
        methods: { onTouch: function (v, ev) { try { return menuTouch(v, ev); } catch (e) { error("[menu] touch: " + e.message); return false; } } }
    });
    /* Focus listener untuk EditText — commit nilai saat blur */
    const FocusL = Java.registerClass({
        name: "dev.menu.Focus" + uid, implements: [J("android.view.View$OnFocusChangeListener")],
        methods: { onFocusChange: function (v, hasFocus) {
            if (hasFocus) return;
            try {
                const fn = MENU.focusHandlers[String(v.getTag().toString())];
                if (fn) fn(v);
            } catch (e) { error("[menu] focus: " + e.message); }
        } }
    });
    const click = function (v, key, fn) { v.setTag(S(key)); v.setClickable(true); v.setOnClickListener(ClickL.$new()); MENU.handlers[key] = fn; };

    MENU.theme = typeof saved.theme === "number" && saved.theme >= 0 && saved.theme < NOVA_THEMES.length ? saved.theme : 0;
    MENU.dark = typeof saved.dark === "boolean" ? saved.dark : true;
    MENU.sliders = {};
    MENU.focusHandlers = {};
    MENU.pageViews = [];

    const winH = Math.min(dp(330), Math.round(SH * 0.92));
    const winW = Math.min(Math.round(winH * 1.62), Math.round(SW * 0.96));
    const railW = Math.round(winW * 0.085);
    const mainW = winW - railW;
    const cardW = Math.round((mainW - dp(40)) / 2);
    const rad = 16;

    const ScrollL = Java.registerClass({
        name: "dev.menu.Scroll" + uid, implements: [J("android.view.View$OnScrollChangeListener")],
        methods: { onScrollChange: function (v, x, y, ox, oy) { try { if (MENU.updateBar) MENU.updateBar(Java.cast(v, SV)); } catch (e) {} } }
    });
    const tint = function (v, kind) {
        reg(function () { const P = novaPalette(); v.setTextColor(rgb(kind === "a" ? P.T.a1 : kind === "d" ? P.dim : P.text)); });
        return v;
    };

    /* ---- kerangka ---- */
    const root = LL.$new(act);
    root.setOrientation(1); root.setClickable(true);
    reg(function () {
        const P = novaPalette();
        const g = grad(rgb(P.bg1, P.bgA), rgb(P.bg2, P.bgA), "TL_BR", rad);
        g.setStroke(Math.max(1, dp(1)), rgb(P.cardEdge));
        root.setBackground(g);
    });

    const navNames = ["Tampilan", "Aim & Retri", "Kamera"];
    const header = LL.$new(act);
    header.setOrientation(0); header.setGravity(16); pad(header, 12, 8, 10, 6);
    header.setTag(S("title")); header.setOnTouchListener(TouchL.$new());

    const logoWrap = LL.$new(act);
    logoWrap.setOrientation(0); logoWrap.setGravity(16);
    try {
        const lb = J("android.util.Base64").decode(S(NOVA_ICON_B64), 0);
        const lbmp = J("android.graphics.BitmapFactory").decodeByteArray(lb, 0, lb.length);
        const lim = J("android.widget.ImageView").$new(act);
        lim.setImageBitmap(lbmp);
        lim.setScaleType(J("android.widget.ImageView$ScaleType").CENTER_CROP.value);
        lim.setBackground(shape(rgb(0x000000), 0, 0, 7));
        try { lim.setClipToOutline(true); } catch (e) {}
        const lpi = LLP.$new(dp(28), dp(28)); lpi.setMargins(0, 0, dp(7), 0);
        logoWrap.addView(lim, lpi);
    } catch (e) { error("[menu] logo gagal: " + e.message); }
    const logoTxt = tint(text("NOVA", 15, 0, true), "t");
    try { logoTxt.setLetterSpacing(0.12); } catch (e) {}
    logoWrap.addView(logoTxt, LLP.$new(-2, -2));
    header.addView(logoWrap, LLP.$new(-2, -2));

    /* tab pill di tengah */
    const tabs = LL.$new(act);
    tabs.setOrientation(0); tabs.setGravity(17);
    const tabViews = [];
    const lpTabs = LLP.$new(0, -2, 1.0);
    header.addView(tabs, lpTabs);

    /* kotak cari */
    const search = LL.$new(act);
    search.setOrientation(0); search.setGravity(16); pad(search, 10, 0, 10, 0);
    reg(function () { const P = novaPalette(); search.setBackground(shape(rgb(P.card, 240), rgb(P.cardEdge), 1, 14)); });
    search.addView(tint(text("\u2315  ", 12, 0, false), "d"), LLP.$new(-2, -2));
    search.addView(tint(text("Cari pengaturan", 10.5, 0, false), "d"), LLP.$new(-2, -2));
    const lps = LLP.$new(Math.round(winW * 0.23), dp(28)); lps.setMargins(dp(8), 0, dp(8), 0);
    header.addView(search, lps);

    const hbtn = function (label, key, fn, ring) {
        const t = text(label, 13, 0, false);
        t.setGravity(17);
        tint(t, "t");
        if (ring) reg(function () { const P = novaPalette(); t.setBackground(shape(rgb(P.card, 240), rgb(P.cardEdge), 1, 0, true)); });
        click(t, key, fn);
        const l = LLP.$new(dp(28), dp(28)); l.setMargins(dp(3), 0, 0, 0);
        header.addView(t, l);
        return t;
    };
    hbtn("\u25D0", "colorbtn", function () { openThemeDialog(); }, true);
    hbtn("\u00D7", "w:close", function () { menuToggle(); }, true);
    root.addView(header, LLP.$new(-1, dp(44)));

    const bodyRow = LL.$new(act);
    bodyRow.setOrientation(0);
    root.addView(bodyRow, LLP.$new(-1, 0, 1.0));

    /* rel ikon pill (kiri) */
    const rail = LL.$new(act);
    rail.setOrientation(1); rail.setGravity(1); pad(rail, 0, 8, 0, 8);
    reg(function () { const P = novaPalette(); rail.setBackground(shape(rgb(P.card, 230), rgb(P.cardEdge), 1, 18)); });
    const railViews = [], railGlyph = ["\u25CE", "\u25C9", "\u2726"];
    const selectPage = function (i) {
        MENU.page = i;
        for (let k = 0; k < MENU.pageViews.length; k++) MENU.pageViews[k].setVisibility(k === i ? 0 : 8);
        paintNav();
        setTimeout(function () { Java.scheduleOnMainThread(function () { try { if (MENU.updateBar) MENU.updateBar(MENU.pageViews[MENU.page]); } catch (e) {} }); }, 350);
    };
    const paintNav = function () {
        const P = novaPalette();
        for (let k = 0; k < tabViews.length; k++) {
            const on = k === MENU.page;
            tabViews[k].setText(S((on ? "\u2022 " : "") + navNames[k]));
            tabViews[k].setTextColor(rgb(on ? 0xFFFFFF : P.dim));
            tabViews[k].setBackground(on ? shape(rgb(P.navOn), rgb(P.navEdge), 1, 14) : shape(rgb(P.card, 240), rgb(P.cardEdge), 1, 14));
        }
        for (let k = 0; k < railViews.length; k++) {
            const on = k === MENU.page;
            railViews[k].setBackground(on ? shape(0, rgb(P.dim), 1, 0, true) : shape(0, 0, 0, 0, true));
            railViews[k].setTextColor(rgb(on ? 0xFFFFFF : P.dim));
        }
    };
    for (let i = 0; i < navNames.length; i++) {
        const t = text(navNames[i], 10.5, 0, false);
        t.setGravity(17); pad(t, 14, 0, 14, 0);
        click(t, "nav:" + i, (function (n) { return function () { selectPage(n); }; })(i));
        tabViews.push(t);
        const lp = LLP.$new(-2, dp(26)); lp.setMargins(dp(4), 0, dp(4), 0);
        tabs.addView(t, lp);
    }
    for (let i = 0; i < railGlyph.length; i++) {
        const t = text(railGlyph[i], 16, 0, false);
        t.setGravity(17);
        click(t, "rail:" + i, (function (n) { return function () { selectPage(n); }; })(i));
        railViews.push(t);
        const l = LLP.$new(dp(30), dp(30)); l.setMargins(0, i === 0 ? 0 : dp(10), 0, 0);
        rail.addView(t, l);
    }
    rail.addView(VW.$new(act), LLP.$new(1, 0, 1.0));
    reg(paintNav);
    const gear = text("\u2699", 17, 0, false);
    gear.setGravity(17); tint(gear, "d");
    click(gear, "gear", function () { openThemeDialog(); });
    rail.addView(gear, LLP.$new(dp(30), dp(30)));
    const lpRail = LLP.$new(railW - dp(8), -1); lpRail.setMargins(dp(8), dp(2), 0, dp(8));
    bodyRow.addView(rail, lpRail);

    /* dialog tema: hanya muncul saat tombol Warna ditekan */
    const themeDlg = { v: null };
    const closeThemeDialog = function () {
        if (themeDlg.v) { try { decor.removeView(themeDlg.v); } catch (e) {} themeDlg.v = null; }
    };
    const openThemeDialog = function () {
        closeThemeDialog();
        const P = novaPalette();
        const scrim = FL.$new(act);
        scrim.setBackgroundColor(rgb(0x000000, 140));
        click(scrim, "dlg:scrim", closeThemeDialog);
        const box = LL.$new(act);
        box.setOrientation(1); pad(box, 14, 12, 14, 12); box.setClickable(true);
        box.setBackground(shape(rgb(P.card), rgb(P.cardEdge), 1, 16));
        const ttl = text("Tema Warna", 13, rgb(P.text), true);
        box.addView(ttl, LLP.$new(-1, -2));
        for (let i = 0; i < NOVA_THEMES.length; i++) {
            const th = NOVA_THEMES[i], on = i === MENU.theme;
            const row = LL.$new(act);
            row.setOrientation(0); row.setGravity(16); pad(row, 8, 0, 8, 0);
            row.setBackground(on ? shape(rgb(P.navOn), rgb(P.navEdge), 1, 10) : shape(0, 0, 0, 10));
            const dot = VW.$new(act);
            dot.setBackground(grad(rgb(th.dot[0]), rgb(th.dot[1]), "TL_BR", 0, true));
            const dl = LLP.$new(dp(14), dp(14)); dl.setMargins(0, 0, dp(10), 0);
            row.addView(dot, dl);
            row.addView(text(th.n, 11.5, rgb(P.text), on), LLP.$new(0, -2, 1.0));
            if (on) row.addView(text("\u2713", 12, rgb(P.text), true), LLP.$new(-2, -2));
            click(row, "dlg:t" + i, (function (n) { return function () { MENU.theme = n; applyTheme(); menuSaveSoon(); openThemeDialog(); }; })(i));
            const lr = LLP.$new(-1, dp(30)); lr.setMargins(0, dp(4), 0, 0);
            box.addView(row, lr);
        }
        const mode = text(MENU.dark ? "\u2600  Mode Terang" : "\u263E  Mode Gelap", 11.5, rgb(P.text), false);
        mode.setGravity(17); mode.setBackground(shape(rgb(P.btn), 0, 0, 10));
        click(mode, "dlg:mode", function () { MENU.dark = !MENU.dark; applyTheme(); menuSaveSoon(); openThemeDialog(); });
        const lm = LLP.$new(-1, dp(30)); lm.setMargins(0, dp(10), 0, 0);
        box.addView(mode, lm);
        const close = text("Tutup", 11.5, rgb(0xFFFFFF), true);
        close.setGravity(17); close.setBackground(shape(rgb(P.T.sw[0]), 0, 0, 8));
        click(close, "dlg:close", closeThemeDialog);
        const lc = LLP.$new(-1, dp(30)); lc.setMargins(0, dp(6), 0, 0);
        box.addView(close, lc);
        scrim.addView(box, FLP.$new(Math.min(dp(230), SW - dp(40)), -2, 17));
        decor.addView(scrim, FLP.$new(-1, -1));
        themeDlg.v = scrim;
    };

    /* panel konten (kanan) */
    const main = FL.$new(act);
    /* panel tanpa latar: baris-baris menyatu dengan jendela */

    const pages = FL.$new(act);
    const makePage = function () {
        const sv = SV.$new(act), bd = LL.$new(act), colL = LL.$new(act), colR = LL.$new(act);
        bd.setOrientation(0); pad(bd, 8, 8, 8, 8);
        colL.setOrientation(1); colR.setOrientation(1);
        const lpL = LLP.$new(0, -2, 1.0); lpL.setMargins(0, 0, dp(5), 0);
        const lpR = LLP.$new(0, -2, 1.0); lpR.setMargins(dp(5), 0, 0, 0);
        bd.addView(colL, lpL); bd.addView(colR, lpR);
        sv.addView(bd);
        try { sv.setVerticalScrollBarEnabled(false); sv.setOnScrollChangeListener(ScrollL.$new()); } catch (e) {}
        pages.addView(sv, FLP.$new(-1, -1));
        MENU.pageViews.push(sv);
        let n = 0, cL = 0, cR = 0;
        return { addView: function (v, lp) {
            const left = (n++ % 2 === 0);
            const cnt = left ? cL++ : cR++;
            try { lp.setMargins(0, cnt ? dp(10) : 0, 0, 0); } catch (e) {}
            (left ? colL : colR).addView(v, lp);
        } };
    };
    const card = function (parent, title, marginTop) {
        const c = LL.$new(act);
        c.setOrientation(1); pad(c, 0, 0, 0, 2);
        reg(function () {
            const P = novaPalette();
            c.setBackground(shape(0, 0, 0, 0));
        });
        const head = LL.$new(act);
        head.setOrientation(0); head.setGravity(16);
        const h = text(title, 10, 0, true);
        reg(function () { h.setTextColor(rgb(novaPalette().dim)); });
        head.addView(h, LLP.$new(0, -2, 1.0));
        c.addView(head, LLP.$new(-1, -2));
        const ln = VW.$new(act);
        reg(function () { ln.setBackgroundColor(rgb(novaPalette().line)); });
        const lpl = LLP.$new(-1, 0); lpl.setMargins(0, dp(2), 0, dp(2));
        c.addView(ln, lpl);
        const lp = LLP.$new(-1, -2); lp.setMargins(0, marginTop || 0, 0, 0);
        parent.addView(c, lp);
        return { box: c, head: head };
    };

    /* switch */
    const swW = dp(34), swH = dp(18), knob = dp(14);
    const addSwitch = function (label, get, set) {
        const row = LL.$new(act);
        row.setOrientation(0); row.setGravity(16); pad(row, 10, 0, 10, 0);
        reg(function () { const P = novaPalette(); row.setBackground(shape(rgb(P.card, P.cardA), rgb(P.cardEdge), 1, 8)); });
        const lbl = text(label, 10.5, 0, false);
        reg(function () { lbl.setTextColor(rgb(novaPalette().text)); });
        const track = FL.$new(act), kn = VW.$new(act);
        track.addView(kn, FLP.$new(knob, knob, 19));
        row.addView(lbl, LLP.$new(0, -2, 1.0));
        row.addView(track, LLP.$new(swW, swH));
        const paint = function () {
            const P = novaPalette(), on = !!get();
            if (on) {
                track.setBackground(shape(rgb(P.T.sw[0]), 0, 0, 9));
                kn.setBackground(shape(rgb(0xFFFFFF), 0, 0, 0, true));
            } else {
                track.setBackground(shape(rgb(P.offTrack), 0, 0, 9));
                kn.setBackground(shape(rgb(P.offKnob), 0, 0, 0, true));
            }
            const lp = FLP.$new(knob, knob, on ? 21 : 19);
            lp.setMargins(dp(2), 0, dp(2), 0);
            kn.setLayoutParams(lp);
        };
        reg(paint);
        click(row, "sw:" + label, function () { set(!get()); paint(); menuSaveSoon(); });
        return row;
    };
    const addPairs = function (box, items) {
        for (let i = 0; i < items.length; i++) { const lpw = LLP.$new(-1, dp(30)); lpw.setMargins(0, 0, 0, dp(5)); box.addView(addSwitch(items[i][0], items[i][1], items[i][2]), lpw); }
    };
    const espItem = function (label, key) { return [label, function () { return ESP.cfg[key]; }, function (v) { ESP.cfg[key] = v; }]; };
    const themeCard = function (parent) {
        const c = LL.$new(act);
        c.setOrientation(0);
        const bar = VW.$new(act);
        reg(function () { bar.setBackgroundColor(rgb(novaPalette().T.sw[0])); });
        c.addView(bar, LLP.$new(dp(3), -1));
        const col = LL.$new(act);
        col.setOrientation(1); pad(col, 10, 6, 10, 6);
        const t1 = text("Tema", 12, 0, true), t2 = text("", 11, 0, false);
        reg(function () {
            const P = novaPalette();
            t1.setTextColor(rgb(P.text)); t2.setTextColor(rgb(P.text));
            t2.setText(S(P.T.n + (MENU.dark ? " \u00B7 Gelap" : "")));
            c.setBackground(shape(rgb(P.card, P.cardA), 0, 0, 4));
        });
        col.addView(t1, LLP.$new(-2, -2)); col.addView(t2, LLP.$new(-2, -2));
        c.addView(col, LLP.$new(-2, -2));
        const lp = LLP.$new(-2, -2); try { lp.gravity.value = 5; } catch (e) {}
        lp.setMargins(0, dp(8), 0, 0);
        parent.addView(c, lp);
    };

    /* Slider generik: label kiri, nilai kanan, baris slider di bawah */
    const makeSliderRow = function (id, label, min, max, get, set, step) {
        const outer = LL.$new(act);
        outer.setOrientation(1); outer.setPadding(0, 0, 0, dp(5));
        const wrap = LL.$new(act);
        wrap.setOrientation(0); wrap.setGravity(16); pad(wrap, 10, 0, 10, 0);
        reg(function () { const P = novaPalette(); wrap.setBackground(shape(rgb(P.card, P.cardA), rgb(P.cardEdge), 1, 8)); });
        const lbl = text(label, 10.5, 0, false);
        const val = text("", 10, 0, false); val.setGravity(21);
        reg(function () {
            lbl.setTextColor(rgb(novaPalette().text));
            val.setTextColor(rgb(novaPalette().dim));
        });
        wrap.addView(lbl, LLP.$new(0, -2, 1.0));
        outer.addView(wrap, LLP.$new(-1, dp(30)));
        const sliderW = Math.round(cardW * 0.4), thumb = dp(12);
        const slider = FL.$new(act), strack = VW.$new(act), sthumb = VW.$new(act), sfill = VW.$new(act);
        slider.setTag(S("slider:" + id));
        slider.setOnTouchListener(TouchL.$new());
        slider.addView(strack, FLP.$new(sliderW, dp(4), 16));
        slider.addView(sfill, FLP.$new(1, dp(4), 16));
        slider.addView(sthumb, FLP.$new(thumb, thumb, 19));
        reg(function () {
            const P = novaPalette();
            strack.setBackground(shape(rgb(P.dk ? 0x2D2D33 : 0xD9DDE6), 0, 0, 2)); sfill.setBackground(shape(rgb(P.T.a1), 0, 0, 2));
            const g = shape(rgb(P.dk ? 0xFFFFFF : 0x1E2050), 0, 0, 0, true);
            sthumb.setBackground(g);
        });
        const update = function () {
            const v = get();
            val.setText(S(String(Math.round(v * 10) / 10)));
            const f = (v - min) / (max - min);
            const fr = Math.max(0, Math.min(1, f));
            const lp = FLP.$new(thumb, thumb, 19);
            lp.setMargins(Math.round(fr * (sliderW - thumb)), 0, 0, 0);
            sthumb.setLayoutParams(lp);
            sfill.setLayoutParams(FLP.$new(Math.round(fr * (sliderW - thumb)) + Math.round(thumb / 2), dp(4), 16));
        };
        MENU.sliders["slider:" + id] = function (v, ev) {
            const a = ev.getAction() & 0xff;
            if (a === 0) { try { v.getParent().requestDisallowInterceptTouchEvent(true); } catch (e) {} }
            if (a === 0 || a === 2) {
                const fr = Math.max(0, Math.min(1, (ev.getX() - thumb / 2) / (sliderW - thumb)));
                let nv = min + fr * (max - min);
                if (step) nv = Math.round(nv / step) * step;
                nv = Math.max(min, Math.min(max, nv));
                set(nv); update();
            }
            if (a === 1 || a === 3) { try { v.getParent().requestDisallowInterceptTouchEvent(false); } catch (e) {} menuSaveSoon(); }
            return true;
        };
        update();
        const lpS = LLP.$new(sliderW, dp(26)); lpS.setMargins(dp(6), 0, dp(6), 0);
        wrap.addView(slider, lpS);
        wrap.addView(val, LLP.$new(dp(36), -2));
        return outer;
    };

    /* Button group (radio) */
    const makeButtonGroup = function (options, get, set) {
        const row = LL.$new(act);
        row.setOrientation(0); pad(row, 0, 6, 0, 4);
        const btns = [];
        const paint = function () {
            const P = novaPalette(), cur = get();
            for (let i = 0; i < btns.length; i++) {
                const on = options[i].value === cur;
                btns[i].setTextColor(rgb(on ? 0xFFFFFF : P.text));
                btns[i].setBackground(on
                    ? shape(rgb(P.navOn), rgb(P.navEdge), 1, 8)
                    : shape(rgb(P.btn), rgb(P.cardEdge), 1, 8));
            }
        };
        for (let i = 0; i < options.length; i++) {
            const b = text(options[i].label, 10.5, 0, false);
            b.setGravity(17);
            click(b, "bg:" + i + ":" + Math.random().toString(36).slice(2), (function (opt) {
                return function () { set(opt.value); paint(); menuSaveSoon(); };
            })(options[i]));
            btns.push(b);
            const lp = LLP.$new(0, dp(26), 1.0);
            if (i > 0) lp.setMargins(dp(6), 0, 0, 0);
            row.addView(b, lp);
        }
        reg(paint);
        return row;
    };

    /* EditText helper: numeric / text */
    const makeEdit = function (label, get, set, numeric) {
        const row = LL.$new(act);
        row.setOrientation(0); row.setGravity(16); pad(row, 0, 4, 0, 4);
        const lbl = text(label, 10.5, 0, false);
        reg(function () { lbl.setTextColor(rgb(novaPalette().text)); });
        const ET = J("android.widget.EditText");
        const et = ET.$new(act);
        /* EditText hanya meng-override setText(CharSequence, BufferType): pakai overload 2 argumen */
        try { et.setText(S(String(get())), J("android.widget.TextView$BufferType").NORMAL.value); }
        catch (e1) { try { et.append(S(String(get()))); } catch (e2) { error("[menu] edit text: " + e1.message); } }
        et.setTextSize(10.5);
        et.setSingleLine(true);
        if (numeric) et.setInputType(2); // TYPE_CLASS_NUMBER
        et.setPadding(dp(8), dp(2), dp(8), dp(2));
        reg(function () {
            et.setTextColor(rgb(novaPalette().text));
            et.setBackground(shape(rgb(novaPalette().btn), rgb(novaPalette().cardEdge), 1, 6));
        });
        const key = "edit:" + label + ":" + Math.random().toString(36).slice(2);
        et.setTag(S(key));
        et.setOnFocusChangeListener(FocusL.$new());
        MENU.focusHandlers[key] = function (v) {
            const txt = String(v.getText().toString()).trim();
            set(txt);
            menuSaveSoon();
        };
        row.addView(lbl, LLP.$new(0, -2, 1.0));
        row.addView(et, LLP.$new(dp(110), dp(28)));
        return row;
    };

    /* ============================================================
       HALAMAN 0: Tampilan (ESP + Skin) — kartu Popup Skin DIHAPUS
    ============================================================ */
    const p0 = makePage();
    const cEsp = card(p0, "Pengaturan ESP");
    addPairs(cEsp.box, [
        espItem("ESP Aktif", "Player"), espItem("Bush", "Bush"),
        espItem("Line", "Line"), espItem("Arrow", "Arrow"),
        espItem("Box", "Box"), espItem("Player Health", "HealthBar"),
        espItem("Name", "Name"), espItem("Distance", "Distance"),
        espItem("CD Skill", "SkillCD")
    ]);
    const cSkin = card(p0, "Skin (berlaku setelah game dibuka ulang)", dp(8));
    addPairs(cSkin.box, [
        ["Skin Unlock", function () { return SKIN_CONFIG.enabled; }, function (v) { SKIN_CONFIG.enabled = v; }],
        ["Skin di Battle", function () { return SKIN_CONFIG.battleSkin; }, function (v) { SKIN_CONFIG.battleSkin = v; }]
    ]);
    /* Catatan kecil: popup blocking aktif otomatis, bukan di UI */
    const cPopNote = card(p0, "Info", dp(8));
    const popNote = text("Popup skin & bypass (anti-cheat, desync, akun, offline) aktif otomatis dengan pengaturan default. Tidak dapat diubah dari sini.", 10, 0, false);
    reg(function () { popNote.setTextColor(rgb(novaPalette().dim)); });
    cPopNote.box.addView(popNote, LLP.$new(-1, -2));

    /* ============================================================
       HALAMAN 1: Aim & Retri (BARU)
    ============================================================ */
    const pAR = makePage();
    const cAim = card(pAR, "Aim (auto arah skill ke musuh)");
    addPairs(cAim.box, [
        ["Basic Attack", function () { return AIM.cfg.Basic; }, function (v) { AIM.cfg.Basic = v; }],
        ["Spell (Retri/Flicker)", function () { return AIM.cfg.Spell; }, function (v) { AIM.cfg.Spell = v; }],
        ["Skill 1", function () { return AIM.cfg.Skill1; }, function (v) { AIM.cfg.Skill1 = v; }],
        ["Skill 2", function () { return AIM.cfg.Skill2; }, function (v) { AIM.cfg.Skill2 = v; }],
        ["Skill 3", function () { return AIM.cfg.Skill3; }, function (v) { AIM.cfg.Skill3 = v; }],
        ["Skill 4", function () { return AIM.cfg.Skill4; }, function (v) { AIM.cfg.Skill4 = v; }]
    ]);
    /* Target selector */
    const tgtRow = LL.$new(act);
    tgtRow.setOrientation(0); tgtRow.setGravity(16); pad(tgtRow, 0, 6, 0, 4);
    const tgtLbl = text("Target", 10.5, 0, false);
    reg(function () { tgtLbl.setTextColor(rgb(novaPalette().text)); });
    tgtRow.addView(tgtLbl, LLP.$new(dp(70), -2));
    tgtRow.addView(makeButtonGroup(
        [{ label: "Distance", value: 0 }, { label: "HP Lowest", value: 1 }, { label: "HP %", value: 2 }],
        function () { return AIM.cfg.Target; },
        function (v) { AIM.cfg.Target = v; }
    ), LLP.$new(0, -2, 1.0));
    cAim.box.addView(tgtRow, LLP.$new(-1, -2));
    cAim.box.addView(makeSliderRow("aimfov", "Range FOV", 5, 200,
        function () { return AIM.cfg.RangeFOV; },
        function (v) { AIM.cfg.RangeFOV = v; }), LLP.$new(-1, -2));

    const cRetri = card(pAR, "Retri (auto retribution ke monster)", dp(8));
    addPairs(cRetri.box, [
        ["Aktif", function () { return RETRI.cfg.On; }, function (v) { RETRI.cfg.On = v; }],
        ["Auto Level", function () { return RETRI.cfg.AutoLevel; }, function (v) { RETRI.cfg.AutoLevel = v; }],
        ["Semua Monster", function () { return RETRI.cfg.All; }, function (v) { RETRI.cfg.All = v; }],
        ["", function () { return false; }, function () {}]
    ]);
    cRetri.box.addView(makeEdit("Skill ID", function () { return RETRI.cfg.SkillId; },
        function (v) { const n = parseInt(v, 10); if (!isNaN(n) && n > 0) RETRI.cfg.SkillId = n; }, true), LLP.$new(-1, -2));
    cRetri.box.addView(makeEdit("Target Monster ID", function () {
        const ks = Object.keys(RETRI.Targets).filter(function (k) { return RETRI.Targets[k]; });
        return ks.join(",");
    }, function (v) {
        const t = {};
        String(v).split(",").forEach(function (s) {
            const n = parseInt(s.trim(), 10);
            if (!isNaN(n) && n > 0) t[n] = true;
        });
        RETRI.Targets = t; RETRI.cfg.Targets = t;
    }, false), LLP.$new(-1, -2));
    cRetri.box.addView(makeSliderRow("dmgmin", "Damage Min", 100, 5000,
        function () { return RETRI.cfg.Damage; },
        function (v) { RETRI.cfg.Damage = v; }), LLP.$new(-1, -2));
    cRetri.box.addView(makeSliderRow("dmgmax", "Damage Max", 100, 5000,
        function () { return RETRI.cfg.DamageMax; },
        function (v) { RETRI.cfg.DamageMax = v; }), LLP.$new(-1, -2));
    cRetri.box.addView(makeSliderRow("retrirange", "Range", 1, 20,
        function () { return RETRI.cfg.Range; },
        function (v) { RETRI.cfg.Range = v; }), LLP.$new(-1, -2));

    /* ============================================================
       HALAMAN 2: Kamera
    ============================================================ */
    const p1 = makePage();
    const cCam = card(p1, "Jarak Pandang");
    const zoomLbl = text("", 12, 0, true);
    reg(function () { zoomLbl.setTextColor(rgb(novaPalette().T.sw[0])); });
    cCam.head.addView(zoomLbl, LLP.$new(-2, -2));
    addPairs(cCam.box, [["DroneView", function () { return CAM_CONFIG.zoom; }, function (v) { CAM_CONFIG.zoom = v; }]]);

    const sliderW = cardW - dp(24), thumb = dp(18);
    const slider = FL.$new(act), strack = VW.$new(act), sthumb = VW.$new(act), sfill = VW.$new(act);
    slider.setTag(S("zoom")); slider.setOnTouchListener(TouchL.$new());
    slider.addView(strack, FLP.$new(sliderW, dp(4), 16));
        slider.addView(sfill, FLP.$new(1, dp(4), 16));
    slider.addView(sthumb, FLP.$new(thumb, thumb, 19));
    reg(function () {
        const P = novaPalette();
        strack.setBackground(shape(rgb(P.dk ? 0x2D2D33 : 0xD9DDE6), 0, 0, 2)); sfill.setBackground(shape(rgb(P.T.a1), 0, 0, 2));
        const g = shape(rgb(P.dk ? 0xFFFFFF : 0x1E2050), 0, 0, 0, true);
        sthumb.setBackground(g);
    });
    const setZoomUi = function () {
        const f = (CAM_CONFIG.zoomValue - MENU_CONFIG.zoomMin) / (MENU_CONFIG.zoomMax - MENU_CONFIG.zoomMin);
        const fr = Math.max(0, Math.min(1, f));
        const lp = FLP.$new(thumb, thumb, 19);
        lp.setMargins(Math.round(fr * (sliderW - thumb)), 0, 0, 0);
        sthumb.setLayoutParams(lp);
            sfill.setLayoutParams(FLP.$new(Math.round(fr * (sliderW - thumb)) + Math.round(thumb / 2), dp(4), 16));
        zoomLbl.setText(S(Math.round(CAM_CONFIG.zoomValue)));
    };
    MENU.sliders.zoom = function (v, ev) {
        const a = ev.getAction() & 0xff;
        if (a === 0) { try { v.getParent().requestDisallowInterceptTouchEvent(true); } catch (e) {} }
        if (a === 0 || a === 2) {
            const fr = Math.max(0, Math.min(1, (ev.getX() - thumb / 2) / (sliderW - thumb)));
            CAM_CONFIG.zoomValue = Math.round(MENU_CONFIG.zoomMin + fr * (MENU_CONFIG.zoomMax - MENU_CONFIG.zoomMin));
            setZoomUi();
        }
        if (a === 1 || a === 3) { try { v.getParent().requestDisallowInterceptTouchEvent(false); } catch (e) {} menuSaveSoon(); }
        return true;
    };
    setZoomUi();
    const lpSl = LLP.$new(sliderW, dp(26)); lpSl.setMargins(dp(0), dp(6), 0, dp(2));
    cCam.box.addView(slider, lpSl);

    const lpPg = FLP.$new(-1, -1); lpPg.setMargins(0, 0, dp(14), 0);
    main.addView(pages, lpPg);
    const barBox = FL.$new(act), barThumb = VW.$new(act);
    reg(function () {
        const P = novaPalette();
        barBox.setBackground(shape(rgb(P.dk ? 0x2D2D33 : 0xD9DDE6, 140), 0, 0, 3));
        barThumb.setBackground(shape(rgb(P.T.a1), 0, 0, 3));
    });
    barBox.addView(barThumb, FLP.$new(-1, dp(40), 48));
    const lpBar = FLP.$new(dp(6), -1, 5); lpBar.setMargins(0, dp(8), dp(4), dp(8));
    main.addView(barBox, lpBar);
    MENU.updateBar = function (sv) {
        try {
            const ch = sv.getChildAt(0).getHeight(), vh = sv.getHeight(), trackH = barBox.getHeight();
            if (ch <= vh || vh <= 0 || trackH <= 0) { barThumb.setVisibility(4); return; }
            barThumb.setVisibility(0);
            const tH = Math.max(dp(24), Math.round(trackH * vh / ch));
            const tY = Math.round((trackH - tH) * sv.getScrollY() / (ch - vh));
            const lp = FLP.$new(-1, tH, 48); lp.setMargins(0, tY, 0, 0);
            barThumb.setLayoutParams(lp);
        } catch (e) {}
    };
    const lpMain = LLP.$new(0, -1, 1.0); lpMain.setMargins(dp(4), 0, dp(6), dp(8));
    bodyRow.addView(main, lpMain);

    /* tombol bulat buka/tutup */
    const btnW = dp(46), btnH = dp(46);
    let btn = null;
    try {
        const bytes = J("android.util.Base64").decode(S(NOVA_ICON_B64), 0);
        const bmp = J("android.graphics.BitmapFactory").decodeByteArray(bytes, 0, bytes.length);
        btn = J("android.widget.ImageView").$new(act);
        btn.setImageBitmap(bmp);
        btn.setScaleType(J("android.widget.ImageView$ScaleType").FIT_CENTER.value);
    } catch (e) {
        error("[menu] ikon gagal, pakai teks: " + e.message);
        btn = text("NOVA", 11, rgb(0xFFFFFF), true);
        btn.setGravity(17);
        reg(function () { btn.setBackground(grad(rgb(novaPalette().T.sw[0]), rgb(novaPalette().T.a2), "TL_BR", 23, true)); });
    }
    btn.setTag(S("btn")); btn.setOnTouchListener(TouchL.$new());

    const decor = Java.cast(act.getWindow().getDecorView(), VG);
    decor.addView(root, FLP.$new(winW, winH));
    decor.addView(btn, FLP.$new(btnW, btnH));
    MENU.v.root = root; MENU.v.btn = btn;

    MENU.x = typeof saved.x === "number" ? saved.x : Math.round((SW - winW) / 2);
    MENU.y = typeof saved.y === "number" ? saved.y : Math.round((SH - winH) / 2);
    MENU.bx = typeof saved.bx === "number" ? saved.bx : dp(8);
    MENU.by = typeof saved.by === "number" ? saved.by : dp(30);
    root.setX(Math.max(0, Math.min(MENU.x, SW - winW))); root.setY(Math.max(0, Math.min(MENU.y, SH - winH)));
    btn.setX(Math.max(0, Math.min(MENU.bx, SW - btnW))); btn.setY(Math.max(0, Math.min(MENU.by, SH - btnH)));

    MENU.open = typeof saved.open === "boolean" ? saved.open : MENU_CONFIG.startOpen;
    root.setVisibility(MENU.open ? 0 : 8);
    selectPage(0);
    try { btn.bringToFront(); } catch (e) {}

    MENU.ready = true;
    log("[menu] siap Nova (" + winW + "x" + winH + "px, dp=" + D + ")");
}

function menuStart() {
    if (!MENU_CONFIG.enabled || MENU.started || MENU.ready) return;
    if (!ovJava()) { if (++MENU.tries < 20) setTimeout(menuStart, 3000); return; }
    MENU.started = true;
    log("[menu] membangun UI...");
    const saved = menuLoad() || {};
    menuApply(saved);
    Java.perform(function () {
        Java.scheduleOnMainThread(function () {
            try { menuBuild(saved); }
            catch (e) {
                MENU.started = false;
                error("[menu] " + e.message + (e.stack ? "\n" + e.stack : ""));
                if (++MENU.tries < 8) setTimeout(menuStart, 3000);
            }
        });
    });
}

/* ============================================================
   HEAVY / INIT
============================================================ */
let _heavyStarted = false, _heavyTries = 0;
function startHeavy() {
    if (_heavyStarted) return;
    try {
        if (!ESP_CONFIG.enabled) return;
        const bm = (() => { try { return initESP() ? eStatic(ESP.f.instance) : NULL; } catch (e) { return NULL; } })();
        if (bm.isNull()) { if (++_heavyTries > 30) return; setTimeout(startHeavy, 3000); return; }
        _heavyStarted = true;
        camStart(); aimStart(); ovStart(ESP.cfg.drawInterval);
        menuStart();
        log("[heavy] AKTIF pid=" + Process.id);
    } catch (e) { error("heavy: " + e.message); }
}

let retryCount = 0, notLoadedLogged = false;
function initialize() {
    if (PROC.__ML_PATCH_READY__) return;
    const lib = Process.findModuleByName(CONFIG.library);
    if (!lib) {
        if (!notLoadedLogged) { notLoadedLogged = true; log(CONFIG.library + " menunggu..."); }
        if (++retryCount > CONFIG.maxRetries) { log("Init give up"); PROC.__ML_PATCH_STARTED__ = false; return; }
        setTimeout(initialize, CONFIG.retryInterval); return;
    }
    notLoadedLogged = false;
    try {
        ctx.lib = lib;
        ctx.api = initializeAPI(lib);
        const chk = findClassesAll(["SystemData"]);
        if (!chk.SystemData.length) throw new Error("SystemData not found");
        U.paramCount = new NativeFunction(getExport(lib, "il2cpp_method_get_param_count"), "uint32", ["pointer"]);
        U.methodFlags = new NativeFunction(getExport(lib, "il2cpp_method_get_flags"), "uint32", ["pointer", "pointer"]);
        PROC.__ML_PATCH_READY__ = true;
        log("Engine siap pid=" + Process.id);

        RETRI.cfg.On = RETRI_CONFIG.enabled && RETRI_CONFIG.On;
        RETRI.cfg.SkillId = RETRI_CONFIG.SkillId;
        RETRI.cfg.Damage = RETRI_CONFIG.Damage;
        RETRI.cfg.DamageMax = RETRI_CONFIG.DamageMax;
        RETRI.cfg.AutoLevel = RETRI_CONFIG.AutoLevel;
        RETRI.cfg.Range = RETRI_CONFIG.Range;
        RETRI.cfg.All = RETRI_CONFIG.All;
        RETRI.Targets = Object.assign({}, RETRI_CONFIG.Targets);

        try { initPopupBlockAll(); }        catch (e) { error("popupblock: " + e.message); }
        try { initIShowBlock(); }           catch (e) { error("ishow: " + e.message); }
        try { initPopupSuppression(); }     catch (e) { error("popup: " + e.message); }
        try { initAntiCheatSuppression(); } catch (e) { error("anticheat: " + e.message); }
        try { initDesyncBypass(); }         catch (e) { error("desync: " + e.message); }
        try { initReconnectPrevention(); }  catch (e) { error("reconnect: " + e.message); }
        try { initOfflineModeBypass(); }    catch (e) { error("offline: " + e.message); }
        try { initAccountBypass(); }        catch (e) { error("account: " + e.message); }
        try { initSkinUnlock(); }           catch (e) { error("skin: " + e.message); }

        setTimeout(startHeavy, 6000);
        /* menu tidak menunggu BattleManager: muncul di lobi juga */
        setTimeout(menuStart, 9000);

        setInterval(() => {
            const parts = [];
            for (const k of Object.keys(SUP)) if (SUP[k] > 0) parts.push(k + "=" + SUP[k]);
            if (parts.length) log("[sup] " + parts.join(" "));
            log("[skin] remembered=" + SKIN.stats.remembered + " sentDefault=" + SKIN.stats.sentDefault +
                " applied=" + SKIN.stats.applied);
        }, 30000);
    } catch (e) {
        error(e.message);
        if (PROC.__ML_PATCH_READY__) return;
        if (++retryCount > CONFIG.maxRetries) { log("Init give up"); PROC.__ML_PATCH_STARTED__ = false; return; }
        setTimeout(initialize, CONFIG.retryInterval);
    }
}

/* ===== BOOTSTRAP ===== */
export function startEngine() {
    if (PROC.__ML_PATCH_READY__ || PROC.__ML_PATCH_STARTED__) return;
    PROC.__ML_PATCH_STARTED__ = true;
    setTimeout(initialize, CONFIG.initialDelay);
}
startEngine();

/* ikon tombol menu (PNG bulat 128px) */
var NOVA_ICON_B64 = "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";
