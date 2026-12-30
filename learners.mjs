import {AsyncLocalStorage} from 'node:async_hooks'
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto'
import {chmod,mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {MemoryStore} from './memory.mjs'

// Learners share one Elliot. Each has a name, a place, and their own level and remembered facts.
// They talk either with the access code (on the owner's Claude) or with their own API key.
const COOKIE='elliot_learner'
export const AWAY_MS=90*24*3600*1000   // a learner is forgotten after this long without a visit
export const SKILLS=['Vocabulaire','Grammaire','Compréhension','Expression']
export const cleanName=raw=>{
  const name=String(raw||'').normalize('NFC').trim().replace(/\s+/g,' ')
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'’_-]{1,19}$/u.test(name)?name:null
}
const fold=s=>String(s||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
const sameText=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y)}
const today=ms=>{const d=new Date(ms);return `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`}
// No 0/O or 1/I, since people copy this code by hand to another device.
const ALPHABET='23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const newCode=()=>[...randomBytes(8)].map(b=>ALPHABET[b%32]).join('')
const tidyCode=raw=>String(raw||'').toUpperCase().replace(/[^A-Z0-9]/g,'')

const KEY=/^sk-ant-[\w-]{20,300}$/
export const readKey=req=>{const key=String(req.headers['x-elliot-key']||'').trim();return KEY.test(key)?key:null}
// Listing models costs nothing and tells whether Anthropic accepts the key.
async function checkWithAnthropic(key){
  try{
    const r=await fetch('https://api.anthropic.com/v1/models?limit=1',{headers:{'x-api-key':key,'anthropic-version':'2023-06-01'},signal:AbortSignal.timeout(10000)})
    return r.ok?'ok':[401,403].includes(r.status)?'wrong':'down'
  }catch{return 'down'}
}

class LearnerMemory extends MemoryStore {
  // The model sometimes returns only the skills it worked on, so the others keep their level.
  async setTutor(update={}){
    await this.load()
    const current=this.data.tutor.skills
    const given=Array.isArray(update.skills)?update.skills.filter(s=>s&&typeof s.name==='string'):[]
    const skills=SKILLS.map(name=>{
      const next=given.find(s=>fold(s.name)===fold(name))
      return next?{...next,name}:current.find(s=>s.name===name)
    }).filter(Boolean)
    return super.setTutor({active:update.active,topic:'Anglais',skills})
  }
  async clearTutor(){await super.clearTutor();return this.setTutor({active:true})}
}

// Which learner the current request belongs to. Without one, the owner's own memory is used.
export const learnerScope=new AsyncLocalStorage()
const PERSONAL=new Set(['addMemory','removeMemory','clearMemories','setTutor','clearTutor'])
export function scopedMemory(owner){
  return new Proxy(owner,{get(target,key){
    const learner=learnerScope.getStore()
    if(learner&&key==='snapshot')return async()=>{
      const [shared,own]=await Promise.all([target.snapshot(),learner.memory.snapshot()])
      return {...shared,tutor:own.tutor,memories:own.memories,learnerName:learner.name}
    }
    if(learner&&key==='recordTurn')return learner.recordTurn
    const from=learner&&PERSONAL.has(key)?learner.memory:target
    const value=from[key]
    return typeof value==='function'?value.bind(from):value
  }})
}

const refused=r=>r==='ok'?null:r==='limited'
  ?{status:429,error:'Too many attempts. Try again in 15 minutes.'}
  :{status:403,needCode:true,error:'That code is not right.'}

