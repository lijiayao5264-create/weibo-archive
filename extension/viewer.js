'use strict';
// This function is copied into a self-contained, network-independent HTML file.
function viewTimeline(){
  const $=id=>document.getElementById(id);
  const data=JSON.parse($('data').textContent);
  const E=(tag,cl,text)=>{const el=document.createElement(tag);if(cl)el.className=cl;if(text!=null)el.textContent=text;return el};
  const safeSource=url=>typeof url==='string'&&(/^media\/[\w-]+\/[\w.-]+\.(?:jpe?g|png|webp|avif|gif|mp4|webm|mov)$/i.test(url));
  function link(url,title,cls='link'){
    const a=E('a',cls,title);
    if(/^https?:\/\//i.test(url)||safeSource(url)){
      a.href=url;a.rel='noopener noreferrer';a.target='_blank';
    }
    return a;
  }
  function showImage(all,i) {
    const dialog=$('light'); let n=i;
    const render=()=>{$('big').src=all[n].file;$('caption').textContent=(n+1)+' / '+all.length;
      $('back').hidden=$('next').hidden=all.length<=1};
    $('back').onclick=()=>{n=(n+all.length-1)%all.length;render()};
    $('next').onclick=()=>{n=(n+1)%all.length;render()};
    dialog.onkeydown=e=>{if(e.key==='ArrowRight')$('next').click();if(e.key==='ArrowLeft')$('back').click()};
    $('close').onclick=()=>dialog.close();dialog.onclick=e=>{if(e.target===dialog)dialog.close()};
    render(); dialog.showModal();
  }
  function content(p,box){
    if(p.text)box.append(E('div','text',p.text));
    if(p.links?.length){
      const group=E('div','links');
      p.links.forEach(o=>group.append(link(o.url,'↗ '+o.title)));box.append(group);
    }
    const pics=p.media.filter(m=>m.kind==='image'&&safeSource(m.file));
    if(pics.length){
      const grid=E('div','grid g'+(pics.length===1?1:[2,4].includes(pics.length)?2:3));
      pics.forEach((m,i)=>{
        const b=E('button','tile'),img=E('img');img.alt='第 '+(i+1)+' 张配图';img.loading='lazy';img.src=m.file;
        b.onclick=()=>showImage(pics,i);b.append(img);grid.append(b)
      });box.append(grid);
    }
    for(const m of p.media.filter(m=>m.kind==='video'&&safeSource(m.file))){
      const player=E('video');player.controls=true;player.preload='none';player.src=m.file;box.append(player);
    }
  }
  function card(p) {
    const article=E('article'),row=E('div','row');
    row.append(E('time','',p.date||'未标注时间'));
    if(p.pinned)row.append(E('span','flag','置顶'));
    if(p.quote)row.append(E('span','flag','转发'));
    row.append(link(p.link,'查看原博 ↗','origin'));article.append(row);
    content(p,article);
    if(p.quote) {
      const q=p.quote,box=E('section','quote');
      box.append(link(q.link,'@'+(q.name||'原文不可见')+(q.date?'  ·  '+q.date:'')));content(q,box);article.append(box);
    }
    const f=E('footer');
    for(const [value,label] of [[p.reposts,'转发'],[p.comments,'评论'],[p.likes,'赞']]) {
      if(value!=='')f.append(E('span','',label+' '+value));
    }
    if(p.source)f.append(E('span','source',p.source));article.append(f);
    if(p.notes.length)article.append(E('details','notes'));
    if(p.notes.length) {
      const d=article.lastElementChild;
      d.append(E('summary','',p.notes.length+' 项待核对'),E('div','text',p.notes.join('\n')));
    }
    return article;
  }
  $('name').textContent=data.name;document.title=data.name+' · 微博留档';
  $('label').textContent='本地留档  /  北京时间';
  $('number').textContent=data.posts.length.toLocaleString('zh-CN');
  $('overview').textContent=data.overview;
  $('status').textContent=data.status;
  const posts=data.posts;
  let results=[],index=0;
  const months=[...new Set(posts.map(p=>p.date.slice(0,7)).filter(Boolean))];
  for (const m of months) $('month').add(new Option(m.replace('-',' 年 ')+' 月',m));
  function more(){
    const frag=document.createDocumentFragment();
    for(const p of results.slice(index,index+24))frag.append(card(p));
    index=Math.min(results.length,index+24);$('feed').append(frag);
    $('more').hidden=index>=results.length;$('more').textContent='继续阅读  ·  还有 '+(results.length-index)+' 条';
  }
  function filter(){
    const q=$('search').value.trim().toLowerCase().split(/\s+/);
    const type=$('kind').value;
    results=posts.filter(p=>{
      if(!p.date.startsWith($('month').value))return false;
      if(type==='original'&&p.quote||type==='quote'&&!p.quote||type==='issues'&&!p.notes.length)return false;
      if(['image','video'].includes(type)&&![...p.media,...(p.quote?.media||[])].some(m=>m.kind===type))return false;
      const t=[p.date,p.text,p.quote?.name,p.quote?.text,p.link].join(' ').toLowerCase();
      return q.every(x=>t.includes(x));
    });
    if($('order').value==='up')results.reverse();
    $('found').textContent=results.length?'共 '+results.length+' 条':'没有符合条件的微博';
    $('feed').replaceChildren();index=0;more();
  }
  $('reset').onclick=()=>{for(const k of ['search','month','kind','order'])$(k).value='';filter()};
  for(const k of ['search','month','kind','order'])$(k).oninput=filter;
  $('more').onclick=more;filter();
}
function viewer(db) {
  if(!validUID(db.uid))throw Error('无效 UID');
  const stats=measure(db),run=db.run||{},count=run.seen?.length||0;
  const summary=
    '本轮读取 '+count+' 条'+(db.reported?'，主页显示 '+db.reported+' 条':'，主页计数未知')+
    (db.posts.length>count?'。另保留 '+(db.posts.length-count)+' 条以前保存的微博':'')+'。'+
    (run.note||'')+' '+(run.status||'');
  const pack=p=>({date:p.date,text:p.text,name:p.name,source:p.source,likes:p.likes,reposts:p.reposts,
    comments:p.comments,link:p.link,pinned:p.pinned,links:p.links,media:p.media.map(m=>({kind:m.kind,file:m.file}))});
  const data={name:db.name,overview:(stats.saved-stats.videos)+' 张图片   /   '+stats.videos+' 个视频   /   '+stats.incomplete+' 条待核对',
    status:summary,posts:sorted(db).map(p=>({...pack(p),quote:p.quote?pack(p.quote):null,notes:issues(p)}))};
  const payload=JSON.stringify(data).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026');
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; img-src \'self\' file: data:; media-src \'self\' file:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; form-action \'none\'">'+
    '<title>微博留档 · '+db.uid+'</title><style>'+viewerStyle+'</style>'+
    '<body><main><header><div class="kicker"><b>微博留档 &nbsp; / &nbsp; '+db.uid+'</b><span id="label"></span></div>'+
    '<div class="head"><h1 id="name"></h1><div class="total"><strong id="number"></strong> 条微博</div></div>'+
    '<div id="overview"></div><div id="status"></div></header>'+
    '<div class="tools"><input id="search" type="search" placeholder="搜索正文、日期或转发作者" aria-label="搜索微博">'+
    '<select id="month" aria-label="月份"><option value="">全部月份</option></select>'+
    '<select id="kind" aria-label="类型"><option value="">全部类型</option><option value="original">原创</option><option value="quote">转发</option><option value="image">有图</option><option value="video">视频</option><option value="issues">待核对</option></select>'+
    '<select id="order" aria-label="排序"><option value="">最新在前</option><option value="up">最早在前</option></select></div>'+
    '<div class="result"><span id="found" aria-live="polite"></span><button id="reset">重置筛选</button></div>'+
    '<div id="feed"></div><button id="more"></button><p class="end">本地微博留档 &nbsp; / &nbsp; 点击原博链接需要联网</p></main>'+
    '<dialog id="light"><img id="big" alt="放大配图"><div><button id="back">上一张</button><span id="caption"></span><button id="next">下一张</button><button id="close">关闭</button></div></dialog>'+
    '<script id="data" type="application/json">'+payload+'</script><script>('+viewTimeline.toString()+')()</script></body></html>';
}
