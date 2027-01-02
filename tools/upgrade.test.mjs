import test from 'node:test'
import assert from 'node:assert/strict'
import {chmod,mkdir,mkdtemp,readdir,readFile,rm,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {extname,join,relative} from 'node:path'
import {execFileSync} from 'node:child_process'
import {valid,splitSpeech} from '../app/actions.js'
import {endpoint} from '../app/endpoint.js'
import {parseTranscript} from '../app/history.js'
import {actions,buildInstructions,normalizeReply,normalizeVisual,extractStreamingLine,firstSpeechChunk} from '../prompt.mjs'
import * as spanish from '../languages/es.mjs'
import {pickCandidate} from '../listen.mjs'
import * as frText from '../app/lang/fr.js'
import * as esText from '../app/lang/es.js'
import {pickLanguage} from '../app/i18n.js'
import {voiceLanguage,pcm16ToWav,fastMouthCues,estimateCues,speechParts} from '../speech.mjs'
import {
  DEFAULT_MEEBIT_ID,
  BUNDLED_MEEBITS,
  BUNDLED_IDS,
  POSES_MALE_HIGH,
  POSES_MALE_LOW,
  POSES_FEMALE_HIGH,
  findGlbPath,
  authorizeMeebit,
  inspectGlbHead,
  describeMeebit
} from '../meebits.mjs'
import {MemoryStore} from '../memory.mjs'
import {WatcherManager} from '../watchers.mjs'
import {GeminiBrain,isSecretPath,safeWorkspacePath,sanitizeImages} from '../gemini.mjs'
import {ClaudeBrain,claudeAvailability} from '../claude.mjs'
import {handleRpcMessage,MCP_TOOLS,VOICE_FIRST_INSTRUCTIONS} from '../mcp.mjs'
import {validateMeetUrl} from '../meet.mjs'
import {OpenAIBrain,openaiAvailability,isLocalBaseUrl} from '../openai.mjs'
import {Codex,codexAvailability,findCodexBinary} from '../codex.mjs'
import {DemoBrain,BRAIN_IDS,createBridge} from '../bridge.mjs'
import {createServer} from '../server.mjs'
import {ConversationLog} from '../conversation.mjs'
import {DEFAULT_PROJECT,listProjects,resolveProject,inspectProject} from '../projects.mjs'
import {EventEmitter} from 'node:events'

function makeSyntheticGlb(nodes){
  const json=Buffer.from(JSON.stringify({asset:{version:'2.0'},nodes}),'utf8')
  const padLen=(4-(json.length%4))%4
  const padded=padLen?Buffer.concat([json,Buffer.alloc(padLen,0x20)]):json
  const totalLen=12+8+padded.length
  const buf=Buffer.alloc(totalLen)
  buf.write('glTF',0,'ascii')
  buf.writeUInt32LE(2,4)
  buf.writeUInt32LE(totalLen,8)
  buf.writeUInt32LE(padded.length,12)
  buf.writeUInt32LE(0x4E4F534A,16) // JSON
  padded.copy(buf,20)
  return buf
}

test('expanded moves and normalizeReply validate cleanly',()=>{
  assert.equal(valid({onBell:false,moves:['walkDesk','celebrate','shrug','think','bow','spin','speak'],line:'All good!'}),true)
  assert.equal(valid({onBell:false,moves:['flyToMars']}),false)
  const norm=normalizeReply({line:'Hi',answer:'',moves:[],delivery:'moving',onBell:false,mood:'happy',remember:'User prefers concise answers.'})
  assert.deepEqual(norm.moves,['speak'])
  assert.equal(norm.answer,'Hi')
  assert.equal(norm.mood,'happy')
  assert.equal(norm.remember,'User prefers concise answers.')
})

test('barge-in endpoint requires sustained high-confidence speech and supports seeding',()=>{
  const frame=new Int16Array(512).fill(900)
  const gate=endpoint({onsetThreshold:.86,onsetFrames:7})
  for(let i=0;i<30;i++)assert.equal(gate.push(frame,.75),undefined)
  let started=false
  for(let i=0;i<7;i++){
    if(gate.push(frame,.92)==='start')started=true
  }
  assert.equal(started,true)
  const carried=gate.peek()
  assert.ok(carried.length>=7)
  const next=endpoint()
  next.seed(carried)
  const clip=next.take()
  assert.equal(clip.length,carried.length*512)
})

test('parseTranscript handles all 5 public brain headers cleanly',()=>{
  const raw=[
    'You','Compare brains',
    'Meebit #5061 · Demo','Demo ready.',
    'Meebit #5061 · Claude','Claude online.',
    'Meebit #5061 · Gemini · Web search','Gemini online.',
    'Meebit #5061 · OpenAI / Ollama','OpenAI online.',
    'Meebit #5061 · Codex CLI','Codex online.'
  ].join('\n')
  const {messages}=parseTranscript(raw,'Meebit #5061')
  assert.equal(messages.length,6)
  for(let i=1;i<messages.length;i++)assert.equal(messages[i].who,'Meebit #5061')
})

test('roster has exact 4 bundled Meebits (default #5061), excludes #4506 and #8506, and selects male/female poses',async()=>{
  assert.equal(DEFAULT_MEEBIT_ID,5061)
  assert.equal(BUNDLED_MEEBITS.length,4)
  assert.deepEqual(BUNDLED_MEEBITS.map(m=>m.id),[5061,8614,8473,14155])
  assert.equal(BUNDLED_IDS.has(4506),false)
  assert.equal(BUNDLED_IDS.has(8506),false)

  const assetFiles=await readdir(join(process.cwd(),'assets'))
  assert.equal(assetFiles.includes('04506.glb'),false,'04506.glb must NOT be bundled in assets/')
  assert.equal(assetFiles.includes('08506.glb'),false,'08506.glb must NOT be bundled in assets/')
  for(const expected of ['05061.glb','08614.glb','08473.glb','14155.glb']){
    assert.equal(assetFiles.includes(expected),true,`missing bundled asset ${expected}`)
  }

  const expectedPoses={
    5061:{head:'meebits_head_male',poseFile:POSES_MALE_HIGH},
    8614:{head:'meebits_head_male',poseFile:POSES_MALE_HIGH},
    8473:{head:'meebits_head_female',poseFile:POSES_FEMALE_HIGH},
    14155:{head:'meebits_head_female',poseFile:POSES_FEMALE_HIGH}
  }
  for(const [idStr,exp] of Object.entries(expectedPoses)){
    const id=Number(idStr)
    const glbPath=await findGlbPath(id)
    assert.ok(glbPath&&glbPath.startsWith(join(process.cwd(),'assets')),`expected local assets/ GLB for #${id}`)
    const headInfo=await inspectGlbHead(glbPath)
    assert.equal(headInfo.head,exp.head)
    assert.equal(headInfo.human,true)
    assert.equal(headInfo.poseFile,exp.poseFile)
    const desc=await describeMeebit(id)
    assert.equal(desc.label,`Meebit #${id}`)
    assert.equal(desc.available,true)
    assert.equal(desc.poses,exp.poseFile)
    assert.equal(desc.source,'bundled')
  }

  // Zero CDN fetches by default: missing ID returns null locally without touching fetch
  const origFetch=globalThis.fetch
  let fetched=false
  globalThis.fetch=()=>{fetched=true;throw new Error('Unexpected network fetch')}
  try{
    assert.equal(await findGlbPath(9999),null)
    assert.equal(fetched,false)
  }finally{
    globalThis.fetch=origFetch
  }

  // Synthetic heavy-jaw male -> POSES_MALE_LOW, non-human -> human:false, poseFile:null
  const dir=await mkdtemp(join(tmpdir(),'meeb-glb-'))
  try{
    const beardGlb=join(dir,'01234.glb')
    await writeFile(beardGlb,makeSyntheticGlb([{name:'meebits_head_male'},{name:'meebits_jaw_fullbeard'}]))
    const beardInfo=await inspectGlbHead(beardGlb)
    assert.equal(beardInfo.human,true)
    assert.equal(beardInfo.poseFile,POSES_MALE_LOW)

    const pigGlb=join(dir,'09998.glb')
    await writeFile(pigGlb,makeSyntheticGlb([{name:'meebits_head_male_pig'}]))
    const pigInfo=await inspectGlbHead(pigGlb)
    assert.equal(pigInfo.head,'meebits_head_male_pig')
    assert.equal(pigInfo.human,false)
    assert.equal(pigInfo.poseFile,null)

    // Local drop-in via MEEBIT_ASSETS_DIR + custom pose override
    const prevAssets=process.env.MEEBIT_ASSETS_DIR
    process.env.MEEBIT_ASSETS_DIR=dir
    try{
      const customPose=join(dir,'poses-01234.json')
      await writeFile(customPose,'{"poses":{}}')
      assert.equal(await findGlbPath(1234),beardGlb)
      const localAuth=await authorizeMeebit(1234)
      assert.equal(localAuth.ok,true)
      assert.equal(localAuth.source,'local')
      const localDesc=await describeMeebit(1234)
      assert.equal(localDesc.poses,customPose)
    }finally{
      if(prevAssets===undefined)delete process.env.MEEBIT_ASSETS_DIR
      else process.env.MEEBIT_ASSETS_DIR=prevAssets
    }
  }finally{
    await rm(dir,{recursive:true,force:true})
  }
})

test('read-only Ethereum ownerOf and delegate.xyz v2 holder authorization',async()=>{
  assert.equal((await authorizeMeebit(5061)).ok,true)

  const noWallet=await authorizeMeebit(9999)
  assert.equal(noWallet.ok,false)
  assert.equal(noWallet.status,403)

  const hotWallet='0x1111111111111111111111111111111111111111'
  const coldVault='0x2222222222222222222222222222222222222222'
  const stranger='0x3333333333333333333333333333333333333333'
  const mockRpc=async(_url,opts)=>{
    const {params}=JSON.parse(opts.body)
    const {to,data}=params[0]
    if(data.startsWith('0x6352211e')){
      return {ok:true,json:async()=>({result:'0x000000000000000000000000'+coldVault.slice(2)})}
    }
    if(data.startsWith('0xb9f36874')){
      const isHot=data.toLowerCase().includes(hotWallet.slice(2))
      return {ok:true,json:async()=>({result:'0x'+String(isHot?1:0).padStart(64,'0')})}
    }
    throw new Error('Unexpected RPC to '+to)
  }

  assert.equal((await authorizeMeebit(9999,{wallet:coldVault,fetchImpl:mockRpc})).source,'owner')
  assert.equal((await authorizeMeebit(9999,{wallet:hotWallet,fetchImpl:mockRpc})).source,'delegate')
  assert.equal((await authorizeMeebit(9999,{wallet:stranger,fetchImpl:mockRpc})).ok,false)
})

test('DemoBrain works with zero API keys for moves, charts, bell rules, and tutor demo',async()=>{
  const brain=new DemoBrain()
  const thread=await brain.start()
  assert.equal(thread.brain,'demo')

  const waveReply=await brain.ask(thread,'Walk left and wave',{x:0,red:false,facing:'viewer'},()=>{},AbortSignal.timeout(5000))
  assert.ok(waveReply.moves.includes('walkBlue'))
  assert.ok(waveReply.moves.includes('wave'))

  const bellReply=await brain.ask(thread,'When I ring the bell, turn on the beacon and celebrate',{x:0,red:false},()=>{},AbortSignal.timeout(5000))
  assert.equal(bellReply.onBell,true)
  assert.ok(bellReply.moves.includes('redOn'))
  assert.ok(bellReply.moves.includes('celebrate'))

  const chartReply=await brain.ask(thread,'Show a bar chart',{x:0,red:false},()=>{},AbortSignal.timeout(5000))
  assert.equal(chartReply.visual?.kind,'bar')

  const tutorReply=await brain.ask(thread,'Teach me JavaScript',{x:0,red:false},()=>{},AbortSignal.timeout(5000))
  assert.equal(tutorReply.tutorUpdate?.active,true)
})

test('ClaudeBrain calls Anthropic Messages API with SSE streaming and text-only image history',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'meeb-claude-'))
  const secretsPath=join(dir,'secrets.json')
  const prevKey=process.env.ANTHROPIC_API_KEY
  process.env.ANTHROPIC_API_KEY='test-anthropic-key'
  // A model chosen in .env.local must not change what this test expects.
  const prevModel=process.env.ANTHROPIC_MODEL
  process.env.ANTHROPIC_MODEL='claude-sonnet-4-5'
  let capturedHeaders=null
  let capturedBody=null
  try{
    const avail=await claudeAvailability({secretsPath})
    assert.equal(avail.available,true)
    assert.equal(avail.model,'claude-sonnet-4-5')

    const payloadJson=JSON.stringify({
      line:'Claude is online. Nice desk setup!',
      answer:'',
      sources:[],
      moves:['wave','speak'],
      delivery:'moving',
      onBell:false,
      mood:'happy',
      remember:'',
      switchProject:'',
      tutorUpdate:{active:false,topic:'',skills:[]},
      visual:{kind:'none',title:'',labels:[],values:[],unit:'',headers:[],rows:[]}
    })
    const half=Math.floor(payloadJson.length/2)
    const sseChunks=[
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      `event: content_block_delta\ndata: ${JSON.stringify({type:'content_block_delta',index:0,delta:{type:'text_delta',text:payloadJson.slice(0,half)}})}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({type:'content_block_delta',index:0,delta:{type:'text_delta',text:payloadJson.slice(half)}})}\n\n`,
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n'
    ]
    const enc=new TextEncoder()
    const stream=new ReadableStream({start(c){for(const s of sseChunks)c.enqueue(enc.encode(s));c.close()}})
    const deltas=[]
    const validB64=Buffer.from('fake-png-bytes').toString('base64')

    const brain=new ClaudeBrain({
      secretsPath,
      fetchImpl:async(url,init)=>{
        assert.match(url,/\/v1\/messages$/)
        capturedHeaders=init.headers
        capturedBody=JSON.parse(init.body)
        return new Response(stream,{status:200,headers:{'Content-Type':'text/event-stream'}})
      }
    })
    const thread=await brain.start()
    const reply=await brain.ask(thread,'Check my desk',{x:0,images:[{mimeType:'image/png',data:validB64}]},()=>{},AbortSignal.timeout(5000),undefined,(t,done)=>deltas.push({t,done}))
    assert.equal(capturedHeaders['x-api-key'],'test-anthropic-key')
    assert.equal(capturedHeaders['anthropic-version'],'2023-06-01')
    assert.equal(reply.brain,'claude')
    assert.equal(reply.line,'Claude is online. Nice desk setup!')
    assert.ok(deltas.some(d=>d.done===true))
    // Request includes base64 image block, while saved history stays text-only
    const userMsg=capturedBody.messages.at(-1)
    assert.ok(Array.isArray(userMsg.content)&&userMsg.content.some(b=>b.type==='image'&&b.source?.data===validB64))
    assert.equal(typeof thread.history[0].content,'string')
  }finally{
    if(prevModel===undefined)delete process.env.ANTHROPIC_MODEL
    else process.env.ANTHROPIC_MODEL=prevModel
    if(prevKey===undefined)delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY=prevKey
    await rm(dir,{recursive:true,force:true})
  }
})

