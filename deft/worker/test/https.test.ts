import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { once } from 'node:events';
import { run } from '../src/process.ts';
import { generateIdentity } from '../src/credentials.ts';

test(
  'controller CLI reaches an independent HTTPS worker, deduplicates submission and reads verified evidence',
  { timeout: 190_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cu-https-')),
      controller = join(dir, 'controller');
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url)),
      worker = fileURLToPath(new URL('../src/worker.ts', import.meta.url));
    const fixture = join(dir, 'helper'),
      planner = join(dir, 'planner'),
      token = randomBytes(32).toString('hex');
    mkdirSync(controller);
    const probe = createServer();
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((res) => probe.close(() => res()));
    const program = (p: string, src: string) =>
      writeFileSync(p, '#!' + process.execPath + '\n' + src, { mode: 0o700 });
    program(
      fixture,
      [
        "const rl=require('node:readline').createInterface({input:process.stdin});let app='com.apple.finder';",
        "const fs=require('node:fs'),path=require('node:path');let folder,evidenceOnly=false;",
        "rl.on('line',l=>{const q=JSON.parse(l);let result={protocol:2,gui:true,input:true,screen:true,accessibility:true};",
        "if(q.method==='watch')result={generation:1};",
        "if(q.method==='arm' && fs.existsSync(path.join(__dirname,'trip'))){const source='HID Fixture Keyboard (time-correlated)';console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,error:{code:-32000,message:'human input while arming · '+source,data:{inputSource:source,nativeDispatches:0}}}));return;}",
        "if(q.method==='arm'){folder=q.params.folder;evidenceOnly=!!q.params.evidenceOnly;}",
        "if(q.method==='act'){fs.appendFileSync(path.join(__dirname,'issued'),q.params.op+'\\n');if(evidenceOnly)process.exit(31);}",
        "if(q.method==='finalEvidence'){const marker=path.join(__dirname,'died-during-evidence');if(!fs.existsSync(marker)){fs.writeFileSync(marker,'1');process.exit(7)} if(!evidenceOnly)process.exit(32);const image=path.join(fs.realpathSync(folder),'fixture.png');fs.writeFileSync(image,'synthetic');result={app:q.params.app,image};}",
        "if(q.method==='act' && q.params.op==='open'){app=q.params.app;result={focused:app}}",
        "if(q.method==='observe')result={app,snapshot:'frame',window:1,title:'Synthetic desktop',elements:[],displays:[]};",
        "if(q.method==='act' && q.params.op==='workspaceList')result={workspaces:['fixture-one','fixture-two'],complete:true};",
        "console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result}));})",
      ].join('\n'),
    );
    program(
      planner,
      [
        "const fs=require('node:fs');if(process.argv.includes('login')){console.log('Logged in using ChatGPT');process.exit(0)}",
        "const ctx=JSON.parse(fs.readFileSync(0,'utf8').trimEnd().split('\\n').pop());",
        "const action=ctx.completed.includes('conductor.list')?'finish':ctx.window.app==='com.conductor.app'?'conductor.list':'open:com.conductor.app';",
        "fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message')+1],JSON.stringify({action,input:null,reason:'synthetic task',evidence:ctx.evidence.map(f=>f.id)}));",
      ].join('\n'),
    );
    const tls = generateIdentity();
    // Separate fixture processes receive only their own ephemeral credentials in memory.
    for (const root of [dir, controller]) {
      mkdirSync(join(root, 'bin'));
      program(
        join(root, 'bin', 'CUCredentials'),
        [
          'const values = JSON.parse(process.env.CU_FIXTURE_VALUES);',
          'const key = process.argv[4];',
          "if(process.argv[2] !== 'get' || !Object.hasOwn(values,key)) process.exit(44);",
          'process.stdout.write(values[key]);',
        ].join('\n'),
      );
    }
    const codex = process.env.CU_E2E_REAL
      ? execFileSync('which', ['codex'], { encoding: 'utf8' }).trim()
      : planner;
    writeFileSync(
      join(dir, 'worker.json'),
      JSON.stringify({ machine: 'mini', port, listen: '127.0.0.1', helper: fixture, codex }),
    );
    const peer = {
      machine: 'mini',
      port,
      host: '127.0.0.1',
      ca: tls.cert,
      tokenRef: 'peer.mini.' + createHash('sha256').update(token).digest('hex'),
      ssh: 'unused',
    };
    writeFileSync(join(controller, 'mini.connection.json'), JSON.stringify(peer));
    const controllerEnv = { ...process.env, CU_HOME: controller, CU_FIXTURE_VALUES: '' };
    const configure = (value: string) => {
      controllerEnv.CU_FIXTURE_VALUES = JSON.stringify({ [peer.tokenRef]: value });
    };
    configure(token);
    const server = spawn(process.execPath, [worker], {
      env: {
        ...process.env,
        CU_HOME: dir,
        CU_FIXTURE_VALUES: JSON.stringify({
          'tls.identity': JSON.stringify(tls),
          'worker.token': token,
        }),
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let errors = '';
    server.stderr.on('data', (b) => (errors += b));
    const end = once(server, 'exit');
    const cu = (...args: string[]) =>
      run(process.execPath, [cli, ...args, '--on', 'mini', '--json'], {
        env: controllerEnv,
        timeout: 10000,
      });
    try {
      for (let i = 0; i < 100 && !existsSync(join(dir, 'owner.sock')); i++) {
        if (server.exitCode !== null) throw Error(errors);
        await sleep(100);
      }
      assert.equal((await cu('health')).code, 0, errors);
      configure('incorrect');
      assert.match((await cu('health')).stderr, /authentication/);
      configure(token);
      const args = [
        'run',
        process.env.CU_E2E_REAL
          ? 'Use Conductor to investigate this repository and list its workspaces.'
          : 'Open Conductor and tell me which workspaces exist',
        '--key',
        'one',
      ];
      const initial = await cu(...args);
      assert.equal(initial.code, 0, initial.stderr);
      const id = JSON.parse(initial.stdout).id;
      assert.equal(JSON.parse((await cu(...args)).stdout).id, id);
      assert.match((await cu('run', 'different', '--key', 'one')).stderr, /conflict/);
      let state: any;
      for (let i = 0; i < 500; i++) {
        const result = await cu('status', id);
        assert.equal(result.code, 0, result.stderr);
        state = JSON.parse(result.stdout);
        if (!['running', 'queued'].includes(state.state)) break;
        await sleep(200);
      }
      assert.equal(state.state, 'done', state.reason);
      assert.match(JSON.stringify(state.report), /fixture-two/);
      const issued = readFileSync(join(dir, 'issued'), 'utf8').trim().split('\n');
      assert.equal(issued.filter((op) => op === 'workspaceList').length, 1);
      assert.equal(issued.filter((op) => op === 'open').length, 1);
      assert.match((await cu('logs', id)).stdout, /evidence-restart/);
      assert.match((await cu('logs', id)).stdout, /verified/);
      writeFileSync(join(dir, 'trip'), '1');
      const second = JSON.parse((await cu('run', 'Open Finder', '--key', 'trip')).stdout).id;
      let tripped;
      for (let i = 0; i < 50; i++) {
        tripped = JSON.parse((await cu('status', second)).stdout);
        if (tripped.state === 'paused') break;
        await sleep(100);
      }
      assert.equal(tripped.state, 'paused');
      assert.equal(tripped.inputSource, 'HID Fixture Keyboard (time-correlated)');
      assert.equal(tripped.reason, 'human input while arming · ' + tripped.inputSource);
      const plain = await run(process.execPath, [cli, 'status', second, '--on', 'mini'], {
        env: controllerEnv,
      });
      assert.ok(plain.stdout.includes(tripped.reason));
      assert.deepEqual(readFileSync(join(dir, 'issued'), 'utf8').trim().split('\n'), issued);
      await cu('stop');
      assert.equal(JSON.parse((await cu('health')).stdout).hold, 'owner stop');
    } finally {
      server.kill('SIGTERM');
      await end;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
