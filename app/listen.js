import {lang,LANGUAGES} from './i18n.js'
import {unlock,setDuck} from './mouth.js'
import {endpoint} from './endpoint.js'
import {matchWakeWord,normalizeWakeWord} from './wake.js'

const $=s=>document.querySelector(s)
const STOP_PHRASE_RE=/^(?:end (?:voice )?(?:chat|conversation)|stop listening|microphone off|mic off|stop|cancel|arrête(?: d[’']écouter)?|coupe le micro|fin de (?:la )?conversation|deja de escuchar|apaga el micr[oó]fono|fin de la conversaci[oó]n)\s*[.!?]*$/i

export function microphone({submit,draft,stop,barge,finish,notice,ready,onMeetingLog,onState,onStreamReady,elements=null,labels=null}={}){
  const button=elements?.talk!==undefined?elements.talk:$('#talk')
  const hint=elements?.hint!==undefined?elements.hint:$('#micHint')
  const bar=elements?.levels!==undefined?elements.levels:$('#levels')
  const interrupt=elements?.interrupt!==undefined?elements.interrupt:$('#interrupt')
  const finishBtn=elements?.finish!==undefined?elements.finish:$('#finish')
  const textLabels={
    listening:'Listening…',
    transcribing:'Transcribing…',
    missed:'I missed that. Try again.',
    replyBarge:'Speak to interrupt · or click Interrupt',
    replyPaused:'Mic paused for reply',
    ...(labels||{})
  }
  let stream,ctx,worklet,detector,controller,epoch=0,mode='off',timer,active=false
  let gate,bargeGate,energy=0,sequence=0,opening,bargeEnabled=true,replyStartedAt=0,pauseMs=760
  let duckTimer=null, ducked=false, suspectFrames=0, duckMisses=0, duckCooldownUntil=0
  let meetingMode=false,wakeWord='hey meebit',followUpMs=18000,followUpUntil=0,inputDeviceId=''
  let streamDeviceId='',streamMeetingMode=false
  const native=LANGUAGES.some(([code])=>code===lang)?lang:'fr'
  let speechLang=lang==='en'?'en':'auto'
  let sttMode='none', recognition=null, browserInterim='', browserSubmitTimer=null

  function clearDuck(isMiss=false){
    clearTimeout(duckTimer);duckTimer=null;suspectFrames=0
    if(ducked){
      ducked=false;setDuck(false)
      if(isMiss){
        duckMisses++
        duckCooldownUntil=performance.now()+1600
      }
    }
  }

  const draw=(state,text)=>{
    mode=state
    document.body.dataset.mic=state
    if(button){
      button.setAttribute('aria-pressed',String(active))
      const sp=button.querySelector('span');if(sp)sp.textContent=active?'End':'Talk'
      button.title=active?(state==='hearing'?'Send this message and turn off the mic':'End voice conversation and keep chat'):'Start voice conversation'
      button.disabled=!!controller&&!active
    }
    if(hint)hint.textContent=text
    if(interrupt)interrupt.hidden=state!=='reply'
    if(finishBtn)finishBtn.hidden=state!=='hearing'
    if(bar&&state!=='listening'&&state!=='hearing'&&!(state==='reply'&&bargeEnabled))bar.value=0
    onState?.({mode:state,active,text,pending:!!controller})
  }

  function reset(){
    sequence++
    clearDuck(false)
    duckMisses=0;duckCooldownUntil=0
    gate=endpoint({pauseMs})
    bargeGate=endpoint({onsetThreshold:.86,onsetFrames:7})
    energy=0
  }

  function setPauseMs(ms){
    const next=Math.max(400,Math.min(3000,Number(ms)||760))
    if(next!==pauseMs){
      pauseMs=next
      if(active&&mode==='listening'&&sttMode==='pcm16')reset()
    }
  }

  function stopBrowserRecognition(){
    clearTimeout(browserSubmitTimer);browserSubmitTimer=null
    browserInterim=''
    if(recognition){
      recognition.onstart=recognition.onresult=recognition.onerror=recognition.onend=null
      try{recognition.abort()}catch{}
      recognition=null
    }
  }

  // Releasing the hardware must never implicitly cancel a submitted turn.
  function release(){
    active=false
    clearTimeout(timer)
    opening?.abort();opening=null
    stopBrowserRecognition()
    sttMode='none'
    if(worklet){worklet.port.onmessage=null;worklet.disconnect();worklet=null}
    stream?.getTracks().forEach(t=>t.stop());stream=null
    ctx?.close().catch(()=>{});ctx=null
    detector?.terminate();detector=null
    reset();draw('off','')
  }

  function end(){
    epoch++
    controller?.abort();controller=null
    release()
  }

  function deliverTranscript(rawText,saveDraft=false,quiet=false){
    const text=String(rawText||'').trim()
    if(!text||!/[\p{L}\p{N}]/u.test(text)){
      if(!meetingMode)notice(textLabels.missed)
      listen();return
    }
    if(!meetingMode&&STOP_PHRASE_RE.test(text)){
      release();notice('Mic off. Your conversation is in Chat.');return
    }
    if(saveDraft){draft(text);return}
    if(meetingMode){
      const inFollowUp=followUpMs>0&&Date.now()<followUpUntil
      const wake=matchWakeWord(text,{wakeWord,inFollowUp})
      if(!wake.matched){
        onMeetingLog?.({type:'ignored',text,reason:'ignored'})
        listen();return
      }
      onMeetingLog?.({type:'triggered',text:wake.text,original:text,reason:wake.reason})
      pause()
      submit(wake.text,quiet)
      return
    }
    pause()
    submit(text,quiet)
  }

  function startBrowserRecognitionInstance(currentEpoch){
    const SpeechRec=window.SpeechRecognition||window.webkitSpeechRecognition
    if(!SpeechRec)return false
    stopBrowserRecognition()
    const rec=recognition=new SpeechRec()
    rec.continuous=true
    rec.interimResults=true
    // The browser handles one language at a time; automatic detection needs the macOS speech helper.
    rec.lang=speechLang!=='en'?{fr:'fr-FR',es:'es-ES'}[native]:lang!=='en'?'en-US':navigator.language||'en-US'
    let finalBuffer=''

    rec.onresult=e=>{
      if(currentEpoch!==epoch||!active||mode==='reply')return
      let interim=''
      let gotFinal=false
      for(let i=e.resultIndex;i<e.results.length;i++){
        const res=e.results[i]
        const part=res[0]?.transcript||''
        if(res.isFinal){
          finalBuffer=(finalBuffer+' '+part).trim()
          gotFinal=true
        }else{
          interim=(interim+' '+part).trim()
        }
      }
      browserInterim=(finalBuffer+' '+interim).trim()
      if(browserInterim){
        draw('hearing',browserInterim.length>64?'“'+browserInterim.slice(-64)+'”':'“'+browserInterim+'”')
        if(bar)bar.value=0.55
      }
      if(gotFinal&&finalBuffer){
        clearTimeout(browserSubmitTimer)
        browserSubmitTimer=setTimeout(()=>{
          if(currentEpoch!==epoch||!active||mode==='reply')return
          const text=finalBuffer
          finalBuffer=''
          browserInterim=''
          deliverTranscript(text,false,false)
        },Math.min(pauseMs,450))
      }
    }

    rec.onerror=e=>{
      if(currentEpoch!==epoch||!active)return
      if(e.error==='no-speech'||e.error==='aborted')return
      if(e.error==='not-allowed'||e.error==='service-not-allowed'||e.error==='audio-capture'){
        end()
        notice('Allow microphone access for this page and try Talk again.')
      }else if(e.error==='network'||e.error==='language-not-supported'){
        end()
        notice('Browser speech recognition is unavailable here (Brave blocks it). Open this page in Chrome, or run npm run build:macos.')
      }
    }

    rec.onend=()=>{
      if(currentEpoch!==epoch||!active)return
      if(mode==='listening'||mode==='hearing'){
        if(finalBuffer){
          const text=finalBuffer
          finalBuffer=''
          browserInterim=''
          deliverTranscript(text,false,false)
          return
        }
        clearTimeout(timer)
        timer=setTimeout(()=>{
          if(currentEpoch===epoch&&active&&(mode==='listening'||mode==='hearing')){
            try{rec.start()}catch{startBrowserRecognitionInstance(currentEpoch)}
          }
        },220)
      }
    }

    try{
      rec.start()
      return true
    }catch{
      return false
    }
  }

  function listen(){
    if(!active)return
    clearTimeout(timer)
    if(sttMode==='browser'){
      const currentEpoch=epoch
      draw('listening','Listening (browser voice)…')
      startBrowserRecognitionInstance(currentEpoch)
      return
    }
    if(!worklet)return
    reset()
    stream.getAudioTracks()[0].enabled=true
    worklet.port.postMessage(true)
    if(meetingMode){
      const rem=Math.max(0,Math.ceil((followUpUntil-Date.now())/1000))
      draw('listening',rem>0?`Wake mode · follow-up (${rem}s)`:`Wake mode · waiting for “${wakeWord}”…`)
    }else{
      draw('listening',textLabels.listening)
    }
  }

  function pause(){
    if(!active)return
    clearTimeout(timer);controller?.abort();controller=null
    if(sttMode==='browser'){
      stopBrowserRecognition()
      draw('reply',textLabels.replyPaused)
      return
    }
    if(!worklet)return
    reset()
    replyStartedAt=performance.now()
    const allowBarge=bargeEnabled&&!meetingMode
    // Keep echo-cancelled mic open for hands-free barge-in if enabled
    stream.getAudioTracks()[0].enabled=allowBarge
    worklet.port.postMessage(allowBarge)
    draw('reply',allowBarge?textLabels.replyBarge:textLabels.replyPaused)
  }

  function resume(){
    if(active&&mode==='reply'){
      if(meetingMode&&followUpMs>0)followUpUntil=Date.now()+followUpMs
      clearTimeout(timer)
      timer=setTimeout(listen,220)
    }
  }

  function setMeetingMode(opts={}){
    const prevDevice=inputDeviceId
    const prevMode=meetingMode
    if(typeof opts.enabled==='boolean')meetingMode=opts.enabled
    if(typeof opts.wakeWord==='string')wakeWord=normalizeWakeWord(opts.wakeWord)
    if(typeof opts.followUpMs==='number')followUpMs=Math.max(0,Math.min(60000,opts.followUpMs))
    if(typeof opts.deviceId==='string')inputDeviceId=opts.deviceId
    if(!meetingMode)followUpUntil=0
    const needsReopen=active&&stream&&(inputDeviceId!==streamDeviceId||meetingMode!==streamMeetingMode)
    if(needsReopen&&mode!=='opening'){
      release()
      start()
      return
    }
    if(active&&mode==='listening'&&(prevMode!==meetingMode||prevDevice!==inputDeviceId||typeof opts.wakeWord==='string'))listen()
  }

  function setSpeechLang(next){
    if(next===speechLang||!['auto',native,'en'].includes(next))return
    speechLang=next
    if(active&&mode==='listening'&&sttMode==='browser')listen()
  }

  function setBargeIn(enabled){
    bargeEnabled=!!enabled
    if(active&&mode==='reply'&&sttMode==='pcm16'&&stream&&worklet){
      stream.getAudioTracks()[0].enabled=bargeEnabled
      worklet.port.postMessage(bargeEnabled)
      if(hint)hint.textContent=bargeEnabled?textLabels.replyBarge:textLabels.replyPaused
    }
  }

  async function recognize(saveDraft=false){
    if(sttMode==='browser'){
      const pendingText=browserInterim.trim()
      stopBrowserRecognition()
      if(pendingText)deliverTranscript(pendingText,saveDraft,false)
      return
    }
    const clip=gate.take()
    if(!clip)return
    stream.getAudioTracks()[0].enabled=false
    worklet.port.postMessage(false)
    reset()
    const job=controller=new AbortController()
    const current=epoch
    draw('transcribing',textLabels.transcribing)
    try{
      const result=await fetch('/transcribe',{method:'POST',headers:{'X-Meebit':'stage','X-Meebit-Lang':speechLang==='auto'&&native!=='fr'?'auto-'+native:speechLang,'Content-Type':'application/octet-stream'},body:clip,signal:job.signal})
      const data=await result.json().catch(()=>({}))
      if(current!==epoch||job.signal.aborted)return
      controller=null
      if(!active)draw('off','')
      if(!result.ok||typeof data.text!=='string'){
        if([400,413,429].includes(result.status)&&data.error){
          notice(data.error);listen();return
        }
        throw Error(data.error||'Voice service unavailable ('+result.status+').')
      }
      deliverTranscript(data.text,saveDraft,job.quiet===true)
    }catch(e){
      if(current!==epoch||job.signal.aborted)return
      end();notice(e.message)
    }
  }

  function finishMic(saveDraft=false){
    const before=mode
    if(sttMode==='browser'){
      const pendingText=browserInterim.trim()
      release()
      if(before==='hearing'&&pendingText){
        if(saveDraft)draft(pendingText)
        else submit(pendingText,false)
      }else if(before!=='reply'){
        notice('Mic off. Your conversation is in Chat.')
      }
      return before
    }
    if(controller&&saveDraft)controller.quiet=true
    if(before==='hearing')recognize(saveDraft)
    if(before==='opening')epoch++
    release()
    if(controller)notice(saveDraft&&before==='hearing'?'Mic off. Saving your words as a draft…':'Mic off. Finishing your message…')
    else if(before!=='reply')notice('Mic off. Your conversation is in Chat.')
    return before
  }

  const accepting=()=>mode==='listening'||mode==='hearing'||(mode==='reply'&&bargeEnabled)

  function sound(block){
    if(!accepting())return
    let sum=0
    for(const s of block)sum+=s*s
    energy=Math.max(Math.sqrt(sum/block.length)/32768,energy*.77)
    const level=Math.min(1,Math.sqrt(energy*7))
    if(bar)bar.value=level
    onState?.({mode,active,level,pending:!!controller})
    detector.postMessage({id:sequence,block},[block.buffer])
  }

  function loadDetector(signal){
    return new Promise((resolve,reject)=>{
      const worker=detector=new Worker('/detect.js',{type:'module'})
      const timeout=setTimeout(()=>fail(),12000)
      function fail(){
        if(worker!==detector)return
        clearTimeout(timeout)
        reject(Error('Speech detection failed'))
        end()
        notice('Speech detection could not start. Reload the page and try Talk again.')
      }
      signal.addEventListener('abort',()=>{clearTimeout(timeout);reject(Error('Stopped'))},{once:true})
      worker.onerror=fail
      worker.onmessage=({data})=>{
        if(worker!==detector)return
        if(data.ready){clearTimeout(timeout);resolve();return}
        if(data.error){fail();return}
        if(data.id!==sequence||!accepting())return

        // Hands-free voice barge-in with duck-then-decide + anti-pumping backoff
        if(mode==='reply'){
          const nowMs=performance.now()
          if(!bargeEnabled||nowMs-replyStartedAt<650)return
          if(duckMisses<2&&nowMs>=duckCooldownUntil){
            if(data.probability>=.80){
              suspectFrames++
              if(!ducked&&suspectFrames>=3){
                ducked=true;setDuck(true)
              }
              if(ducked){
                clearTimeout(duckTimer)
                duckTimer=setTimeout(()=>clearDuck(true),340)
              }
            }else{
              suspectFrames=0
            }
          }
          const bEvent=bargeGate.push(data.block,data.probability)
          if(bEvent==='start'){
            const carried=bargeGate.peek()
            clearTimeout(timer)
            clearDuck(false)
            barge?.()
            gate=endpoint({pauseMs})
            gate.seed(carried)
            draw('hearing','Interrupted — listening…')
          }
          return
        }

        const event=gate.push(data.block,data.probability)
        if(event==='start')draw('hearing','Hearing you…')
        if(event==='send')recognize()
        if(event==='discard'){reset();draw('listening','Listening…')}
      }
    })
  }

  async function start(){
    if(controller)return
    unlock()
    active=true
    const current=++epoch
    opening=new AbortController()
    draw('opening','Checking voice service…')
    try{
      const check=await fetch('/voice-ready',{cache:'no-store'}).then(r=>r.json()).catch(()=>({pcm16:false,browserFallback:true}))
      if(current!==epoch)return

      // Browser Web Speech API fallback when native server STT helper is not compiled
      if(!check?.pcm16){
        const SpeechRec=window.SpeechRecognition||window.webkitSpeechRecognition
        if(!SpeechRec){
          end()
          notice('Browser voice input requires Chrome or Edge (or optional macOS speech helper).')
          return
        }
        sttMode='browser'
        const snd=$('#sound')
        if(snd){snd.setAttribute('aria-pressed','false');snd.textContent='Voice on'}
        if(ready()){
          notice('Browser voice input active. Speak, then pause. Say “stop listening” to finish.')
          listen()
        }else{
          pause()
        }
        return
      }

      if(!navigator.mediaDevices?.getUserMedia||!window.AudioWorkletNode){
        end()
        notice('Open this page in Chrome to use the microphone.')
        return
      }
      sttMode='pcm16'
      ctx=new AudioContext()
      await ctx.resume()
      if(current!==epoch)return
      draw('opening','Starting local speech detection…')
      await loadDetector(opening.signal)
      if(current!==epoch)return
      draw('opening','Allow microphone access…')
      const audioConstraints={
        channelCount:1,echoCancellation:!meetingMode,noiseSuppression:!meetingMode,autoGainControl:false
      }
      if(inputDeviceId)audioConstraints.deviceId={exact:inputDeviceId}
      let device
      try{
        device=await navigator.mediaDevices.getUserMedia({video:false,audio:audioConstraints})
      }catch(err){
        if(inputDeviceId&&(err?.name==='OverconstrainedError'||err?.name==='NotFoundError')){
          inputDeviceId=''
          delete audioConstraints.deviceId
          device=await navigator.mediaDevices.getUserMedia({video:false,audio:audioConstraints})
          notice('Selected audio input was unavailable; fell back to System Default Mic.')
        }else{
          throw err
        }
      }
      if(current!==epoch){device.getTracks().forEach(t=>t.stop());return}
      stream=device
      // On iPhone, the permission question can stop the audio engine for good. A new one may start, now that the microphone is open.
      if(navigator.audioSession&&ctx.state!=='running'){
        await Promise.race([ctx.resume().catch(()=>{}),new Promise(r=>setTimeout(r,700))])
        if(current!==epoch){device.getTracks().forEach(t=>t.stop());return}
        if(ctx.state!=='running'){ctx.close().catch(()=>{});ctx=new AudioContext();ctx.resume().catch(()=>{})}
      }
      streamDeviceId=inputDeviceId
      streamMeetingMode=meetingMode
      const track=stream.getAudioTracks()[0]
      track.onended=()=>{if(current===epoch&&active){end();notice('Microphone disconnected. Tap Talk to reconnect.')}}
      await ctx.audioWorklet.addModule('/capture.js')
      if(current!==epoch)return
      worklet=new AudioWorkletNode(ctx,'meebit-mic',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]})
      worklet.port.onmessage=e=>sound(e.data)
      ctx.createMediaStreamSource(stream).connect(worklet)
      worklet.connect(ctx.destination)
      const snd=$('#sound')
      if(snd){snd.setAttribute('aria-pressed','false');snd.textContent='Voice on'}
      if(ready()){
        notice(meetingMode?`Wake mode active. Say “${wakeWord}” to begin.`:'Speak, then pause. Say “stop listening” to finish.')
        listen()
      }
      else pause()
      onStreamReady?.({deviceId:streamDeviceId,label:track?.label||''})
    }catch(e){
      if(current!==epoch)return
      end()
      notice(e.name==='NotFoundError'?'Connect a microphone and try Talk again.':'Allow microphone access for this page and try Talk again. If blocked, open in Chrome.')
    }
  }

  if(button)button.onclick=()=>{if(active)finish();else start()}
  if(finishBtn)finishBtn.onclick=()=>{if(mode==='hearing')recognize()}
  if(interrupt)interrupt.onclick=()=>{stop(null,true);resume()}
  window.addEventListener('pagehide',end)
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&active&&!meetingMode)finishMic(true)})
  draw('off','')
  return {
    start,end,finishMic,pause,resume,setSpeechLang,setBargeIn,setMeetingMode,setPauseMs,
    get active(){return active},
    get meetingMode(){return meetingMode},
    get listening(){return mode==='listening'},
    get hearing(){return mode==='hearing'},
    get pending(){return !!controller}
  }
}
