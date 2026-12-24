import {transcribe,isServerSttAvailable} from './listen.mjs'
import {createBridge} from './bridge.mjs'
import {voice,voiceLanguage,listVoices,warmupVoice,shutdownVoice,isServerTtsAvailable,estimateCues,playToDevice,stopDevicePlayback,isPlayDeviceAvailable,voiceStatus} from './speech.mjs'
import {inspectMeetEnv,dialGoogleMeet,oneClickJoinMeeting} from './meet.mjs'
import {MemoryStore} from './memory.mjs'
import {WatcherManager} from './watchers.mjs'
import {listProjects,inspectProject} from './projects.mjs'
import {
  DEFAULT_MEEBIT_ID,
  BUNDLED_MEEBITS,
  BUNDLED_IDS,
  padId,
  validMeebitId,
  validAddress,
  describeMeebit,
  authorizeMeebit,
  findGlbPath,
  listLocalDropInIds,
  loadEnvFiles
} from './meebits.mjs'
import http from 'node:http'
import {access,readFile,stat} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {gzip} from 'node:zlib'
import {constants} from 'node:fs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {extname,join} from 'node:path'
import {valid} from './app/actions.js'
import {normalizeVisual} from './prompt.mjs'
import {accessFromEnv,createAccess,isRemote} from './access.mjs'
import {Learners,learnerScope,readKey,scopedMemory} from './learners.mjs'

const ENGINE_ROOT=fileURLToPath(new URL('.',import.meta.url))
loadEnvFiles(ENGINE_ROOT)

export {loadEnvFiles}

const BOOT_ID=crypto.randomUUID()
const SHARED_APP_DIR=join(ENGINE_ROOT,'app')
const PLANNER_BIN=join(ENGINE_ROOT,'work','planner')
const isMain=Boolean(process.argv[1])&&import.meta.url===pathToFileURL(process.argv[1]).href
if(isMain)process.chdir(ENGINE_ROOT)

const port=Number(process.env.MEEBIT_PORT||8799)
const execute=promisify(execFile)
const compress=promisify(gzip)
const PACKED=new Set(['.html','.js','.mjs','.css','.json','.wasm','.onnx','.webmanifest'])
const files=new Map()

// Page files are kept compressed in memory. Browsers keep a copy too and only ask whether it changed.
async function sendFile(req,res,filePath,fill=null){
  const {mtimeMs,size}=await stat(filePath)
  const version=`${mtimeMs}:${size}:${fill||''}`
  let file=files.get(filePath)
  if(file?.version!==version){
    let raw=await readFile(filePath)
    if(fill)raw=Buffer.from(raw.toString('utf8').replaceAll('{{origin}}',fill))
    file={version,raw,packed:PACKED.has(extname(filePath))?await compress(raw):null,etag:createHash('sha1').update(raw).digest('base64url')}
    files.set(filePath,file)
  }
  const packed=file.packed&&/\bgzip\b/.test(req.headers['accept-encoding']||'')
  const etag=`W/"${file.etag}"`
  // “private” keeps Cloudflare from holding files and telling browsers to reuse them for hours.
  // The microphone loads capture.js each time it opens, so that one must not wait for the network.
  res.setHeader('Cache-Control',req.url==='/capture.js'?'private, max-age=3600':'private, no-cache');res.setHeader('ETag',etag);res.setHeader('Vary','Accept-Encoding')
  if(String(req.headers['if-none-match']||'').includes(etag.slice(2))){res.writeHead(304);return res.end()}
  res.writeHead(200,{'Content-Type':mime[extname(filePath)],...(packed?{'Content-Encoding':'gzip'}:{})})
  res.end(packed?file.packed:file.raw)
}
const mime={
  '.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css',
  '.json':'application/json','.glb':'model/gltf-binary','.mjs':'text/javascript',
  '.wasm':'application/wasm','.onnx':'application/octet-stream',
  '.png':'image/png','.txt':'text/plain; charset=utf-8','.webmanifest':'application/manifest+json'
}

const withoutPaths=({model,poses,binary,baseUrl,...rest}={})=>({...rest,...(poses?{poses:true}:{}),...(model&&!String(model).includes('/')?{model}:{})})

export async function isPlannerAvailable(){
  try{
    await access(PLANNER_BIN,constants.X_OK)
    return true
  }catch{
    return false
  }
}

const memory=scopedMemory(new MemoryStore())
// A learner's progress is theirs: only changes to the owner's own lesson are announced to open pages.
const announceTutor=tutor=>{if(!learnerScope.getStore())broadcast({type:'tutor',tutor})}
const hubs=new Set()

async function getCharacter(id){
  const target=validMeebitId(id)||DEFAULT_MEEBIT_ID
  const source=BUNDLED_IDS.has(target)?'bundled':(await findGlbPath(target)?'local':'owned')
  return await describeMeebit(target,{source})
}

