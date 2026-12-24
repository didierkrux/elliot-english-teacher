import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto'

// Rules for the hosted address. Anyone may look around; talking to Elliot needs a name and either
// the access code or an API key of one's own (learners.mjs).
const WINDOW_MS=15*60*1000
const MAX_PER_VISITOR=5
const MAX_TOTAL=50
export const MIN_CODE=8

// Only what the lesson page needs. Commands, projects, wallet, Meet and settings stay on the Mac.
const GET_ROUTES=new Set(['/','/bootstrap','/events','/voice-ready','/learners','/version'])
const OPEN_POSTS=new Set(['/learners/join','/state','/webcam/sync'])
const LEARNER_POSTS=new Set(['/transcribe','/voice','/tutor','/brain/open','/brain/turn','/brain/close','/brain/detach'])
// These reach Claude, so a learner without the access code must bring their key.
const KEY_POSTS=new Set(['/brain/open','/brain/turn'])
const LOOPBACK=/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/

export function normalizeOrigin(value){
  try{const url=new URL(String(value||'').trim());return url.protocol==='https:'?url.origin:null}catch{return null}
}

export function isRemote(req){
  return !LOOPBACK.test(req.headers.host||'')||
    ['forwarded','x-forwarded-for','x-real-ip','cf-connecting-ip'].some(h=>req.headers[h]!==undefined)
}

export function remoteAllowed(method,pathname){
  if(method==='POST')return OPEN_POSTS.has(pathname)||LEARNER_POSTS.has(pathname)
  if(method!=='GET')return false
  return GET_ROUTES.has(pathname)||/\.(?:html|js|mjs|css|json|glb|wasm|onnx|png|webmanifest|txt)$/.test(pathname)
}

export function createAccess({origin,code,now=Date.now}){
  const publicOrigin=normalizeOrigin(origin)
  if(!publicOrigin)throw new Error('PUBLIC_ORIGIN must be an https:// address.')
  const secret=String(code||'').trim()
  if(secret.length<MIN_CODE)throw new Error(`ACCESS_CODE must have at least ${MIN_CODE} characters.`)
  const key=randomBytes(32)
  const mac=text=>createHmac('sha256',key).update(text).digest()
  const expected=mac(secret)
  // Saved with each place opened by the code, so that changing the code closes it.
  const stamp=createHmac('sha256',secret).update('elliot-access').digest('base64url')
  let failures=[]
  const visitor=req=>String(req.headers['cf-connecting-ip']||req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim()

  // Runs one guess at a code, whether the password or a learner's own, and limits wrong ones.
  function attempt(req,matches){
    const who=visitor(req)
    failures=failures.filter(f=>now()-f.at<WINDOW_MS)
    if(failures.length>=MAX_TOTAL||failures.filter(f=>f.who===who).length>=MAX_PER_VISITOR)return 'limited'
    if(matches())return 'ok'
    failures.push({who,at:now()})
    return 'wrong'
  }

  // Returns true when the request was answered here and must go no further.
  function guard(req,pathname,learner,send){
    if(!remoteAllowed(req.method,pathname)){send(403,{error:'Not available from the hosted address.'});return true}
    if(req.method==='POST'&&req.headers.origin!==publicOrigin){send(403,{});return true}
    if(req.method==='POST'&&LEARNER_POSTS.has(pathname)&&!learner){
      send(401,{error:'Your place is no longer active. Reload the page to join again.'});return true
    }
    if(req.method==='POST'&&LEARNER_POSTS.has(pathname)){
      const needsKey=learner.access==='own'&&!learner.apiKey&&KEY_POSTS.has(pathname)
      if(!learner.access||needsKey){
        send(401,{needAccess:true,error:needsKey?'Enter your API key again on this device.':'Enter the access code, or use your own API key.'});return true
      }
    }
    return false
  }
  return {origin:publicOrigin,stamp,guard,attempt,isPassword:given=>timingSafeEqual(mac(String(given)),expected)}
}

export function accessFromEnv(env=process.env){
  if(!env.PUBLIC_ORIGIN)return null
  try{return createAccess({origin:env.PUBLIC_ORIGIN,code:env.ACCESS_CODE})}
  catch(e){console.warn(`Hosted access is off: ${e.message}`);return null}
}
