import {access,mkdtemp,rm,readFile,writeFile} from 'node:fs/promises'
import {accessSync,constants,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve as resolvePath} from 'node:path'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {createInterface} from 'node:readline'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import * as fr from './languages/fr.mjs'
import * as es from './languages/es.mjs'

const run=promisify(execFile)
const speakBin=fileURLToPath(new URL('./work/speak',import.meta.url))
const playDeviceBin=fileURLToPath(new URL('./work/play_device',import.meta.url))
const preferredVoices=['Daniel','Samantha','Karen','Moira','Tessa','Rishi','Fred','Ralph']

function isExecutableSync(filePath){
  if(!filePath)return false
  try{accessSync(filePath,constants.X_OK);return true}catch{return false}
}

export function isServerTtsAvailable(){
  return process.platform==='darwin'&&(isExecutableSync(speakBin)||isExecutableSync('/usr/bin/say'))
}

// "Français" and "Español" always mean the most natural voice installed for that language: Elliot's own (voice/install.sh), then Apple's Premium, then Enhanced, then standard.
const LANGUAGES=[fr,es]
let nativeVoices={fr:[],es:[]}
// The language Elliot explains in, which the chosen voice decides. Null for an English voice.
export async function voiceLanguage(name){
  const auto=LANGUAGES.find(l=>l.voice===name)
  if(auto)return auto
  await listVoices()
  return LANGUAGES.find(l=>nativeVoices[l.code].includes(name))||null
}

