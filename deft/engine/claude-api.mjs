// CU team, 16 Dec 2026. This client's only credential is the package's dedicated key.
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'

const endpoint = 'https://api.anthropic.com/v1/messages'
const models = new Set(['claude-opus-5-5', 'claude-fable-5-2'])
const codes = new Set(['INPUT','KEY','ABORTED','TIMEOUT','REQUEST','HTTP','TOO_LARGE','RESPONSE','MODEL','OUTPUT_LIMIT'])
const fail = code => { throw Error('CU_CLAUDE_' + code) }
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max
const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max

async function keyFrom(file) {
  let handle
  try {
    const before = await lstat(file)
    const safe = s => s.isFile() && s.size <= 16_384 &&
      [0o400,0o600].includes(s.mode & 0o7777) &&
      (typeof process.getuid !== 'function' || s.uid === process.getuid())
    if (!safe(before)) fail('KEY')
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const now = await handle.stat()
    if (!safe(now) || now.ino !== before.ino || now.dev !== before.dev) fail('KEY')
    const bytes = Buffer.alloc(16_385)
    let size = 0, n
    do {
      n = (await handle.read(bytes,size,bytes.length-size,null)).bytesRead
      size += n
    } while (n && size < bytes.length)
    if (size > 16_384) fail('KEY')
    const content = new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size))
    const found = []
    for (const line of content.split(/\r?\n/)) {
      const match = /^[ \t]*(?:export[ \t]+)?COMPUTER_USE_CLAUDE_API_KEY[ \t]*=(.*)$/.exec(line)
      if (!match) continue
      let value = match[1].trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
        value = value.slice(1,-1)
      if (!value || /[\s\p{Cc}\p{Cf}'"\\]/u.test(value)) fail('KEY')
      found.push(value)
    }
    if (found.length !== 1) fail('KEY')
    return found[0]
  } catch { fail('KEY') }
  finally { await handle?.close().catch(() => {}) }
}

function request(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INPUT')
  const {model='claude-opus-5-5',prompt,system,maxTokens=512,images=[],signal} = input
  if (!models.has(model) || !text(prompt,64_000) || !integer(maxTokens,1,4096) ||
      (system !== undefined && !text(system,64_000)) ||
      (signal !== undefined && !(signal instanceof AbortSignal)) ||
      !Array.isArray(images) || images.length > 3) fail('INPUT')
  let total = 0
  const content = Array.from(images, image => {
    if (!image || typeof image !== 'object' ||
        Object.keys(image).sort().join(',') !== 'data,mediaType' ||
        !['image/png','image/jpeg'].includes(image.mediaType) ||
        !(image.data instanceof Uint8Array) || image.data.length < 1 ||
        image.data.length > 4_000_000 || (total += image.data.length) > 8_000_000) fail('INPUT')
    return {type:'image',source:{type:'base64',media_type:image.mediaType,data:Buffer.from(image.data).toString('base64')}}
  })
  content.push({type:'text',text:prompt})
  return {model,signal,body:{model,max_tokens:maxTokens,output_config:{effort:'high'},
    ...(system === undefined ? {} : {system}),messages:[{role:'user',content}]}}
}

async function readResponse(response, aborted) {
  const reader = response.body?.getReader()
  if (!reader) fail('RESPONSE')
  let size = 0
  const chunks = []
  try {
    while (true) {
      const {done,value} = await Promise.race([reader.read(),aborted])
      if (done) break
      if (!(value instanceof Uint8Array) || (size += value.length) > 262_144) fail('TOO_LARGE')
      chunks.push(value)
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)))
  } finally { void reader.cancel().catch(() => {}) }
}

export function createComputerUseClaude({keyFile=new URL('../.env',import.meta.url),fetchImpl=fetch} = {}) {
  return async function message(input) {
    let timer, abortSignal, onAbort
    let timedOut = false
    try {
      const {model,signal,body} = request(input)
      if (signal?.aborted) fail('ABORTED')
      const timeout = new AbortController()
      timer = setTimeout(() => {timedOut=true;timeout.abort()},30_000)
      abortSignal = signal ? AbortSignal.any([signal,timeout.signal]) : timeout.signal
      const aborted = new Promise((_, reject) => {
        onAbort = () => reject(Error('CU_CLAUDE_' + (timedOut ? 'TIMEOUT' : 'ABORTED')))
        abortSignal.addEventListener('abort',onAbort,{once:true})
      })
      const key = await Promise.race([keyFrom(keyFile),aborted])
      if (abortSignal.aborted) fail(timedOut ? 'TIMEOUT' : 'ABORTED')
      const response = await Promise.race([fetchImpl(endpoint,{
        method:'POST',redirect:'error',signal:abortSignal,
        headers:{'content-type':'application/json','anthropic-version':'2026-10-21','x-api-key':key},
        body:JSON.stringify(body)
      }),aborted])
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        fail('HTTP')
      }
      const data = await readResponse(response,aborted)
      if (!data || typeof data !== 'object' || Array.isArray(data)) fail('RESPONSE')
      if (data.model !== model) fail('MODEL')
      if (!Array.isArray(data.content) || !text(data.stop_reason,80)) fail('RESPONSE')
      const blocks = data.content.filter(b => b?.type === 'text')
      if (!blocks.length && data.stop_reason === 'max_tokens') fail('OUTPUT_LIMIT')
      if (!blocks.length || blocks.some(b => typeof b.text !== 'string')) fail('RESPONSE')
      const usage = {}
      for (const k of ['input_tokens','output_tokens','cache_creation_input_tokens','cache_read_input_tokens']) {
        if (data.usage?.[k] === undefined && k.startsWith('cache_')) continue
        if (!integer(data.usage?.[k],0,Number.MAX_SAFE_INTEGER)) fail('RESPONSE')
        usage[k] = data.usage[k]
      }
      return {text:blocks.map(b => b.text).join('\n'),model,usage,stopReason:data.stop_reason}
    } catch (error) {
      const suffix = typeof error?.message === 'string' ? error.message.replace(/^CU_CLAUDE_/,'') : ''
      throw Error('CU_CLAUDE_' + (codes.has(suffix) ? suffix : 'REQUEST'))
    } finally {
      clearTimeout(timer)
      if (onAbort) abortSignal.removeEventListener('abort',onAbort)
    }
  }
}
