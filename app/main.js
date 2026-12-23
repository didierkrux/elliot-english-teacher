import {t,lang,pack,LANGUAGES} from './i18n.js'
import {microphone} from './listen.js'
import {holdMicrophone} from './hold.js'
import {initChat,ask,activeBrain,brainLabel,cancel,connection,muted,message,isReviewing,currentStep,updateBrainStatus,resetBrainSessions,setSpeakerName,forgetChat} from './chat.js'
import {createLearners} from './learners.js'
import {initNews} from './news.js'
import {unlock,canPlay,prepare,microphoneOpened,setVoice,setOutputDevice,getOutputInfo} from './mouth.js'
import {stage} from './stage.js'
import {labels,valid} from './actions.js'
import {renderVisual} from './visuals.js'

const $=s=>document.querySelector(s)
// The page is an English course: tools and configuration are hidden. Open it with ?full=1 to get them back.
const query=new URLSearchParams(location.search)
const learn=query.get('full')!=='1'&&query.get('webcam')!=='1'
document.body.classList.toggle('learn',learn)
let homeOpen=learn
let learners=null
const said=$('#said'), status=$('#status'), rule=$('#rule'), input=$('#prompt')
const post=(path,data)=>fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})

const DEFAULT_MEEBIT_ID=5061
let defaultMeebitId=DEFAULT_MEEBIT_ID
let activeCharacter={id:DEFAULT_MEEBIT_ID,label:`Meebit #${DEFAULT_MEEBIT_ID}`,head:'meebits_head_male'}
let mic,parallel=false,pace=false,bellDelivery='sequence',line='',bellLine='',body,queue=[],index=0,version=0,request=null,outcome='idle',source='Ready',onBell=['wave'],lastEvent=null,currentMood='neutral',preloadedVoice=null
let characters=[],watchersList=[],activeAlert=null,memoriesList=[],projectsList=[],activeProject={name:'workspace',branch:null,dirtyCount:0,presets:[]},walletAddress=null,tutorState={active:false,topic:'',targetLevel:4,skills:[]},lastDiscussion={question:'',reply:''}
let reporting=false,dirty=false,voiceTurn

function currentActorLabel(){
  return activeCharacter?.label||`Meebit #${activeCharacter?.id||defaultMeebitId}`
}

function syncCharacterChrome(char){
  if(char)activeCharacter=char
  const label=currentActorLabel()
  document.title=learn?t('Elliot · English lessons'):`Elliot · ${label}`
  if($('#brandName'))$('#brandName').textContent='Elliot'
  setSpeakerName(learn?'Elliot':label)
  if(input&&!learn)input.placeholder=`Ask ${label} anything…`
}

function snapshot(){
  return {...body.state,brain:activeBrain(),project:activeProject?.name||'workspace',voiceConversation:!!mic?.active,meetingMode:!!mic?.meetingMode,x:+body.state.x.toFixed(3),queue:queue.slice(index+1),onBell,request,outcome,lastEvent}
}

async function report(){
  dirty=true
  if(reporting)return
  reporting=true
  try{while(dirty){dirty=false;await post('/state',snapshot())}}catch{}finally{reporting=false}
}

function updateDesk(){
  if(!body)return
  const failing=watchersList.find(w=>w.status==='failing')
  const running=watchersList.find(w=>w.status==='running')
  const hasAlert=!!(activeAlert&&activeAlert.severity==='error')||!!failing
  let label='READY'
  if(hasAlert)label='ALERT!'
  else if(isReviewing())label='APPROVAL?'
  else if(outcome==='planning'){
    const s=currentStep().toLowerCase()
    label=s.includes('search')?'SEARCHING':s.includes('project')||s.includes('command')||s.includes('file')?'WORKING':'THINKING'
  }else if(mic?.hearing)label='HEARING YOU'
  else if(mic?.listening)label='LISTENING'
  else if(body.state.speaking)label='SPEAKING'
  else if(running)label='WATCHING'

  const watcherText=failing
    ? 'FAIL · '+failing.name.toUpperCase()
    : running
      ? 'RUN · '+running.name.toUpperCase()
      : watchersList.length
        ? `${watchersList.length} WATCHER${watchersList.length>1?'S':''} · OK`
        : 'CLICK TO WATCH'

  const projLabel=tutorState?.active
    ? `TUTOR${tutorState.topic?': '+tutorState.topic:''}`
    : (activeProject?.branch?`${activeProject.name} (${activeProject.branch})`:(activeProject?.name||'workspace'))
  body.setDeskDisplay({
    brain:activeBrain(),
    project:projLabel,
    status:label,
    watcherText,
    alert:hasAlert,
    tutor:tutorState,
    discussion:lastDiscussion,
    actorLabel:currentActorLabel().toUpperCase()
  })
}

function inEnglishLesson(){
  return !!tutorState.active&&/anglais|english/i.test(tutorState.topic||'')
}

// Automatic by default. The learner can still force one language.
const DEFAULT_MIC_LANG=lang==='en'?'en':'auto'
const NATIVE=LANGUAGES.some(([code])=>code===lang)?lang:'fr'
let micLang=DEFAULT_MIC_LANG
function setMicLang(next){
  micLang=next
  mic?.setSpeechLang?.(next)
  if($('#micLang'))$('#micLang').textContent={auto:'Mic: automatic',fr:'Mic: French',es:'Mic: Spanish',en:'Mic: English'}[next]
}

function renderTutorUI(nextTutor){
  tutorState=nextTutor||{active:false,topic:'',targetLevel:4,skills:[]}
  const btn=$('#tutorBtn')
  const card=$('#tutorCard')
  if(btn)btn.setAttribute('aria-pressed',String(!!tutorState.active))
  if(card)card.hidden=true
  mic?.setPauseMs?.(tutorState.active?1400:760)
  const lesson=inEnglishLesson()
  const lessonBtn=$('#englishLesson'), micLangBtn=$('#micLang')
  if(lessonBtn){
    lessonBtn.setAttribute('aria-pressed',String(lesson))
    lessonBtn.textContent=lesson?'End English lesson':'English lesson'
  }
  if(micLangBtn)micLangBtn.hidden=!lesson
  setMicLang(lesson?micLang:DEFAULT_MIC_LANG)
  if(!tutorState.active){updateDesk();return}

  $('#tutorTitle').textContent=tutorState.topic||'Socratic Tutor'
  const skills=tutorState.skills||[]
  const pct=skills.length?Math.round(skills.reduce((s,x)=>s+(x.level||0),0)/(skills.length*5)*100):0
  $('#tutorPct').textContent=`${pct}%`
  $('#tutorStarters').hidden=skills.length>0

  const listEl=$('#tutorSkills')
  listEl.replaceChildren()
  if(!skills.length){
    const p=document.createElement('p')
    p.className='setupHint'
    p.textContent=`Ask ${currentActorLabel()} to teach or quiz you on any topic—one question at a time.`
    listEl.append(p)
  }else{
    for(const s of skills){
      const row=document.createElement('div')
      row.className='tutorSkill'+(s.focus?' focus':'')
      const top=document.createElement('div')
      top.className='tutorSkillRow'
      const name=document.createElement(s.focus?'strong':'span')
      name.textContent=(s.focus?'▸ ':'')+s.name
      const score=document.createElement('span')
      score.textContent=`${s.level}/5`
      top.append(name,score)
      const bar=document.createElement('div')
      bar.className='tutorBar'
      const fill=document.createElement('i')
      fill.style.width=`${(s.level/5)*100}%`
      bar.append(fill)
      row.append(top,bar)
      listEl.append(row)
    }
  }
  updateDesk()
}

function renderProjectUI(project){
  if(!project)return
  activeProject=project
  const sel=$('#projectSelect')
  if(sel&&[...sel.options].some(o=>o.value===project.name))sel.value=project.name
  const meta=$('#watchProjectMeta')
  if(meta){
    const gitBits=project.branch
      ? ` · branch ${project.branch}${project.dirtyCount?` (${project.dirtyCount} changed)`:' (clean)'}`
      : ''
    meta.textContent=`Active workspace: ${project.name}${gitBits}. When a check fails, the red beacon flashes and ${currentActorLabel()} tells you what broke.`
  }
  const presetsEl=$('#watchPresets')
  if(presetsEl){
    presetsEl.replaceChildren()
    for(const p of project.presets||[]){
      const btn=document.createElement('button')
      btn.type='button'
      btn.textContent=p.name
      btn.onclick=async()=>{
        const r=await post('/watch',{name:p.name,command:p.command,intervalSeconds:p.intervalSeconds||0,project:project.name})
        if(r.ok){
          const data=await r.json()
          renderWatchers(data.watchers)
          $('#watchersDialog').close()
          status.textContent=`Watching “${p.name}” in ${project.name}…`
        }
      }
      presetsEl.append(btn)
    }
  }
  updateDesk()
}