let cachedVoices=null, cachedAt=0
export async function listVoices(){
  // Re-check now and then so a voice downloaded in System Settings is picked up without a restart.
  if(cachedVoices&&Date.now()-cachedAt<60000)return cachedVoices
  cachedAt=Date.now()
  if(process.platform!=='darwin'){
    cachedVoices=['Browser Default']
    return cachedVoices
  }
  try{
    const {stdout}=await run('/usr/bin/say',['-v','?'],{timeout:5000})
    const available=new Set(), found={fr:[],es:[]}
    for(const line of stdout.split('\n')){
      const m=line.match(/^(.+?)\s+en[_-][A-Z]{2}\b/)
      if(m)available.add(m[1].trim())
      // Leave out the old synthetic (Eloquence) voices. macOS adds "(French (France))" or "(Spanish (Spain))" to a name when it has several versions.
      const f=line.match(/^(.+?)\s+((fr|es)[_-][A-Z]{2})\b/)
      const name=f?.[1].replace(/\s*\((?:French|français|Spanish|español)\b.*$/i,'').trim()
      if(name&&!/^(?:Eddy|Flo|Grandma|Grandpa|Jacques|Reed|Rocko|Sandy|Shelley)\b/.test(name)&&!found[f[3]].some(v=>v.name===name))found[f[3]].push({name,region:f[2]})
    }
    const list=preferredVoices.filter(v=>available.has(v))
    if(!list.includes('Daniel'))list.unshift('Daniel')
    const score=(v,l)=>(/premium/i.test(v.name)?4:/enhanced|optimis|mejorad/i.test(v.name)?2:0)+(v.region.endsWith(l.region)?1:0)
    nativeVoices=Object.fromEntries(LANGUAGES.map(l=>[l.code,found[l.code].sort((a,b)=>score(b,l)-score(a,l)).map(v=>v.name)]))
    cachedVoices=[...list,...LANGUAGES.flatMap(l=>nativeVoices[l.code].length?[l.voice,...nativeVoices[l.code]]:[])]
  }catch{
    cachedVoices=['Daniel']
  }
  return cachedVoices
}

export function pcm16ToWav(pcmBuffer,sampleRate=22050,channels=1){
  const header=Buffer.alloc(44)
  const byteRate=sampleRate*channels*2
  header.write('RIFF',0,'ascii')
  header.writeUInt32LE(36+pcmBuffer.length,4)
  header.write('WAVE',8,'ascii')
  header.write('fmt ',12,'ascii')
  header.writeUInt32LE(16,16)
  header.writeUInt16LE(1,20) // PCM
  header.writeUInt16LE(channels,22)
  header.writeUInt32LE(sampleRate,24)
  header.writeUInt32LE(byteRate,28)
  header.writeUInt16LE(channels*2,32)
  header.writeUInt16LE(16,34)
  header.write('data',36,'ascii')
  header.writeUInt32LE(pcmBuffer.length,40)
  return Buffer.concat([header,pcmBuffer])
}

// Elliot's natural voices, run on this computer (voice/install.sh): Paul first, then Supertonic if Paul is missing or fails. Each speaks every language of the lessons.
// Both use the same Python; Paul's libraries and models sit in their own folder, so either can be installed or removed alone.
const naturalDir=resolvePath(process.env.ELLIOT_VOICE_DIR||fileURLToPath(new URL('./work/voice',import.meta.url)))
const naturalPython=join(naturalDir,'venv/bin/python')
const paulDir=join(naturalDir,'paul')
// ELLIOT_VOICE can be off, or the name of a Supertonic voice (M1, F2…) to use instead of Paul.
const wantsPaul=()=>/^(?:paul)?$/i.test(process.env.ELLIOT_VOICE||'')
export const isNaturalVoiceAvailable=()=>isExecutableSync(naturalPython)&&process.env.ELLIOT_VOICE!=='off'

// “Quoted” phrases in a French or Spanish line are English.
export function speechParts(line,language=fr){
  const sound=text=>language.sounds.reduce((t,[word,heard])=>t.replace(word,heard),text)
  return line.split(/(“[^”]+”)/).filter(p=>/[\p{L}\p{N}]/u.test(p)).map(p=>p.startsWith('“')?{lang:'en',text:p.slice(1,-1).trim()}:{lang:language.code,text:sound(p.replace(/^[\s.,;:!?…]+/,'').trim())})
}

class NaturalSpeaker {
  constructor(worker,env,installed){
    this.worker=fileURLToPath(new URL(worker,import.meta.url));this.env=env;this.installed=installed
    this.proc=null;this.ready=null;this.pending=new Map();this.retryAt=0
  }

  ensure(){
    if(this.ready)return this.ready
    if(!isNaturalVoiceAvailable()||!this.installed()||Date.now()<this.retryAt)return Promise.resolve(false)
    const proc=spawn(naturalPython,[this.worker],{stdio:['pipe','pipe','ignore'],env:{...process.env,...this.env()}})
    this.proc=proc
    this.ready=new Promise(resolve=>{
      const timer=setTimeout(()=>this.reset(proc),40000)
      const settle=ok=>{clearTimeout(timer);resolve(ok)}
      createInterface({input:proc.stdout}).on('line',line=>{
        let msg
        try{msg=JSON.parse(line)}catch{return}
        if(msg.ready)return settle(true)
        const job=this.pending.get(msg.id)
        if(!job)return
        clearTimeout(job.timer)
        this.pending.delete(msg.id)
        if(msg.pcmBase64)job.resolve({sampleRate:msg.sampleRate,pcm:Buffer.from(msg.pcmBase64,'base64')})
        else job.reject(new Error(msg.error||'Natural voice failed'))
      })
      const gone=()=>{settle(false);this.reset(proc)}
      proc.stdin.on('error',()=>{})
      proc.once('error',gone)
      // Never keep the app open just for the voice.
      proc.unref();proc.stdin.unref?.();proc.stdout.unref?.()
      proc.once('exit',gone)
    })
    return this.ready
  }

  reset(proc=this.proc){
    if(!proc||proc!==this.proc)return
    this.proc=null;this.ready=null;this.retryAt=Date.now()+30000
    proc.kill('SIGTERM')
    for(const job of this.pending.values()){clearTimeout(job.timer);job.reject(new Error('Natural voice stopped'))}
    this.pending.clear()
  }

  async speak(parts){
    if(!parts.length||!await this.ensure()||!this.proc)return null
    const id=randomUUID().slice(0,8), proc=this.proc
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.reset(proc),25000)
      this.pending.set(id,{resolve,reject,timer})
      proc.stdin.write(JSON.stringify({id,parts})+'\n')
    })
  }
}
const naturalSpeakers=[
  ['paul',new NaturalSpeaker('./voice/paul.py',()=>({PYTHONPATH:join(paulDir,'lib'),HF_HOME:join(paulDir,'model'),PYTHONDONTWRITEBYTECODE:'1'}),()=>wantsPaul()&&existsSync(join(paulDir,'lib/pocket_tts')))],
  ['supertonic',new NaturalSpeaker('./voice/worker.py',()=>({SUPERTONIC_CACHE_DIR:join(naturalDir,'model'),ELLIOT_VOICE:wantsPaul()?'':process.env.ELLIOT_VOICE}),()=>existsSync(join(naturalDir,'model')))]
]

