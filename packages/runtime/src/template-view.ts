import type { UiDoc } from '@aige/core'
import type { ScreenHost } from './ui-screen'

// The template receives only its own UI documents, explicit input and simulation clock.
// It never receives the editor cookie, a same-origin Window or the editor SDK.
async function templateSource(name:string,host:ScreenHost) {
  if(!/^[a-zA-Z0-9_-]+$/.test(name)) throw Error('Invalid UI template')
  const root = new URL((location.pathname.startsWith('/editor/')?'/project/':'./project/')+'ui/views/'+name+'/',location.href)
  async function read(file:string){
    if(!/^[\w./-]+$/.test(file)||file.includes('..')||file.startsWith('/'))throw Error('Bad UI resource')
    const response=await fetch(new URL(file,root),{cache:'no-cache'})
    if(!response.ok)throw Error(file+' '+response.status)
    return response
  }
  const list=await (await read('view.json')).json() as {styles:string[],markup:string[],scripts:string[],images:Record<string,string>}
  const join=async(files:string[]) => (await Promise.all(files.map(async f=>(await read(f)).text()))).join('\n')
  const [style,markup,script,images]=await Promise.all([join(list.styles),join(list.markup),join(list.scripts),
    Promise.all(Object.entries(list.images).map(async ([f,guid])=>{
      const url=host.urlOf?.(guid)
      if(!url)throw Error('Unknown image '+guid)
      const response=await fetch(url)
      if(!response.ok)throw Error('Missing image '+f)
      const blob=await response.blob()
      const value=await new Promise<string>((ok,no)=>{const r=new FileReader();r.onload=()=>ok(String(r.result));r.onerror=no;r.readAsDataURL(blob)})
      return [f,value] as const
    }))])
  const resources=new Map(images)
  const page='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; media-src data:; base-uri \'none\'"><style>'+style+'</style><body>'+markup+'<script>'+script+'</script></body></html>'
  return page.replace(/\.\/assets\/[-\w.]+/g,s=>resources.get(s.slice(2))??s)
}

export class TemplateView {
  private frame=document.createElement('iframe')
  private name=''
  private page=''
  private docs?:UiDoc[]
  private vars:Record<string,unknown>={}
  private started=false
  private loaded=false
  private time=-1
  private version=0
  private closed=false
  constructor(private el:HTMLDivElement,private host:ScreenHost){
    this.frame.className='aige-template'
    this.frame.setAttribute('sandbox','allow-scripts')
    this.frame.setAttribute('referrerpolicy','no-referrer')
    this.frame.style.cssText='position:absolute;left:0;top:0;border:0;background:transparent;transform-origin:0 0;pointer-events:'+(host.editor?'none':'auto')
    this.el.prepend(this.frame)
    window.addEventListener('message',this.receive)
  }
  private receive=(e:MessageEvent)=>{
    if(!this.frame.contentWindow||e.source!==this.frame.contentWindow||!e.data)return
    if(e.data.type==='template-ready'){this.loaded=true;this.send();return}
    if(!this.host.editor&&e.data.type==='template-event'&&typeof e.data.id==='string'){
      if(e.data.id==='phase'&&typeof e.data.value==='string')this.frame.dataset.phase=e.data.value
      this.host.onClick?.(e.data.id,{item:e.data.value})
    }
  }
  private post(data:unknown){this.frame.contentWindow?.postMessage(data,'*')}
  private send(){
    if(!this.loaded||(!this.host.editor&&!this.vars.viewReady))return
    if(!this.started){
      this.started=true
      this.post({type:'init',page:this.host.editor?this.page:'',docs:this.docs,input:this.vars.viewInput})

    }
  }
  sync(doc:UiDoc,vars:Record<string,unknown>,w:number,h:number,scale:number,x:number,y:number){
    const name=String(doc.vars.viewTemplate)
    const editor=!!this.host.editor
    const docs=editor?(this.docs?.[0]===doc?this.docs:[doc]):this.host.documents?.()??[doc]
    const changed=this.docs!==docs
    this.vars=vars
    this.docs=docs
    if(this.name!==name||editor&&this.page!==doc.name){
      this.started=this.loaded=false
      this.page=doc.name
      this.name=name
      const version=++this.version
      templateSource(name,this.host).then(src=>{if(!this.closed&&version===this.version)this.frame.srcdoc=src})
        .catch(err=>{
          console.error('UI template',err)
          if(!this.closed&&version===this.version)this.frame.srcdoc='<body style="background:#fff;color:#632">界面资源未能加载，请检查山雀资源引用或重新打包。</body>'
        })
    }
    const f=this.frame.style
    f.width=(editor?doc.ref[0]:w)+'px';f.height=(editor?doc.ref[1]:h)+'px'
    f.transform=editor?'translate('+((parseFloat(this.el.style.width)-doc.ref[0])/2)+'px,'+((parseFloat(this.el.style.height)-doc.ref[1])/2)+'px)':
      'translate('+(-x/scale)+'px,'+(-y/scale)+'px) scale('+(1/scale)+')'
    if(changed){
      if(this.started)this.post({type:'layout',docs})
    }
    this.send()
    if(this.started&&!editor&&this.time!==vars.viewTime){
      this.time=Number(vars.viewTime)
      this.post({type:'step',time:this.time})
    }
  }
  dispose(){this.closed=true;window.removeEventListener('message',this.receive);this.frame.remove()}
}
