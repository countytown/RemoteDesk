import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { marked } from 'marked'
import { diffLines } from 'diff'
import highlighter from 'highlight.js/lib/common'
import 'highlight.js/styles/github.css'
import {Square, FilePenLine, ShieldCheck, LoaderCircle, CircleAlert, ChartNoAxesColumn, Gauge, Settings2, Globe,
  ListChecks, ShieldQuestion, WandSparkles, ShieldX} from 'lucide'
import purify from 'dompurify'
import {createElement, PanelLeft, SquarePen, Search, Activity, Server, RefreshCw, Ellipsis,
  SquareTerminal, Unplug, FolderOpen, ChevronDown, ArrowRight, Folder, Maximize2, X,
  MessageCircle, Pin, PinOff, Pencil, Copy, ChevronRight, FolderPlus, ArrowUp, Plus, Check} from 'lucide'
import './style.css'

const icons = {Settings2,Globe,ChartNoAxesColumn,Gauge,ListChecks,ShieldQuestion,WandSparkles,ShieldX,
  Square,FilePenLine,ShieldCheck,LoaderCircle,CircleAlert,PanelLeft,SquarePen,Search,Activity,Server,RefreshCw,Ellipsis,SquareTerminal,
  Unplug,FolderOpen,ChevronDown,ArrowRight,Folder,Maximize2,X,MessageCircle,Pin,PinOff,
  Pencil,Copy,ChevronRight,FolderPlus,ArrowUp,Plus,Check}