// Persistent warm Swift AVSpeechSynthesizer worker (~35ms per line vs ~500-850ms for /usr/bin/say)
class FastSpeaker {
  constructor(){
    this.proc=null
    this.ready=null
    this.pending=new Map()
    this.unavailable=false
  }

  async ensure(){
    if(this.unavailable)return false
    if(this.ready)return this.ready
    try{
      await access(speakBin,constants.X_OK)
    }catch{
      this.unavailable=true
      return false
    }
    this.ready=new Promise(resolve=>{
      const proc=spawn(speakBin,[],{stdio:['pipe','pipe','ignore']})
      this.proc=proc
      let settled=false
      const timer=setTimeout(()=>{
        if(!settled){settled=true;this.reset(new Error('Swift TTS warmup timed out'));resolve(false)}
      },10000)

      createInterface({input:proc.stdout}).on('line',line=>{
        let msg
        try{msg=JSON.parse(line)}catch{return}
        if(msg.ready){
          if(!settled){settled=true;clearTimeout(timer);resolve(true)}
          return
        }
        const job=this.pending.get(msg.id)
        if(!job)return
        clearTimeout(job.timer)
        this.pending.delete(msg.id)
        if(msg.error||!msg.pcmBase64)job.reject(new Error(msg.error||'TTS failed'))
        else job.resolve({sampleRate:msg.sampleRate||22050,pcm:Buffer.from(msg.pcmBase64,'base64')})
      })

      const onExit=()=>{
        if(!settled){settled=true;clearTimeout(timer);resolve(false)}
        this.reset(new Error('Swift TTS exited'))
      }
      proc.once('error',onExit)
      proc.once('exit',onExit)
    })
    return this.ready
  }

  reset(err){
    try{this.proc?.kill('SIGTERM')}catch{}
    this.proc=null
    this.ready=null
    for(const job of this.pending.values()){clearTimeout(job.timer);job.reject(err)}
    this.pending.clear()
  }

  async speak(text,voiceName){
    const ok=await this.ensure()
    if(!ok||!this.proc?.stdin.writable)return null
    const id=randomUUID().slice(0,8)
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('Swift TTS timed out'))},10000)
      this.pending.set(id,{resolve,reject,timer})
      try{
        this.proc.stdin.write(JSON.stringify({id,text,voice:voiceName,rate:0.53})+'\n')
      }catch(e){
        clearTimeout(timer);this.pending.delete(id);reject(e)
      }
    })
  }

  close(){
    this.reset(new Error('Closed'))
  }
}

const fastSpeaker=new FastSpeaker()
// What the last spoken line came from and how loud it was, to tell a silent server from a silent phone. Never the words.
let lastVoice=null
export const voiceStatus=()=>lastVoice
const loudness=pcm=>{let peak=0;for(let i=0;i+1<pcm.length;i+=2)peak=Math.max(peak,Math.abs(pcm.readInt16LE(i)));return Number((peak/32768).toFixed(2))}
function heard(engine,pcm,since){
  const level=loudness(pcm)
  lastVoice={engine,level,seconds:Number(((Date.now()-since)/1000).toFixed(1)),at:new Date().toISOString()}
  return level>.01
}
export function warmupVoice(){
  if(process.platform==='darwin')voice('Bonjour !','Français').catch(()=>{})
  else if(isNaturalVoiceAvailable())voice('Bonjour !','Français').catch(()=>{})
}
export function shutdownVoice(){for(const [,speaker] of naturalSpeakers)speaker.reset();fastSpeaker.close();stopDevicePlayback()}

// Optional warm macOS CoreAudio output daemon for routing TTS to virtual audio devices (e.g. BlackHole 16ch)
let warmPlayer=null
let warmDevice=''
let warmReady=null
const pendingWavFiles=new Map()

export function isPlayDeviceAvailable(){
  return process.platform==='darwin'&&isExecutableSync(playDeviceBin)
}

function cleanupPendingWavs(){
  for(const [id,wavPath] of pendingWavFiles){
    pendingWavFiles.delete(id)
    rm(wavPath,{force:true}).catch(()=>{})
  }
}

