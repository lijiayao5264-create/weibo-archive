'use strict';
const DBFILE = '微博.json';
const safePath=path=>typeof path==='string' && /^media\/(?:\d{4}-\d{2}|undated)\/[A-Za-z0-9_-]+\.(?:jpg|gif|png|webp|avif|mp4|mov|webm)$/.test(path);
async function getText(dir,filename) {
  try{return await (await (await dir.getFileHandle(filename)).getFile()).text()}
  catch(e){if(e.name==='NotFoundError')return null; throw e}
}
async function put(dir,name,text) {
  const stream=await (await dir.getFileHandle(name,{create:true})).createWritable();
  try {await stream.write(text);await stream.close()}
  catch(e){await stream.abort().catch(()=>{});throw e}
}
function accountFolderID(name){return /^微博-([1-9]\d{4,19})$/.exec(name)?.[1]||''}
async function prepare(parent,uid) {
  if(!validUID(uid))throw Error('无效 UID。');
  const chosen=accountFolderID(parent.name);
  if(chosen) {
    if(chosen!==uid)throw Error('这是其他账号的专属目录。请改选上一级文件夹。');
    return parent;
  }
  return parent.getDirectoryHandle('微博-'+uid,{create:true});
}
async function loadDB(dir,uid) {
  if(!validUID(uid)||accountFolderID(dir.name)!==uid)throw Error('存档目录与账号不符，已停止写入。');
  const raw=await getText(dir,DBFILE);
  if(raw===null){
    for await(const name of dir.keys())if(!name.startsWith('.'))throw Error('此目录里已有其他内容，请选空文件夹，避免覆盖。');
    return initial(uid);
  }
  let db;
  try{db=JSON.parse(raw)}catch{throw Error('原有微博.json 无法读取，已停止写入。请保留原目录，改选空文件夹。')}
  if(db?.schema!=='Weibo-2'||db.uid!==uid||!Array.isArray(db.posts)||db.posts.some(p=>p.uid!==uid||!validId(p.bid)||
     parts(p).some(q=>!Array.isArray(q.media)||q.media.some(m=>(m.file&&!safePath(m.file))||!Array.isArray(m.urls)))))
    throw Error('原有目录与此账号或工具版本不匹配。请保留原目录，改选空文件夹。');
  return db;
}
async function checkpoint(dir,db,full) {
  if(!validUID(db.uid)||accountFolderID(dir.name)!==db.uid)throw Error('账号和存档目录不一致。');
  db.updated = new Date().toISOString();
  await put(dir,DBFILE,JSON.stringify(db));
  if(!full) return;
  await put(dir,'打开留档.html',viewer(db));
  await put(dir,'微博.csv',csv(db));
  const s=measure(db), run=db.run, list=sorted(db), count=run.seen.length;
  const diff=db.reported?db.reported-count:null;
  const report=[db.name+' · 微博留档  /  '+profileURL(db.uid),'最近写入 '+dateCN(db.updated)+'（北京时间）',
    '本轮状态 '+run.status,run.note||'', '本轮去重后读取 '+count+' 条，主页计数 '+(db.reported||'未知')+'，相差 '+(diff===null?'未知':diff)+' 条。',
    '累计保存 '+list.length+' 条。保留以前存下的记录，本轮读不到的内容不会自动删除。',
    '已存 '+s.saved+' / '+s.media+' 个已识别的媒体文件，其中视频 '+s.videos+' 个。',
    '记录日期 '+(list.at(-1)?.date||'—')+' 至 '+(list[0]?.date||'—'),
    '主页计数可能包含当前不可见或发生变化的记录。数量相同也无法验证历史上已删除的内容。',
    '以下 '+s.incomplete+' 条有待处理项目。', ''];
  for(const p of list) {
    const entries=issues(p);
    if(entries.length)report.push(p.date+'  '+p.link,'  '+entries.join(' ｜ '),'');
  }
  await put(dir,'核对清单.txt','\ufeff'+report.join('\n'));
}
function sniff(head,kind) {
  const sig=Array.from(head.slice(0,16),x=>x.toString(16).padStart(2,'0')).join('');
  if(kind==='image'){
    if(sig.startsWith('ffd8ff'))return 'jpg';
    if(sig.startsWith('89504e470d0a1a0a'))return 'png';
    if(sig.startsWith('47494638'))return 'gif';
    if(sig.startsWith('52494646')&&sig.slice(16,24)==='57454250')return 'webp';
    if(sig.slice(8,24)==='6674797061766966')return 'avif';
  } else {
    if(sig.slice(8,16)==='66747970')return sig.slice(16,24)==='71742020'?'mov':'mp4';
    if(sig.startsWith('1a45dfa3'))return 'webm';
  }
  return '';
}
async function checkFile(dir,item) {
  if(!item.file||!safePath(item.file)||!(item.bytes>0))return false;
  const [folder,month,name]=item.file.split('/');
  try{
    const sub=await (await dir.getDirectoryHandle(folder)).getDirectoryHandle(month);
    const f=await (await sub.getFileHandle(name)).getFile();
    return f.size===item.bytes;
  }catch(e){if(e.name==='NotFoundError')return false;throw e}
}
function stopError(text) {return Object.assign(new Error(text),{stop:true})}
function saveError(e){return Object.assign(new Error('写入中断，请检查磁盘空间或文件夹权限。'+e.message),{stop:true})}
function fileKey(str){
  let n=2166136261;
  for(const ch of str)n=Math.imul(n^ch.codePointAt(0),16777619);
  return (n>>>0).toString(36);
}
async function saveURL(dir,p,m,seq,url,live) {
  if(!mediaURL(url))throw Error('不支持此媒体地址');
  const controller=new AbortController();
  let timer,reader,writer;
  const reset=()=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(),50000)};
  try{
    reset();
    const res=await fetch(mediaURL(url),{referrerPolicy:'strict-origin-when-cross-origin',credentials:'omit',
      signal:controller.signal,cache:'no-store'});
    if(res.status===429||res.status===418)throw stopError('微博媒体服务暂时限流。已保留进度，请稍后继续。');
    if(res.status!==200||!res.body||!mediaURL(res.url||url))throw Error('媒体响应 HTTP '+res.status);
    const size=Number(res.headers.get('Content-Length'))||0;
    const chunks=[];let read=0;
    reader=res.body.getReader();
    while(read<16){
      reset();
      const {done,value}=await reader.read();
      if(done)break;
      chunks.push(value); read+=value.byteLength;
    }
    const head=new Uint8Array(16);let pos=0;
    for(const c of chunks){const n=Math.min(16-pos,c.byteLength);head.set(c.subarray(0,n),pos);pos+=n}
    const ext=sniff(head,m.kind);
    if(!ext)throw Error('返回内容不是可识别的图片或视频');
    const date=/^\d{4}-\d\d-\d\d/.test(p.date)?p.date.slice(0,10):'undated', month=date.slice(0,7);
    const name=date+'_'+p.bid+'_'+String(seq).padStart(2,'0')+'_'+fileKey(m.key)+'.'+ext;
    const path='media/'+month+'/'+name;
    if(!safePath(path))throw Error('文件名无效');
    try {
      const sub=await (await dir.getDirectoryHandle('media',{create:true})).getDirectoryHandle(month,{create:true});
      writer=await (await sub.getFileHandle(name,{create:true})).createWritable();
      for(const c of chunks)await writer.write(c);
    }catch(e){throw saveError(e)}
    while(true){
      reset();
      const {done,value}=await reader.read();
      if(done)break;
      read+=value.byteLength;
      try{await writer.write(value)}catch(e){throw saveError(e)}
      if(read>2000000)live(read,size);
    }
    if(read<16||(size&&!res.headers.get('Content-Encoding')&&size!==read))throw Error('媒体下载不完整');
    try{await writer.close()}catch(e){throw saveError(e)}
    writer=null;m.file=path;m.bytes=read;delete m.error;
  }finally{
    clearTimeout(timer);
    if(writer)await writer.abort().catch(()=>{});
    if(reader)await reader.cancel().catch(()=>{});
    controller.abort();
  }
}