test('GeminiBrain streams SSE deltas, executes web_search grounding, and keeps image history text-only',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'meeb-gemini-'))
  const secretsPath=join(dir,'secrets.json')
  const prevKey=process.env.GEMINI_API_KEY
  const prevModel=process.env.GEMINI_MODEL
  process.env.GEMINI_API_KEY='test-gemini-key'
  delete process.env.GEMINI_MODEL
  let callCount=0
  let requestedUrl=''
  try{
    const fakeFetch=async(url,opts)=>{
      callCount++
      requestedUrl=url
      const body=JSON.parse(opts.body)
      if(callCount===1){
        return {ok:true,json:async()=>({candidates:[{content:{parts:[{functionCall:{name:'web_search',args:{query:'Meebits 5061'}}}]}}]})}
      }
      if(callCount===2){
        assert.ok(body.tools?.some(t=>t.googleSearch))
        return {ok:true,json:async()=>({candidates:[{
          content:{parts:[{text:'Meebits are 3D voxel characters.'}]},
          groundingMetadata:{groundingChunks:[{web:{title:'Meebits Official',uri:'https://meebits.com/'}}]}
        }]})}
      }
      return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify({
        line:'Meebits are 3D voxel characters!',
        answer:'Meebits are 3D voxel characters.',
        sources:[{title:'Meebits Official',url:'https://meebits.com/'},{title:'Fake',url:'https://invented.example/'}],
        moves:['wave','speak'],
        delivery:'moving',
        onBell:false,
        mood:'happy',
        remember:'User enjoys 3D characters.'
      })}]}}]})}
    }
    const brain=new GeminiBrain({fetchImpl:fakeFetch,secretsPath})
    const thread=await brain.start()
    const steps=[]
    const reply=await brain.ask(thread,'Tell me about Meebits',{red:true,x:0,facing:'viewer'},s=>steps.push(s),AbortSignal.timeout(5000))
    assert.match(requestedUrl,/models\/gemini-2\.5-flash:(streamGenerateContent|generateContent)/)
    assert.equal(reply.brain,'gemini')
    assert.equal(reply.searched,true)
    assert.deepEqual(reply.sources,[{title:'Meebits Official',url:'https://meebits.com/'}])
    assert.deepEqual(reply.moves,['wave','speak'])
    assert.ok(steps.some(s=>/Searching the web/i.test(s)))

    // Streaming SSE + inlineData image check
    const validB64=Buffer.from('fake-jpeg-bytes').toString('base64')
    let capturedBody=null
    const chunks=[
      'data: '+JSON.stringify({candidates:[{content:{parts:[{text:'internal thought should be ignored',thought:true}]}}]})+'\n\n',
      'data: '+JSON.stringify({candidates:[{content:{parts:[{text:'{"line":"First sentence is ready. '}]}}]})+'\n\n',
      'data: '+JSON.stringify({candidates:[{content:{parts:[{text:'Second part.","answer":"","sources":[],"moves":["speak"],"delivery":"moving","onBell":false,"mood":"happy","remember":"","switchProject":"","tutorUpdate":{"active":false,"topic":"","skills":[]},"visual":{"kind":"none","title":"","labels":[],"values":[],"unit":"","headers":[],"rows":[]}}'}]}}]})+'\n\n'
    ]
    const enc=new TextEncoder()
    const stream=new ReadableStream({start(c){for(const ch of chunks)c.enqueue(enc.encode(ch));c.close()}})
    const deltas=[]
    const streamBrain=new GeminiBrain({
      secretsPath,
      fetchImpl:async(_url,init)=>{capturedBody=JSON.parse(init.body);return new Response(stream,{status:200,headers:{'Content-Type':'text/event-stream'}})}
    })
    const t2=await streamBrain.start()
    const r2=await streamBrain.ask(t2,'What is in this image?',{images:[{mimeType:'image/jpeg',data:validB64}]},()=>{},AbortSignal.timeout(5000),undefined,(p,done)=>deltas.push({p,done}))
    assert.equal(r2.line,'First sentence is ready. Second part.')
    assert.ok(deltas.length>=2&&deltas.at(-1).done===true)
    const reqParts=capturedBody.contents[0].parts
    assert.equal(reqParts.length,2)
    assert.equal(reqParts[1].inlineData.mimeType,'image/jpeg')
    assert.equal(t2.history[0].parts.length,1)
    assert.match(t2.history[0].parts[0].text,/Attached 1 photo/)
  }finally{
    if(prevKey===undefined)delete process.env.GEMINI_API_KEY
    else process.env.GEMINI_API_KEY=prevKey
    if(prevModel===undefined)delete process.env.GEMINI_MODEL
    else process.env.GEMINI_MODEL=prevModel
    await rm(dir,{recursive:true,force:true})
  }
})

