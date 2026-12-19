import { spawn } from 'node:child_process';
import { Agent } from 'node:https';
import { Duplex } from 'node:stream';
import { connect, type ConnectionOptions } from 'node:tls';

export function sshTarget(value: string) {
  if (!/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value))
    throw Error('invalid SSH destination');
  return value;
}

export type WorkerRoute = { host: string; port: number; via?: string; ca: string };

export function pinnedAgent(peer: WorkerRoute) {
  if (!peer.ca) throw Error('missing paired worker certificate');
  const agent = new Agent({ ca: peer.ca, servername: 'localhost', rejectUnauthorized: true });
  if (!peer.via) return agent;
  const jump = sshTarget(peer.via);
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(peer.host) ||
    !Number.isInteger(peer.port) ||
    peer.port < 1 ||
    peer.port > 65535
  )
    throw Error('invalid worker address');
  agent.createConnection = () => {
    // -W is a byte stream. TLS terminates at the paired worker on the far side.
    const child = spawn(
      '/usr/bin/ssh',
      [
        '-T',
        '-a',
        '-o',
        'BatchMode=yes',
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        'ConnectTimeout=8',
        '-W',
        peer.host + ':' + peer.port,
        jump,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const transport = Duplex.from({ readable: child.stdout, writable: child.stdin });
    const options: ConnectionOptions = {
      socket: transport,
      servername: 'localhost',
      ca: peer.ca,
      rejectUnauthorized: true,
    };
    const socket = connect(options);
    let diagnostic = '';
    child.stderr.on('data', (chunk: Buffer) => {
      diagnostic = (diagnostic + chunk.toString()).slice(-400);
    });
    child.once('error', (error) => socket.destroy(error));
    child.once('close', (code) => {
      if (code && !socket.destroyed) socket.destroy(Error('SSH jump failed: ' + diagnostic.trim()));
    });
    socket.once('close', () => {
      transport.destroy();
      child.kill();
    });
    return socket;
  };
  return agent;
}
