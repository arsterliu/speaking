const names={asr:'语音识别',pronunciation:'发音评测',tts:'语音合成'};
const incidents={
  request:'服务请求异常',course:'课程资源清理失败',recording:'录音清理失败',media:'播放缓存清理失败',
  retention:'到期学习内容清理失败',local:'本机记录清理失败',host:'系统资源采样失败',database:'数据库就绪检查失败',
  storage:'存储统计读取失败',speech:'语音统计读取失败',backup:'备份状态读取失败',daily:'日常备份失败',probe:'对象存储探测失败'
};
const num=n=>Number(n).toLocaleString('zh-CN');
const time=at=>new Date(at).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
const bytes=n=>n>=1024**3?(n/1024**3).toFixed(1)+' GiB':n>=1024**2?(n/1024**2).toFixed(1)+' MiB':n?Math.ceil(n/1024)+' KiB':'0 B';
const usage=m=>m?.total?Math.max(0,Math.min(100,Math.round((1-m.free/m.total)*100))):null;
const duration=s=>s>=86400?Math.floor(s/86400)+' 天 '+Math.floor(s%86400/3600)+' 小时':s>=3600?Math.floor(s/3600)+' 小时 '+Math.floor(s%3600/60)+' 分':s<60?'不足 1 分钟':Math.floor(s/60)+' 分钟';
const capacity=m=>bytes(m.free).replace(' GiB','')+' / '+bytes(m.total);

export function backupView(b){
  if(!b)return ['读取失败','bad','检查备份状态文件权限。'];
  if(b.state==='none')return ['暂无记录','quiet','尚未收到定时任务的运行结果。'];
  const last=b.lastSuccess?'上次成功 '+time(b.lastSuccess):'尚无成功记录';
  if(b.state==='failed')return ['备份失败','bad',last+'，请检查备份任务日志。'];
  if(b.state==='running')return b.late?['超过 2 小时','warn','请检查任务是否中断。'+last]:['备份中','quiet',last];
  return [b.late?'超过 36 小时':'已校验',b.late?'warn':'ok',last+' · '+(b.uploaded?'本地及远程副本':'仅本地副本')];
}
export function probeView(item){
  if(item.type==='disabled')return ['未启用','quiet','未配置作业录音留存。'];
  if(item.type==='local')return ['本地','quiet',''];
  const check=item.probe;
  if(!check)return ['未探测','quiet',item.type+' 已配置，暂无读写探测记录。'];
  if(check.unreadable)return ['读取失败','warn','无法读取探测记录。'];
  return [check.ok?'上次通过':'上次失败',check.ok?'ok':'bad',item.type+' · '+time(check.at)+(check.ok?' · '+num(check.ms)+' ms':'')];
}