test('OpenAIBrain supports API key mode and local Ollama URL without a key',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'meeb-openai-'))
  const secretsPath=join(dir,'secrets.json')
  const prevKey=process.env.OPENAI_API_KEY
  const prevUrl=process.env.OPENAI_BASE_URL
  const prevModel=process.env.OPENAI_MODEL
  try{
    // 1. Local Ollama URL without an API key
    delete process.env.OPENAI_API_KEY
    process.env.OPENAI_BASE_URL='http://127.0.0.1:11434/v1'
    process.env.OPENAI_MODEL='llama3.2'
    assert.equal(isLocalBaseUrl('http://127.0.0.1:11434/v1'),true)
    assert.equal(isLocalBaseUrl('https://api.openai.com/v1'),false)
    const localAvail=await openaiAvailability({secretsPath})
    assert.equal(localAvail.available,true)
    assert.equal(localAvail.isLocal,true)
    assert.equal(localAvail.transport,'local')

    let ollamaHeaders=null
    let ollamaUrl=''
    const localBrain=new OpenAIBrain({
      secretsPath,
      fetchImpl:async(url,init)=>{
        ollamaUrl=url
        ollamaHeaders=init.headers
        return {
          ok:true,status:200,headers:{get:()=>'application/json'},
          json:async()=>({choices:[{message:{content:JSON.stringify({
            line:'Ollama local brain ready!',answer:'',sources:[],moves:['nod','speak'],delivery:'moving',onBell:false,mood:'happy',remember:'',switchProject:''
          })}}]})
        }
      }
    })
    const localThread=await localBrain.start()
    const localReply=await localBrain.ask(localThread,'Hello Ollama',{x:0},()=>{},AbortSignal.timeout(5000))
    assert.equal(ollamaUrl,'http://127.0.0.1:11434/v1/chat/completions')
    assert.equal(ollamaHeaders.Authorization,undefined)
    assert.equal(localReply.line,'Ollama local brain ready!')
    assert.ok(localReply.moves.includes('nod'))

    // 2. Hosted OpenAI API with key + SSE stream
    process.env.OPENAI_API_KEY='test-openai-key'
    process.env.OPENAI_BASE_URL='https://api.openai.com/v1'
    process.env.OPENAI_MODEL='gpt-4o-mini'
    const replyJson=JSON.stringify({
      line:'OpenAI streaming works.',answer:'',sources:[],moves:['wave','speak'],delivery:'moving',onBell:false,mood:'happy',remember:'',switchProject:''
    })
    const sse=[
      `data: ${JSON.stringify({choices:[{delta:{content:replyJson.slice(0,25)}}]})}\n\n`,
      `data: ${JSON.stringify({choices:[{delta:{content:replyJson.slice(25)}}]})}\n\n`,
      'data: [DONE]\n\n'
    ]
    const enc=new TextEncoder()
    const stream=new ReadableStream({start(c){for(const s of sse)c.enqueue(enc.encode(s));c.close()}})
    let authHeader=''
    const hostedBrain=new OpenAIBrain({
      secretsPath,
      fetchImpl:async(_url,init)=>{
        authHeader=init.headers.Authorization
        return new Response(stream,{status:200,headers:{'Content-Type':'text/event-stream'}})
      }
    })
    const t2=await hostedBrain.start()
    const r2=await hostedBrain.ask(t2,'Wave',{x:0},()=>{},AbortSignal.timeout(5000))
    assert.equal(authHeader,'Bearer test-openai-key')
    assert.equal(r2.line,'OpenAI streaming works.')
  }finally{
    if(prevKey===undefined)delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY=prevKey
    if(prevUrl===undefined)delete process.env.OPENAI_BASE_URL
    else process.env.OPENAI_BASE_URL=prevUrl
    if(prevModel===undefined)delete process.env.OPENAI_MODEL
    else process.env.OPENAI_MODEL=prevModel
    await rm(dir,{recursive:true,force:true})
  }
})

test('Codex CLI availability detection and bridge statusInfo contract',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'meeb-codex-'))
  const prevBin=process.env.CODEX_BIN
  const prevPath=process.env.PATH
  try{
    const fakeBin=join(dir,'codex')
    await writeFile(fakeBin,'#!/bin/sh\nexit 0\n')
    await chmod(fakeBin,0o755)
    process.env.CODEX_BIN=fakeBin
    assert.equal(await findCodexBinary(),fakeBin)
    const avail=await codexAvailability()
    assert.equal(avail.available,true)
    assert.equal(avail.label,'Codex CLI')
    assert.equal(await new Codex().isAvailable(),true)

    const bridge=createBridge({getContext:async()=>({character:{id:5061,name:'Meebit #5061'},project:{name:DEFAULT_PROJECT,path:process.cwd()},projects:[]})})
    const st=await bridge.statusInfo()
    assert.deepEqual(BRAIN_IDS,['demo','claude','gemini','openai','codex'])
    for(const k of BRAIN_IDS)assert.ok(k in st,`missing ${k} in statusInfo`)
    assert.ok(BRAIN_IDS.includes(st.defaultBrain))
    assert.equal(st.demo.available,true)
    bridge.closeAll()
  }finally{
    if(prevBin===undefined)delete process.env.CODEX_BIN
    else process.env.CODEX_BIN=prevBin
    if(prevPath===undefined)delete process.env.PATH
    else process.env.PATH=prevPath
    await rm(dir,{recursive:true,force:true})
  }
})

