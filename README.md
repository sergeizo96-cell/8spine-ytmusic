# YouTube Music (My Account) — 8SPINE module

Source: `src/ytmusic-account.js` · Installable file: `dist/ytmusic-account.8spine` (rebuild with `node scripts/build.js`).

## Setup
1. Sign in at https://music.youtube.com in a desktop browser.
2. DevTools > Network, click any `music.youtube.com` request, copy the full `Cookie` request header.
3. In 8SPINE, import the module, open its settings, paste the cookie.

The cookie is your Google login. Keep it private. Signing out of the browser session invalidates it.

## Search commands
- any text: song search
- `liked`, `history`, `library`: your account
- `playlists`: lists your playlists with their IDs
- `playlist:<id or URL>`: tracks in a playlist

Test locally: `YTM_COOKIE='...' node test.js liked`

## Full library in 8SPINE (Subsonic bridge)

`server/server.js` exposes your YouTube Music account as a Subsonic server, so 8SPINE can
browse and manage it: playlists, liked songs (as favourites), search and playback. Liking,
creating, renaming, editing and deleting playlists in 8SPINE writes back to YouTube Music.

- Config: `~/.config/ytmusic-subsonic/config.json` (port, username, password, cookie file,
  `cookieFromBrowser` to keep the cookie fresh from a signed-in browser)
- Service: `systemctl --user status ytmusic-subsonic`
- Audio is downloaded with yt-dlp into `~/.cache/ytmusic-subsonic` (2 GB cap) and served from there.
