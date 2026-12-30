/**
 * Chat Top Bar — a redesigned chat top bar for TauriTavern (also runs on SillyTavern).
 *
 * Replaces the "Top Info Bar" extension and keeps its element ids, so themes that draw
 * icons for #extensionTopBar… and extensions that dock into the bar (Preset Formatting's
 * preset dropdown in #extensionConnectionProfiles, Memory Hub's button) keep working.
 *
 *   [plug] [chat ▾] [search] [quick reply] [Chat Manager] [new chat] [close]
 *
 * - The old chat-list sidebar button is gone: the dropdown lists the chats and the Chat Manager
 *   (SillyTavern's Chat History popup, renamed) shows the details and does the managing.
 * - Rename and delete moved into the Chat Manager (fewer accidental deletes).
 * - Quick Reply's bar (and anything else listed in the settings) moves out of the send form
 *   into a panel under the bar, so bot script buttons stop eating the screen.
 * - Three looks: legacy (like the old bar), full (full width, under the top bar), island (a
 *   floating pill that shows the chat name and live generation state, tap to expand).
 * - A blinking label on the bar and the island while Memory Hub summarizes ('memoryhub:status').
 */

import { elName, fixedBreakers } from './layout-diagnostics.js';
import { installThemePalette } from './theme-palette.js';

const VERSION = '1.5.0';
const MODULE = 'chatTopBar';
const LOG = '[Chat Top Bar]';
const BASE_URL = new URL('.', import.meta.url);
const FILES = ['index.js', 'layout-diagnostics.js', 'style.css', 'theme-palette.js', 'manifest.json'];
const NARROW = '(max-width: 600px)';
const reduceTransparency = matchMedia('(prefers-reduced-transparency: reduce)');
const supportsBlur = CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)');
const GLASS_DEFAULTS = Object.freeze({ opacity: 65, blur: 12, blurTheme: false, blurNarrow: true });

const DEFAULTS = Object.freeze({
    mode: 'legacy',         // legacy | full | island
    surfacePreset: 'theme', // theme | glass, independent of the bar layout
    opacity: 100,           // % of the theme's own UI background alpha
    barSize: 100,           // % of the bar's height and button size
    iconSize: 100,          // % of the icon size
    blurTheme: true,        // use the theme's blur strength
    blur: 10,               // px, when blurTheme is off
    blurNarrow: false,      // blur on screens under 600px too (blur over a scrolling chat is slow on phones)
    offset: 0,              // px added to the distance from the top bar (full / island)
    islandCompact: true,    // island starts as a small pill, tap to expand
    islandRadius: 22,       // px, corner radius of the expanded island
    autoHide: true,         // hide while the user scrolls down (full / island)
    showStop: true,         // stop button in the bar while a reply is being written
    stopIcon: 'circle',     // circle | pen | cat | dots: how the stop button looks while writing
    motionAlways: false,    // the writing icons keep moving even with Reduced Motion on
    stopBadge: true,        // the small stop square in the corner of the moving stop icons
    memBadge: true,         // blinking label on the bar / island while Memory Hub summarizes
    qrMove: true,           // move Quick Reply's bar into the panel
    qrKeepOpen: false,      // keep the panel open after pressing a button
    qrExtra: '',            // more CSS selectors to move into the panel
    showConnection: false,  // connection profile row open
    showPresetDropdown: true,     // show Chat Completion preset dropdown in connection row
    hideConnStatusOnNarrow: true, // hide API – model status text below 600px
});

// ---------------------------------------------------------------- basics

const ctx = () => SillyTavern.getContext();
const $id = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const toast = {
    ok: m => globalThis.toastr?.success(m, 'Chat Top Bar'),
    info: m => globalThis.toastr?.info(m, 'Chat Top Bar'),
    warn: m => globalThis.toastr?.warning(m, 'Chat Top Bar'),
    err: m => globalThis.toastr?.error(m, 'Chat Top Bar'),
};

function settings() {
    const all = ctx().extensionSettings;
    all[MODULE] ??= {};
    const s = all[MODULE];
    for (const [k, v] of Object.entries(DEFAULTS)) if (s[k] === undefined) s[k] = v;
    return s;
}
const save = () => ctx().saveSettingsDebounced?.();

// Small log for the diagnostics report (phones have no console).
const diagLog = [];
function diag(msg) {
    const text = String(msg);
    diagLog.push(`${new Date().toISOString().slice(11, 23)} ${text.length > 300 ? text.slice(0, 300) + '…' : text}`);
    if (diagLog.length > 40) diagLog.shift();
}
window.addEventListener('error', e => { if (String(e.filename || '').startsWith(BASE_URL.href)) diag(`window error ${e.message} @${String(e.filename).slice(BASE_URL.href.length)}:${e.lineno}`); });
window.addEventListener('unhandledrejection', e => { if (String(e.reason?.stack || '').includes(BASE_URL.href)) diag(`unhandled ${e.reason?.message ?? e.reason}`); });

/** Runs fn and reports a failure instead of letting it vanish inside an event handler. */
function guard(where, fn) {
    return async (...args) => {
        try { return await fn(...args); } catch (err) {
            console.error(LOG, where, err);
            diag(`ERROR ${where}: ${err?.stack || err}`);
            toast.err(`${esc(where)}: ${esc(err?.message || err)}`);
        }
    };
}

// SillyTavern modules. The extension sits in scripts/extensions/third-party/<name>/, which is the
// same on SillyTavern and TauriTavern. If an import fails we fall back to getContext().
let ST = {};
let GROUPS = {};
let UTILS = {};
async function loadModules() {
    const tryImport = async p => { try { return await import(p); } catch (err) { diag(`import ${p} failed: ${err?.message}`); return {}; } };
    [ST, GROUPS, UTILS] = await Promise.all([
        tryImport('../../../../script.js'),
        tryImport('../../../group-chats.js'),
        tryImport('../../../utils.js'),
    ]);
}

// ---------------------------------------------------------------- chat state

function currentChatId() {
    try { return ctx().getCurrentChatId?.() ?? null; } catch { return null; }
}
function hasCharacter() {
    const c = ctx();
    return !!c.groupId || (c.characterId !== undefined && c.characterId !== null && c.characterId !== '');
}
function hasChat() { return hasCharacter() && !!currentChatId(); }

function chatOwnerName() {
    const c = ctx();
    if (c.groupId) return c.groups?.find(g => String(g.id) === String(c.groupId))?.name ?? '';
    return c.characters?.[c.characterId]?.name ?? c.name2 ?? '';
}

let generating = false;
function readGenerating() {
    const stop = $id('mes_stop');
    if (!stop) return false;
    return getComputedStyle(stop).display !== 'none';
}

const stripExt = s => String(s ?? '').replace(/\.jsonl$/i, '');

function toTime(v) {
    if (v === undefined || v === null || v === '') return 0;
    try {
        const m = UTILS.timestampToMoment?.(v);
        if (m?.isValid?.()) return m.valueOf();
    } catch { /* fall through */ }
    if (typeof v === 'number') return v;
    const t = Date.parse(String(v).replace(/(\d)(am|pm)$/i, '$1 $2'));
    return Number.isNaN(t) ? 0 : t;
}

async function fetchCharacterChats() {
    const c = ctx();
    const ch = c.characters?.[c.characterId];
    if (!ch) return [];
    const res = await fetch('/api/characters/chats', {
        method: 'POST',
        headers: c.getRequestHeaders(),
        body: JSON.stringify({ avatar_url: ch.avatar, simple: true }),
    });
    if (!res.ok) throw new Error(`chat list ${res.status}`);
    return res.json();
}

/** Chats of the open character or group, newest first. */
async function listChats() {
    const c = ctx();
    let list = [];
    if (c.groupId) {
        const fn = GROUPS.getGroupPastChats ?? c.getGroupPastChats;
        if (fn) list = await fn(c.groupId);
        else list = (c.groups?.find(g => String(g.id) === String(c.groupId))?.chats ?? []).map(id => ({ file_name: id }));
    } else if (hasCharacter()) {
        const fn = ST.getPastCharacterChats ?? c.getPastCharacterChats;
        list = fn ? await fn(c.characterId) : await fetchCharacterChats();
    }
    const arr = Array.isArray(list) ? list : Object.values(list ?? {});
    return arr
        .filter(x => x && typeof x === 'object' && x.file_name)
        .map(x => ({
            id: stripExt(x.file_name),
            last: x.last_mes,
            time: toTime(x.last_mes),
            count: x.chat_items ?? x.message_count,
            size: x.file_size,
        }))
        .sort((a, b) => b.time - a.time);
}

async function openChat(id) {
    if (!id || id === currentChatId()) return;
    if (generating) { toast.info('กำลังเขียนคำตอบอยู่ กดหยุดก่อนแล้วค่อยเปลี่ยนแชท'); syncChatSelect(); return; }
    const c = ctx();
    diag(`open chat ${id}`);
    if (c.groupId) await (GROUPS.openGroupChat ?? c.openGroupChat)(c.groupId, id);
    else await (ST.openCharacterChat ?? c.openCharacterChat)(id);
}

// ---------------------------------------------------------------- DOM

let shell = null;       // wrapper: rows + docked panels of other extensions
let bar = null;         // #extensionTopBar (the button row)
let chatSelect = null;  // #extensionTopBarChatName
let connRow = null;     // #extensionConnectionProfiles
let presetIcon = null;  // #ctb_preset_icon
let presetSelect = null;// #ctb_preset_select
let presetLock = null;  // #ctb_preset_lock
let syncingPreset = false;
let connSelect = null;
let connStatus = null;
let pill = null;        // island pill
let qrPanel = null;
let qrBody = null;
let searchPanel = null;
let searchInput = null;
let searchResults = null;
let built = false;
let conflict = false;

const btn = {};

// ---------------------------------------------------------------- the stop button's look

const STOP_ICONS = ['circle', 'pen', 'cat', 'dots'];
const stopIconStyle = () => (STOP_ICONS.includes(settings().stopIcon) ? settings().stopIcon : 'circle');

/** Pixel rows ('X' = a pixel) to <rect>s, one per horizontal run so rows draw without seams. */
function pixelRects(rows) {
    let out = '';
    rows.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
            if (row[x] !== 'X') continue;
            let w = 1;
            while (row[x + w] === 'X') w++;
            out += `<rect x="${x}" y="${y}" width="${w}" height="1"/>`;
            x += w - 1;
        }
    });
    return out;
}

// A walking pixel cat, 16×10, facing right. Frame A and B differ only in the tail and legs;
// CSS swaps them, so with Reduced Motion frame A stays still.
const CAT_BODY = [
    '...........X...X',
    '...........XXXXX',
    '...........X.X.X',
    '...........XXXXX',
    '...XXXXXXXXXXXX.',
    '..XXXXXXXXXXXX..',
    '..XXXXXXXXXXXX..',
    '...XXXXXXXXXXX..',
];
const CAT_A = ['', '.X', '.X', '..X', '', '', '', '', '...X..X...X..X', '...X..X...X..X'];
const CAT_B = ['', '', 'X', '.X', '..X', '', '', '', '....X..X.X..X', '....X..X.X..X'];
const CAT_SVG = `<svg class="ctb-cat" viewBox="0 0 16 10" shape-rendering="crispEdges" fill="currentColor" aria-hidden="true">`
    + `${pixelRects(CAT_BODY)}<g class="ctb-cat-a">${pixelRects(CAT_A)}</g><g class="ctb-cat-b">${pixelRects(CAT_B)}</g></svg>`;

/** What goes inside a stop button. The moving ones carry a small square in the corner, so they
 *  still read as "tap to stop". */
function stopIconMarkup(style) {
    const badge = '<span class="ctb-stop-badge"></span>';
    switch (style) {
        case 'pen': return `<span class="ctb-anim ctb-anim-pen"><span class="ctb-pen-line"></span><i class="fa-solid fa-pencil"></i>${badge}</span>`;
        case 'cat': return `<span class="ctb-anim ctb-anim-cat">${CAT_SVG}${badge}</span>`;
        case 'dots': return `<span class="ctb-anim ctb-anim-dots"><span></span><span></span><span></span>${badge}</span>`;
        default: return '<i class="fa-fw fa-solid fa-circle-stop"></i>';
    }
}

/** Reduced Motion is on in SillyTavern, or the device asks for it (iPhone Reduce Motion, Android
 *  Remove animations, Windows "Show animations" off). SillyTavern turns its own on to match. */
const reducedMotion = () => document.body.classList.contains('reduced-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The writing icons are small, stay in place and stop when the reply ends, so the user may let
 *  them move under Reduced Motion. The rest (the bounce, panels) stays still either way. */
function applyMotion() {
    const root = document.documentElement;
    root.classList.toggle('ctb-anim-always', !!settings().motionAlways);
    root.classList.toggle('ctb-no-stop-badge', !settings().stopBadge);
}

/** The bar's stop button keeps its id and stays a Font Awesome icon in the circle look, so themes
 *  made for it still work; the other looks draw inside it. */
function syncStopIcon() {
    const style = stopIconStyle();
    if (btn.stop && btn.stop.dataset.look !== style) {
        const plain = style === 'circle';
        btn.stop.dataset.look = style;
        for (const c of ['fa-fw', 'fa-solid', 'fa-circle-stop']) btn.stop.classList.toggle(c, plain);
        btn.stop.classList.toggle('ctb-stop-fancy', !plain);
        btn.stop.innerHTML = plain ? '' : stopIconMarkup(style);
    }
    const stop = pill?.querySelector('.ctb-pill-stop');
    if (stop && stop.dataset.look !== style) {
        stop.dataset.look = style;
        stop.innerHTML = stopIconMarkup(style);
    }
    const pv = $id('ctb_preview');
    if (pv) {
        for (const el of pv.querySelectorAll('.ctb-pill-stop, .ctb-preview-stop')) {
            if (el.dataset.look === style) continue;
            el.dataset.look = style;
            el.innerHTML = stopIconMarkup(style);
        }
    }
}

function icon(id, cls, title, onClick) {
    const el = document.createElement('i');
    el.id = id;
    el.className = `fa-fw fa-solid ${cls} ctb-btn`;
    el.title = title;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', title);
    el.tabIndex = 0;
    const run = guard(title, onClick);
    el.addEventListener('click', e => { e.preventDefault(); run(e); });
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(e); } });
    return el;
}