test('projects manager defaults to single workspace and isolates path traversal',async()=>{
  const prevDir=process.env.MEEBIT_PROJECTS_DIR
  delete process.env.MEEBIT_PROJECTS_DIR
  try{
    const list=await listProjects()
    assert.equal(list.length,1)
    assert.equal(list[0].name,DEFAULT_PROJECT)
    const self=await resolveProject(DEFAULT_PROJECT)
    assert.equal(self.name,DEFAULT_PROJECT)
    const escaped=await resolveProject('../../etc')
    assert.equal(escaped.name,DEFAULT_PROJECT)
    const info=await inspectProject(DEFAULT_PROJECT)
    assert.equal(info.name,DEFAULT_PROJECT)
    assert.ok(Array.isArray(info.presets)&&info.presets.length>=1)

    // Opt-in MEEBIT_PROJECTS_DIR discovers sibling directories while blocking traversal
    const tmpRoot=await mkdtemp(join(tmpdir(),'meeb-proj-'))
    try{
      await mkdir(join(tmpRoot,'sample-app'))
      process.env.MEEBIT_PROJECTS_DIR=tmpRoot
      const optList=await listProjects()
      assert.ok(optList.some(p=>p.name==='sample-app'))
      assert.equal((await resolveProject('sample-app')).name,'sample-app')
      assert.equal((await resolveProject('../../etc')).name,DEFAULT_PROJECT)
    }finally{
      await rm(tmpRoot,{recursive:true,force:true})
    }
  }finally{
    if(prevDir===undefined)delete process.env.MEEBIT_PROJECTS_DIR
    else process.env.MEEBIT_PROJECTS_DIR=prevDir
  }
})

test('MemoryStore persists memories, bell rules, tutor state, and handles corrupt files atomically',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'meeb-mem-'))
  try{
    const file=join(dir,'memory.json')
    const store1=new MemoryStore(file)
    const m=await store1.addMemory('Prefer terse replies','claude')
    await store1.addMemory('Prefer terse replies','gemini') // dedup
    await store1.setBellRule({moves:['redOn','celebrate','speak'],line:'Bell rang!',delivery:'moving'})
    await store1.setPrefs({characterId:8473,voice:'Samantha',bargeIn:false})
    await store1.setTutor({active:true,topic:'Python Async',skills:[{name:'Event loop',level:3,focus:true}]})

    const store2=new MemoryStore(file)
    const snap=await store2.snapshot()
    assert.equal(snap.memories.length,1)
    assert.equal(snap.characterId,8473)
    assert.equal(snap.voice,'Samantha')
    assert.equal(snap.bargeIn,false)
    assert.equal(snap.tutor.active,true)
    assert.deepEqual(snap.bellRule.moves,['redOn','celebrate','speak'])
    assert.equal(await store2.removeMemory(m.id),true)
    assert.equal((await store2.snapshot()).memories.length,0)

    // Corrupt file moves aside cleanly and falls back to DEFAULT_MEEBIT_ID (5061)
    const corruptFile=join(dir,'corrupt.json')
    await writeFile(corruptFile,'{not valid json')
    const corruptStore=new MemoryStore(corruptFile)
    const corruptSnap=await corruptStore.snapshot()
    assert.equal(corruptSnap.characterId,5061)
    const files=await readdir(dir)
    assert.ok(files.some(f=>f.startsWith('corrupt.json.corrupt.')))
  }finally{await rm(dir,{recursive:true,force:true})}
})

test('isSecretPath and safeWorkspacePath block secret files and symlinks',async()=>{
  for(const bad of [
    '.env','.env.local','.env.production','.envrc','.pgpass','.npmrc','.netrc',
    'config/api.key','certs/tls.pem','id_ed25519','id_ecdsa','.meebit-secrets.json',
    'wallet/keystore.json','UTC--2026-01-01T00-00-00Z--abc','mnemonic.txt','seed-phrase.txt',
    'private-key.txt','privkey.json','release.keystore','upload.jks',
    'service-account.json','.docker/config.json','passwords.kdbx','.git/config'
  ]){
    assert.equal(isSecretPath(bad),true,`expected ${bad} to be blocked`)
  }
  for(const ok of ['server.mjs','app/main.js','README.md','package.json']){
    assert.equal(isSecretPath(ok),false,`expected ${ok} to be allowed`)
  }

  const dir=await mkdtemp(join(tmpdir(),'meeb-sec-'))
  try{
    await writeFile(join(dir,'.env'),'SECRET_MARKER_XYZ=1')
    await symlink(join(dir,'.env'),join(dir,'innocent.txt'))
    await assert.rejects(()=>safeWorkspacePath('innocent.txt',dir),/Secret files cannot be read/)
    const brain=new GeminiBrain()
    const searchRes=await brain.runTool('search_files',{query:'SECRET_MARKER_XYZ'},{progress:()=>{}},'',new AbortController().signal,dir,'test')
    assert.deepEqual(searchRes.matches,[])
  }finally{await rm(dir,{recursive:true,force:true})}
})

test('WatcherManager emits failure alert and recovery alert',async()=>{
  const alerts=[]
  const waitForAlerts=async(expected,timeoutMs=5000)=>{
    const deadline=Date.now()+timeoutMs
    while(alerts.length<expected&&Date.now()<deadline){
      await new Promise(r=>setTimeout(r,25))
    }
  }
  const mgr=new WatcherManager({onAlert:a=>alerts.push(a)})
  try{
    const failing=mgr.create({name:'Demo fail',command:'node -e "console.error(\'AssertionError: boom\'); process.exit(1)"',intervalSeconds:0})
    await waitForAlerts(1)
    assert.equal(alerts.length,1)
    assert.equal(alerts[0].type,'watcher_failed')
    assert.match(alerts[0].summary,/AssertionError: boom/)
    assert.equal(mgr.list()[0].status,'failing')

    mgr.items.get(failing.id).command='node -e "console.log(\'ok\')"'
    mgr.runNow(failing.id)
    await waitForAlerts(2)
    assert.equal(alerts.length,2)
    assert.equal(alerts[1].type,'watcher_recovered')
    assert.equal(mgr.list()[0].status,'passing')
  }finally{mgr.stopAll()}
})

