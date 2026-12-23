// Hold to talk, for the course. Opening a microphone takes up to a second, so it stands by from the moment Elliot
// stops speaking: nothing is kept but the last instant, so that the first word is not cut.
// It closes when the button is let go, and the device goes back to being a plain player: Elliot never answers in "phone call" mode.
import {lang,LANGUAGES} from './i18n.js'
import {microphoneClosed,microphoneOpening} from './mouth.js'

const MAX=Math.floor(45000/32), TAIL_MS=250, SHORTEST=12, PREROLL=12, STANDBY_MS=90000
const KEEP_HOLDING='Keep the button held while you speak.'
const apple=()=>/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1)
const installed=()=>navigator.standalone===true||matchMedia('(display-mode: standalone)').matches
// Where to allow the microphone again differs by device, so the message says where to look.
function whyNot(e){
  if(e?.name==='NotFoundError'||e?.name==='OverconstrainedError')return 'No microphone found. Connect one, then hold the button again.'
  if(e?.name==='NotReadableError'||e?.name==='AbortError')return 'The microphone is busy in another app. Close it there, then try again.'
  if(e?.name!=='NotAllowedError'&&e?.name!=='SecurityError')return 'The microphone could not start. Try again.'
  if(apple())return installed()?'The microphone is off for Elliot. Close the app fully, open it again, then choose Allow.'
    :'The microphone is off for this site. In the address bar, open the page menu, then Website Settings, and allow the microphone.'
  return 'The microphone is blocked for this site. Allow it from the icon next to the address, then try again.'
}

