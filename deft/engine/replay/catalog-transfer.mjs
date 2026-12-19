// Run on the isolated Linux host. Import only the local synthetic fixture.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { checkHandoff } from './catalog-handoff.mjs'

const [, , input, directory, requestedSeed] = process.argv
assert(input && directory && requestedSeed, 'Usage: node replay/catalog-transfer.mjs catalog.json new-directory seed [--record]')
const {seed, observed, selectedKey, expected} = checkHandoff(JSON.parse(readFileSync(input,'utf8')),requestedSeed)

const out=resolve(directory)
const linux=fileURLToPath(new URL('../linux/',import.meta.url))
const options={timeout:60000,encoding:'utf8',maxBuffer:65536}
const result=JSON.parse(execFileSync('python3',['-B',join(linux,'writer_transfer.py'),
  out,'--seed',String(seed),'--title',observed.title,'--quantity',String(observed.quantity),
  ...(process.argv.includes('--record') ? ['--record'] : [])],options))
const output=join(out,'transfer-'+String(seed).padStart(6,'0')+'.odt')
assert.equal(result.output,output)
assert.equal(result.siblingPreserved,true)
// Check the actual bytes with a new verifier process after Writer exits.
execFileSync('python3',['-B','-c',
  'import json,sys; from odt_proof import check; sys.exit(0 if check(sys.argv[1],json.loads(sys.argv[2])) else 1)',
  output, JSON.stringify(expected)], {...options,cwd:linux})
const evidence={seed,selectedKey,paragraphs:expected,siblingPreserved:true,
  writerElapsedMs:result.elapsedMs,recording:result.recording,outputVerified:true}
writeFileSync(join(out,'verified.json'),JSON.stringify(evidence,null,2),{flag:'wx'})
console.log(evidence)