test('ConversationLog tracks per-brain cursors, monitor state, and interruptions',()=>{
  const log=new ConversationLog()
  log.record({brain:'claude',speaker:'Meebit #5061',userText:'Show training flow',replyLine:'Here it is.',visual:{kind:'flow',title:'LLM Pipeline'}})
  assert.equal(log.buildHandoff('claude'),null)
  const forGemini=log.buildHandoff('gemini')
  assert.equal(forGemini.missedCount,1)
  assert.match(forGemini.screenNote,/LLM Pipeline/)
  log.record({brain:'gemini',speaker:'Meebit #5061',userText:'Explain step 2',replyLine:'Tokenization splits text.'})
  const backToClaude=log.buildHandoff('claude')
  assert.equal(backToClaude.missedCount,1)
  assert.equal(backToClaude.rows[0].text,'Explain step 2')
  log.markInterrupted('Tokenization splits')
  assert.match(log.turns.at(-1).assistant,/Tokenization splits \[interrupted/)
  log.markInterrupted('')
  assert.match(log.turns.at(-1).assistant,/heard none of this reply/)
})

test('speech chunks never cut a quoted phrase in half',()=>{
  const line="Très bien, “I work in crypto” est correct et naturel, avec la bonne préposition. Ajoutons un détail : pour expliquer ton rôle, tu peux dire “I'm responsible for”, suivi d'un nom ou d'un verbe en “-ing”. Par exemple : “I'm responsible for managing a website”. Je continue le jeu de rôle : “Oh, crypto, that's interesting! What are you responsible for?”"
  const chunks=splitSpeech(line)
  assert.equal(chunks.join(' '),line)
  for(const c of chunks){
    assert.ok(c.length<=240)
    assert.equal((c.match(/“/g)||[]).length,(c.match(/”/g)||[]).length,c)
  }
  assert.equal(firstSpeechChunk('Je réponds dans le rôle : “Hi there! My name is',{streaming:true}),'')
})

test('speech helpers, visuals, tutor normalization, and image sanitization',()=>{
  assert.deepEqual(extractStreamingLine('{"line":"Hello \\"Fr'),{text:'Hello "Fr',complete:false})
  assert.deepEqual(extractStreamingLine('{"line":"Hello friend.","answer":""}'),{text:'Hello friend.',complete:true})
  const single='Tell me in your own words why breaking text into subword tokens helps a language model handle rare words cleanly.'
  assert.equal(splitSpeech(single).length,1)
  assert.equal(firstSpeechChunk(single),single)
  assert.equal(firstSpeechChunk('Partial sentence without punctuation yet',{streaming:true}),'')
  assert.equal(firstSpeechChunk('First sentence is done. Second is still streaming',{streaming:true}),'First sentence is done.')

  const sampleRate=22050,totalSamples=Math.round(sampleRate*0.4)
  const pcm=Buffer.alloc(totalSamples*2)
  for(let i=Math.round(sampleRate*0.1);i<Math.round(sampleRate*0.3);i++){
    pcm.writeInt16LE(Math.round(Math.sin(2*Math.PI*220*i/sampleRate)*20000),i*2)
  }
  const wav=pcm16ToWav(pcm,sampleRate,1)
  assert.equal(wav.toString('ascii',0,4),'RIFF')
  const cues=fastMouthCues(wav)
  assert.ok(cues.length>=3&&cues[0].value==='X'&&cues.at(-1).value==='X')
  assert.ok(estimateCues('Hello from the browser!').length>=3)

  const bar=normalizeReply({
    line:'Here is the chart.',answer:'',moves:['speak'],delivery:'moving',onBell:false,
    visual:{kind:'bar',title:'Latency (ms)',labels:['Claude','Gemini','OpenAI'],values:[800,600,700],unit:'ms',headers:[],rows:[]}
  })
  assert.equal(bar.visual.kind,'bar')
  assert.equal(normalizeVisual({kind:'table',title:123,headers:'bad',rows:'bad'}).title,'')
  assert.equal(actions.includes('blueOn'),false)
  assert.equal(actions.includes('playPiano'),false)
  const instr=buildInstructions({character:{id:5061,name:'Meebit #5061',appearance:'a human Meebit'},brainLabel:'Claude'})
  assert.equal(/Synth Deck|Upright Piano|playPiano|blueOn/.test(instr),false)

  const validB64=Buffer.from('fake-jpeg-bytes').toString('base64')
  const parts=sanitizeImages([
    {mimeType:'image/jpg',data:`data:image/jpeg;base64,${validB64}`},
    {mimeType:'image/svg+xml',data:validB64},
    {mimeType:'image/png',data:validB64},
    {mimeType:'image/webp',data:validB64}
  ])
  assert.equal(parts.length,2)
  assert.equal(parts[0].inlineData.mimeType,'image/jpeg')
  assert.equal(parts[1].inlineData.mimeType,'image/png')
})

test('clean-room privacy check: zero leaked private/internal strings across repository',async()=>{
  const root=process.cwd()
  const skipDirs=new Set(['.git','node_modules','work','.cache','dist'])
  const skipExts=new Set(['.glb','.wasm','.onnx','.png','.jpg','.jpeg','.webp','.mp4','.mov','.wav','.mp3','.ico'])
  const forbidden=[
    ['Ser','gio'].join(''),
    ['gemini','-4-'].join(''),
    ['GPT','-6.3'].join(''),
    ['Neater',' Eater'].join(''),
    ['Thes','-Mac-Mini'].join(''),
    ['/Volumes','/meebits_3d'].join(''),
    ['meebco','-studio'].join(''),
    ['meebco','-site'].join(''),
    ['Antigravity',' CLI'].join('')
  ]

  const hits=[]
  async function scan(dir){
    const entries=await readdir(dir,{withFileTypes:true})
    for(const e of entries){
      if(skipDirs.has(e.name))continue
      const full=join(dir,e.name)
      if(e.isDirectory()){
        await scan(full)
      }else if(e.isFile()){
        if(skipExts.has(extname(e.name).toLowerCase()))continue
        const text=await readFile(full,'utf8')
        for(const term of forbidden){
          if(text.toLowerCase().includes(term.toLowerCase())){
            hits.push(`${relative(root,full)} contains "${term}"`)
          }
        }
      }
    }
  }
  await scan(root)
  assert.deepEqual(hits,[],`Privacy leaks detected:\n${hits.join('\n')}`)
})

test('server.mjs HTTP contract: /bootstrap, CSP, /voice-ready, /body, /poses, /brain demo turn, and /plan',async()=>{
  const stateDir=await mkdtemp(join(tmpdir(),'meeb-srv-'))
  const srv=createServer({port:0,stateDir})
  await new Promise(r=>srv.server.once('listening',r))
  const {port}=srv.server.address()
  const host=`127.0.0.1:${port}`
  const origin=`http://${host}`

  const dispatch=(method,url,body=null,extraHeaders={})=>new Promise((resolve)=>{
    const req=new EventEmitter()
    req.method=method
    req.url=url
    req.headers={host,...extraHeaders}
    if(body!==null&&!req.headers['content-type'])req.headers['content-type']='application/json'
    const payload=body===null?null:(typeof body==='string'?body:JSON.stringify(body))
    req[Symbol.asyncIterator]=async function*(){if(payload!==null)yield Buffer.from(payload)}
    const headers={}
    const chunks=[]
    let statusCode=200
    const res=Object.assign(new EventEmitter(),{
      writableEnded:false,
      destroyed:false,
      setHeader(k,v){headers[k.toLowerCase()]=v},
      getHeader(k){return headers[k.toLowerCase()]},
      writeHead(code,h={}){
        statusCode=code
        for(const [k,v] of Object.entries(h))headers[k.toLowerCase()]=v
      },
      write(chunk){chunks.push(Buffer.isBuffer(chunk)?chunk:Buffer.from(String(chunk)))},
      end(chunk){
        if(chunk!==undefined)chunks.push(Buffer.isBuffer(chunk)?chunk:Buffer.from(String(chunk)))
        res.writableEnded=true
        const buf=Buffer.concat(chunks)
        resolve({status:statusCode,headers,buf,text:()=>buf.toString('utf8'),json:()=>JSON.parse(buf.toString('utf8'))})
      }
    })
    srv.server.emit('request',req,res)
  })

  try{
    const bootRes=await dispatch('GET','/bootstrap')
    assert.equal(bootRes.status,200)
    const boot=bootRes.json()
    assert.equal(boot.defaultCharacterId,5061)
    assert.equal(boot.bundledLimit,4)
    assert.deepEqual(boot.characters.filter(c=>c.source==='bundled').map(c=>c.id),[5061,8614,8473,14155])
    assert.equal(boot.brains.demo.available,true)
    assert.ok(boot.capabilities&&typeof boot.capabilities.serverTts==='boolean')

    const indexRes=await dispatch('GET','/')
    assert.equal(indexRes.status,200)
    assert.match(indexRes.headers['content-security-policy']||'',/wasm-unsafe-eval/)
    assert.match(indexRes.text(),/Elliot/)
    assert.match(indexRes.text(),/Meebit #5061/)

    const vrRes=await dispatch('GET','/voice-ready')
    assert.equal(vrRes.status,200)
    assert.equal(vrRes.json().browserFallback,true)

    for(const id of [5061,8614,8473,14155]){
      assert.equal((await dispatch('GET',`/body/${id}.glb`)).status,200)
      assert.equal((await dispatch('GET',`/poses/${id}.json`)).status,200)
    }
    assert.equal((await dispatch('GET','/body/4506.glb')).status,403)
    assert.equal((await dispatch('GET','/body/8506.glb')).status,403)
    assert.equal((await dispatch('GET','/body/9999.glb')).status,403)

    const brainHeaders={origin,'x-meebit':'stage'}
    const stRes=await dispatch('POST','/brain/status',{},brainHeaders)
    assert.equal(stRes.status,200)
    const st=stRes.json()
    for(const k of BRAIN_IDS)assert.ok(k in st,`missing ${k} from /brain/status`)

    const openRes=await dispatch('POST','/brain/open',{brain:'demo',page:'test'},brainHeaders)
    assert.equal(openRes.status,200)
    const {session}=openRes.json()
    assert.ok(session)

    const turnRes=await dispatch('POST','/brain/turn',{brain:'demo',session,input:'Wave at me',dryRun:true,state:{muted:true,x:0,red:false,facing:'viewer'}},brainHeaders)
    assert.equal(turnRes.status,200)
    const events=turnRes.text().trim().split('\n').filter(Boolean).map(l=>JSON.parse(l))
    assert.ok(events.find(e=>e.reply)?.reply?.moves?.includes('wave'))
    await dispatch('POST','/brain/close',{brain:'demo',session},brainHeaders)

    const planRes=await dispatch('POST','/plan',{input:'wave',state:{x:0,red:false}})
    assert.equal(planRes.status,200)
    assert.ok(planRes.json().moves.includes('wave'))
  }finally{
    srv.close()
    await rm(stateDir,{recursive:true,force:true})
  }
})

test('ClaudeBrain works via signed-in Claude Code CLI with streaming voice deltas (zero API key)',{skip:process.platform==='win32'},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'meebit-claude-cli-'))
  const fakeCli=join(dir,'fake-claude.mjs')
  await writeFile(fakeCli,`#!/usr/bin/env node
const payload = JSON.stringify({
  line: 'Voice first from signed-in Claude CLI.',
  answer: 'Voice first from signed-in Claude CLI.',
  sources: [],
  moves: ['wave', 'speak'],
  delivery: 'moving',
  onBell: false,
  mood: 'happy',
  remember: '',
  switchProject: '',
  tutorUpdate: { active: false, topic: '', skills: [] },
  visual: { kind: 'none', title: '', labels: [], values: [], unit: '', headers: [], rows: [] }
});
const half = Math.floor(payload.length / 2);
process.stdout.write(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: payload.slice(0, half) } } }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: payload.slice(half) } } }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: payload }) + '\\n');
`,{mode:0o755})

  try{
    const env={...process.env,ANTHROPIC_API_KEY:'',CLAUDE_BIN:fakeCli,CLAUDE_TRANSPORT:'cli'}
    const avail=await claudeAvailability({secretsPath:join(dir,'none.json'),env})
    assert.equal(avail.available,true)
    assert.equal(avail.hasCli,true)
    assert.equal(avail.hasApiKey,false)
    assert.equal(avail.transport,'cli')

    const brain=new ClaudeBrain({secretsPath:join(dir,'none.json'),env})
    const thread=await brain.start()
    assert.equal(thread.transport,'cli')

    const deltas=[]
    const reply=await brain.ask(thread,'Say hi',{x:0,red:false,facing:'viewer'},()=>{},null,null,(txt)=>deltas.push(txt))
    assert.equal(reply.line,'Voice first from signed-in Claude CLI.')
    assert.deepEqual(reply.moves,['wave','speak'])
    assert.ok(deltas.length>=1,'expected streaming onLineDelta from Claude CLI')
  }finally{
    await rm(dir,{recursive:true,force:true})
  }
})