function build() {
    if (built) return;
    built = true;
    try {
        shell = document.createElement('div');
        shell.id = 'ctbShell';
        shell.className = 'ctb-shell';

        bar = document.createElement('div');
        bar.id = 'extensionTopBar';

        btn.conn = icon('extensionTopBarToggleConnectionProfiles', 'fa-plug', 'Connection profile', toggleConnection);

        chatSelect = document.createElement('select');
        chatSelect.id = 'extensionTopBarChatName';
        chatSelect.title = 'เลือกแชท';
        chatSelect.addEventListener('change', guard('เปิดแชท', () => openChat(chatSelect.value)));
        // A missed update shows up as "no chat open" while one is: fix it the moment the list is touched.
        chatSelect.addEventListener('pointerdown', () => { if (hasChat() && chatSelect.value !== currentChatId()) syncChatSelect(); });

        btn.search = icon('extensionTopBarSearchButton', 'fa-magnifying-glass', 'ค้นหา (Ctrl+K)', () => togglePanel('search'));

        btn.qr = document.createElement('div');
        btn.qr.id = 'extensionTopBarQuickReply';
        btn.qr.className = 'ctb-btn ctb-btn-wrap';
        btn.qr.title = 'Quick Reply';
        btn.qr.setAttribute('role', 'button');
        btn.qr.setAttribute('aria-label', 'Quick Reply');
        btn.qr.tabIndex = 0;
        btn.qr.innerHTML = '<i class="fa-fw fa-solid fa-bolt"></i><span class="ctb-badge"></span>';
        const qrRun = guard('Quick Reply', () => togglePanel('qr'));
        btn.qr.addEventListener('click', e => { e.preventDefault(); qrRun(); });
        btn.qr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); qrRun(); } });

        // Memory Hub at work: a blinking label (see syncMem); tap opens Memory Hub's panel
        btn.mem = document.createElement('span');
        btn.mem.id = 'extensionTopBarMemory';
        btn.mem.className = 'ctb-mem ctb-bar-mem';
        btn.mem.setAttribute('role', 'button');
        btn.mem.tabIndex = 0;
        btn.mem.hidden = true;
        btn.mem.addEventListener('click', e => { e.preventDefault(); openMemoryHub(); });
        btn.mem.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMemoryHub(); } });

        btn.stop = icon('extensionTopBarStop', 'fa-circle-stop', 'หยุดเขียน', stopGeneration);
        btn.manager = icon('extensionTopBarChatManager', 'fa-address-book', 'Chat Manager', openChatManager);
        btn.newChat = icon('extensionTopBarNewChat', 'fa-comments', 'แชทใหม่', () => clickST('option_start_new_chat'));
        btn.close = icon('extensionTopBarCloseChat', 'fa-xmark', 'ปิดแชท', () => clickST('option_close_chat'));

        bar.append(btn.conn, chatSelect, btn.mem, btn.search, btn.qr, btn.stop, btn.manager, btn.newChat, btn.close);

        // Connection profile row: owns the Chat Completion preset dropdown + optional lock pin
        // alongside the connection profile dropdown and status text.
        connRow = document.createElement('div');
        connRow.id = 'extensionConnectionProfiles';

        presetIcon = document.createElement('i');
        presetIcon.id = 'ctb_preset_icon';
        presetIcon.className = 'fa-solid fa-sliders ctb-preset-icon';
        presetIcon.setAttribute('aria-hidden', 'true');

        presetSelect = document.createElement('select');
        presetSelect.id = 'ctb_preset_select';
        presetSelect.className = 'text_pole ctb-preset-select';
        presetSelect.title = 'เลือก Chat Completion Preset';
        presetSelect.addEventListener('change', guard('สลับ Preset', onPresetSelectChange));

        presetLock = document.createElement('div');
        presetLock.id = 'ctb_preset_lock';
        presetLock.className = 'right_menu_button ctb-preset-lock';
        presetLock.setAttribute('role', 'button');
        presetLock.tabIndex = 0;
        presetLock.innerHTML = '<i class="fa-solid fa-thumbtack"></i>';
        presetLock.addEventListener('click', guard('ล็อก Preset', onPresetLockClick));
        presetLock.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); presetLock.click(); }
        });

        connSelect = document.createElement('select');
        connSelect.id = 'extensionConnectionProfilesSelect';
        connSelect.title = 'สลับ connection profile';
        connSelect.addEventListener('change', guard('สลับ connection profile', () => switchProfile(connSelect.value)));
        connStatus = document.createElement('div');
        connStatus.id = 'extensionConnectionProfilesStatus';
        connRow.append(presetIcon, presetSelect, presetLock, connSelect, connStatus);

        pill = document.createElement('div');
        pill.id = 'ctbPill';
        pill.setAttribute('role', 'button');
        pill.tabIndex = 0;
        pill.title = 'แตะเพื่อขยาย';
        pill.innerHTML = `
            <span class="ctb-pill-dot"></span>
            <span class="ctb-pill-name"></span>
            <span class="ctb-mem ctb-pill-mem" hidden></span>
            <span class="ctb-pill-state"></span>
            <span class="ctb-pill-stop" role="button" tabindex="0" title="หยุดเขียน" aria-label="หยุดเขียน"></span>`;
        pill.addEventListener('click', guard('Island', e => {
            if (e.target.closest('.ctb-pill-stop')) { stopGeneration(); return; }
            setIslandOpen(true);
            if (e.target.closest('.ctb-pill-mem')) openMemoryHub();
        }));
        pill.addEventListener('keydown', e => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            if (e.target.closest('.ctb-pill-stop')) stopGeneration(); else setIslandOpen(true);
        });

        shell.append(pill, bar, connRow);
        shell.addEventListener('touchstart', () => {}, { passive: true }); // lets :active show on iPhone

        // Panels live in <body>: the bar has backdrop-filter, which would trap position:fixed children.
        qrPanel = document.createElement('div');
        qrPanel.id = 'ctbQrPanel';
        qrPanel.className = 'ctb-pop';
        qrPanel.hidden = true;
        qrPanel.innerHTML = `<div class="ctb-pop-empty">ยังไม่มีปุ่ม Quick Reply · เปิด set ใน Extensions → Quick Reply แล้วปุ่มจะมาอยู่ที่นี่</div><div id="ctbQrBody"></div>`;
        qrBody = qrPanel.querySelector('#ctbQrBody');
        qrBody.addEventListener('click', onQrEvent);
        qrBody.addEventListener('contextmenu', onQrEvent);

        searchPanel = document.createElement('div');
        searchPanel.id = 'ctbSearchPanel';
        searchPanel.className = 'ctb-pop';
        searchPanel.hidden = true;
        searchPanel.innerHTML = `
            <div class="ctb-search-head">
                <i class="fa-fw fa-solid fa-magnifying-glass"></i>
                <input id="extensionTopBarSearchInput" type="search" class="text_pole" placeholder="ค้นหา…" autocomplete="off" enterkeyhint="search">
            </div>
            <div class="ctb-scope" role="tablist">
                <button type="button" class="ctb-scope-btn" data-scope="chat" role="tab">แชทนี้</button>
                <button type="button" class="ctb-scope-btn" data-scope="all" role="tab">ทุกแชท</button>
            </div>
            <div class="ctb-results" aria-live="polite"></div>`;
        searchInput = searchPanel.querySelector('#extensionTopBarSearchInput');
        searchResults = searchPanel.querySelector('.ctb-results');
        searchInput.addEventListener('input', () => runSearchSoon());
        searchInput.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); searchResults.querySelector('.ctb-result')?.click(); }
        });
        searchPanel.querySelector('.ctb-scope').addEventListener('click', e => {
            const b = e.target.closest('[data-scope]');
            if (!b) return;
            searchScope = b.dataset.scope;
            syncScopeButtons();
            runSearch();
            searchInput.focus();
        });
        searchResults.addEventListener('click', guard('ผลการค้นหา', onResultClick));

        document.body.append(qrPanel, searchPanel);
        place();
        applyLook();
        refreshAll();
        document.dispatchEvent(new CustomEvent('ctb:ready', { detail: { version: VERSION } }));
        diag('built');
    } catch (err) {
        // A half-built bar is worse than none: drop it so the next try starts clean.
        console.error(LOG, 'build', err);
        diag(`ERROR build: ${err?.stack || err}`);
        toast.err(`สร้างแถบไม่สำเร็จ: ${esc(err?.message || err)}`);
        teardown();
    }
}

function teardown() {
    releaseAbsorbed();
    shell?.remove(); qrPanel?.remove(); searchPanel?.remove();
    shell = bar = chatSelect = connRow = presetIcon = presetSelect = presetLock = connSelect = connStatus = pill = null;
    qrPanel = qrBody = searchPanel = searchInput = searchResults = null;
    openPanel = null;
    built = false;
    document.body.classList.remove('ctb-overlay', 'ctb-mode-legacy', 'ctb-mode-full', 'ctb-mode-island', 'ctb-island-open');
    document.documentElement.classList.remove('ctb-owns-preset', 'ctb-hide-conn-status');
}

// ---------------------------------------------------------------- placement and look

/** Legacy sits in the chat column like the old bar; full and island float in <body>. */
function place() {
    if (!shell) return;
    const s = settings();
    const overlay = s.mode !== 'legacy';
    if (overlay) {
        if (shell.parentElement !== document.body) document.body.append(shell);
    } else {
        const sheld = $id('sheld');
        const chat = $id('chat');
        if (sheld && chat && (shell.parentElement !== sheld || shell.nextElementSibling !== chat)) sheld.insertBefore(shell, chat);
    }
    const b = document.body.classList;
    b.toggle('ctb-overlay', overlay);
    for (const m of ['legacy', 'full', 'island']) b.toggle(`ctb-mode-${m}`, s.mode === m);
    shell.dataset.mode = s.mode;
    measure();
}

let islandOpen = false;
function setIslandOpen(open) {
    if (!shell) return;
    const s = settings();
    const compact = s.mode === 'island' && s.islandCompact;
    islandOpen = compact ? !!open : true;
    shell.classList.toggle('ctb-collapsed', compact && !islandOpen);
    document.body.classList.toggle('ctb-island-open', compact && islandOpen);
    if (compact && !islandOpen) closePanels();
    if (islandOpen) setAutoHidden(false);
    measure();
}

const clampPct = (v, lo, hi, def) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def;
};
const SIZE = { bar: [70, 150], icon: [60, 160] };
const ISLAND_RADIUS = [0, 30];
const islandRadiusPx = s => clampPct(s.islandRadius, ...ISLAND_RADIUS, DEFAULTS.islandRadius);

function surfaceSettings(s) {
    if (s.surfacePreset !== 'glass') return s;
    return s.glassLook ??= { ...GLASS_DEFAULTS };
}

function blurHint(s) {
    const look = surfaceSettings(s);
    if (!supportsBlur) return 'อุปกรณ์นี้ไม่รองรับการเบลอพื้นหลัง';
    if (s.surfacePreset === 'glass' && reduceTransparency.matches) return 'ระบบเปิดลดความโปร่งใสอยู่ จึงใช้พื้นทึบแทนกระจกฝ้า';
    if (matchMedia(NARROW).matches && !look.blurNarrow) return 'จอแคบปิดเบลออยู่ เลื่อนแถบความเบลอเพื่อเปิด';
    if (look.blurTheme) return 'ใช้ค่าเบลอของธีมอยู่ เลื่อนแถบความเบลอเพื่อตั้งค่าเอง';
    if (Number(look.opacity) === 100 && s.surfacePreset === 'glass') return 'ลดความทึบพื้นหลังเพื่อให้เห็นลายด้านหลังที่เบลอ';
    return '';
}

function applySurface(el, s) {
    const glass = s.surfacePreset === 'glass';
    const look = surfaceSettings(s);
    const defaults = glass ? GLASS_DEFAULTS : DEFAULTS;
    const pct = clampPct(look.opacity, 0, 100, defaults.opacity);
    const px = clampPct(look.blur, 0, 30, defaults.blur);
    const blur = matchMedia(NARROW).matches && !look.blurNarrow ? 'none'
        : look.blurTheme ? 'blur(var(--SmartThemeBlurStrength))'
            : px > 0 ? `blur(${px}px)` : 'none';
    // Resolve the theme color on the surface, so CSS theme changes also update the preview.
    el.classList.toggle('ctb-glass', glass);
    el.style.setProperty('--ctb-glass-alpha', glass ? `${pct}%` : '');
    el.style.setProperty('--ctb-theme-bg', !glass && pct < 100
        ? `color-mix(in srgb, var(--SmartThemeBlurTintColor) ${pct}%, transparent)` : '');
    el.style.setProperty('--ctb-blur-value', blur);
}

/** Bar and icon size live on <html>, so the bar and the preview in the settings follow them alike.
 *  At 100% nothing is overridden, so themes made for the old bar look exactly as before. */
function applySize() {
    const s = settings();
    const bar = clampPct(s.barSize, ...SIZE.bar, 100) / 100;
    const ico = clampPct(s.iconSize, ...SIZE.icon, 100) / 100;
    const root = document.documentElement;
    root.style.setProperty('--ctb-size', String(bar));
    root.style.setProperty('--ctb-icon', String(ico));
    root.style.setProperty('--ctb-r-island', `${islandRadiusPx(s)}px`);
    root.classList.toggle('ctb-sized', bar !== 1);
    root.classList.toggle('ctb-icon-sized', ico !== 1);
    syncPreview();
}

