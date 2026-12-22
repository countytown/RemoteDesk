import fs from 'node:fs'
import {build} from 'esbuild'
const files=(await build({entryPoints:['app.js'],bundle:true,write:false,outfile:'app.js',minify:true,target:'safari16'})).outputFiles
const css=files.find(x=>x.path.endsWith('css')).text
const js=files.find(x=>x.path.endsWith('js')).text
const data=fs.readFileSync('build/RemoteDesk.app/Contents/Resources/icon.png').toString('base64')
const preview=fs.readFileSync('preview.js','utf8')
const html=fs.readFileSync('index.html','utf8')
  .replace("script-src 'self'","script-src 'unsafe-inline'").replace("img-src 'self'","img-src data:")
  .replace('<link rel="stylesheet" href="app.css">',()=>'<style>'+css+'.demo header:after{content:"示例预览";color:#737477;font-size:12px}.demo .collapsed #expand{margin-left:0}</style>')
  .replace('<script defer src="app.js"></script>','')
  .replace('src="icon.png"','src="data:image/png;base64,'+data+'"')
  .replace('</body>',()=>'<script>'+preview+'\n;'+js.replace(/<\/script/gi,'<\\/script')+'</script></body>')
fs.mkdirSync('preview',{recursive:true})
fs.writeFileSync('preview/index.html',html)
