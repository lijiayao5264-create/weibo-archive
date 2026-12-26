'use strict';
function emptyAccount(text){return Object.assign(stopError(text),{accountOnly:true})}
class Archive {
  constructor(dir,db,api,update,delay=pause) {
    this.dir=dir; this.db=db; this.api=api;this.update=update;this.sleep=delay;
    this.pausing=false;this.sinceSave=0;this.lastSave=Date.now();
  }
  message(msg){this.db.run.status=msg;this.update(msg)}
  async save(full=false) {
    await checkpoint(this.dir,this.db,full);
    this.sinceSave=0;this.lastSave=Date.now();
  }
  async flush(){
    if(++this.sinceSave>=12||Date.now()-this.lastSave>20000)await this.save(false);
  }
  async start(mode,images,videos,through='media') {
    const db=this.db;
    if(mode==='repair' && !db.posts.length)throw Error('没有旧存档，请先按「开始 / 继续」。');
    if(!db.run||mode==='rescan'||(mode==='auto'&&db.run.stage==='done')){
      db.run={stage:'list',page:1,cursor:'',seen:[],note:'',bad:0,signature:'',noNew:0,
        started:new Date().toISOString(),status:'准备读取主页'};
      db.reported=0;
    }
    const r=db.run;
    if(mode==='repair') {
      if(r.stage==='list')r.listPending=true;
      r.stage='expand';
    }
    try{
      if(r.stage==='list')await this.readList();
      if(!this.pausing && through==='list')return;
      if(!this.pausing && r.stage==='expand')await this.expand();
      if(!this.pausing && through==='expand')return;
      if(!this.pausing && r.stage==='media')await this.media(images,videos);
      if(!this.pausing){
        r.stage=r.listPending?'list':'done';
        delete r.listPending;
        const s=measure(db);
        this.message((r.stage==='list'?'已有记录已补查，主页尚未读完。请点「开始 / 继续」。已读 ':'本轮结束，已读 ')+r.seen.length+' 条，累计保存 '+db.posts.length+' 条。'+
          (s.incomplete?s.incomplete+' 条有待核对项目。':'')+(r.note?' '+r.note:''));
      } else this.message('已暂停，选择相同目录即可继续。');
      await this.save(true);
    } catch(e) {
      this.message('已中断。'+e.message);
      if(db.posts.length)await this.save(true);
      throw e;
    }
  }
  async readList() {
    const db=this.db, r=db.run, record=new Map(db.posts.map(p=>[p.bid,p])), seen=new Set(r.seen);
    while(!this.pausing){
      this.message('正在读取第 '+r.page+' 页，已收集 '+seen.size+' 条。');
      const msg={kind:'list',page:r.page,cursor:r.cursor};
      let data=await this.api(msg);
      if(!Array.isArray(data?.list))throw stopError('主页数据格式发生变化，未将这次响应当作结尾。请检查专用微博标签页。');
      // Confirm an empty page, never treat a login/error response as the end.
      if(!data.list.length) {
        if(!seen.size)throw emptyAccount('第一页没有微博。请先在 Chrome 打开该账号的主页，确认登录后能看到内容。');
        if(this.pausing)return;
        await this.sleep(2200);
        data=await this.api(msg);
        if(!Array.isArray(data?.list))throw stopError('未能核实最后一页，请稍后继续。');
        if(!data.list.length)break;
      }
      if(!db.reported&&Number(data.total)>0)db.reported=Number(data.total);
      const batch=[],unknown=[];
      for(const w of data.list){
        if(!w||w.mblogtype===1&&w.ad_state)continue;
        const item=normalize(w,db.uid);
        if(item)batch.push(item);
        else if(!w.user?.id&&!w.user?.idstr||String(w.user?.idstr||w.user?.id)===db.uid)unknown.push(w);
      }
      if(!batch.length)throw emptyAccount('本页没有可核实的目标账号微博。已保留断点，请核对主页。');
      const author=batch.find(item=>item.name)?.name;
      if(author && (r.page===1 || db.name==='UID '+db.uid))db.name=author;
      const signature=batch.map(p=>p.bid).sort().join(',');
      if(r.signature===signature && !batch.every(p=>p.pinned)){
        r.note='微博连续返回了同一页，未确认读到末尾。可以稍后从第一页重扫。';break;
      }
      let inserted=0;
      for(const post of batch){
        if(!seen.has(post.bid)){seen.add(post.bid);inserted++}
        const old=record.get(post.bid);
        if(old)Object.assign(old,joinPost(old,post));
        else {record.set(post.bid,post);db.posts.push(post)}
      }
      r.bad+=unknown.length;r.seen=Array.from(seen);r.noNew=inserted?0:r.noNew+1;
      r.signature=signature;
      const c=String(data.since_id??data.next_cursor??'');
      r.cursor=c!=='0'&&c!=='-1'&&c!==r.cursor?c:'';
      r.page++;
      this.message('已保存第 '+(r.page-1)+' 页，共 '+seen.size+' 条不同的微博。');
      await this.save(r.page===2||r.page%6===0);
      if(r.noNew>=2){r.note='连续两页没有新记录，未确认读到末尾。请核对数量。';break}
      if((data.has_more===false||data.has_more===0||!r.cursor&&data.since_id==='0')&&db.reported&&seen.size>=db.reported)break;
      if(r.page>10000)throw stopError('分页异常，已暂停。');
    }
    if(this.pausing)return;
    if(r.bad)r.note+=' 有 '+r.bad+' 个卡片无法识别作者或编号。';
    if(!db.reported)r.note+=' 主页计数未知，请人工核对最早日期。';
    else if(seen.size!==db.reported)r.note+=' 本轮读取 '+seen.size+' 条，主页显示 '+db.reported+' 条，请对照核对清单。';
    r.stage='expand';
    this.message('主页列表已保存，正在检查长文和媒体信息。');
    await this.save(true);
  }
  async refresh(q) {
    if(!validId(q.bid))return false;
    try{
      const data=await this.api({kind:'show',id:q.bid});
      const detail=normalize(data?.status||data,q.uid,true);
      if(detail.bid!==q.bid||detail.uid!==q.uid||detail.unavailable)return false;
      const combined=joinPost(q,detail);
      if(combined.media.length>=q.media.length && missingPics(combined)<=missingPics(q)){
        q.media=combined.media;q.picCount=Math.max(q.picCount,combined.picCount);
      }else{
        for(const m of q.media){
          const n=combined.media.find(a=>a.kind===m.kind&&a.key===m.key);
          if(n?.urls.length)m.urls=n.urls;
        }
      }
      if(!combined.long&&combined.text.length>=q.text.length){q.text=combined.text;q.long=false;delete q.longError}
      return true;
    }catch(e){if(e.stop)throw e;return false}
  }
  async expand() {
    const todo=this.db.posts.flatMap(parts).filter(q=>!q.unavailable&&(q.long||needShow(q)));
    for (let i=0;i<todo.length;i++){
      if(this.pausing)return;
      const q=todo[i];
      this.message('正在补充长文和配图信息 '+(i+1)+' / '+todo.length);
      if(q.long&&validId(q.bid)) {
        try{
          const d=await this.api({kind:'longtext',id:q.bid});
          const full=d?.longTextContent||d?.long_text_content;
          if(typeof full==='string'&&full.trim()){
            q.text=full.replace(/<br\s*\/?>/gi,'\n');q.long=false;delete q.longError;
          }else q.longError='长文未返回全文';
        }catch(e){if(e.stop)throw e;q.longError='长文读取失败'}
      }
      if(!this.pausing&&(needShow(q)||q.long))await this.refresh(q);
      await this.flush();
    }
    if(!this.pausing){this.db.run.stage='media';this.message('文字已保存，正在核对媒体文件。');await this.save(true)}
  }
  async media(images,videos) {
    if(!images&&!videos)return;
    const list=sorted(this.db), total=list.reduce((sum,p)=>sum+assets(p).length,0);
    let position=0, streak=0, savedNow=0;
    for (const p of list) {
      let seq=0;
      for(const q of parts(p)) {
        for(let i=0;i<q.media.length;i++) {
          if(this.pausing)return;
          let m=q.media[i];
          seq++;position++;
          if(m.kind==='image'?!images:!videos)continue;
          if(await checkFile(this.dir,m))continue;
          delete m.file;delete m.bytes;
          let reason='没有可下载的地址';
          const label='媒体 '+position+' / '+total+'  ·  '+p.date.slice(0,10);
          this.message(label);
          for(let pass=0;pass<2;pass++) {
            if(pass){
              if(m.kind!=='video'||this.pausing)break;
              const saved=q.media;
              await this.refresh(q);
              const match=q.media.find(n=>m.key===n.key&&n.kind===m.kind)||q.media[i];
              q.media=saved;
              if(match?.kind===m.kind&&match?.urls?.length)m.urls=match.urls;
            }
            for(const url of uniq(m.urls).filter(mediaURL).slice(0,4)) {
              if(this.pausing)return;
              await this.sleep(420);
              try{
                await saveURL(this.dir,p,m,seq,url,(got,max)=>{
                  const mb=x=>(x/1048576).toFixed(1);
                  this.update(label+' · '+mb(got)+(max?' / '+mb(max):'')+' MB');
                });
                break;
              }catch(e){if(e.stop)throw e;reason=e.name==='AbortError'?'媒体下载超时':e.message}
            }
            if(m.file)break;
          }
          if(!m.file) {
            m.error=reason;
            if(m.urls.length&&++streak>=10)throw stopError('连续 10 个媒体文件无法下载。正文已保留，请检查网络和扩展的网站访问权限。');
          } else {streak=0;savedNow++}
          if(m.file && savedNow%75===0)await this.save(true);
          else await this.flush();
        }
      }
    }
  }
}