async function listAuthorizedCharacters(snap){
  const localIds=await listLocalDropInIds()
  const localSet=new Set(localIds)
  const seen=new Set()
  const ids=[]
  for(const id of [...BUNDLED_MEEBITS.map(m=>m.id),...localIds,...(snap.ownedIds||[])]){
    if(!seen.has(id)){seen.add(id);ids.push(id)}
  }
  return await Promise.all(ids.map(id=>describeMeebit(id,{
    source:BUNDLED_IDS.has(id)?'bundled':(localSet.has(id)?'local':'owned')
  })))
}

const broadcast=payload=>{
  const line='data: '+JSON.stringify(payload)+'\n\n'
  for(const viewers of hubs)for(const v of viewers)v.write(line)
}

const watchers=new WatcherManager({
  cwd:process.cwd(),
  onUpdate:list=>broadcast({type:'watchers',watchers:list}),
  onAlert:alert=>broadcast({type:'alert',alert})
})

async function getProjectContext(name){
  const [projects,project]=await Promise.all([listProjects(),inspectProject(name)])
  return {project,projects}
}

async function switchProject(name,targetMemory=memory,targetBridge=bridge){
  const info=await inspectProject(name)
  await targetMemory.setPrefs({project:info.name})
  targetBridge.resetSessions()
  broadcast({type:'project',project:info})
  return info
}

const bridge=createBridge({
  memory,
  watchers,
  getCharacter,
  getProjectContext,
  onProjectSwitch:name=>switchProject(name,memory,bridge),
  onTutorUpdate:announceTutor
})
warmupVoice()

for(const signal of ['SIGINT','SIGTERM']){
  process.once(signal,()=>{
    watchers.stopAll()
    bridge.closeAll()
    shutdownVoice()
    process.exit(0)
  })
}

const SIMPLE_MOVES=new Map([
  ['wave','wave'],['hi','wave'],['hello','wave'],['hey','wave'],
  ['nod','nod'],['yes','nod'],
  ['jump','jump'],['hop','jump'],
  ['shake','shake'],['shake your head','shake'],['no','shake'],
  ['celebrate','celebrate'],['cheer','celebrate'],['party','celebrate'],
  ['shrug','shrug'],
  ['think','think'],['hmm','think'],
  ['bow','bow'],
  ['spin','spin'],['twirl','spin'],
  ['look left','faceBlue'],['face left','faceBlue'],['look at the monitor','faceBlue'],
  ['look right','faceRed'],['face right','faceRed'],['look at the beacon','faceRed'],
  ['face me','faceMe'],['look at me','faceMe'],
  ['look at the desk','faceDesk'],['face desk','faceDesk'],
  ['walk left','walkBlue'],['go left','walkBlue'],
  ['run left','runBlue'],['hurry left','runBlue'],
  ['walk right','walkRed'],['go right','walkRed'],
  ['run right','runRed'],['hurry right','runRed'],
  ['come back','walkCenter'],['walk center','walkCenter'],['go home','walkCenter'],['center','walkCenter'],
  ['run home','runCenter'],['run center','runCenter'],['run back','runCenter'],
  ['walk to the desk','walkDesk'],['walk desk','walkDesk'],
  ['run to the desk','runDesk'],['run desk','runDesk'],
  ['turn on the beacon','redOn'],['beacon on','redOn'],['turn on the red lamp','redOn'],['red lamp on','redOn'],
  ['turn off the beacon','redOff'],['beacon off','redOff'],['turn off the red lamp','redOff'],['red lamp off','redOff']
])

// The only state a phone may set. Everything else could steer the AI or skip what the Mac keeps track of.
const REMOTE_STATE=['blue','red','x','facing','onBell','lastEvent','voice','muted','voiceConversation','previous','interrupted','interruptedAt']
async function remoteState(given){
  const state=Object.fromEntries(REMOTE_STATE.filter(k=>given?.[k]!==undefined).map(k=>[k,given[k]]))
  // An English voice would drop the lesson rules.
  if(!await voiceLanguage(state.voice))state.voice='Français'
  return {...state,remote:true,disableTools:true}
}

function matchPureJsMoves(action){
  const direct=action.toLowerCase().replace(/[?!.]+$/,'').trim()
  if(SIMPLE_MOVES.has(direct))return [SIMPLE_MOVES.get(direct)]
  const parts=direct.split(/(?:,\s*|\s+and\s+then\s+|\s+then\s+|\s+and\s+)/i).map(s=>s.trim()).filter(Boolean)
  if(parts.length>1){
    const matched=[]
    for(const part of parts){
      if(!SIMPLE_MOVES.has(part))return null
      matched.push(SIMPLE_MOVES.get(part))
    }
    return matched.slice(0,8)
  }
  return null
}

