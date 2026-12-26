'use strict';
// Passed as a self-contained function to Chrome's isolated world. It can also
// run in this extension page with explicit host access. Never accepts a raw URL.
async function readWeibo(msg,viaPage) {
  const uid=msg.uid;
  const fail=(error,extra={})=>({error,stop:true,...extra});
  if(typeof uid!=='string'||!/^[1-9]\d{4,19}$/.test(uid))return fail('UID 格式不正确。');
  const isProfile=()=>['https://weibo.com','https://www.weibo.com'].includes(location.origin)&&
    ['/u/'+uid,'/profile/'+uid,'/'+uid].includes(location.pathname.replace(/\/$/,''));
  const notHere=()=>({transport:true,error:'专用页当前未停留在目标主页。'});
  if(viaPage&&!isProfile())return notHere();
  const origin=viaPage?location.origin:'https://weibo.com';
  let url;
  if(msg.kind==='list'&&Number.isSafeInteger(msg.page)&&msg.page>0){
    url=new URL('/ajax/statuses/mymblog',origin);
    url.searchParams.set('uid',uid);url.searchParams.set('page',String(msg.page));
    url.searchParams.set('feature','0');
    if(msg.cursor)url.searchParams.set('since_id',String(msg.cursor));
  }else if(['show','longtext'].includes(msg.kind)&&/^[a-zA-Z0-9]{4,24}$/.test(msg.id)){
    url=new URL('/ajax/statuses/'+msg.kind,origin);
    url.searchParams.set('id',msg.id);
  }else return fail('请求参数无效。');
  try{
    const res=await fetch(url.href,{
      method:'GET',cache:'no-store',redirect:'manual',
      credentials:viaPage?'same-origin':'include',
      headers:{'Accept':'application/json, text/plain, */*','X-Requested-With':'XMLHttpRequest'},
      signal:AbortSignal.timeout(35000)
    });
    if(res.type==='opaqueredirect'||(res.status>=300&&res.status<400))
      return fail('微博要求跳转。请在微博主页完成登录或验证，然后再测试。');
    if([418,429].includes(res.status))
      return fail('微博暂时限制请求（HTTP '+res.status+'）。请稍后再继续。');
    if([401,403].includes(res.status))
      return fail('微博未允许这次读取（HTTP '+res.status+'）。请在同一 Chrome 窗口检查登录和主页访问范围。');
    if(!res.ok)return {error:'微博请求失败（HTTP '+res.status+'）。',retry:res.status>=500};
    const body=await res.text();
    if(/^\s*</.test(body))return fail('微博返回了网页，未返回微博数据。请打开主页检查登录或验证。');
    let parsed;
    try{parsed=JSON.parse(body)}catch{return fail('微博返回的数据无法解析，已保留进度。')}
    if(!parsed || typeof parsed!=='object')return fail('微博没有返回可读取的内容。');
    const info=String(parsed.msg||parsed.message||parsed.error||'').slice(0,120);
    if(/频繁|稍后再试|验证|安全检查|登录|登陆|限制访问|访问异常|操作异常|异常访问|请求过多/.test(info))
      return fail('微博暂停返回内容。'+info);
    if(parsed.ok===0||parsed.ok===false||parsed.ok==='0'||parsed.error_code)
      return {error:info||'微博未返回可用数据。',stop:msg.kind==='list'};
    const data=parsed.data??parsed;
    if(viaPage&&!isProfile())return fail('微博标签页已切换，请重新开始或继续。');
    let count=0;
    if(msg.kind==='list'){
      if(!Array.isArray(data?.list))return fail('微博没有返回列表。请查看主页是否有验证提示。');
      const m=viaPage?document.body?.innerText?.match(/全部微博\s*[（(]\s*([\d,]+)\s*[）)]/):null;
      const n=Number(m?m[1].replaceAll(',',''):data.total);
      if(Number.isSafeInteger(n)&&n>0)count=n;
    }
    return {uid,count,data};
  }catch(e){
    if(e.name==='TimeoutError'||e.name==='AbortError')return {error:'读取微博超过 35 秒。',retry:true};
    return {error:'网络请求未完成。请确认电脑能正常打开微博。',retry:true};
  }
}
const tabMap=new Map();
const originPermission='https://weibo.com/*';
async function requireWeibo(){
  if(!chrome.runtime?.id)throw stopError('扩展已更新或停用。请关闭旧工具页，从 Chrome 的扩展菜单重新打开 v2.1.0。');
  if(chrome.permissions?.contains&&!(await chrome.permissions.contains({origins:[originPermission]})))
    throw stopError('Chrome 未授权访问 weibo.com。请在扩展详情的「网站访问权限」里允许该网站，再重新打开工具。');
}
function verifiedPage(data,uid) {
  if(!Array.isArray(data?.list))throw stopError('未收到可识别的微博列表。');
  const posts=data.list.filter(w=>w&&!(w.mblogtype===1&&w.ad_state)).map(w=>normalize(w,uid)).filter(Boolean);
  if(!posts.length)throw emptyAccount(data.list.length?'本页未找到该 UID 发布的微博，请核对主页。':'该账号第一页没有可见微博。');
  return {count:new Set(posts.map(p=>p.bid)).size,author:posts.find(p=>p.name)?.name||''};
}
// Missing or sleeping tabs are transport errors, not evidence of a logout.
// No content-script listener, sender URL check, or connection handshake.
async function viaProfile(msg) {
  if(!chrome.scripting?.executeScript)return {transport:true};
  let id=tabMap.get(msg.uid);
  try{
    if(id===undefined){
      const tab=await chrome.tabs.create({url:profileURL(msg.uid),active:false});
      id=tab.id;tabMap.set(msg.uid,id);
    }
    for(let i=0;i<16;i++){
      const tab=await chrome.tabs.get(id);
      if(tab.discarded)return {transport:true};
      if(tab.url && tab.url!=='about:blank'){
        const u=new URL(tab.url);
        if(/login|passport|captcha|verify|securitycheck/i.test(u.hostname+u.pathname))
          return {stop:true,error:'微博打开了登录或验证页。请先在该页操作，再点击「测试连接」。'};
        if(['https://weibo.com','https://www.weibo.com'].includes(u.origin)){
          const match=['/u/'+msg.uid,'/profile/'+msg.uid,'/'+msg.uid].includes(u.pathname.replace(/\/$/,''));
          if(!match && tab.status==='complete')return {transport:true};
          if(match && (tab.status==='complete'||i>=5)){
            const out=await chrome.scripting.executeScript({
              target:{tabId:id,frameIds:[0]},func:readWeibo,args:[msg,true],
              injectImmediately:true,world:'ISOLATED'
            });
            return out?.[0]?.result||{transport:true};
          }
        }
      }
      await pause(300);
    }
  }catch(e){
    if(/No tab with id|tab was closed/i.test(String(e?.message)))tabMap.delete(msg.uid);
  }
  return {transport:true};
}
function accountAPI(db,progress=()=>{}) {
  let useDirect=false;
  const request=async raw=>{
    const msg={...raw,uid:db.uid};
    for(let attempt=0;attempt<3;attempt++){
      await pause(Math.max(0,(msg.kind==='list'?2700:1750)-(Date.now()-previousCall)));
      previousCall=Date.now();
      if(msg.kind==='list'&&msg.page===1)progress('正在读取 UID '+db.uid+' 的第一页…');
      let response;
      if(!useDirect)response=await viaProfile(msg);
      if(useDirect||response?.transport){
        useDirect=true;
        await requireWeibo();
        progress('主页标签页不可用，正在由扩展直接读取同一条微博请求…');
        response=await readWeibo(msg,false);
      }
      if(!response)throw stopError('未获得有效响应。');
      if(response.stop)throw stopError(response.error);
      if(!response.error){
        if(response.uid!==db.uid)throw stopError('返回账号不匹配，已暂停。');
        if(response.count)db.reported=response.count;
        return response.data;
      }
      if(!response.retry)throw Error(response.error);
      if(attempt===2)throw stopError(response.error);
      progress(response.error+' 稍后重试。');
      await pause(4500*(attempt+1));
    }
  };
  request.route=()=>useDirect?'扩展直连':'微博主页';
  return request;
}