export function stopDevicePlayback(){
  if(warmPlayer?.stdin?.writable){
    try{warmPlayer.stdin.write('{"stop":true}\n')}catch{}
  }
  cleanupPendingWavs()
}

function killWarmPlayer(){
  try{warmPlayer?.kill('SIGTERM')}catch{}
  warmPlayer=null;warmDevice='';warmReady=null
  cleanupPendingWavs()
}

async function ensureWarmPlayer(device){
  if(warmPlayer&&warmDevice===device&&warmReady)return warmReady
  if(warmPlayer&&warmDevice!==device)killWarmPlayer()
  await access(playDeviceBin,constants.X_OK)
  warmDevice=device
  warmReady=new Promise((resolve,reject)=>{
    const proc=spawn(playDeviceBin,[device],{stdio:['pipe','pipe','pipe']})
    warmPlayer=proc
    proc.stderr?.resume()
    let settled=false
    const timer=setTimeout(()=>{
      if(!settled){settled=true;killWarmPlayer();reject(new Error('Warm CoreAudio player timed out'))}
    },8000)
    createInterface({input:proc.stdout}).on('line',line=>{
      let msg
      try{msg=JSON.parse(line)}catch{return}
      if(msg.ready&&!settled){settled=true;clearTimeout(timer);resolve(true)}
      if(msg.id&&(msg.done||msg.error)){
        const wavPath=pendingWavFiles.get(msg.id)
        if(wavPath){
          pendingWavFiles.delete(msg.id)
          rm(wavPath,{force:true}).catch(()=>{})
        }
      }
    })
    proc.once('error',err=>{if(!settled){settled=true;clearTimeout(timer);reject(err)};killWarmPlayer()})
    proc.once('exit',()=>{if(!settled){settled=true;clearTimeout(timer);reject(new Error('Warm CoreAudio player exited'))};killWarmPlayer()})
  })
  return warmReady
}

export async function playToDevice(wavBase64,deviceName){
  const dev=String(deviceName||'').replace(/\s*\((?:Virtual|CoreAudio)\)\s*$/i,'').trim()
  if(!/^[A-Za-z0-9 ._()-]{1,80}$/.test(dev))throw new Error('Invalid audio output device name.')
  if(typeof wavBase64!=='string'||!wavBase64||wavBase64.length>5_600_000)throw new Error('Invalid WAV audio payload.')
  const wav=Buffer.from(wavBase64,'base64')
  if(wav.length<44)throw new Error('Empty WAV payload.')
  await ensureWarmPlayer(dev)
  const id=randomUUID().slice(0,8)
  const wavPath=join(tmpdir(),`meeb-play-${id}.wav`)
  await writeFile(wavPath,wav)
  pendingWavFiles.set(id,wavPath)
  try{
    warmPlayer.stdin.write(JSON.stringify({id,wavPath})+'\n')
  }catch(err){
    pendingWavFiles.delete(id)
    rm(wavPath,{force:true}).catch(()=>{})
    throw err
  }
  return {ok:true,device:dev,bytes:wav.length,warm:true}
}

// Pure-JS text-to-viseme cue estimator for browser Web Speech API fallback.
export function estimateCues(line){
  const clean=String(line||'').replace(/[\[\]\x00-\x1f]/g,' ').trim()
  if(!clean)return [{start:0,end:0.1,value:'X'}]
  const cues=[]
  let t=0
  const push=(value,dur)=>{
    const end=t+dur
    const prev=cues.at(-1)
    if(prev&&prev.value===value)prev.end=Number(end.toFixed(2))
    else cues.push({start:Number(t.toFixed(2)),end:Number(end.toFixed(2)),value})
    t=end
  }
  for(const ch of clean.toLowerCase()){
    if(ch==='.'||ch==='!'||ch==='?'){push('X',0.22);continue}
    if(ch===','||ch===';'||ch===':'||ch==='—'||ch==='-'){push('X',0.12);continue}
    if(/\s/.test(ch)){push('X',0.04);continue}
    if(ch==='p'||ch==='b'||ch==='m'){push('A',0.06);continue}
    if(ch==='f'||ch==='v'){push('G',0.065);continue}
    if(ch==='l'||ch==='r'){push('H',0.065);continue}
    if(ch==='w'||ch==='u'||ch==='q'){push('F',0.07);continue}
    if(ch==='o'){push('E',0.075);continue}
    if(ch==='a'){push('D',0.08);continue}
    if(ch==='e'||ch==='i'||ch==='y'){push('C',0.07);continue}
    if(/[a-z0-9]/.test(ch)){push('B',0.06);continue}
  }
  if(!cues.length)return [{start:0,end:0.1,value:'X'}]
  if(cues.at(-1).value!=='X')push('X',0.08)
  return cues
}

