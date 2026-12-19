import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('standalone batch exam stays alive for all four scenarios and removes its temporary databases', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-batch-cli-'))
  t.after(() => rmSync(dir, {recursive:true,force:true}))
  const env = {...process.env,TMPDIR:dir,TEMP:dir,TMP:dir}
  delete env.NODE_TEST_CONTEXT
  const script = fileURLToPath(new URL('../replay/batch-exam.mjs',import.meta.url))
  const child = spawnSync(process.execPath,[script],{env,encoding:'utf8',timeout:75000})
  assert.equal(child.status,0,child.error?.message || child.stderr || child.stdout)
  const report = JSON.parse(child.stdout)
  assert.equal(report.pass,true)
  assert.deepEqual(report.totals,{
    runs:4,passed:4,failed:0,totalRequests:460,exactCumulative:460,reRanProved:0,wrongRevAccepted:0
  })
  assert.deepEqual(report.runs.map(r=>r.pass1Status),['partial','partial','partial','cancelled'])
  for (const r of report.runs) assert.equal(r.pass2Calls,r.pass1Missing)
  assert.deepEqual(readdirSync(dir),[])
})
