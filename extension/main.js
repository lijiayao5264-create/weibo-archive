'use strict';
const $=id=>document.getElementById(id);
let parentDir=null, running=null, previousCall=0;
const rows=new Map();
function announce(msg,error=false){
  $('status').textContent=msg;$('status').className=error?'error':'';
}
function controls() {
  const busy=!!running, parsed=parseAccounts($('accounts').value);
  const selected=parentDir&&accountFolderID(parentDir.name);
  const wrong=selected && parsed.ids.length && (parsed.ids.length>1||parsed.ids[0]!==selected);
  const invalid=wrong||parsed.errors.length;
  $('hint').textContent=wrong?'当前选了单个账号文件夹，请换成共同的上级文件夹。':
    parsed.errors.length?'无法识别「'+parsed.errors[0]+'」。请粘贴带数字 UID 的主页链接或纯数字 UID。':
    parsed.ids.length?'已识别 '+parsed.ids.length+' 个账号'+(parsed.duplicates?'，已合并 '+parsed.duplicates+' 个重复输入':'')+'。':
    '每行一个账号，可以同时粘贴多个主页。';
  $('hint').className=invalid?'error':'';
  for(const id of ['pick','accounts','images','videos','clear'])$(id).disabled=busy;
  for(const id of ['go','repair','rescan'])$(id).disabled=!!(busy||!parentDir||invalid||!parsed.ids.length);
  $('check').disabled=!!(busy||parsed.errors.length||!parsed.ids.length);
  $('pause').disabled=!busy||running.paused;
  return parsed;
}
function E(tag,css=''){
  const node=document.createElement(tag);node.className=css;return node;
}
function resetRows(){
  $('jobs').replaceChildren();rows.clear();$('totals').textContent='';
  const {ids}=controls();
  for(const uid of ids){
    const row=E('div','job'),head=E('div','jobhead'),profile=E('a'),count=E('span'),bar=E('progress'),meta=E('div','meta'),message=E('div','message');
    profile.href=profileURL(uid);profile.target='_blank';profile.rel='noopener noreferrer';profile.textContent='UID '+uid+' ↗';
    count.textContent='尚未开始';bar.max=1;bar.value=0;
    head.append(profile,count);row.append(head,bar,message,meta);$('jobs').append(row);
    rows.set(uid,{profile,count,bar,meta,message,last:0,saved:0});
  }
}
function display(job,msg,force=false){
  const {db,dir}=job, row=rows.get(db.uid);if(!row)return;
  row.message.textContent=msg;row.message.className=job.error?'message error':'message';
  if(!force && !job.error && Date.now()-row.last<450 && / MB$/.test(msg))return;
  row.last=Date.now();
  const seen=db.run?.seen.length||0,s=measure(db);
  row.profile.textContent=db.name+' ↗';
  row.count.textContent='本轮 '+seen+' / '+(db.reported||'—')+' 条　媒体 '+s.saved+' / '+s.media;
  row.saved=db.posts.length;
  const media=['media','done'].includes(db.run?.stage);
  row.bar.max=(media&&s.media?s.media:db.reported||seen)||1;
  row.bar.value=media&&s.media?s.saved:seen;
  row.meta.textContent=dir.name+'　累计 '+db.posts.length+' 条　待核对 '+s.incomplete+' 条　'+(s.bytes/1073741824).toFixed(2)+' GB';
  $('totals').textContent=rows.size+' 个账号 · 已存 '+[...rows.values()].reduce((a,b)=>a+b.saved,0)+' 条';
}
async function mediaHeaders(enabled){
  const opts={removeRuleIds:[1]};
  if(enabled)opts.addRules=[{
    id:1,priority:1,action:{type:'modifyHeaders',requestHeaders:[{header:'Referer',operation:'set',value:'https://weibo.com/'}]},
    condition:{initiatorDomains:[chrome.runtime.id],requestDomains:CDN,resourceTypes:['xmlhttprequest']}
  }];
  await chrome.declarativeNetRequest.updateSessionRules(opts);
}
$('accounts').oninput=()=>{resetRows();announce('核对账号后即可开始。')};
$('clear').onclick=()=>{$('accounts').value='';resetRows();announce('已清空输入，保存在硬盘上的档案不受影响。')};
$('pick').onclick=async()=>{
  try{
    if(!window.showDirectoryPicker)throw Error('请在桌面版 Chrome 的独立标签页里打开此工具。');
    const picked=await window.showDirectoryPicker({mode:'readwrite',id:'weibo-archive'});
    parentDir=picked;
    const existing=accountFolderID(picked.name);
    if(existing&&!$('accounts').value.trim())$('accounts').value=existing;
    $('where').textContent=picked.name;resetRows();
    announce('保存位置已选好。开始时会自动检查旧进度。');
  }catch(e){if(e.name!=='AbortError')announce(e.message,true)}
  controls();
};
async function start(mode) {
  if(running||!parentDir)return;
  const {ids,errors}=controls();if(!ids.length||errors.length||$('go').disabled)return;
  resetRows();
  const control={paused:false,current:null};
  running=control;controls();
  const images=$('images').checked,videos=$('videos').checked,jobs=[];
  try {
    await requireWeibo();
    await navigator.locks.request('weibo-archive-queue',{ifAvailable:true},async lock=>{
      if(!lock)throw Error('另一个留档窗口正在工作，请勿同时写入。');
      announce('正在检查各账号的保存位置和已有进度。');
      for(const uid of ids){
        if(control.paused)break;
        const dir=await prepare(parentDir,uid),db=await loadDB(dir,uid);
        const job={dir,db,api:accountAPI(db,(s)=>{rows.get(uid).message.textContent=s})};
        jobs.push(job);display(job,'准备就绪。');
      }
      if(mode==='repair'&&!jobs.some(j=>j.db.posts.length))throw Error('没有可补存的旧档案，请先点「开始 / 继续」。');
      if(images||videos)await mediaHeaders(true).catch(()=>{});
      try{
        announce('归档中，请保留工具和微博主页标签页。');
        await runQueue(jobs,mode,images,videos,control,display);
      }finally{if(images||videos)await mediaHeaders(false).catch(()=>{})}
      const failed=jobs.filter(j=>j.error).length;
      if(control.paused)announce('已暂停。下次使用相同的 UID 和文件夹继续。');
      else if(failed)announce('有 '+failed+' 个账号尚未读完，请查看对应提示。',true);
      else announce('本轮处理结束。请查看各账号的数量和核对清单。');
    });
  }catch(e){announce('已停止。'+(e.message||String(e)),true)}
  finally{running=null;controls()}
}
async function testConnection(){
  if(running||$('check').disabled)return;
  const {ids,errors}=controls();
  if(!ids.length||errors.length)return;
  resetRows();
  const control={paused:false};
  running=control;controls();
  let success=0;
  try{
    await requireWeibo();
    await navigator.locks.request('weibo-archive-queue',{ifAvailable:true},async lock=>{
      if(!lock)throw Error('另一个留档窗口正在工作，请勿同时运行。');
      announce('正在读取每个账号的第一页。测试不会保存文件。');
      for(const uid of ids){
        if(control.paused)break;
        const row=rows.get(uid),db=initial(uid);
        row.count.textContent='测试中';
        try{
          const api=accountAPI(db,s=>{row.message.textContent=s});
          const result=await api({kind:'list',page:1,cursor:''});
          const found=verifiedPage(result,uid);
          row.profile.textContent=(found.author||'UID '+uid)+' ↗';
          row.message.textContent='已读到该账号的微博 · '+api.route();
          row.count.textContent='首屏 '+found.count+' 条';
          row.meta.textContent='UID '+uid+'　'+(db.reported?'主页显示 '+db.reported+' 条。':'')+'未写入文件。';
          row.bar.value=1;success++;
        }catch(e){
          row.message.className='message error';row.message.textContent=e.message;
          row.count.textContent='未通过';
          if(!e.accountOnly)throw e;
        }
      }
      if(control.paused)announce('测试已停止。');
      else announce('连接测试通过 '+success+' / '+ids.length+'。'+(success===ids.length?'可以开始归档。':'请查看上方提示。'),success!==ids.length);
    });
  }catch(e){announce(e.message||String(e),true)}
  finally{running=null;controls()}
}
$('check').onclick=testConnection;
$('go').onclick=()=>start('auto');$('rescan').onclick=()=>start('rescan');$('repair').onclick=()=>start('repair');
$('pause').onclick=()=>{
  if(!running)return;running.paused=true;
  if(running.current)running.current.pausing=true;
  controls();announce('正等待当前请求结束并保存进度…');
};
window.addEventListener('beforeunload',event=>{if(running){event.preventDefault();event.returnValue=''}});controls();