const $ = s=>document.querySelector(s)
const icon = name=>createElement(icons[name])
document.querySelectorAll('[data-icon]').forEach(el=>{
  const i=icon(el.dataset.icon)
  if(el.tagName==='I') el.replaceWith(i)
  else el.prepend(i)
})
function node(tag,cls='',text=''){
  const el=document.createElement(tag)
  el.className=cls
  el.textContent=text
  return el
}
function button(symbol,text,hint,fn){
  const el=node('button','',text)
  if(symbol)el.prepend(icon(symbol))
  el.title=hint
  el.onclick=e=>{ e.stopPropagation(); run(fn) }
  return el
}
const post = value=>window.webkit.messageHandlers.remoteDesk.postMessage(value)
let defaultDirectory=""
let seq=0, waiter=new Map(), prefs={}, sessions=[], current='', path='', online=false, host='', cli=false
let shell, key='', fit, launching=false, listId=0, transcriptId=0, pollTimer, toastTimer, connectionTimer, revision=''
const dialog=$('#dialog'), menu=$('#menu'), chat=$('#chat'), dock=$('#dock')
const title=s=>prefs.names?.[s.id]||s.title
const basename=p=>p.split('/').filter(Boolean).pop()||'/'
const match=()=>sessions.find(s=>s.id===current)
const save=()=>post({op:'save',prefs})
const age=ts=>{
  const mins=(Date.now()/1000-ts)/60
  return mins<1?'刚刚':mins<60?Math.floor(mins)+' 分钟':mins<1440?Math.floor(mins/60)+' 小时':mins<10080?Math.floor(mins/1440)+' 天':new Date(ts*1000).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})
}
function toast(text){
  $('#toast').hidden=false
  $('#toast').textContent=text
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>$('#toast').hidden=true,3900)
}
function run(fn){Promise.resolve().then(fn).catch(e=>toast(e.message))}
function rpc(op,params={}){
  if(!online)return Promise.reject(Error('未连接远程主机'))
  const id=++seq
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{
      if(waiter.delete(id))reject(Error('响应超时，请刷新确认状态，操作不会自动重试'))
    },24000)
    waiter.set(id,(data,err)=>{clearTimeout(timer);err?reject(Error(err)):resolve(data)})
    post({id,op,...params})
  })
}
function disconnect(reason){
  clearTimeout(connectionTimer)
  grants.clear()
  limits={}
  updated=0
  catalog=null
  menu.hidden=true
  ++watch
  permit.hidden=true
  requestId=''
  ++listId
  online=false
  for(const resolve of waiter.values())resolve(null,reason)
  waiter.clear()
  resetTerminal()
  document.body.classList.remove('online')
  $('#warning').hidden=!reason
  $('#warning span').textContent=reason||''
  $('#status').textContent=reason?'未连接':'正在连接…'
  $('#path').textContent=path||'等待连接远程主机'
  if(!sessions.length)$('#recent').replaceChildren(node('div','dim',reason?'未连接':'正在读取会话…'))
  controls()
}
function setup(){
  disconnect('请先配置远程主机')
  $('#warning').hidden=true
  $('#status').textContent='未配置'
  dialog.addEventListener('close',()=>{
    if($('#status').textContent==='未配置')$('#warning').hidden=false
  },{once:true})
  const body=modal('连接远程主机')
  const field=(key,title,placeholder)=>{
    const label=node('label','setting',title)
    const input=node('input')
    input.id=key
    input.placeholder=placeholder
    input.autocomplete='off'
    input.spellcheck=false
    label.append(input)
    body.append(label)
    return input
  }
  const alias=field('sshAlias','已验证的 SSH 别名','my-server')
  const name=field('displayName','显示名称（可选）','RemoteDesk')
  const dir=field('defaultDirectory','默认工作目录（可选）','~/projects')
  alias.maxLength=name.maxLength=64
  const submit=button('ArrowRight','保存并连接','',()=>{
    if(submit.disabled)return
    dialog.close()
    disconnect('')
    post({op:'setup',profile:{sshAlias:alias.value.trim(),displayName:name.value.trim(),defaultDirectory:dir.value.trim()}})
    connectionTimer=setTimeout(()=>disconnect('SSH 连接超时，请检查网络连接'),25000)
  })
  submit.className='primary'
  const validate=()=>{
    const folder=dir.value.trim()
    const valid=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(alias.value.trim())
    const absolute=!folder||folder==='~'||folder.startsWith('~/')||folder.startsWith('/')
    submit.disabled=!valid||!absolute
    note.textContent=!absolute?'目录需以 / 或 ~/ 开头。':!valid&&alias.value?'请输入 SSH 别名，不含用户名或命令。':'认证由系统 SSH 处理。请勿输入密码或密钥。'
  }
  const note=node('div','dim')
  const row=node('div','filters')
  row.append(button(null,'取消','',()=>dialog.close()),submit)
  body.append(note,row)
  for(const input of [alias,name,dir]){
    input.oninput=validate
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)submit.click()}
  }
  validate()
  alias.focus()
}
function connect(){
  disconnect('')
  post({op:'connect'})
  connectionTimer=setTimeout(()=>disconnect('SSH 连接超时，请检查网络连接'),25000)
}
window.receive=event=>{
  if(event.needsSetup){setup();return}
  if(event.profile){
    defaultDirectory=event.profile.defaultDirectory||''
    $('footer b').textContent=event.profile.displayName||'RemoteDesk'
  }
  if(event.prefs){ prefs=event.prefs;return }
  if(event.shortcut!=null){
    if(!dialog.open)run([home,()=>search(false),sidebar,refresh][event.shortcut])
    return
  }
  if(event.ready){
    clearTimeout(connectionTimer)
    host=event.ready
    online=true
    $('#warning').hidden=true
    document.body.classList.add('online')
    $('#status').textContent=host
    $('#node').textContent=host
    run(refresh)
    run(refreshUsage)
  }else if(event.offline)disconnect(event.offline)
  else if(event.id){
    waiter.get(event.id)?.(event.result,event.error)
    waiter.delete(event.id)
  }else if(event.tty && key && event.key===key){
    shell.write(Uint8Array.from(atob(event.tty),x=>x.charCodeAt(0)))
  }else if(event.ended && event.ended===key){
    resetTerminal()
    toast('终端连接已结束')
    run(refresh)
  }
}
async function refresh(){
  if(!online)return connect()
  const n=++listId
  const data=await rpc('list')
  if(n!==listId)return
  sessions=data.sessions
  cli=data.cli
  const dir=defaultDirectory.replace(/^~(?=\/|$)/,()=>data.home)
  path=path||dir||prefs.path||sessions[0]?.cwd||data.home
  if(data.skipped)toast(data.skipped+' 条记录无法确定目录，暂未列出')
  if(!cli)toast('远程主机上没有找到 claude 命令')
  render()
  if(current && !key && !launching){
    if(match()?.turn){
      stopFollowing()
      await transcript()
      if(match()?.turn)run(()=>follow(match()))
      return
    }
    stopFollowing()
    if(match())await transcript()
    else home()
  }
}
function controls(){
  const s=match()
  $('#home').hidden=!!current
  chat.hidden=!current
  $('#options').hidden=!s
  $('#terminal').hidden=false
  $('#resumeBar').hidden=!s?.live||!!s?.turn||!!key&&!dock.hidden
  $('#title').textContent=s?title(s):'新建会话'
  $('#crumb').textContent=s?basename(s.cwd):''
  $('#working').textContent=s?.cwd||''
  $('#working').title=s?.cwd||''
  $('#projectName').textContent=path?basename(path):'选择项目'
  if(path)$('#path').textContent=path
  $('#resume').textContent=key?'显示终端':'连接现有终端'
  $('#resume').prepend(icon('SquareTerminal'))
  $('#resume').disabled=launching||!online||!s||(!cli&&!s.live)
  $('#terminal').disabled=!online||!cli||launching||!!s?.turn||(!s&&!path)
  syncComposer(s)
  $('[data-action="browse"]').disabled=!online||launching
  $('#count').textContent=sessions.filter(s=>s.live).length||''
}
function actionable(el,fn){
  el.tabIndex=0
  el.setAttribute('role','button')
  el.onclick=()=>run(fn)
  el.onkeydown=e=>{if(e.target===el&&e.key==='Enter')el.click()}
  return el
}
function item(s,list=false,pin=false){
  const row=actionable(node('div','row '+(list?'list':pin?'item pin':'item')+(current===s.id?' selected':'')),()=>select(s))
  row.title=title(s)+'\n'+s.cwd+'\n'+s.id
  if(list||pin)row.append(icon('MessageCircle'))
  row.append(node('span','label',title(s)))
  if(list)row.append(node('span','sub',basename(s.cwd)))
  if(s.live){
    const dot=node('span',s.status==='approval'?'live wait':'live')
    dot.title=s.status==='approval'?'需要确认':s.turn?'正在回复':'终端运行中'
    row.append(dot)
  }
  if(!list){
    const dots=button('Ellipsis','','会话操作',()=>options(s,dots))
    dots.className='dots'
    row.append(dots)
    row.oncontextmenu=e=>{e.preventDefault();options(s,row)}
  }
  row.append(node('small','',age(s.time)))
  return row
}
function render(){
  controls()
  const rail=$('#library')
  const pos=rail.scrollTop
  rail.replaceChildren()
  const pins=sessions.filter(s=>prefs.pins?.includes(s.id))
  if(pins.length)rail.append(node('div','heading','置顶'),...pins.map(s=>item(s,false,true)))
  const head=node('div','heading','项目')
  head.append(node('div','space'),button('FolderPlus','','选择远程项目',browse))
  rail.append(head)
  const groups=new Map()
  for(const s of sessions){
    if(!groups.has(s.cwd))groups.set(s.cwd,[])
    if(!pins.includes(s))groups.get(s.cwd).push(s)
  }
  for(const folder of prefs.folders||[])if(!groups.has(folder))groups.set(folder,[])
  for(const [folder,rows] of groups){
    const folded=prefs.folded?.includes(folder)
    const group=actionable(node('div','row group'),()=>{
      toggle('folded',folder)
      render()
    })
    group.title=folder
    group.append(icon(folded?'ChevronRight':'Folder'),node('span','label',basename(folder)))
    const plus=button('Plus','','在此项目新建会话',()=>home(folder))
    plus.className='dots'
    group.append(plus)
    rail.append(group)
    if(!folded)rail.append(...rows.map(s=>item(s)))
  }
  rail.scrollTop=pos
  $('#recent').replaceChildren(...sessions.slice(0,3).map(s=>item(s,true)))
  if(!sessions.length)$('#recent').append(node('div','dim','暂无历史会话'))
}
function toggle(k,value){
  const set=new Set(prefs[k]||[])
  if(set.has(value))set.delete(value)
  else set.add(value)
  prefs[k]=[...set]
  save()
}
function modal(name){
  menu.hidden=true
  $('.dhead b').textContent=name
  const body=$('#body')
  body.replaceChildren()
  if(!dialog.open)dialog.showModal()
  return body
}
function options(s,el){
  if(!s)return
  menu.className=''
  menu.dataset.kind='options'
  const pin=prefs.pins?.includes(s.id)
  const r=el.getBoundingClientRect()
  menu.replaceChildren(
    button(pin?'PinOff':'Pin',pin?'取消置顶':'置顶','',()=>{toggle('pins',s.id);render()}),
    button('Pencil','本地重命名','',()=>rename(s)),
    button('Copy','复制会话 ID','',()=>copy(s.id)),
    button('Folder','复制项目路径','',()=>copy(s.cwd))
  )
  menu.hidden=false
  menu.style.left=Math.min(innerWidth-188,r.right-24)+'px'
  menu.style.top=Math.max(8,Math.min(innerHeight-menu.offsetHeight-10,r.bottom))+'px'
}
function copy(text){post({op:'copy',text});toast('已复制')}
function rename(s){
  const body=modal('重命名会话')
  const input=node('input')
  input.value=title(s)
  input.maxLength=120
  const commit=()=>{
    prefs.names||={}
    if(input.value.trim())prefs.names[s.id]=input.value.trim()
    else delete prefs.names[s.id]
    save()
    dialog.close()
    render()
  }
  input.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter')commit()}
  const actions=node('div','filters')
  actions.append(button('Check','保存','',commit))
  body.append(input,actions)
  input.select()
}
function search(live){
  const body=modal(live?'运行中 · '+host:'搜索会话')
  const input=node('input')
  input.type='search'
  input.placeholder='标题、项目路径或会话 ID'
  const results=node('div')
  results.id='results'
  function update(){
    const q=input.value.trim().toLowerCase()
    results.replaceChildren(...sessions.filter(s=>(!live||s.live)&&
      [title(s),s.cwd,s.id].some(t=>t.toLowerCase().includes(q))).map(s=>item(s,true)))
    if(!results.children.length)results.append(node('div','dim',live?'此节点没有匹配的 RemoteDesk 应用会话':'没有匹配的会话'))
  }
  input.oninput=update
  input.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter')results.querySelector('.list')?.click()}
  body.append(input,results)
  update()
  input.focus()
}
function browse(){
  if(!online)return toast('请先连接远程主机')
  const body=modal('选择远程工作目录')
  const form=node('div','form'),input=node('input'),results=node('div'),actions=node('div','filters')
  results.id='results'
  let n=0, debounce
  const choose=button('Check','使用此目录','',()=>{dialog.close();home(input.value)})
  choose.className='primary'
  async function visit(p){
    clearTimeout(debounce)
    p=p.trim()
    const i=++n
    choose.disabled=true
    input.value=p
    results.replaceChildren(node('div','dim','正在读取目录…'))
    try{
      const data=await rpc('browse',{path:p})
      if(n!==i)return
      input.value=data.path
      choose.disabled=false
      results.replaceChildren(button('ArrowUp','上一级','',()=>visit(data.parent)))
      for(const name of data.names){
        const b=button('Folder',name,'',()=>visit(data.path.replace(/\/$/,'')+'/'+name))
        b.style.width='100%'
        results.append(b)
      }
      if(data.more)results.append(node('div','dim','仅显示前 500 项，可输入完整路径'))
      results.scrollTop=0
    }catch(e){if(i===n)results.replaceChildren(node('div','dim',e.message))}
  }
  input.oninput=()=>{
    ++n
    choose.disabled=true
    clearTimeout(debounce)
    results.replaceChildren(node('div','dim','正在检查路径…'))
    debounce=setTimeout(()=>visit(input.value),350)
  }
  input.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter')visit(input.value)}
  form.append(input,button('ArrowRight','','前往',()=>visit(input.value)))
  actions.append(button('Folder','主目录','',()=>visit('~')),node('div','space'),choose)
  body.append(form,results,actions)
  visit(path||'~')
}
function home(folder){
  if(launching)return
  if(typeof folder==='string'){
    path=folder
    prefs.path=path
    prefs.folders=[...new Set([path,...(prefs.folders||[])])].slice(0,30)
    save()
  }
  dialog.close()
  detach()
  stopFollowing()
  current=''
  ++transcriptId
  $('#transcript').replaceChildren()
  render()
  $('#draft').focus()
}
async function select(s){
  if(launching)return
  dialog.close()
  if(s.id===current&&key){showTerminal();return}
  detach()
  stopFollowing()
  current=s.id
  render()
  await transcript()
  if(current===s.id && s.turn)run(()=>follow(s))
  if(current===s.id && !s.live)$('#draft').focus()
}
function message(row){
  if(row.role==='tool')return toolView(row)
  if(row.role==='user')return node('div','user',row.text)
  const el=node('article','answer')
  const md=marked.parse(row.text)
  el.innerHTML=purify.sanitize(md,{ALLOWED_TAGS:['p','em','strong','code','pre','blockquote','ul','ol','li','table','thead','tbody','th','tr','td','br','h1','h2','h3','h4','h5','h6','del','hr','kbd','sup','sub'],ALLOWED_ATTR:[],ALLOW_DATA_ATTR:false})
  for(const code of el.querySelectorAll('pre code')){
    const text=code.textContent
    if(text.length<12000)code.innerHTML=highlighter.highlightAuto(text,['python','javascript','bash','json','typescript','sql','css']).value
    code.parentElement.prepend(button('Copy','','复制代码',()=>copy(text)))
  }
  el.append(button('Copy','','复制回复',()=>copy(row.text)))
  return el
}
async function transcript(cursor,token){
  const id=++transcriptId, panel=$('#transcript'), box=$('#history')
  if(!cursor)panel.replaceChildren(node('div','dim','正在加载记录…'))
  const sid=current
  let data
  try{data=await rpc('history',{sid,cursor,token})}
  catch(e){if(id===transcriptId&&!cursor)panel.replaceChildren(node('div','dim',e.message));return}
  if(id!==transcriptId||sid!==current)return
  if(!cursor && data.metrics?.context && !match()?.turn){
    const known=metrics.get(sid)
    if(!known||known.context!==data.metrics.context||known.actual!==data.metrics.actual){
      metrics.set(sid,data.metrics)
    }
    syncIndicators()
  }
  const previous=box.scrollHeight
  if(!cursor)panel.replaceChildren()
  $('#older')?.remove()
  const rows=data.items
  if(!cursor&&match()?.turn){
    const lastUser=rows.map(r=>r.role).lastIndexOf('user')
    if(lastUser>=0 && rows[lastUser].stamp && Date.parse(rows[lastUser].stamp)>=match().time*1000-1000)rows.splice(lastUser)
  }
  const els=rows.map(message)
  if(data.cursor){
    const older=button(null,'加载更早的消息','',()=>transcript(data.cursor,data.token))
    older.id='older'
    els.unshift(older)
  }
  if(!els.length&&!cursor&&!match()?.turn)els.push(node('div','dim','暂无文字记录'))
  panel.prepend(...els)
  box.scrollTop=cursor?box.scrollHeight-previous:box.scrollHeight
}
function resetTerminal(){
  key=''
  revision=''
  clearInterval(pollTimer)
  shell?.dispose()
  shell=fit=null
  dock.hidden=true
  chat.classList.remove('full')
  $('#tty').replaceChildren()
  controls()
}
function detach(){
  if(!key)return
  resetTerminal()
  if(online)run(async()=>{await rpc('detach')})
}
function sidebar(){document.body.classList.toggle('collapsed');fitLater()}
function fitLater(){
  requestAnimationFrame(()=>{
    if(shell&&!dock.hidden&&$('#tty').clientWidth)fit.fit()
  })
}
new ResizeObserver(fitLater).observe($('#tty'))
function showTerminal(){
  dock.hidden=false
  controls()
  fitLater()
  shell?.focus()
}
function resume(){
  if(key)return showTerminal()
  const s=match()
  if(!s||!online||launching)return
  if(s.live)return launch('attach',s)
  const body=modal('继续 Claude Code 会话')
  body.append(node('p','',title(s)),node('p','dim',s.cwd),
    node('p','','将在 '+host+' 恢复这条记录。请确认其他终端或节点没有同时使用它。'))
  const actions=node('div','filters')
  const go=button('ArrowRight','继续会话','',()=>{dialog.close();return launch('resume',s)})
  go.className='primary'
  actions.append(button(null,'取消','',()=>dialog.close()),go)
  body.append(actions)
}
async function launch(op,s){
  if(!online||launching||key)return
  launching=true
  controls()
  try{
    const a=await rpc(op,op==='new'?{path}:{sid:s.id})
    key=a.key
    current=a.sid
    ++transcriptId
    if(!s){
      sessions.unshift({id:current,cwd:path,title:'新会话 · '+current.slice(0,6),time:Date.now()/1000,live:true})
      $('#transcript').replaceChildren()
    }else s.live=true
    render()
    shell=new Terminal({fontFamily:'Menlo, monospace',fontSize:13,lineHeight:1.15,scrollback:4000,
      cursorBlink:true,allowProposedApi:false,allowTransparency:false,minimumContrastRatio:4.5,
      theme:{foreground:'#24262a',background:'#ffffff',cursor:'#2469bd',selectionBackground:'#b9dafe',
        black:'#36383e',white:'#63646a',brightBlack:'#767981',brightWhite:'#111214'}})
    fit=new FitAddon()
    shell.loadAddon(fit)
    dock.hidden=false
    chat.classList.toggle('full',!s?.saved)
    shell.open($('#tty'))
    shell.onData(text=>run(()=>rpc('input',{key:a.key,text})))
    shell.onResize(size=>run(()=>rpc('resize',{key:a.key,...size})))
    showTerminal()
    let busy=false
    pollTimer=setInterval(()=>{
      if(!document.hidden && key===a.key && !chat.classList.contains('full') &&
         $('#history').scrollHeight-$('#history').scrollTop-$('#history').clientHeight<60 &&
         !busy && !window.getSelection().toString())run(async()=>{
           busy=true
           try{
             const r=await rpc('revision',{sid:a.sid})
             if(r.rev && r.rev!==revision && key===a.key){
               revision=r.rev
               await updateLive(a)
             }
           }finally{busy=false}
         })
    },7000)
  }finally{launching=false;controls()}
}
async function updateLive(a){
  const data=await rpc('list')
  if(!a.key||a.key!==key)return
  sessions=data.sessions
  render()
  if(match()?.saved)await transcript()
}