function applyLook() {
    applySize();
    applyMotion();
    const s = settings();
    document.documentElement.classList.toggle('ctb-owns-preset', !!s.showPresetDropdown);
    document.documentElement.classList.toggle('ctb-hide-conn-status', !!s.hideConnStatusOnNarrow);
    if (!shell) return;
    applySurface(shell, s);
    document.documentElement.style.setProperty('--ctb-offset', `${Number(s.offset) || 0}px`);
    setIslandOpen(islandOpen);
    syncStopButton();
}

let measureRaf = 0;
function measure() {
    cancelAnimationFrame(measureRaf);
    measureRaf = requestAnimationFrame(() => {
        if (!shell) return;
        const root = document.documentElement.style;
        const tops = ['top-bar', 'top-settings-holder'].map(id => $id(id)?.getBoundingClientRect().bottom ?? 0);
        root.setProperty('--ctb-top', `${Math.round(Math.max(0, ...tops))}px`);
        const sheld = $id('sheld')?.getBoundingClientRect();
        if (sheld?.width) {
            root.setProperty('--ctb-sheld-left', `${Math.round(sheld.left)}px`);
            root.setProperty('--ctb-sheld-width', `${Math.round(sheld.width)}px`);
        }
        // The chat's top padding follows the resting height, so expanding the island does not
        // shift the messages.
        if (!(settings().mode === 'island' && settings().islandCompact && islandOpen)) {
            root.setProperty('--ctb-h', `${Math.round(shell.getBoundingClientRect().height)}px`);
        }
        positionPanel();
    });
}

// ---------------------------------------------------------------- auto-hide on scroll

let autoHidden = false;
let lastScrollTop = 0;
let userScrollAt = 0;
let ignoreScrollUntil = 0;

function setAutoHidden(hide) {
    if (!shell || autoHidden === hide) return;
    autoHidden = hide;
    shell.classList.toggle('ctb-hidden', hide);
}

function bindChatScroll() {
    const chat = $id('chat');
    if (!chat || chat.dataset.ctbScroll) return;
    chat.dataset.ctbScroll = '1';
    const mark = () => { userScrollAt = Date.now(); };
    for (const ev of ['wheel', 'touchmove', 'keydown']) chat.addEventListener(ev, mark, { passive: true });
    chat.addEventListener('scroll', () => {
        const top = chat.scrollTop;
        const delta = top - lastScrollTop;
        if (Math.abs(delta) < 12) return;
        lastScrollTop = top;
        const s = settings();
        if (!s.autoHide || s.mode === 'legacy') { setAutoHidden(false); return; }
        // Only the user's own scrolling hides the bar; ST scrolling to a new message does not.
        if (Date.now() < ignoreScrollUntil || Date.now() - userScrollAt > 500) return;
        if (generating || openPanel || (s.mode === 'island' && s.islandCompact && islandOpen) || memShowing()) { setAutoHidden(false); return; }
        setAutoHidden(delta > 0 && top > 40);
    }, { passive: true });
}

// ---------------------------------------------------------------- chat dropdown

let chatsCache = [];
let chatsLoading = null;

let chatsAgain = false;
let chatsError = '';
let chatsOwner = '';
const ownerKey = () => `${ctx().groupId ?? ''}|${ctx().characterId ?? ''}`;

/** Never leaves the dropdown on an old state: a call made while a list is loading runs again after it,
 *  and a list that never arrives is given up on after 8 seconds. */
async function refreshChats() {
    if (!chatSelect) return;
    syncChatSelect(); // show the open chat right away, even before its list arrives
    if (chatsLoading) { chatsAgain = true; return chatsLoading; }
    chatsLoading = (async () => {
        try {
            do {
                chatsAgain = false;
                const owner = ownerKey();
                let list = [];
                if (hasCharacter()) {
                    list = await Promise.race([
                        listChats(),
                        new Promise((_, no) => setTimeout(() => no(new Error('chat list timed out')), 8000)),
                    ]);
                }
                // The character changed while loading: that list belongs to someone else.
                if (owner !== ownerKey()) { chatsAgain = true; continue; }
                chatsCache = list;
                chatsOwner = owner;
                chatsError = '';
            } while (chatsAgain);
        } catch (err) {
            chatsError = String(err?.message || err);
            diag(`chat list failed: ${chatsError}`);
            chatsCache = [];
        } finally {
            chatsLoading = null;
        }
        syncChatSelect();
        if (chatsAgain) { chatsAgain = false; refreshChats(); } // asked again while a failed list was loading
    })();
    return chatsLoading;
}

function syncChatSelect() {
    if (!chatSelect) return;
    const cur = currentChatId();
    // Don't rebuild while the list is open: on iPhone that closes the picker.
    if (document.activeElement === chatSelect) { chatSelect.value = cur ?? ''; return; }
    const frag = document.createDocumentFragment();
    if (!hasChat()) {
        const o = new Option('ไม่มีแชทที่เปิดอยู่', '');
        o.disabled = true;
        frag.append(o);
    } else {
        const known = chatsOwner === ownerKey() ? chatsCache : [];
        const list = known.some(c => c.id === cur) ? known : [{ id: cur }, ...known];
        for (const c of list) {
            const o = new Option(c.id, c.id);
            const bits = [c.last ? String(c.last) : '', c.count ? `${c.count} ข้อความ` : ''].filter(Boolean);
            if (bits.length) o.title = bits.join(' · ');
            frag.append(o);
        }
    }
    chatSelect.replaceChildren(frag);
    chatSelect.value = cur ?? '';
    chatSelect.disabled = !hasChat();
    chatSelect.title = cur ? `แชท: ${cur}` : 'เลือกแชท';
    syncPreview();
}

// ---------------------------------------------------------------- buttons

function clickST(id) {
    const el = $id(id);
    if (!el) { toast.warn(`ไม่พบปุ่ม #${esc(id)} ของ SillyTavern`); return; }
    closePanels();
    el.click();
}

async function openChatManager() {
    closePanels();
    const el = $id('option_select_chat');
    if (!el) { toast.warn('ไม่พบ Chat History ของ SillyTavern'); return; }
    el.click();
    for (const ms of [0, 120, 400]) setTimeout(renameChatHistory, ms);
}

/** "Chat History" → "Chat Manager" in the popup heading (English UI only; translations stay). */
function renameChatHistory() {
    const host = $id('ChatHistoryCharName')?.parentElement;
    if (!host) return;
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.nodeValue.includes('Chat History')) n.nodeValue = n.nodeValue.replace(/Chat History/g, 'Chat Manager');
    }
}

function stopGeneration() {
    stoppedByUser = true;
    const el = $id('mes_stop');
    if (el) el.click(); else ctx().stopGeneration?.();
}

// The island answers the start and end of a reply: a small bounce when writing starts, and a
// short "done" (or "stopped") in place of "writing…" when it ends.
let wasGenerating = false;
let stoppedByUser = false;
let doneState = '';     // '' | 'done' | 'stopped'
let doneTimer = 0;

function bumpPill() {
    if (!pill) return;
    pill.classList.remove('ctb-bump');
    void pill.offsetWidth; // restart the animation
    pill.classList.add('ctb-bump');
}

function syncStopButton() {
    if (!shell) return;
    if (generating !== wasGenerating) {
        clearTimeout(doneTimer);
        if (generating) {
            doneState = '';
            stoppedByUser = false;
            bumpPill();
        } else {
            doneState = stoppedByUser ? 'stopped' : 'done';
            stoppedByUser = false;
            doneTimer = setTimeout(() => { doneState = ''; shell?.classList.remove('ctb-done'); syncPill(); }, 2000);
        }
        wasGenerating = generating;
    }
    syncStopIcon();
    const show = generating && settings().showStop;
    btn.stop.hidden = !show;
    shell.classList.toggle('ctb-generating', generating);
    shell.classList.toggle('ctb-done', !!doneState);
    syncPill();
}

const ELLIPSIS = '<span class="ctb-ellipsis" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span>';
function pillStateMarkup() {
    if (generating) return `กำลังเขียน${ELLIPSIS}`;
    if (doneState === 'done') return '<i class="fa-solid fa-check"></i> เสร็จแล้ว';
    if (doneState === 'stopped') return '<i class="fa-solid fa-hand"></i> หยุดแล้ว';
    return '';
}

function syncButtons() {
    if (!bar) return;
    const chat = hasChat();
    const ch = hasCharacter();
    btn.search.hidden = !chat;
    btn.manager.hidden = !ch;
    btn.newChat.hidden = !ch;
    btn.close.hidden = !ch;
    btn.conn.classList.toggle('ctb-on', !!settings().showConnection);
    connRow.hidden = !settings().showConnection;
    syncPill();
}

function syncPill() {
    if (!pill) return;
    const name = chatOwnerName() || 'SillyTavern';
    pill.querySelector('.ctb-pill-name').textContent = name;
    // Rewritten only when the state changes, so the moving dots do not restart on every sync.
    const state = pill.querySelector('.ctb-pill-state');
    const key = generating ? 'gen' : doneState;
    if (state.dataset.key !== key) {
        state.dataset.key = key;
        state.innerHTML = pillStateMarkup();
        state.setAttribute('aria-label', generating ? 'กำลังเขียน' : state.textContent.trim());
    }
    pill.title = `${currentChatId() ?? name} · แตะเพื่อขยาย`;
}

// ---------------------------------------------------------------- Memory Hub on the island

// While Memory Hub summarizes, a blinking label ("สรุปความจำ 2/5") sits next to the chat name on
// the bar and next to the name on the island pill; when it ends, a short "จำแล้ว" (or
// "สรุปไม่สำเร็จ"). On a narrow bar it keeps only the icon and the count. Memory Hub 2.1.7+ sends
// 'memoryhub:status' on document; older versions are read from their button on the bar, which
// has .mh_busy while working.
let mem = null;           // last status from Memory Hub
let memFromEvent = false; // Memory Hub sends events, no need to look at its button
let memBusy = false;
let memStartedAt = 0;
let memDone = '';         // '' | 'ok' | 'bad'
let memDoneTimer = 0;

const MEM_LABEL = { summary: 'สรุปความจำ', arc: 'รวมเป็นภาค', range: 'สรุปช่วง', optimize: 'จัดระเบียบความจำ', overview: 'เขียนเรื่องย่อ' };

const memShowing = () => memBusy && !!settings().memBadge;

function onMemStatus(st) {
    if (!st || typeof st !== 'object') return;
    const busy = !!st.busy;
    if (busy !== memBusy) {
        clearTimeout(memDoneTimer);
        memDone = '';
        if (busy) {
            memStartedAt = Date.now();
        } else {
            // only a result from this run; a run that was stopped or found nothing to do just ends
            const last = st.last;
            if (last && Number(last.at) >= memStartedAt - 1000) memDone = last.ok ? 'ok' : 'bad';
            if (memDone) memDoneTimer = setTimeout(() => { memDone = ''; syncMem(); }, memDone === 'bad' ? 4000 : 2500);
        }
        memBusy = busy;
        if (busy && settings().memBadge) { bumpPill(); setAutoHidden(false); }
    }
    mem = st;
    syncMem();
}

function syncMem() {
    if (!pill || !shell) return;
    const els = [pill.querySelector('.ctb-pill-mem'), btn.mem].filter(Boolean);
    const on = !!settings().memBadge;
    const show = on && (memBusy || !!memDone);
    shell.classList.toggle('ctb-mem-busy', on && memBusy);
    shell.classList.toggle('ctb-mem-done', on && !memBusy && !!memDone);
    shell.classList.toggle('ctb-mem-bad', on && !memBusy && memDone === 'bad');
    for (const el of els) el.hidden = !show;
    if (!show) {
        for (const el of els) { el.dataset.key = ''; el.textContent = ''; el.removeAttribute('title'); el.removeAttribute('aria-label'); }
        return;
    }
    const total = Number(mem?.total) || 0;
    const count = memBusy && total > 1 ? `${Math.min((Number(mem?.done) || 0) + 1, total)}/${total}` : '';
    let key, html, title;
    if (memBusy) {
        const label = MEM_LABEL[mem?.kind] ?? 'สรุปความจำ';
        const ic = memIcon();
        key = `busy|${label}|${count}|${ic}`;
        html = `<span class="ctb-mem-icon" aria-hidden="true">${ic}</span><span class="ctb-mem-text">${esc(label)}</span>${count ? `<span class="ctb-mem-count">${count}</span>` : ''}`;
        title = `Memory Hub: ${mem?.label || label} ${mem?.range || ''}`.trim() + (mem?.queued ? ` · รอคิวอีก ${mem.queued}` : '') + ' · แตะเพื่อดู';
    } else if (memDone === 'ok') {
        key = 'ok';
        html = '<i class="fa-solid fa-check"></i><span class="ctb-mem-text">จำแล้ว</span>';
        title = `Memory Hub: ${mem?.last?.text || 'สรุปเสร็จแล้ว'}`;
    } else {
        key = 'bad';
        html = '<i class="fa-solid fa-triangle-exclamation"></i><span class="ctb-mem-text">สรุปไม่สำเร็จ</span>';
        title = `Memory Hub: ${mem?.last?.text || 'สรุปไม่สำเร็จ'} · แตะเพื่อดู`;
    }
    // rewritten only when it changes, so the blink does not restart on every update
    for (const el of els) {
        if (el.dataset.key !== key) { el.dataset.key = key; el.innerHTML = html; }
        el.title = title;
    }
    btn.mem?.setAttribute('aria-label', title); // the text may be hidden on a narrow bar
}

/** Memory Hub's own icon (the bookmark, or whatever is picked in its settings): from its status
 *  (2.5.3+), else copied from its bar button, else a plain bookmark. */