export function fastMouthCues(wavBuffer){
  if(!Buffer.isBuffer(wavBuffer)||wavBuffer.length<44)return [{start:0,end:0.1,value:'X'}]
  let sampleRate=22050, channels=1, dataStart=44, dataSize=wavBuffer.length-44
  if(wavBuffer.toString('ascii',0,4)==='RIFF'&&wavBuffer.toString('ascii',8,12)==='WAVE'){
    let offset=12
    while(offset+8<=wavBuffer.length){
      const id=wavBuffer.toString('ascii',offset,offset+4)
      const size=wavBuffer.readUInt32LE(offset+4)
      const next=offset+8+size+(size%2)
      if(id==='fmt '&&offset+16<=wavBuffer.length){
        channels=Math.max(1,wavBuffer.readUInt16LE(offset+10))
        sampleRate=Math.max(8000,wavBuffer.readUInt32LE(offset+12))
      }else if(id==='data'){
        dataStart=offset+8
        dataSize=Math.min(size,wavBuffer.length-dataStart)
        break
      }
      if(next<=offset)break
      offset=next
    }
  }
  const stride=channels*2
  const totalFrames=Math.floor(dataSize/stride)
  if(totalFrames<=0)return [{start:0,end:0.1,value:'X'}]
  const winFrames=Math.max(1,Math.round(sampleRate*0.04))
  const windows=[]
  let peak=0.04
  for(let startFrame=0;startFrame<totalFrames;startFrame+=winFrames){
    const count=Math.min(winFrames,totalFrames-startFrame)
    let sumSq=0, crossings=0, prev=0
    for(let i=0;i<count;i++){
      const sample=wavBuffer.readInt16LE(dataStart+(startFrame+i)*stride)/32768
      sumSq+=sample*sample
      if(i>0&&((sample>=0)!==(prev>=0)))crossings++
      prev=sample
    }
    const rms=Math.sqrt(sumSq/count)
    if(rms>peak)peak=rms
    windows.push({
      start:startFrame/sampleRate,
      end:(startFrame+count)/sampleRate,
      rms,
      zcr:crossings/count
    })
  }
  const cues=[]
  for(let i=0;i<windows.length;i++){
    const w=windows[i]
    const e=w.rms/peak
    let value='X'
    if(w.rms>=0.012&&e>=0.09){
      if(e<0.22)value=w.zcr>0.14?'F':'A'
      else if(e<0.44)value=w.zcr>0.16?'F':w.zcr>0.09?'B':'G'
      else if(e<0.68)value=w.zcr>0.11?'C':(i%2?'H':'E')
      else value=w.zcr>0.09?'E':'D'
    }
    const prev=cues.at(-1)
    if(prev&&prev.value===value)prev.end=Number(w.end.toFixed(2))
    else cues.push({start:Number(w.start.toFixed(2)),end:Number(w.end.toFixed(2)),value})
  }
  return cues.length?cues:[{start:0,end:Number((totalFrames/sampleRate).toFixed(2)),value:'X'}]
}

function wavPcm(wav){
  let rate=22050
  for(let at=12;at+8<=wav.length;){
    const id=wav.toString('ascii',at,at+4), size=wav.readUInt32LE(at+4)
    if(id==='fmt ')rate=wav.readUInt32LE(at+12)
    if(id==='data')return {rate,pcm:wav.subarray(at+8,Math.min(wav.length,at+8+size))}
    at+=8+size+(size%2)
  }
  return {rate,pcm:Buffer.alloc(0)}
}

