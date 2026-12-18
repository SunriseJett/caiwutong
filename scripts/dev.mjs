import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function detectLanIp() {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const iface of list ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return null;
}

console.log('[caiwutong] Building @caiwutong/shared...');
const sharedBuild = spawnSync(npmCmd, ['--workspace', '@caiwutong/shared', 'run', 'build'], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

if (sharedBuild.status !== 0) {
  process.exit(sharedBuild.status ?? 1);
}

const lanIp = detectLanIp();
const dataDir = process.env.DATA_DIR || path.resolve(rootDir, 'data');

console.log('\n============================================================');
console.log(' 财务通 (Caiwutong) 本地 / 局域网演示服务启动中');
console.log('------------------------------------------------------------');
console.log(' 本机访问:   http://localhost:5173');
if (lanIp) {
  console.log(` 局域网访问: http://${lanIp}:5173  (手机扫码/浏览器直连)`);
}
console.log(' 后端接口:   http://127.0.0.1:3000');
console.log(` 数据目录:   ${dataDir}`);
console.log(' 演示账号:   hr / finance / boss / admin  (密码: demo123456)');
console.log('============================================================\n');

const sharedEnv = {
  ...process.env,
  DATA_DIR: dataDir,
};

const children = [
  spawn(npmCmd, ['--workspace', '@caiwutong/server', 'run', 'dev'], {
    cwd: rootDir,
    env: sharedEnv,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  }),
  spawn(npmCmd, ['--workspace', '@caiwutong/web', 'run', 'dev', '--', '--host', '0.0.0.0'], {
    cwd: rootDir,
    env: sharedEnv,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  }),
];

let shuttingDown = false;

function shutdown(signal, exitCode = 0) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  process.exitCode = exitCode;
  for (const child of children) {
    if (!child.killed && child.exitCode === null) {
      child.kill(signal);
    }
  }
  setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    }
    process.exit(exitCode);
  }, 1500).unref();
}

for (const child of children) {
  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      const exitCode = code ?? (signal ? 1 : 0);
      shutdown('SIGTERM', exitCode);
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT', 0));
process.on('SIGTERM', () => shutdown('SIGTERM', 0));
