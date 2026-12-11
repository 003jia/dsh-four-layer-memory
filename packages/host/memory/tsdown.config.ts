/** Host reflection and the lifecycle-owned local indexing worker. */
import { defineConfig } from 'tsdown'
import { typertPlugin } from '../../typert/generator/lib/types/tsdown-plugin.js'
export default defineConfig({
  entry: ['lib/types/index.js', 'lib/types/mem0-worker.js', 'lib/types/fusion-admin.js'],
  outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  dts: false, clean: false, fixedExtension: false,
  deps: { neverBundle: [/^@deepseek-ai\//, 'mem0ai', 'better-sqlite3', '@huggingface/transformers'] },
  plugins: [typertPlugin({ mode: 'workspace', faces: ['host'] })],
})
