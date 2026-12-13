// One id for the code the board's server runs. The server keeps the id it started with; the launcher (open.mjs)
// reads it again from disk, so it can tell a server that still runs older code and replace it.
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const files = ['server.mjs', 'brain-http.mjs', 'brain.mjs', 'memory.mjs', 'links.mjs', 'build.mjs'];
const sum = createHash('sha256');
for (const name of files) sum.update(name).update(fs.readFileSync(new URL('./' + name, import.meta.url)));
export const build = sum.digest('hex').slice(0, 16);