function renderCharactersUI(list,activeId){
  characters=list||characters
  const bodySelect=$('#bodySelect')
  if(bodySelect){
    bodySelect.replaceChildren()
    for(const c of characters){
      bodySelect.add(new Option(c.label||`Meebit #${c.id}`,String(c.id)))
    }
    if(activeId)bodySelect.value=String(activeId)
  }
  const grid=$('#meebitsGrid')
  if(grid){
    grid.replaceChildren()
    for(const c of characters){
      const card=document.createElement('button')
      card.type='button'
      card.className='meebitCard'+(c.id===(activeId||body?.state?.bodyId)?' active':'')
      card.disabled=!c.available
      const title=document.createElement('strong')
      title.textContent=c.label||`Meebit #${c.id}`
      const sub=document.createElement('small')
      const sourceTag=(c.source==='bundled'||c.source==='vault')?'Bundled':c.source==='local'?'Local':'Verified'
      const mouthTag=c.human?'MeebMouth':String(c.head||'').replace('meebits_head_male_','').replace('meebits_head_','')
      sub.textContent=c.available?`${sourceTag} · ${mouthTag}`:`${sourceTag} · GLB missing`
      card.append(title,sub)
      card.onclick=()=>switchBody(c.id,true)
      grid.append(card)
    }
  }
}

function renderWalletUI(addr){
  walletAddress=addr||null
  const badge=$('#walletStatus')
  const inputEl=$('#walletInput')
  const clearBtn=$('#disconnectWalletBtn')
  if(badge){
    badge.textContent=walletAddress?`${walletAddress.slice(0,6)}…${walletAddress.slice(-4)}`:'No wallet'
    badge.className='pill '+(walletAddress?'ok':'')
  }
  if(inputEl&&walletAddress&&!inputEl.value)inputEl.value=walletAddress
  if(clearBtn)clearBtn.hidden=!walletAddress
}

async function switchBody(id,closeModal=false){
  const noticeEl=$('#meebitsNotice')
  status.textContent=`Loading Meebit #${id}…`
  if(noticeEl)noticeEl.textContent=`Checking Meebit #${id}…`
  try{
    const r=await post('/meebit/use',{id:Number(id)})
    const data=await r.json()
    if(!r.ok)throw Error(data.error||`Could not load Meebit #${id}.`)
    await body.setBody(data.character)
    syncCharacterChrome(data.character)
    renderCharactersUI(data.characters,data.character.id)
    run({onBell:false,moves:['wave'],mood:'happy'},null,'Body swap')
    const mouthNote=data.character.human?' (MeebMouth active)':' (original head)'
    status.textContent=`Switched to ${data.character.label||`Meebit #${data.character.id}`}${mouthNote}.`
    if(noticeEl)noticeEl.textContent=status.textContent
    if(closeModal)$('#meebitsDialog')?.close()
    report()
  }catch(e){
    status.textContent=e.message
    if(noticeEl)noticeEl.textContent=e.message
    if($('#bodySelect')&&body?.state?.bodyId)$('#bodySelect').value=String(body.state.bodyId)
  }
}

// What the character says, under the stage. English phrases stand out from the explanation.
let captionStart=0,captionSeconds=0
function showCaption(){
  const text=document.createElement('span')
  text.className='caption'
  for(const part of line.replace(/"([^"]+)"/g,'“$1”').split(/(“[^”]+”)/).filter(Boolean)){
    text.append(part.startsWith('“')?Object.assign(document.createElement('b'),{lang:'en',textContent:part.slice(1,-1)}):part)
  }
  // In the course, what Elliot said has its own place and stays readable until he speaks again.
  if(learn){said.replaceChildren(text);said.hidden=false}
  else status.replaceChildren(text)
}
function clearSaid(){said.replaceChildren();said.hidden=true}

// A long caption scrolls along with the voice, so its last sentence (usually the question) is seen.
function scrollCaption(now){
  const box=learn?said:status, extra=box.scrollHeight-box.clientHeight
  if(captionSeconds&&extra>0)box.scrollTop=extra*Math.max(0,Math.min(1,((now-captionStart)/1000/captionSeconds-.25)/.55))
}

function display(){
  status.replaceChildren()
  const caption=queue.includes('speak')&&line
  if(caption){
    showCaption()
  }else if(!learn)queue.forEach((k,i)=>{
    if(i)status.append(Object.assign(document.createElement('em'),{textContent:parallel&&k==='speak'?' + ':'→'}))
    status.append(Object.assign(document.createElement(i===index||(parallel&&k==='speak'&&body.state.speaking)?'b':'span'),{textContent:k==='speak'?'“'+line+'”':labels[k]}))
  })
  if(!learn&&!caption&&index>=queue.length)status.append('  ✓')
  status.title=source
  updateDesk()
}

function showRule(){
  rule.textContent='On bell  ·  '+onBell.map(k=>labels[k]).join(' → ')
  if(onBell.join(',')!=='wave'){
    const reset=document.createElement('button');reset.textContent='Reset'
    reset.onclick=()=>{
      onBell=['wave'];bellLine='';bellDelivery='sequence'
      showRule();report()
      post('/memory',{bellRule:{moves:onBell,line:'',delivery:'sequence'}}).catch(()=>{})
    }
    rule.append(reset)
  }
}

function renderMemories(list){
  memoriesList=list||[]
  const ul=$('#memoryList')
  if(!ul)return
  ul.replaceChildren()
  if(!memoriesList.length){
    const li=document.createElement('li')
    li.className='emptyMem'
    li.textContent='No saved memories yet. Say "remember that…" or add one below.'
    ul.append(li)
    return
  }
  for(const m of memoriesList){
    const li=document.createElement('li')
    const span=document.createElement('span')
    span.textContent=m.text
    const del=document.createElement('button')
    del.type='button';del.className='tiny';del.textContent='×';del.title='Forget'
    del.onclick=async()=>{
      const r=await fetch('/memory/'+m.id,{method:'DELETE'})
      if(r.ok){const snap=await r.json();renderMemories(snap.memories)}
    }
    li.append(span,del)
    ul.append(li)
  }
}

function renderWatchers(list){
  watchersList=list||[]
  const btn=$('#watchBtn')
  const failing=watchersList.filter(w=>w.status==='failing').length
  const running=watchersList.filter(w=>w.status==='running').length
  btn.textContent=failing?`Watch · ${failing}!`:watchersList.length?`Watch · ${watchersList.length}`:'Watch'
  btn.classList.toggle('alert',failing>0)
  btn.classList.toggle('busy',running>0&&!failing)

  const container=$('#watchList')
  if(container){
    container.replaceChildren()
    if(!watchersList.length){
      const p=document.createElement('p')
      p.className='setupHint'
      p.textContent='No active watchers yet. Start one above to monitor tests or commands.'
      container.append(p)
    }else{
      for(const w of watchersList){
        const card=document.createElement('div')
        card.className='watchItem '+w.status
        const top=document.createElement('div')
        top.className='watchTop'
        const name=document.createElement('strong')
        name.textContent=(w.project?`[${w.project}] `:'')+w.name
        const badge=document.createElement('span')
        badge.className='pill '+w.status
        badge.textContent=w.status.toUpperCase()
        top.append(name,badge)
        const cmd=document.createElement('code')
        cmd.textContent=w.command+(w.intervalSeconds?` · every ${w.intervalSeconds}s`:' · one-shot')
        const meta=document.createElement('div')
        meta.className='watchMeta'
        meta.textContent=w.lastError?w.lastError:w.runs?`Passed (${w.lastDurationMs}ms · ${w.runs} run${w.runs>1?'s':''})`:'Starting…'
        const actions=document.createElement('div')
        actions.className='watchActions'
        const rerun=document.createElement('button')
        rerun.type='button';rerun.className='tiny';rerun.textContent='Run now'
        rerun.disabled=w.status==='running'
        rerun.onclick=()=>post(`/watch/${w.id}/run`,{}).catch(()=>{})
        const del=document.createElement('button')
        del.type='button';del.className='tiny';del.textContent='Remove'
        del.onclick=()=>fetch(`/watch/${w.id}`,{method:'DELETE'}).catch(()=>{})
        actions.append(rerun,del)
        card.append(top,cmd,meta,actions)
        container.append(card)
      }
    }
  }
  updateDesk()
}

