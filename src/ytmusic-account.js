// @8spine-export YTMUSIC_ACCOUNT_MODULE_CODE
//
// YouTube Music (My Account) for 8SPINE.
// Browses your own YouTube Music account using the browser cookie you paste
// into the module settings, and resolves playable audio for each track.
//
// Search syntax:
//   any text            search YouTube Music songs (personalised to your account)
//   liked               your Liked Songs
//   history             your listening history
//   library             songs saved in your library
//   playlists           list your playlists (shows their IDs to use below)
//   playlist:<id|url>   tracks in one playlist, e.g. playlist:PLxxxx

const WEB_REMIX = { clientName: 'WEB_REMIX', clientVersion: '1.20241211.01.00', hl: 'en', gl: 'US' };
const ORIGIN = 'https://music.youtube.com';
const SONGS_FILTER = 'EgWKAQIIAWoMEA4QChADEAQQCRAF';

const STREAM_CLIENTS = [
    {
        name: '28',
        ua: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
        client: {
            clientName: 'ANDROID_VR', clientVersion: '1.60.19', deviceMake: 'Oculus', deviceModel: 'Quest 3',
            androidSdkVersion: 32, osName: 'Android', osVersion: '12L', hl: 'en', gl: 'US'
        }
    },
    {
        name: '5',
        ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
        client: {
            clientName: 'IOS', clientVersion: '20.10.4', deviceMake: 'Apple', deviceModel: 'iPhone16,2',
            osName: 'iPhone', osVersion: '18.3.2.22D82', hl: 'en', gl: 'US'
        }
    }
];

// ---------- SHA-1 (no crypto API in the module sandbox) ----------
function sha1(msg) {
    const bytes = [];
    for (let i = 0; i < msg.length; i++) {
        let c = msg.charCodeAt(i);
        if (c < 0x80) bytes.push(c);
        else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 255);
    let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
    const w = new Array(80);
    for (let off = 0; off < bytes.length; off += 64) {
        for (let i = 0; i < 16; i++) {
            w[i] = (bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) | (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3];
        }
        for (let i = 16; i < 80; i++) {
            const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
            w[i] = (x << 1) | (x >>> 31);
        }
        let a = h0, b = h1, c = h2, d = h3, e = h4;
        for (let i = 0; i < 80; i++) {
            let f, k;
            if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
            else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
            else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
            else { f = b ^ c ^ d; k = 0xca62c1d6; }
            const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
            e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
        }
        h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
    }
    return [h0, h1, h2, h3, h4].map(v => ('00000000' + (v >>> 0).toString(16)).slice(-8)).join('');
}

// ---------- settings / auth ----------
function settingValue(context, key) {
    const s = context && context.settings && context.settings[key];
    const v = (s && typeof s === 'object') ? s.value : s;
    return typeof v === 'string' ? v.trim() : '';
}

function cookieValue(cookie, name) {
    const m = cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
    return m ? m[1] : '';
}

function authHeaders(context) {
    const cookie = settingValue(context, 'cookie').replace(/^cookie:\s*/i, '');
    const headers = {
        'Content-Type': 'application/json',
        'Origin': ORIGIN,
        'X-Origin': ORIGIN,
        'Referer': ORIGIN + '/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    };
    if (!cookie) return headers;
    const sapisid = cookieValue(cookie, 'SAPISID') || cookieValue(cookie, '__Secure-3PAPISID');
    headers['Cookie'] = cookie;
    headers['X-Goog-AuthUser'] = settingValue(context, 'authUser') || '0';
    if (sapisid) {
        const ts = Math.floor(Date.now() / 1000);
        headers['Authorization'] = 'SAPISIDHASH ' + ts + '_' + sha1(ts + ' ' + sapisid + ' ' + ORIGIN);
    }
    return headers;
}

function requireAuth(context) {
    if (!settingValue(context, 'cookie')) {
        throw new Error('Paste your YouTube Music cookie in this module\'s settings to use your account.');
    }
}

async function innertube(endpoint, body, context) {
    const res = await fetch(ORIGIN + '/youtubei/v1/' + endpoint + '?prettyPrint=false', {
        method: 'POST',
        headers: authHeaders(context),
        body: JSON.stringify(Object.assign({ context: { client: WEB_REMIX, user: {} } }, body))
    });
    if (res.status === 401 || res.status === 403) {
        throw new Error('YouTube Music rejected the cookie. Copy a fresh one from music.youtube.com.');
    }
    if (!res.ok) throw new Error('YouTube Music request failed: HTTP ' + res.status);
    return res.json();
}

// ---------- response parsing ----------
function collect(node, key, out) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const n of node) collect(n, key, out); return out; }
    for (const k in node) {
        if (k === key) out.push(node[k]);
        else collect(node[k], key, out);
    }
    return out;
}

