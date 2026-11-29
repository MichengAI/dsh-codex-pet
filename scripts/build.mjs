import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';

await mkdir('lib', { recursive: true });
const indexResult = await build({ entryPoints: ['src/index.ts'], bundle: true, platform: 'node', format: 'esm', write: false, target: 'node22' });
await writeFile('lib/index.js', indexResult.outputFiles[0].text, 'utf8');
const result = await build({ entryPoints: ['src/client.tsx'], bundle: true, format: 'cjs', write: false, external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'], target: 'es2022', jsx: 'automatic' });
await writeFile('lib/client.js', `window.__ModuleLoader__.load({id:"@michengai/dsh-codex-pet",factory:function(require){var module={exports:{}};var exports=module.exports;\n${result.outputFiles[0].text}\nreturn module.exports;}});\n`, 'utf8');