function showAlertCard(alert){
  activeAlert=alert
  const card=$('#alertCard')
  if(!alert){
    card.hidden=true
    updateDesk()
    return
  }
  card.hidden=false
  card.dataset.severity=alert.severity||'error'
  $('#alertTitle').textContent=alert.name||'Project alert'
  $('#alertSummary').textContent=alert.summary||alert.spoken||''
  $('#alertLog').textContent=alert.detail||alert.summary||''
  $('#alertDetails').hidden=!alert.detail
  $('#alertRerun').hidden=!alert.watcherId
  updateDesk()
}

let activeVisual=null
function showVisualCard(visual){
  const clear=!visual||visual.kind==='none'||visual.kind==='clear'
  activeVisual=clear?null:visual
  if(body&&body.setDeskDisplay)body.setDeskDisplay({visual:activeVisual})
  // The board is real page text beside the character: sharp, never truncated, and always in view.
  const node=activeVisual&&renderVisual({...activeVisual,title:''})
  $('#visualHeading').textContent=activeVisual?.title||''
  $('#visualBody').replaceChildren(...(node?[node]:[]))
  $('#visualBody').scrollTop=0
  $('#visualCard').hidden=!node
  updateLayout()
}

// The whole course is chosen by tapping. Everything after that is spoken.
let lessonGroup=null
function renderChoices(){
  $('#homeFoot').hidden=!!lessonGroup
  $('#learnTitle').textContent=lessonGroup?lessonGroup.label:'What would you like to practise?'
  $('#choices').replaceChildren(...(lessonGroup?lessonGroup.items.map(([label,ask])=>({label,ask})):pack.LESSONS).map((item,i)=>{
    const b=document.createElement('button')
    b.type='button';b.textContent=item.label
    if(!lessonGroup&&i===0)b.className='main'
    b.onclick=()=>{if(item.items){lessonGroup=item;updateLayout()}else startLesson(item.ask)}
    return b
  }))
}

async function startLesson(ask){
  unlock()
  if(!learners.ready(ask))return
  clearSaid()
  if(activeVisual)showVisualCard(null)
  mic.warm()
  navigator.wakeLock?.request('screen').catch(()=>{})
  if(!inEnglishLesson())await startEnglish()
  interpret(ask,false)
}

// Beside the character: the board being presented, or the choices. Otherwise the character is centred.
function updateLayout(){
  const home=homeOpen&&!activeVisual
  if(home)renderChoices()
  $('#learnHome').hidden=!home
  document.body.classList.toggle('home',home)
  $('#practiceBtn').hidden=!learn||(home&&!lessonGroup)
  $('#boardBtn').hidden=!learn||!home
  body?.setLayout?.(activeVisual||home?'side':learn?'center':'room')
}

function openHome(open){
  homeOpen=learn&&open
  if(homeOpen&&activeVisual)showVisualCard(null)
  else updateLayout()
}

// One button for the whole conversation; its label always says what is happening.
let talkState=''
function drawTalk(){
  const m=document.body.dataset.mic||'off'
  const next=m==='opening'?'opening'
    :m==='hearing'?'hearing'
    :outcome==='planning'||outcome==='preparing'||m==='transcribing'?'thinking'
    :body.state.speaking?'speaking':'idle'
  $('#micButton').style.setProperty('--level',next==='hearing'?$('#levels').value:0)
  if(next===talkState)return
  talkState=next
  document.body.dataset.talk=next
  $('#micLabel').textContent={opening:'One moment…',hearing:'Release to send',thinking:'Elliot is thinking…',speaking:'Hold to reply',idle:'Hold to talk'}[next]
}
// Hold to talk, release to send. A short tap only interrupts the character.
const SHORT_TAP_MS=300
let holdStarted=0,holdTimer=null
function holdTalk(){
  // The permission question can swallow the release, so a new press replaces the old one.
  if(holdStarted){holdStarted=0;clearTimeout(holdTimer);holdTimer=null;mic.letGo(true)}
  unlock()
  holdStarted=performance.now()
  if(talkState==='thinking'){
    // Wait a moment here, so brushing the button doesn't cancel the reply being prepared.
    holdTimer=setTimeout(()=>{holdTimer=null;const continued=talkState==='thinking';stop(null,true);mic.press(continued)},SHORT_TAP_MS)
    return
  }
  replay=null
  if(talkState==='speaking')stop(null,true)
  else if(learn)status.textContent=''
  mic.press()
}
function releaseTalk(){
  if(!holdStarted)return
  const short=performance.now()-holdStarted<SHORT_TAP_MS
  holdStarted=0
  unlock()
  if(holdTimer){clearTimeout(holdTimer);holdTimer=null;return}
  mic.letGo(short)
  if(short&&document.body.dataset.mic!=='opening')status.textContent='Keep the button held while you speak.'
}

// For a learner who is stuck: Elliot helps with the question he just asked.
function askForHelp(){
  if(talkState==='thinking'||talkState==='hearing'||talkState==='opening')return
  unlock()
  if(talkState==='speaking')stop(null,true)
  status.textContent=''
  interpret(pack.HELP,false)
}

function handleAlert(alert){
  lastEvent=alert.type||'alert'
  showAlertCard(alert)
  const logText=`[${alert.name}] ${alert.summary}${alert.detail&&alert.detail!==alert.summary?'\n```\n'+alert.detail.slice(-1500)+'\n```':''}`
  message('Watcher',logText)
  if(alert.severity==='error'){
    const moves=['wave','speak']
    run({onBell:false,moves,line:t(alert.spoken||`${alert.name} failed.`),delivery:'moving',mood:'alert'},null,'Watcher')
  }else if(alert.severity==='success'){
    run({onBell:false,moves:['celebrate','speak'],line:t(alert.spoken||`${alert.name} is green again.`),delivery:'moving',mood:'happy'},null,'Watcher')
  }
}

// The device would not start the voice without a tap: keep the line, and say it at the next tap.
let replay=null
function offerReplay(e){
  if(!learn||e?.name!=='NotAllowedError')return false
  const plan={onBell:false,moves:['speak'],line,delivery:'still',mood:currentMood}
  stop(null,true)
  replay=plan
  status.textContent=e.message
  return true
}

async function next(){
  document.body.classList.toggle('speaking',body.state.speaking)
  if(index<queue.length){
    if(queue[index]==='stop')return stop(request)
    let sound
    if(parallel&&queue[index]==='speak'&&!body.state.speaking){index++;return next()}
    if((parallel&&index===0)||(!parallel&&queue[index]==='speak')){
      const token=version
      if(muted()&&!parallel){index++;return next()}
      if(!muted()){
        outcome='preparing';showCaption();captionSeconds=0;report();updateDesk()
        document.body.classList.add('speaking')
        try{sound=await prepare(line,e=>{if(token===version){if(offerReplay(e))return;stop(null,true);status.textContent=learn?'':'Audio interrupted. The full answer is in Chat.';mic.resume()}},undefined,preloadedVoice);preloadedVoice=null}
        catch(e){
          if(token!==version||offerReplay(e))return
          document.body.classList.remove('speaking')
          if(parallel){body.begin(queue[index],null,{mood:currentMood});outcome='acting';display();report();return}
          if(index+1<queue.length){index++;return next()}
          outcome='failed';status.textContent=line+' · '+e.message;report();mic.resume();updateDesk()
          return
        }
        if(version!==token)return
      }
    }
    if(sound?.duration){captionStart=performance.now();captionSeconds=Math.max(sound.duration,line.length/15)}  // duration may cover only the first audio chunk
    body.begin(queue[index],sound,{pace,parallel,mood:currentMood});outcome='acting'
  }else {outcome='completed';mic.resume()}
  display();report()
}