function runsText(runs) { return (runs || []).map(r => r.text).join(''); }

function parseDuration(text) {
    if (!text || !/^\d+(:\d+){1,2}$/.test(text)) return 0;
    return text.split(':').reduce((acc, p) => acc * 60 + parseInt(p, 10), 0);
}

function bestThumb(r) {
    const t = collect(r.thumbnail, 'thumbnails', [])[0] || [];
    const url = t.length ? t[t.length - 1].url : '';
    return url.replace(/=w\d+-h\d+/, '=w544-h544');
}

function parseItem(r) {
    const videoId = (r.playlistItemData && r.playlistItemData.videoId) || collect(r.overlay, 'videoId', [])[0];
    if (!videoId) return null;
    const cols = (r.flexColumns || []).map(c => (c.musicResponsiveListItemFlexColumnRenderer || {}).text || {});
    const title = runsText(cols[0] && cols[0].runs);
    const meta = [].concat(...cols.slice(1).map(c => c.runs || []));
    const artists = [], album = { name: '', id: '' };
    let duration = 0;
    for (const run of meta) {
        const browseId = run.navigationEndpoint && run.navigationEndpoint.browseEndpoint && run.navigationEndpoint.browseEndpoint.browseId;
        if (browseId && browseId.startsWith('MPRE')) { album.name = run.text; album.id = browseId; }
        else if (browseId && (browseId.startsWith('UC') || browseId.startsWith('FEmusic_library_privately'))) artists.push(run.text);
        else if (parseDuration(run.text)) duration = parseDuration(run.text);
    }
    if (!duration) {
        const fixed = collect(r.fixedColumns, 'runs', [])[0];
        duration = parseDuration(runsText(fixed));
    }
    if (!artists.length) {
        const first = meta.find(x => x.text && x.text.trim() !== '•' && !parseDuration(x.text) && !/^(Song|Video)$/.test(x.text));
        if (first) artists.push(first.text);
    }
    return {
        id: videoId,
        setVideoId: (r.playlistItemData && r.playlistItemData.playlistSetVideoId) || '',
        title: title,
        artist: artists.join(', ') || 'Unknown artist',
        album: album.name,
        albumId: album.id,
        duration: duration,
        albumCover: bestThumb(r)
    };
}

function parseTracks(data) {
    const seen = {};
    return collect(data, 'musicResponsiveListItemRenderer', [])
        .map(parseItem)
        .filter(t => t && !seen[t.id] && (seen[t.id] = true));
}

function continuationToken(data) {
    return collect(data, 'continuationCommand', []).map(c => c.token)[0]
        || collect(data, 'nextContinuationData', []).map(c => c.continuation)[0]
        || '';
}

async function browseTracks(browseId, limit, context) {
    let data = await innertube('browse', { browseId: browseId }, context);
    // Playlists also carry a "Suggestions" shelf; read only the playlist's own shelf.
    const shelf = collect(data, 'musicPlaylistShelfRenderer', [])[0];
    const scope = shelf || data;
    let tracks = parseTracks(scope);
    let token = continuationToken(scope);
    let pages = 0;
    while (token && tracks.length < limit && pages++ < 20) {
        data = await innertube('browse', { continuation: token }, context);
        const more = parseTracks(data);
        if (!more.length) break;
        tracks = tracks.concat(more);
        token = continuationToken(data);
    }
    return tracks.slice(0, limit);
}

function playlistId(input) {
    const m = input.match(/[?&]list=([A-Za-z0-9_-]+)/);
    const id = m ? m[1] : input.trim();
    return id.startsWith('VL') ? id : 'VL' + id;
}

async function listPlaylists(context) {
    const data = await innertube('browse', { browseId: 'FEmusic_liked_playlists' }, context);
    return collect(data, 'musicTwoRowItemRenderer', []).map(r => {
        const id = collect(r.navigationEndpoint, 'browseId', [])[0] || '';
        if (!id.startsWith('VL')) return null;
        return {
            id: 'playlist:' + id.slice(2),
            title: runsText(r.title && r.title.runs),
            artist: 'Playlist · search "playlist:' + id.slice(2) + '"',
            album: '',
            duration: 0,
            albumCover: bestThumb({ thumbnail: r.thumbnailRenderer })
        };
    }).filter(Boolean);
}

