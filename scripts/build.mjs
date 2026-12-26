import {build} from 'esbuild'
import {mkdir,copyFile,writeFile} from 'node:fs/promises'
import {PNG} from 'pngjs'
await mkdir('dist',{recursive:true})
await build({entryPoints:{worker:'src/background/index.ts',panel:'src/panel/index.ts',audio:'src/audio.ts',content:'src/content/index.ts'},bundle:true,platform:'browser',format:'iife',target:'chrome120',charset:'utf8',outdir:'dist',legalComments:'none',logLevel:'info'})
for(const [from,to] of [['manifest.json','manifest.json'],['src/panel/panel.html','panel.html'],['src/panel/panel.css','panel.css']])await copyFile(from,'dist/'+to)
await writeFile('dist/audio.html','<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>本地提醒</title><script src="audio.js"></script></html>')
// 小尺寸标志使用分层的白色芯片图形。
for(const size of [16,48,128]){
  const png=new PNG({width:size,height:size})
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const i=(size*y+x)*4
    const u=(x+.5)/size,v=(y+.5)/size,dx=Math.abs(u-.5),dy=Math.abs(v-.5)
    const a=Math.hypot(Math.max(dx-.27,0),Math.max(dy-.27,0))<.22
    const layer=(dx<.32&&Math.abs(v-.37)+dx*.5<.16)||[.53,.67].some(h=>dx<.31&&Math.abs(v-h-dx*.48)<.04)
    png.data.set(layer?[255,255,255,255]:[112-45*v,90-40*v,229-38*v,a?255:0],i)
  }
  await writeFile('dist/icon'+size+'.png',PNG.sync.write(png))
}