const drafts=new Map(), trusted=new Set()
const composer=$('#composer'), draft=$('#draft'), stream=$('#stream'), permit=$('#approval')
const fallback=[
  ['','默认模型'],['claude-opus-5-6','Opus 5.6'],['claude-sonnet-5-6','Sonnet 5.6'],
  ['claude-opus-5-5','Opus 5.5'],['claude-sonnet-5-5','Sonnet 5.5'],
  ['claude-haiku-5-5','Haiku 5.5'],['claude-fable-5-2','Fable 5.2']
].map(([id,name])=>({id,name,efforts:['low','medium','high','xhigh','max'],auto:true}))
const effortNames={'':'自动',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最高'}
const modes=[
  ['manual','按需确认','ShieldQuestion','未授权的操作先询问，可记住搜索、网站或文件授权。'],
  ['acceptEdits','自动编辑','FilePenLine','允许项目内编辑、移动和复制文件等操作。其他操作按需询问。'],
  ['auto','自动判断','WandSparkles','根据风险判断，可自动执行命令。'],
  ['plan','规划模式','ListChecks','先分析并制定计划，不直接实施修改。'],
  ['dontAsk','不询问','ShieldX','自动拒绝原本需要确认的操作。']
]
const grants=new Map(), metrics=new Map(), draftModes=new Map()
const webModes=new Set(['manual','acceptEdits','plan'])
const scopeNames={session:'本会话',project:'本项目',server:'此服务器的所有项目'}
const searchRule={tool:'WebSearch'}
// Store only the tool, literal host and scope. Never persist a query or a URL.
function webRule(r){
  if(r?.tool==='WebSearch'&&r.domain===undefined)return searchRule
  if(r?.tool==='WebFetch'&&typeof r.domain==='string'&&r.domain.length<=253&&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(r.domain)&&
    !/\.(local|localhost|internal)$/.test(r.domain))return {tool:'WebFetch',domain:r.domain}
}
function webRules(){
  return Array.isArray(prefs.webGrants)?prefs.webGrants.filter(r=>webRule(r)&&(
    (r.scope==='server'&&r.cwd===undefined&&r.sid===undefined)||
    (typeof r.cwd==='string'&&r.cwd.startsWith('/')&&(
      (r.scope==='project'&&r.sid===undefined)||(r.scope==='session'&&typeof r.sid==='string'&&r.sid)))
  )):[]
}
const sameWeb=(a,b)=>a?.tool===b?.tool&&a?.domain===b?.domain
const applies=(r,sid,cwd)=>r.scope==='server'||(r.cwd===cwd&&(r.scope==='project'||r.sid===sid))
function activeWeb(sid,cwd,mode){
  if(!webModes.has(mode))return []
  const rules=[]
  for(const r of webRules()){
    if(applies(r,sid,cwd)&&!rules.some(x=>sameWeb(x,r)))rules.push(webRule(r))
  }
  return rules
}
function rememberWeb(rule,scope,sid,cwd){
  const safe=webRule(rule)
  if(!safe||!['session','project','server'].includes(scope)||!cwd?.startsWith('/')||
     (scope==='session'&&!sid))throw Error('无法保存此授权，请检查工作目录')
  const rules=webRules()
  if(rules.some(r=>r.scope===scope&&sameWeb(r,safe)&&applies(r,sid,cwd)))return
  if(rules.length>=64)throw Error('网络授权已达 64 条，请先撤销不再使用的授权')
  const entry={...safe,scope}
  if(scope!=='server')entry.cwd=cwd
  if(scope==='session')entry.sid=sid
  prefs.webGrants=[...rules,entry]
  save()
}
function grantManager(){
  const {cwd,mode}=settings(),sid=current
  const body=modal('权限管理')
  const draw=()=>{
    const rules=webRules()
    const label=$('footer b').textContent
    const row=(name,detail,control)=>{
      const item=node('div','ruleRow'), text=node('div')
      text.append(node('div','',name),node('small','',detail))
      item.append(text,control)
      body.append(item)
    }
    const remove=r=>{
      prefs.webGrants=webRules().filter(x=>x!==r)
      save()
      draw()
    }
    const revoke=(name,fn)=>{
      const b=button('X','','撤销 '+name,fn)
      b.setAttribute('aria-label',b.title)
      return b
    }
    body.replaceChildren()
    const heading=node('div','ruleHeading','网页搜索 · WebSearch')
    heading.prepend(icon('Search'))
    body.append(heading)
    for(const scope of ['session','project','server']){
      if(scope==='session'&&!sid||scope!=='server'&&!cwd?.startsWith('/'))continue
      const name=scopeNames[scope]
      const rule=rules.find(r=>r.tool==='WebSearch'&&r.scope===scope&&applies(r,sid,cwd))
      const toggle=button(null,'',name+'始终允许 WebSearch',()=>{
        if(rule)return remove(rule)
        rememberWeb(searchRule,scope,sid,cwd)
        draw()
      })
      toggle.setAttribute('role','switch')
      toggle.setAttribute('aria-label',toggle.title)
      toggle.setAttribute('aria-checked',String(!!rule))
      toggle.disabled=!rule&&(!online||rules.length>=64)
      toggle.className='ruleSwitch'
      const detail=scope==='server'?label+' · '+host:scope==='project'?cwd:match()?title(match()):sid
      row(name,detail,toggle)
    }
    const enabled=rules.filter(r=>r.tool==='WebSearch'&&applies(r,sid,cwd)).map(r=>scopeNames[r.scope])
    body.append(node('div','ruleNote',!webModes.has(mode[0])?'当前模式不使用网络授权。':
      enabled.length?'搜索已允许：'+enabled.join('、')+'。':'尚未授权网页搜索。'))
    const others=rules.filter(r=>r.tool!=='WebSearch'||!applies(r,sid,cwd))
    const files=[...grants].flatMap(([id,v])=>v.files.map(f=>({id,v,f})))
    if(others.length||files.length)body.append(node('div','ruleHeading','其他已授权操作'))
    for(const r of others){
      const name=r.domain?'读取网页 · '+r.domain:'网页搜索 · WebSearch'
      const context=r.scope==='server'?label:r.scope==='project'?r.cwd:
        (sessions.find(s=>s.id===r.sid)?.title||r.sid)+' · '+r.cwd
      row(name,scopeNames[r.scope]+' · '+context,revoke(name,()=>remove(r)))
    }
    for(const {id,v,f} of files){
      const name=(f.tool==='Read'?'读取 ':'编辑 ')+f.path
      row(name,'本会话 · '+(sessions.find(s=>s.id===id)?.title||id),revoke(name,()=>{
        v.files=v.files.filter(x=>x!==f)
        draw()
      }))
    }
    body.append(node('div','ruleNote','授权只在此连接下生效。修改从下一轮开始生效，不影响正在运行的任务。'))
  }
  draw()
}
let catalog=null, limits={}, updated=0, checking=false, usageError=''
let owner='',watch=0, sending=false, requestId='', waiting=false
function draftSize(){
  draft.style.height='auto'
  draft.style.height=Math.min(196,Math.max(55,draft.scrollHeight))+'px'
}
function syncComposer(s){
  const dir=s?.cwd||path
  const dest=current?$('#chatInput'):$('#homeInput')
  if(composer.parentNode!==dest)dest.append(composer)
  const next=current||'path:'+path
  if(next!==owner){
    menu.hidden=true
    if(owner)drafts.set(owner,draft.value)
    draft.value=drafts.get(next)||''
    owner=next
    requestAnimationFrame(draftSize)
  }
  const tty=!!s?.live&&!s?.turn
  composer.hidden=tty||!!key
  $('#location span').textContent=dir?basename(dir):'选择项目'
  $('#location').title=current?'复制工作目录':'选择工作目录'
  $('#location').disabled=!online||sending
  $('#path').textContent=host||dir||'等待连接'
  if(!current&&dir)$('#projectName').parentNode.title=dir
  $('#path').title=dir
  syncIndicators()
  const active=!!s?.turn
  const send=$('#send')
  send.replaceChildren(icon(active?'Square':'ArrowUp'))
  send.title=active?'停止回复':'发送'
  send.setAttribute('aria-label',send.title)
  send.classList.toggle('stop',active)
  send.disabled=!online||waiting||(!active&&(!cli||!dir||!draft.value.trim()||sending||launching))
  draft.disabled=sending
}
draft.oninput=()=>{draftSize();syncComposer(match())}
draft.onkeydown=e=>{
  if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey&&e.keyCode!==229){
    e.preventDefault()
    if(!match()?.turn&&!$('#send').disabled)run(sendOrStop)
  }
}
function settings(){
  const item=prefs.chatOptions?.[owner]
  const cwd=match()?.cwd||path
  const options=item?.cwd===cwd?item:{}
  const choices=catalog||fallback
  const id=options.model??prefs.models?.[owner]??''
  const old=fallback.find(m=>m.id===id)
  const model=choices.find(m=>m.id===id)||choices.find(m=>m.name===old?.name)||old||
    {id,name:id||'默认模型',efforts:[],auto:false}
  const effort=model.efforts.includes(options.effort)?options.effort:''
  const value=current?options.mode:draftModes.get(owner)
  const mode=modes.find(m=>m[0]===value&&(value!=='auto'||model.auto))||modes[0]
  return {model,effort,mode,cwd}
}
function change(patch){
  const {model,effort,mode,cwd}=settings()
  const choice={model:model.id,effort,mode:mode[0],cwd,...patch}
  if(!current){
    draftModes.set(owner,choice.mode)
    delete choice.mode
  }else if(choice.mode!=='manual')grants.delete(current)
  prefs.chatOptions||={}
  prefs.chatOptions[owner]=choice
  save()
  syncIndicators()
  draft.focus()
}
function syncIndicators(){
  const {model,effort,mode}=settings()
  const s=match()
  const next=s?.turn?' · 下轮生效':''
  const active=modes.find(m=>m[0]===s?.mode)?.[1]
  $('#mode').textContent=s?.turn?(active?'本轮：'+active:'正在运行'):''
  $('#mode').title=s?.turn?[s.model,effortNames[s.effort],active].filter(Boolean).join(' · '):''
  $('#permission span').textContent=mode[1]
  $('#permission').title='权限：'+mode[1]+next+'\n'+mode[3]
  $('#permission').dataset.value=mode[0]
  $('#model span').textContent=model.name
  $('#model').title='模型：'+model.name+next
  $('#effort span').textContent=model.efforts.length?effortNames[effort]:'不支持'
  $('#effort').title=model.efforts.length?'思考强度：'+effortNames[effort]+next:'该模型不支持调整思考强度'
  $('#effort').disabled=sending||!model.efforts.length
  $('#model').disabled=$('#permission').disabled=sending
  const quota=limits.five_hour||limits.seven_day
  const prefix=limits.five_hour?'5 小时':'7 天'
  const last=metrics.get(current)
  $('#usage span').textContent=quota?prefix+'已用 '+quota.used+'%':'用量'+(checking?'…':'')
  $('#usage').title='查看用量'+(last?.context?' · 上下文约 '+count(last.context)+' tokens':'')+
    (updated?' · '+new Date(updated).toLocaleTimeString('zh-CN')+' 更新':'')
  $('#usage').classList.toggle('low',!!quota&&quota.used>=90)
  $('#usage').dataset.loaded=String(!!updated)
  $('#model').dataset.options=String(catalog?.length||0)
  if(!menu.hidden&&menu.dataset.kind==='usage')usagePanel()
}
async function refreshUsage(){
  if(!online||checking)return
  checking=true
  usageError=''
  syncIndicators()
  try{
    const result=await rpc('capabilities')
    if(result.models?.length){
      const before=settings()
      catalog=result.models
      const after=settings()
      if(before.mode[0]!==after.mode[0]||before.effort!==after.effort){
        toast('模型能力已更新，请确认当前权限与思考强度')
      }
    }
    if(result.limits){
      updated=Date.now()
      limits=result.limits
    }else usageError='远端暂未返回账号用量'
  }catch(e){usageError=e.message}
  finally{
    checking=false
    syncIndicators()
    if(!menu.hidden&&['model','effort','permission'].includes(menu.dataset.kind))actions[menu.dataset.kind]()
  }
}
function popup(kind,heading,contents){
  const anchor=$('#'+kind)
  const b=anchor.getBoundingClientRect()
  menu.className='picker'
  menu.dataset.kind=kind
  menu.replaceChildren(node('div','pickerTitle',heading),...contents)
  menu.hidden=false
  menu.style.left=Math.max(6,Math.min(kind==='permission'?b.left:b.right-menu.offsetWidth,innerWidth-menu.offsetWidth-6))+'px'
  const above=b.top-7, below=innerHeight-b.bottom-7
  const y=above<menu.offsetHeight&&below>above?b.bottom+6:above-menu.offsetHeight
  menu.style.top=Math.max(6,Math.min(y,innerHeight-6-menu.offsetHeight))+'px'
}
function option(name,checked,fn,detail='',symbol=''){
  const b=button(symbol,'','',fn)
  b.className='pick'
  b.setAttribute('aria-pressed',String(checked))
  const text=node('span','pickText')
  text.append(node('span','',name))
  if(detail)text.append(node('small','',detail))
  b.append(text)
  if(checked)b.append(icon('Check'))
  return b
}
const nextTurn=()=>match()?.turn?' · 下轮生效':''
function models(){
  const {model,effort,mode}=settings()
  const rows=(catalog||fallback).map(m=>option(m.name,m.id===model.id,()=>{
    const valid=m.efforts.includes(effort)
    const reset=mode[0]==='auto'&&!m.auto
    change({model:m.id,effort:valid?effort:'',mode:reset?'manual':mode[0]})
    if(reset)toast('该模型不支持自动判断，已切回按需确认')
    else if(effort&&!valid)toast('所选强度不可用，已恢复模型默认设置')
  }))
  if(!catalog)rows.push(node('div','menuNote',checking?'正在读取远端列表…':'远端列表不可用，显示内置选项'))
  popup('model','模型'+nextTurn(),rows)
  menu.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:'nearest'})
}
function efforts(){
  const {model,effort}=settings()
  const rows=['',...model.efforts].map(level=>option(effortNames[level],level===effort,()=>change({effort:level}),
    level===''?'跟随 Claude Code 设置':level))
  popup('effort','思考强度'+nextTurn(),rows)
}
function permissions(){
  const {model,mode,cwd}=settings()
  const rows=modes.map(([value,name,symbol,detail])=>{
    const unsupported=value==='auto'&&!model.auto
    const b=option(name,value===mode[0],()=>change({mode:value}),
      unsupported?'当前模型不支持此模式。':detail,symbol)
    b.disabled=unsupported
    return b
  })
  const manage=button('Settings2','权限管理','查看、设置或撤销授权',grantManager)
  manage.className='manageRules'
  manage.append(node('span','space'),icon('ChevronRight'))
  rows.push(manage)
  const rules=grants.get(current)
  if(rules?.cwd===cwd&&rules.files.length){
    rows.push(node('div','pickerTitle','当前会话的文件授权'))
    for(const f of rules.files){
      const b=button('X','','撤销 '+f.path,()=>{
        rules.files=rules.files.filter(x=>x!==f)
        syncIndicators()
        toast(match()?.turn?'从下轮起不再授权此文件':'已撤销文件授权')
      })
      b.append(node('span','grant',(f.tool==='Read'?'读取 ':'编辑 ')+f.path.slice(cwd.length+1)))
      rows.push(b)
    }
  }
  popup('permission','权限模式 · '+(current?'仅此会话':'仅此次新建')+nextTurn(),rows)
}
const count=n=>Number.isFinite(n)?n.toLocaleString('zh-CN'):'未提供'
function resetDate(value){
  if(!value)return ''
  const date=new Date(typeof value==='number'&&value<1e11?value*1000:value)
  if(!Number.isFinite(date.getTime()))return ''
  return date.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})+' 重置'
}
function stat(label,value){
  const row=node('div','stat')
  row.append(node('span','',label),node('span','',value))
  return row
}
function usagePanel(){
  const rows=[]
  const m=metrics.get(current)
  if(m?.actual||m?.context||m?.turn){
    rows.push(node('div','pickerTitle',match()?.turn&&!m.turn?'当前会话':'最近一次回复'))
    if(m.actual)rows.push(stat('实际模型',catalog?.find(x=>x.id===m.actual)?.name||m.actual))
    if(m.context){
      const ceiling=m.limit?' / '+count(m.limit):''
      const percent=m.limit?' '+Math.round(m.context/m.limit*100)+'%':''
      rows.push(stat('上下文'+percent,'约 '+count(m.context)+ceiling+' tokens'))
    }
    if(m.turn){
      const u=m.turn
      rows.push(stat('本轮输入 / 输出',count(u.input)+' / '+count(u.output)+' tokens'))
      if(u.read!=null||u.write!=null)rows.push(stat('缓存读取 / 写入',count(u.read)+' / '+count(u.write)))
    }
  }
  rows.push(node('div','pickerTitle','账号额度'))
  for(const [id,name] of [['five_hour','5 小时'],['seven_day','7 天'],['seven_day_opus','Opus 7 天'],['seven_day_sonnet','Sonnet 7 天']]){
    const info=limits[id]
    if(!info&&id.includes('day_'))continue
    rows.push(stat(name,info?'已用 '+info.used+'%':checking?'读取中…':'未提供'))
    if(!info)continue
    const meter=node('progress','meter')
    meter.max=100
    meter.value=info.used
    meter.setAttribute('aria-label',name+'已用')
    rows.push(meter)
    if(resetDate(info.reset))rows.push(node('div','reset',resetDate(info.reset)))
  }
  if(usageError||!online)rows.push(node('div','menuNote',online?usageError:'未连接远程主机'))
  const reload=button('RefreshCw',checking?'正在刷新…':'刷新','刷新用量',refreshUsage)
  reload.disabled=!online||checking
  const footer=node('div','usageFooter')
  footer.append(node('span','',updated?new Date(updated).toLocaleTimeString('zh-CN')+' 更新':''),reload)
  rows.push(footer)
  popup('usage','用量',rows)
}
function usage(){
  usagePanel()
  if(Date.now()-updated>60000)run(refreshUsage)
}
function toolView(item){
  const details=node('details','tool')
  const a=item.args||{}, isEdit=item.tool==='Edit', isFile=isEdit||item.tool==='Write'
  const label=node('summary','',item.tool+'  '+(a.file_path||a.path||''))
  label.prepend(icon(isFile?'FilePenLine':'SquareTerminal'))
  details.append(label)
  const pre=node('pre')
  if(isEdit&&typeof a.old_string==='string'&&typeof a.new_string==='string'){
    const changes=diffLines(a.old_string,a.new_string,{timeout:80,maxEditLength:1500})
    if(changes){
      for(const part of changes){
        const c=part.added?'plus':part.removed?'minus':'same'
        pre.append(node('span',c,part.value.replace(/^/gm,part.added?'+ ':part.removed?'- ':'  ').trimEnd()+'\n'))
      }
    }else pre.textContent=JSON.stringify(a,null,2)
  }else pre.textContent=isFile?a.content||'':JSON.stringify(a,null,2)
  details.append(pre)
  return details
}
function stopFollowing(){
  ++watch
  if(menu.dataset.kind==='always')menu.hidden=true
  stream.replaceChildren()
  permit.hidden=true
  requestId=''
  waiting=false
}
function promptApproval(q,s){
  if(q&&q.id===requestId&&permit.dataset.matches===String(q.matching||1))return
  if(menu.dataset.kind==='always')menu.hidden=true
  if(!q){permit.hidden=true;requestId='';return}
  permit.dataset.matches=String(q.matching||1)
  requestId=q.id
  // A running 2.1 worker can only accept one decision. Its next turn uses the new worker.
  const legacy=!q.scoped&&q.tool==='WebSearch'&&typeof q.args?.query==='string'&&webModes.has(s.mode)
  const web=legacy?searchRule:q.scope?.tool===q.tool?webRule(q.scope):undefined
  const label=({Edit:'编辑文件',Write:'写入文件',Read:'读取文件',Bash:'执行命令',
    WebSearch:'网页搜索',WebFetch:'读取网页'})[q.tool]||'使用 '+q.tool
  const header=node('div','permitTitle','允许'+label+'？')
  header.prepend(icon('ShieldCheck'))
  const detail=toolView(q)
  detail.open=!web
  const description=[]
  if(web){
    const target=node('div','webTarget',web.domain||q.args.query)
    target.prepend(icon(web.domain?'Globe':'Search'))
    description.push(target)
    if(legacy)description.push(node('div','ruleNote','本轮由旧版启动，持续授权从下一轮起生效。'))
    else if(q.matching>1)description.push(node('div','ruleNote','持续授权将一并允许当前排队的 '+q.matching+' 个同类请求。'))
    if(web.domain)detail.open=true
  }
  if(['Edit','Write'].includes(q.tool)){
    const raw=node('details')
    raw.append(node('summary','','完整参数'),node('pre','',JSON.stringify(q.args,null,2)))
    detail.append(raw)
  }
  const actions=node('div','filters')
  const turn=s.turn
  const decide=async (allow,scope='')=>{
    if(waiting||current!==s.id||requestId!==q.id||match()?.turn!==turn)return
    waiting=true
    for(const b of actions.children)b.disabled=true
    try{
      const remember=!!scope&&!legacy
      const result=await rpc('decision',{sid:s.id,turn,request:q.id,allow,remember})
      if(current===s.id&&requestId===q.id&&match()?.turn===turn)promptApproval(result.approval,s)
      if(web&&scope&&allow&&(legacy||sameWeb(web,webRule(result.approved)))){
        rememberWeb(web,scope,s.id,s.cwd)
        toast('已允许'+(web.domain?'读取 '+web.domain:'网页搜索')+' · '+scopeNames[scope]+(legacy?'，下轮生效':''))
      }else if(result.approved&&remember&&q.scope?.path&&q.scope.path===result.approved.path&&q.scope.tool===result.approved.tool){
        const rules=grants.get(s.id)
        const files=rules?.cwd===s.cwd?rules.files:[]
        if(!files.some(r=>r.path===q.scope.path&&r.tool===q.scope.tool)){
          grants.set(s.id,{cwd:s.cwd,files:[...files,q.scope]})
        }
      }
    }finally{
      if(current===s.id&&match()?.turn===turn)waiting=false
      for(const b of actions.children)b.disabled=false
      syncComposer(match())
    }
  }
  actions.append(button(null,'拒绝','',()=>decide(false)))
  if(q.tool!=='AskUserQuestion'){
    if(web){
      actions.classList.add('webDecisions')
      const session=button(null,'本会话允许','本会话内始终允许'+(web.domain?'读取 '+web.domain:'网页搜索'),()=>decide(true,'session'))
      const always=button(null,'始终允许','选择项目或服务器范围',()=>{
        if(current!==s.id||match()?.turn!==turn||requestId!==q.id||waiting)return
        const choices=[
          option('本项目始终允许',false,()=>decide(true,'project'),s.cwd,'Folder'),
          option('此服务器始终允许',false,()=>decide(true,'server'),'所有项目 · '+host,'Server')
        ]
        popup('always',web.domain?'仅读取 '+web.domain:'仅允许 WebSearch',choices)
        menu.querySelector('button')?.focus({preventScroll:true})
      })
      always.id='always'
      always.dataset.action='always'
      always.setAttribute('aria-haspopup','true')
      always.append(icon('ChevronDown'))
      if(webRules().length>=64){
        session.disabled=always.disabled=true
        description.push(node('div','ruleNote','授权已达上限，请在权限管理中撤销旧授权。'))
      }
      actions.append(session,always)
    }else if(q.scope?.path&&(grants.get(s.id)?.files.length||0)<32){
      const verb=q.scope.tool==='Read'?'读取':'编辑'
      const keep=button(null,'本会话允许'+verb+'此文件',q.scope.path,()=>decide(true,'session'))
      keep.className='keep'
      actions.append(keep)
    }
    const ok=button('Check','仅允许一次','',()=>decide(true))
    ok.className='primary'
    actions.append(ok)
  }else header.textContent='需要在终端中作答。拒绝后可通过消息补充。'
  permit.replaceChildren(header,...description,detail,actions)
  permit.scrollTop=0
  permit.hidden=false
}
function updateStream(s,result){
  const box=$('#history')
  const bottom=box.scrollHeight-box.clientHeight-box.scrollTop<100
  const pending=node('div','pending')
  if(result.answer)pending.append(message({role:'assistant',text:result.answer}))
  const progress=node('div','progress',result.approval?'等待你的确认':result.events?.at(-1)?.tool||'正在回复')
  progress.prepend(icon(result.approval?'ShieldCheck':'LoaderCircle'))
  const latest=$('#transcript').lastElementChild
  if(!latest?.classList.contains('user')||latest.textContent!==result.prompt){
    pending.prepend(message({role:'user',text:result.prompt}))
  }
  pending.append(progress)
  stream.replaceChildren(pending)
  promptApproval(result.approval,s)
  if(bottom)box.scrollTop=box.scrollHeight
}
async function follow(s){
  const id=++watch
  const sid=s.id, turn=s.turn
  let rev
  while(watch===id&&online&&current===sid&&turn){
    try{
      const data=await rpc('state',{sid,turn,rev})
      if(watch!==id||current!==sid)return
      if(!data.unchanged){
        rev=data.rev
        if(data.metrics?.context||data.metrics?.turn)metrics.set(sid,data.metrics)
        if(data.mode&&s.mode!==data.mode){
          if(s.mode==='auto'&&data.mode==='manual')toast('本轮自动判断不可用，已改为按需确认')
          s.mode=data.mode
        }
        s.effort=data.effort
        s.model=data.model
        syncIndicators()
        if(['busy','approval'].includes(data.status)){
          if(s.status!==data.status){s.status=data.status;render()}
          updateStream(s,data)
        }else{
          stopFollowing()
          delete s.turn
          s.live=false
          controls()
          if(Date.now()-updated>120000)run(refreshUsage)
          const after=await rpc('list')
          if(current!==sid)return
          sessions=after.sessions
          if(match()?.saved){
            await transcript()
            if(current!==sid)return
            if(data.answer&&!$('#transcript').textContent.includes(data.answer.trim().slice(0,32))&&!$('#transcript .answer:last-child')){
              stream.replaceChildren(message({role:'assistant',text:data.answer}))
            }
          }else{
            current=''
            draft.value=''
            drafts.set('path:'+s.cwd,data.prompt||'')
            path=s.cwd
          }
          if(current&&current!==sid)return
          render()
          if(data.status==='error'){
            const warn=node('div','issue',data.error||'回复未完成，未自动重发')
            warn.prepend(icon('CircleAlert'))
            if(current){
              stream.replaceChildren(warn)
              $('#history').scrollTop=$('#history').scrollHeight
            }else toast(warn.textContent)
          }else if(data.status==='stopped')toast('已停止回复')
          return
        }
      }
    }catch(e){
      if(watch===id){
        permit.hidden=true
        toast(e.message+'，请刷新会话')
      }
      return
    }
    await new Promise(resolve=>setTimeout(resolve,document.hidden?2500:480))
  }
}
async function sendOrStop(){
  const s=match()
  if(!online||sending||waiting||launching||key)return
  if(s?.turn){
    waiting=true
    syncComposer(s)
    try{await rpc('stop',{sid:s.id,turn:s.turn})}
    finally{waiting=false;syncComposer(match())}
    return
  }
  if(!draft.value.trim()||s?.live||!cli)return
  if(!catalog&&checking&&prefs.chatOptions?.[owner]?.model)return toast('正在核对已选模型，稍后可发送')
  const dir=s?.cwd||path, original=owner
  if(!dir)return
  const trustKey=host+':'+dir
  if(!trusted.has(trustKey)){
    const body=modal('确认工作目录')
    const {model,effort,mode}=settings()
    const web=activeWeb(current,dir,mode[0])
    body.append(node('p','',dir),node('p','',model.name+' · 思考强度：'+effortNames[effort]),
      node('p','',mode[1]+'：'+mode[3]),
      node('p','dim','请确认你信任此目录，且没有其他终端在编辑同一会话。'))
    if(web.length)body.append(node('p','', '已允许：'+web.map(r=>r.domain||'WebSearch').join('、')))
    const actions=node('div','filters'), confirm=button('ArrowUp','确认并发送','',()=>{
      dialog.close()
      if(owner!==original||host+':'+(match()?.cwd||path)!==trustKey)return
      trusted.add(trustKey)
      return sendOrStop()
    })
    confirm.className='primary'
    actions.append(button(null,'取消','',()=>dialog.close()),confirm)
    body.append(actions)
    return
  }
  const text=draft.value
  const config=settings()
  const model=config.model.id, effort=config.effort, mode=config.mode[0]
  const saved=grants.get(current)
  const files=saved?.cwd===dir&&mode==='manual'?saved.files:[]
  const turn=crypto.randomUUID()
  sending=true
  launching=true
  controls()
  try{
    const rules=[...files,...activeWeb(current,dir,mode)]
    const info=await rpc('chat',{sid:current,path:dir,model,effort,mode,grants:rules,text,turn})
    if(info.turn!==turn)throw Error('未确认消息状态，请刷新')
    ++listId
    ++transcriptId
    stopFollowing()
    const item=s||{id:info.sid,title:text.trim().slice(0,70),cwd:info.cwd,saved:false}
    Object.assign(item,{turn,live:true,time:info.time,status:'busy',model,effort,mode})
    sessions=[item,...sessions.filter(q=>q.id!==item.id)]
    if(!s)$('#transcript').replaceChildren()
    current=item.id
    draft.value=''
    drafts.delete(original)
    draftModes.delete(original)
    prefs.chatOptions||={}
    prefs.chatOptions[current]={model,effort,mode,cwd:info.cwd}
    prefs.path=dir
    save()
    render()
    draftSize()
    stream.replaceChildren(message({role:'user',text}))
    $('#history').scrollTop=$('#history').scrollHeight
    follow(item)
  }finally{
    sending=false
    launching=false
    controls()
    draft.focus()
  }
}
document.addEventListener('keydown',e=>{
  if(menu.hidden)return
  if(e.key==='Escape'){menu.hidden=true;draft.focus();return}
  if(!['ArrowDown','ArrowUp'].includes(e.key))return
  const list=[...menu.querySelectorAll('button:enabled')]
  if(!list.length)return
  e.preventDefault()
  const i=list.indexOf(document.activeElement)
  list[(i<0?(e.key==='ArrowDown'?0:list.length-1):(i+(e.key==='ArrowDown'?1:-1)+list.length)%list.length)].focus()
})
document.addEventListener('click',e=>{
  if(e.target.closest('#menu .usageFooter'))return
  if(!menu.hidden&&e.target.closest('[data-action]')?.dataset.action===menu.dataset.kind){
    e.stopPropagation()
  }
  menu.hidden=true
},true)
window.addEventListener('resize',()=>menu.hidden=true)
document.querySelectorAll('.drag').forEach(bar=>{
  bar.onmousedown=e=>{if(!e.target.closest('button')&&e.button===0)post({op:e.detail===2?'zoom':'drag'})}
})
const actions={
  home:()=>home(),search:()=>search(false),running:()=>search(true),refresh,reconnect:connect,
  model:models,effort:efforts,permission:permissions,usage,send:sendOrStop,details:()=>current?copy(match().cwd):browse(),
  browse,sidebar,new:()=>launch('new'),resume,options:()=>options(match(),$('#options')),
  close:()=>dialog.close(),
  detach:()=>{detach();return refresh()},
  terminal:()=>{
    if(!current)return launch('new')
    if(!key||dock.hidden)return resume()
    dock.hidden=true
    chat.classList.remove('full')
    controls()
    return updateLive({key})
  },
  resize:()=>{
    chat.classList.toggle('full')
    fitLater()
    shell?.focus()
    if(!chat.classList.contains('full'))return updateLive({key})
  }
}
document.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>run(actions[b.dataset.action]))
if(innerWidth<610)document.body.classList.add('collapsed')
connect()