function memIcon() {
    if (typeof mem?.iconHtml === 'string' && mem.iconHtml.trim()) return mem.iconHtml;
    const slot = $id('mh_topbar_btn')?.querySelector('.mh_icon_slot');
    if (slot?.innerHTML.trim()) return slot.innerHTML;
    return '<i class="fa-solid fa-bookmark"></i>';
}

/** Tapping the label opens Memory Hub's own panel under the bar (the island expands for it). */
function openMemoryHub() {
    const b = $id('mh_topbar_btn');
    if (b && !$id('mh_topbar_panel')?.classList.contains('mh_open')) b.click();
}

/** Older Memory Hub without the event: its bar button pulses with .mh_busy while working. */
function pollMemButton() {
    if (memFromEvent) return;
    const b = $id('mh_topbar_btn');
    if (!b) { if (memBusy) onMemStatus({ busy: false }); return; }
    const busy = b.classList.contains('mh_busy');
    if (busy === memBusy) return;
    onMemStatus({ busy, kind: 'summary', label: String(b.title || '').replace(/^Memory Hub:\s*/, '') });
}

function watchMemoryHub() {
    document.addEventListener('memoryhub:status', e => { memFromEvent = true; onMemStatus(e.detail); });
    try {
        const st = globalThis.MemoryHub?.status?.();
        if (st) { memFromEvent = true; onMemStatus(st); }
    } catch (err) { console.warn(LOG, 'Memory Hub status', err); }
    setInterval(pollMemButton, 1500);
}

// ---------------------------------------------------------------- connection profiles

function toggleConnection() {
    const s = settings();
    s.showConnection = !s.showConnection;
    save();
    syncButtons();
    if (s.showConnection) syncConnection();
    measure();
}

function syncConnection() {
    if (!connSelect) return;
    const src = $id('connection_profiles');
    const cm = ctx().extensionSettings.connectionManager;
    if (src) {
        if (document.activeElement !== connSelect && connSelect.innerHTML !== src.innerHTML) connSelect.innerHTML = src.innerHTML;
        connSelect.value = src.value;
    } else {
        const profiles = cm?.profiles ?? [];
        const frag = document.createDocumentFragment();
        frag.append(new Option('<None>', ''));
        for (const p of profiles) frag.append(new Option(p.name, p.id));
        if (document.activeElement !== connSelect) connSelect.replaceChildren(frag);
        connSelect.value = cm?.selectedProfile ?? '';
    }
    const p = cm?.profiles?.find(x => x.id === (src?.value ?? cm?.selectedProfile));
    const status = p ? [p.api, p.model].filter(Boolean).join(' – ') : '';
    connStatus.textContent = status;
    connStatus.title = status;
    connRow.classList.toggle('ctb-no-status', !status);
    syncPresetDropdown();
}

async function switchProfile(id) {
    const src = $id('connection_profiles');
    if (src) {
        src.value = id;
        src.dispatchEvent(new Event('change', { bubbles: true }));
        return;
    }
    const p = ctx().extensionSettings.connectionManager?.profiles?.find(x => x.id === id);
    await ctx().executeSlashCommandsWithOptions?.(`/profile ${p ? p.name : '<None>'}`, { showOutput: false });
}

// ---------------------------------------------------------------- native preset dropdown & lock pin

function isChatCompletionMode() {
    const api = ctx().mainApi ?? $id('main_api')?.value;
    return api === 'openai';
}

function getOpenAiPresetManager() {
    try { return ctx().getPresetManager?.('openai') ?? null; } catch { return null; }
}

function syncPresetDropdown() {
    if (!presetSelect || !presetIcon || !presetLock) return;
    const s = settings();
    const pm = getOpenAiPresetManager();
    const visible = !!s.showPresetDropdown && isChatCompletionMode() && !!pm;
    presetIcon.hidden = !visible;
    presetSelect.hidden = !visible;
    if (!visible) {
        presetLock.hidden = true;
        return;
    }
    const presets = Array.isArray(pm.getAllPresets?.()) ? pm.getAllPresets() : [];
    const cur = pm.getSelectedPresetName?.() ?? '';
    if (document.activeElement !== presetSelect) {
        const same = presetSelect.options.length === presets.length && presets.every((name, idx) => presetSelect.options[idx]?.value === name);
        if (!same) {
            const frag = document.createDocumentFragment();
            for (const name of presets) frag.append(new Option(name, name));
            presetSelect.replaceChildren(frag);
        }
    }
    syncingPreset = true;
    try {
        if (cur && ![...presetSelect.options].some(o => o.value === cur)) {
            presetSelect.append(new Option(cur, cur));
        }
        presetSelect.value = cur;
    } finally {
        syncingPreset = false;
    }
    syncPresetLockUi(pm, cur);
}

async function onPresetSelectChange() {
    if (syncingPreset || !presetSelect) return;
    const pm = getOpenAiPresetManager();
    if (!pm) return;
    const name = presetSelect.value;
    const val = pm.findPreset?.(name);
    if (val === undefined || val === null) return;
    syncingPreset = true;
    try {
        await pm.selectPreset?.(val);
    } finally {
        syncingPreset = false;
    }
    syncPresetLockUi();
}

function syncPresetLockUi(pmArg = null, curArg = null) {
    if (!presetLock) return;
    const s = settings();
    const pf = globalThis.PresetFormatting;
    const pm = pmArg ?? getOpenAiPresetManager();
    const showBase = !!s.showPresetDropdown && isChatCompletionMode() && !!pm && typeof pf?.getChatLock === 'function';
    if (!showBase) {
        presetLock.hidden = true;
        return;
    }
    let state = 'unlocked';
    let locked = '';
    let cur = curArg ?? pm.getSelectedPresetName?.() ?? '';
    if (typeof pf.getChatLockState === 'function') {
        const st = pf.getChatLockState();
        if (!st || st.enabled === false || st.state === 'off') {
            presetLock.hidden = true;
            return;
        }
        state = st.state || 'unlocked';
        locked = st.lockedPreset || '';
        if (st.currentPreset !== undefined) cur = st.currentPreset;
    } else {
        locked = pf.getChatLock() || '';
        if (!locked) state = 'unlocked';
        else if (locked === cur) state = 'matched';
        else if (pm.findPreset?.(locked) == null) state = 'missing';
        else state = 'mismatch';
    }
    presetLock.hidden = false;
    presetLock.classList.remove('ctb-lock-unlocked', 'ctb-lock-matched', 'ctb-lock-mismatch', 'ctb-lock-missing');
    presetLock.classList.add(`ctb-lock-${state}`);

    let tip = '';
    if (state === 'unlocked') tip = `แชทนี้ยังไม่ล็อก preset · แตะเพื่อล็อกเป็น “${cur}”`;
    else if (state === 'matched') tip = `ล็อกแชทนี้ไว้กับ “${locked}” · แตะเพื่อปลดล็อก`;
    else if (state === 'missing') tip = `แชทนี้ล็อกไว้กับ “${locked}” (หา preset ไม่พบ) · แตะเพื่อเปลี่ยนล็อกเป็น “${cur}”`;
    else tip = `แชทนี้ล็อกไว้กับ “${locked}” (ตอนนี้ใช้ “${cur}”) · แตะเพื่อเปลี่ยนล็อกเป็น “${cur}”`;
    presetLock.title = tip;
    presetLock.setAttribute('aria-label', tip);
}

async function onPresetLockClick() {
    const pf = globalThis.PresetFormatting;
    if (!pf) return;
    if (typeof pf.toggleChatLock === 'function') {
        await pf.toggleChatLock();
    } else {
        const pm = getOpenAiPresetManager();
        const cur = pm?.getSelectedPresetName?.() ?? '';
        const locked = pf.getChatLock?.() || '';
        if (locked && locked === cur) pf.setChatLock?.('');
        else if (cur) pf.setChatLock?.(cur);
    }
    syncPresetLockUi();
}

// ---------------------------------------------------------------- panels (Quick Reply, search)

let openPanel = null;   // 'qr' | 'search' | null
let openedAt = 0;

function togglePanel(name) {
    if (openPanel === name) closePanels();
    else showPanel(name);
}

function showPanel(name) {
    closePanels();
    const el = name === 'qr' ? qrPanel : searchPanel;
    if (!el) return;
    openPanel = name;
    openedAt = Date.now();
    diag(`open ${name}`);
    setAutoHidden(false);
    el.hidden = false;          // show first, then fill: an error must not leave it hidden
    (name === 'qr' ? btn.qr : btn.search).classList.add('ctb-on');
    positionPanel();
    try {
        if (name === 'qr') { absorb(); syncQr(); } else {
            syncScopeButtons();
            searchInput.focus({ preventScroll: true }); // inside the tap, so iOS opens the keyboard
            runSearch();
        }
    } catch (err) {
        console.error(LOG, name, err);
        diag(`ERROR panel ${name}: ${err?.stack || err}`);
        toast.err(`เปิดแผงไม่สำเร็จ: ${esc(err?.message || err)}`);
    }
}

function closePanels() {
    if (!openPanel) return;
    diag(`close ${openPanel} ${Date.now() - openedAt}ms after open`);
    openPanel = null;
    if (qrPanel) qrPanel.hidden = true;
    if (searchPanel) searchPanel.hidden = true;
    btn.qr?.classList.remove('ctb-on');
    btn.search?.classList.remove('ctb-on');
    if (document.activeElement === searchInput) searchInput.blur();
}

function positionPanel() {
    const el = openPanel === 'qr' ? qrPanel : openPanel === 'search' ? searchPanel : null;
    if (!el || !shell) return;
    const r = shell.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || innerWidth;
    let width = Math.min(r.width, vw - 16);
    if (settings().mode === 'full') width = Math.min(vw - 16, Math.max(320, parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ctb-sheld-width')) || r.width));
    if (settings().mode === 'island') width = Math.min(vw - 16, Math.max(r.width, 360));
    width = Math.max(240, width);
    let left = settings().mode === 'legacy' ? r.left : r.left + r.width / 2 - width / 2;
    left = Math.max(8, Math.min(left, vw - width - 8));
    const top = Math.round(r.bottom + 4);
    el.style.left = `${Math.round(left)}px`;
    el.style.width = `${Math.round(width)}px`;
    el.style.top = `${top}px`;
    el.style.setProperty('--ctb-pop-top', `${top}px`);
}

function onDocClick(e) {
    if (!shell || forwarding) return; // a tap passed from the panel to a real Quick Reply button
    const t = e.target;
    if (!(t instanceof Node)) return;
    const inside = shell.contains(t) || qrPanel?.contains(t) || searchPanel?.contains(t);
    if (inside) return;
    if (openPanel && Date.now() - openedAt > 300) closePanels();
    const s = settings();
    if (s.mode === 'island' && s.islandCompact && islandOpen && !openPanel) {
        // Taps on SillyTavern's own popups (Chat Manager, new chat confirm) don't collapse it.
        if (t.closest?.('dialog, .popup, #shadow_select_chat_popup, .ctx-blocker, .ctx-menu')) return;
        setIslandOpen(false);
    }
}

function onKey(e) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k' && built && hasChat()) {
        e.preventDefault();
        if (settings().mode === 'island') setIslandOpen(true);
        showPanel('search');
        return;
    }
    if (e.key !== 'Escape') return;
    if (picking) { e.preventDefault(); e.stopPropagation(); stopPick(); toast.info('ยกเลิกการเลือกแล้ว'); return; }
    // Escape takes away one layer at a time: search text, then the panel, then the open island.
    if (openPanel === 'search' && searchInput.value) {
        e.preventDefault(); e.stopPropagation();
        searchInput.value = ''; runSearch();
        return;
    }
    if (openPanel) { e.preventDefault(); e.stopPropagation(); closePanels(); return; }
    const s = settings();
    if (s.mode === 'island' && s.islandCompact && islandOpen && shell?.contains(document.activeElement)) {
        e.preventDefault(); setIslandOpen(false);
    }
}

// ---------------------------------------------------------------- Quick Reply

// Two ways to bring a block into the panel:
// - mirror: the block stays where it is (hidden) and the panel shows a copy whose taps go to the
//   real buttons. Used for #qr--bar: Quick Reply and TavernHelper (bot scripts) both expect it
//   inside #send_form, and TavernHelper builds a new one there the moment it goes missing. Moving
//   it out started an endless loop: a new empty bar every few milliseconds, all piling up in the
//   panel (the long empty panel) while the script buttons stayed above the send box.
// - move: the block itself goes into the panel (other blocks the user picked), so sliders and
//   inputs in it keep working. A block whose owner keeps rebuilding it switches to mirror.
const moved = new Map();          // element -> { parent, next, sel } so it can go back where it came from
const mirrors = new Map();        // original -> { sel, clone, map, obs, raf }
const cloneOwner = new WeakMap(); // clone -> original
const MIRROR_ALWAYS = new Set(['#qr--bar']);
const loopSels = new Set();       // move selectors caught in a rebuild loop (this session)
const moveRounds = new Map();     // selector -> times a pass had to move a fresh element
let forwarding = false;           // a tap is being passed to the real button

function qrSelectors() {
    const s = settings();
    const list = [];
    if (s.qrMove) list.push('#qr--bar');
    for (const part of String(s.qrExtra || '').split(',')) if (part.trim()) list.push(part.trim());
    return [...new Set(list)];
}

const isMirrorSel = sel => MIRROR_ALWAYS.has(sel) || loopSels.has(sel);
const isOurs = el => !!(shell?.contains(el) || qrPanel?.contains(el) || (qrPanel && el.contains(qrPanel)));

