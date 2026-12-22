import {chromium} from "playwright-core"
import assert from "node:assert/strict"
const browser=await chromium.launch({channel:"chrome",headless:true})
try {
 const page=await browser.newPage({viewport:{width:1120,height:738}})
 page.setDefaultTimeout(4000)
 const errors=[]
 page.on("pageerror",e=>errors.push(e.message))
 page.on("console",m=>{if(m.type()==='error')console.error(m.text().slice(0,100))})
 await page.addInitScript(()=>{
   const sessions=[
     ['DemoApp','检查使用说明'],['Website','更新导航菜单'],
     ['Utilities','改进日期格式化'],['Website','检查深色主题'],['Utilities','增加命令行帮助']
   ].map(([folder,title],i)=>({cwd:'/workspace/demo/'+folder,title,id:'id-'+i,live:i===1,saved:true,time:Date.now()/1000-4000*i}))
   window.inputs=[]
   window.webkit={messageHandlers:{remoteDesk:{postMessage(msg){
     setTimeout(()=>{
       let result={}
       const {op,id}=msg
       if(op==='connect'){ window.receive({needsSetup:true});return }
       if(op==='setup'){
         window.receive({prefs:{},profile:msg.profile})
         window.receive({ready:'demo-host'})
         return
       }
       if(op==='list')result={sessions,cli:true,home:'/home'}
       if(op==='history')result={items:[{role:'user',text:'帮我看看构建状态'},{role:'assistant',text:'构建已完成。 **待核对** 的条目在下方。\n\n<img src=x onerror=alert(1)><script>alert(1)</script>\n\n~~~python\nprint("ok")\n~~~'}]}
       if(op==='browse')result={path:'/workspace/demo',parent:'/workspace',names:['Utilities','测试目录']}
       if(op==='attach'||op==='new')result={sid:msg.sid||'test-new',key:'tk'}
       if(op==='input')window.inputs.push(msg.text)
       window.receive({id,result})
       if(result.key)window.receive({key:'tk',tty:btoa('Claude Code\r\n> ')})
     },5)
   }}}}
 })
 await page.goto(new URL('build/RemoteDesk.app/Contents/Resources/index.html',import.meta.url).href)
 await page.waitForSelector('#sshAlias')
 assert.equal(await page.locator('#body .primary').isDisabled(),true)
 await page.locator('#sshAlias').fill('-oProxyCommand')
 assert.equal(await page.locator('#body .primary').isDisabled(),true)
 await page.locator('#sshAlias').fill('demo-host')
 await page.locator('#displayName').fill('Demo')
 await page.locator('#defaultDirectory').fill('relative')
 assert.equal(await page.locator('#body .primary').isDisabled(),true)
 await page.locator('#defaultDirectory').fill('~/projects')
 await page.screenshot({path:'build/test-setup.png'})
 await page.locator('#body .primary').click()
 await page.waitForSelector('#recent .list')
 assert.equal(await page.locator('footer b').innerText(),'Demo')
 assert.equal(await page.locator('.project').getAttribute('title'),'/home/projects')
 await page.screenshot({path:'build/test-home.png'})
 await page.locator('#recent .list').first().click()
 await page.waitForSelector('article code')
 assert.equal(await page.locator('article script,article img').count(),0)
 await page.locator('#options').click()
 await page.getByText('置顶',{exact:true}).click()
 await page.waitForSelector('.pin')
 await page.setViewportSize({width:750,height:520})
 await page.screenshot({path:'build/test-small.png'})
 await page.locator('nav [data-action=running]').click()
 await page.locator('#results .list').click()
 await page.locator('#resume').click()
 await page.waitForSelector('.xterm-screen')
 await page.keyboard.type('demo')
 await page.waitForTimeout(150)
 assert.equal(await page.evaluate(()=>inputs.join('')),'demo')
 await page.locator('[data-action=resize]').click()
 await page.locator('[data-action=detach]').click()
 await page.locator('nav [data-action=home]').click()
 await page.locator('.project').click()
 await page.getByText('测试目录',{exact:true}).click()
 await page.locator('#body .primary:enabled').click()
 await page.locator('#terminal').click()
 await page.waitForSelector('.xterm-screen')
 await page.evaluate(()=>window.receive({offline:'测试断开'}))
 assert.equal(await page.locator('#warning').isVisible(),true)
 assert.deepEqual(errors,[])
 const preview=await browser.newPage({viewport:{width:552,height:740}})
 preview.setDefaultTimeout(4500)
 preview.on('pageerror',e=>errors.push(e.message))
 await preview.goto(new URL('preview/index.html',import.meta.url).href)
 await preview.waitForSelector('#recent .list',{timeout:3500})
 await preview.evaluate(()=>{
   window.requests=[]
   const h=window.webkit.messageHandlers.remoteDesk
   const original=h.postMessage
   h.postMessage=m=>{
     if(['decision','chat'].includes(m.op))window.requests.push(structuredClone(m))
     original(m)
   }
 })
 await preview.screenshot({path:'build/test-preview.png'})
 await preview.locator('#recent .list').first().click()
 await preview.waitForSelector('article',{timeout:3500})
 await preview.locator('#model').click()
 await preview.getByText('Opus 5.6',{exact:true}).click()
 await preview.locator('#effort').click()
 await preview.getByText('超高',{exact:true}).click()
 await preview.locator('#permission').click()
 assert.equal(await preview.locator('#menu .pick').count(),5)
 await preview.screenshot({path:'build/test-modes.png'})
 await preview.keyboard.press('Escape')
 await preview.locator('#draft').fill('查看修改')
 await preview.locator('#draft').press('Enter')
 await preview.locator('#body .primary').click()
 await preview.waitForSelector('#approval .plus',{timeout:3500})
 assert.deepEqual(await preview.evaluate(()=>requests.map(r=>[r.model,r.effort,r.mode])),[['opus','xhigh','manual']])
 await preview.screenshot({path:'build/test-approve.png'})
 await preview.getByText('仅允许一次',{exact:true}).click()
 await preview.getByText('已演示确认流程，没有改动真实文件。').waitFor()
 await preview.locator('#usage').click()
 await preview.getByText('248 / 184 tokens',{exact:true}).waitFor()
 await preview.screenshot({path:'build/test-usage.png'})
 await preview.keyboard.press('Escape')
 const send=async text=>{
   await preview.locator('#draft').fill(text)
   await preview.locator('#send').click()
 }
 await send('授权一个文件')
 await preview.locator('#approval .keep').click()
 await preview.locator('#send:not(.stop)').waitFor()
 await send('再次编辑同一文件')
 await preview.getByText('预览已按会话权限完成，未改动真实文件。').waitFor()
 assert.equal(await preview.evaluate(()=>requests.at(-1).grants.length),1)
 await preview.locator('#permission').click()
 await preview.locator('#menu .grant').click()
 await preview.locator('#permission').click()
 await preview.getByText('自动判断',{exact:true}).click()
 await preview.locator('#model').click()
 await preview.getByText('Haiku 4.5',{exact:true}).click()
 assert.equal(await preview.locator('#effort').isDisabled(),true)
 assert.equal(await preview.locator('#permission').getAttribute('data-value'),'manual')
 await preview.locator('#model').click()
 await preview.getByText('Sonnet 5.6',{exact:true}).click()
 await preview.locator('#permission').click()
 await preview.getByText('自动编辑',{exact:true}).click()
 await preview.locator('#effort').click()
 await preview.getByText('高',{exact:true}).click()
 await preview.locator('#draft').fill('再次测试')
 await preview.locator('#send').click()
 await preview.locator('#send.stop').click()
 await preview.getByText('预览已停止。').waitFor()
 assert.deepEqual(await preview.evaluate(()=>{const r=requests.at(-1);return [r.model,r.effort,r.mode,r.grants]}),
   ['sonnet','high','acceptEdits',[]])
 await preview.setViewportSize({width:355,height:630})
 await preview.locator('#effort').click()
 await preview.screenshot({path:'build/test-narrow.png'})
 assert.equal(await preview.evaluate(()=>[...document.querySelectorAll('#menu,.composeTools,.under')].every(e=>
   e.getBoundingClientRect().right<=innerWidth&&e.scrollWidth<=e.clientWidth+1)),true)
 await preview.keyboard.press('Escape')
 await preview.setViewportSize({width:552,height:740})
 await preview.locator('#expand').click()
 await preview.locator('nav [data-action=home]').click()
 assert.equal(await preview.locator('#permission').getAttribute('data-value'),'manual')
 assert.equal(await preview.locator('#effort span').innerText(),'自动')
 await preview.locator('#recent .list').first().click()
 assert.equal(await preview.locator('#permission').getAttribute('data-value'),'acceptEdits')
 assert.equal(await preview.locator('#effort span').innerText(),'高')
 await preview.locator('#expand').click()
 await preview.locator('nav [data-action=home]').click()
 await preview.locator('.project').click()
 await preview.locator('dialog input').fill('~/projects/DemoApp')
 await preview.locator('#body .primary:enabled').click()
 assert.equal(await preview.locator('.project').getAttribute('title'),'~/projects/DemoApp')
 assert.deepEqual(errors,[])
 console.log('UI checks passed')
}finally{await browser.close()}
