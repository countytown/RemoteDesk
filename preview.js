const projects=['DemoApp','Website','Utilities']
const samples=[
 [0,'整理使用说明','首页需要哪些内容？','先给出**安装步骤**，再展示一段最小示例。\n\n- 安装依赖\n- 启动应用\n- 运行测试'],
 [1,'增加暗色主题','怎么实现主题切换？','把前景和背景色定义成 CSS 变量，切换时只更新根节点的主题。'],
 [2,'改进日期格式化','如何展示日期？','按用户的语言和时区显示本地日期。'],
 [1,'查看运行环境','怎么确认当前的工作目录？','在终端执行：\n\n~~~bash\npwd\n~~~'],
 [2,'检查发布目录','发布前需要检查什么？','确认安装说明、测试结果和依赖清单。']
]
const sessions=samples.map(([p,title],i)=>({id:'demo-'+i,title,cwd:'/workspace/demo/'+projects[p],time:Date.now()/1000-[1900,6400,14200,92000,230000][i],live:i===1,saved:true}))
const path='/workspace/demo'
let demoKey=''
const turns=new Map(), historyById=new Map()
let preferences={}
function baseMessages(sid){
  const row=samples[Number(sid.split('-')[1])]
  return historyById.get(sid)||(row?[{role:'user',text:row[2]},{role:'assistant',text:row[3]}]:[])
}
function handle(m){
  switch(m.op){
    case 'save':preferences=structuredClone(m.prefs);break
    case 'capabilities':return {
      models:[['','默认 · Opus 5.6'],['opus','Opus 5.6'],['claude-opus-5-5','Opus 5.5'],['fable','Fable 5.2'],
        ['sonnet','Sonnet 5.6'],['claude-sonnet-5-5','Sonnet 5.5'],['haiku','Haiku 5.5'],['claude-haiku-4-5-20251001','Haiku 4.5']]
        .map(([id,name])=>({id,name,efforts:name==='Haiku 4.5'?[]:['low','medium','high','xhigh','max'],auto:name!=='Haiku 4.5'})),
      limits:{five_hour:{used:18,reset:Date.now()+5900000},seven_day:{used:32,reset:Date.now()+293000000}}
    }
    case 'list':return {sessions,home:path,cli:true}
    case 'browse':return {path:m.path==='~'?path:m.path,parent:path,names:m.path===path||m.path==='~'?projects:[]}
    case 'history':return {items:baseMessages(m.sid)}
    case 'chat':{
      const sid=m.sid||'demo-new-'+Date.now()
      if(!m.sid)sessions.unshift({id:sid,cwd:m.path,title:m.text.slice(0,45),time:Date.now()/1000,saved:true})
      const s=sessions.find(x=>x.id===sid)
      Object.assign(s,{turn:m.turn,live:true})
      const scope=/WebSearch|搜索/.test(m.text)?{tool:'WebSearch'}:
        /WebFetch|读取网页/.test(m.text)?{tool:'WebFetch',domain:'example.org'}:{tool:'Edit',path:s.cwd+'/notes.md'}
      const job={sid,turn:m.turn,time:s.time,cwd:s.cwd,prompt:m.text,rev:1,status:'busy',answer:'',scope,
        mode:m.mode,effort:m.effort,model:m.model,remembered:m.grants?.some(r=>
          r.tool===scope.tool&&r.domain===scope.domain&&r.path===scope.path)}
      turns.set(m.turn,job)
      return job
    }
    case 'decision':case 'stop':case 'state':{
      const job=turns.get(m.turn)
      const file=job.scope.tool==='Edit'
      const skip=job.status==='busy'&&job.rev>1&&((file?job.mode!=='manual':['dontAsk','auto'].includes(job.mode))||job.remembered)
      if(m.op==='stop'||m.op==='decision'||skip){
        job.status=m.op==='stop'?'stopped':'done'
        job.answer=m.op==='stop'?'预览已停止。':m.allow?'已演示确认流程，没有改动真实文件。':'已拒绝本次操作。'
        if(skip&&m.op!=='stop')job.answer=job.mode==='plan'?'已生成修改计划，未改动文件。':job.mode==='dontAsk'?'需要授权的操作已被拒绝。':'预览已按会话权限完成，未改动真实文件。'
        if(m.remember&&m.allow)job.approved=job.approval.scope
        if(job.status==='done')job.metrics={context:18246,limit:200000,turn:{input:248,output:184,write:320,read:17500},actual:job.model||'Opus 5.6'}
        job.approval=null
        historyById.set(job.sid,[...baseMessages(job.sid),{role:'user',text:job.prompt},{role:'assistant',text:job.answer}])
        Object.assign(sessions.find(s=>s.id===job.sid),{live:false,turn:''})
      }else if(job.status==='busy'&&job.rev>1){
        job.status='approval'
        job.answer=file?'这是一次文件修改预览。':''
        const args=file?{file_path:'notes.md',old_string:'安装',new_string:'安装与运行'}:
          job.scope.domain?{url:'https://example.org/docs',prompt:'查看说明'}:{query:job.prompt,mode:'extended'}
        job.approval={id:'preview',tool:job.scope.tool,scope:job.scope,scoped:true,args}
      }
      job.rev++
      return job
    }
    case 'attach':case 'resume':case 'new':{
      if(!m.sid){
        m.sid='preview-'+Date.now()
        sessions.unshift({id:m.sid,cwd:m.path,title:'新会话',time:Date.now()/1000,live:true})
      }
      sessions.find(s=>s.id===m.sid).live=true
      demoKey='tab-'+Date.now()
      const text='RemoteDesk · 界面预览\r\n此处仅展示终端布局，未连接服务器。\r\n'
      const tty=btoa(String.fromCharCode(...new TextEncoder().encode(text)))
      setTimeout(()=>window.receive({key:demoKey,tty}),80)
      return {sid:m.sid,key:demoKey}
    }
    case 'copy':navigator.clipboard?.writeText(m.text);break
  }
  return {}
}
window.webkit={messageHandlers:{remoteDesk:{postMessage(m){
  if(m.op==='connect')return setTimeout(()=>{
    window.receive({prefs:structuredClone(preferences)})
    window.receive({ready:'界面预览 · 示例数据'})
  },40)
  setTimeout(()=>window.receive({id:m.id,result:structuredClone(handle(m))}),10)
}}}}
document.body.classList.add('demo')
document.addEventListener('click',e=>{
 if(innerWidth<610 && (!e.target.closest('aside')||e.target.closest('.item,nav button'))&&!e.target.closest('#expand'))document.body.classList.add('collapsed')
})