function pureJsQuestionReply(question,state){
  const q=String(question||'').toLowerCase()
  if(/\b(beacon|red lamp|red light|lamp|light)\b/.test(q)&&state&&typeof state.red==='boolean'){
    return {moves:['faceRed','speak'],line:`The beacon is currently ${state.red?'on':'off'}.`}
  }
  if(/\b(who are you|what are you|your name|introduce)\b/.test(q)){
    return {moves:['wave','speak'],line:`I'm your Meebit on stage. Ask me to wave, jump, spin, or connect an AI brain in Setup.`}
  }
  return {
    moves:['nod','speak'],
    line:`I'm in local demo mode. Try asking me to wave, jump, spin, or toggle the beacon—or add an AI key in Setup.`
  }
}

let pending=0, speaking=0
const planner=async (input,state)=>{
  const prefix=input.match(/^(?:when|whenever|if|once|on) (?:i ring (?:the |a )?bell|(?:the |a )?bell(?: rings| sounds)?)[, ]+/i)
  const command=(prefix?input.slice(prefix[0].length):input).replace(/^(?:please |(?:can|could|would) you (?:please )?)/i,'')
  const context=state ? 'Red beacon is '+(state.red?'on':'off')+'. ' : ''
  const opts={timeout:20000,maxBuffer:8192}
  const hasNativePlanner=await isPlannerAvailable()

  const ask=command.match(/^ask[ :,]+(.+)/i)
  if(ask || /^(who|what|where|why|how|which|do you|are you|is the)\b/i.test(command)){
    const q=ask?.[1]||command
    if(hasNativePlanner){
      try{
        const {stdout}=await execute(PLANNER_BIN,['--reply',context+q],opts)
        if(stdout.trim()&&stdout.trim()!=='unavailable'){
          return {onBell:!!prefix,moves:['speak'],line:stdout.trim()}
        }
      }catch{}
    }
    const fallback=pureJsQuestionReply(q,state)
    return {onBell:!!prefix,...fallback}
  }

  const speech=command.match(/^(?:(.+?)(?:,? (?:and |then |and then )?|,))?(?:say|speak|repeat)[ :,]+(.+)/i)
  let action=speech?(speech[1]||'').trim():command
  if(state && state.blue!==state.red){
    action=action.replace(/(?:the )?(?:light|lamp) (?:that is|that's|which is) (off|on)\b/gi,(_,position)=>
      (state.blue===(position.toLowerCase()==='on')?'the blue lamp':'the red lamp'))
  }
  const line=speech?.[2].replace(/^["“]|["”]$/g,'').trim()
  let plan={onBell:false,moves:[]}
  const pureMoves=action?matchPureJsMoves(action):null
  if(pureMoves){
    plan.moves.push(...pureMoves)
  }else if(action){
    let resolved=false
    if(hasNativePlanner){
      try{
        const {stdout}=await execute(PLANNER_BIN,[action],opts)
        const parsed=JSON.parse(stdout)
        if(Array.isArray(parsed.moves)&&parsed.moves.length){
          plan=parsed
          if(plan.moves.at(-1)==='stop'&&plan.moves.length>1)plan.moves.pop()
          resolved=true
        }
      }catch{}
    }
    if(!resolved){
      plan={
        onBell:!!prefix,
        moves:['shrug','speak'],
        line:line||'Try walking, waving, jumping, spinning, or toggling the beacon—or connect an AI brain in Setup.'
      }
      return plan
    }
  }
  if(line){plan.line=line;plan.moves.push('speak')}
  if(prefix)plan.onBell=true
  return plan
}

function serve(port,opts={}){
  const optional=typeof opts==='boolean'?opts:!!opts.optional
  const appRoot=opts.appDir||SHARED_APP_DIR
  const activeMemory=opts.memory||memory
  const activeBridge=opts.bridge||bridge
  const activeWatchers=opts.watchers||watchers
  const customRoutes=typeof opts.routes==='function'?opts.routes:null
  const customTranscribe=typeof opts.speech?.transcribe==='function'?opts.speech.transcribe:null
  const customSpeak=typeof opts.speech?.speak==='function'?opts.speech.speak:null
  const profileDefaultBrain=opts.profile?.defaultBrain||null
  const bindHost=typeof opts.host==='string'&&opts.host.trim()?opts.host.trim():'127.0.0.1'
  const lock=opts.access||null
  const learners=opts.learners||new Learners()
  learners.stamp=lock?.stamp
  // Read now, so places are tied to this code even if nobody visits before it changes.
  if(lock)learners.load()
  let boundPort=port
  let host=bindHost+':'+boundPort, origin='http://'+host
  const extraOrigins=Array.isArray(opts.allowedOrigins)&&opts.allowedOrigins.length?opts.allowedOrigins:null
  const buildAllowed=()=>{
    const loopbackOrigins=(bindHost==='127.0.0.1'||bindHost==='localhost')
      ? [`http://127.0.0.1:${boundPort}`,`http://localhost:${boundPort}`]
      : [origin]
    const allowedOriginSet=new Set([...loopbackOrigins,...(extraOrigins||[]),...(lock?[lock.origin]:[])])
    const allowedHostSet=new Set([...allowedOriginSet].map(o=>{try{return new URL(o).host}catch{return ''}}).filter(Boolean))
    return {allowedOriginSet,allowedHostSet}
  }
  let {allowedOriginSet,allowedHostSet}=buildAllowed()
  const viewers=new Set()
  const webcamViewers=new Set()
  hubs.add(viewers)
  let latest=null
  const localBroadcast=payload=>{
    const line='data: '+JSON.stringify(payload)+'\n\n'
    for(const v of viewers)v.write(line)
  }
  const handle=async(req,res,learner)=>{
    const send=(code,data)=>{
      if(res.headersSent||res.writableEnded)return
      res.writeHead(code,{'Content-Type':'application/json'})
      res.end(JSON.stringify(data))
    }
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
    if(req.url==='/detect.js')res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'")
    const reqOrigin=req.headers.origin&&allowedOriginSet?.has(req.headers.origin)?req.headers.origin:origin
    let reqUrl
    try{reqUrl=new URL(req.url,reqOrigin)}catch{return send(400,{})}
    const pathname=reqUrl.pathname
    const navigation=req.method==='GET' && pathname==='/' &&
      req.headers['sec-fetch-mode']==='navigate' && req.headers['sec-fetch-dest']==='document'
    const originAllowed=!req.headers.origin||allowedOriginSet.has(req.headers.origin)
    const foreign=!originAllowed || (!extraOrigins&&['cross-site','same-site'].includes(req.headers['sec-fetch-site']))
    const hostOk=allowedHostSet.has(req.headers.host)
    if(!hostOk || (!navigation&&foreign))return send(403,{})
    try {
      const path=req.url
      const remote=isRemote(req)&&!extraOrigins
      if(remote){
        if(!lock)return send(403,{})
        if(lock.guard(req,pathname,learner,send))return
      }
      if(customRoutes){
        const handled=await customRoutes(req,res,{pathname,reqUrl,send,origin:reqOrigin,bridge:activeBridge,memory:activeMemory,broadcast:localBroadcast})
        if(handled)return
      }
      if(pathname==='/transcribe')return customTranscribe?await customTranscribe(req,res,send,reqOrigin):await transcribe(req,res,send,reqOrigin)

      if(req.method==='GET'){
        if(pathname==='/voice-ready'){
          if(customTranscribe)return send(200,{pcm16:true,provider:'custom',browserFallback:true})
          const pcm16=await isServerSttAvailable()
          return send(200,{pcm16,browserFallback:true,lastVoice:voiceStatus()})
        }
        // Read each time: an update can replace the page files without a restart.
        if(pathname==='/version')return send(200,{version:JSON.parse(await readFile(new URL('./package.json',import.meta.url),'utf8')).version})
        if(pathname==='/learners')return send(200,await learners.board({me:learner,owner:!isRemote(req)}))
        if(pathname==='/bootstrap'){
          const snap=await activeMemory.snapshot()
          const place={learner:learner&&{name:learner.name,code:learner.code,access:isRemote(req)?learner.access:'code'},trusted:!isRemote(req),lapsed:!learner&&learners.hadCookie(req),board:await learners.board({me:learner,owner:!isRemote(req)})}
          if(learner)res.setHeader('Set-Cookie',learners.cookie(learner,isRemote(req)))
          if(remote){
            const [voices,brains,character,serverStt]=await Promise.all([
              listVoices(),activeBridge.statusInfo(),getCharacter(snap.characterId),
              customTranscribe?true:isServerSttAvailable()
            ])
            return send(200,{
              ...place,bootId:BOOT_ID,defaultCharacterId:character.id,characters:[withoutPaths(character)],
              memory:{characterId:snap.characterId,voice:snap.voice,bargeIn:snap.bargeIn,tutor:learner?snap.tutor:null},
              voices,brains:{claude:withoutPaths(brains.claude),defaultBrain:'claude'},defaultBrain:'claude',
              capabilities:{serverTts:customSpeak?true:isServerTtsAvailable(),serverStt}
            })
          }
          const [voices,brains,projCtx,chars,serverStt,macosPlanner]=await Promise.all([
            listVoices(),
            activeBridge.statusInfo(),
            getProjectContext(snap.project),
            listAuthorizedCharacters(snap),
            customTranscribe?Promise.resolve(true):isServerSttAvailable(),
            isPlannerAvailable()
          ])
          return send(200,{
            ...place,
            bootId:BOOT_ID,
            defaultCharacterId:DEFAULT_MEEBIT_ID,
            characters:chars,
            bundledLimit:BUNDLED_MEEBITS.length,
            vaultLimit:BUNDLED_MEEBITS.length,
            wallet:snap.wallet||null,
            memory:snap,
            watchers:activeWatchers.list(),
            voices,
            brains,
            defaultBrain:profileDefaultBrain||brains?.defaultBrain||'demo',
            capabilities:{
              serverTts:customSpeak?true:isServerTtsAvailable(),
              serverStt,
              macosPlanner
            },
            projects:projCtx.projects,
            activeProject:projCtx.project
          })
        }
        if(pathname==='/projects'){
          const snap=await activeMemory.snapshot()
          const projCtx=await getProjectContext(snap.project)
          return send(200,{projects:projCtx.projects,activeProject:projCtx.project})
        }
        if(pathname==='/memory')return send(200,await activeMemory.snapshot())
        if(pathname==='/watchers')return send(200,{watchers:activeWatchers.list()})
        if(pathname==='/meet/status'){
          const env=await inspectMeetEnv(boundPort)
          return send(200,{...env,mirrors:webcamViewers.size,playDevice:isPlayDeviceAvailable()})
        }
        if(path==='/events'||path==='/events?v=3'){res.writeHead(204);res.end();return}
        if(pathname==='/events'&&reqUrl.searchParams.get('v')==='4'){
          res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'})
          res.write(': connected\n\n')
          if(remote){
            return  // Only tells the page it is connected. Projects, memories and alerts stay on the Mac.
          }
          if(reqUrl.searchParams.get('role')==='webcam'){
            webcamViewers.add(res)
            res.on('close',()=>{webcamViewers.delete(res)})
          }else{
            viewers.add(res)
            res.on('close',()=>{viewers.delete(res);if(!viewers.size) latest=null})
          }
          return
        }
        if(pathname==='/observe')return send(200,{viewers:viewers.size,state:latest,watchers:activeWatchers.list()})

        const snap=await activeMemory.snapshot()
        const activeChar=await getCharacter(snap.characterId)
        const bodyMatch=pathname.match(/^\/body\/(\d+)\.glb$/)
        if(bodyMatch){
          const auth=await authorizeMeebit(bodyMatch[1],{wallet:snap.wallet,ownedIds:snap.ownedIds})
          if(!auth.ok)return send(auth.status,{error:auth.error})
          const glbPath=await findGlbPath(auth.id)
          if(!glbPath){
            return send(404,{error:`GLB for Meebit #${auth.id} not found locally. Drop ${padId(auth.id)}.glb into assets/ or set MEEBIT_ASSETS_DIR.`})
          }
          return await sendFile(req,res,glbPath)
        }
        const poseMatch=pathname.match(/^\/poses\/(\d+)\.json$/)
        if(poseMatch){
          const auth=await authorizeMeebit(poseMatch[1],{wallet:snap.wallet,ownedIds:snap.ownedIds})
          if(!auth.ok)return send(auth.status,{error:auth.error})
          const info=await getCharacter(auth.id)
          if(!info.poses)return send(404,{error:'MeebMouth poses are only available for Human Meebits.'})
          const bytes=await readFile(info.poses)
          res.writeHead(200,{'Content-Type':mime['.json']});return res.end(bytes)
        }
        if(pathname==='/character.json')return send(200,remote?withoutPaths(activeChar):activeChar)
        if(!/^\/[a-zA-Z0-9_.\/-]*$/.test(pathname)||pathname.includes('..'))return send(404,{})
        let filePath=null
        if(pathname==='/body.glb'){
          filePath=activeChar.model
          if(!filePath){
            return send(404,{error:`GLB for Meebit #${activeChar.id} not found locally. Drop ${padId(activeChar.id)}.glb into assets/ or set MEEBIT_ASSETS_DIR.`})
          }
        }
        else if(pathname==='/poses.json'){
          filePath=activeChar.poses
          if(!filePath)return send(404,{error:'MeebMouth poses are only available for Human Meebits.'})
        }
        else{
          const rel=pathname==='/'?'index.html':pathname.slice(1)
          if(!mime[extname(rel)])return send(404,{})
          const candidate=join(appRoot,rel)
          try{await access(candidate,constants.R_OK);filePath=candidate}
          catch{
            const shared=join(SHARED_APP_DIR,rel)
            try{await access(shared,constants.R_OK);filePath=shared}
            catch{return send(404,{})}
          }
        }
        if(!filePath||!mime[extname(filePath)])return send(404,{})
        return await sendFile(req,res,filePath,pathname==='/'?lock?.origin||origin:null)
      }

      if(req.method==='DELETE'){
        const placeMatch=pathname.match(/^\/learners\/([0-9a-f-]{36})$/)
        if(placeMatch){
          if(!await learners.remove(placeMatch[1]))return send(404,{error:'Learner not found'})
          return send(200,await learners.board({me:learner,owner:true}))
        }
        const memMatch=pathname.match(/^\/memory\/([a-zA-Z0-9-]+)$/)
        if(memMatch){
          if(memMatch[1]==='all'){await activeMemory.clearMemories();return send(200,await activeMemory.snapshot())}
          await activeMemory.removeMemory(memMatch[1])
          return send(200,await activeMemory.snapshot())
        }
        const watchMatch=pathname.match(/^\/watch\/([a-zA-Z0-9-]+)$/)
        if(watchMatch){
          if(!activeWatchers.remove(watchMatch[1]))return send(404,{error:'Watcher not found'})
          return send(200,{watchers:activeWatchers.list()})
        }
        return send(404,{})
      }

      const contentType=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase()
      if(req.method!=='POST'||contentType!=='application/json')return send(400,{})
      const maxJsonBytes=(pathname==='/brain/turn'||pathname==='/codex/turn'||pathname==='/voice/play')?6_000_000:32768
      let body=''
      for await(const chunk of req){body+=chunk;if(body.length>maxJsonBytes)return send(413,{})}
      const data=body?JSON.parse(body):{}

      if(pathname==='/setup'||pathname==='/brain/config'){
        try{
          if(typeof activeBridge.saveConfig==='function'){
            const saved=await activeBridge.saveConfig(data)
            const brains=saved?.brains||saved?.status||await activeBridge.statusInfo()
            return send(200,{ok:true,...(saved&&typeof saved==='object'?saved:{}),brains})
          }
          return await activeBridge.route('/brain/config',data,req,res,send,reqOrigin)
        }catch(e){
          return send(400,{error:e.message||'Could not save brain configuration.'})
        }
      }
      if(pathname==='/learners/join'){
        const away=isRemote(req)
        const how={
          code:data.code,apiKey:data.apiKey,trusted:!away,
          checkCode:match=>away&&lock?lock.attempt(req,match):match()?'ok':'wrong',
          isPassword:given=>!!lock?.isPassword(given)
        }
        const result=learner?await learners.unlock(learner,how):await learners.join({...how,name:data.name})
        if(!result.learner)return send(result.status,{error:result.error,needCode:!!result.needCode,needName:!!result.needName})
        const me=result.learner
        res.setHeader('Set-Cookie',learners.cookie(me,away))
        return send(200,{learner:{name:me.name,code:me.code,access:away?me.access:'code'},tutor:(await me.memory.snapshot()).tutor,board:await learners.board({me,owner:!away})})
      }
      // Learners never share a conversation, whatever page id their browser sends.
      if(learner&&pathname.startsWith('/brain/')&&typeof data.page==='string')data.page=learner.id+':'+data.page
      if(remote){
        if(pathname==='/state'||pathname==='/webcam/sync')return send(200,{})
        // From a phone, the AI can only talk: no files, no commands, no approvals.
        if(pathname==='/brain/open'){data.brain='claude';data.remote=true}
        if(pathname==='/brain/turn'){
          data.interactive=false
          delete data.dryRun
          data.state=await remoteState(data.state)
        }
      }
      if(path.startsWith('/codex/')||path.startsWith('/brain/'))return await activeBridge.route(path,data,req,res,send,reqOrigin)
      if(pathname==='/state'){if(viewers.size) latest=data;return send(200,{})}
      if(pathname==='/webcam/sync'){
        if(webcamViewers.size){
          const line='data: '+JSON.stringify({type:'webcam',state:data})+'\n\n'
          for(const w of webcamViewers)w.write(line)
        }
        return send(200,{ok:true,mirrors:webcamViewers.size})
      }
      if(pathname==='/meet/dial'){
        try{
          return send(200,await dialGoogleMeet({url:data.url,launchObs:!!data.launchObs,port:boundPort}))
        }catch(e){
          return send(400,{error:e.message||'Could not open Google Meet.'})
        }
      }
      if(pathname==='/api/join-meeting'){
        try{
          return send(200,await oneClickJoinMeeting({url:data.url,port:boundPort}))
        }catch(e){
          return send(500,{error:e.message||'Could not launch Google Meet.'})
        }
      }
      if(pathname==='/voice/play'){
        try{
          return send(200,await playToDevice(data.audio,data.device))
        }catch(e){
          return send(500,{error:e.message||'Could not play audio to device. Run npm run build:macos or select Chrome audio output.'})
        }
      }
      if(pathname==='/voice/stop'){
        stopDevicePlayback()
        return send(200,{ok:true})
      }
      if(pathname==='/project'){
        const name=String(data.name||data.path||'').trim()
        if(!name)return send(400,{error:'Project name required'})
        const activeProject=await switchProject(name,activeMemory,activeBridge)
        return send(200,{activeProject,projects:await listProjects()})
      }
      if(pathname==='/tutor'){
        // Learners can start or stop the course, but only Elliot changes their level.
        const tutor=learner?await activeMemory.setTutor({active:data.active}):data.clear?await activeMemory.clearTutor():await activeMemory.setTutor(data)
        announceTutor(tutor)
        return send(200,{tutor})
      }
      if(pathname==='/wallet'){
        if(data.disconnect){
          await activeMemory.setPrefs({wallet:null,ownedIds:[]})
          let snap=await activeMemory.snapshot()
          if(!BUNDLED_IDS.has(snap.characterId)&&!(await findGlbPath(snap.characterId))){
            snap=await activeMemory.setPrefs({characterId:DEFAULT_MEEBIT_ID})
          }
          const chars=await listAuthorizedCharacters(snap)
          return send(200,{wallet:null,characters:chars})
        }
        const addr=validAddress(data.address)
        if(!addr)return send(400,{error:'Enter a valid 0x Ethereum address.'})
        await activeMemory.setPrefs({wallet:addr,ownedIds:[]})
        const snap=await activeMemory.snapshot()
        const chars=await listAuthorizedCharacters(snap)
        return send(200,{wallet:addr,characters:chars})
      }
      if(pathname==='/meebit/use'){
        const snap=await activeMemory.snapshot()
        const auth=await authorizeMeebit(data.id,{wallet:snap.wallet,ownedIds:snap.ownedIds})
        if(!auth.ok)return send(auth.status,{error:auth.error})
        const glbPath=await findGlbPath(auth.id)
        if(!glbPath){
          return send(404,{error:`GLB for Meebit #${auth.id} is not available locally. Drop ${padId(auth.id)}.glb into assets/ or set MEEBIT_ASSETS_DIR.`})
        }
        const nextOwned=(BUNDLED_IDS.has(auth.id)||auth.source==='local')?snap.ownedIds:[...(snap.ownedIds||[]),auth.id]
        const updated=await activeMemory.setPrefs({characterId:auth.id,ownedIds:nextOwned})
        const [character,chars]=await Promise.all([getCharacter(auth.id),listAuthorizedCharacters(updated)])
        broadcast({type:'memory',memory:updated,characters:chars})
        return send(200,{ok:true,source:auth.source,character,characters:chars})
      }
      if(pathname==='/memory'){
        if(typeof data.text==='string')await activeMemory.addMemory(data.text,data.brain||'user')
        if(data.bellRule)await activeMemory.setBellRule(data.bellRule)
        const prefs={...data}
        if(prefs.characterId!==undefined){
          const cur=await activeMemory.snapshot()
          const auth=await authorizeMeebit(prefs.characterId,{wallet:cur.wallet,ownedIds:cur.ownedIds})
          if(!auth.ok)return send(auth.status,{error:auth.error})
          prefs.characterId=auth.id
        }
        if(prefs.characterId!==undefined||prefs.voice!==undefined||prefs.bargeIn!==undefined||prefs.brain!==undefined||prefs.project!==undefined){
          await activeMemory.setPrefs(prefs)
        }
        const snap=await activeMemory.snapshot()
        broadcast({type:'memory',memory:snap})
        return send(200,snap)
      }
      if(pathname==='/watch'){
        try{
          const snap=await activeMemory.snapshot()
          const proj=await inspectProject(data.project||snap.project)
          const created=activeWatchers.create({
            name:data.name,
            command:data.command,
            intervalSeconds:data.intervalSeconds||0,
            cwd:proj.path,
            project:proj.name
          })
          return send(201,{watcher:created,watchers:activeWatchers.list()})
        }catch(e){return send(422,{error:e.message})}
      }
      const rerunMatch=pathname.match(/^\/watch\/([a-zA-Z0-9-]+)\/run$/)
      if(rerunMatch){
        const updated=activeWatchers.runNow(rerunMatch[1])
        if(!updated)return send(404,{error:'Watcher not found or already running'})
        return send(200,{watcher:updated,watchers:activeWatchers.list()})
      }
      if(pathname==='/event'){
        const type=String(data.type||'alert').slice(0,40)
        if(type==='bell'){
          if(viewers.size!==1)return send(409,{error:'Open exactly one stage'})
          const id=crypto.randomUUID()
          for(const v of viewers)v.write('data: '+JSON.stringify({id,plan:{event:'bell'}})+'\n\n')
          return send(202,{id})
        }
        const alert={
          type,
          severity:['error','warning','success','info'].includes(data.severity)?data.severity:'info',
          name:String(data.title||data.name||'External event').slice(0,80),
          summary:String(data.summary||data.detail||'').slice(0,260),
          detail:String(data.detail||data.summary||'').slice(0,6000),
          spoken:String(data.spoken||data.summary||data.title||'Something just happened.').slice(0,240)
        }
        broadcast({type:'alert',alert})
        return send(202,{ok:true,alert})
      }
      if(pathname==='/act'){
        const candidate=data?.event==='bell'?data:{onBell:false,...data}
        if(!valid(candidate)&&candidate?.event!=='bell')return send(422,{error:'Unknown move'})
        if(viewers.size!==1)return send(409,{error:'Open exactly one stage'})
        const safePlan=candidate?.event==='bell'?candidate:{...candidate,visual:candidate.visual!==undefined?normalizeVisual(candidate.visual):undefined}
        const id=crypto.randomUUID()
        for(const v of viewers)v.write('data: '+JSON.stringify({id,plan:safePlan})+'\n\n')
        return send(202,{id})
      }
      if(pathname==='/voice'&&typeof data.line==='string'&&data.line.trim()&&data.line.length<=240){
        if(speaking>=12)return send(429,{})
        speaking++
        try{
          if(customSpeak)return send(200,await customSpeak(data.line,data.voice))
          if(!isServerTtsAvailable()){
            const cleanLine=data.line.trim()
            const cues=estimateCues(cleanLine)
            return send(200,{fallback:'browser',line:cleanLine,cues,mouthCues:cues})
          }
          return send(200,await voice(data.line,data.voice))
        }catch{
          const cleanLine=data.line.trim()
          const cues=estimateCues(cleanLine)
          return send(200,{fallback:'browser',line:cleanLine,cues,mouthCues:cues})
        }finally{speaking--}
      }
      if(pathname==='/plan'&& typeof data.input==='string' && data.input.trim() && data.input.length<=240){
        if(pending>=2)return send(429,{error:'Planner busy. Try again shortly.'})
        pending++
        try{
          const plan=await planner(data.input.trim(),data.state)
          if(!valid(plan))return send(422,{error:'Try walking, looking, waving, nodding, jumping, shrugging, celebrating, or switching a lamp.'})
          return send(200,plan)
        }catch{
          return send(200,{
            onBell:false,
            moves:['shrug','speak'],
            line:'Try asking me to wave, jump, spin, or toggle the beacon—or connect an AI brain in Setup.'
          })
        }finally{pending--}
      }
      send(404,{})
    }catch{send(400,{})}
  }
  const server=http.createServer(async(req,res)=>{
    const pathname=String(req.url).split('?')[0]
    const visit=pathname==='/bootstrap'||pathname==='/voice'||pathname==='/transcribe'||pathname.startsWith('/brain/')
    const learner=await learners.fromRequest(req,{visit}).catch(()=>null)
    // Held for this request only: never saved, never logged.
    if(learner?.access==='own')learner.apiKey=readKey(req)
    learnerScope.run(learner,()=>handle(req,res,learner))
  })
  if(optional)server.on('error',error=>{
    if(error.code!=='EADDRINUSE')throw error
    console.warn(`Port ${port} is already in use.`)
  })
  server.listen(port,bindHost,()=>{
    const addr=server.address()
    if(addr&&typeof addr==='object'&&addr.port){
      boundPort=addr.port
      host=bindHost+':'+boundPort
      origin='http://'+host
      ;({allowedOriginSet,allowedHostSet}=buildAllowed())
    }
    console.log(origin)
  })
  return {server,bridge:activeBridge,memory:activeMemory,close:()=>{server.close();activeBridge.closeAll()}}
}

export function createServer({port:customPort=port,optional=false,appDir=null,stateDir=null,profile=null,hooks=null,routes=null,speech=null,host='127.0.0.1',allowedOrigins=null,access=null,learners:learnerOptions=null}={}){
  if(access)access=createAccess(access)
  if(appDir||stateDir||profile||hooks||routes||speech||host!=='127.0.0.1'||allowedOrigins||access||learnerOptions){
    const mem=scopedMemory(new MemoryStore(stateDir?join(stateDir,'memory.json'):undefined))
    const learners=new Learners({...(stateDir?{dir:stateDir}:{}),...learnerOptions})
    let customBridge
    customBridge=createBridge({
      memory:mem,
      watchers,
      getCharacter,
      getProjectContext,
      onProjectSwitch:name=>switchProject(name,mem,customBridge),
      onTutorUpdate:announceTutor,
      beforeTurn:hooks?.beforeTurn||null,
      onReport:hooks?.onReport||null,
      profile,
      turnLogPath:stateDir?join(stateDir,'turns.jsonl'):null,
      speak:speech?.speak||null
    })
    return serve(customPort,{optional,appDir,memory:mem,bridge:customBridge,watchers,routes,profile,speech,host,allowedOrigins,access,learners})
  }
  return serve(customPort,{optional})
}

if(isMain){
  serve(port,{access:accessFromEnv()})
}
