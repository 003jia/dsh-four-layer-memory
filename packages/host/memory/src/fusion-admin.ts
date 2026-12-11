/** Local operator entry point. Human confirmations never come from the model-facing lookup tool. @module */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Fusion, shelves, type Shelf } from './fusion.ts'
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  home: { type: 'string' }, vault: { type: 'string' }, zone: { type: 'string' }, date: { type: 'string' },
  id: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, keyword: { type: 'string', multiple: true },
  body: { type: 'string' }, source: { type: 'string' }, shelf: { type: 'string' }, text: { type: 'string' }, purpose: { type: 'string' },
  'every-turn': { type: 'boolean' }, stable: { type: 'boolean' }, confirm: { type: 'boolean' }, apply: { type: 'boolean' },
  month: { type: 'string' }, help: { type: 'boolean' },
} })
const help = 'DSH four-layer memory\n  status | run | topic --id ID --title TITLE --description USE --keyword WORD --body MARKDOWN_FILE [--source VAULT_PATH] [--date YYYY-MM-DD]\n  pin --shelf persona|profile|memory --text RULE --purpose USE --every-turn --stable --confirm\n  archive --shelf NAME --text EXACT_DATED_LINE --confirm\n  miss --id ID [--date YYYY-MM-DD] | audit --month YYYY-MM [--apply --confirm]\n  Common options: --home DSH_HOME --vault VAULT --zone IANA_ZONE'
function required(value: string | undefined, name: string): string {
  if (!value?.trim()) throw Error('Missing --' + name)
  return value
}
function shelf(): Shelf {
  const key = required(values.shelf, 'shelf')
  if (!Object.hasOwn(shelves, key)) throw Error('Expected persona, profile, or memory.')
  return key as Shelf
}
if (values.help || !positionals.length) console.log(help)
else {
  const fusion = new Fusion(values.home || process.env.DSH_HOME || join(homedir(), '.dsh'), values.zone || Intl.DateTimeFormat().resolvedOptions().timeZone, values.vault)
  try {
    const kb = fusion.knowledge(), today = fusion.date(), date = values.date || today
    let result: unknown
    switch (positionals[0]) {
      case 'status': result = { privateDirectory: fusion.root, knowledgeDirectory: kb.root, topics: kb.topics() }; break
      case 'run': fusion.tick(); result = 'Scheduled jobs reconciled.'; break
      case 'topic':
        result = kb.register({ id: required(values.id, 'id'), title: required(values.title, 'title'), description: required(values.description, 'description'), triggers: values.keyword ?? [], date }, today, readFileSync(required(values.body, 'body'), 'utf8'), values.source)
        break
      case 'pin': result = fusion.pin(shelf(), required(values.text, 'text'), required(values.purpose, 'purpose'), date, !!(values['every-turn'] && values.stable && values.confirm)); break
      case 'archive': result = fusion.archive(shelf(), required(values.text, 'text'), Date.now(), !!values.confirm); break
      case 'miss': {
        const id = required(values.id, 'id')
        if (!kb.topics().some(t => t.id === id)) throw Error('Unknown topic.')
        kb.activity(id, 'miss', date)
        result = 'Miss recorded.'
        break
      }
      case 'audit':
        if (values.apply && !values.confirm) throw Error('Applying tier changes requires --confirm.')
        result = fusion.audit(required(values.month, 'month'), Date.now(), !!values.apply)
        break
      default: throw Error(help)
    }
    console.log(JSON.stringify(result, null, 2))
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  finally { fusion.close() }
}