function absorb() {
    if (!qrBody || conflict) return;
    for (const el of [...moved.keys()]) if (!el.isConnected) moved.delete(el); // its owner threw it away
    const order = [];           // what the panel should hold, in order
    const keepMoved = new Set();
    const keepMirror = new Set();
    let loopFound = false;
    for (const sel of qrSelectors()) {
        let found;
        try { found = [...document.querySelectorAll(sel)]; } catch { diag(`bad selector ${sel}`); continue; }
        if (isMirrorSel(sel)) {
            for (const el of found) {
                if (isOurs(el) || keepMirror.has(el) || moved.has(el)) continue;
                const m = mirrors.get(el) ?? mirror(el, sel);
                if (!el.classList.contains('ctb-mirrored')) el.classList.add('ctb-mirrored'); // its owner reset the class
                hideOrig(el); // its owner may have reset the style too
                keepMirror.add(el);
                order.push(m.clone);
            }
            continue;
        }
        // A selector like "#send_form > div.x" stops matching once the block is in the panel: keep
        // what a still-listed selector moved.
        for (const [el, from] of moved) if (from.sel === sel && qrBody.contains(el) && !keepMoved.has(el)) { keepMoved.add(el); order.push(el); }
        let fresh = false;
        for (const el of found) {
            if (isOurs(el) || keepMoved.has(el) || mirrors.has(el)) continue;
            if (!moved.has(el)) { moved.set(el, { parent: el.parentElement, next: el.nextSibling, sel }); fresh = true; }
            el.classList.add('ctb-absorbed');
            keepMoved.add(el);
            order.push(el);
        }
        if (fresh && noteMoveRound(sel)) loopFound = true;
    }
    for (const el of [...moved.keys()]) {
        if (keepMoved.has(el)) continue;
        if (qrBody.contains(el)) release(el); else moved.delete(el);
    }
    for (const el of [...mirrors.keys()]) if (!keepMirror.has(el) || !el.isConnected) unmirror(el);
    // Touch the panel only when its order changed.
    const cur = [...qrBody.children];
    if (order.length !== cur.length || order.some((el, i) => cur[i] !== el)) qrBody.append(...order);
    syncQr();
    if (loopFound) setTimeout(absorb, 0); // the looping selector is now mirrored: put its blocks back
}

/** True when this selector's blocks keep coming back new: their owner rebuilds whatever we take. */
function noteMoveRound(sel) {
    const now = Date.now();
    const times = (moveRounds.get(sel) ?? []).filter(t => now - t < 10000);
    times.push(now);
    moveRounds.set(sel, times);
    if (times.length < 3) return false;
    loopSels.add(sel);
    diag(`loop: ${sel} rebuilt ${times.length}x in 10s, mirroring it instead`);
    return true;
}

/** Hide the real block while the panel shows its copy. Inline !important, because themes
 *  style the bar above the send box with "#qr--bar { display: flex !important }", which outranks
 *  any class rule: the buttons then showed in the panel and above the send box at once. */
const hiddenDisplay = new WeakMap(); // original -> its own inline display, to give back
function hideOrig(el) {
    if (el.style.getPropertyValue('display') === 'none' && el.style.getPropertyPriority('display') === 'important') return;
    if (!hiddenDisplay.has(el)) hiddenDisplay.set(el, [el.style.getPropertyValue('display'), el.style.getPropertyPriority('display')]);
    el.style.setProperty('display', 'none', 'important');
}
function showOrig(el) {
    const [value, prio] = hiddenDisplay.get(el) ?? ['', ''];
    hiddenDisplay.delete(el);
    if (value) el.style.setProperty('display', value, prio); else el.style.removeProperty('display');
}

function mirror(orig, sel) {
    const m = { sel, clone: null, map: null, obs: null, raf: 0 };
    mirrors.set(orig, m);
    orig.classList.add('ctb-mirrored');
    hideOrig(orig);
    renderClone(orig, m);
    m.obs = new MutationObserver(() => {
        cancelAnimationFrame(m.raf);
        m.raf = requestAnimationFrame(() => { if (mirrors.get(orig) === m && orig.isConnected) renderClone(orig, m); });
    });
    m.obs.observe(orig, { childList: true, subtree: true, attributes: true, characterData: true });
    diag(`mirror ${elName(orig)} (${sel})`);
    return m;
}

/** A fresh copy of the original, with a map from each copied element to the real one. */
function renderClone(orig, m) {
    const clone = orig.cloneNode(true);
    const map = new WeakMap();
    (function pair(c, o) {
        map.set(c, o);
        for (let i = 0; i < c.children.length && i < o.children.length; i++) pair(c.children[i], o.children[i]);
    })(clone, orig);
    clone.classList.remove('ctb-mirrored');
    clone.classList.add('ctb-absorbed', 'ctb-clone');
    clone.style.removeProperty('display'); // the original's hiding (hideOrig) is not the copy's
    // The copy keeps the root id so Quick Reply's styles still apply; inner ids would be duplicates.
    for (const el of clone.querySelectorAll('[id]')) { el.dataset.ctbId = el.id; el.removeAttribute('id'); }
    // Some themes fade out, hide and switch off taps on the button rows of the bar above the send box
    // until the input is focused (the original is hidden anyway). In the panel they must show and
    // take taps: inline !important beats any theme rule.
    for (const el of clone.querySelectorAll('.qr--buttons, .qr--button')) {
        el.style.setProperty('opacity', '1', 'important');
        el.style.setProperty('visibility', 'visible', 'important');
        el.style.setProperty('pointer-events', 'auto', 'important'); // some themes make the hidden rows untappable
        el.style.setProperty('transition', 'none', 'important');
    }
    const old = m.clone;
    m.clone = clone;
    m.map = map;
    cloneOwner.set(clone, orig);
    if (old?.parentElement) old.replaceWith(clone);
    syncQr();
}

function unmirror(orig) {
    const m = mirrors.get(orig);
    if (!m) return;
    mirrors.delete(orig);
    m.obs?.disconnect();
    cancelAnimationFrame(m.raf);
    m.clone?.remove();
    orig.classList.remove('ctb-mirrored');
    showOrig(orig);
}

function release(el) {
    const from = moved.get(el);
    moved.delete(el);
    el.classList.remove('ctb-absorbed');
    if (from?.parent?.isConnected) from.parent.insertBefore(el, from.next?.parentElement === from.parent ? from.next : null);
    else el.remove();
}

function releaseAbsorbed() {
    for (const el of [...moved.keys()]) if (el.isConnected) release(el); else moved.delete(el);
    for (const el of [...mirrors.keys()]) unmirror(el);
}

/** Taps on a copy go to the matching element of the real block, with the same position. */
function forwardToReal(e) {
    const t = e.target instanceof Element ? e.target : e.target?.parentElement;
    const root = t?.closest('.ctb-clone');
    if (!root || !qrBody?.contains(root)) return false;
    const orig = cloneOwner.get(root);
    const m = orig && mirrors.get(orig);
    let real = null;
    for (let n = t; n && !real; n = n === root ? null : n.parentElement) real = m?.map.get(n) ?? null;
    if (e.type === 'click') e.preventDefault(); // a copied link must not open twice
    e.stopPropagation();
    if (!real?.isConnected) { diag('tap on an outdated copy'); absorb(); return true; }
    const init = {
        bubbles: true, cancelable: true, composed: true, view: window, detail: e.detail,
        clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
        button: e.button, buttons: e.buttons, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
    };
    let notCancelled = true;
    forwarding = true;
    try { notCancelled = real.dispatchEvent(new MouseEvent(e.type, init)); } finally { forwarding = false; }
    if (!notCancelled) e.preventDefault();
    keepCtxMenuOnScreen(e.clientY);
    return true;
}

/** Quick Reply opens its menu upward from the tap, which goes off the top of the screen up here. */
function keepCtxMenuOnScreen(y) {
    requestAnimationFrame(() => {
        const menu = document.querySelector('.ctx-blocker .ctx-menu');
        if (!menu) return;
        const r = menu.getBoundingClientRect();
        const vw = document.documentElement.clientWidth || innerWidth;
        if (r.top < 8) {
            menu.style.bottom = 'auto';
            menu.style.top = `${Math.round(Math.max(8, Math.min(y, innerHeight - r.height - 8)))}px`;
        }
        if (r.right > vw - 8) menu.style.left = `${Math.round(Math.max(8, vw - r.width - 8))}px`;
    });
}

function onQrEvent(e) {
    forwardToReal(e);
    if (e.type !== 'click') return;
    const b = e.target.closest?.('.qr--button, button, .menu_button, [role="button"]');
    if (!b || settings().qrKeepOpen) return;
    // A button that opens Quick Reply's own menu keeps the panel; everything else closes it.
    setTimeout(() => { if (!document.querySelector('.ctx-blocker, .qr--ctxMenu, .ctx-menu')) closePanels(); }, 150);
}

/** Is this element (or the block around it) already shown in the panel? */
function inPanel(el) {
    for (let n = el; n; n = n.parentElement) if (mirrors.has(n) || (moved.has(n) && qrBody?.contains(n))) return true;
    return false;
}

// ---- pick a block above the send bar by tapping it

let picking = false;
const PICK_IGNORE = '#top-bar, #top-settings-holder, .drawer-content, #ctbShell, .ctb-pop, #extensions_settings, #extensions_settings2, dialog, .popup, #toast-container';
const PICK_STOP = new Set(['send_form', 'form_sheld', 'sheld', 'chat']);

function startPick() {
    if (!built) { toast.warn('แถบยังไม่ได้สร้าง'); return; }
    picking = true;
    document.body.classList.add('ctb-picking');
    diag('pick start');
    globalThis.toastr?.info('ปิดหน้าตั้งค่า แล้วแตะปุ่มหรือแถบเหนือช่องพิมพ์ที่อยากย้ายเข้าปุ่มสายฟ้า · กด Esc เพื่อยกเลิก', 'Chat Top Bar', { timeOut: 8000 });
}

function stopPick() {
    picking = false;
    document.body.classList.remove('ctb-picking');
}

/** The tapped thing's block: its ancestor that sits directly in the send area (or the chat column). */
function pickBlock(target) {
    let el = target instanceof Element ? target : target?.parentElement;
    while (el && el.parentElement && !PICK_STOP.has(el.parentElement.id) && el.parentElement !== document.body) el = el.parentElement;
    if (!el || PICK_STOP.has(el.id) || el === document.body) return null;
    return el;
}

function selectorFor(el) {
    if (el.id) return `#${CSS.escape(el.id)}`;
    const parent = el.parentElement;
    const pre = parent?.id ? `#${CSS.escape(parent.id)} > ` : '';
    const cls = [...el.classList].filter(c => !c.startsWith('ctb-')).map(c => `.${CSS.escape(c)}`).join('');
    let sel = `${pre}${el.tagName.toLowerCase()}${cls}`;
    try {
        if (document.querySelectorAll(sel).length !== 1 && parent) {
            sel = `${pre}${el.tagName.toLowerCase()}${cls}:nth-child(${[...parent.children].indexOf(el) + 1})`;
        }
    } catch { /* keep the simple one */ }
    return sel;
}

function onPickClick(e) {
    if (!picking || forwarding) return;
    const t = e.target;
    if (!(t instanceof Element) || t.closest(PICK_IGNORE)) return; // let the user close the drawer etc.
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    stopPick();
    const block = pickBlock(t);
    if (!block) { toast.warn('ไม่พบส่วนที่ย้ายได้ตรงนั้น ลองแตะที่ตัวปุ่ม'); return; }
    if (block.querySelector('#send_textarea, textarea') || block.matches('textarea')) {
        toast.warn('ส่วนนี้มีช่องพิมพ์อยู่ด้วย ย้ายไม่ได้ · ลองแตะที่ตัวปุ่มให้ตรงกว่านี้');
        return;
    }
    const sel = selectorFor(block);
    const s = settings();
    const already = qrSelectors().includes(sel);
    if (!already) {
        const list = String(s.qrExtra || '').split(',').map(x => x.trim()).filter(Boolean);
        list.push(sel);
        s.qrExtra = list.join(', ');
        save();
        const input = $id('ctb_qr_extra');
        if (input) input.value = s.qrExtra;
    }
    absorb();
    const ok = inPanel(block);
    diag(`picked ${sel}${already ? ' (already listed)' : ''} → ${ok ? 'in panel' : 'NOT in panel'}`);
    if (!ok) toast.warn(`ย้าย ${esc(sel)} ไม่สำเร็จ · กด ตรวจปัญหา แล้วส่งรายงานมาได้เลย`);
    else if (already) toast.info(`${esc(sel)} อยู่ในปุ่มสายฟ้าอยู่แล้ว`);
    else toast.ok(`ย้าย ${esc(sel)} เข้าปุ่มสายฟ้าแล้ว · เอาออกได้ที่ช่อง ย้ายส่วนอื่นด้วย`);
}

function qrCount() {
    if (!qrBody) return 0;
    const all = new Set(qrBody.querySelectorAll('.qr--button, button, .menu_button, [role="button"]'));
    // count the outermost buttons only
    let n = 0;
    for (const el of all) {
        if (el.matches('#qr--popoutTrigger, [data-ctb-id="qr--popoutTrigger"]')) continue; // hidden in the panel
        const off = el.closest('.qr--hidden, [hidden]');
        if (off && qrBody.contains(off)) continue;
        let p = el.parentElement, nested = false;
        while (p && p !== qrBody) { if (all.has(p)) { nested = true; break; } p = p.parentElement; }
        if (!nested) n++;
    }
    return n;
}

function syncQr() {
    if (!btn.qr) return;
    const n = qrCount();
    const any = qrSelectors().length > 0;
    btn.qr.hidden = !any;
    btn.qr.querySelector('.ctb-badge').textContent = n > 0 ? String(n > 99 ? '99+' : n) : '';
    btn.qr.title = n > 0 ? `Quick Reply (${n} ปุ่ม)` : 'Quick Reply';
    qrPanel?.classList.toggle('ctb-empty', n === 0);
}

// ---------------------------------------------------------------- search

let searchScope = 'chat';
let searchTimer = 0;
let searchSeq = 0;

