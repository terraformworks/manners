// Mac only. The page bytes run through Apple PDFKit, not the Preview GUI.
// CU_PREVIEW_PDFKIT=1 node --test test/preview-pdfkit.test.mjs from the engine directory.
// The worker's window and button are test doubles.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { runPreviewTurn } from '../mac/preview.mjs'
import { Journal } from '../journal.mjs'
import { Lease } from '../lease.mjs'

const rotate = `
ObjC.import('PDFKit')
ObjC.import('Foundation')
const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
const doc = $.PDFDocument.alloc.initWithData(input)
if (Number(doc.pageCount) !== 1) throw Error("fixture missing")
const page = doc.pageAtIndex(0)
page.rotation = Number(page.rotation) - 90
$.NSFileHandle.fileHandleWithStandardOutput.writeData(doc.dataRepresentation)
`

for (const start of [0, 90, 180, 270]) {
  test('PDFKit round trip from ' + start, { skip: process.env.CU_PREVIEW_PDFKIT !== '1' }, async t => {
    assert.equal(process.platform, 'darwin')
    const source = readFileSync('mac/preview_page.py', 'utf8')
    const py = (op, input) => execFileSync('python3', ['-B', '-c', source + '\nimport sys,base64\n' + op],
      {input, timeout: 5000})
    const code = randomBytes(6).toString('hex')
    const original = py(`sys.stdout.buffer.write(make_page('${code}', ${start}))`)
    let page = original
    let frame = 0
    const lease = new Lease()
    const journal = new Journal(':memory:')
    t.after(() => journal.close())
    const task = { name: 'CU-' + code + '.pdf', pid: 1, generation: 1, window: 1 }
    const result = await runPreviewTurn({
      task, lease, token: lease.acquire('pdfkit'), journal, signal: AbortSignal.timeout(12000),
      async bearing() {
        return Number(py('print(bearing(render(sys.stdin.buffer.read())))', page))
      },
      broker: {
        async call(method, params) {
          if (method === 'watch') return { generation: 1, revision: 1, frame }
          if (method === 'awaitChange') return
          if (method === 'observe') {
            frame++
            return { app: 'com.apple.Preview', title: task.name, snapshot: 'test-' + frame,
              window: 1, image: 'render-' + frame,
              identity: { ...task, modal: false, truncated: false, capturedMs: performance.now() },
              elements: [{ role: 'AXButton', description: 'Rotate Left', enabled: true, supportsPress: true }] }
          }
          assert.equal(method, 'act')
          assert.equal(params.selector.description, 'Rotate Left')
          page = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', rotate],
            { input: page, timeout: 3000 })
        }
      },
      async verifySaved() {
        return py('print(verify(*map(base64.b64decode,sys.stdin.buffer.read().splitlines())))',
          original.toString('base64') + '\n' + page.toString('base64')).toString().trim() === 'True'
      }
    })
    assert.deepEqual(result, {status: start ? 'verified' : 'already-upright', presses: start / 90})
  })
}
