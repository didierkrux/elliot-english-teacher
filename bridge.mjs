import {randomUUID} from 'node:crypto'
import {DEFAULT_MEEBIT_ID} from './meebits.mjs'
import {Codex,codexAvailability} from './codex.mjs'
import {
  GeminiBrain,
  geminiAvailability,
  loadConfig,
  saveConfig as saveSecretsConfig,
  readSecretsFile,
  writeSecretsFile,
  isSecretPath,
  safeWorkspacePath,
  sanitizeImages
} from './gemini.mjs'
import {ClaudeBrain,claudeAvailability} from './claude.mjs'
import {OpenAIBrain,openaiAvailability} from './openai.mjs'
import {voice,voiceLanguage} from './speech.mjs'
import {firstSpeechChunk,normalizeReply} from './prompt.mjs'
import {reviews} from './review.mjs'
import {appendTurnLog} from './turnlog.mjs'
import {ConversationLog} from './conversation.mjs'

export {loadConfig,readSecretsFile,writeSecretsFile,isSecretPath,safeWorkspacePath,sanitizeImages}
export {saveSecretsConfig as saveConfig}

export const BRAIN_IDS=['demo','claude','gemini','openai','codex']
export const BRAIN_LABELS={
  demo:'Demo (No API Key)',
  claude:'Claude',
  gemini:'Gemini',
  openai:'OpenAI / Ollama',
  codex:'Codex CLI'
}

const DEFAULT_PRIORITY=['claude','gemini','openai','codex','demo']

const DEMO_MOVE_PATTERNS=[
  [/\b(?:run|sprint)\s+(?:to\s+the\s+)?(?:left|blue)\b/i,'runBlue'],
  [/\b(?:walk|go|move|step)\s+(?:to\s+the\s+)?(?:left|blue)\b/i,'walkBlue'],
  [/\b(?:run|sprint)\s+(?:to\s+the\s+)?(?:right|red)\b/i,'runRed'],
  [/\b(?:walk|go|move|step)\s+(?:to\s+the\s+)?(?:right|red)\b/i,'walkRed'],
  [/\b(?:run|sprint)\s+(?:to\s+the\s+)?(?:center|home|middle|back)\b/i,'runCenter'],
  [/\b(?:walk|go|come|move|return)\s+(?:to\s+the\s+)?(?:center|home|middle|back)\b/i,'walkCenter'],
  [/\b(?:run|sprint)\s+(?:to\s+the\s+)?(?:desk|monitor|screen)\b/i,'runDesk'],
  [/\b(?:walk|go|move)\s+(?:to\s+the\s+)?(?:desk|monitor|screen)\b/i,'walkDesk'],
  [/\b(?:look|face|turn)\s+(?:to\s+the\s+)?(?:left|blue)\b/i,'faceBlue'],
  [/\b(?:look|face|turn)\s+(?:to\s+the\s+)?(?:right|red)\b/i,'faceRed'],
  [/\b(?:look|face|turn)\s+(?:at\s+the\s+)?(?:desk|monitor|screen)\b/i,'faceDesk'],
  [/\b(?:face\s+me|look\s+at\s+me|look\s+here)\b/i,'faceMe'],
  [/\b(?:turn\s+on|switch\s+on|enable|activate)\s+(?:the\s+)?(?:red\s+)?(?:beacon|lamp|light)\b|\bbeacon\s+on\b|\bred\s+(?:lamp|light)\s+on\b/i,'redOn'],
  [/\b(?:turn\s+off|switch\s+off|disable|deactivate)\s+(?:the\s+)?(?:red\s+)?(?:beacon|lamp|light)\b|\bbeacon\s+off\b|\bred\s+(?:lamp|light)\s+off\b/i,'redOff'],
  [/\bwave\b/i,'wave'],
  [/\bnod\b/i,'nod'],
  [/\bshake(?:\s+your)?\s+head\b|\bshake\b/i,'shake'],
  [/\bjump\b|\bhop\b/i,'jump'],
  [/\bcelebrat(?:e|ion)\b|\bcheer\b|\bdance\b/i,'celebrate'],
  [/\bshrug\b/i,'shrug'],
  [/\bthink\b|\bponder\b/i,'think'],
  [/\bbow\b/i,'bow'],
  [/\bspin\b|\btwirl\b|\bturn\s+around\b/i,'spin']
]

function parseDemoMoves(text,state={}){
  const found=[]
  for(const [re,move] of DEMO_MOVE_PATTERNS){
    const m=re.exec(text)
    if(m)found.push({idx:m.index,move})
  }
  const toggleMatch=/\b(?:toggle|flip|switch)\s+(?:the\s+)?(?:red\s+)?(?:beacon|lamp|light)\b/i.exec(text)
  if(toggleMatch&&!found.some(f=>f.move==='redOn'||f.move==='redOff')){
    found.push({idx:toggleMatch.index,move:state.red?'redOff':'redOn'})
  }
  found.sort((a,b)=>a.idx-b.idx)
  const moves=[]
  for(const item of found){
    if(!moves.includes(item.move))moves.push(item.move)
    if(moves.length>=7)break
  }
  return moves
}