function stop(id=null,keepMic=false){
  if(!keepMic)mic?.end()
  replay=null
  cancel();document.body.classList.remove('speaking')
  version++;body.cancel();queue=[];index=0;request=id;outcome='stopped'
  status.textContent=learn?'':keepMic?'Go ahead…':'Stopped';report();updateDesk()
}

function finishVoice(silent=false){
  mic.finishMic(silent)
  if(outcome==='planning'){
    if(silent&&voiceTurn?.token===version)voiceTurn.quiet=true
    status.textContent=`Mic off. ${currentActorLabel()} is finishing your reply.`
  }else if(silent&&(outcome==='preparing'||outcome==='acting')){
    stop()
    status.textContent='Playback stopped. Your conversation is in Chat.'
  }
  report();updateDesk()
}

function saveDraft(text){
  if(learn)return
  input.value=[input.value.trim(),text].filter(Boolean).join('\n')
  input.dispatchEvent(new Event('input'))
  status.textContent='Mic off. Your words are in the message box. Press Send when ready.'
}

function run(plan,id=null,from='Quick action'){
  if(!valid(plan))return
  cancel();document.body.classList.remove('speaking')
  mic.pause()
  replay=null
  version++;request=id;source=from;currentMood=plan.mood||'neutral'
  if(plan.onBell){
    body.cancel();queue=[];index=0
    onBell=plan.moves;bellLine=plan.line||'';bellDelivery=plan.delivery||'sequence';showRule()
    post('/memory',{bellRule:{moves:onBell,line:bellLine,delivery:bellDelivery}}).catch(()=>{})
    if(!body.state.current)outcome='armed'
    status.textContent='Ready. Ring the bell to try it.';report();mic.resume();updateDesk();return
  }
  if(learn){
    // No props to walk to here, so keep only the gestures that make sense beside a board.
    const kept=plan.moves.filter(k=>!/^(walk|run|red|faceBlue|faceRed|faceDesk)/.test(k))
    plan={...plan,moves:kept.length?kept:[plan.line?'speak':'nod']}
  }
  if(learn)status.textContent=''
  body.cancel();line=plan.line||'';preloadedVoice=plan.preloadedVoice||null
  if(plan.visual)showVisualCard(plan.visual)
  if(line){lastDiscussion={...lastDiscussion,reply:line};updateDesk()}
  const moves=plan.moves.filter(k=>k!=='speak')
  const concurrent=plan.delivery==='moving'||plan.delivery==='still'
  parallel=concurrent&&moves.length>0&&plan.moves.includes('speak')
  pace=plan.delivery==='moving'&&!moves.length
  queue=parallel?[...moves,'speak']:plan.moves;index=0;next()
}

function bell(id=null){
  lastEvent='bell'
  run({onBell:false,moves:onBell,line:bellLine,delivery:bellDelivery},id,'Bell')
  $('#bell').animate([{transform:'rotate(6deg)'},{transform:'rotate(-6deg)'},{transform:'none'}],{duration:260})
}

function tap(target){
  if(target==='actor')target='wave'
  if(target==='desk'){
    if(activeVisual){showVisualCard(null);status.textContent='Cleared monitor.';return}
    $('#watchersDialog').showModal();return
  }
  if(target==='red')target+=body.state.red?'Off':'On'
  run({onBell:false,moves:[target]},null,'Scene')
}

const instantMoves=new Map([
  ['wave',['wave']],['jump',['jump']],['celebrate',['celebrate']],['shrug',['shrug']],
  ['think',['think']],['bow',['bow']],['spin',['spin']],['nod',['nod']],
  ['shake your head',['shake']],['shake head',['shake']],
  ['look left',['faceBlue']],['face left',['faceBlue']],['look at the blue lamp',['faceBlue']],
  ['look right',['faceRed']],['face right',['faceRed']],['look at the red lamp',['faceRed']],
  ['face me',['faceMe']],['look at me',['faceMe']],
  ['look at the desk',['faceDesk']],['look at the terminal',['faceDesk']],
  ['walk left',['walkBlue']],['walk to the blue lamp',['walkBlue']],['go to the blue lamp',['walkBlue']],
  ['run left',['runBlue']],['run to the blue lamp',['runBlue']],
  ['walk right',['walkRed']],['walk to the red lamp',['walkRed']],['go to the red lamp',['walkRed']],
  ['run right',['runRed']],['run to the red lamp',['runRed']],
  ['come back',['walkCenter']],['walk home',['walkCenter']],['walk center',['walkCenter']],
  ['run home',['runCenter']],['run center',['runCenter']],
  ['walk to the desk',['walkDesk']],['go to the desk',['walkDesk']],['run to the desk',['runDesk']],
  ['turn on the beacon',['redOn']],['beacon on',['redOn']],['turn on the red lamp',['redOn']],['red lamp on',['redOn']],['red on',['redOn']],
  ['salue',['wave']],['fais coucou',['wave']],['saute',['jump']],['célèbre',['celebrate']],['danse',['celebrate']],
  ['hausse les épaules',['shrug']],['réfléchis',['think']],['incline-toi',['bow']],['tourne',['spin']],['hoche la tête',['nod']],['secoue la tête',['shake']],
  ['regarde à gauche',['faceBlue']],['regarde à droite',['faceRed']],['regarde-moi',['faceMe']],['regarde moi',['faceMe']],['regarde l’écran',['faceDesk']],
  ['va à gauche',['walkBlue']],['va à droite',['walkRed']],['cours à gauche',['runBlue']],['cours à droite',['runRed']],['reviens',['walkCenter']],['va vers l’écran',['walkDesk']],
  ['allume la balise',['redOn']],['éteins la balise',['redOff']],
  ['turn off the beacon',['redOff']],['beacon off',['redOff']],['turn off the red lamp',['redOff']],['red lamp off',['redOff']],['red off',['redOff']]
])