function syncScopeButtons() {
    searchPanel?.querySelectorAll('[data-scope]').forEach(b => {
        const on = b.dataset.scope === searchScope;
        b.classList.toggle('ctb-on', on);
        b.setAttribute('aria-selected', String(on));
    });
    if (searchInput) searchInput.placeholder = searchScope === 'chat' ? 'ค้นข้อความในแชทนี้…' : 'ค้นชื่อและเนื้อหาทุกแชท…';
}

function runSearchSoon() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, searchScope === 'all' ? 300 : 120);
}

function snippet(text, q) {
    const t = String(text ?? '').replace(/\s+/g, ' ').trim();
    const i = t.toLowerCase().indexOf(q.toLowerCase());
    if (i < 0) return esc(t.slice(0, 120));
    const start = Math.max(0, i - 40);
    const before = (start > 0 ? '…' : '') + t.slice(start, i);
    const hit = t.slice(i, i + q.length);
    const after = t.slice(i + q.length, i + q.length + 80);
    return `${esc(before)}<mark>${esc(hit)}</mark>${esc(after)}${i + q.length + 80 < t.length ? '…' : ''}`;
}

async function runSearch() {
    if (!searchResults) return;
    const seq = ++searchSeq;
    const q = searchInput.value.trim();
    const show = html => { if (seq === searchSeq) searchResults.innerHTML = html; };
    if (!hasChat()) return show('<div class="ctb-pop-empty">ยังไม่ได้เปิดแชท</div>');
    if (!q) {
        return show(searchScope === 'chat'
            ? '<div class="ctb-pop-empty">พิมพ์คำที่จำได้ แล้วแตะผลลัพธ์เพื่อเลื่อนไปที่ข้อความนั้น</div>'
            : `<div class="ctb-pop-empty">ค้นชื่อแชทและเนื้อหาในทุกแชทของ ${esc(chatOwnerName())}</div>`);
    }
    if (searchScope === 'chat') {
        const chat = ctx().chat ?? [];
        const ql = q.toLowerCase();
        const hits = [];
        for (let i = chat.length - 1; i >= 0 && hits.length < 60; i--) {
            const m = chat[i];
            if (m?.mes && String(m.mes).toLowerCase().includes(ql)) hits.push(i);
        }
        if (!hits.length) return show(`<div class="ctb-pop-empty">ไม่พบ “${esc(q)}” ในแชทนี้</div>`);
        return show(hits.map(i => {
            const m = chat[i];
            return `<div class="ctb-result" role="button" tabindex="0" data-mes="${i}">
                <div class="ctb-result-head"><b>${esc(m.name ?? '')}</b><span>#${i}</span></div>
                <div class="ctb-result-text">${snippet(m.mes, q)}</div></div>`;
        }).join(''));
    }
    show('<div class="ctb-pop-empty">กำลังค้น…</div>');
    let rows = [];
    try {
        rows = await searchAllChats(q);
    } catch (err) {
        diag(`search api failed: ${err?.message}`);
        // Fall back to names only.
        if (!chatsCache.length) await refreshChats();
        rows = chatsCache.filter(c => c.id.toLowerCase().includes(q.toLowerCase())).map(c => ({ id: c.id, last: c.last, preview: '' }));
    }
    if (!rows.length) return show(`<div class="ctb-pop-empty">ไม่พบ “${esc(q)}”</div>`);
    const cur = currentChatId();
    show(rows.slice(0, 60).map(r => `
        <div class="ctb-result${r.id === cur ? ' ctb-current' : ''}" role="button" tabindex="0" data-chat="${esc(r.id)}">
            <div class="ctb-result-head"><b>${esc(r.id)}</b><span>${esc(r.last ?? '')}</span></div>
            ${r.preview ? `<div class="ctb-result-text">${snippet(r.preview, q)}</div>` : ''}
        </div>`).join(''));
}