test('MCP stdio server exposes voice-first instructions and executes all 6 Meebit tools',async()=>{
  const calls=[]
  const fetchImpl=async(url,opts={})=>{
    const parsed=new URL(url)
    const body=opts.body?JSON.parse(opts.body):null
    calls.push({method:opts.method||'GET',path:parsed.pathname,body})
    if(parsed.pathname==='/observe'){
      return new Response(JSON.stringify({viewers:1,state:{x:0,red:false,facing:'viewer'},watchers:[]}),{status:200})
    }
    if(parsed.pathname==='/bootstrap'){
      return new Response(JSON.stringify({defaultCharacterId:5061,memory:{characterId:5061},characters:[{id:5061,label:'Meebit #5061',human:true,available:true}]}),{status:200})
    }
    if(parsed.pathname==='/meebit/use'){
      return new Response(JSON.stringify({ok:true,character:{id:body.id,label:`Meebit #${body.id}`}}),{status:200})
    }
    if(parsed.pathname==='/act'){
      return new Response(JSON.stringify({id:'act-1'}),{status:202})
    }
    return new Response(JSON.stringify({error:'not found'}),{status:404})
  }

  const init=await handleRpcMessage({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2024-11-05'}},{fetchImpl,baseUrl:'http://127.0.0.1:8799'})
  assert.equal(init.result.instructions,VOICE_FIRST_INSTRUCTIONS)
  assert.match(init.result.instructions,/voice-first/i)

  const list=await handleRpcMessage({jsonrpc:'2.0',id:2,method:'tools/list'},{fetchImpl,baseUrl:'http://127.0.0.1:8799'})
  assert.equal(list.result.tools.length,MCP_TOOLS.length)
  assert.equal(list.result.tools[0].name,'meebit_speak')

  const speak=await handleRpcMessage({
    jsonrpc:'2.0',id:3,method:'tools/call',
    params:{name:'meebit_speak',arguments:{line:'Hello from Claude Desktop!',move:'wave',mood:'happy'}}
  },{fetchImpl,baseUrl:'http://127.0.0.1:8799'})
  assert.equal(speak.result.isError,false)
  const speakCall=calls.find(c=>c.path==='/act')
  assert.deepEqual(speakCall.body.moves,['wave','speak'])
  assert.equal(speakCall.body.line,'Hello from Claude Desktop!')

  const vis=await handleRpcMessage({
    jsonrpc:'2.0',id:4,method:'tools/call',
    params:{name:'meebit_visual',arguments:{kind:'bar',title:'Velocity',labels:['A','B'],values:[10,20],speak:'Here is the chart.'}}
  },{fetchImpl,baseUrl:'http://127.0.0.1:8799'})
  assert.equal(vis.result.isError,false)
  assert.equal(calls.at(-1).body.visual.kind,'bar')
  assert.ok(calls.at(-1).body.moves.includes('speak'))

  const obs=await handleRpcMessage({jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'meebit_observe',arguments:{}}}, {fetchImpl,baseUrl:'http://127.0.0.1:8799'})
  assert.equal(obs.result.isError,false)
  assert.equal(JSON.parse(obs.result.content[0].text).activeMeebitId,5061)

  const sw=await handleRpcMessage({jsonrpc:'2.0',id:6,method:'tools/call',params:{name:'meebit_switch',arguments:{id:8473}}}, {fetchImpl,baseUrl:'http://127.0.0.1:8799'})
  assert.equal(sw.result.isError,false)

  const st=await handleRpcMessage({jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'meebit_stop',arguments:{}}}, {fetchImpl,baseUrl:'http://127.0.0.1:8799'})
  assert.equal(st.result.isError,false)
  assert.deepEqual(calls.at(-1).body.moves,['stop'])
})

test('Google Meet module validates strict meeting codes/URLs (blocks injection) and Meeting Mode disables workspace tools',async()=>{
  assert.equal(validateMeetUrl(''),'https://meet.google.com/new')
  assert.equal(validateMeetUrl('abc-defg-hij'),'https://meet.google.com/abc-defg-hij')
  assert.equal(validateMeetUrl('https://meet.google.com/xyz-abcd-efg'),'https://meet.google.com/xyz-abcd-efg')
  assert.equal(validateMeetUrl('https://meet.google.com/xyz-abcd-efg/'),'https://meet.google.com/xyz-abcd-efg')
  assert.equal(validateMeetUrl('https://meet.google.com/abc-defg-hij?foo=1&calc.exe'),null)
  assert.equal(validateMeetUrl('https://meet.google.com/abc-defg-hij#x|calc'),null)
  assert.equal(validateMeetUrl('https://meet.google.com/arbitrary/path'),null)
  assert.equal(validateMeetUrl('https://evil.example.com/phish'),null)
  assert.equal(validateMeetUrl('javascript:alert(1)'),null)

  // Verify Claude API, Gemini API, and OpenAI omit tools in Meeting Mode
  let seenClaudeBody=null
  const claude=new ClaudeBrain({
    secretsPath:join(tmpdir(),`no-sec-${Date.now()}.json`),
    env:{...process.env,ANTHROPIC_API_KEY:'sk-ant-test',CLAUDE_TRANSPORT:'api'},
    fetchImpl:async(_url,opts)=>{
      seenClaudeBody=JSON.parse(opts.body)
      return new Response(JSON.stringify({content:[{type:'text',text:JSON.stringify({line:'Hi call!',answer:'',sources:[],moves:['speak'],delivery:'moving',onBell:false,mood:'happy',remember:'',switchProject:'',tutorUpdate:{active:false,topic:'',skills:[]},visual:{kind:'none',title:'',labels:[],values:[],unit:'',headers:[],rows:[]}})}]}),{status:200,headers:{'Content-Type':'application/json'}})
    }
  })
  const cThread=await claude.start()
  await claude.ask(cThread,'Hello',{meetingMode:true,x:0,red:false,facing:'viewer'})
  assert.equal(seenClaudeBody.tools,undefined,'Claude API must omit tools during Meeting Mode')

  let seenGeminiBody=null
  const gemini=new GeminiBrain({
    secretsPath:join(tmpdir(),`no-sec-g-${Date.now()}.json`),
    env:{...process.env,GEMINI_API_KEY:'AIza-test'},
    fetchImpl:async(_url,opts)=>{
      seenGeminiBody=JSON.parse(opts.body)
      return new Response(JSON.stringify({candidates:[{content:{parts:[{text:JSON.stringify({line:'Hi call!',answer:'',sources:[],moves:['speak'],delivery:'moving',onBell:false,mood:'happy',remember:'',switchProject:'',tutorUpdate:{active:false,topic:'',skills:[]},visual:{kind:'none',title:'',labels:[],values:[],unit:'',headers:[],rows:[]}})}]}}]}),{status:200,headers:{'Content-Type':'application/json'}})
    }
  })
  const gThread=await gemini.start()
  await gemini.ask(gThread,'Hello',{meetingMode:true,x:0,red:false,facing:'viewer'})
  assert.equal(seenGeminiBody.tools,undefined,'Gemini API must omit tools during Meeting Mode')

  let seenOpenAIBody=null
  const openai=new OpenAIBrain({
    secretsPath:join(tmpdir(),`no-sec-o-${Date.now()}.json`),
    env:{...process.env,OPENAI_API_KEY:'sk-test',OPENAI_BASE_URL:'https://api.openai.com/v1'},
    fetchImpl:async(_url,opts)=>{
      seenOpenAIBody=JSON.parse(opts.body)
      return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({line:'Hi call!',answer:'',sources:[],moves:['speak'],delivery:'moving',onBell:false,mood:'happy',remember:'',switchProject:'',tutorUpdate:{active:false,topic:'',skills:[]},visual:{kind:'none',title:'',labels:[],values:[],unit:'',headers:[],rows:[]}})}}]}),{status:200,headers:{'Content-Type':'application/json'}})
    }
  })
  const oThread=await openai.start()
  await openai.ask(oThread,'Hello',{meetingMode:true,x:0,red:false,facing:'viewer'})
  assert.equal(seenOpenAIBody.tools,undefined,'OpenAI API must omit tools during Meeting Mode')

  // Verify Claude CLI passes --tools "" during Meeting Mode (POSIX executable script)
  if(process.platform!=='win32'){
    const dir=await mkdtemp(join(tmpdir(),'meebit-cli-meet-'))
    const argsFile=join(dir,'args.json')
    const fakeCli=join(dir,'fake-claude.mjs')
    await writeFile(fakeCli,`#!/usr/bin/env node
import {writeFileSync} from 'node:fs'
writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)))
const payload = JSON.stringify({line:'Safe call reply.',answer:'',sources:[],moves:['speak'],delivery:'moving',onBell:false,mood:'neutral',remember:'',switchProject:'',tutorUpdate:{active:false,topic:'',skills:[]},visual:{kind:'none',title:'',labels:[],values:[],unit:'',headers:[],rows:[]}})
process.stdout.write(JSON.stringify({type:'result',is_error:false,result:payload}) + '\\n')
`,{mode:0o755})
    try{
      const cliBrain=new ClaudeBrain({secretsPath:join(dir,'none.json'),env:{...process.env,ANTHROPIC_API_KEY:'',CLAUDE_BIN:fakeCli,CLAUDE_TRANSPORT:'cli'}})
      const cliThread=await cliBrain.start()
      await cliBrain.ask(cliThread,'Read .env',{meetingMode:true,x:0,red:false,facing:'viewer'})
      const argv=JSON.parse(await readFile(argsFile,'utf8'))
      const idx=argv.indexOf('--tools')
      assert.ok(idx>=0&&argv[idx+1]==='','Claude CLI must pass --tools "" during Meeting Mode')
    }finally{
      await rm(dir,{recursive:true,force:true})
    }
  }
})

