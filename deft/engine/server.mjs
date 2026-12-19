import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const files = ['catalog.html','catalog.mjs','catalog-explain.mjs','catalog-help.mjs','index.html','editor.css','editor.mjs','roll-history.mjs','roll-decision.mjs','roll-receipt.mjs','assistant.mjs','annotation.mjs','point.mjs','gesture.mjs','live-scene.mjs','bind.mjs','teach.mjs','scope-check.mjs']
files.push('studio.css','studio.mjs','history.mjs','intent.mjs')
files.push('studio-v2.html','studio-v2.mjs','guide.mjs','multi-intent.mjs')
const types = {html:'text/html', css:'text/css', mjs:'text/javascript'}

export async function serve(port = 0) {
  const assets = new Map(files.map(file => ['/'+file, readFileSync(new URL('browser/'+file, import.meta.url))]))
  assets.set('/layout.mjs',readFileSync(new URL('layout.mjs',import.meta.url)))
  const server = createServer((req,res) => {
    // Only literal, allowlisted paths. Do not normalize traversal or accept absolute URLs.
    const pathname = req.url.split('?', 1)[0]
    const path = pathname === '/' ? '/index.html' : pathname
    const data = assets.get(path)
    if (req.method !== 'GET' || !data || req.headers.host !== '127.0.0.1:'+server.address().port) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, {
      'Content-Type': types[path.split('.').pop()]+'; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
      'X-Content-Type-Options':'nosniff', 'Cache-Control':'no-store'
    }).end(data)
  })
  await new Promise((resolve,reject) => server.once('error', reject).listen(port,'127.0.0.1',resolve))
  return { url:'http://127.0.0.1:'+server.address().port+'/', close:()=>server.close() }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log((await serve(Number(process.env.PORT || 4173))).url)
}
