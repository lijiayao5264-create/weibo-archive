'use strict';
const validUID = s=>typeof s==='string' && /^[1-9]\d{4,19}$/.test(s);
function profileURL(uid){
  if(!validUID(uid))throw Error('需要数字 UID');
  return 'https://weibo.com/u/'+uid;
}
function parseAccounts(text) {
  const ids=[], errors=[];
  const tokens=text.trim().split(/[\s,，、；;]+/u).filter(Boolean);
  for(let t of tokens){
    let uid=t;
    if(!validUID(uid)){
      try{
        const u=new URL(/^https?:\/\//i.test(t)?t:'https://'+t);
        const path=u.pathname.match(/^\/(?:(?:u|profile|user)\/)?([1-9]\d{4,19})\/?$/);
        if(!/^(?:www\.|m\.)?weibo\.(?:com|cn)$/.test(u.hostname)||u.username||u.password||u.port||!path)throw Error();
        uid=path[1];
      }catch{errors.push(t.slice(0,60));continue}
    }
    if(!ids.includes(uid))ids.push(uid);
  }
  return {ids,errors,duplicates:tokens.length-errors.length-ids.length};
}
const CDN = ['sinaimg.cn','sinaimg.com','weibocdn.com','weibocdn.cn','weibo.cn'];
function initial(uid) {
  if(!validUID(uid))throw Error('账号 UID 不合法。');
  return {schema:'Weibo-2',uid,name:'UID '+uid,reported:0,posts:[],run:null};
}
const validId = id => /^[0-9a-zA-Z]{4,24}$/.test(String(id||''));
const uniq = arr => Array.from(new Set(arr.filter(Boolean)));
const pause = ms => new Promise(r=>setTimeout(r,ms));
function plain(s) {
  const d = {lt:'<',gt:'>',amp:'&',quot:'"',apos:"'",nbsp:' ',hellip:'…'};
  return String(s||'').replace(/<img\b[^>]*?\balt=["']([^"']*)["'][^>]*>/gi,'$1')
    .replace(/<br\s*\/?>|<\/p>/gi,'\n').replace(/<\/?[a-z][^>]*>/gi,'')
    .replace(/&(#x[\da-f]+|#\d+|\w+);/ig,(x,k)=>{
      if (Object.hasOwn(d,k)) return d[k];
      if(k[0]!=='#') return x;
      const n=Number(k.slice(1).replace(/^x/i,'0x'));
      return Number.isInteger(n)&&n>=0&&n<=0x10ffff?String.fromCodePoint(n):x;
    }).trim();
}
function bidFor(id) {
  if(!/^\d{4,24}$/.test(String(id))) return '';
  const table='0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let v=String(id), out='';
  while(v) {
    let a=Number(v.slice(-7)), b='';
    v=v.slice(0,-7);
    do {b=table[a%62]+b; a=Math.floor(a/62)} while(a);
    out=(v?b.padStart(4,'0'):b)+out;
  }
  return out;
}
function dateCN(raw) {
  if(!raw) return '';
  if(/^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(raw)) return raw;
  const time = Date.parse(raw);
  return isFinite(time)?new Date(time+28800000).toISOString().slice(0,19).replace('T',' '):'';
}
function mediaURL(s) {
  try {
    if(typeof s!=='string'||!s.trim()) return '';
    const u=new URL(s.trim().replace(/^\/\//,'https://').replace(/^http:/,'https:').replaceAll('&amp;','&'));
    if(u.protocol!=='https:'||u.port||u.username||u.password||
      !CDN.some(host=>u.hostname===host || u.hostname.endsWith('.'+host)))return '';
    u.hash='';return u.href;
  }catch{return ''}
}
function getMedia(w) {
  const out=[], ids=Array.isArray(w.pic_ids)?w.pic_ids:[], info=w.pic_infos||{};
  const add=(kind,raw,key)=>{
    const urls=uniq(raw.map(x=>mediaURL(typeof x==='object'?x?.url||x?.src:x)))
      .filter(url=>!/\.(m3u8|mpd)(\?|$)/i.test(url));
    const identity=String(key||'').replace(/[^\w-]/g,'').slice(0,100) ||
      (urls[0]?new URL(urls[0]).pathname.split('/').pop().replace(/\.\w+$/,''):'')||'item'+out.length;
    let current=out.find(x=>x.kind===kind && (x.key===identity||x.urls.some(u=>urls.includes(u))));
    if(current) {current.urls=uniq([...current.urls,...urls]);return;}
    current={kind,key:identity,urls};
    out.push(current);
  };
  function image(p={},key) {
    p=p||{};
    const pick = v => typeof v==='string'?v:v?.url;
    const low = [p.large,p.bmiddle,p.url,p.thumbnail,p.mw2000,p.mw1024,p.middle,p.pic_big,p.pic_small].map(pick);
    const first = low.find(Boolean);
    const large = first?.replace(/\/(?:orj\d+|thumb\d+|thumbnail|mw\d+|bmiddle|small|square)\//i,'/large/');
    const pid = p.pid||p.pic_id||key;
    const fallback=pid && /^[a-z0-9]{18,50}$/i.test(pid)?'https://wx1.sinaimg.cn/large/'+pid+(/gif/i.test(p.type)?'.gif':'.jpg'):'';
    add('image',[p.largest,p.original,p.original_pic,p.large,large,fallback,...low],pid);
    if (p.video || p.video_src || p.live_photo_url || p.type==='livephoto')
      add('video',[p.video,p.video_src,p.live_photo_url,p.video?.stream_url], 'live-'+pid);
  }
  function video(p={},key) {
    const m=p.media_info || p.video_info || p;
    const playback=Array.isArray(m.playback_list)?m.playback_list:[];
    const versions=playback.map(v=>v.play_info||v).sort((a,b)=>
      (Number(b.width||0)*Number(b.height||0)-Number(a.width||0)*Number(a.height||0)) ||
      Number(b.bitrate||0)-Number(a.bitrate||0));
    const fromMap = o => Object.keys(o||{}).filter(k=>/(mp4|stream|video|hd_?url)/i.test(k))
      .sort((a,b)=>Number(b.match(/\d{3,4}/)?.[0]||0)-Number(a.match(/\d{3,4}/)?.[0]||0))
      .map(k=>o[k]);
    const urls=[...versions.map(v=>v.url),m.mp4_2160p_mp4,m.mp4_1080p_mp4,m.mp4_720p_mp4,
      m.mp4_hd_url,m.stream_url_hd,m.hd_url,...fromMap(p.urls),...fromMap(m),m.stream_url,m.mp4_sd_url,
      m.video_url,m.play_url,m.url,p.video_src,p.stream_url].filter(u=>typeof u==='string'&&!/\.(jpe?g|png|gif|webp)(\?|$)/i.test(u));
    add('video',urls,p.object_id||m.object_id||p.oid||key);
  }
  for (const item of w.mix_media_info?.items||[]) {
    const data=item.data||item, type=String(item.type||data.type||'');
    if(/video/i.test(type)||data.media_info) video(data,item.id);
    else if(/pic|image|gif|live/i.test(type)||data.large||data.largest) image(data,item.id);
  }
  for (const id of uniq([...ids,...Object.keys(info)])) image(info[id],id);
  if (!out.some(x=>x.kind==='image')) {
    for(const p of w.pics||w.pic_urls||[]) image(typeof p==='string'?{url:p}:p,p.pid);
    if(!out.some(x=>x.kind==='image') && w.original_pic) image({original_pic:w.original_pic});
  }
  const page=w.page_info;
  if(page && (/video/i.test(page.type||page.object_type||'')||page.media_info?.playback_list||
      page.media_info?.stream_url||page.media_info?.mp4_hd_url||page.urls?.mp4_hd_url)) {
    if(!out.some(x=>x.kind==='video'&&!x.key.startsWith('live-'))) video(page);
  } else if(w.video_info&&!out.some(x=>x.kind==='video')) video(w.video_info);
  return out;
}
function normalize(w, target, nested=false) {
  const id=String(w.idstr||w.mid||w.id||'');
  const bid=String(w.mblogid||w.bid||bidFor(id));
  const uid=String(w.user?.idstr||w.user?.id||w.user?.uid||w.uid||'');
  if (!nested && (!validUID(target)||uid!==target||!validId(bid))) return null;
  const text=w.longTextContent||w.long_text?.longTextContent||w.text_raw||plain(w.text);
  const long=Boolean(Number(w.isLongText||w.is_long_text||0)||w.isLongText==='true') && !(w.longTextContent||w.long_text?.longTextContent);
  const post={id,bid,uid,name:w.user?.screen_name||'',date:dateCN(w.created_at),
    originalTime:String(w.created_at||''), text:String(text||''),long,
    source:plain(w.source),pinned:!!Number(w.isTop||w.is_top||0),
    link:validId(bid)&&/^\d+$/.test(uid)?'https://weibo.com/'+uid+'/'+bid:'',
    reposts:w.reposts_count??'',comments:w.comments_count??'',likes:w.attitudes_count??'',
    media:getMedia(w), picCount: Number(w.pic_num||w.pic_ids?.length||0),
    unavailable:!!Number(w.deleted||0) || (!!nested&&!uid),links:[]};
  for (const item of w.url_struct||[]) {
    const url=item.long_url||item.ori_url||item.short_url;
    if(typeof url==='string'&&/^https?:\/\//i.test(url))post.links.push({url,title:String(item.url_title||url)});
  }
  if(!nested&&w.retweeted_status) post.quote=normalize(w.retweeted_status,target,true);
  return post;
}
function joinPost(old, post) {
  if(!old) return post;
  if(old.long===false && post.long && old.text && (old.text.startsWith(post.text.replace(/[\s.…\u200b]+$/,'').slice(0,90)))) {
    post.text=old.text;post.long=false;
  }
  if (post.unavailable && !old.unavailable) return {...old,unavailable:true};
  if (old.history) post.history=old.history;
  if (!old.long && old.text && old.text!==post.text && !post.long) {
    post.history=[...(post.history||[]),{before:new Date().toISOString(),text:old.text}];
  }
  post.pinned=old.pinned||post.pinned;
  for (const media of post.media) {
    const before=old.media?.find(m=>m.kind===media.kind && m.key===media.key);
    if(before?.file) {media.file=before.file;media.bytes=before.bytes}
    if(!media.urls.length && before?.urls)media.urls=before.urls;
  }
  if(old.quote && post.quote?.unavailable && !post.quote.bid) post.quote={...old.quote,unavailable:true};
  if(post.quote && old.quote && post.quote.bid && post.quote.bid===old.quote.bid) {
    post.quote=joinPost(old.quote,post.quote);
  }
  return post;
}
const parts=p=>p.quote?[p,p.quote]:[p];
const assets=p=>parts(p).flatMap(q=>q.media);
const missingPics=p=>Math.max(0,p.picCount-p.media.filter(m=>m.kind==='image').length);
const needShow=p=>!p.unavailable && (missingPics(p)>0||p.media.some(m=>!m.urls.length));
function issues(p) {
  let notes=[];
  parts(p).forEach((q,i)=>{
    const label=i?'转发原文 · ':'';
    if(q.unavailable) notes.push(label+'内容不可见');
    if(q.long) notes.push(label+(q.longError||'长文待展开'));
    if(missingPics(q)) notes.push(label+'缺少 '+missingPics(q)+' 张图片信息');
    if(!q.text&&!q.media.length&&!q.unavailable)notes.push(label+'正文为空，请对照原贴');
    q.media.forEach((m,k)=>{
      if(!m.file) notes.push(label+(m.kind==='image'?'图片':'视频')+(k+1)+' '+(m.error||'待下载'));
    });
  });
  return notes;
}
function measure(db) {
  let media=0, saved=0, videos=0, bytes=0, missing=0, incomplete=0;
  for (const p of db.posts) {
    if(issues(p).length) incomplete++;
    for(const q of parts(p)) {
      missing+=missingPics(q);
      for(const m of q.media) {
        media++;
        if(m.file) {saved++; bytes+=m.bytes||0;if(m.kind==='video')videos++;}
      }
    }
  }
  return {media:media+missing,saved,videos,bytes,incomplete};
}
function cleanCSV(v) {
  let s=String(v??'').replaceAll('\0','');
  if (/^[\s\u200b\ufeff]*[=+@\-＝＋＠－]/u.test(s)) s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
}
function sorted(db){return [...db.posts].sort((a,b)=>b.date.localeCompare(a.date)||b.bid.localeCompare(a.bid));}
function csv(db) {
  const rows=[['发布时间（北京时间）','作者','正文','原文链接','转发原作者','转发原文','转发原帖链接','转发','评论','点赞','来源','媒体路径','待核对','本轮可见']];
  const seen=new Set(db.run?.seen||[]);
  for (const p of sorted(db)) rows.push([p.date,p.name,p.text,p.link,p.quote?.name,p.quote?.text,p.quote?.link,
    p.reposts,p.comments,p.likes,p.source,assets(p).map(m=>m.file).filter(Boolean).join(' | '),issues(p).join(' / '),seen.has(p.bid)?'是':'未核实']);
  return '\ufeff'+rows.map(r=>r.map(cleanCSV).join(',')).join('\r\n')+'\r\n';
}