async function interpret(text,spoken=false,quiet=false){
  if(/^(stop|cancel|freeze|halt|arrête|arrêter|annule|annuler)\s*[.!]?$/i.test(text))return stop()
  const cleanDirect=text.trim().toLowerCase().replace(/'/g,'’').replace(/^(?:hey |meebit[, ]+|please |(?:can|could|would) you (?:please )?|s’il te plaît[, ]+)+/,'').replace(/[?!.\s]+$/,'')
  if(instantMoves.has(cleanDirect)){
    if(!spoken)input.value=''
    run({onBell:false,moves:instantMoves.get(cleanDirect),delivery:'sequence'},null,'Instant')
    return
  }
  cancel();document.body.classList.remove('speaking')
  mic.pause()
  const token=++version
  const observation=snapshot()
  if(spoken){
    observation.voiceConversation=true
    voiceTurn={token,quiet}
  }
  openHome(false)
  const brain=activeBrain()
  const bLabel=brainLabel(brain)
  body.cancel();queue=[];index=0;request=null;outcome='planning';lastDiscussion={question:text,reply:lastDiscussion.reply};report();updateDesk()
  if(!spoken)input.value=''
  const progress=step=>{if(learn)step=''
    if(token===version){status.textContent=learn?(spoken?'“'+text+'”':''):spoken?'“'+text+'” · '+step:step;updateDesk()}}
  progress(brain==='demo'||learn?'Thinking…':`Connecting to ${bLabel}…`)
  try{
    const plan=await ask(text,observation,progress,mem=>{
      memoriesList=[...memoriesList.filter(m=>m.id!==mem.id),mem]
      renderMemories(memoriesList)
    },proj=>{
      renderProjectUI(proj)
      resetBrainSessions(proj.name)
    },tutor=>{
      renderTutorUI(tutor)
    })
    if(token!==version)return
    if(spoken&&voiceTurn?.quiet){
      outcome='completed'
      status.textContent=plan.line||'Reply ready in Chat.'
      report();mic.resume();updateDesk();return
    }
    if(!valid(plan))throw new Error('Try another command.')
    if(spoken&&!plan.onBell&&plan.delivery==='sequence'&&plan.moves.includes('speak')&&
       !/\b(then|before|after|first|once|wait|next|finally|when|until|finish|separately|puis|avant|ensuite|abord|attends|enfin|quand|lorsque)\b|après/i.test(text))plan.delivery='moving'
    if(!plan.delivery && plan.moves.includes('speak'))plan.delivery=(/\b(then|after|puis|ensuite)\b|après/i.test(text)||plan.onBell&&!/\bwhile\b/i.test(text))?'sequence':'moving'
    if(spoken && !plan.onBell && !plan.moves.includes('speak') && plan.moves.length<8 && !/\b(silent|silently|quietly|without speaking|silencieusement|en silence|sans parler)\b/i.test(text) && plan.line){plan.moves.push('speak');plan.delivery='moving'}
    if(plan.visual)showVisualCard(plan.visual)
    run(plan,null,bLabel)
  }catch(e){
    if(token===version){status.textContent=e.message;outcome='failed';report();if(!input.value&&!learn)input.value=text;mic.resume();updateDesk()}
  }
}

async function startEnglish(){
  const known=/anglais|english/i.test(tutorState.topic||'')
  const r=await post('/tutor',known?{active:true}:{active:true,topic:'Anglais'}).catch(()=>null)
  if(r?.ok)renderTutorUI((await r.json()).tutor)
}

async function init(){
  const isWebcamMirror=new URLSearchParams(location.search).get('webcam')==='1'
  const webcamChannel=typeof BroadcastChannel==='function'?new BroadcastChannel('meebit-webcam'):null

  const enableControls=()=>document.querySelectorAll('button,textarea,select').forEach(el=>el.disabled=false)
  document.querySelectorAll('button,textarea,select').forEach(el=>el.disabled=true)
  const getBoot=()=>fetch('/bootstrap',{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null)
  let boot=await getBoot()
  // While the server restarts for an update, wait: without its answer, a known learner would be asked for a name again.
  for(let i=0;learn&&!boot&&i<15;i++){await new Promise(r=>setTimeout(r,2000));boot=await getBoot()}
  defaultMeebitId=boot?.defaultCharacterId||DEFAULT_MEEBIT_ID
  characters=boot?.characters||[{id:defaultMeebitId,label:`Meebit #${defaultMeebitId}`,head:'meebits_head_male',human:true,available:true,source:'bundled'}]
  const savedChar=characters.find(c=>c.id===boot?.memory?.characterId)||characters.find(c=>c.id===defaultMeebitId)||characters[0]
  syncCharacterChrome(savedChar)

  try{
    body=await stage($('canvas'),tap,savedChar,{props:!isWebcamMirror})
  }catch(e){
    enableControls()
    throw e
  }

  if(isWebcamMirror){
    document.body.dataset.webcam='true'
    document.title=`Walter Webcam · Meebit #${savedChar.id}`
    body.setWebcamMode(true)
    const applySnap=snap=>{
      if(!snap)return
      body.applyMirror(snap)
      if(snap.bodyId&&snap.bodyId!==body.state.bodyId){
        const target=characters.find(c=>c.id===snap.bodyId)
        if(target)body.setBody(target).catch(()=>{})
      }
    }
    if(webcamChannel)webcamChannel.onmessage=e=>applySnap(e.data)
    const mirrorStream=new EventSource('/events?v=4&role=webcam')
    mirrorStream.onmessage=e=>{
      try{
        const msg=JSON.parse(e.data)
        if(msg.type==='webcam'&&msg.state)applySnap(msg.state)
      }catch{}
    }
    let last=performance.now()
    function webcamFrame(now){
      const dt=Math.max(0,Math.min(.065,(now-last)/1000));last=now
      body.step(dt,{thinking:false,listening:false,hearing:false,alert:false})
      requestAnimationFrame(webcamFrame)
    }
    requestAnimationFrame(webcamFrame)
    return
  }

  const meetLogs=[]
  function appendMeetLog(entry){
    meetLogs.unshift({time:new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'}),...entry})
    if(meetLogs.length>20)meetLogs.pop()
    const list=$('#meetLog')
    if(!list)return
    list.replaceChildren()
    for(const item of meetLogs){
      const li=document.createElement('li')
      li.className=item.type==='triggered'?'triggered':'ignored'
      const wakeLabel=$('#meetWakeInput')?.value?.trim()||'Hey Walter'
      const tag=item.type==='triggered'?(item.reason==='followup'?'Follow-up':wakeLabel):'Ignored'
      li.textContent=`[${item.time}] ${tag}: ${item.original||item.text}`
      list.append(li)
    }
  }

  mic=learn?holdMicrophone({
    submit:(text,quiet)=>interpret(text,true,quiet),
    notice:text=>{status.textContent=text},
    wanted:()=>!homeOpen
  }):microphone({
    submit:(text,quiet)=>interpret(text,true,quiet),
    draft:saveDraft,
    stop,
    barge:()=>stop(null,true),
    finish:()=>finishVoice(),
    notice:text=>{status.textContent=text},
    ready:()=>!['planning','preparing','acting'].includes(outcome),
    onMeetingLog:appendMeetLog,
    onStreamReady:()=>{
      microphoneOpened()
      if($('#meetModeToggle')?.checked)refreshAudioDevices(true)
    }
  })
  enableControls()
  if(learn){
    // The voice starts with a tap, and a browser may need another one after refusing.
    for(const type of ['click','keydown'])document.addEventListener(type,e=>{
      if(!canPlay())unlock()
      if(!replay||type!=='click'||e.target.closest?.('button,a,input,dialog'))return
      e.stopPropagation()
      run(replay,null,'Replay')
    },true)
  }else{
    document.addEventListener('pointerdown',unlock,{once:true})
    document.addEventListener('keydown',unlock,{once:true})
  }

  if(boot){
    characters=boot.characters||characters
    renderCharactersUI(characters,savedChar.id)
    renderWalletUI(boot.wallet||null)

    const voiceSelect=$('#voiceSelect')
    voiceSelect.replaceChildren()
    for(const v of boot.voices||['Daniel'])voiceSelect.add(new Option(v,v))
    // The voice also tells Elliot which language to explain in. In French, the owner's choice is kept.
    const chosenVoice=lang!=='fr'&&lang!=='en'?pack.VOICE:boot.memory?.voice||boot.voices?.[0]||'Daniel'
    if(![...voiceSelect.options].some(o=>o.value===chosenVoice))voiceSelect.add(new Option(chosenVoice,chosenVoice))
    voiceSelect.value=chosenVoice
    setVoice(chosenVoice)

    const bargeEnabled=boot.memory?.bargeIn!==false
    $('#bargeToggle').checked=bargeEnabled
    mic.setBargeIn(bargeEnabled)

    if(boot.memory?.bellRule?.moves?.length){
      onBell=boot.memory.bellRule.moves
      bellLine=boot.memory.bellRule.line||''
      bellDelivery=boot.memory.bellRule.delivery||'sequence'
    }
    const projSel=$('#projectSelect')
    if(boot.projects?.length){
      projectsList=boot.projects
      projSel.replaceChildren()
      for(const p of projectsList)projSel.add(new Option(p.name,p.name))
      projSel.hidden=projectsList.length<=1
    }else if(projSel){
      projSel.hidden=true
    }
    if(boot.activeProject)renderProjectUI(boot.activeProject)
    renderMemories(boot.memory?.memories||[])
    renderWatchers(boot.watchers||[])
    renderTutorUI(boot.memory?.tutor)
  }

  $('#tutorBtn').onclick=async()=>{
    const next=!tutorState.active
    const r=await post('/tutor',{active:next})
    if(r.ok){
      const data=await r.json()
      renderTutorUI(data.tutor)
      if(next){
        status.textContent=`Socratic Tutor active — ask ${currentActorLabel()} to teach or quiz you on anything.`
        run({onBell:false,moves:['faceDesk','nod'],mood:'curious'},null,'Tutor')
      }else{
        status.textContent='Socratic Tutor paused.'
      }
    }
  }
  $('#practiceBtn').onclick=()=>{
    if(!document.body.classList.contains('home'))stop()
    clearSaid()
    lessonGroup=null;openHome(true)
  }
  const talk=$('#micButton')
  talk.onpointerdown=e=>{if(e.button||!e.isPrimary)return;e.preventDefault();talk.setPointerCapture(e.pointerId);holdTalk()}
  talk.onpointerup=talk.onpointercancel=talk.onlostpointercapture=releaseTalk
  talk.oncontextmenu=e=>e.preventDefault()
  // On a computer, the space bar works like the button.
  const talkKey=e=>learn&&(e.code==='Space'||e.code==='Enter'&&document.activeElement===talk)&&!homeOpen&&(document.activeElement===talk||!document.activeElement?.closest('button,a,input,textarea,select,dialog'))
  window.addEventListener('keydown',e=>{if(talkKey(e)){e.preventDefault();if(!e.repeat)holdTalk()}})
  window.addEventListener('keyup',e=>{if(e.code==='Space'||e.code==='Enter')releaseTalk()})
  window.addEventListener('blur',releaseTalk)
  $('#micLang').onclick=()=>setMicLang({auto:NATIVE,[NATIVE]:'en',en:'auto'}[micLang])
  $('#englishLesson').onclick=async()=>{
    unlock()
    const ending=inEnglishLesson()
    const r=await post('/tutor',ending?{active:false}:{active:true,topic:'Anglais'})
    if(!r.ok)return
    renderTutorUI((await r.json()).tutor)
    if(ending){stop(null,true);status.textContent='English lesson ended.';mic.resume();return}
    setMicLang('auto')
    interpret(pack.START,false)
  }
  $('#tutorReset').onclick=async()=>{
    const r=await post('/tutor',{clear:true})
    if(r.ok){
      renderTutorUI({active:true,topic:'',targetLevel:4,skills:[]})
      post('/tutor',{active:true}).catch(()=>{})
      status.textContent='Skill map cleared. Pick a new topic!'
    }
  }
  document.querySelectorAll('[data-tutor-topic]').forEach(btn=>{
    btn.onclick=()=>interpret(lang==='fr'?`Enseigne-moi ce sujet avec la méthode socratique : ${btn.textContent}`:btn.dataset.tutorTopic,false)
  })

  $('#projectSelect').onchange=async()=>{
    const name=$('#projectSelect').value
    if(!name)return
    status.textContent=`Switching workspace to ${name}…`
    try{
      const r=await post('/project',{name})
      const data=await r.json()
      if(!r.ok)throw Error(data.error||'Could not switch workspace.')
      renderProjectUI(data.activeProject)
      resetBrainSessions(data.activeProject.name)
      run({onBell:false,moves:['faceDesk'],mood:'focused'},null,'Project switch')
      const branchNote=data.activeProject.branch?` (${data.activeProject.branch})`:''
      status.textContent=`Focused on ${data.activeProject.name}${branchNote}.`
      report()
    }catch(e){status.textContent=e.message}
  }

  $('#bodySelect').onchange=()=>{
    const id=Number($('#bodySelect').value)
    if(id)switchBody(id)
  }

  $('#meebitsBtn').onclick=()=>$('#meebitsDialog').showModal()
  $('#meebitsDismiss').onclick=()=>$('#meebitsDialog').close()
  $('#meebitsDialog').onclick=e=>{if(e.target===$('#meebitsDialog'))$('#meebitsDialog').close()}

  $('#saveWalletBtn').onclick=async()=>{
    const addr=$('#walletInput').value.trim()
    if(!addr)return
    const r=await post('/wallet',{address:addr})
    const data=await r.json()
    if(!r.ok){$('#meebitsNotice').textContent=data.error||'Invalid address.';return}
    renderWalletUI(data.wallet)
    renderCharactersUI(data.characters,body.state.bodyId)
    $('#meebitsNotice').textContent='Wallet set. Enter a Meebit # below to verify and load.'
  }

  $('#connectWalletBtn').onclick=async()=>{
    if(!window.ethereum){
      $('#meebitsNotice').textContent='No browser wallet detected. Paste your 0x address or delegate.xyz address above.'
      return
    }
    try{
      const accounts=await window.ethereum.request({method:'eth_requestAccounts'})
      if(accounts?.[0]){
        $('#walletInput').value=accounts[0]
        $('#saveWalletBtn').click()
      }
    }catch(e){$('#meebitsNotice').textContent=e.message||'Wallet connection cancelled.'}
  }

  $('#disconnectWalletBtn').onclick=async()=>{
    const r=await post('/wallet',{disconnect:true})
    const data=await r.json()
    if(r.ok){
      $('#walletInput').value=''
      renderWalletUI(null)
      renderCharactersUI(data.characters,defaultMeebitId)
      if(body.state.bodyId!==defaultMeebitId&&data.characters.every(c=>c.id!==body.state.bodyId)){
        switchBody(defaultMeebitId)
      }
      $('#meebitsNotice').textContent='Wallet cleared. Showing bundled Meebits.'
    }
  }

  $('#ownedForm').onsubmit=async e=>{
    e.preventDefault()
    const id=Number($('#ownedIdInput').value)
    if(!id)return
    await switchBody(id,false)
  }

  $('#voiceSelect').onchange=()=>{
    const v=$('#voiceSelect').value
    setVoice(v)
    post('/memory',{voice:v}).catch(()=>{})
  }

  $('#bargeToggle').onchange=()=>{
    const on=$('#bargeToggle').checked
    mic.setBargeIn(on)
    post('/memory',{bargeIn:on}).catch(()=>{})
  }

  $('#addMem').onclick=async()=>{
    const text=$('#memoryInput').value.trim()
    if(!text)return
    $('#memoryInput').value=''
    const r=await post('/memory',{text,brain:'user'})
    if(r.ok){const snap=await r.json();renderMemories(snap.memories)}
  }
  $('#clearMem').onclick=async()=>{
    const r=await fetch('/memory/all',{method:'DELETE'})
    if(r.ok){const snap=await r.json();renderMemories(snap.memories)}
  }

  // Experimental Google Meet & Walter Webcam dialog
  let meetWebcamUrl=`http://${location.host}/?webcam=1`
  let meetPlayDevice=false
  async function refreshMeetStatus(){
    const badge=$('#meetEnvBadges')
    const noticeEl=$('#meetNotice')
    try{
      const info=await fetch('/meet/status',{cache:'no-store'}).then(r=>r.json())
      if(info?.webcamUrl)meetWebcamUrl=info.webcamUrl
      meetPlayDevice=!!info?.playDevice
      const bits=[]
      if(info.platform==='darwin'){
        if(info.chrome)bits.push('Chrome ✓')
        if(info.obs)bits.push('OBS ✓')
        if(info.blackhole)bits.push('BlackHole 2ch + 16ch ✓')
        else if(info.blackhole2ch)bits.push('2ch ✓ · Missing 16ch')
        else if(info.blackhole16ch)bits.push('16ch ✓ · Missing 2ch')
        else bits.push('No virtual audio detected')
      }else{
        bits.push('Manual OBS + VB-Cable / Virtual Audio')
      }
      if(info.mirrors>0)bits.push(`${info.mirrors} Webcam Mirror ✓`)
      if(badge){badge.textContent=bits.join(' · ');badge.className='pill '+(info.chrome&&info.obs&&info.blackhole?'ok':'')}
      if(noticeEl&&info.platform==='darwin'&&!info.blackhole&&!noticeEl.textContent){
        noticeEl.textContent='Tip (macOS): install virtual audio via `brew install blackhole-2ch blackhole-16ch` (see README for setup).'
      }
    }catch{
      if(badge)badge.textContent='Status unavailable'
    }
  }
  async function refreshAudioDevices(autoRoute=false){
    const inSel=$('#meetInputSelect'), outSel=$('#meetOutputSelect')
    if(!navigator.mediaDevices?.enumerateDevices||!inSel||!outSel)return {bh2In:'',bh16Out:''}
    try{
      const devs=await navigator.mediaDevices.enumerateDevices()
      const prevIn=inSel.value, prevOut=outSel.value
      inSel.replaceChildren(new Option('System Default Mic',''))
      outSel.replaceChildren(new Option('System Default Speaker',''))
      let bh2In='', bh16Out=''
      for(const d of devs){
        if(d.kind==='audioinput'&&d.deviceId&&d.deviceId!=='default'){
          inSel.add(new Option(d.label||`Mic (${d.deviceId.slice(0,6)})`,d.deviceId))
          if(!bh2In&&/blackhole\s*2ch|vb-audio|cable output/i.test(d.label||''))bh2In=d.deviceId
        }
        if(d.kind==='audiooutput'&&d.deviceId&&d.deviceId!=='default'){
          outSel.add(new Option(d.label||`Speaker (${d.deviceId.slice(0,6)})`,d.deviceId))
          if(!bh16Out&&/blackhole\s*16ch|vb-audio|cable input/i.test(d.label||''))bh16Out=d.deviceId
        }
      }
      if(!bh16Out){
        const info=await fetch('/meet/status',{cache:'no-store'}).then(r=>r.json()).catch(()=>null)
        meetPlayDevice=!!info?.playDevice
        if(info?.blackhole16ch&&meetPlayDevice){
          bh16Out='coreaudio:BlackHole 16ch'
          outSel.add(new Option('BlackHole 16ch (CoreAudio)',bh16Out))
        }
      }
      if(prevIn&&[...inSel.options].some(o=>o.value===prevIn))inSel.value=prevIn
      else if(autoRoute&&bh2In)inSel.value=bh2In
      if(prevOut&&[...outSel.options].some(o=>o.value===prevOut))outSel.value=prevOut
      else if(autoRoute&&bh16Out)outSel.value=bh16Out
      if(autoRoute&&(bh2In||bh16Out)){
        unlock()
        syncMeetingSettings()
        let outOk=true
        const outLabel=outSel.selectedOptions?.[0]?.textContent||''
        if(outSel.value)outOk=await setOutputDevice(outSel.value,outLabel,{preferCoreAudio:meetPlayDevice})
        const parts=[]
        if(inSel.value===bh2In&&bh2In)parts.push('Listen routed ✓')
        if(outSel.value===bh16Out&&bh16Out){
          const info=getOutputInfo()
          parts.push(outOk?`Speak routed ✓ (${info.mode})`:`Speak route failed (${info.error||'use Chrome'})`)
        }
        if(parts.length&&$('#meetNotice'))$('#meetNotice').textContent=`Auto-routed: ${parts.join(' · ')}.`
      }
      return {bh2In,bh16Out}
    }catch{
      return {bh2In:'',bh16Out:''}
    }
  }
  function syncMeetingSettings(){
    const enabled=!!$('#meetModeToggle')?.checked
    const wakeWord=$('#meetWakeInput')?.value||'hey walter'
    const followUpMs=Number($('#meetFollowUp')?.value??18000)
    const deviceId=$('#meetInputSelect')?.value||''
    mic.setMeetingMode({enabled,wakeWord,followUpMs,deviceId})
    $('#meetBtn')?.setAttribute('aria-pressed',String(enabled))
  }
  if($('#joinMeetBtn'))$('#joinMeetBtn').onclick=async()=>{
    const b=$('#joinMeetBtn');b.disabled=true
    status.textContent='Arming Meeting Mode, OBS Virtual Camera & Google Meet…'
    try{
      unlock()
      const typedUrl=$('#meetUrlInput')?.value?.trim()||''
      const r=await fetch('/api/join-meeting',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:typedUrl||undefined})})
      const data=await r.json().catch(()=>({}))
      if(!r.ok)throw Error(data.error||'Could not launch Google Meet.')
      $('#meetModeToggle').checked=true
      await refreshAudioDevices(true)
      syncMeetingSettings()
      if(!mic.active)await mic.start()
      await refreshAudioDevices(true)
      const linkNote=data.fromClipboard?` (grabbed ${data.url.replace('https://','')} from clipboard)`:data.url&&data.url!=='https://meet.google.com/'?` (${data.url.replace('https://','')})`:''
      status.textContent=`Walter is armed for Google Meet${linkNote} — say “${$('#meetWakeInput')?.value||'hey walter'}” to talk!`
    }catch(e){
      status.textContent=e.message||'Could not launch Google Meet.'
    }finally{setTimeout(()=>b.disabled=false,2000)}
  }
  if($('#meetBtn'))$('#meetBtn').onclick=()=>{
    refreshMeetStatus()
    refreshAudioDevices(true)
    $('#meetDialog').showModal()
  }
  if($('#meetDismiss'))$('#meetDismiss').onclick=()=>$('#meetDialog').close()
  if($('#meetDialog'))$('#meetDialog').onclick=e=>{if(e.target===$('#meetDialog'))$('#meetDialog').close()}
  if($('#meetModeToggle'))$('#meetModeToggle').onchange=syncMeetingSettings
  if($('#meetWakeInput'))$('#meetWakeInput').onchange=syncMeetingSettings
  if($('#meetFollowUp'))$('#meetFollowUp').onchange=syncMeetingSettings
  if($('#meetInputSelect'))$('#meetInputSelect').onchange=syncMeetingSettings
  if($('#meetOutputSelect'))$('#meetOutputSelect').onchange=async()=>{
    unlock()
    const id=$('#meetOutputSelect').value
    const label=$('#meetOutputSelect').selectedOptions?.[0]?.textContent||''
    const ok=await setOutputDevice(id,label,{preferCoreAudio:meetPlayDevice})
    const info=getOutputInfo()
    $('#meetNotice').textContent=ok?`Updated voice output → ${label||'System Default'} (${info.mode}).`:`Could not route output (${info.error||'use Chrome'}).`
  }
  if($('#meetRefreshDevices'))$('#meetRefreshDevices').onclick=async()=>{
    await refreshMeetStatus()
    await refreshAudioDevices(true)
  }
  if($('#meetTestVoiceBtn'))$('#meetTestVoiceBtn').onclick=async()=>{
    unlock()
    const outId=$('#meetOutputSelect')?.value||''
    const outLabel=$('#meetOutputSelect')?.selectedOptions?.[0]?.textContent||'System Default Speaker'
    const ok=outId?await setOutputDevice(outId,outLabel,{preferCoreAudio:meetPlayDevice}):true
    const info=getOutputInfo()
    $('#sound').setAttribute('aria-pressed','false');$('#sound').textContent='Voice on'
    $('#meetNotice').textContent=ok
      ? `Sending test voice to ${outLabel} (${info.mode})…`
      : `Could not route to ${outLabel} (${info.error||'open in Chrome'}) — playing on default speaker.`
    run({moves:['wave','speak'],delivery:'moving',onBell:false,line:lang==='fr'?`Bonjour à tous, ici ${currentActorLabel()} sur Walter. Test audio, un, deux, trois.`:`Hey everyone, ${currentActorLabel()} here on Walter. Audio check one, two, three.`},null,'Meet Test')
  }
  if($('#meetWebcamToggle'))$('#meetWebcamToggle').onchange=()=>{
    body.setWebcamMode($('#meetWebcamToggle').checked)
  }
  if($('#meetPopoutBtn'))$('#meetPopoutBtn').onclick=()=>{
    window.open(meetWebcamUrl,'walter-webcam','width=1280,height=720,menubar=no,toolbar=no,location=no,status=no')
  }
  if($('#meetCopyObsBtn'))$('#meetCopyObsBtn').onclick=async()=>{
    try{
      await navigator.clipboard.writeText(meetWebcamUrl)
      $('#meetNotice').textContent=`Copied ${meetWebcamUrl} — paste into OBS Browser Source (1280×720).`
    }catch{
      $('#meetNotice').textContent=`OBS Browser Source URL: ${meetWebcamUrl}`
    }
  }
  if($('#meetDialForm'))$('#meetDialForm').onsubmit=async e=>{
    e.preventDefault()
    const url=$('#meetUrlInput').value.trim()
    const launchObs=!!$('#meetLaunchObs').checked
    $('#meetNotice').textContent='Opening separate Chrome window for Google Meet…'
    try{
      unlock()
      const r=await post('/meet/dial',{url,launchObs})
      const data=await r.json()
      if(!r.ok)throw Error(data.error||'Could not open Google Meet.')
      $('#meetModeToggle').checked=true
      await refreshAudioDevices(true)
      syncMeetingSettings()
      if(!mic.active)await mic.start()
      await refreshAudioDevices(true)
      const wakeVal=$('#meetWakeInput').value||'hey walter'
      $('#meetNotice').textContent=`Opened ${data.url}${data.launchedObs?' + OBS':''}. Meeting Mode (“${wakeVal}”) is active!`
      status.textContent=`Google Meet active — say “${wakeVal}” to address ${currentActorLabel()}.`
    }catch(err){
      $('#meetNotice').textContent=err.message
    }
  }
  if(new URLSearchParams(location.search).get('meet')==='1'){
    $('#meetModeToggle').checked=true
    syncMeetingSettings()
    refreshMeetStatus()
    refreshAudioDevices(true)
    status.textContent='Meeting Mode (“Hey Walter”) armed! Click Talk to start listening, then select OBS Virtual Camera in Google Meet.'
  }

  // Watchers modal & custom form
  $('#watchBtn').onclick=()=>$('#watchersDialog').showModal()
  $('#watchDismiss').onclick=()=>$('#watchersDialog').close()
  $('#watchersDialog').onclick=e=>{if(e.target===$('#watchersDialog'))$('#watchersDialog').close()}
  $('#watchForm').onsubmit=async e=>{
    e.preventDefault()
    const command=$('#watchCmd').value.trim()
    if(!command)return
    const name=$('#watchName').value.trim()||command.slice(0,36)
    const intervalSeconds=Number($('#watchInterval').value)||0
    const r=await post('/watch',{name,command,intervalSeconds,project:activeProject?.name})
    if(r.ok){
      const data=await r.json()
      renderWatchers(data.watchers)
      $('#watchName').value='';$('#watchCmd').value=''
    }
  }

  $('#alertDismiss').onclick=()=>showAlertCard(null)
  $('#visualDismiss').onclick=()=>showVisualCard(null)
  $('#alertRerun').onclick=()=>{
    if(activeAlert?.watcherId)post(`/watch/${activeAlert.watcherId}/run`,{}).catch(()=>{})
    showAlertCard(null)
  }
  $('#alertAsk').onclick=()=>{
    if(!activeAlert)return
    const prompt=lang==='fr'?`La surveillance « ${activeAlert.name} » vient d’échouer avec :\n${activeAlert.detail||activeAlert.summary}\nExplique ce qui a cassé et ce que je dois vérifier en premier.`:`The watcher "${activeAlert.name}" just failed with:\n${activeAlert.detail||activeAlert.summary}\nExplain what broke and what I should check first.`
    showAlertCard(null)
    interpret(prompt,false)
  }

  $('#speak').onclick=()=>{
    unlock()
    const text=input.value.trim()
    if(text){
      if(text.length>240){status.textContent='Read aloud accepts up to 240 characters.';return}
      $('#sound').setAttribute('aria-pressed','false');$('#sound').textContent='Voice on'
      run({moves:['speak'],onBell:false,line:text});return
    }
    $('#sound').setAttribute('aria-pressed','false');$('#sound').textContent='Voice on'
    run({moves:['speak'],onBell:false,line:lang==='fr'?`Salut, moi c’est ${currentActorLabel()}. Tu peux changer de Meebit, me demander un graphique, ou connecter une IA dans les réglages.`:`Hey, I'm ${currentActorLabel()}. Try switching Meebits, asking for a chart, or connecting Claude, Gemini, or OpenAI in Setup.`})
  }
  input.onkeydown=e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#composer').requestSubmit()}
  }
  $('#composer').onsubmit=e=>{e.preventDefault();const t=input.value.trim();if(t)interpret(t)}
  document.querySelectorAll('[data-move]').forEach(el=>el.onclick=()=>run({moves:el.dataset.move.split(','),onBell:false}))
  $('#stop').onclick=()=>{
    if(mic.active||mic.pending||outcome==='planning'&&voiceTurn?.token===version)finishVoice(true)
    else stop()
  }
  $('#bell').onclick=()=>bell()
  $('#teach').onclick=()=>{input.value=lang==='fr'?'Quand je sonne la cloche, allume la balise, fais la fête et dis Bonjour tout le monde.':'When I ring the bell, turn on the beacon, celebrate, and say Hello, world.';input.focus();input.select()}
  const menus=[...document.querySelectorAll('details.menu')]
  document.addEventListener('click',e=>{
    for(const m of menus)if(m.open&&(!m.contains(e.target)||e.target.closest('.menuPanel button')))m.open=false
  })
  window.onkeydown=e=>{
    const openMenu=menus.find(m=>m.open)
    if(e.key==='Escape'&&openMenu){openMenu.open=false;openMenu.querySelector('summary').focus();return}
    if(e.key==='Escape'&&!$('#history').open&&!$('#review').open&&!$('#watchersDialog').open&&!$('#meebitsDialog').open&&!$('#setupDialog').open&&!$('#meetDialog')?.open)stop()
  }

  status.textContent=learn?'':'Voice-first ready — tap Talk to speak, or type below.';showRule()
  updateLayout()
  const bootDefaultBrain=boot?.brains?.defaultBrain||boot?.defaultBrain||'demo'
  initChat(stop,text=>status.textContent=text,{
    onStateChange:updateDesk,
    defaultBrain:bootDefaultBrain,
    brains:boot?.brains||null
  })
  if(learn){
    learners=createLearners({boot,onJoined:(data,ask,isNew)=>{
      if(isNew)forgetChat()
      renderTutorUI(data.tutor)
      if(ask)startLesson(ask)
    }})
    $('#boardBtn').onclick=()=>learners.openBoard()
    $('#helpMe').onclick=askForHelp
    initNews()
    if(learners.me){if(!inEnglishLesson())startEnglish()}
    else if(boot)learners.welcome()
    else status.textContent='Could not connect. Try again.'
  }

  const stream=new EventSource('/events?v=4')
  stream.onopen=()=>{connection(true);report();updateDesk()}
  stream.onerror=()=>connection(false)
  stream.onmessage=e=>{
    const msg=JSON.parse(e.data)
    if(msg.type==='watchers'){renderWatchers(msg.watchers);return}
    if(msg.type==='alert'){handleAlert(msg.alert);return}
    if(msg.type==='tutor'&&msg.tutor){if(!learners?.me)renderTutorUI(msg.tutor);return}
    if(msg.type==='project'&&msg.project){renderProjectUI(msg.project);return}
    if(msg.type==='memory'&&msg.memory){
      renderMemories(msg.memory.memories||[])
      if(msg.characters)renderCharactersUI(msg.characters,msg.memory.characterId)
      if(msg.memory.characterId&&msg.memory.characterId!==body.state.bodyId){
        const target=characters.find(c=>c.id===msg.memory.characterId)
        if(target){
          syncCharacterChrome(target)
          body.setBody(target).catch(()=>{})
        }
      }
      return
    }
    const {id,plan}=msg
    if(plan?.event==='bell')bell(id)
    else if(plan){
      if(plan.visual)showVisualCard(plan.visual)
      run(plan,id,'Agent')
    }
  }

  let last=performance.now(),lastReport=0,lastMirrorKey='',lastMirrorPost=0
  function frame(now){
    const dt=Math.max(0,Math.min(.065,(now-last)/1000));last=now
    const stepLower=currentStep().toLowerCase()
    const failing=watchersList.some(w=>w.status==='failing')||(activeAlert?.severity==='error')
    const activity={
      thinking:outcome==='planning',
      searching:outcome==='planning'&&stepLower.includes('search'),
      working:outcome==='planning'&&(stepLower.includes('project')||stepLower.includes('command')||stepLower.includes('file')),
      reviewing:isReviewing(),
      listening:mic.listening||learn&&!homeOpen&&talkState==='idle',
      hearing:mic.hearing,
      alert:failing
    }
    if(body.step(dt,activity)){index++;next()}
    if(body.state.speaking)scrollCaption(now)
    if(learn)drawTalk()
    const mirrorKey=`${body.state.mouth}|${body.state.speaking?1:0}|${body.state.mood}|${body.state.bodyId}|${body.state.current||''}`
    if(mirrorKey!==lastMirrorKey){
      lastMirrorKey=mirrorKey
      const payload={mouth:body.state.mouth,speaking:body.state.speaking,mood:body.state.mood,bodyId:body.state.bodyId,move:body.state.current||null}
      webcamChannel?.postMessage(payload)
      if(now-lastMirrorPost>35){
        lastMirrorPost=now
        post('/webcam/sync',payload).catch(()=>{})
      }
    }
    if(body.state.current && now-lastReport>220){lastReport=now;report()}
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(now=>{frame(now);document.body.classList.remove('booting')})
}

init().catch(e=>{document.body.classList.remove('booting');console.error(e);status.textContent='Could not load the 3D stage. Open in Chrome with WebGL enabled.'})