// ---------- module methods ----------
async function searchTracks(query, limit, context) {
    limit = limit || 50;
    const q = (query || '').trim();
    const lower = q.toLowerCase();
    let tracks;

    if (lower === 'liked' || lower === 'liked songs') {
        requireAuth(context); tracks = await browseTracks('VLLM', limit, context);
    } else if (lower === 'history') {
        requireAuth(context); tracks = await browseTracks('FEmusic_history', limit, context);
    } else if (lower === 'library') {
        requireAuth(context); tracks = await browseTracks('FEmusic_liked_videos', limit, context);
    } else if (lower === 'playlists') {
        requireAuth(context); tracks = await listPlaylists(context);
    } else if (lower.startsWith('playlist:')) {
        tracks = await browseTracks(playlistId(q.slice(9)), limit, context);
    } else {
        const data = await innertube('search', { query: q, params: SONGS_FILTER }, context);
        tracks = parseTracks(data).slice(0, limit);
    }
    return { tracks: tracks, total: tracks.length };
}

async function getTrackStreamUrl(trackId, quality, context) {
    if (String(trackId).startsWith('playlist:')) {
        throw new Error('That is a playlist. Search "' + trackId + '" to see its songs.');
    }
    let lastError = 'No playable audio found';
    for (const c of STREAM_CLIENTS) {
        try {
            const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': c.ua,
                    'X-YouTube-Client-Name': c.name,
                    'X-YouTube-Client-Version': c.client.clientVersion
                },
                body: JSON.stringify({
                    context: { client: c.client },
                    videoId: trackId,
                    contentCheckOk: true,
                    racyCheckOk: true
                })
            });
            const data = await res.json();
            const status = data.playabilityStatus && data.playabilityStatus.status;
            if (status !== 'OK') { lastError = (data.playabilityStatus && data.playabilityStatus.reason) || status; continue; }
            const audio = ((data.streamingData && data.streamingData.adaptiveFormats) || [])
                .filter(f => f.url && /^audio\//.test(f.mimeType));
            if (!audio.length) continue;
            // AAC (audio/mp4) plays everywhere, including iOS; prefer it, then highest bitrate.
            audio.sort((a, b) => {
                const am = /mp4/.test(a.mimeType) ? 1 : 0, bm = /mp4/.test(b.mimeType) ? 1 : 0;
                if (am !== bm) return bm - am;
                return quality === 'LOW' ? a.bitrate - b.bitrate : b.bitrate - a.bitrate;
            });
            const f = audio[0];
            return {
                streamUrl: f.url,
                headers: { 'User-Agent': c.ua },
                track: {
                    id: trackId,
                    audioQuality: f.bitrate >= 200000 ? 'HIGH' : 'NORMAL',
                    mimeType: f.mimeType.split(';')[0],
                    bitrate: f.bitrate,
                    contentLength: Number(f.contentLength) || 0
                }
            };
        } catch (e) {
            lastError = e.message;
        }
    }
    throw new Error('YouTube Music stream failed: ' + lastError);
}

async function getPlaylist(id, context) {
    const tracks = await browseTracks(playlistId(String(id).replace(/^playlist:/, '')), 500, context);
    return { playlist: { id: id }, tracks: tracks };
}

return {
    id: 'ytmusic-my-account',
    name: 'YouTube Music (My Account)',
    author: 'Sergei Bobrov',
    version: '1.0.0',
    labels: ['YT MUSIC', 'ACCOUNT', 'AAC'],
    description: 'Your YouTube Music library, liked songs, history and playlists. Search "liked", "history", "library", "playlists" or "playlist:<id>".',

    settings: {
        cookie: {
            type: 'text',
            label: 'YouTube Music Cookie',
            description: 'Signed in at music.youtube.com, open DevTools > Network, click any request to music.youtube.com and copy the full Cookie request header.',
            placeholder: 'SAPISID=...; __Secure-3PAPISID=...; ...',
            defaultValue: ''
        },
        authUser: {
            type: 'text',
            label: 'Account Index',
            description: 'Leave 0 unless you use several Google accounts (the number in /u/N/ on youtube.com).',
            placeholder: '0',
            defaultValue: '0'
        }
    },

    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl,
    getPlaylist: getPlaylist,

    // Used by the Subsonic bridge in server/; 8SPINE ignores it.
    _internals: { innertube: innertube, collect: collect, runsText: runsText, parseTracks: parseTracks,
        browseTracks: browseTracks, listPlaylists: listPlaylists, bestThumb: bestThumb }
};