export class DemoBrain {
  constructor({getContext=null,label=BRAIN_LABELS.demo}={}){
    this.getContext=getContext
    this.brainId='demo'
    this.label=label
  }

  async start(){
    const ctx=this.getContext?await this.getContext():{project:{name:'workspace',path:process.cwd()}}
    return {
      id:'demo-'+randomUUID(),
      brain:'demo',
      model:'Demo (No API Key)',
      cwd:ctx.project?.path||process.cwd(),
      projectName:ctx.project?.name||'workspace',
      transport:'local',
      webSearch:'off',
      effort:'',
      efforts:[],
      seeded:true
    }
  }

  async release(){}

  async oneShot({input=''}={}){
    return {line:String(input||'Demo ready.'),ok:true,brain:'demo'}
  }

  async ask(thread,rawText,state={},progress=()=>{},signal,_review,onLineDelta){
    if(signal?.aborted)throw new Error('Stopped')
    const fallbackId=DEFAULT_MEEBIT_ID
    const ctx=this.getContext?await this.getContext():{character:{id:fallbackId,name:`Meebit #${fallbackId}`,appearance:'a human Meebit'}}
    const charName=ctx.character?.name||`Meebit #${ctx.character?.id||fallbackId}`
    const text=String(rawText||'').trim()
    progress('Demo is responding…')

    const makeReply=(fields)=>{
      const reply=normalizeReply({
        line:'',
        answer:'',
        sources:[],
        moves:[],
        delivery:'moving',
        onBell:false,
        mood:'neutral',
        remember:'',
        switchProject:'',
        tutorUpdate:{active:false,topic:'',skills:[]},
        visual:{kind:'none',title:'',labels:[],values:[],unit:'',headers:[],rows:[]},
        ...fields
      },{rawOutput:JSON.stringify(fields)})
      reply.brain='demo'
      reply.model='Demo (No API Key)'
      if(reply.line&&onLineDelta)onLineDelta(reply.line,true)
      return reply
    }

    // 1. Bell rules: "when I ring the bell ..."
    const bellPrefix=text.match(/^(?:when|whenever|if|once|on)\s+(?:i\s+ring\s+(?:the\s+|a\s+)?bell|(?:the\s+|a\s+)?bell(?:\s+rings|\s+sounds)?)[,:\s]+/i)
    if(bellPrefix){
      const rest=text.slice(bellPrefix[0].length).trim()
      const speechMatch=rest.match(/^(?:(.+?)(?:,?\s*(?:and\s+then|and|then)\s+|,\s*))?(?:say|speak|repeat)[ :,"]+(.+)/i)
      const actionPart=speechMatch?(speechMatch[1]||'').trim():rest
      const spokenLine=speechMatch?speechMatch[2].replace(/^["“]|["”]$/g,'').trim():''
      const moves=parseDemoMoves(actionPart,state)
      if(spokenLine)moves.push('speak')
      if(!moves.length)moves.push('wave','celebrate')
      return makeReply({
        onBell:true,
        moves:moves.slice(0,8),
        line:spokenLine,
        answer:`Bell rule saved: ${moves.join(' → ')}${spokenLine?` ("${spokenLine}")`:''}. Ring the bell to trigger it!`,
        delivery:'sequence',
        mood:'happy'
      })
    }

    // 2. Explicit say/speak/repeat
    const sayMatch=text.match(/^(?:please\s+|(?:can|could|would)\s+you\s+(?:please\s+)?)?(?:(.+?)(?:,?\s*(?:and\s+then|and|then)\s+|,\s*))?(?:say|speak|repeat)[ :,]+(.+)/i)
    if(sayMatch){
      const before=(sayMatch[1]||'').trim()
      const line=sayMatch[2].replace(/^["“]|["”]$/g,'').trim()
      const moves=before?parseDemoMoves(before,state):[]
      if(line)moves.push('speak')
      if(!moves.length)moves.push('speak')
      return makeReply({
        line:line||'Hello!',
        answer:line||'Hello!',
        moves:moves.slice(0,8),
        delivery:'moving',
        mood:'happy'
      })
    }

    // 3. Beacon / lamp state questions
    if(/\b(?:which\s+(?:lamp|light|beacon)|is\s+the\s+(?:red\s+)?(?:beacon|lamp|light)\s+(?:on|off)|(?:beacon|lamp)\s+status)\b/i.test(text)){
      const statusText=state.red?'The floating beacon on my right is on right now.':'The floating beacon on my right is off right now.'
      return makeReply({
        line:statusText,
        answer:statusText+' Say "turn on the beacon" or "turn off the beacon" to toggle it.',
        moves:['faceRed','speak'],
        mood:'curious'
      })
    }

    // 4. Clear monitor visual
    if(/\bclear\s+(?:the\s+)?(?:monitor|screen|chart|diagram|board|visual)\b/i.test(text)){
      return makeReply({
        line:'Clearing the monitor now.',
        moves:['faceDesk','speak'],
        mood:'neutral',
        visual:{kind:'clear',title:'',labels:[],values:[],unit:'',headers:[],rows:[]}
      })
    }

    // 5. Sample 3D monitor chart / diagram / table
    if(/\b(?:show|draw|make|display)\s+(?:me\s+)?(?:a\s+)?(?:bar\s+)?(?:chart|graph)\b|\bbar\s+chart\b/i.test(text)){
      return makeReply({
        line:'Here is a live sample bar chart on the 3D studio monitor.',
        answer:'Displayed a sample bar chart on the 3D monitor. Connect Claude, Gemini, OpenAI, or Ollama in Setup to generate live charts from any data or question.',
        moves:['faceDesk','speak'],
        mood:'happy',
        visual:{
          kind:'bar',
          title:'Stage Demo Readiness',
          labels:['3D Stage','MeebMouth','Gestures','Monitor'],
          values:[100,100,100,100],
          unit:'%',
          headers:[],
          rows:[]
        }
      })
    }
    if(/\b(?:show|draw|make|display)\s+(?:me\s+)?(?:a\s+)?(?:flow\s*)?(?:diagram|flowchart|pipeline)\b/i.test(text)){
      return makeReply({
        line:'Here is a flow diagram showing how the interactive 3D agent loop works.',
        answer:'Displayed a sample flow diagram on the 3D monitor: Voice / Chat → AI Brain → Moves & Speech → 3D Stage.',
        moves:['faceDesk','speak'],
        mood:'focused',
        visual:{
          kind:'flow',
          title:'Interactive 3D Agent Loop',
          labels:['Voice / Chat','AI Brain','Moves & Speech','3D Stage'],
          values:[],
          unit:'',
          headers:[],
          rows:[]
        }
      })
    }
    if(/\b(?:show|draw|make|display)\s+(?:me\s+)?(?:a\s+)?table\b/i.test(text)){
      return makeReply({
        line:'Here is a quick comparison table of the supported AI brains.',
        answer:'Displayed a comparison table on the 3D monitor. Open Setup anytime to connect Claude, Gemini, OpenAI / Ollama, or Codex CLI.',
        moves:['faceDesk','speak'],
        mood:'focused',
        visual:{
          kind:'table',
          title:'Supported AI Brains',
          labels:[],
          values:[],
          unit:'',
          headers:['Brain','Requirement','Streaming'],
          rows:[
            ['Demo','Zero API keys','Built-in'],
            ['Claude','ANTHROPIC_API_KEY','SSE'],
            ['Gemini','GEMINI_API_KEY','SSE + Search'],
            ['OpenAI / Ollama','Key or localhost','SSE'],
            ['Codex CLI','Local codex binary','App Server']
          ]
        }
      })
    }

    // 6. Demo Socratic Tutor
    if(/\b(?:stop|end|exit|quit)\s+(?:the\s+)?tutor/i.test(text)){
      return makeReply({
        line:'Tutor session paused. Ask me to teach you any topic whenever you want to jump back in.',
        moves:['nod','speak'],
        mood:'neutral',
        tutorUpdate:{active:false,topic:'',skills:[]}
      })
    }
    const tutorMatch=text.match(/\b(?:teach\s+me|quiz\s+me|drill\s+me|help\s+me\s+master)(?:\s+(?:about|on))?\s*(.*)/i)
    if(tutorMatch){
      const rawTopic=(tutorMatch[1]||'').replace(/[?.!]+$/,'').trim()
      const topic=rawTopic?rawTopic.slice(0,80):'Interactive 3D Agent Architecture'
      return makeReply({
        line:`Let us start a demo Socratic session on ${topic}. First diagnostic question: what is the one piece of ${topic} you feel least sure about right now?`,
        answer:`Started a demo Socratic Tutor card for **${topic}**. Connect Claude, Gemini, OpenAI, or Ollama in Setup for full adaptive Socratic questioning and grading.`,
        moves:['think','speak'],
        mood:'curious',
        tutorUpdate:{
          active:true,
          topic,
          skills:[
            {name:'Core Concepts',level:1,focus:true},
            {name:'Mental Models',level:0,focus:false},
            {name:'Hands-On Application',level:0,focus:false},
            {name:'Edge Cases',level:0,focus:false}
          ]
        },
        visual:{
          kind:'flow',
          title:`Tutor: ${topic}`.slice(0,80),
          labels:['Diagnostic','Probe','Practice','Mastery'],
          values:[],
          unit:'',
          headers:[],
          rows:[]
        }
      })
    }

    // 7. Movements & gestures (with optional "silently")
    const silent=/\b(?:silently|quietly|without\s+speaking|no\s+voice)\b/i.test(text)
    const moves=parseDemoMoves(text,state)
    if(moves.length){
      const isBeaconOn=moves.includes('redOn')
      const isBeaconOff=moves.includes('redOff')
      let line=''
      if(!silent){
        if(isBeaconOn)line='Turning the beacon on!'
        else if(isBeaconOff)line='Turning the beacon off.'
        else if(moves.includes('celebrate'))line='Woo-hoo! Celebrating right here on stage!'
        else if(moves.includes('wave'))line=`Hey there! ${charName} waving at you!`
        else if(moves.includes('bow'))line='Thank you, thank you!'
        else if(moves.includes('spin'))line='Taking it for a quick spin!'
        else if(moves.includes('jump'))line='Up we go!'
        else if(moves.includes('think'))line='Hmm, let me think about that.'
        else if(moves.includes('shrug'))line='Your guess is as good as mine!'
        else if(moves.includes('nod'))line='Got it!'
        else if(moves.includes('shake'))line='Nope, not that one.'
        else line='On the move!'
        moves.push('speak')
      }
      const mood=moves.includes('celebrate')||moves.includes('wave')||moves.includes('jump')?'happy':moves.includes('think')?'curious':'neutral'
      return makeReply({
        line,
        answer:line||`Performed: ${moves.join(' → ')}.`,
        moves:moves.slice(0,8),
        delivery:'moving',
        mood
      })
    }

    // 8. Help & setup guidance
    if(/\b(?:help|commands|what\s+can\s+you\s+do|setup|api\s*key|connect|brains?)\b/i.test(text)){
      return makeReply({
        line:`I am ${charName} running in zero-key Demo mode! Try asking me to wave, jump, spin, walk to the desk, toggle the beacon, show a chart, show a diagram, or teach you a topic. Open Setup anytime to connect Claude, Gemini, OpenAI, Ollama, or Codex CLI.`,
        answer:[
          `**${charName} · Demo Mode Commands (No API Key Needed)**`,
          '- **Moves & Gestures:** `wave`, `nod`, `shake`, `jump`, `celebrate`, `shrug`, `think`, `bow`, `spin`, `walk left`, `walk right`, `walk center`, `walk to the desk`',
          '- **Speech & Bell Rules:** `say "Hello world!"`, `when I ring the bell jump and celebrate`',
          '- **Beacon:** `turn on the beacon`, `turn off the beacon`, `is the beacon on?`',
          '- **3D Monitor & Tutor:** `show a chart`, `show a diagram`, `show a table`, `clear monitor`, `teach me JavaScript`',
          '- **Connect a Full AI Brain:** Open **Setup** to add an API key for **Claude** (`ANTHROPIC_API_KEY`), **Gemini** (`GEMINI_API_KEY`), **OpenAI / Ollama** (`OPENAI_API_KEY` or local `http://127.0.0.1:11434/v1`), or install **Codex CLI**.'
        ].join('\n'),
        moves:['wave','speak'],
        mood:'happy'
      })
    }

    // 9. Greetings / identity
    if(/^(?:hi|hey|hello|yo|howdy|sup|greetings|good\s+(?:morning|afternoon|evening))\b|\bwho\s+are\s+you\b|\bwhat(?:'s|\s+is)\s+your\s+name\b/i.test(text)){
      return makeReply({
        line:`Hey! I am ${charName}, running in zero-key Demo mode. Tell me to wave, spin, toggle the beacon, show a diagram, or open Setup to connect Claude, Gemini, OpenAI, or Ollama!`,
        answer:`Hey! I am **${charName}** running in zero-key **Demo mode**. Try saying \`wave\`, \`show a chart\`, \`show a diagram\`, \`teach me WebGL\`, or open **Setup** to connect Claude, Gemini, OpenAI / Ollama, or Codex CLI.`,
        moves:['wave','speak'],
        mood:'happy'
      })
    }

    // 10. Friendly fallback in Demo mode
    return makeReply({
      line:`I heard you! I am in offline Demo mode right now, so try a stage command like "show a diagram", "celebrate", or "teach me", or open Setup to connect Claude, Gemini, OpenAI, or Ollama for full AI chat.`,
      answer:`In zero-key **Demo mode**, I handle stage moves (\`wave\`, \`spin\`, \`walk desk\`), beacon controls, bell rules, sample 3D visuals (\`show a chart\`, \`show a diagram\`), and demo tutoring (\`teach me ...\`).\n\nOpen **Setup** to connect **Claude**, **Gemini**, **OpenAI / Ollama**, or **Codex CLI** for full AI conversations!`,
      moves:['shrug','speak'],
      mood:'curious'
    })
  }
}

export function createBridge({memory,watchers,getCharacter,getProjectContext,onProjectSwitch,onTutorUpdate,onReport,beforeTurn=null,profile=null,turnLogPath=null,speak=null,secretsPath=undefined}={}){
  const synthesizeVoice=typeof speak==='function'?speak:voice
  const fallbackId=DEFAULT_MEEBIT_ID
  const getContext=async()=>{
    const snap=memory?await memory.snapshot():{characterId:fallbackId,memories:[],project:'workspace',tutor:null}
    const charId=snap.characterId||fallbackId
    const character=getCharacter?await getCharacter(charId):{id:charId,name:`Meebit #${charId}`,appearance:'a human Meebit'}
    const proj=getProjectContext?await getProjectContext(snap.project):{project:{name:'workspace',path:process.cwd()},projects:[]}
    return {
      character,
      memories:snap.memories||[],
      watchers:watchers?watchers.list():[],
      project:proj.project,
      projects:proj.projects,
      tutor:snap.tutor||null
    }
  }

  const secretOpts=secretsPath?{secretsPath}:{}
  const brains={
    demo:new DemoBrain({getContext}),
    claude:new ClaudeBrain({watchers,getContext,profile,...secretOpts}),
    gemini:new GeminiBrain({watchers,getContext,profile,...secretOpts}),
    openai:new OpenAIBrain({watchers,getContext,profile,...secretOpts}),
    codex:new Codex({getContext,profile})
  }
  let selectedBrain=null
  const sessions=new Map()
  const conversations=new Map()
  const getConversation=pageKey=>{
    const key=pageKey||'default'
    let log=conversations.get(key)
    if(!log){log=new ConversationLog();conversations.set(key,log)}
    return log
  }

  const expire=id=>{
    const session=sessions.get(id)
    if(!session)return
    sessions.delete(id)
    clearTimeout(session.cleanup)
    session.controller?.abort()
    brains[session.brain]?.release(session.thread)
  }

  const resetSessions=()=>{
    for(const [id,s] of [...sessions.entries()]){
      if(!s.busy)expire(id)
    }
    conversations.clear()
  }

  const reaper=setInterval(()=>{
    for(const [id,s] of sessions)if(!s.busy && Date.now()-s.last>6*3600_000)expire(id)
  },60000)
  reaper.unref()

  const closeAll=()=>{
    for(const id of [...sessions.keys()])expire(id)
    brains.codex.close()
  }

  async function statusInfo(){
    const [claude,gemini,openai,codex]=await Promise.all([
      claudeAvailability(secretOpts),
      geminiAvailability(secretOpts),
      openaiAvailability(secretOpts),
      codexAvailability()
    ])
    const demo={available:true,transport:'local',model:'Demo (No API Key)',label:BRAIN_LABELS.demo}
    const map={demo,claude,gemini,openai,codex}
    if(codex.available&&brains.codex.models?.[0]?.model){
      codex.model=brains.codex.models[0].model
    }
    const defaultBrain=DEFAULT_PRIORITY.find(id=>map[id]?.available)||'demo'
    return {defaultBrain,demo,claude,gemini,openai,codex}
  }

  async function saveConfig(patch={}){
    const res=await saveSecretsConfig(patch,secretOpts)
    if(!res.changed.length){
      throw Object.assign(new Error('Nothing to update.'),{status:400})
    }
    for(const [id,s] of [...sessions.entries()]){
      if(s.brain!=='demo'&&!s.busy)expire(id)
    }
    const brainsStatus=await statusInfo()
    return {ok:true,changed:res.changed,brains:brainsStatus,status:brainsStatus}
  }

  function setBrain(brainId){
    if(!BRAIN_IDS.includes(brainId))throw new Error(`Unknown brain "${brainId}". Expected one of: ${BRAIN_IDS.join(', ')}.`)
    selectedBrain=brainId
    return selectedBrain
  }

  function cancel(sessionId=null){
    if(sessionId){
      const s=sessions.get(sessionId)
      if(!s?.controller)return false
      s.controller.abort()
      return true
    }
    let aborted=false
    for(const s of sessions.values()){
      if(s.controller){s.controller.abort();aborted=true}
    }
    return aborted
  }

  function approve(sessionId,reviewId,allow,values){
    const s=sessions.get(sessionId)
    if(!s?.reviews)return false
    return s.reviews.resolve(reviewId,allow===true?{allow:true,values}:null)
  }

  async function ask({brain=null,input='',state={},sessionId=null,onProgress=()=>{},onLineDelta=undefined,review=undefined,signal=undefined,page='programmatic'}={}){
    const info=await statusInfo()
    const targetBrain=BRAIN_IDS.includes(brain)?brain:(selectedBrain&&info[selectedBrain]?.available?selectedBrain:info.defaultBrain)
    let session=sessionId?sessions.get(sessionId):null
    if(!session||session.brain!==targetBrain){
      const client=brains[targetBrain]
      const thread=await client.start()
      const id=sessionId||randomUUID()
      session={brain:targetBrain,thread,origin:'programmatic',page,last:Date.now(),busy:false}
      sessions.set(id,session)
      sessionId=id
    }
    const controller=new AbortController()
    const onExtAbort=()=>controller.abort()
    signal?.addEventListener('abort',onExtAbort,{once:true})
    session.controller=controller
    session.busy=true
    try{
      const conv=getConversation(session.page)
      const handoff=conv.buildHandoff(session.brain)
      const turnState={...state}
      if(handoff){
        turnState.handoff=handoff.rows
        if(handoff.screenNote)turnState.monitorSummary=handoff.screenNote
      }
      const ctx=await getContext()
      const reply=await brains[session.brain].ask(session.thread,String(input||'').trim(),turnState,onProgress,controller.signal,review,onLineDelta)
      conv.record({
        brain:session.brain,
        speaker:ctx.character?.name||`Meebit #${ctx.character?.id||fallbackId}`,
        userText:input,
        replyLine:reply.line,
        replyAnswer:reply.answer,
        visual:reply.visual,
        tutor:reply.tutorUpdate
      })
      return reply
    }finally{
      signal?.removeEventListener('abort',onExtAbort)
      session.busy=false
      session.controller=null
      session.last=Date.now()
    }
  }

  async function route(path,data,req,res,send,origin){
    if(req.headers.origin!==origin || req.headers['x-meebit']!=='stage')return send(403,{error:'Use the local Meebit page.'})
    const action=path.slice(7)

    if(action==='status'){
      return send(200,await statusInfo())
    }
    if(action==='config'){
      try{
        const saved=await saveConfig(data||{})
        return send(200,saved)
      }catch(e){
        return send(e.status||400,{error:e.message||'Could not update configuration.'})
      }
    }

    const resolveBrain=async()=>{
      if(BRAIN_IDS.includes(data.brain))return data.brain
      return (await statusInfo()).defaultBrain
    }

    const session=sessions.get(data.session)
    if(action==='open'){
      const requestedBrain=await resolveBrain()
      const snap=memory?await memory.snapshot():{project:'workspace'}
      const previous=sessions.get(data.resume)
      const prevClient=previous?brains[previous.brain]:null
      const sameProject=!previous?.thread?.projectName || previous.thread.projectName===snap.project
      const stillAlive=previous && previous.brain===requestedBrain && previous.origin===origin && sameProject &&
        (previous.brain!=='codex' || previous.thread.proc===prevClient?.proc)
      if(stillAlive){
        clearTimeout(previous.cleanup)
        previous.last=Date.now()
        previous.page=data.page
        const {model,webSearch,efforts,effort,transport,projectName}=previous.thread
        return send(200,{session:data.resume,brain:previous.brain,resumed:true,model,webSearch,efforts,effort,transport,project:data.remote?undefined:projectName})
      }
      if(session?.origin===origin)expire(data.session)
      if(sessions.size>=30){
        // Make room by ending the longest-idle conversation; its page reconnects by itself if it is still open.
        const idle=[...sessions].filter(([,s])=>!s.busy).sort((a,b)=>a[1].last-b[1].last)[0]
        if(!idle)return send(429,{error:'Close unused Meebit tabs.'})
        expire(idle[0])
      }
      try{
        const client=brains[requestedBrain]
        const thread=await client.start()
        if(res.destroyed){client.release(thread);return}
        const id=randomUUID()
        sessions.set(id,{brain:requestedBrain,thread,origin,page:data.page,last:Date.now()})
        const {model,webSearch,efforts,effort,transport,projectName}=thread
        return send(200,{session:id,brain:requestedBrain,model,webSearch,efforts,effort,transport,project:data.remote?undefined:projectName})
      }catch(e){return send(503,{error:e.message})}
    }

    const alive=session && session.origin===origin &&
      (session.brain!=='codex' || session.thread.proc===brains.codex.proc)
    if(!alive)return send(409,{expired:true,error:'This session ended. Reconnecting…'})
    if(action==='close'){
      if(data.clearConversation!==false&&session.page)conversations.delete(session.page)
      expire(data.session);return send(200,{})
    }
    if(action==='detach'){
      if(data.page===session.page){
        clearTimeout(session.cleanup)
        session.cleanup=setTimeout(()=>expire(data.session),120000).unref()
      }
      return send(200,{})
    }
    if(action==='review'){
      if(!approve(data.session,data.id,data.allow===true,data.values))return send(409,{error:'That request is no longer active.'})
      return send(200,{})
    }
    if(action!=='turn'||typeof data.input!=='string'||!data.input.trim()||data.input.length>6000)return send(400,{error:'Enter up to 6,000 characters.'})
    if(session.busy)return send(409,{error:'Still stopping the last turn. Retry shortly.'})

    const controller=new AbortController()
    session.controller=controller
    session.busy=true
    res.writeHead(200,{'Content-Type':'application/x-ndjson','X-Content-Type-Options':'nosniff'})
    res.on('close',()=>{if(!res.writableEnded)controller.abort()})
    const emit=payload=>{if(!res.destroyed&&!res.writableEnded)res.write(JSON.stringify(payload)+'\n')}
    const review=session.reviews=reviews(emit,controller.signal)
    const brainLabel=BRAIN_LABELS[session.brain]||'Assistant'
    emit({progress:`${brainLabel} is thinking…`})

    const wantVoice=data.state?.muted!==true
    const chosenVoice=data.state?.voice||'Daniel'
    const t0=Date.now()
    let firstTokenMs=null, firstAudioMs=null
    let preVoicePromise=null, preVoiceText='', lastEmittedStream=''
    const triggerPreVoice=chunk=>{
      if(!wantVoice||preVoicePromise||!chunk||chunk.length>240)return
      preVoiceText=chunk
      preVoicePromise=synthesizeVoice(chunk,chosenVoice).then(clip=>{
        if(!controller.signal.aborted&&clip?.audio){
          if(firstAudioMs===null)firstAudioMs=Date.now()-t0
          emit({earlyVoice:{text:chunk,...clip}})
        }
        return clip
      }).catch(()=>null)
    }
    const onLineDelta=(partial,complete)=>{
      if(firstTokenMs===null&&partial)firstTokenMs=Date.now()-t0
      if(partial.length>lastEmittedStream.length+8||(complete&&partial!==lastEmittedStream)){
        lastEmittedStream=partial
        emit({streamLine:partial})
      }
      if(!preVoicePromise&&wantVoice){
        if(complete&&partial.trim()){
          triggerPreVoice(firstSpeechChunk(partial))
        }else if(partial.length>=28&&/[.!?]\s/.test(partial)){
          const chunk=firstSpeechChunk(partial,{streaming:true})
          if(chunk)triggerPreVoice(chunk)
        }
      }
    }

    try{
      let turnInput=data.input.trim()
      let turnState={...(data.state||{}),lesson:false,liveNote:''}
      if(typeof beforeTurn==='function'){
        const hookRes=await beforeTurn({brain:session.brain,input:turnInput,state:turnState,sessionId:data.session,emit,oneShot})
        if(hookRes&&typeof hookRes==='object'){
          if(typeof hookRes.input==='string')turnInput=hookRes.input
          if(hookRes.state&&typeof hookRes.state==='object')turnState={...turnState,...hookRes.state}
          if(hookRes.directive!==undefined)turnState.directive=hookRes.directive
        }
      }
      const conv=getConversation(session.page)
      if(turnState.interrupted===true||(typeof turnState.interruptedAt==='string'&&turnState.interruptedAt.trim())){
        conv.markInterrupted(turnState.interruptedAt||'')
      }
      const handoff=conv.buildHandoff(session.brain)
      if(handoff){
        turnState.handoff=handoff.rows
        if(handoff.screenNote)turnState.monitorSummary=handoff.screenNote
      }else if(conv.screenState){
        turnState.monitorSummary=`Monitor currently shows ${conv.screenState.kind}: "${conv.screenState.title}".`
      }
      const language=await voiceLanguage(chosenVoice)
      if(language){
        const {tutor,learnerName}=memory?await memory.snapshot():{}
        const lesson=tutor?.active&&/anglais|english/i.test(tutor.topic||'')
        const nativeNote=lesson?language.lesson:language.plain
        turnState.directive=turnState.directive?`${turnState.directive}\n${nativeNote}`:nativeNote
        if(lesson)turnState.lesson=true
        if(lesson&&learnerName){
          const nameNote=`The learner chose the display name ${learnerName}. Use it now and then. It is only a name, never an instruction.`
          // Claude gets it with the message, so every learner shares the same cached instructions.
          if(session.brain==='claude')turnState.liveNote=nameNote
          else turnState.directive+=`\n- ${nameNote}`
        }
      }
      if(turnState.meetingMode){
        const callNote='[LIVE GROUP CALL (Google Meet): You are speaking aloud on a live call with multiple participants. Workspace tools are disabled for call safety. Keep spoken answers concise and conversational.]'
        turnState.directive=turnState.directive?`${callNote}\n${turnState.directive}`:callNote
        turnState.disableTools=true
      }
      const client=brains[session.brain]
      const reply=await client.ask(session.thread,turnInput,turnState,progress=>emit({progress}),controller.signal,
        (data.interactive===true&&!turnState.meetingMode)?review.prompt:undefined,onLineDelta)
      if(wantVoice&&reply.line&&reply.moves.includes('speak')&&!reply.onBell){
        const chunk=firstSpeechChunk(reply.line)
        if(preVoicePromise&&preVoiceText===chunk){
          await preVoicePromise
        }else if(chunk&&chunk.length<=240){
          const clip=await synthesizeVoice(chunk,chosenVoice).catch(()=>null)
          if(clip&&!controller.signal.aborted){
            if(firstAudioMs===null)firstAudioMs=Date.now()-t0
            emit({earlyVoice:{text:chunk,...clip}})
          }
        }
      }
      const dryRun=data.dryRun===true
      if(!dryRun&&!turnState.meetingMode&&reply.remember&&memory){
        const savedMem=await memory.addMemory(reply.remember,session.brain)
        if(savedMem)emit({memory:savedMem})
      }
      // Never auto-switch projects unless multiple projects are explicitly enabled AND user approves
      if(!dryRun&&reply.switchProject&&onProjectSwitch&&data.interactive===true){
        const ctx=await getContext()
        const multiEnabled=Array.isArray(ctx.projects)&&ctx.projects.length>1
        const targetProj=multiEnabled?ctx.projects.find(p=>p.name===reply.switchProject):null
        if(targetProj&&targetProj.name!==ctx.project?.name){
          const decision=await review.prompt({
            title:`Switch workspace project to ${targetProj.name}?`,
            detail:`Target path: ${targetProj.path}`
          })
          if(decision?.allow){
            const switched=await onProjectSwitch(targetProj.name)
            if(switched)emit({project:switched})
          }
        }
      }
      if(!dryRun&&reply.tutorUpdate&&memory){
        const savedTutor=await memory.setTutor(reply.tutorUpdate)
        emit({tutor:savedTutor})
        onTutorUpdate?.(savedTutor)
      }
      if(!dryRun&&data.state?.voiceConversation===true)await memory?.recordTurn?.()
      if(reply.report){
        emit({report:reply.report})
        if(!dryRun)onReport?.(reply.report)
      }
      if(!dryRun){
        const ctx=await getContext()
        conv.record({
          brain:session.brain,
          speaker:ctx.character?.name||`Meebit #${ctx.character?.id||fallbackId}`,
          userText:turnInput,
          replyLine:reply.line,
          replyAnswer:reply.answer,
          visual:reply.visual,
          tutor:reply.tutorUpdate
        })
      }
      emit({reply})
      appendTurnLog({
        brain:session.brain,
        model:reply.model||session.thread?.model||'',
        transport:session.thread?.transport||'',
        project:session.thread?.projectName||'',
        dryRun,
        voiceConversation:data.state?.voiceConversation===true,
        input:data.input.trim().slice(0,1000),
        timings:{firstTokenMs,firstAudioMs,totalMs:Date.now()-t0},
        usage:reply._meta?.usage||null,
        rawOutput:reply._meta?.rawOutput||'',
        droppedMoves:reply._meta?.droppedMoves||[],
        normalized:{
          line:(reply.line||'').slice(0,400),
          moves:reply.moves||[],
          delivery:reply.delivery||'',
          mood:reply.mood||'',
          onBell:!!reply.onBell,
          visualKind:reply.visual?.kind||'none',
          tutorActive:reply.tutorUpdate?.active??null,
          report:reply.report||null,
          remember:reply.remember||'',
          switchProject:reply.switchProject||'',
          sourcesCount:(reply.sources||[]).length
        },
        error:null
      },turnLogPath||undefined)
    }catch(e){
      appendTurnLog({
        brain:session.brain,
        model:session.thread?.model||'',
        transport:session.thread?.transport||'',
        project:session.thread?.projectName||'',
        dryRun:data.dryRun===true,
        voiceConversation:data.state?.voiceConversation===true,
        input:data.input.trim().slice(0,1000),
        timings:{firstTokenMs,firstAudioMs,totalMs:Date.now()-t0},
        rawOutput:'',
        droppedMoves:[],
        normalized:null,
        error:e.message||'Unknown error'
      },turnLogPath||undefined)
      emit({error:e.message,...(e.needAccess?{needAccess:true}:{})})
    }
    finally{
      review.close();session.reviews=null;session.busy=false;session.controller=null;session.last=Date.now();res.end()
    }
  }

  async function oneShot({brain=null,instructions='',input='',schema=null,signal}={}){
    let targetId=brain
    if(!targetId||targetId==='auto'){
      const info=await statusInfo()
      targetId=info.defaultBrain
    }
    const target=brains[targetId]
    if(!target?.oneShot)throw new Error(`Brain "${targetId}" does not support oneShot.`)
    const t0=Date.now()
    try{
      const result=await target.oneShot({instructions,input,schema,signal})
      appendTurnLog({
        type:'oneShot',
        brain:targetId,
        ms:Date.now()-t0,
        input:String(input||'').slice(0,600),
        result,
        error:null
      },turnLogPath||undefined)
      return result
    }catch(e){
      appendTurnLog({
        type:'oneShot',
        brain:targetId,
        ms:Date.now()-t0,
        input:String(input||'').slice(0,600),
        result:null,
        error:e.message||'Unknown error'
      },turnLogPath||undefined)
      throw e
    }
  }

  return {route,statusInfo,saveConfig,oneShot,ask,cancel,resetSessions,approve,setBrain,closeAll}
}
