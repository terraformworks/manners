import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, chmod, symlink, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createComputerUseClaude } from '../claude-api.mjs'

const dedicated = 'test-only-computer-use'
const expected = {
  text: 'Select row 4', model: 'claude-opus-5-5',
  usage: {input_tokens:12, output_tokens:4}, stopReason:'end_turn'
}
const response = () => new Response(JSON.stringify({
  content:[{type:'thinking',thinking:'private reasoning'},{type:'text',text:expected.text}],
  model:expected.model, usage:expected.usage, stop_reason:expected.stopReason
}), {status:200})

async function keyFixture(t, contents = 'COMPUTER_USE_CLAUDE_API_KEY=' + dedicated + '\n') {
  const dir = await mkdtemp(join(tmpdir(),'cu-claude-'))
  t.after(() => rm(dir, {recursive:true,force:true}))
  const path = join(dir,'.env')
  await writeFile(path,contents,{mode:0o600})
  return path
}

test('scope the key, model, effort and headers to one direct request', async t => {
  const path = await keyFixture(t, 'ANTHROPIC_API_KEY=unrelated-test-value\nCOMPUTER_USE_CLAUDE_API_KEY=' + dedicated)
  const calls = []
  const client = createComputerUseClaude({keyFile:path,fetchImpl:async(url,options) => {
    calls.push({url,options})
    return response()
  }})
  assert.deepEqual(await client({prompt:'Which invoice should I select?'}),expected)
  assert.equal(calls.length,1)
  assert.equal(calls[0].url,'https://api.anthropic.com/v1/messages')
  assert.equal(calls[0].options.redirect,'error')
  const headers = new Headers(calls[0].options.headers)
  assert.equal(headers.get('x-api-key'),dedicated)
  assert.equal(headers.get('anthropic-version'),'2026-10-21')
  const body = JSON.parse(calls[0].options.body)
  assert.equal(body.model,'claude-opus-5-5')
  assert.deepEqual(body.output_config,{effort:'high'})
  assert.equal(body.max_tokens,512)
  assert.equal(body.tools,undefined)
  assert.deepEqual(body.messages,[{role:'user',content:[{type:'text',text:'Which invoice should I select?'}]}])
})

test('embed only supplied image bytes and reject unsupported media before fetch', async t => {
  const path = await keyFixture(t)
  const calls = []
  const client = createComputerUseClaude({keyFile:path,fetchImpl:async(url,options) => {
    calls.push(JSON.parse(options.body));return response()
  }})
  const data = new Uint8Array([137,80,78,71,1])
  await client({prompt:'Read this screen',images:[{mediaType:'image/png',data}]})
  assert.deepEqual(calls[0].messages[0].content,[
    {type:'image',source:{type:'base64',media_type:'image/png',data:Buffer.from(data).toString('base64')}},
    {type:'text',text:'Read this screen'}
  ])
  for (const image of [
    {mediaType:'image/svg+xml',data},
    {mediaType:'image/png',data:new Uint8Array(4_000_001)},
    {mediaType:'image/png',url:'https://untrusted.invalid/image.png'}
  ]) await assert.rejects(client({prompt:'Read',images:[image]}),/CU_CLAUDE_INPUT/)
  assert.equal(calls.length,1)
})

test('load the dedicated key at each request boundary, including quoted export syntax', async t => {
  const path = await keyFixture(t)
  const observed = []
  const client = createComputerUseClaude({keyFile:path,fetchImpl:async(url,options) => {
    observed.push(new Headers(options.headers).get('x-api-key'));return response()
  }})
  await writeFile(path,'export COMPUTER_USE_CLAUDE_API_KEY="first-test-value"\n')
  await client({prompt:'one'})
  await writeFile(path,"COMPUTER_USE_CLAUDE_API_KEY='second-test-value'\r\n")
  await client({prompt:'two'})
  assert.deepEqual(observed,['first-test-value','second-test-value'])
})

test('refuse missing, duplicate, empty, multiline and whitespace-bearing dedicated keys', async t => {
  const path = await keyFixture(t)
  let calls = 0
  const client = createComputerUseClaude({keyFile:path,fetchImpl:async()=>{calls++;return response()}})
  for (const content of [
    'ANTHROPIC_API_KEY=unrelated-test-value',
    'COMPUTER_USE_CLAUDE_API_KEY=',
    'COMPUTER_USE_CLAUDE_API_KEY=""',
    'COMPUTER_USE_CLAUDE_API_KEY=first\nexport COMPUTER_USE_CLAUDE_API_KEY=second',
    'COMPUTER_USE_CLAUDE_API_KEY="has spaces"',
    'COMPUTER_USE_CLAUDE_API_KEY=has\ttab',
    'COMPUTER_USE_CLAUDE_API_KEY=has\x00control',
    'COMPUTER_USE_CLAUDE_API_KEY="first\nsecond"',
    'X'.repeat(16_385)
  ]) {
    await writeFile(path,content)
    await assert.rejects(client({prompt:'read'}),{message:'CU_CLAUDE_KEY'})
  }
  await unlink(path)
  await assert.rejects(client({prompt:'read'}),{message:'CU_CLAUDE_KEY'})
  assert.equal(calls,0)
})