export async function operationsView(main,{el,p,heading,api,button}){
  document.title='系统运维 · 平台管理';
  const div=(cls,...children)=>el('div',{class:cls},...children);
  const tag=(text,tone='quiet')=>el('span',{class:'ops-tag '+tone},text);
  const panel=(title,action,...body)=>el('section',{class:'ops-panel'},
    div('ops-panel-head',el('h2',{},title),action),...body);
  const board=div('ops-board');
  const update=el('span',{'aria-live':'polite',class:'ops-time'});
  const reload=button('刷新状态',refresh,'secondary small');
  const title=heading('系统设置','系统运维');
  title.classList.add('ops-title');
  title.append(div('ops-actions',update,reload));
  main.append(title,board);

  function metric(label,value,detail,percent,warn=false){
    return div('ops-metric'+(warn?' caution':''),p(label),el('strong',{},value),
      percent!=null?el('progress',{value:percent,max:100,'aria-label':label}):null,p(detail));
  }
  function resources({host:h,db}){
    const disk=h?.disk,mem=h?.memory,percent=usage(disk);
    return div('ops-resources',
      metric('系统 CPU',h?.cpu!=null?h.cpu+'%':'—',h?'应用已运行 '+duration(h.uptime):'暂无采样',h?.cpu),
      metric('系统内存',mem?usage(mem)+'%':'—',mem?'空闲 '+capacity(mem):'暂无采样',usage(mem)),
      metric('应用数据盘',disk?percent+'%':'—',disk?'可用 '+capacity(disk):'无法获取磁盘容量',percent,disk&&disk.free<3*1024**3),
      metric('PostgreSQL',db?'已就绪':'检查失败',db?'版本查询 '+db.ms+' ms':'请核对连接和迁移版本',null,!db));
  }
  function voice(data){
    const columns=['服务','调用','已响应','待确认','平均耗时'];
    const table=el('table',{class:'ops-table'},el('thead',{},el('tr',{},...columns.map(c=>el('th',{scope:'col'},c)))),
      el('tbody',{},...(data.speech??[]).map(row=>el('tr',{},
        el('th',{scope:'row'},names[row.stage]),
        el('td',{},num(row.calls)),el('td',{},num(row.responded)),el('td',{class:row.unresolved?'caution':''},num(row.unresolved)),
        el('td',{},row.ms==null?'—':num(row.ms)+' ms')))));
    const waiting=data.speech?.reduce((n,r)=>n+r.recent,0);
    const assessed=data.speech?.find(r=>r.stage==='pronunciation');
    return panel('课堂语音',tag(data.classroom?'课堂语音已启用':'课堂语音已关闭',data.classroom?'ok':'quiet'),
      p('最近 24 小时 · 全部机构'),
      data.speech?table:p('语音调用记录暂时无法读取。','ops-warning'),
      data.speech?div('ops-notes',
        data.speech.some(r=>r.calls)?p('耗时仅统计有记录的响应。待确认包括已记录异常和超过 2 分钟未返回的调用。'):p('暂无调用记录，无法判断供应商的实时状态。'),
        waiting?p('另有 '+num(waiting)+' 次近期调用等待返回。'):null,
        assessed?.calls?p('评测诊断显示 '+num(assessed.assessed)+' 次生成反馈，'+num(assessed.unassessable)+' 次无法评分。'):null):null,
      div('ops-links',el('a',{href:'/admin/usage'},'查看服务额度 →'),el('a',{href:'/admin/speech'},'音色设置 →')));
  }
  function storageRow(title,item,localText){
    const [label,tone,detail]=probeView(item);
    const size=(item.type!=='local'||localText)&&item.type!=='disabled'?num(item.files)+' 份 · '+bytes(item.bytes):'';
    return div('ops-info',div('ops-line',el('strong',{},title),tag(label,tone)),
      p(item.type==='local'?(localText||'教材存入数据库，配图保存在本机。'):detail),size?p('已登记 '+size):null);
  }
  function stores({storage,backup}){
    const [label,tone,detail]=backupView(backup);
    return panel('存储与备份',null,
      storage?storageRow('课程资源',storage.courses):p('资源统计暂时无法读取。','ops-warning'),
      storage?storageRow('作业录音',storage.recordings,'本机录音目录'):null,
      div('ops-info',div('ops-line',el('strong',{},'日常备份'),tag(label,tone)),p(detail)),
      el('details',{class:'ops-context'},el('summary',{},'查看统计范围'),
        p('容量按数据库中已就绪的文件统计，不含历史文件和缓存。探测记录来自服务器上的 COS 读写检查。备份仅显示日常任务结果。')));
  }
  function events(rows){
    return panel('异常记录',p('最近 24 小时'),rows.length?el('ul',{class:'ops-events'},...rows.map(row=>
      el('li',{},el('time',{datetime:row.at},time(row.at)),div('ops-event-text',
        el('strong',{},names[row.code]?names[row.code]+'结果待确认':incidents[row.code]),
        row.denied||row.timeout?p([row.denied?'授权被拒 '+num(row.denied)+' 次':'',row.timeout?'请求超时 '+num(row.timeout)+' 次':''].filter(Boolean).join(' · ')):null),
        tag(num(row.count)+' 次','warn')))):p('当前记录范围内没有异常。','ops-empty'),
      p('仅显示最近 12 条。语音按服务汇总，备份和探测只显示最近一次结果。请求与清理异常从本次启动开始记录。'));
  }
  async function refresh(){
    reload.disabled=true;
    board.setAttribute('aria-busy','true');
    update.textContent='正在采集运行状态…';
    try{
      const data=await api('/api/platform/operations');
      board.replaceChildren(resources(data),p('系统指标取自运行环境，应用进程占用 '+(data.host?bytes(data.host.rss):'未知')+'。磁盘可用空间低于 3 GiB 时将阻止升级。','ops-footnote'),
        div('ops-columns',voice(data),stores(data)),events(data.events));
      update.textContent='采样于 '+time(data.at);
    }catch(error){
      board.replaceChildren(p('状态暂时无法读取，请刷新重试。','ops-warning'));
      update.textContent='获取失败';
      throw error;
    }finally{reload.disabled=false;board.removeAttribute('aria-busy');}
  }
  await refresh();
}
