/** Real SDK/Loader and tool dispatch. Only the model's event stream is scripted. */
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'
import { Fusion } from '../src/fusion.ts'

it('looks up a P1 topic and opens the linked Obsidian original in a real DSH turn', { timeout: 45000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-fusion-sdk-'))
  const home = join(root,'home'), vault = join(root,'vault')
  mkdirSync(home); mkdirSync(vault)
  writeFileSync(join(home,'obsidian-knowledge-config.json'), JSON.stringify({ enabled:true, vaultPath:vault }))
  writeFileSync(join(vault,'policy.md'),'2026-10-01 · Synthetic daily ceiling is 42.')
  const f = new Fusion(home,'UTC')
  const kb = f.knowledge()
  kb.register({ id:'quota', title:'配额', description:'核对配额', triggers:['配额'], date:'2026-10-01' }, f.date(), '查阅当前政策原文。','policy.md')
  f.pin('persona','回答简洁','方便核对',f.date(),true)
  const requests: string[] = []
  const paths = [undefined, 'topics/quota.md', 'source/quota/policy.md']
  const server = createServer((request, reply) => {
    let raw = ''
    request.setEncoding('utf8').on('data', part => { raw += part })
    request.on('end', () => {
      const i = requests.length
      requests.push(raw)
      const tool = i < paths.length
      const block = tool ? { type:'tool_use', id:'fusion-call-' + i, name:'memory_lookup', input:paths[i] ? {path:paths[i]} : {} } : {type:'text',text:'2026-10-01 的原文记录为 42。'}
      const events = [
        {type:'message_start', message:{id:'fusion-test',model:'deepseek-v4-pro',usage:{input_tokens:1,output_tokens:0}}},
        {type:'content_block_start',index:0,content_block:block},{type:'content_block_stop',index:0},
        {type:'message_delta',delta:{stop_reason:tool?'tool_use':'end_turn'},usage:{output_tokens:1}},{type:'message_stop'},
      ]
      reply.writeHead(200, {'content-type':'text/event-stream'})
      reply.end(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''))
    })
  })
  let harness: DeepSeekHarness | undefined
  try {
    await new Promise<void>((done, fail) => { server.once('error',fail); server.listen(0,'127.0.0.1',done) })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('Missing test endpoint.')
    const launch = resolveExampleLaunch({ srcBin:fileURLToPath(new URL('../../../../apps/cli/src/bin.ts',import.meta.url)),mode:'lib' })
    const patch = join(root,'memory.yml')
    writeFileSync(patch, '- id: session-title-llm\n  disabled: true\n- id: tools\n  config:\n    mode: native\n- insert:\n    - id: memory\n      name: '+ JSON.stringify(fileURLToPath(new URL('../lib/index.js',import.meta.url)))+'\n      config:\n        enabled: true\n        fusionEnabled: true\n        timeZone: UTC\n')
    harness = new DeepSeekHarness({ dshBin:launch.args[0]!,profile:'sdk',patches:[patch],dshHome:home,cwd:root,processCwd:root,
      provider:'deepseek-official',model:'deepseek-v4-pro',requestTimeoutMs:30000,env:{...process.env,...launch.env,DSH_TELEMETRY_DISABLED:'1',DSH_AGENTS_HOME:join(root,'.agents'),DEEPSEEK_API_KEY:'local-fusion-fixture',DEEPSEEK_BASE_URL:'http://127.0.0.1:'+addr.port} })
    await harness.session('fusion-example').run('请核对数字，当前配额是多少？')
    expect(requests[0]).toContain('P0 必读：numeric-sources')
    expect(requests[0]).toContain('回答简洁')
    expect(requests[0]).not.toContain('Synthetic daily ceiling')
    expect(requests[1]).toContain('topics/quota.md')
    expect(requests[2]).toContain('source/quota/policy.md')
    expect(requests[3]).toContain('Synthetic daily ceiling is 42.')
    const saved = f.journal.db.prepare('SELECT role,body FROM events').all()
    expect(saved.some(r=>r.role==='user' && String(r.body).includes('当前配额'))).toBe(true)
    expect(saved.some(r=>r.role==='tool-result' && String(r.body).includes('Synthetic daily ceiling'))).toBe(true)
    expect(saved.filter(r=>r.role==='user')).toHaveLength(1)
  } finally {
    await harness?.close()
    server.closeAllConnections()
    if (server.listening) await new Promise<void>(resolve=>server.close(()=>resolve()))
    f.close(); rmSync(root,{recursive:true,force:true})
  }
})
