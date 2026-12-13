import {build} from 'esbuild'
import {readFileSync,writeFileSync} from 'node:fs'
const read=file=>readFileSync(file,'utf8')
const font=file=>'data:font/woff2;base64,'+readFileSync('node_modules/'+file+'.woff2').toString('base64')
const fonts=['@fontsource-variable/space-grotesk','@fontsource/ibm-plex-mono']
const license=pkg=>pkg+'\n'+read('node_modules/'+pkg+'/LICENSE')
async function bundle(folder,entry,out){
  const licenses=fonts.map(license).join('\n\n')
  const code=(await build({entryPoints:[folder+'/'+entry+'.js'],bundle:true,write:false,format:'iife',
    minify:true,target:['chrome105','safari16','firefox110'],legalComments:'none'})).outputFiles[0].text
  const css=read(folder+'/'+entry+'.css')
    .replace('SPACE_FONT',font(fonts[0]+'/files/space-grotesk-latin-wght-normal'))
    .replace('MONO_FONT',font(fonts[1]+'/files/ibm-plex-mono-latin-500-normal'))
  const html=read(folder+'/index.html')
    .replace('/*style*/',()=>css)
    .replace('/*script*/',()=>code.replace(/<\/script/gi,'<\\/script'))
    .replace('THIRD_PARTY_LICENSES',()=>licenses.replaceAll('-->','-- >'))
    .replace('MOHAN_PORTRAIT',()=> 'data:image/png;base64,'+readFileSync('sim/assets/c-mohan.png').toString('base64'))
  writeFileSync(out,html)
}
await bundle('sim','ui','index.html')