// In a French or Spanish line, phrases in “curly quotes” are English: read them with an English voice and join the clips.
async function bilingualVoice(line,speaker,options){
  const parts=line.split(/(“[^”]+”)/).filter(p=>/[\p{L}\p{N}]/u.test(p))
  const clips=[]
  for(const part of parts){
    const english=part.startsWith('“')
    const clip=await voice(english?part.slice(1,-1):part,english?'Daniel':speaker,options)
    clips.push(wavPcm(Buffer.from(clip.audio,'base64')))
  }
  const rate=clips[0].rate
  if(clips.some(c=>c.rate!==rate))throw new Error('Voices use different sample rates.')
  const gap=Buffer.alloc(Math.round(rate*.12)*2)
  const wav=pcm16ToWav(Buffer.concat(clips.flatMap((c,i)=>i?[gap,c.pcm]:[c.pcm])),rate,1)
  const mouthCues=fastMouthCues(wav)
  return {audio:wav.toString('base64'),mouthCues,cues:mouthCues,voice:speaker}
}

export async function voice(line,speaker='Daniel',{lipSync='fast'}={}){
  const cleanLine=String(line||'').replace(/[\[\]\x00-\x1f]/g,' ').trim()
  // Some models write straight quotes instead of curly ones.
  const quoted=cleanLine.replace(/"([^"]+)"/g,'“$1”')
  const auto=LANGUAGES.find(l=>l.voice===speaker), since=Date.now()
  if(auto)for(const [engine,natural] of naturalSpeakers){
    try{
      const spoken=await natural.speak(speechParts(quoted,auto))
      // A silent clip counts as a failure, so the next voice takes over, down to those built into macOS.
      if(spoken?.pcm.length&&heard(engine,spoken.pcm,since)){
        const wav=pcm16ToWav(spoken.pcm,spoken.sampleRate,1), mouthCues=fastMouthCues(wav)
        return {audio:wav.toString('base64'),mouthCues,cues:mouthCues,voice:speaker}
      }
    }catch{}
  }
  if(/“[^”]*\p{L}[^”]*”/u.test(quoted)&&isServerTtsAvailable()&&await voiceLanguage(speaker)){
    try{return await bilingualVoice(quoted,speaker,{lipSync})}catch{}
  }
  if(!isServerTtsAvailable()){
    const cues=estimateCues(cleanLine)
    return {fallback:'browser',line:cleanLine,cues,mouthCues:cues}
  }
  const voices=await listVoices()
  const chosen=auto?(nativeVoices[auto.code][0]||'Daniel'):voices.includes(speaker)?speaker:'Daniel'
  const rhubarbBin=typeof process.env.RHUBARB_BIN==='string'?process.env.RHUBARB_BIN.trim():''

  // Fast path: persistent warm Swift AVSpeechSynthesizer (~35ms)
  if(lipSync!=='rhubarb'||!rhubarbBin){
    try{
      const fast=await fastSpeaker.speak(cleanLine,chosen)
      if(fast&&fast.pcm.length>0&&heard('macos',fast.pcm,since)){
        const wavBytes=pcm16ToWav(fast.pcm,fast.sampleRate,1)
        const mouthCues=fastMouthCues(wavBytes)
        return {audio:wavBytes.toString('base64'),mouthCues,cues:mouthCues,voice:chosen}
      }
    }catch{}
  }

  // Fallback path: macOS /usr/bin/say
  const directory=await mkdtemp(join(tmpdir(),'meeb-'))
  try{
    const wav=join(directory,'line.wav')
    const task=run('/usr/bin/say',['-v',chosen,'-r','172','-o',wav,'--file-format=WAVE','--data-format=LEI16@22050'],{timeout:10000})
    task.child.stdin.on('error',()=>{})
    task.child.stdin.end(cleanLine)
    await task
    const wavBytes=await readFile(wav)
    heard('say',wavPcm(wavBytes).pcm,since)
    let mouthCues
    if(lipSync==='rhubarb'&&rhubarbBin){
      try{
        const {stdout}=await run(rhubarbBin,['-q','-f','json','--threads','4','--extendedShapes','GHX','-r','phonetic',wav],{timeout:18000})
        mouthCues=JSON.parse(stdout).mouthCues
      }catch{
        mouthCues=fastMouthCues(wavBytes)
      }
    }else{
      mouthCues=fastMouthCues(wavBytes)
    }
    return {audio:wavBytes.toString('base64'),mouthCues,cues:mouthCues,voice:chosen}
  }finally{await rm(directory,{recursive:true,force:true})}
}
