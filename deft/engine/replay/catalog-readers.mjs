import assert from 'node:assert/strict'
import { lookupCatalog } from '../browser/catalog-driver.mjs'

const inputs = new Set(['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText'])
// A hidden window can suspend animation frames. Refuse it without changing focus.
const paint = `document.visibilityState==='visible' &&
  new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`

function claim(ids, id, kind) {
  assert(typeof id === 'string' && id.trim() && !ids.has(id), `Missing or reused catalog ${kind}`)
  ids.add(id)
  return id
}

// The harness owns the pipe, browser lifetime and single parent lease.
export async function createReaders({count, call, url, lease, token}) {
  assert(Number.isInteger(count) && count >= 1 && count <= 12, 'Expected 1..12 catalog readers')
  assert(typeof url === 'string' && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/$/.test(url) &&
    new URL(url).href === url, 'Expected the loopback fixture root')

  function guard(signal) {
    if (signal?.aborted) throw signal.reason ?? Error('Catalog lookup cancelled')
    assert(lease.valid(token), 'Catalog lease lost')
  }

  async function send(session, method, params, signal) {
    guard(signal)
    const response = await call(method, params, session)
    guard(signal)
    return response
  }

  const contexts = new Set(), targets = new Set(), sessions = new Set()
  async function createReader(i) {
    assert(lease.renew(token), 'Catalog lease renewal failed')
    const context = await send(null, 'Target.createBrowserContext', {disposeOnDetach:true})
    const browserContextId = claim(contexts, context.browserContextId, 'context')
    const target = await send(null, 'Target.createTarget', {
      browserContextId, url:'about:blank', newWindow:true,
      left:1280*(i%4), top:800*Math.floor(i/4), width:1280, height:800,
    })
    const targetId = claim(targets, target.targetId, 'target')
    const attached = await send(null, 'Target.attachToTarget', {targetId, flatten:true})
    const session = claim(sessions, attached.sessionId, 'session')
    await send(session, 'Runtime.enable', {})
    await send(session, 'Emulation.setDeviceMetricsOverride', {
      width:1280, height:800, deviceScaleFactor:1, mobile:false,
    })

    let busy = false
    return async ({seed, code, revision}, signal) => {
      guard(signal)
      assert(!busy, 'Catalog reader already in use')
      assert(Number.isInteger(seed) && seed >= 1 && seed <= 1000, 'Invalid catalog seed')
      assert.match(code, /^[A-Z]{3}-[0-9]{4}$/)
      assert.match(revision, /^R0[1-9]$/)
      assert(lease.renew(token), 'Catalog lease renewal failed')
      const href = url + 'catalog.html?seed=' + seed
      const ready = `location.href===${JSON.stringify(href)} &&
        document.querySelector('#catalog-app')?.dataset.seed===${JSON.stringify(String(seed))}`
      const safe = `${ready} && document.visibilityState==='visible' && !document.querySelector(':modal')`

      async function read(expression) {
        const {result, exceptionDetails} = await send(session, 'Runtime.evaluate', {
          expression, returnByValue:true, awaitPromise:true,
        }, signal)
        if (exceptionDetails) throw Error(result?.description || exceptionDetails.text)
        return result.value
      }

      async function input(method, params) {
        assert(inputs.has(method), 'Unsupported catalog input')
        assert.equal(await read(safe), true, 'Catalog input target changed')
        await send(session, method, params, signal)
      }

      busy = true
      try {
        const navigation = await send(session, 'Page.navigate', {url:href}, signal)
        assert(!navigation.errorText && !navigation.isDownload, 'Catalog navigation failed')
        const deadline = performance.now() + 6000
        do {
          assert.equal(await read(paint), true, 'Catalog window is hidden')
          if (performance.now() > deadline) throw Error('Catalog readiness timeout')
        } while (!await read(ready))
        guard(signal)
        const observed = await lookupCatalog({read, call:input, seed, code, revision})
        guard(signal)
        const selected = await read(`${safe} && document.getElementById('selected-key')?.textContent`)
        guard(signal)
        assert.equal(selected, code + '@' + revision, 'Catalog selection changed')
        return observed
      } finally {
        busy = false
      }
    }
  }
  const readers = await Promise.all(Array.from({length:count}, (_,i)=>createReader(i)))
  guard()
  return readers
}