export class Learners {
  constructor({dir=join(process.cwd(),'work'),now=Date.now,askAnthropic=checkWithAnthropic}={}){
    Object.assign(this,{dir,now,askAnthropic,list:[],memories:new Map(),loading:null,writing:Promise.resolve()})
    this.file=join(dir,'learners.json')
  }
  load(){
    return this.loading??=(async()=>{
      try{
        const raw=JSON.parse(await readFile(this.file,'utf8'))
        if(Array.isArray(raw.learners))this.list=raw.learners.filter(l=>l&&cleanName(l.name)&&/^[0-9a-f-]{36}$/.test(l.id)&&l.secret&&l.code)
        // Before access codes were required, only extra places had used the password.
        for(const l of this.list){if(l.extra)l.access='code';delete l.extra}
        // Places saved before this was recorded belong to the code in use now.
        const untied=this.stamp?this.list.filter(l=>l.access==='code'&&!l.stamp):[]
        for(const l of untied)l.stamp=this.stamp
        if(untied.length)await this.save().catch(()=>{})
      }catch(e){
        if(e.code!=='ENOENT')await rename(this.file,`${this.file}.corrupt.${Date.now()}`).catch(()=>{})
      }
    })()
  }
  save(){
    const text=JSON.stringify({learners:this.list},null,2)
    return this.writing=this.writing.catch(()=>{}).then(async()=>{
      await mkdir(dirname(this.file),{recursive:true})
      const tmp=this.file+'.tmp'
      await writeFile(tmp,text,{mode:0o600});await chmod(tmp,0o600);await rename(tmp,this.file)
    })
  }
  memory(id){
    let m=this.memories.get(id)
    if(!m)this.memories.set(id,m=new LearnerMemory(join(this.dir,'learners',id+'.json')))
    return m
  }
  async forget(gone){
    if(!gone.length)return
    this.list=this.list.filter(l=>!gone.includes(l))
    await this.save()
    for(const {id} of gone){this.memories.delete(id);await rm(join(this.dir,'learners',id+'.json'),{force:true})}
  }
  // Every read goes through here, so learners who stopped coming are forgotten without a timer.
  async current(){
    await this.load()
    await this.forget(this.list.filter(l=>this.now()-l.seenAt>=AWAY_MS))
    return this.list
  }
  async remove(id){
    const found=(await this.current()).find(l=>l.id===id)
    if(found)await this.forget([found])
    return !!found
  }
  scoped(l){
    const stale=l.access==='code'&&this.stamp&&l.stamp!==this.stamp
    return {id:l.id,name:l.name,code:l.code,access:stale?null:l.access||null,memory:this.memory(l.id),recordTurn:async()=>{
      if(!this.list.includes(l))return
      l.turns++
      const day=today(this.now())
      if(l.lastDay!==day){l.lastDay=day;l.days++}
      await this.save()
    }}
  }
  async fromRequest(req,{visit=false}={}){
    const raw=String(req.headers.cookie||'').split(/;\s*/).find(c=>c.startsWith(COOKIE+'='))?.slice(COOKIE.length+1)
    if(!raw)return null
    const [id,secret='']=raw.split('.')
    const l=(await this.current()).find(x=>x.id===id)
    if(!l||!sameText(l.secret,secret))return null
    if(visit&&this.now()-l.seenAt>60000){l.seenAt=this.now();await this.save()}
    return this.scoped(l)
  }
  hadCookie(req){return String(req.headers.cookie||'').includes(COOKIE+'=')}
  cookie(learner,secure){
    const {secret}=this.list.find(l=>l.id===learner.id)
    return `${COOKIE}=${learner.id}.${secret}; Path=/; Max-Age=${AWAY_MS/1000}; HttpOnly;${secure?' Secure;':''} SameSite=Lax`
  }
  // How someone may talk to Elliot: 'code' uses the owner's Claude, 'own' their API key. trusted is the Mac itself.
  // checkCode(match) runs a guess through the caller's attempt limit and answers 'ok', 'wrong' or 'limited'.
  async grant({code,apiKey,trusted=false,checkCode,isPassword}){
    if(trusted)return {access:'code'}
    if(code)return refused(checkCode(()=>isPassword(code)))||{access:'code'}
    if(!apiKey)return {status:403,needCode:true,error:'Enter the access code, or use your own API key.'}
    if(!KEY.test(apiKey))return {status:400,needCode:true,error:'That API key does not look right. It starts with sk-ant-.'}
    const answer=await this.askAnthropic(apiKey)
    if(answer==='down')return {status:502,needCode:true,error:'Could not check the key with Anthropic. Try again.'}
    const no=refused(checkCode(()=>answer==='ok'))
    return no?{...no,...(no.status===403?{error:'Anthropic refused this API key.'}:{})}:{access:'own'}
  }
  async join({name:rawName,code:rawCode,apiKey:rawKey,...how}){
    const name=cleanName(rawName), code=String(rawCode||'').trim(), apiKey=String(rawKey||'').trim()
    if(!name)return {status:400,error:'Choose a name of 2 to 20 letters or numbers.'}
    const taken=(await this.current()).find(l=>fold(l.name)===fold(name))
    const busy={status:409,needCode:true,error:'That name is already taken. If it is you, enter your personal code.'}
    if(taken){
      if(!code)return busy
      const theirs=sameText(tidyCode(code),taken.code)
      const no=refused(how.checkCode(()=>theirs||how.isPassword(code)))
      if(no)return no
      // The access code opens Elliot, but not someone else's progress.
      if(!theirs)return {status:409,needName:true,error:'The access code is right, but this name is already taken. Choose another name, or enter your personal code.'}
      taken.seenAt=this.now();await this.save()
      return {status:200,learner:this.scoped(taken)}
    }
    const given=await this.grant({...how,code,apiKey})
    if(!given.access)return given
    // Someone may have taken the name while the key was being checked. Nothing is awaited from here to the push.
    if(this.list.some(l=>fold(l.name)===fold(name)))return busy
    const l={id:randomUUID(),secret:randomBytes(24).toString('base64url'),code:newCode(),name,access:given.access,stamp:this.stamp,joinedAt:this.now(),seenAt:this.now(),turns:0,days:0,lastDay:''}
    this.list.push(l)
    await this.save()
    const learner=this.scoped(l)
    await learner.memory.setTutor({active:true})
    return {status:200,learner}
  }
  // A learner who already has a name adds the access code or a key.
  async unlock(learner,{code,apiKey,...how}){
    const given=await this.grant({...how,code:String(code||'').trim(),apiKey:String(apiKey||'').trim()})
    const l=this.list.find(x=>x.id===learner.id)
    if(!given.access||!l)return given.access?{status:404,error:'Learner not found'}:given
    l.access=given.access
    l.stamp=this.stamp
    await this.save()
    return {status:200,learner:this.scoped(l)}
  }
  // What everyone may see: names and progress, never facts, codes or conversations. The owner, on the Mac, also gets
  // each personal code, to help a learner whose browser forgot them.
  async board({me=null,owner=false}={}){
    const list=await this.current()
    const rows=await Promise.all(list.map(async l=>{
      const {tutor}=await this.memory(l.id).snapshot()
      const skills=SKILLS.map(name=>({name,level:tutor.skills.find(s=>s.name===name)?.level||0}))
      return {name:l.name,skills,stars:skills.reduce((n,s)=>n+s.level,0),turns:l.turns,days:l.days,you:l.id===me?.id,...(owner?{id:l.id,code:l.code}:{}),joinedAt:l.joinedAt}
    }))
    rows.sort((a,b)=>b.stars-a.stars||b.turns-a.turns||a.joinedAt-b.joinedAt)
    return {learners:rows.map(({joinedAt,...r})=>r)}
  }
}