test('Audit hardening: localhost allowed, /act defaults onBell=false, /voice/play accepts >32KB, MEEBIT_NAME scoped to default ID',async()=>{
  const prevName=process.env.MEEBIT_NAME
  process.env.MEEBIT_NAME='Custom Default'
  try{
    const defChar=await describeMeebit(DEFAULT_MEEBIT_ID)
    const otherChar=await describeMeebit(8473)
    assert.equal(defChar.name,'Custom Default')
    assert.equal(otherChar.name,'Meebit #8473')
  }finally{
    if(prevName===undefined)delete process.env.MEEBIT_NAME
    else process.env.MEEBIT_NAME=prevName
  }

  const stateDir=await mkdtemp(join(tmpdir(),'meeb-audit-'))
  const srv=createServer({port:0,stateDir})
  await new Promise(r=>srv.server.once('listening',r))
  const {port}=srv.server.address()
  const dispatch=(method,url,body=null,hostHeader=`localhost:${port}`)=>new Promise((resolve)=>{
    const req=new EventEmitter()
    req.method=method; req.url=url
    req.headers={host:hostHeader}
    if(body!==null)req.headers['content-type']='application/json'
    const payload=body===null?null:JSON.stringify(body)
    req[Symbol.asyncIterator]=async function*(){if(payload!==null)yield Buffer.from(payload)}
    const headers={}; const chunks=[]; let statusCode=200
    const res=Object.assign(new EventEmitter(),{
      writableEnded:false,destroyed:false,
      setHeader(k,v){headers[k.toLowerCase()]=v},
      getHeader(k){return headers[k.toLowerCase()]},
      writeHead(code,h={}){statusCode=code;for(const [k,v] of Object.entries(h))headers[k.toLowerCase()]=v},
      write(chunk){chunks.push(Buffer.isBuffer(chunk)?chunk:Buffer.from(String(chunk)))},
      end(chunk){if(chunk!==undefined)chunks.push(Buffer.isBuffer(chunk)?chunk:Buffer.from(String(chunk)));res.writableEnded=true;const buf=Buffer.concat(chunks);resolve({status:statusCode,headers,text:()=>buf.toString('utf8'),json:()=>JSON.parse(buf.toString('utf8'))})}
    })
    srv.server.emit('request',req,res)
  })
  try{
    // localhost host header accepted
    const lhRes=await dispatch('GET','/bootstrap',null,`localhost:${port}`)
    assert.equal(lhRes.status,200)
    // foreign host header still rejected
    const badHost=await dispatch('GET','/bootstrap',null,'evil.example.com')
    assert.equal(badHost.status,403)
    // /act without onBell passes validation (returns 409 because no stage viewer, NOT 422)
    const actRes=await dispatch('POST','/act',{moves:['wave','speak'],line:'Hello from curl!',delivery:'moving'})
    assert.equal(actRes.status,409)
    // /voice/play with > 32KB JSON payload is NOT rejected with 413
    const bigAudio='A'.repeat(80000)
    const playRes=await dispatch('POST','/voice/play',{device:'NonExistentDevice',audio:bigAudio})
    assert.notEqual(playRes.status,413)
  }finally{
    srv.close()
    await rm(stateDir,{recursive:true,force:true})
  }
})

test('bare quotes inside a model reply are repaired instead of read aloud as raw JSON',async()=>{
  const {extractJsonObject}=await import('../gemini.mjs')
  const line='Oui, c\'est ça : "my name is". Dis "hello", "goodbye", ou "My name is Pierre". Essaie avec ton prénom.'
  const raw='{"line":"'+line+'","answer":"","sources":[],"moves":["speak","nod"],"delivery":"moving","tutorUpdate":{"active":true,"topic":"Anglais","skills":[{"name":"Le "present perfect"","level":0,"focus":true}]},"visual":{"kind":"none","labels":["un "a"","b"],"values":[1,2]}}'
  const parsed=extractJsonObject(raw)
  assert.equal(parsed.line,line)
  assert.deepEqual(parsed.moves,['speak','nod'])
  assert.equal(parsed.tutorUpdate.skills[0].name,'Le "present perfect"')
  assert.deepEqual(parsed.visual.labels,['un "a"','b'])
  assert.deepEqual(extractStreamingLine(raw),{text:line,complete:true})
  assert.equal(extractStreamingLine('{"line":"On dit "my na').text,'On dit "my na')
  assert.deepEqual(extractStreamingLine('{"line":"Hello friend."'),{text:'Hello friend.',complete:false})
  assert.equal(extractJsonObject('{"line":"Bonjour "toi", et "vous". Ça va ?","moves":["speak"').line,'Bonjour "toi", et "vous". Ça va ?')
})

test('the natural voice reads quoted phrases as English and the rest as French',()=>{
  assert.deepEqual(speechParts('On dit : “I am hungry.” À toi !'),[{lang:'fr',text:'On dit :'},{lang:'en',text:'I am hungry.'},{lang:'fr',text:'À toi !'}])
  assert.deepEqual(speechParts('“Good evening!” … “Welcome!”'),[{lang:'en',text:'Good evening!'},{lang:'en',text:'Welcome!'}])
  assert.deepEqual(speechParts('…'),[])
  assert.deepEqual(speechParts('La faim se dit : “I am hungry.”'),[{lang:'fr',text:'La fin se dit :'},{lang:'en',text:'I am hungry.'}])
  assert.deepEqual(speechParts('Moi c’est Elliot, avec ton burger. “I am Elliot, a burger?”'),[{lang:'fr',text:'Moi c’est Eliotte, avec ton beurgueur.'},{lang:'en',text:'I am Elliot, a burger?'}])
})

