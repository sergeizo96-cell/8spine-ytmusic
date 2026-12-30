const fs=require('fs');const crypto=require('crypto');
const m=new Function(fs.readFileSync('src/ytmusic-account.js','utf8'))();
const ctx={settings:{cookie:{value:process.env.YTM_COOKIE||''}}};
(async()=>{
 // sha1 check
 const s=new Function(fs.readFileSync('src/ytmusic-account.js','utf8').replace(/return \{\n    id:[\s\S]*$/,'return sha1;'))();
 console.log('sha1 ok:', s('abc ü test')===crypto.createHash('sha1').update('abc ü test').digest('hex'));
 const r=await m.searchTracks(process.argv[2]||'daft punk one more time',5,ctx);
 console.log(r.tracks);
 const st=await m.getTrackStreamUrl(r.tracks[0].id,'HIGH',ctx);
 console.log(st.track, st.streamUrl.slice(0,80));
 const h=await fetch(st.streamUrl,{headers:{...st.headers,Range:'bytes=0-1023'}});
 console.log('audio fetch', h.status, h.headers.get('content-type'));
})().catch(e=>{console.error(e);process.exit(1)});
