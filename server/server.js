#!/usr/bin/env node
// YouTube Music <-> Subsonic bridge.
// Lets 8SPINE (or any Subsonic client) browse and manage your YouTube Music
// library: playlists, liked songs, search, streaming. Changes made in the
// client (like/unlike, create/rename/edit/delete playlists) are written back
// to YouTube Music.
//
// Config: ~/.config/ytmusic-subsonic/config.json
//   { "port": 4533, "username": "...", "password": "...",
//     "cookieFile": "~/.local/share/8spine-ytmusic/cookie.txt", "authUser": "0" }

'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const CONFIG_PATH = process.env.YTM_SUBSONIC_CONFIG || path.join(os.homedir(), '.config/ytmusic-subsonic/config.json');
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const expand = p => p.replace(/^~(?=\/)/, os.homedir());
const API_VERSION = '1.16.1';

const mod = new Function(fs.readFileSync(path.join(__dirname, '../src/ytmusic-account.js'), 'utf8'))();
const I = mod._internals;

function ctx() {
    return { settings: { cookie: { value: fs.readFileSync(expand(config.cookieFile), 'utf8').trim() }, authUser: { value: String(config.authUser || '0') } } };
}

// Google rotates YouTube session cookies while the browser is in use, so a
// copied cookie goes stale. With "cookieFromBrowser" set, re-read it from the
// browser on start, every 10 minutes, and whenever YouTube rejects it.
const { execFile: execFileCb } = require('child_process');
let refreshing = null;
function refreshCookie() {
    if (!config.cookieFromBrowser) return Promise.resolve(false);
    if (refreshing) return refreshing;
    const jar = path.join(os.tmpdir(), `ytm-jar-${process.pid}.txt`);
    refreshing = new Promise(resolve => {
        execFileCb(config.ytdlp || 'yt-dlp', ['--cookies-from-browser', config.cookieFromBrowser, '--cookies', jar,
            '--skip-download', '-q', '--no-warnings', 'https://music.youtube.com/watch?v=wU26xVT_vBU'], { timeout: 60e3 }, () => {
            try {
                const pairs = new Map();
                for (const line of fs.readFileSync(jar, 'utf8').split('\n')) {
                    const f = line.split('\t');
                    if (line.startsWith('#') && !line.startsWith('#HttpOnly_')) continue;
                    if (f.length >= 7 && /(^|\.)youtube\.com$/.test(f[0].replace(/^#HttpOnly_/, ''))) pairs.set(f[5], f[6]);
                }
                if (pairs.has('SAPISID') || pairs.has('__Secure-3PAPISID')) {
                    const out = [...pairs].map(([k, v]) => k + '=' + v).join('; ');
                    fs.writeFileSync(expand(config.cookieFile), out, { mode: 0o600 });
                    return resolve(true);
                }
            } catch (e) { /* fall through */ } finally { fs.rmSync(jar, { force: true }); }
            resolve(false);
        });
    }).finally(() => { refreshing = null; });
    return refreshing;
}
refreshCookie();
setInterval(refreshCookie, 10 * 60e3).unref();

async function yt(endpoint, body) {
    try { return await I.innertube(endpoint, body, ctx()); }
    catch (e) {
        if (/rejected the cookie/.test(e.message) && await refreshCookie()) return I.innertube(endpoint, body, ctx());
        throw e;
    }
}

// ---------- small cache ----------
const cache = new Map();
async function cached(key, ttlMs, fn) {
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = await fn();
    cache.set(key, { value, until: Date.now() + ttlMs });
    return value;
}
const invalidate = () => cache.clear();

const songs = new Map();     // videoId -> track (for getSong / cover art)
const covers = new Map();    // coverArt id -> image URL
function remember(tracks) {
    for (const t of tracks) {
        songs.set(t.id, Object.assign(songs.get(t.id) || {}, t));
        if (t.albumCover) covers.set(t.id, t.albumCover);
    }
    return tracks;
}

// ---------- YouTube Music operations ----------
const retry = async fn => { try { return await fn(); } catch (e) { if (/rejected the cookie/.test(e.message) && await refreshCookie()) return fn(); throw e; } };
const liked = () => cached('liked', 60e3, async () => withNext(remember(await retry(() => I.browseTracks('VLLM', 5000, ctx())))));
const likedSet = async () => new Set((await liked()).map(t => t.id));

const playlists = () => cached('playlists', 60e3, async () => {
    const list = await retry(() => I.listPlaylists(ctx()));
    return list.map(p => {
        const id = p.id.replace(/^playlist:/, '');
        if (p.albumCover) covers.set('pl-' + id, p.albumCover);
        return { id, name: p.title };
    });
});

function withNext(tracks) {
    tracks.forEach((t, i) => { const s = songs.get(t.id); if (s) s.next = tracks.slice(i + 1, i + 3).map(x => x.id); });
    return tracks;
}
const playlistTracks = id => cached('pl:' + id, 60e3, async () => withNext(remember(await retry(() => I.browseTracks('VL' + id, 5000, ctx())))));

async function search(query, count) {
    const r = await retry(() => mod.searchTracks(query, count, ctx()));
    return remember(r.tracks);
}

async function setLike(videoId, like) {
    await yt(like ? 'like/like' : 'like/removelike', { target: { videoId } });
    invalidate();
}

async function createPlaylist(name, videoIds) {
    const r = await yt('playlist/create', { title: name, description: '', privacyStatus: 'PRIVATE', videoIds: videoIds || [] });
    invalidate();
    return r.playlistId;
}

async function editPlaylist(id, { name, add = [], removeIndexes = [] }) {
    const actions = [];
    if (name) actions.push({ action: 'ACTION_SET_PLAYLIST_NAME', playlistName: name });
    for (const v of add) actions.push({ action: 'ACTION_ADD_VIDEO', addedVideoId: v, dedupeOption: 'DEDUPE_OPTION_SKIP' });
    if (removeIndexes.length) {
        const tracks = await playlistTracks(id);
        for (const i of removeIndexes) {
            const t = tracks[i];
            if (t && t.setVideoId) actions.push({ action: 'ACTION_REMOVE_VIDEO', setVideoId: t.setVideoId, removedVideoId: t.id });
        }
    }
    if (actions.length) await yt('browse/edit_playlist', { playlistId: id, actions });
    invalidate();
}

async function deletePlaylist(id) {
    await yt('playlist/delete', { playlistId: id });
    invalidate();
}

// ---------- Subsonic shapes ----------
function song(t, starredSet) {
    const s = {
        id: t.id, parent: t.albumId || 'yt', isDir: false, title: t.title, album: t.album || '',
        artist: t.artist, duration: t.duration || 0, coverArt: t.id, type: 'music', mediaType: 'song',
        contentType: 'audio/mp4', suffix: 'm4a', bitRate: 128, isVideo: false,
        path: (t.artist + '/' + t.title + '.m4a').replace(/[\\:*?"<>|]/g, '_')
    };
    if (t.albumId) s.albumId = t.albumId;
    if (starredSet && starredSet.has(t.id)) s.starred = new Date(0).toISOString();
    return s;
}

function playlistInfo(p, tracks) {
    const o = { id: p.id, name: p.name, owner: config.username, public: false, coverArt: 'pl-' + p.id,
        created: new Date(0).toISOString(), changed: new Date().toISOString() };
    if (tracks) { o.songCount = tracks.length; o.duration = tracks.reduce((a, t) => a + (t.duration || 0), 0); }
    else o.songCount = 0;
    return o;
}

// ---------- output (JSON or XML) ----------
function xmlEscape(v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function toXml(name, obj) {
    if (Array.isArray(obj)) return obj.map(o => toXml(name, o)).join('');
    if (obj === null || typeof obj !== 'object') return `<${name}>${xmlEscape(obj)}</${name}>`;
    let attrs = '', kids = '';
    for (const [k, v] of Object.entries(obj)) {
        if (v === undefined) continue;
        if (v !== null && typeof v === 'object') kids += toXml(k, v);
        else attrs += ` ${k}="${xmlEscape(v)}"`;
    }
    return kids ? `<${name}${attrs}>${kids}</${name}>` : `<${name}${attrs}/>`;
}

function reply(res, q, body, failed) {
    const base = { status: failed ? 'failed' : 'ok', version: API_VERSION, type: 'ytmusic-subsonic', serverVersion: '1.0.0', openSubsonic: true };
    const payload = Object.assign(base, body || {});
    if (q.f === 'json' || q.f === 'jsonp') {
        const json = JSON.stringify({ 'subsonic-response': payload });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(q.f === 'jsonp' && q.callback ? `${q.callback}(${json})` : json);
    }
    res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
    const inner = toXml('subsonic-response', Object.assign({ xmlns: 'http://subsonic.org/restapi' }, payload));
    res.end('<?xml version="1.0" encoding="UTF-8"?>' + inner);
}
const fail = (res, q, code, message) => reply(res, q, { error: { code, message } }, true);

// ---------- auth ----------
function authorised(q) {
    if (q.u !== config.username) return false;
    if (q.t && q.s) return crypto.createHash('md5').update(config.password + q.s).digest('hex') === String(q.t).toLowerCase();
    if (q.p) {
        const p = q.p.startsWith('enc:') ? Buffer.from(q.p.slice(4), 'hex').toString('utf8') : q.p;
        return p === config.password;
    }
    return false;
}

// ---------- streaming / images ----------
async function proxy(req, res, url, extraHeaders) {
    const headers = Object.assign({}, extraHeaders || {});
    if (req.headers.range) headers.Range = req.headers.range;
    const up = await fetch(url, { headers });
    const out = {};
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
        const v = up.headers.get(h); if (v) out[h] = v;
    }
    if (!out['accept-ranges'] && up.status !== 206) out['accept-ranges'] = 'bytes';
    res.writeHead(up.status, out);
    if (req.method === 'HEAD' || !up.body) return res.end();
    const reader = up.body.getReader();
    req.on('close', () => reader.cancel().catch(() => {}));
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.write(value)) await new Promise(r => res.once('drain', r));
    }
    res.end();
}

// YouTube only serves audio to the process that solved its playback checks,
// so yt-dlp downloads each song into a local cache and we serve it from disk
// (with byte ranges, so seeking works).
const { execFile } = require('child_process');
const CACHE_DIR = expand(config.cacheDir || '~/.cache/ytmusic-subsonic');
const CACHE_LIMIT = (config.cacheLimitMB || 2048) * 1024 * 1024;
fs.mkdirSync(CACHE_DIR, { recursive: true });
const pending = new Map();

function pruneCache() {
    const files = fs.readdirSync(CACHE_DIR).filter(f => /\.(m4a|webm|opus|mp3)$/.test(f))
        .map(f => { const st = fs.statSync(path.join(CACHE_DIR, f)); return { f, size: st.size, t: st.atimeMs }; })
        .sort((x, y) => y.t - x.t);
    let total = 0;
    for (const x of files) { total += x.size; if (total > CACHE_LIMIT) fs.rmSync(path.join(CACHE_DIR, x.f), { force: true }); }
}

function cachedFile(id) {
    for (const ext of ['m4a', 'webm', 'opus', 'mp3']) {
        const f = path.join(CACHE_DIR, id + '.' + ext);
        if (fs.existsSync(f)) return f;
    }
    return null;
}

function download(id) {
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return Promise.reject(new Error('Bad song id'));
    const have = cachedFile(id);
    if (have) return Promise.resolve(have);
    if (pending.has(id)) return pending.get(id);
    const p = new Promise((resolve, reject) => {
        execFile(config.ytdlp || 'yt-dlp', ['-q', '--no-warnings', '--no-playlist', '--no-mtime',
            '-f', 'bestaudio[ext=m4a]/bestaudio', '-o', path.join(CACHE_DIR, '%(id)s.%(ext)s'),
            'https://music.youtube.com/watch?v=' + id], { timeout: 180e3 },
            (err, out, errOut) => {
                const f = cachedFile(id);
                if (f) { pruneCache(); return resolve(f); }
                reject(new Error(((errOut || '') + (err ? err.message : '')).trim().split('\n').pop() || 'Download failed'));
            });
    }).finally(() => pending.delete(id));
    pending.set(id, p);
    return p;
}

async function serveFile(req, res, file) {
    const size = fs.statSync(file).size;
    const type = file.endsWith('.m4a') ? 'audio/mp4' : file.endsWith('.mp3') ? 'audio/mpeg' : 'audio/webm';
    let start = 0, end = size - 1, partial = false;
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m) {
        partial = true;
        if (m[1] === '' && m[2]) start = Math.max(0, size - Number(m[2]));
        else { start = Number(m[1] || 0); if (m[2]) end = Math.min(Number(m[2]), size - 1); }
        if (start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    }
    const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 };
    if (partial) head['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(partial ? 206 : 200, head);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
}

// Fetch the next songs of a playlist in the background so skipping is instant.
function prefetch(ids) { for (const id of ids.slice(0, 2)) download(id).catch(() => {}); }

// ---------- endpoints ----------
const list = v => v === undefined ? [] : Array.isArray(v) ? v : [v];

const handlers = {
    async ping() { return {}; },
    async getLicense() { return { license: { valid: true, email: 'local@ytmusic', licenseExpires: '2099-12-31T00:00:00.000Z' } }; },
    async getOpenSubsonicExtensions() { return { openSubsonicExtensions: [] }; },
    async getMusicFolders() { return { musicFolders: { musicFolder: [{ id: 1, name: 'YouTube Music' }] } }; },
    async getUser(q) { return { user: { username: config.username, scrobblingEnabled: true, adminRole: false, settingsRole: false,
        downloadRole: true, uploadRole: false, playlistRole: true, coverArtRole: true, commentRole: false, podcastRole: false,
        streamRole: true, jukeboxRole: false, shareRole: false, folder: [1] } }; },

    async getIndexes() { return { indexes: { lastModified: Date.now(), ignoredArticles: '', index: [] } }; },
    async getArtists() { return { artists: { ignoredArticles: '', index: [] } }; },
    async getGenres() { return { genres: { genre: [] } }; },

    async getPlaylists() {
        const pls = await playlists();
        return { playlists: { playlist: pls.map(p => playlistInfo(p)) } };
    },
    async getPlaylist(q) {
        const pls = await playlists();
        const p = pls.find(x => x.id === q.id) || { id: q.id, name: q.id };
        const tracks = await playlistTracks(q.id);
        const star = await likedSet();
        return { playlist: Object.assign(playlistInfo(p, tracks), { entry: tracks.map(t => song(t, star)) }) };
    },
    async createPlaylist(q) {
        const ids = list(q.songId);
        if (q.playlistId) {
            await editPlaylist(q.playlistId, { add: ids });
            return handlers.getPlaylist({ id: q.playlistId });
        }
        const id = await createPlaylist(q.name || 'New playlist', ids);
        return handlers.getPlaylist({ id });
    },
    async updatePlaylist(q) {
        await editPlaylist(q.playlistId, { name: q.name, add: list(q.songIdToAdd),
            removeIndexes: list(q.songIndexToRemove).map(Number).sort((a, b) => b - a) });
        return {};
    },
    async deletePlaylist(q) { await deletePlaylist(q.id); return {}; },

    async getStarred() { const s = await liked(); const set = new Set(s.map(t => t.id)); return { starred: { song: s.map(t => song(t, set)) } }; },
    async getStarred2() { const s = await liked(); const set = new Set(s.map(t => t.id)); return { starred2: { song: s.map(t => song(t, set)) } }; },
    async star(q) { for (const id of list(q.id)) await setLike(id, true); return {}; },
    async unstar(q) { for (const id of list(q.id)) await setLike(id, false); return {}; },

    async search3(q) {
        const query = String(q.query || '').replace(/^"|"$/g, '').trim();
        const count = Math.min(Number(q.songCount || 20), 50);
        if (!query) return { searchResult3: { song: (await liked()).slice(0, count).map(t => song(t)) } };
        const star = await likedSet();
        return { searchResult3: { artist: [], album: [], song: (await search(query, count)).map(t => song(t, star)) } };
    },
    async search2(q) { const r = await handlers.search3(q); return { searchResult2: r.searchResult3 }; },

    async getSong(q) {
        let t = songs.get(q.id);
        if (!t) t = (await search(q.id, 5)).find(x => x.id === q.id) || { id: q.id, title: q.id, artist: '' };
        return { song: song(t, await likedSet()) };
    },
    async getRandomSongs(q) {
        const s = (await liked()).slice().sort(() => Math.random() - 0.5).slice(0, Number(q.size || 10));
        return { randomSongs: { song: s.map(t => song(t)) } };
    },
    async getAlbumList2() { return { albumList2: { album: [] } }; },
    async getAlbumList() { return { albumList: { album: [] } }; },
    async scrobble() { return {}; },
    async getNowPlaying() { return { nowPlaying: {} }; },
    async getScanStatus() { return { scanStatus: { scanning: false, count: (await liked()).length } }; },
    async startScan() { invalidate(); return { scanStatus: { scanning: false, count: 0 } }; },
};

const binary = {
    async stream(req, res, q) {
        const file = await download(q.id);
        await serveFile(req, res, file);
        const t = songs.get(q.id);
        if (t && t.next) prefetch(t.next);
    },
    async download(req, res, q) { return binary.stream(req, res, q); },
    async getCoverArt(req, res, q) {
        let url = covers.get(q.id);
        if (!url && /^[A-Za-z0-9_-]{11}$/.test(q.id)) url = `https://i.ytimg.com/vi/${q.id}/hqdefault.jpg`;
        if (!url) { res.writeHead(404); return res.end(); }
        if (q.size && /=w\d+-h\d+/.test(url)) url = url.replace(/=w\d+-h\d+/, `=w${q.size}-h${q.size}`);
        return proxy(req, res, url);
    },
};

// ---------- server ----------
function parseQuery(url, body) {
    const q = {};
    const add = params => { for (const [k, v] of params) { if (k in q) q[k] = [].concat(q[k], v); else q[k] = v; } };
    add(url.searchParams);
    if (body) add(new URLSearchParams(body));
    return q;
}

http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let body = '';
    if (req.method === 'POST') { for await (const c of req) body += c; }
    const q = parseQuery(url, body);
    const name = (url.pathname.match(/\/rest\/([A-Za-z0-9]+?)(\.view)?$/) || [])[1];
    try {
        if (!name) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('YouTube Music Subsonic bridge\n'); }
        if (!authorised(q)) return fail(res, q, 40, 'Wrong username or password');
        if (binary[name]) return await binary[name](req, res, q);
        if (!handlers[name]) return fail(res, q, 0, 'Not supported: ' + name);
        reply(res, q, await handlers[name](q));
    } catch (e) {
        console.error(new Date().toISOString(), name, e.message);
        if (res.headersSent) return res.end();
        fail(res, q, 0, e.message);
    }
    if (process.env.YTM_SUBSONIC_LOG) console.log(new Date().toISOString(), req.method, name, q.id || q.query || '');
}).listen(config.port || 4533, config.host || '0.0.0.0', () => {
    console.log(`YouTube Music Subsonic bridge on port ${config.port || 4533}`);
});