async function searchAllChats(q) {
    const c = ctx();
    const body = { query: q };
    if (c.groupId) body.group_id = c.groupId;
    else body.avatar_url = c.characters?.[c.characterId]?.avatar;
    const res = await fetch('/api/chats/search', { method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`search ${res.status}`);
    const data = await res.json();
    return (Array.isArray(data) ? data : []).map(x => ({
        id: stripExt(x.file_name),
        last: x.last_mes,
        time: toTime(x.last_mes),
        preview: x.preview_message ?? x.mes ?? '',
    })).filter(x => x.id).sort((a, b) => b.time - a.time);
}

async function onResultClick(e) {
    const r = e.target.closest('.ctb-result');
    if (!r) return;
    if (r.dataset.mes !== undefined) {
        closePanels();
        await jumpToMessage(Number(r.dataset.mes));
    } else if (r.dataset.chat) {
        closePanels();
        if (settings().mode === 'island') setIslandOpen(false);
        await openChat(r.dataset.chat);
    }
}

async function jumpToMessage(id) {
    const find = () => document.querySelector(`#chat .mes[mesid="${id}"]`);
    let el = find();
    if (!el && ctx().SlashCommandParser?.commands?.['chat-jump']) {
        await ctx().executeSlashCommandsWithOptions(`/chat-jump ${id}`, { showOutput: false });
        el = find();
    }
    if (!el) { toast.info('ข้อความนี้ยังไม่ได้แสดงบนจอ · เลื่อนขึ้นไปโหลดข้อความเก่าก่อนแล้วค้นอีกครั้ง'); return; }
    const reduce = reducedMotion();
    el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    el.classList.add('ctb-flash');
    setTimeout(() => el.classList.remove('ctb-flash'), 1600);
}

// ---------------------------------------------------------------- refresh

function refreshAll() {
    if (!built) return;
    // Each step on its own: one failing must not stop the chat list from updating.
    const step = (name, fn) => { try { fn(); } catch (err) { console.error(LOG, name, err); diag(`ERROR ${name}: ${err?.stack || err}`); } };
    step('place', place);
    step('buttons', syncButtons);
    step('chats', () => { refreshChats(); });
    step('connection', syncConnection);
    step('quick reply', absorb);
    step('generating', () => { generating = readGenerating(); syncStopButton(); });
    step('memory hub', syncMem);
    step('measure', measure);
}

// ---------------------------------------------------------------- the old Top Info Bar

function originalTopBarPresent() {
    if (document.querySelector('#extensionTopBarToggleSidebar, #extensionSideBar, #extensionTopBarRenameChat, #extensionTopBarDeleteChat')) return true;
    return [...document.querySelectorAll('script[src], link[href]')]
        .some(el => /Extension-TopInfoBar|top-?info-?bar/i.test(el.getAttribute('src') || el.getAttribute('href') || ''));
}

let conflictToast = false;
function checkConflict() {
    const found = originalTopBarPresent();
    if (found === conflict && (found || built)) return;
    conflict = found;
    if (found) {
        diag('Top Info Bar detected');
        teardown();
        if (!conflictToast) {
            conflictToast = true;
            globalThis.toastr?.error(
                'ปิด Top Info Bar ตัวเดิมก่อน: Extensions → Manage extensions → ปิด Top Info Bar แล้วรีโหลดหน้า · ระหว่างนี้ Chat Top Bar จะไม่แสดง',
                'Chat Top Bar ใช้คู่กับ Top Info Bar ไม่ได้',
                { timeOut: 0, extendedTimeOut: 0, closeButton: true },
            );
        }
    } else {
        build();
    }
    renderSettingsState();
}

// ---------------------------------------------------------------- settings UI

function renderSettings() {
    const host = $id('extensions_settings2') ?? $id('extensions_settings');
    if (!host || $id('ctb_settings')) return;
    const div = document.createElement('div');
    div.id = 'ctb_settings';
    div.className = 'ctb-settings';
    div.innerHTML = `
    <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>Chat Top Bar <span class="ctb-version">v${VERSION}</span></b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
            <div id="ctb_conflict" class="ctb-conflict" hidden>
                <b><i class="fa-solid fa-triangle-exclamation"></i> Top Info Bar ตัวเดิมยังเปิดอยู่</b>
                <span>สองตัวใช้ชื่อปุ่มชุดเดียวกัน เปิดพร้อมกันแล้วพังทั้งคู่ Chat Top Bar จึงหยุดไว้ก่อน ไปที่ Extensions → Manage extensions → ปิด <b>Top Info Bar</b> แล้วรีโหลดหน้า</span>
            </div>

            <div class="ctb-look">
            <div class="ctb-set-title">หน้าตา</div>
            <div class="ctb-preview" id="ctb_preview" aria-hidden="true">
                <div class="ctb-preview-label">ตัวอย่าง · เปลี่ยนตามทันที</div>
                <div class="ctb-preview-stage ctb-generating">
                    <div class="ctb-preview-island">
                        <span class="ctb-pill-dot"></span>
                        <span class="ctb-pill-name"></span>
                        <span class="ctb-pill-state">กำลังเขียน${ELLIPSIS}</span>
                        <span class="ctb-pill-stop"></span>
                    </div>
                    <div class="ctb-preview-bar">
                        <i class="fa-fw fa-solid fa-plug ctb-btn"></i>
                        <span class="ctb-preview-name"><span></span><i class="fa-solid fa-caret-down"></i></span>
                        <i class="fa-fw fa-solid fa-magnifying-glass ctb-btn"></i>
                        <span class="ctb-btn ctb-btn-wrap"><i class="fa-fw fa-solid fa-bolt"></i><span class="ctb-badge">3</span></span>
                        <span class="ctb-btn ctb-preview-stop"></span>
                        <i class="fa-fw fa-solid fa-address-book ctb-btn"></i>
                        <i class="fa-fw fa-solid fa-comments ctb-btn"></i>
                        <i class="fa-fw fa-solid fa-xmark ctb-btn"></i>
                    </div>
                </div>
            </div>
            <div class="ctb-row"><span>รูปแบบ</span>
                <select id="ctb_mode">
                    <option value="legacy">Legacy</option>
                    <option value="full">เต็มจอ</option>
                    <option value="island">Island</option>
                </select>
            </div>
            <small class="ctb-hint">Legacy: เหมือนแถบเดิม มุมบนโค้ง · เต็มจอ: ต่อจากแถบด้านบนเต็มความกว้าง · Island: ลอยเป็นเม็ดกลางจอ บอกชื่อและสถานะตอนกำลังเขียน แตะเพื่อขยาย</small>
            <div class="ctb-row"><span>ขนาดแถบ</span><input type="range" id="ctb_bar_size" min="70" max="150" step="5"><output id="ctb_bar_size_val"></output></div>
            <div class="ctb-row"><span>ขนาดไอคอน</span><input type="range" id="ctb_icon_size" min="60" max="160" step="5"><output id="ctb_icon_size_val"></output></div>
            <div class="ctb-buttons"><div id="ctb_size_reset" class="menu_button"><i class="fa-solid fa-arrow-rotate-left"></i> ขนาดเดิม</div></div>
            <small class="ctb-hint">เลื่อนแล้วดูที่ตัวอย่างด้านบนได้เลย แถบจริงก็เปลี่ยนพร้อมกัน ไม่ต้องปิดหน้านี้ ขนาดแถบปรับความสูง ระยะ และตัวหนังสือชื่อแชท ขนาดไอคอนปรับเฉพาะไอคอน</small>
            <label class="ctb-row"><span>พื้นหลังแถบ</span>
                <select id="ctb_surface_preset">
                    <option value="theme">แบบเดิมตามธีม</option>
                    <option value="glass">กระจกฝ้า</option>
                </select>
            </label>
            <div class="ctb-row"><span>ความทึบพื้นหลัง</span><input type="range" id="ctb_opacity" min="0" max="100" step="5"><output id="ctb_opacity_val"></output></div>
            <div class="ctb-row" id="ctb_blur_row"><label for="ctb_blur">ความเบลอ</label><input type="range" id="ctb_blur" min="0" max="30" step="1" aria-describedby="ctb_blur_hint"><output id="ctb_blur_val" for="ctb_blur"></output></div>
            <small class="ctb-hint" id="ctb_blur_hint" hidden></small>
            <label class="checkbox_label"><input type="checkbox" id="ctb_blur_theme"> เบลอตามค่าของธีม</label>
            <label class="checkbox_label"><input type="checkbox" id="ctb_blur_narrow"> เบลอบนจอแคบด้วย</label>
            <small class="ctb-hint">ถ้าเลื่อนแชทแล้วหน่วง ปิดเบลอบนจอแคบได้ที่นี่ (600px หรือน้อยกว่า)</small>
            <div class="ctb-row" id="ctb_offset_row"><span>ระยะจากแถบด้านบน</span><input type="range" id="ctb_offset" min="-40" max="80" step="2"><output id="ctb_offset_val"></output></div>
            <small class="ctb-hint" id="ctb_offset_hint">ใช้กับเต็มจอและ Island เผื่อธีมที่มีลายห้อยใต้แถบด้านบน</small>
            <label class="checkbox_label" id="ctb_island_row"><input type="checkbox" id="ctb_island_compact"> Island หดเป็นเม็ดเล็ก แตะเพื่อขยาย</label>
            <div class="ctb-row" id="ctb_island_radius_row"><span>ความโค้งมุม Island</span><input type="range" id="ctb_island_radius" min="0" max="30" step="1"><output id="ctb_island_radius_val"></output></div>
            <small class="ctb-hint" id="ctb_island_radius_hint">ความโค้งมุมของแถบ Island ตอนขยาย (ค่าเริ่มต้น 22px) ลดลงจะดูสมดุลขึ้นเมื่อเปิดแถว connection</small>
            <label class="checkbox_label" id="ctb_mem_row"><input type="checkbox" id="ctb_mem_badge"> ป้ายกะพริบตอน Memory Hub กำลังสรุปความจำ</label>
            <small class="ctb-hint" id="ctb_mem_hint">ขึ้น สรุปความจำ 2/5 ข้างชื่อแชทบนแถบ และข้างชื่อบนเม็ด Island จบแล้วขึ้น จำแล้ว สั้น ๆ บนจอแคบเหลือแค่ไอคอนกับตัวเลข แตะป้ายเพื่อเปิดแผง Memory Hub</small>
            <label class="checkbox_label" id="ctb_autohide_row"><input type="checkbox" id="ctb_autohide"> ซ่อนแถบตอนเลื่อนลง เลื่อนขึ้นแล้วกลับมา</label>
            <label class="checkbox_label"><input type="checkbox" id="ctb_stop"> แสดงปุ่มหยุดตอนกำลังเขียน</label>
            <div class="ctb-row"><span>ไอคอนปุ่มหยุด</span>
                <select id="ctb_stop_icon">
                    <option value="circle">วงกลมหยุด</option>
                    <option value="pen">ปากกากำลังเขียน</option>
                    <option value="cat">แมวพิกเซล</option>
                    <option value="dots">จุดกำลังพิมพ์</option>
                </select>
            </div>
            <small class="ctb-hint">ขึ้นตอนกำลังเขียน ทั้งบนแถบและในเม็ด Island กดแล้วหยุดเหมือนเดิม ดูได้ที่ตัวอย่างด้านบน</small>
            <label class="checkbox_label" id="ctb_stop_badge_row"><input type="checkbox" id="ctb_stop_badge"> แสดงสี่เหลี่ยมหยุดเล็ก ๆ ที่มุมไอคอน</label>
            <label class="checkbox_label"><input type="checkbox" id="ctb_motion_always"> ให้ไอคอนขยับแม้เปิดลดการเคลื่อนไหว (Reduced Motion)</label>
            <small class="ctb-hint ctb-motion-note" id="ctb_motion_note" hidden>ตอนนี้เปิดลดการเคลื่อนไหวอยู่ (ใน SillyTavern ที่ User Settings หรือในตั้งค่าของเครื่อง) ไอคอนจึงนิ่ง ติ๊กช่องด้านบนถ้าอยากให้ขยับ ส่วนอื่นของแถบยังนิ่งเหมือนเดิม</small>
            </div>

            <div class="ctb-set-title">แถว Connection &amp; Preset</div>
            <label class="checkbox_label"><input type="checkbox" id="ctb_show_preset"> แสดงช่องเลือก Preset ในแถว Connection</label>
            <small class="ctb-hint">สลับ Chat Completion preset ได้ตรงจากแถบด้านบน และแสดงปุ่มหมุดล็อกแชทเมื่อติดตั้ง Preset Formatting</small>
            <label class="checkbox_label"><input type="checkbox" id="ctb_hide_conn_status"> ซ่อนข้อความ API – model บนจอแคบ (ต่ำกว่า 600px)</label>

            <div class="ctb-set-title">Quick Reply</div>
            <label class="checkbox_label"><input type="checkbox" id="ctb_qr_move"> ย้ายปุ่ม Quick Reply ขึ้นมาไว้ในปุ่มสายฟ้าบนแถบ</label>
            <label class="checkbox_label"><input type="checkbox" id="ctb_qr_keep"> กดปุ่มแล้วเปิดแผงค้างไว้</label>
            <div class="ctb-row"><span>ย้ายส่วนอื่นด้วย</span><input type="text" id="ctb_qr_extra" class="text_pole" placeholder="#my-buttons, .bot-bar"></div>
            <div class="ctb-buttons"><div id="ctb_pick" class="menu_button"><i class="fa-solid fa-hand-pointer"></i> เลือกจากหน้าจอ</div></div>
            <small class="ctb-hint">สำหรับปุ่มของ extension หรือสคริปต์บอทที่ขึ้นเหนือช่องพิมพ์แต่ไม่ได้อยู่ในแถบ Quick Reply กด เลือกจากหน้าจอ แล้วแตะปุ่มนั้น ระบบจะใส่ CSS selector ให้เอง (คั่นด้วยจุลภาค ลบออกเพื่อย้ายกลับ)</small>

            <div class="ctb-set-title">ช่วยเหลือ</div>
            <div class="ctb-buttons">
                <div id="ctb_diag" class="menu_button"><i class="fa-solid fa-stethoscope"></i> ตรวจปัญหา</div>
                <div id="ctb_reload" class="menu_button"><i class="fa-solid fa-rotate"></i> โหลดเวอร์ชันล่าสุด</div>
            </div>
            <div id="ctb_diag_box" hidden>
                <textarea id="ctb_diag_text" class="text_pole" rows="10" readonly></textarea>
                <div id="ctb_diag_copy" class="menu_button"><i class="fa-solid fa-copy"></i> คัดลอกรายงาน</div>
            </div>
            <small class="ctb-hint">ค้นหา: Ctrl+K (Cmd+K บน Mac) · Esc ปิดแผง</small>
        </div>
    </div>`;
    host.append(div);

    const s = settings();
    const q = id => div.querySelector(`#${id}`);
    const bindCheck = (id, key, after, source = () => s) => {
        const el = q(id);
        const sync = () => { el.checked = !!source()[key]; };
        sync();
        el.addEventListener('change', () => { source()[key] = el.checked; save(); after?.(); renderSettingsState(); });
        return sync;
    };
    const bindRange = (id, key, fmt, after, source = () => s) => {
        const el = q(id), out = q(`${id}_val`);
        const sync = () => {
            el.value = source()[key];
            out.textContent = fmt(el.value);
        };
        sync();
        el.addEventListener('input', () => {
            source()[key] = Number(el.value);
            out.textContent = fmt(el.value);
            after?.();
            save();
        });
        return sync;
    };

    q('ctb_mode').value = s.mode;
    q('ctb_mode').addEventListener('change', e => {
        s.mode = e.target.value;
        save();
        closePanels();
        setAutoHidden(false);
        islandOpen = false;
        place();
        applyLook();
        renderSettingsState();
    });
    bindRange('ctb_bar_size', 'barSize', v => `${v}%`, applyLook);
    bindRange('ctb_icon_size', 'iconSize', v => `${v}%`, applyLook);
    q('ctb_size_reset').addEventListener('click', () => {
        s.barSize = DEFAULTS.barSize;
        s.iconSize = DEFAULTS.iconSize;
        for (const [id, key] of [['ctb_bar_size', 'barSize'], ['ctb_icon_size', 'iconSize']]) {
            q(id).value = s[key];
            q(`${id}_val`).textContent = `${s[key]}%`;
        }
        save();
        applyLook();
    });
    const preset = q('ctb_surface_preset');
    preset.value = s.surfacePreset === 'glass' ? 'glass' : 'theme';
    const look = () => surfaceSettings(s);
    // Dragging the slider is an explicit request for manual blur, including on a phone.
    const setManualBlur = () => {
        const active = look();
        active.blurTheme = false;
        if (active.blur > 0 && matchMedia(NARROW).matches) active.blurNarrow = true;
        q('ctb_blur_theme').checked = active.blurTheme;
        q('ctb_blur_narrow').checked = active.blurNarrow;
        applyLook();
    };
    const syncSurfaceControls = [
        bindRange('ctb_opacity', 'opacity', v => `${v}%`, applyLook, look),
        bindCheck('ctb_blur_theme', 'blurTheme', applyLook, look),
        bindRange('ctb_blur', 'blur', v => `${v}px`, setManualBlur, look),
        bindCheck('ctb_blur_narrow', 'blurNarrow', applyLook, look),
    ];
    preset.addEventListener('change', () => {
        s.surfacePreset = preset.value;
        syncSurfaceControls.forEach(sync => sync());
        save();
        applyLook();
        renderSettingsState();
    });
    bindRange('ctb_offset', 'offset', v => `${v}px`, applyLook);
    bindCheck('ctb_island_compact', 'islandCompact', () => { islandOpen = false; applyLook(); });
    bindRange('ctb_island_radius', 'islandRadius', v => `${v}px`, applyLook);
    bindCheck('ctb_autohide', 'autoHide', () => setAutoHidden(false));
    bindCheck('ctb_mem_badge', 'memBadge', syncMem);
    bindCheck('ctb_stop', 'showStop', syncStopButton);
    q('ctb_stop_icon').value = stopIconStyle();
    q('ctb_stop_icon').addEventListener('change', e => {
        s.stopIcon = e.target.value;
        save();
        syncStopButton();
        renderSettingsState();
    });
    bindCheck('ctb_motion_always', 'motionAlways', applyMotion);
    bindCheck('ctb_stop_badge', 'stopBadge', applyMotion);
    bindCheck('ctb_show_preset', 'showPresetDropdown', () => { applyLook(); syncPresetDropdown(); measure(); });
    bindCheck('ctb_hide_conn_status', 'hideConnStatusOnNarrow', () => { applyLook(); measure(); });
    bindCheck('ctb_qr_move', 'qrMove', absorb);
    bindCheck('ctb_qr_keep', 'qrKeepOpen');
    const extra = q('ctb_qr_extra');
    extra.value = s.qrExtra;
    extra.addEventListener('change', () => { s.qrExtra = extra.value.trim(); save(); absorb(); });

    q('ctb_pick').addEventListener('click', startPick);
    q('ctb_diag').addEventListener('click', guard('ตรวจปัญหา', async () => {
        const box = q('ctb_diag_box'), text = q('ctb_diag_text');
        box.hidden = false;
        text.value = 'กำลังตรวจ…';
        text.value = await diagnose();
    }));
    q('ctb_diag_copy').addEventListener('click', async () => {
        const text = q('ctb_diag_text');
        try { await navigator.clipboard.writeText(text.value); toast.ok('คัดลอกรายงานแล้ว'); } catch {
            text.focus(); text.select(); toast.info('เลือกข้อความไว้ให้แล้ว กดคัดลอกเอง');
        }
    });
    q('ctb_reload').addEventListener('click', reloadWithFreshFiles);
    renderSettingsState();
}

function renderSettingsState() {
    const root = $id('ctb_settings');
    if (!root) return;
    const s = settings();
    root.querySelector('#ctb_conflict').hidden = !conflict;
    const overlay = s.mode !== 'legacy';
    root.querySelector('#ctb_offset_row').hidden = !overlay;
    root.querySelector('#ctb_offset_hint').hidden = !overlay;
    root.querySelector('#ctb_autohide_row').hidden = !overlay;
    const isIsland = s.mode === 'island';
    root.querySelector('#ctb_island_row').hidden = !isIsland;
    root.querySelector('#ctb_island_radius_row').hidden = !isIsland;
    root.querySelector('#ctb_island_radius_hint').hidden = !isIsland;
    syncPreview();
}

/** On a phone the settings cover the bar, so mirror the active surface and sizing here. */
function syncPreview() {
    const pv = $id('ctb_preview');
    if (!pv) return;
    const s = settings();
    pv.dataset.mode = s.mode;
    pv.classList.toggle('ctb-preview-compact', s.mode === 'island' && !!s.islandCompact);
    const stage = pv.querySelector('.ctb-preview-stage');
    applySurface(stage, s);
    const hint = $id('ctb_blur_hint');
    hint.textContent = blurHint(s);
    hint.hidden = !hint.textContent;
    stage.style.setProperty('--ctb-r-island', `${islandRadiusPx(s)}px`);
    const name = (hasChat() && currentChatId()) || 'ชื่อแชท';
    pv.querySelector('.ctb-preview-name > span').textContent = name;
    pv.querySelector('.ctb-pill-name').textContent = (hasCharacter() && chatOwnerName()) || 'ชื่อตัวละคร';
    pv.querySelector('.ctb-preview-stop').hidden = !s.showStop;
    syncStopIcon();
    const badgeRow = $id('ctb_stop_badge_row');
    if (badgeRow) badgeRow.hidden = stopIconStyle() === 'circle';
    const note = $id('ctb_motion_note');
    if (note) note.hidden = !(reducedMotion() && !s.motionAlways);
}

// ---------------------------------------------------------------- diagnostics

/** "div#qr--bar x3 | div.foo" — repeats counted instead of listed. */
function countNames(els) {
    const counts = new Map();
    for (const el of els) { const n = elName(el); counts.set(n, (counts.get(n) ?? 0) + 1); }
    return [...counts].map(([n, c]) => (c > 1 ? `${n} x${c}` : n)).join(' | ');
}
const rectOf = el => { if (!el) return '-'; const r = el.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`; };

async function remoteVersion() {
    try {
        const r = await fetch(new URL('manifest.json', BASE_URL), { cache: 'no-store' });
        return (await r.json()).version;
    } catch { return null; }
}

async function diagnose() {
    const lines = [];
    const add = (k, v) => lines.push(`${k}: ${v}`);
    add('version', `v${VERSION} (server ${await remoteVersion() ?? '?'})`);
    add('host', globalThis.__TAURI__ || globalThis.__TAURI_INTERNALS__ ? 'TauriTavern' : 'browser');
    add('ua', navigator.userAgent);
    const vv = window.visualViewport;
    add('viewport', `${innerWidth}x${innerHeight} · vv ${vv ? `${Math.round(vv.width)}x${Math.round(vv.height)} scale ${vv.scale}` : '-'} · dpr ${devicePixelRatio}`);
    add('settings', JSON.stringify(settings()));
    {
        const icon = pill?.querySelector('.ctb-anim > :not(.ctb-stop-badge)') ?? $id('ctb_preview')?.querySelector('.ctb-anim > :not(.ctb-stop-badge)');
        add('motion', `body.reduced-motion ${document.body.classList.contains('reduced-motion')} · OS reduce ${matchMedia('(prefers-reduced-motion: reduce)').matches} · always ${!!settings().motionAlways} · icon animation ${icon ? getComputedStyle(icon).animationName : '-'}`);
    }
    add('theme', `${ctx().powerUserSettings?.theme ?? '?'} · custom CSS ${String(ctx().powerUserSettings?.custom_css ?? '').length} chars`);
    add('Top Info Bar', conflict ? 'ENABLED (bar not built)' : 'not found');
    add('Memory Hub', `${globalThis.MemoryHub?.version ?? ($id('mh_topbar_btn') ? 'button only' : 'not found')} · ${memFromEvent ? 'events' : 'button'} · busy ${memBusy} · ${mem?.kind ?? '-'} ${mem?.done ?? ''}/${mem?.total ?? ''} · pill ${!!pill && !pill.querySelector('.ctb-pill-mem')?.hidden} · bar ${!!btn.mem && !btn.mem.hidden} ${rectOf(btn.mem)}`);
    add('built', `${built} · parent ${elName(shell?.parentElement)} · mode ${settings().mode} · island open ${islandOpen} · hidden ${autoHidden}`);
    add('shell rect', rectOf(shell));
    if (shell) {
        const surface = getComputedStyle(settings().mode === 'legacy' ? bar : shell);
        add('surface', `background ${surface.backgroundColor} · blur ${surface.backdropFilter || surface.webkitBackdropFilter || 'unsupported'} · reduce transparency ${reduceTransparency.matches}`);
    }
    add('top bar rect', `#top-bar ${rectOf($id('top-bar'))} · #top-settings-holder ${rectOf($id('top-settings-holder'))}`);
    add('sheld rect', rectOf($id('sheld')));
    const cs = getComputedStyle(document.documentElement);
    add('vars', ['--ctb-top', '--ctb-h', '--ctb-offset', '--ctb-sheld-width', '--ctb-r-island'].map(v => `${v}=${cs.getPropertyValue(v).trim()}`).join(' '));
    const c = ctx();
    add('chat', `id ${currentChatId() ?? '-'} · characterId ${typeof c.characterId}:${c.characterId} · groupId ${c.groupId ?? '-'} · hasChat ${hasChat()} · generating ${generating}`);
    add('chat list', `${chatsCache.length} for ${chatsOwner || '-'} (now ${ownerKey()}) · loading ${!!chatsLoading} · error ${chatsError || '-'} · dropdown ${chatSelect ? `${chatSelect.options.length} options, value "${chatSelect.value}", disabled ${chatSelect.disabled}` : '-'}`);
    add('imports', `script.js ${Object.keys(ST).length ? 'ok' : 'failed'} · group-chats.js ${Object.keys(GROUPS).length ? 'ok' : 'failed'}`);
    add('ST buttons', ['option_select_chat', 'option_start_new_chat', 'option_close_chat', 'mes_stop', 'connection_profiles'].map(id => `${id}:${$id(id) ? 'ok' : 'missing'}`).join(' '));
    const kids = el => [...(el?.children ?? [])].slice(0, 12).map(k => `${elName(k)} ${rectOf(k)}`).join(' | ') + ((el?.children.length ?? 0) > 12 ? ` | …${el.children.length - 12} more` : '');
    add('form_sheld', kids($id('form_sheld')) || '-');
    add('send form', kids($id('send_form')) || '-');
    add('qr bars', `${document.querySelectorAll('#qr--bar').length} in page · ${$id('send_form')?.querySelectorAll('#qr--bar').length ?? 0} in send form`);
    add('mirrored', [...mirrors].map(([o, m]) => `${elName(o)} (${m.sel}) ${o.children.length} children`).join(' | ') || '-');
    add('moved into panel', countNames([...moved.keys()]) || '-');
    add('loop selectors', [...loopSels].join(', ') || '-');
    add('quick reply buttons', qrCount());
    add('docked by others', [...(bar?.children ?? [])].filter(el => !Object.values(btn).includes(el) && el !== chatSelect).map(elName).join(' | ') || '-');
    const br = fixedBreakers(shell, getComputedStyle, { includeHidden: false });
    add('fixed breakers', br.length ? br.join(' | ') : 'none');
    // open the Quick Reply panel briefly and measure what was moved into it
    if (built && !btn.qr.hidden) {
        showPanel('qr');
        await new Promise(r => setTimeout(r, 400));
        add('qr panel', `${rectOf(qrPanel)} scrollH ${qrPanel.scrollHeight} · body ${rectOf(qrBody)} · ${qrBody.children.length} blocks: ${countNames([...qrBody.children])}`);
        // a few blocks only: a report too long to paste helps nobody
        for (const el of [...qrBody.children].slice(0, 4)) {
            const st = getComputedStyle(el);
            add(`  block ${elName(el)}`, `${rectOf(el)} display:${st.display} position:${st.position} height:${st.height} opacity:${st.opacity} visibility:${st.visibility} overflow:${st.overflow}`);
            for (const ch of [...el.children].slice(0, 3)) {
                const cs2 = getComputedStyle(ch);
                add(`    child ${elName(ch)}`, `${rectOf(ch)} display:${cs2.display} position:${cs2.position} opacity:${cs2.opacity} visibility:${cs2.visibility}`);
            }
            add('    html', el.outerHTML.replace(/\s+/g, ' ').slice(0, 300));
        }
        // the buttons themselves: a theme can hide or recolor them without touching the blocks
        const buttons = [...qrBody.querySelectorAll('.qr--button, button, .menu_button, [role="button"]')]
            .filter(b => !b.matches('#qr--popoutTrigger, [data-ctb-id="qr--popoutTrigger"]')).slice(0, 3);
        for (const b of buttons) {
            const bs = getComputedStyle(b);
            const r = b.getBoundingClientRect();
            const atCenter = r.width && r.height ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
            const faded = [];
            for (let n = b; n && n !== qrPanel; n = n.parentElement) {
                const ns = getComputedStyle(n);
                if (ns.opacity !== '1' || ns.visibility !== 'visible' || ns.display === 'none' || ns.filter !== 'none' || (ns.clipPath && ns.clipPath !== 'none')) {
                    faded.push(`${elName(n)}{op ${ns.opacity} vis ${ns.visibility} disp ${ns.display} filter ${ns.filter} clip ${ns.clipPath}}`);
                }
            }
            add(`  button "${(b.textContent || '').trim().slice(0, 20)}"`, `${rectOf(b)} display:${bs.display} opacity:${bs.opacity} visibility:${bs.visibility} color:${bs.color} bg:${bs.backgroundColor} bgimg:${bs.backgroundImage.slice(0, 60)} font:${bs.fontSize} · at center ${atCenter ? (b.contains(atCenter) ? 'itself' : elName(atCenter)) : '-'} · faded by ${faded.join(' ') || '-'}`);
        }
        closePanels();
    }
    // open the search panel briefly and measure it
    if (built && hasChat()) {
        showPanel('search');
        await new Promise(r => setTimeout(r, 400));
        const p = getComputedStyle(searchPanel);
        add('search panel', `${rectOf(searchPanel)} display:${p.display} z:${p.zIndex} · at center ${elName(document.elementFromPoint(searchPanel.getBoundingClientRect().left + 20, searchPanel.getBoundingClientRect().top + 20))}`);
        closePanels();
    }
    add('log', '');
    lines.push(...diagLog.map(x => '  ' + x));
    return lines.join('\n');
}

async function reloadWithFreshFiles() {
    try {
        // cache: 'reload' fetches from the server and overwrites the browser's cached copy,
        // so the page reload below picks up the new files.
        await Promise.all(FILES.map(f => fetch(new URL(f, BASE_URL), { cache: 'reload' }).catch(() => null)));
    } finally {
        location.reload();
    }
}

async function checkVersion() {
    const remote = await remoteVersion();
    if (!remote || remote === VERSION) return;
    globalThis.toastr?.info(`ติดตั้ง v${esc(remote)} ไว้แล้ว แต่หน้านี้ยังรัน v${VERSION} อยู่<br>แตะที่นี่เพื่อโหลดเวอร์ชันใหม่`, 'Chat Top Bar', {
        timeOut: 0, extendedTimeOut: 0, closeButton: true, escapeHtml: false,
        onclick: () => reloadWithFreshFiles(),
    });
}

function registerCommands() {
    const { SlashCommandParser, SlashCommand } = ctx();
    if (!SlashCommandParser?.addCommandObject || !SlashCommand?.fromProps) return;
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'ctb-debug',
        callback: async () => diagnose(),
        helpString: 'รายงานสถานะของ Chat Top Bar (ใช้ตอนแถบไม่ขึ้นหรือตำแหน่งเพี้ยน)',
    }));
}

