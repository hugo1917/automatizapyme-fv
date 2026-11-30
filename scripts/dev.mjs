import { spawn } from 'node:child_process';
spawn(process.execPath, ['--watch', 'src/server.js'], { stdio: 'inherit' }).on('exit', (c) => process.exit(c ?? 0));
