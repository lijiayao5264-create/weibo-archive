'use strict';
// Prefer securing all account timelines before expanding long text and streaming large files.
async function runQueue(jobs,mode,images,videos,control,display) {
  const continuing=mode==='auto' && jobs.some(j=>j.db.run?.stage!=='done'||j.db.run?.rescanRequested);
  // Record a new multi-account scan before reading the first account. Previously
  // completed accounts then stay queued even across a pause or a browser restart.
  if(mode==='rescan' || (mode==='auto'&&!continuing)) {
    for(const {db,dir} of jobs){
      if(!db.run)continue;
      db.run.rescanRequested=true;
      await checkpoint(dir,db,false);
    }
  }
  for(const job of jobs) {
    job.skip=continuing && job.db.run?.stage==='done' && !job.db.run?.rescanRequested;
    if(mode==='repair'&&!job.db.posts.length){job.skip=true;display(job,'尚无已有记录，跳过补缺。')}
    else if(job.skip)display(job,'上次已完成，本次继续其他账号。');
    else display(job,'等待处理');
  }
  for (const pass of ['list','expand','media']) {
    for(const job of jobs){
      if(control.paused)return;
      if(job.skip||job.error)continue;
      const {db,dir,api}=job;
      if(pass==='list' && mode==='repair')continue;
      if(pass==='expand' && mode!=='repair' && db.run?.stage!=='expand')continue;
      if(pass==='media' && db.run?.stage!=='media')continue;
      const action=pass==='list'?(db.run?.rescanRequested?'rescan':mode):pass==='expand'&&mode==='repair'?'repair':'resume';
      const task=new Archive(dir,db,api,message=>display(job,message),control.delay||pause);
      control.current=task;
      try {
        const label=pass==='list'?'准备读取主页':pass==='expand'?'核对长文与配图':'检查已存媒体';
        display(job,label);
        await task.start(action,images,videos,pass);
        if(task.pausing){control.paused=true;display(job,'已暂停，可继续。');return}
        if(pass==='list')display(job,db.run.stage==='media'?'等待补存媒体':'列表已存，等待补充长文。');
        if(pass==='expand')display(job,'文字已存，等待下载媒体。');
        if(pass==='media')display(job,db.run.status);
      } catch(e) {
        job.error=e.message;
        display(job,'已中断。'+e.message);
        // Login/verification, throttling and storage failures affect the entire queue.
        if(!e.accountOnly)throw e;
      } finally {control.current=null}
    }
  }
}