// ---------------------------------------------------------------- init

function watch() {
    const c = ctx();
    const E = c.eventTypes ?? c.event_types ?? {};
    const on = (name, fn) => { if (E[name]) c.eventSource.on(E[name], fn); };
    const quiet = () => { ignoreScrollUntil = Date.now() + 1000; };

    on('CHAT_CHANGED', () => {
        quiet();
        setAutoHidden(false);
        checkConflict();
        closePanels();
        if (settings().mode === 'island') setIslandOpen(false);
        refreshAll();
        bindChatScroll();
        setTimeout(() => { syncButtons(); refreshChats(); }, 400);
    });
    for (const n of ['CHAT_CREATED', 'CHAT_DELETED', 'GROUP_CHAT_CREATED', 'GROUP_CHAT_DELETED', 'CHARACTER_RENAMED', 'CHAT_RENAMED', 'CHARACTER_DELETED']) {
        on(n, () => setTimeout(() => { syncButtons(); refreshChats(); }, 100));
    }
    for (const n of ['MESSAGE_SENT', 'MESSAGE_RECEIVED', 'MESSAGE_SWIPED', 'MORE_MESSAGES_LOADED']) on(n, quiet);
    for (const n of ['CONNECTION_PROFILE_LOADED', 'SETTINGS_UPDATED', 'MAIN_API_CHANGED', 'CHATCOMPLETION_MODEL_CHANGED']) on(n, () => setTimeout(syncConnection, 50));
    for (const n of ['OAI_PRESET_CHANGED_AFTER', 'PRESET_RENAMED', 'PRESET_DELETED']) on(n, () => setTimeout(syncPresetDropdown, 50));
    on('APP_READY', () => { checkConflict(); refreshAll(); bindChatScroll(); renameChatHistory(); });

    const mainApiEl = $id('main_api');
    if (mainApiEl) mainApiEl.addEventListener('change', () => setTimeout(syncPresetDropdown, 50));
    document.addEventListener('pf:lock-changed', () => syncPresetLockUi());

    // Generation state: SillyTavern shows #mes_stop while a reply is being written.
    const stop = $id('mes_stop');
    if (stop) {
        new MutationObserver(() => {
            const g = readGenerating();
            if (g === generating) return;
            generating = g;
            if (g) setAutoHidden(false);
            syncStopButton();
        }).observe(stop, { attributes: true, attributeFilter: ['style', 'class'] });
    }

    // Quick Reply rebuilds its bar inside the send form whenever its settings change.
    const form = $id('form_sheld') ?? $id('send_form');
    if (form) new MutationObserver(() => { if (qrSelectors().length && built) absorbSoon(); }).observe(form, { childList: true, subtree: true });
    setInterval(() => { if (built && (qrSelectors().length || mirrors.size || moved.size)) absorb(); }, 3000);

    // Chat Manager: when it closes, chats may have been renamed or deleted.
    const pop = $id('shadow_select_chat_popup');
    if (pop) {
        let wasOpen = false;
        new MutationObserver(() => {
            const open = getComputedStyle(pop).display !== 'none';
            if (wasOpen && !open) refreshChats();
            if (open) renameChatHistory();
            wasOpen = open;
        }).observe(pop, { attributes: true, attributeFilter: ['style', 'class'] });
    }

    const src = $id('connection_profiles');
    if (src) {
        src.addEventListener('change', () => setTimeout(syncConnection, 0));
        new MutationObserver(() => syncConnection()).observe(src, { childList: true, subtree: true, characterData: true });
    }

    document.addEventListener('click', onPickClick, true);
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', () => { applyLook(); measure(); });
    matchMedia(NARROW).addEventListener?.('change', applyLook);
    reduceTransparency.addEventListener?.('change', syncPreview);
    const ro = new ResizeObserver(() => measure());
    for (const id of ['top-bar', 'top-settings-holder', 'sheld']) { const el = $id(id); if (el) ro.observe(el); }
    document.addEventListener('ctb:ready', () => { if (shell) ro.observe(shell); });
    if (shell) ro.observe(shell);

    // The old bar may load after us: keep looking for a minute.
    const obs = new MutationObserver(() => { if (!conflict && originalTopBarPresent()) checkConflict(); });
    obs.observe(document.body, { childList: true });
    setTimeout(() => obs.disconnect(), 60000);
}

/** #qr--bar picked by hand while "move Quick Reply" is on is a duplicate, and would keep the bar
 *  in the panel after that option is turned off. */
function tidySettings() {
    const s = settings();
    const list = String(s.qrExtra || '').split(',').map(x => x.trim()).filter(Boolean);
    const kept = [...new Set(list)].filter(x => !(s.qrMove && x === '#qr--bar'));
    if (kept.join(', ') !== list.join(', ')) { s.qrExtra = kept.join(', '); save(); diag('tidied qrExtra'); }
}

let absorbTimer = 0;
function absorbSoon() {
    clearTimeout(absorbTimer);
    absorbTimer = setTimeout(absorb, 50);
}

async function init() {
    if (globalThis.ChatTopBar) return; // loaded twice
    globalThis.ChatTopBar = { version: VERSION, diagnose };
    try { installThemePalette({ prefix: 'ctb' }); } catch (err) { console.warn(LOG, 'theme palette', err); }
    settings();
    tidySettings();
    applyMotion();
    await loadModules();
    renderSettings();
    watch();
    watchMemoryHub();
    registerCommands();
    checkConflict();
    bindChatScroll();
    renameChatHistory();
    setTimeout(checkConflict, 3000); // extensions loaded after us
    checkVersion();
}

jQuery(() => { init().catch(err => { console.error(LOG, err); diag(`ERROR init: ${err?.stack || err}`); toast.err(`เริ่มทำงานไม่สำเร็จ: ${esc(err?.message || err)}`); }); });
