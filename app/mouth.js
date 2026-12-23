import * as T from './vendor/three/build/three.module.min.js'
import {splitSpeech} from './actions.js'

const opennessMap={X:0,A:.08,B:.35,G:.42,C:.65,E:.72,F:.62,H:.58,D:1}
export function cueOpenness(cue){return opennessMap[cue]??0}

// Cut only the opening from the original skin, in exact rest-pose model coordinates.
// Supports both quantized Meshopt GLBs (via uRestMatrix) and uncompressed GLBs,
// and computes rimZ dynamically from the loaded pose JSON (Male ~0.174, Female ~0.199).
export async function createMouth(model,profileArg,posesPath){
  const profile=profileArg||await (await fetch('/character.json')).json()
  const isHuman=profile.human===true||(profile.human!==false&&(profile.head==='meebits_head_male'||profile.head==='meebits_head_female'))
  if(!isHuman)return ()=>{}
  const poses=await (await fetch(posesPath||`/poses/${profile.id}.json`)).json()
  const skin=model.getObjectByName(profile.head)
  if(!skin?.isSkinnedMesh)throw Error('Missing head mesh for Meebit #'+profile.id)
  const bone=model.getObjectByName('head')
  if(!bone)throw Error('Missing head bone for Meebit #'+profile.id)

  model.updateMatrixWorld(true)
  const headIdx=skin.skeleton?.bones?skin.skeleton.bones.indexOf(bone):-1
  const restMatrix=headIdx>=0
    ? bone.matrixWorld.clone().multiply(skin.skeleton.boneInverses[headIdx]).multiply(skin.bindMatrix)
    : skin.matrixWorld.clone()
  const inverse=bone.matrixWorld.clone().invert()

  let maxZ=-Infinity
  for(const [cue,parts] of Object.entries(poses)){
    if(cue==='A')continue
    for(const p of parts?.MeebitMouth_Interior2||[]){
      if(typeof p[2]==='number'&&p[2]>maxZ)maxZ=p[2]
    }
  }
  const rimZ=Number.isFinite(maxZ)?maxZ-0.001:0.174

  const opening={value:new T.Vector4(0,0,0,0)}
  const uRestMatrix={value:restMatrix}
  const uRimZ={value:rimZ}
  const skinMaterial=skin.material.clone()
  skinMaterial.customProgramCacheKey=()=>'meebit-mouth-'+profile.id
  skinMaterial.onBeforeCompile=s=>{
    s.uniforms.opening=opening
    s.uniforms.uRestMatrix=uRestMatrix
    s.uniforms.uRimZ=uRimZ
    s.vertexShader='uniform mat4 uRestMatrix;\nvarying vec3 restPoint;\n'+s.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\nrestPoint = (uRestMatrix * vec4(position, 1.0)).xyz;'
    )
    s.fragmentShader='uniform vec4 opening;\nuniform float uRimZ;\nvarying vec3 restPoint;\n'+s.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
      if (restPoint.z > uRimZ && restPoint.x > opening.x && restPoint.x < opening.y &&
          restPoint.y > opening.z && restPoint.y < opening.w) discard;`
    )
  }
  skin.material=skinMaterial

  const shapes={}
  for(const [cue,parts] of Object.entries(poses)){
    if(cue==='A')continue
    const group=new T.Group()
    for(const [name,points] of Object.entries(parts)){
      const geo=new T.BufferGeometry()
      geo.setAttribute('position',new T.Float32BufferAttribute(points.flat(),3))
      geo.computeVertexNormals();geo.applyMatrix4(inverse)
      const color=name.includes('Teeth')?0xfff5df:name.includes('Tongue')?0xe86270:0x3a101b
      const mesh=new T.Mesh(geo,new T.MeshStandardMaterial({color,side:T.DoubleSide}))
      group.add(mesh)
    }
    const rim=(parts.MeebitMouth_Interior2||[]).filter(p=>p[2]>rimZ)
    if(!rim.length)throw Error('No mouth opening for cue '+cue)
    const xs=rim.map(p=>p[0]),ys=rim.map(p=>p[1])
    const rect=new T.Vector4(Math.min(...xs),Math.max(...xs),Math.min(...ys),Math.max(...ys))
    group.visible=false;bone.add(group)
    shapes[cue]={group,rect}
  }
  let previous
  return function setShape(cue){
    const current=shapes[cue]
    if(previous===current)return
    if(previous)previous.group.visible=false
    if(current){current.group.visible=true;opening.value.copy(current.rect)}
    else opening.value.set(0,0,0,0)
    previous=current
  }
}

// In the course, Elliot's voice plays through one ordinary audio player, not the Web Audio engine.
// On iPhone, a player that has been started once by a tap may be started again by the page at any time,
// also after the microphone was used; a Web Audio output may not, which left him silent.
const course=()=>typeof document!=='undefined'&&document.body.classList.contains('learn')
let player=null, unlocked=false, micOpen=false
// A moment of silence, to start the player with.
const SILENCE='data:audio/wav;base64,UklGRkQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
export const canPlay=()=>unlocked

// The course is a plain player (full loudspeaker quality, audible with the silent switch on),
// except for the few seconds in which the button is held. Nothing is spoken while the microphone is open.
function setSession(){
  const kind=micOpen?'play-and-record':'playback'
  if(session&&session.type!==kind)try{session.type=kind}catch{}
}
export function microphoneOpening(){micOpen=true;player?.pause();setSession()}
export function microphoneClosed(){micOpen=false;setSession()}

// Browsers only let a page make sound after a tap. This starts the player once, inside that tap; afterwards canPlay() is true.
function unlockPlayer(){
  setSession()
  if(unlocked||typeof Audio==='undefined')return Promise.resolve()
  if(!player){player=new Audio();player.preload='auto';player.setAttribute('playsinline','')}
  const mine=player
  if(!mine.src.startsWith('data:'))mine.src=SILENCE
  // Every tap tries again: an earlier try may have come too early to count as a tap.
  const tried=mine.play().then(()=>{unlocked=true;if(mine.src.startsWith('data:'))mine.pause()},()=>{})
  return Promise.race([tried,pauseFor(900)])
}

// How long a recording is, from the sizes written in the file itself.
function wavSeconds(bytes){
  const view=new DataView(bytes.buffer)
  let perSecond=0
  for(let at=12;at+8<=bytes.length;){
    const name=String.fromCharCode(...bytes.subarray(at,at+4)), size=view.getUint32(at+4,true)
    if(name==='fmt ')perSecond=view.getUint32(at+16,true)
    if(name==='data')return perSecond?Math.min(size,bytes.length-at-8)/perSecond:0
    at+=8+size+size%2
  }
  return 0
}

let audio, masterGain, sinkDest=null, sinkEl=null, sinkMode='default', sinkError='', serverOutputDevice=''
let currentVoice='Daniel'
let outputSinkId=''
export function setVoice(name){if(name)currentVoice=name}
export function getVoice(){return currentVoice}
export function getOutputInfo(){return {deviceId:outputSinkId,deviceName:serverOutputDevice,mode:sinkMode,error:sinkError}}

function connectToDefault(){
  if(!audio||!masterGain)return
  try{masterGain.disconnect()}catch{}
  if(sinkEl){try{sinkEl.pause();sinkEl.srcObject=null}catch{}}
  masterGain.gain.value=1.0
  masterGain.connect(audio.destination)
  sinkMode='default'
  serverOutputDevice=''
}

export function setDuck(ducked){
  if(!audio||!masterGain||sinkMode==='coreaudio')return
  try{
    const now=audio.currentTime
    masterGain.gain.cancelScheduledValues(now)
    masterGain.gain.setValueAtTime(masterGain.gain.value,now)
    masterGain.gain.linearRampToValueAtTime(ducked?0.18:1.0,now+(ducked?0.06:0.12))
  }catch{}
}

export async function setOutputDevice(deviceId='',deviceLabel='',{preferCoreAudio=false}={}){
  outputSinkId=deviceId||''
  sinkError=''
  await unlock()
  if(!audio||!masterGain){sinkError='AudioContext unavailable';return false}
  if(!outputSinkId){
    if(typeof audio.setSinkId==='function'){try{await audio.setSinkId('')}catch{}}
    connectToDefault()
    return true
  }
  const cleanLabel=String(deviceLabel||'').replace(/\s*\((?:Virtual|CoreAudio)\)\s*$/i,'').trim()
  if(outputSinkId.startsWith('coreaudio:')||(preferCoreAudio&&/blackhole|loopback|vb-cable|virtual/i.test(cleanLabel))){
    connectToDefault()
    masterGain.gain.value=0.0
    serverOutputDevice=outputSinkId.startsWith('coreaudio:')?outputSinkId.slice('coreaudio:'.length):cleanLabel
    sinkMode='coreaudio'
    return true
  }
  try{
    if(!sinkDest)sinkDest=audio.createMediaStreamDestination()
    if(!sinkEl){
      sinkEl=document.createElement('audio')
      sinkEl.autoplay=true
      sinkEl.playsInline=true
    }
    if(typeof sinkEl.setSinkId==='function'){
      try{masterGain.disconnect()}catch{}
      if(typeof audio.setSinkId==='function'){try{await audio.setSinkId('')}catch{}}
      masterGain.gain.value=1.0
      masterGain.connect(sinkDest)
      sinkEl.srcObject=sinkDest.stream
      await sinkEl.setSinkId(outputSinkId)
      await sinkEl.play().catch(()=>{})
      sinkMode='element'
      serverOutputDevice=''
      return true
    }
  }catch(err){
    sinkError=err?.message||String(err)
  }
  if(typeof audio.setSinkId==='function'){
    try{
      connectToDefault()
      await audio.setSinkId(outputSinkId)
      sinkMode='context'
      sinkError=''
      serverOutputDevice=''
      return true
    }catch(err){
      sinkError=err?.message||String(err)
    }
  }
  connectToDefault()
  return false
}

// iPhone and Safari: opening the microphone can leave the sound output interrupted, or running but silent.
const session=typeof navigator!=='undefined'?navigator.audioSession:null
let outputStale=false
export function microphoneOpened(){if(session)outputStale=true}
const pauseFor=ms=>new Promise(r=>setTimeout(r,ms))
// Elliot waits for the answer to the microphone question: iPhones silence a page while they ask it.
async function microphoneSettled(){
  for(let i=0;i<600&&document.body.dataset.mic==='opening';i++)await pauseFor(100)
}

function createOutput(){
  const context=new AudioContext(), gain=context.createGain()
  gain.gain.value=1.0
  gain.connect(context.destination)
  return {context,gain}
}
// Safari may leave resume() unanswered, so never wait on it for long.
async function wake(context){
  if(context.state!=='running')await Promise.race([context.resume().catch(()=>{}),pauseFor(700)])
}
async function isAlive(context){
  await wake(context)
  if(context.state!=='running')return false
  const before=context.currentTime
  await pauseFor(150)
  return context.currentTime>before
}
// Called before each reply, when nothing is playing. While the microphone is open, Safari lets a new output start without a tap.
async function refreshOutput(){
  if(!session||!audio||sinkMode!=='default')return
  await microphoneSettled()
  if(!outputStale&&await isAlive(audio))return
  const next=createOutput()
  if(!await isAlive(next.context)){next.context.close().catch(()=>{});return}
  const old=audio
  audio=next.context;masterGain=next.gain;outputStale=false
  // A clip may still be decoding on the old one.
  setTimeout(()=>old.close().catch(()=>{}),5000)
}

export async function unlock(){
  if(course())return unlockPlayer()
  if(!audio&&typeof AudioContext!=='undefined'){
    const output=createOutput()
    audio=output.context;masterGain=output.gain
    if(outputSinkId){
      setOutputDevice(outputSinkId).catch(()=>{})
    }
  }
  // Besides “suspended”, iPhones report “interrupted”.
  if(audio&&audio.state!=='closed')await wake(audio)
  if(sinkMode==='element'&&sinkEl&&sinkEl.paused){
    sinkEl.play().catch(()=>{})
  }
}

export function playChime(kind='synth'){
  try{
    unlock()
    if(!audio||audio.state!=='running')return
    const now=audio.currentTime
    const notes=kind==='beacon'?[523.25,659.25,783.99,1046.5]:[392.0,493.88,587.33]
    notes.forEach((freq,i)=>{
      const osc=audio.createOscillator(), gain=audio.createGain()
      osc.type='triangle'
      osc.frequency.setValueAtTime(freq,now+i*.065)
      gain.gain.setValueAtTime(0.001,now+i*.065)
      gain.gain.exponentialRampToValueAtTime(0.08,now+i*.065+.015)
      gain.gain.exponentialRampToValueAtTime(0.0001,now+i*.065+.22)
      osc.connect(gain);gain.connect(audio.destination)
      osc.start(now+i*.065);osc.stop(now+i*.065+.24)
    })
  }catch{}
}

// Keep the first chunk short so speech begins immediately, then stream
// subsequent chunks on the same clock as the lip sync.
export function splitLine(text){
  return splitSpeech(text)
}

function estimateFallbackCues(text){
  const clean=String(text||'').trim()
  if(!clean)return [{start:0,end:.1,value:'X'}]
  const cues=[]
  let t=0
  const vowelMap={a:'D',e:'E',i:'C',o:'F',u:'F',y:'C'}
  const consCycle=['B','G','C','H']
  let cIdx=0
  for(const ch of clean.toLowerCase()){
    if(/\s/.test(ch)){
      cues.push({start:t,end:t+.055,value:'X'});t+=.055
    }else if(/[.,!?;:—]/.test(ch)){
      cues.push({start:t,end:t+.14,value:'X'});t+=.14
    }else if(vowelMap[ch]){
      cues.push({start:t,end:t+.075,value:vowelMap[ch]});t+=.075
    }else if(/[a-z0-9]/.test(ch)){
      const v=/[bmp]/.test(ch)?'A':/[fv]/.test(ch)?'G':consCycle[cIdx++%consCycle.length]
      cues.push({start:t,end:t+.055,value:v});t+=.055
    }
  }
  cues.push({start:t,end:t+.08,value:'X'})
  return cues
}

export async function decodeClip(encoded,mouthCues){
  const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))
  if(course()){
    const duration=wavSeconds(bytes)
    return duration?{blob:new Blob([bytes],{type:'audio/wav'}),duration,mouthCues:mouthCues||[]}:null
  }
  await unlock()
  if(!audio)return null
  return {buffer:await audio.decodeAudioData(bytes.buffer),mouthCues:mouthCues||[],encoded}
}

async function synthesize(line,signal,speaker=currentVoice){
  const canBrowserSpeak=typeof window!=='undefined'&&'speechSynthesis' in window&&typeof SpeechSynthesisUtterance==='function'
  try{
    const r=await fetch('/voice',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({line,voice:speaker}),
      signal
    })
    if(!r.ok){
      if(canBrowserSpeak)return {fallback:'browser',line,mouthCues:estimateFallbackCues(line)}
      throw Error('Could not prepare this voice line.')
    }
    const data=await r.json()
    if(data.fallback==='browser'||!data.audio){
      if(canBrowserSpeak){
        const cues=Array.isArray(data.cues)&&data.cues.length?data.cues:Array.isArray(data.mouthCues)&&data.mouthCues.length?data.mouthCues:estimateFallbackCues(data.line||line)
        return {fallback:'browser',line:data.line||line,mouthCues:cues}
      }
      throw Error('Voice playback is unavailable in this browser.')
    }
    return await decodeClip(data.audio,data.mouthCues||data.cues||[])
  }catch(err){
    if(signal?.aborted)throw err
    if(canBrowserSpeak)return {fallback:'browser',line,mouthCues:estimateFallbackCues(line)}
    throw err
  }
}

function createBrowserSpeechPlayer(fullLine,cues,speaker){
  const estDuration=Math.max(0.8,(cues?.at(-1)?.end)||fullLine.length*0.065)
  const play=()=>{
    const synth=window.speechSynthesis
    try{synth.cancel()}catch{}
    const utterance=new SpeechSynthesisUtterance(fullLine)
    if(speaker==='Español')utterance.lang='es-ES'
    try{
      const voices=synth.getVoices?.()||[]
      const match=voices.find(v=>v.name===speaker)||voices.find(v=>v.name.toLowerCase().includes(String(speaker||'').toLowerCase()))
      if(match)utterance.voice=match
    }catch{}
    let startedAt=performance.now()
    let started=false
    let done=false
    let stopped=false
    let spokenChars=0
    const cadence=['B','C','D','E','F','B','H','C']
    utterance.onstart=()=>{started=true;startedAt=performance.now()}
    utterance.onboundary=e=>{
      if(typeof e?.charIndex==='number')spokenChars=Math.max(spokenChars,e.charIndex+(e.charLength||0))
    }
    utterance.onend=()=>{done=true}
    utterance.onerror=()=>{done=true}
    synth.speak(utterance)
    return {
      cue(){
        if(stopped||done)return null
        const t=(performance.now()-startedAt)/1000
        if(t>Math.max(estDuration+4,2.5)&&!synth.speaking&&!synth.pending){
          done=true
          return null
        }
        if(started&&!synth.speaking&&!synth.pending&&t>0.25){
          done=true
          return null
        }
        const hit=cues?.find(c=>c.start<=t&&t<c.end)
        if(hit)return hit.value
        return cadence[Math.floor(t*11)%cadence.length]
      },
      spokenSoFar(){
        if(spokenChars>0)return fullLine.slice(0,spokenChars).trim()
        const t=(performance.now()-startedAt)/1000
        const frac=Math.max(0,Math.min(1,t/Math.max(0.2,estDuration)))
        const words=fullLine.split(/\s+/)
        return words.slice(0,Math.max(1,Math.round(words.length*frac))).join(' ').trim()
      },
      wasInterrupted(){return stopped&&!done},
      stop(){
        if(!stopped){
          stopped=true
          try{synth.cancel()}catch{}
        }
      }
    }
  }
  play.duration=estDuration
  return play
}

// Speaks a line, part after part, through the course's player.
function coursePlayer(first,firstText,parts,onError,speaker){
  const refused=()=>Object.assign(Error('Tap the screen to hear Elliot.'),{name:'NotAllowedError'})
  if(!first)throw Error('Could not prepare this voice line.')
  if(!unlocked||!player)throw refused()
  const play=()=>{
    const mine=player, controller=new AbortController(), clips=[]
    let at=-1, url='', waiting=true, ready=false, over=false, stopped=false, clock=-1, moved=0
    const finish=()=>{over=true;controller.abort();if(url){mine.pause();URL.revokeObjectURL(url);url=''}}
    function start(){
      waiting=false;at++
      if(url)URL.revokeObjectURL(url)
      url=URL.createObjectURL(clips[at].blob);clock=-1;moved=performance.now()
      mine.src=url
      mine.play().catch(e=>{
        if(over||e?.name==='AbortError')return
        // The device refused to play: say so and wait for a tap, instead of running on in silence.
        if(e?.name==='NotAllowedError')unlocked=false
        finish();onError?.(e?.name==='NotAllowedError'?refused():e)
      })
    }
    function onward(){
      if(at+1<clips.length)start()
      else if(ready)finish()
      else waiting=true
    }
    function add(clip,text){clips.push({...clip,text});if(waiting)start()}
    setSession()
    add(first,firstText)
    ;(async()=>{
      try{
        for(const part of parts){
          const next=await synthesize(part,controller.signal,speaker)
          if(over)return
          if(next?.blob)add(next,part)
        }
      }catch(e){if(!over){finish();onError?.(e)}}
      ready=true
      if(waiting&&!over)finish()
    })()
    return {
      cue(){
        if(over)return null
        if(waiting)return 'X'
        const t=mine.currentTime, clip=clips[at], now=performance.now()
        if(mine.ended||t>clip.duration+.05){onward();return over?null:'X'}
        // If the phone cuts the sound (a call, a system question), move on instead of waiting for ever.
        if(t!==clock){clock=t;moved=now}
        else if(now-moved>3000){finish();return null}
        else if(mine.paused&&now-moved>400)mine.play().catch(()=>{})
        return clip.mouthCues.find(c=>c.start<=t&&t<c.end)?.value||'X'
      },
      spokenSoFar(){
        const heard=clips.slice(0,Math.max(0,at)).map(c=>c.text), clip=clips[at]
        if(clip){
          const words=clip.text.split(/\s+/), part=over&&!stopped?1:Math.min(1,Math.max(0,clock)/clip.duration)
          heard.push(words.slice(0,Math.max(1,Math.round(words.length*part))).join(' '))
        }
        return heard.join(' ').trim()
      },
      wasInterrupted(){return stopped},
      stop(){if(over)return;stopped=true;finish()}
    }
  }
  play.duration=first.duration
  return play
}

export async function prepare(line,onError,speaker=currentVoice,preloaded=null){
  await unlock()
  const parts=splitLine(line)
  const firstText=parts.shift()
  if(!firstText)return null
  const output=course()?null:refreshOutput().catch(()=>{})
  let first=null
  if(preloaded?.decoded&&preloaded.text&&preloaded.text.trim()===firstText.trim()){
    first=await preloaded.decoded.catch(()=>null)
  }
  if(!first)first=await synthesize(firstText,undefined,speaker)
  if(first?.fallback==='browser'){
    const cues=parts.length?estimateFallbackCues(line):(first.mouthCues||estimateFallbackCues(line))
    return createBrowserSpeechPlayer(line,cues,speaker)
  }
  if(course())return coursePlayer(first,firstText,parts,onError,speaker)
  await output
  if(!audio||audio.state!=='running'){
    if(typeof window!=='undefined'&&'speechSynthesis' in window&&typeof SpeechSynthesisUtterance==='function'){
      return createBrowserSpeechPlayer(line,estimateFallbackCues(line),speaker)
    }
    throw Error('Tap Talk or Read aloud to enable audio.')
  }
  const play=()=>{
    const controller=new AbortController()
    let end=audio.currentTime+.005,ready=false
    const clips=[]
    setDuck(false)
    function schedule({buffer,mouthCues,encoded},text=''){
      const player=audio.createBufferSource()
      player.buffer=buffer
      player.connect(masterGain||audio.destination)
      const start=Math.max(end,audio.currentTime+.005)
      player.start(start)
      end=start+buffer.duration
      clips.push({player,start,end,mouthCues:mouthCues||[],text})
      if(sinkMode==='coreaudio'&&serverOutputDevice&&encoded){
        fetch('/voice/play',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({device:serverOutputDevice,audio:encoded})})
          .then(async r=>{
            if(!r.ok){
              const err=await r.json().catch(()=>({}))
              throw new Error(err.error||`CoreAudio output failed (HTTP ${r.status}).`)
            }
          })
          .catch(err=>{
            sinkError=err?.message||'CoreAudio output failed.'
            onError?.(err)
          })
      }
    }
    schedule(first,firstText)
    async function queue(){
      try{
        for(const part of parts){
          const next=await synthesize(part,controller.signal,speaker)
          if(controller.signal.aborted)return
          if(next?.buffer)schedule(next,part)
        }
      }catch(e){
        if(!controller.signal.aborted)onError?.(e)
      }finally{ready=true}
    }
    queue()
    let stoppedAt=null, lastClock=-1, movedAt=performance.now()
    function spokenSoFar(){
      const now=stoppedAt??audio.currentTime
      const heard=[]
      for(const c of clips){
        if(!c.text)continue
        if(now>=c.end){heard.push(c.text);continue}
        if(now>c.start){
          const frac=Math.max(0,Math.min(1,(now-c.start)/Math.max(0.05,c.end-c.start)))
          const words=c.text.split(/\s+/)
          const take=Math.max(1,Math.round(words.length*frac))
          heard.push(words.slice(0,take).join(' '))
        }
        break
      }
      return heard.join(' ').trim()
    }
    return {
      cue(){
        const now=audio.currentTime
        if(ready&&now>end+.12)return null
        // If the phone cuts the sound (a call, a system question), finish the line instead of waiting for ever.
        if(now!==lastClock){lastClock=now;movedAt=performance.now()}
        else if(performance.now()-movedAt>3000)return null
        else if(audio.state!=='running')audio.resume().catch(()=>{})
        const clip=clips.find(c=>now>=c.start&&now<c.end)
        if(!clip)return 'X'
        const t=now-clip.start
        return clip.mouthCues.find(c=>c.start<=t&&t<c.end)?.value||'X'
      },
      spokenSoFar,
      wasInterrupted(){return stoppedAt!==null&&(!ready||stoppedAt<end-.08)},
      stop(){
        setDuck(false)
        if(stoppedAt===null)stoppedAt=audio.currentTime
        controller.abort()
        for(const {player} of clips){try{player.stop();player.disconnect()}catch{}}
        if(sinkMode==='coreaudio'){
          fetch('/voice/stop',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{})
        }
      }
    }
  }
  play.duration=first.buffer.duration
  return play
}