test('Paul speaks first, and the other natural voice takes over when he fails',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'meeb-voices-'))
  await mkdir(join(dir,'venv/bin'),{recursive:true});await mkdir(join(dir,'paul/lib/pocket_tts'),{recursive:true});await mkdir(join(dir,'model'))
  // Stands in for Python: answers every line with a short tone, unless it is Paul and he is broken.
  await writeFile(join(dir,'venv/bin/python'),`#!${process.execPath}
if(process.argv[2].endsWith('paul.py')&&process.env.PAUL_BROKEN)process.exit(1)
console.log(JSON.stringify({ready:true}))
require('readline').createInterface({input:process.stdin}).on('line',l=>console.log(JSON.stringify({id:JSON.parse(l).id,sampleRate:24000,pcmBase64:Buffer.from(new Int16Array(2400).fill(9000).buffer).toString('base64')})))
`,{mode:0o755})
  const script=`const s=await import(${JSON.stringify(new URL('../speech.mjs',import.meta.url).href)});await s.voice('Bonjour !','Français');console.log(s.voiceStatus().engine);s.shutdownVoice();process.exit()`
  const engine=env=>execFileSync(process.execPath,['--input-type=module','-e',script],{env:{...process.env,ELLIOT_VOICE_DIR:dir,ELLIOT_VOICE:'',...env}}).toString().trim()
  try{
    assert.equal(engine({}),'paul')
    assert.equal(engine({PAUL_BROKEN:'1'}),'supertonic')
    assert.equal(engine({ELLIOT_VOICE:'M2'}),'supertonic')
  }finally{await rm(dir,{recursive:true,force:true})}
})

test('Claude lessons keep instructions identical, send only spoken words back, and stay out of the owner\'s setup',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'meeb-tokens-'))
  const log=join(dir,'calls.jsonl'), bin=join(dir,'claude')
  const reply={line:'Répète : “I agree.”',answer:'',sources:[],moves:['speak'],onBell:false,delivery:'moving',mood:'happy',remember:'',switchProject:'',tutorUpdate:{active:true,topic:'Anglais',skills:[]},visual:{kind:'table',title:'Accord',labels:[],values:[],unit:'',headers:['Anglais'],rows:[['I agree']]}}
  await writeFile(bin,`#!${process.execPath}
let input='';process.stdin.on('data',c=>input+=c).on('end',()=>{
  const args=process.argv.slice(2)
  if(args.includes('--safe-mode')&&process.env.OLD_CLI){console.error("error: unknown option '--safe-mode'");process.exit(1)}
  require('fs').appendFileSync(${JSON.stringify(log)},JSON.stringify({args,input})+'\\n')
  console.log(JSON.stringify({type:'result',result:${JSON.stringify(JSON.stringify(reply))},total_cost_usd:0.01,usage:{input_tokens:2,cache_creation_input_tokens:30,cache_read_input_tokens:400,output_tokens:50}}))
})`)
  await chmod(bin,0o755)
  const learners=[{level:1,fact:'Works in a hotel'},{level:4,fact:'Loves football'}]
  let who=0
  const getContext=async()=>({character:{id:19522,name:'Elliot',appearance:'an elephant'},memories:[{text:learners[who].fact}],watchers:[],project:{name:'app',path:dir,branch:'main',dirtyCount:who},projects:[],tutor:{active:true,topic:'Anglais',skills:[{name:'Grammaire',level:learners[who].level}]}})
  const ask=(brain,thread,text)=>brain.ask(thread,text,{disableTools:true,lesson:true,directive:'TEACHING RULES',liveNote:`Learner ${who}`},()=>{},AbortSignal.timeout(20000))
  const env={...process.env,CLAUDE_BIN:bin,CLAUDE_TRANSPORT:'cli',ANTHROPIC_API_KEY:''}
  try{
    const brain=new ClaudeBrain({getContext,env,secretsPath:join(dir,'none.json')})
    const first=await brain.start()
    const out=await ask(brain,first,'I am agree')
    assert.deepEqual(out._meta.usage,{input:2,cacheWrite:30,cacheRead:400,output:50,costUsd:0.01})
    await ask(brain,first,'I agree')
    who=1
    await ask(brain,await brain.start(),'Hello')
    const calls=(await readFile(log,'utf8')).trim().split('\n').map(l=>JSON.parse(l))
    const system=c=>c.args[c.args.indexOf('--system-prompt')+1]
    assert.equal(system(calls[0]),system(calls[1]))
    assert.equal(system(calls[0]),system(calls[2]))
    assert.match(system(calls[0]),/TEACHING RULES/)
    assert.doesNotMatch(system(calls[0]),/hotel|football|Learner 0|meeb-tokens/)
    assert.match(calls[0].input,/Grammaire: 1\/5[\s\S]*Works in a hotel[\s\S]*Learner 0/)
    assert.doesNotMatch(calls[0].input,/meeb-tokens|TEACHING RULES/)
    assert.match(calls[2].input,/Grammaire: 4\/5[\s\S]*football/)
    assert.ok(calls.every(c=>c.args.includes('--safe-mode')))
    const past=calls[1].input.split('Current topic')[0]
    assert.match(past,/User: I am agree\nElliot: Répète : “I agree\.”\n\[Board: Accord — Anglais \/ I agree\]/)
    assert.doesNotMatch(past,/moves|Current scene|tutorUpdate/)

    // A Claude Code too old for safe mode still answers.
    const old=new ClaudeBrain({getContext,env:{...env,OLD_CLI:'1'},secretsPath:join(dir,'none.json')})
    assert.equal((await ask(old,await old.start(),'Hello')).line,reply.line)

    // The Messages API marks the instructions and the past conversation as reusable.
    const bodies=[]
    const api=new ClaudeBrain({getContext,env:{ANTHROPIC_API_KEY:'k',ANTHROPIC_MODEL:'claude-opus-5-6',ANTHROPIC_EFFORT:'low',CLAUDE_TRANSPORT:'api'},secretsPath:join(dir,'none.json'),
      fetchImpl:async(url,init)=>{bodies.push(JSON.parse(init.body));return Response.json({content:[{type:'text',text:JSON.stringify(reply)}],usage:{input_tokens:5,cache_read_input_tokens:9,output_tokens:7}})}})
    const thread=await api.start()
    await ask(api,thread,'One')
    const second=await ask(api,thread,'Two')
    assert.equal(second._meta.usage.cacheRead,9)
    assert.deepEqual(bodies[0].system,bodies[1].system)
    assert.ok(bodies[1].system[0].cache_control&&bodies[1].messages[1].content[0].cache_control)
    assert.equal(bodies[1].messages[0].content,'One')
    assert.equal(bodies[1].temperature,undefined)
    assert.deepEqual(bodies[1].output_config,{effort:'low'})
  }finally{await rm(dir,{recursive:true,force:true})}
})

test('Spanish: voice, exercises, language choice and speech detection',async()=>{
  assert.deepEqual(speechParts('Soy Elliot. Repite: “I am Elliot.”',spanish),[{lang:'es',text:'Soy Éliot. Repite:'},{lang:'en',text:'I am Elliot.'}])
  assert.equal((await voiceLanguage('Español')).code,'es')
  assert.equal((await voiceLanguage('Français')).code,'fr')
  assert.equal(await voiceLanguage('Daniel'),null)
  // Both languages offer the same exercises.
  const shape=p=>p.LESSONS.map(l=>[l.label,(l.items||[]).map(i=>i[0])])
  assert.deepEqual(shape(esText),shape(frText))
  assert.equal(pickLanguage(null,null,['es-MX','en']),'es')
  assert.equal(pickLanguage(null,'fr',['es']),'fr')
  assert.equal(pickLanguage('es','fr',['fr']),'es')
  assert.equal(pickLanguage('xx',null,['de']),'fr')
  // An older speech helper prefers the wrong English guess; a rebuilt one is trusted.
  const heard={text:'Key arrow oona mesa',lang:'en',candidates:[{text:'Key arrow oona mesa',lang:'en',confidence:.6},{text:'Quiero una mesa',lang:'es',confidence:.9}]}
  assert.equal(pickCandidate(heard,'es_ES,en_US').lang,'es')
  assert.equal(pickCandidate({...heard,weighed:['es','en']},'es_ES,en_US').lang,'en')
  assert.equal(pickCandidate({text:'x',lang:'es',candidates:[{text:'Ay guan ti',lang:'es',confidence:.6},{text:'I want tea',lang:'en',confidence:.85}]},'es_ES,en_US').lang,'en')
  assert.equal(pickCandidate(heard,'fr_FR,en_US').lang,'en')
})
