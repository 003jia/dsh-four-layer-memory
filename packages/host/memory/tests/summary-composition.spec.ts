/** Shipped SDK profile, real Memory Host and a local scripted model endpoint. */
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'
import { z } from 'zod'
import { scanZstdFrames, decompressZstdFrame } from '../../../session/session-persistence-jsonl/lib/types/zstd.js'

function response(text: string): string {
  return [
    { type: 'message_start', message: { id: 'memory-test', model: 'deepseek-v4-pro', usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
}

it('batches five human turns, honors a direct request and consumes an empty review without saving task noise', { timeout: 45000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-summary-'))
  const home = join(root, '.dsh')
  const launch = resolveExampleLaunch({ srcBin: fileURLToPath(new URL('../../../../apps/cli/src/bin.ts', import.meta.url)), mode: 'lib' })
  const bin = launch.args[0]
  if (bin === undefined) throw new Error('CLI launcher did not resolve an entry.')
  const requests: string[] = []
  const summaries: string[] = []
  const durable = '本项目统一使用 pnpm 管理依赖，避免不同锁文件混用。'
  const preference = '用户偏好简短中文回复，并先给结论。'
  const outputs = (review: number, evidence: number): string => {
    if (review === 1) return JSON.stringify([{ kind: 'project', scope: 'project', language: 'zh',
      rule: { title: '依赖管理', appliesTo: '本项目', instruction: durable, reason: '保持锁文件一致', verification: '核对唯一锁文件' },
      codeRefs: [], evidence: [evidence], value: 5, replaces: [] }]).replace(',"scope"', ' "scope"')
    if (review === 2) return JSON.stringify([{ kind: 'preference', scope: 'shared', content: preference,
      evidence: [evidence], value: 5, replaces: [] }])
    return '[]'
  }
  const sourceSequence = (body: string): number => {
    const wire = z.object({ messages: z.array(z.object({ content: z.union([z.string(), z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough())]) }).passthrough()) }).parse(JSON.parse(body))
    const text = wire.messages.map(message => typeof message.content === 'string' ? message.content
      : message.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')).findLast(text => text.startsWith('{"workspace"'))
    if (text === undefined) throw new Error('Missing exact extraction input.')
    const input = z.object({ conversation: z.array(z.object({ seq: z.number(), role: z.string() }).passthrough()) }).parse(JSON.parse(text))
    const user = input.conversation.findLast(source => source.role === 'user')
    if (user === undefined) throw new Error('Missing direct user evidence.')
    return user.seq
  }
  const server = createServer((request, reply) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { body += chunk })
    request.on('end', () => {
      requests.push(body)
      const summary = body.includes('Summarize the conversation evidence first')
      if (summary) summaries.push(body)
      reply.writeHead(200, { 'content-type': 'text/event-stream' })
      reply.end(response(summary ? outputs(summaries.length, sourceSequence(body)) : '完成。'))
    })
  })
  let harness: DeepSeekHarness | undefined
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('Model fixture did not bind.')
    const patch = join(root, 'memory.patch.yml')
    const probe = join(root, 'memory-probe.jsonl')
    const evidenceProbe = join(root, 'memory-evidence.json')
    const probePlugin = join(root, 'memory-probe.mjs')
    await writeFile(probePlugin, `import { appendFileSync, writeFileSync } from 'node:fs';
      export const inject = ['memory'];
      export function apply(ctx) {
        appendFileSync(${JSON.stringify(probe)}, 'probe applied\\n');
        ctx.on('session/event', (session, event) => {
          if (event.type !== 'turn/end') return;
          setTimeout(async () => {
            const memory = ctx.get('memory');
            const fact = memory?.layersSnapshot().entries.find(entry => entry.workspace !== '');
            const locator = fact?.detail?.evidence[0];
            if (!locator) return;
            try {
              const source = await memory.readSource(fact.id, locator.seq);
              writeFileSync(${JSON.stringify(evidenceProbe)}, JSON.stringify({ source, date: fact.detail.occurredOn }));
            } catch (error) {
              writeFileSync(${JSON.stringify(evidenceProbe)}, JSON.stringify({ error: String(error) }));
            }
          }, 100);
        });
      }`)
    await mkdir(home, { recursive: true })
    await writeFile(patch, `- id: session-title-llm\n  disabled: true\n- insert:\n    - id: memory\n      name: ${JSON.stringify(fileURLToPath(new URL('../lib/index.js', import.meta.url)))}\n      config:\n        enabled: true\n        autoExtract: true\n        useMem0: false\n    - id: memory-probe\n      name: ${JSON.stringify(probePlugin)}\n`)
    harness = new DeepSeekHarness({
      dshBin: bin,
      profile: 'sdk', patches: [patch], dshHome: home, processCwd: root, cwd: root,
      provider: 'deepseek-official', model: 'deepseek-v4-pro', requestTimeoutMs: 30000,
      env: { ...process.env, ...launch.env, DSH_TELEMETRY_DISABLED: '1', DSH_AGENTS_HOME: join(root, '.agents'),
        DEEPSEEK_API_KEY: 'local-memory-test', DEEPSEEK_BASE_URL: `http://127.0.0.1:${address.port}` },
    })
    const session = harness.session('memory-summary-test')
    const stored = async (): Promise<{ entries: { content: string; workspace: string }[]; cursors: Record<string, number> }> => {
      try {
        return z.object({ global: z.object({ entries: z.array(z.object({ content: z.string(), workspace: z.string() })),
          cursors: z.record(z.string(), z.number()) }) }).parse(JSON.parse(await readFile(join(home, 'storages/memory.json'), 'utf8'))).global
      }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { entries: [], cursors: {} }
        throw error
      }
    }
    for (const task of ['修改按钮。', '调整间距。', '检查一下。', '继续处理。']) {
      await session.run(task)
      expect(summaries).toHaveLength(0)
      expect((await stored()).entries).toEqual([])
    }
    await session.run('本项目统一用 pnpm，原因是避免不同锁文件混用。')
    await expect.poll(async () => (await stored()).entries, { timeout: 10000 }).toHaveLength(1)
    const convention = (await stored()).entries[0]!.content
    expect(convention).toContain(durable)
    expect(convention).toContain('尚未与当前代码核对')
    expect(summaries).toHaveLength(1)
    expect(summaries[0]).toContain('修改按钮')
    expect(summaries[0]).toContain('锁文件混用')
    await session.run('请记住：以后用简短中文回复，并先给结论。')
    await expect.poll(async () => (await stored()).entries.map(entry => entry.content)).toEqual([convention, preference])
    expect((await stored()).entries.find(entry => entry.content === preference)?.workspace).toBe('')
    expect(summaries).toHaveLength(2)
    const cursor = (await stored()).cursors['memory-summary-test']
    for (const task of ['做一个按钮。', '再调一下。', '继续。', '检查。', '这个任务完成。']) await session.run(task)
    await expect.poll(async () => (await stored()).cursors['memory-summary-test']).toBeGreaterThan(cursor!)
    expect(summaries).toHaveLength(3)
    expect((await stored()).entries.map(entry => entry.content)).toEqual([convention, preference])
    await session.run('下一项任务。')
    expect(summaries).toHaveLength(3)
    expect(requests.some(body => body.includes(preference))).toBe(true)
    await expect.poll(async () => readFile(evidenceProbe, 'utf8').catch(() => ''), { timeout: 3000 })
      .toContain('本项目统一用 pnpm，原因是避免不同锁文件混用。')
    const located = JSON.parse(await readFile(evidenceProbe, 'utf8'))
    expect(located.source.evidence.sessionId).toBe('memory-summary-test')
    expect(located.source.evidence.workspace).toBe(root)
    expect(located.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    // Read the actual committed files independently of the Memory snapshot.
    const files = (await readdir(join(home, 'sessions'), { recursive: true }))
      .filter(path => path.includes('memory-review-') && path.endsWith('session.v4.jsonl.zstd'))
    expect(files).toHaveLength(3)
    for (const path of files) {
      const bytes = await readFile(join(home, 'sessions', path))
      const rows = []
      for (const frame of scanZstdFrames(bytes).frames) {
        const text = (await decompressZstdFrame(bytes.subarray(frame.start, frame.end))).toString()
        rows.push(...text.split('\n').filter(Boolean).map(line => JSON.parse(line)))
      }
      const serialized = JSON.stringify(rows)
      expect(serialized).toContain('Summarize the conversation evidence first')
      expect(serialized).toContain('memory-summary-test')
      expect(rows.some(row => row.type === 'system/message')).toBe(true)
      expect(rows.some(row => row.type === 'request/header')).toBe(true)
      expect(rows.some(row => row.type === 'assistant/message')).toBe(true)
      expect(rows.findLast(row => row.type === 'turn/end')?.data.reason.kind).toBe('completed')
      expect(rows.some(row => row.type.startsWith('memory/extraction-'))).toBe(false)
    }

  } catch (error) {
    console.error('Memory fixture diagnostic', JSON.stringify({ requests: requests.length, summaries: summaries.length, summary: summaries.at(-1), probe: await readFile(join(root, 'memory-probe.jsonl'), 'utf8').catch(() => 'probe absent') }))
    throw error
  } finally {
    try { await harness?.close() }
    finally {
      server.closeAllConnections()
      if (server.listening) await new Promise<void>((resolve, reject) => {
        server.close((error) => { if (error) reject(error); else resolve() })
      })
      await rm(root, { recursive: true, force: true })
    }
  }
})