export function holdMicrophone({submit,notice,wanted=()=>true}){
  const bar=document.querySelector('#levels')
  const native=LANGUAGES.some(([code])=>code===lang)?lang:'fr'
  let speechLang=lang==='en'?'en':'auto'
  let mode='off', held=false, turn=0, energy=0
  let stream=null, ctx=null, node=null, recognition=null, job=null
  let frames=[], lastFrames=[], tail=null, service=null, used=false, permission=''
  let warming=false, adding=false, idle=null, heardAt=0

  const draw=next=>{mode=next;document.body.dataset.mic=next;if(next!=='hearing'&&bar)bar.value=0}

  // Asked once: does this server turn speech into text, or must the browser do it?
  function warm(){
    service??=fetch('/voice-ready',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error();return r.json()}).catch(()=>{service=null;return null})
    return service
  }
  navigator.permissions?.query({name:'microphone'}).then(p=>{permission=p.state;p.onchange=()=>{permission=p.state}}).catch(()=>{})

  function close(){
    turn++
    clearTimeout(tail);tail=null;clearTimeout(idle);warming=false
    if(recognition){recognition.onstart=recognition.onresult=recognition.onerror=recognition.onend=null;try{recognition.abort()}catch{};recognition=null}
    if(node)node.port.onmessage=null
    stream?.getTracks().forEach(t=>{t.onended=null;t.stop()})
    ctx?.close().catch(()=>{})
    stream=ctx=node=null;frames=[];energy=0
    microphoneClosed()
  }
  function fail(text){
    // Nobody pressed the button: a microphone that cannot stand by is simply opened at the next press.
    if(mode==='off')return close()
    close();held=false;draw('off');notice(text)
  }

  async function open(mine){
    if(!navigator.mediaDevices?.getUserMedia||!window.AudioWorkletNode)return fail('This browser cannot use the microphone here. Open this page in Safari or Chrome.')
    const engine=()=>{
      const context=new AudioContext()
      context.resume().catch(()=>{})
      const loaded=context.audioWorklet.addModule('/capture.js')
      loaded.catch(()=>{})
      return {context,loaded}
    }
    let current=engine();ctx=current.context
    let device
    try{device=await navigator.mediaDevices.getUserMedia({video:false,audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:false}})}
    catch(e){if(mine===turn)fail(whyNot(e));return}
    // Called off while the device was asking: let go of the microphone again.
    if(mine!==turn){device.getTracks().forEach(t=>t.stop());return}
    stream=device
    // On iPhone, the permission question can stop the audio engine for good. A new one may start now.
    if(ctx.state!=='running'){
      await Promise.race([ctx.resume().catch(()=>{}),new Promise(r=>setTimeout(r,200))])
      if(mine!==turn)return
      if(ctx.state!=='running'){ctx.close().catch(()=>{});current=engine();ctx=current.context}
    }
    // A call, Siri or another app can take the microphone away.
    stream.getAudioTracks()[0].onended=()=>{if(mine===turn)fail('The microphone was interrupted. Hold the button to try again.')}
    await current.loaded
    if(mine!==turn)return
    node=new AudioWorkletNode(ctx,'meebit-mic',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]})
    node.port.onmessage=e=>heard(e.data)
    ctx.createMediaStreamSource(stream).connect(node);node.connect(ctx.destination)
    node.port.postMessage(true)
    // “Release to send” should only appear once sound really comes in.
    const since=performance.now()
    while(mine===turn&&heardAt<since&&performance.now()-since<600)await new Promise(r=>setTimeout(r,20))
  }

  // Browser speech recognition, for a server without the macOS speech helper.
  function openRecognition(mine){
    const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition
    if(!Recognition)return fail('Browser voice input requires Chrome or Edge (or optional macOS speech helper).')
    return new Promise(done=>{
      const rec=recognition=new Recognition()
      let final='', interim=''
      rec.continuous=true;rec.interimResults=true
      // The browser handles one language at a time; automatic detection needs the macOS speech helper.
      rec.lang=speechLang!=='en'?{fr:'fr-FR',es:'es-ES'}[native]:lang!=='en'?'en-US':navigator.language||'en-US'
      rec.onstart=done
      rec.onresult=e=>{
        interim=''
        for(let i=e.resultIndex;i<e.results.length;i++){
          const text=e.results[i][0]?.transcript||''
          if(e.results[i].isFinal)final=(final+' '+text).trim();else interim=(interim+' '+text).trim()
        }
        if(bar&&mode==='hearing')bar.value=.55
      }
      rec.onerror=e=>{
        if(mine!==turn||e.error==='no-speech'||e.error==='aborted')return
        fail(e.error==='network'||e.error==='language-not-supported'
          ?'Browser speech recognition is unavailable here (Brave blocks it). Open this page in Chrome, or run npm run build:macos.'
          :whyNot({name:e.error==='audio-capture'?'NotFoundError':'NotAllowedError'}))
        done()
      }
      rec.onend=()=>{
        if(mine!==turn)return
        // The browser stops at a pause; the button decides when the message ends.
        if(held&&mode==='hearing'){try{rec.start();return}catch{}}
        rec.result()
      }
      rec.result=()=>{
        if(mine!==turn)return
        const text=(final+' '+interim).trim()
        close();deliver(text)
      }
      try{rec.start()}catch{fail('The microphone could not start. Try again.');done()}
    })
  }

  function heard(block){
    heardAt=performance.now()
    if(mode!=='hearing'){
      frames.push(block)
      if(frames.length>PREROLL)frames.shift()
      return
    }
    let sum=0
    for(const s of block)sum+=s*s
    energy=Math.max(Math.sqrt(sum/block.length)/32768,energy*.77)
    if(bar)bar.value=Math.min(1,Math.sqrt(energy*7))
    frames.push(block)
    if(frames.length>=MAX)send()
  }

  // Opens the microphone ahead of the next press. Only where that cannot bring up the permission question.
  async function standBy(){
    const possible=()=>mode==='off'&&!stream&&!warming&&!job&&!document.hidden&&wanted()&&(used||permission==='granted')
    if(!possible())return
    const check=await warm()
    if(!check?.pcm16||!possible())return
    close()
    const mine=turn
    warming=true
    microphoneOpening()
    try{await open(mine)}catch{if(mine===turn)fail('The microphone could not start. Try again.');return}
    if(mine!==turn||!stream)return
    warming=false
    if(mode==='opening')return held?begin():park(KEEP_HOLDING)
    rest()
  }
  // Open, but nobody is holding the button.
  function park(text){
    if(recognition)return fail(text)
    held=false;draw('off');notice(text);rest()
  }
  function rest(){clearTimeout(idle);idle=setTimeout(()=>{if(mode==='off')close()},STANDBY_MS)}
  function begin(){
    clearTimeout(idle)
    used=true
    // Pressing again before the reply starts adds to the message that was just sent.
    frames=adding&&lastFrames.length<MAX-60?[...lastFrames,...frames]:frames
    draw('hearing')
  }

  async function press(continued=false){
    held=true
    // Still opening from the press before: it starts listening as soon as it can.
    if(mode==='opening')return
    job?.abort();job=null
    adding=continued
    if(warming){draw('opening');return}
    if(mode==='off'&&stream&&ctx?.state==='running'&&performance.now()-heardAt<400)return begin()
    close()
    const mine=turn, since=performance.now(), first=!used&&permission!=='granted'
    draw('opening')
    if(first&&permission==='prompt')notice('Your device will ask to use the microphone. Allow it, then hold the button again.')
    microphoneOpening()
    // Only the first press may have to wait for the server's answer.
    const check=await warm()
    if(mine!==turn)return
    const browser=!!check&&!check.pcm16
    try{await (browser?openRecognition(mine):open(mine))}
    catch{if(mine===turn)fail('The microphone could not start. Try again.');return}
    if(mine!==turn||!(stream||recognition))return
    used=true
    // Nobody can answer a question and hold the button at once, so the message starts with the next press.
    if(first&&performance.now()-since>1200)return park('The microphone is ready. Hold the button and speak.')
    if(!held)return park(KEEP_HOLDING)
    if(first)notice('')
    begin()
  }

  function letGo(discard=false){
    if(!held)return
    held=false
    if(mode!=='hearing')return
    if(discard){
      draw('off')
      if(stream){frames=[];rest()}else close()
      return
    }
    // People let go on their last syllable, so keep listening for a moment.
    tail=setTimeout(send,TAIL_MS)
  }

  // Sends what was said. The microphone is closed before anything else happens.
  async function send(){
    if(mode!=='hearing')return
    held=false;clearTimeout(tail);tail=null
    if(recognition){
      const rec=recognition
      draw('transcribing')
      try{rec.stop()}catch{}
      tail=setTimeout(rec.result,1500)
      return
    }
    const clip=new Int16Array(frames.length*512)
    frames.forEach((frame,i)=>clip.set(frame,i*512))
    const kept=frames
    close()
    if(kept.length<SHORTEST){draw('off');notice(kept.length?KEEP_HOLDING:'No sound came in. Hold the button and try again.');return standBy()}
    lastFrames=kept
    draw('transcribing')
    const mine=job=new AbortController()
    let text=''
    try{
      const r=await fetch('/transcribe',{method:'POST',headers:{'X-Meebit':'stage','X-Meebit-Lang':speechLang==='auto'&&native!=='fr'?'auto-'+native:speechLang,'Content-Type':'application/octet-stream'},body:clip,signal:mine.signal})
      const data=await r.json().catch(()=>({}))
      if(mine!==job)return
      if(!r.ok||typeof data.text!=='string')throw Error(data.error||'Voice service unavailable ('+r.status+').')
      text=data.text
    }catch(e){
      if(mine!==job)return
      job=null;draw('off');notice(e instanceof TypeError?'Connection interrupted. Try again.':e.message);return standBy()
    }
    job=null
    deliver(text)
  }
  function deliver(raw){
    draw('off')
    const text=String(raw||'').trim()
    if(!/[\p{L}\p{N}]/u.test(text)){notice('I missed that. Try again.');return standBy()}
    submit(text,false)
  }

  // Elliot has finished. Let the last of his voice fade before the device starts listening.
  let waking=null
  function resume(){clearTimeout(waking);waking=setTimeout(standBy,150)}

  // Gives up without sending: Elliot starts something else, or the learner leaves the page.
  function end(){
    held=false
    job?.abort();job=null
    clearTimeout(waking)
    if(mode==='opening'||mode==='hearing'||recognition||stream||warming)close()
    if(mode!=='off')draw('off')
  }
  const leave=()=>{clearTimeout(waking);if(mode==='opening'||mode==='hearing')end();else if(stream||warming)close()}
  addEventListener('pagehide',leave)
  document.addEventListener('visibilitychange',()=>{if(document.hidden)leave()})
  draw('off')
  const nothing=()=>{}
  return {
    press,letGo,end,warm,resume,pause:end,finishMic:end,
    start:nothing,setBargeIn:nothing,setMeetingMode:nothing,setPauseMs:nothing,
    setSpeechLang(next){if(['auto',native,'en'].includes(next))speechLang=next},
    get active(){return mode!=='off'},
    get hearing(){return mode==='hearing'},
    get pending(){return !!job},
    listening:false,meetingMode:false
  }
}