test('accept owner-read-only files but reject symlinks and broader permissions', async t => {
  const path = await keyFixture(t)
  let calls = 0
  const fetchImpl = async()=>{calls++;return response()}
  await chmod(path,0o400)
  await createComputerUseClaude({keyFile:path,fetchImpl})({prompt:'read'})
  await chmod(path,0o644)
  await assert.rejects(createComputerUseClaude({keyFile:path,fetchImpl})({prompt:'read'}),/CU_CLAUDE_KEY/)
  await chmod(path,0o600)
  const alias = path + '-alias'
  await symlink(path,alias)
  await assert.rejects(createComputerUseClaude({keyFile:alias,fetchImpl})({prompt:'read'}),/CU_CLAUDE_KEY/)
  await assert.rejects(createComputerUseClaude({keyFile:join(path,'..'),fetchImpl})({prompt:'read'}),/CU_CLAUDE_KEY/)
  assert.equal(calls,1)
})

test('validate request bounds, explicit model and aggregate image bytes before network', async t => {
  const path = await keyFixture(t)
  let calls = 0
  const client = createComputerUseClaude({keyFile:path,fetchImpl:async()=>{calls++;return response()}})
  for (const input of [
    null, [], {}, {prompt:''}, {prompt:'   '}, {prompt:'x',model:'other'},
    {prompt:'x',maxTokens:0},{prompt:'x',maxTokens:4097},{prompt:'x',maxTokens:true},
    {prompt:'x',system:{}},{prompt:'x',images:new Array(1)},
    {prompt:'x',images:Array.from({length:4},()=>({mediaType:'image/jpeg',data:new Uint8Array([1])}))},
    {prompt:'x',images:Array.from({length:3},()=>({mediaType:'image/jpeg',data:new Uint8Array(3_000_000)}))}
  ]) await assert.rejects(client(input),/CU_CLAUDE_INPUT/)
  assert.equal(calls,0)
})

test('Fable is explicitly pinned and a provider model mismatch is refused', async t => {
  const path = await keyFixture(t)
  const fable = createComputerUseClaude({keyFile:path,fetchImpl:async(url,options) => {
    const body = JSON.parse(options.body)
    assert.equal(body.model,'claude-fable-5-2')
    assert.equal(body.max_tokens,128)
    assert.equal(body.system,'Application help only')
    return new Response(JSON.stringify({
      model:body.model,content:[{type:'text',text:'A'},{type:'tool_use',input:{secret:'ignored'}},{type:'text',text:'B'}],
      usage:{input_tokens:1,output_tokens:2,cache_read_input_tokens:0},stop_reason:'end_turn'
    }))
  }})
  assert.equal((await fable({prompt:'read',system:'Application help only',model:'claude-fable-5-2',maxTokens:128})).text,'A\nB')
  const wrong = createComputerUseClaude({keyFile:path,fetchImpl:async()=>response()})
  await assert.rejects(wrong({prompt:'read',model:'claude-fable-5-2'}),{message:'CU_CLAUDE_MODEL'})
})

test('all provider and transport errors contain only fixed codes', async t => {
  const path = await keyFixture(t)
  for (const [fetchImpl,code] of [
    [async()=>new Response(dedicated+' private-provider-body',{status:401}),'HTTP'],
    [async()=>{throw Error(dedicated+' private-provider-body')},'REQUEST'],
    [async()=>new Response('{broken private-provider-body'),'REQUEST'],
    [async()=>new Response('null'),'RESPONSE']
  ]) {
    const client = createComputerUseClaude({keyFile:path,fetchImpl})
    await assert.rejects(client({prompt:'read'}), error => {
      assert.equal(error.message,'CU_CLAUDE_'+code)
      assert.equal(error.cause,undefined)
      assert.ok(!error.stack.includes(dedicated))
      return true
    })
  }
})

test('bound streamed bytes even when the content-length header lies', async t => {
  const path = await keyFixture(t)
  let cancelled = false
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(262_145)) },
    cancel() { cancelled = true }
  })
  const client = createComputerUseClaude({keyFile:path,fetchImpl:async()=>new Response(stream,{headers:{'content-length':'1'}})})
  await assert.rejects(client({prompt:'read'}),{message:'CU_CLAUDE_TOO_LARGE'})
  assert.equal(cancelled,true)
})

test('abort before fetch or during a hung body without disclosing the abort reason', async t => {
  const path = await keyFixture(t)
  let calls = 0
  const pre = new AbortController()
  pre.abort('private reason')
  const client = createComputerUseClaude({keyFile:path,fetchImpl:async()=>{calls++;return response()}})
  await assert.rejects(client({prompt:'read',signal:pre.signal}),{message:'CU_CLAUDE_ABORTED'})
  assert.equal(calls,0)
  const ac = new AbortController()
  const slow = createComputerUseClaude({keyFile:path,fetchImpl:async()=> {
    setImmediate(()=>ac.abort(dedicated))
    return new Response(new ReadableStream({pull(){return new Promise(()=>{})}}))
  }})
  await assert.rejects(slow({prompt:'read',signal:ac.signal}),{message:'CU_CLAUDE_ABORTED'})
})

test('thinking-only token exhaustion has a specific bounded error instead of empty success', async t => {
  const path = await keyFixture(t)
  const client = createComputerUseClaude({keyFile:path,fetchImpl:async()=>new Response(JSON.stringify({
    model:'claude-opus-5-5',
    content:[{type:'thinking',thinking:'private reasoning must never be returned'}],
    usage:{input_tokens:8,output_tokens:1600},stop_reason:'max_tokens'
  }))})
  await assert.rejects(client({prompt:'Review this action',maxTokens:1600}), error => {
    assert.equal(error.message,'CU_CLAUDE_OUTPUT_LIMIT')
    assert.equal(error.cause,undefined)
    assert.ok(!error.stack.includes('private reasoning'))
    return true
  })
})
