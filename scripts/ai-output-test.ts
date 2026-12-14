// Pure streaming protocol guards. No model/API requests.
import assert from 'node:assert/strict'
import { ModelTextGuard, PlainAnswerBuffer, guardModelText, claimAnswerRecovery } from '../packages/backend/src/modules/ai/model-output.js'
import { ToolProcess } from '../packages/backend/src/modules/ai/tool-process.js'

async function main() {
  const native = '<｜DSML｜ calls><｜DSML｜ invoke name="execute_code">SECRET_CODE</｜DSML｜ invoke></｜DSML｜ calls>'
  for (let split = 0; split <= native.length; split++) {
    const guard = new ModelTextGuard()
    const visible = guard.push('Считаю. ') + guard.push(native.slice(0, split)) + guard.push(native.slice(split)) + guard.finish()
    assert.equal(visible, 'Считаю. ', `split ${split}`); assert.equal(guard.blocked, true)
  }
  for (const token of ['<|DSML|calls>', '</｜DSML｜ calls>', '<｜tool▁calls▁begin｜>', '<｜tool▁calls▁end｜>', '<tool_call>', '<function_calls>', '<function=execute_code>']) {
    const guard = new ModelTextGuard()
    assert.equal([...token].map(char => guard.push(char)).join('') + guard.finish(), '')
    assert.equal(guard.blocked, true)
  }
  for (const ordinary of ['300 × 1,68 = 504', 'a < b; x > 2', '<main>HTML</main>', 'const invoke = "name";', 'print("Привет")', 'Ответ с DSML без управляющей разметки', 'value <']) {
    const guard = new ModelTextGuard()
    assert.equal([...ordinary].map(char => guard.push(char)).join('') + guard.finish(), ordinary)
    assert.equal(guard.blocked, false)
  }
  const incomplete = new ModelTextGuard(); assert.equal(incomplete.push('<｜DSM') + incomplete.finish(), ''); assert.equal(incomplete.blocked, true)
  const recovered = new PlainAnswerBuffer(); recovered.push('Итог: '); recovered.push('данных недостаточно.'); assert.equal(recovered.finish(), 'Итог: данных недостаточно.')
  for (const chunks of [[native], ['Нельзя показать неполный итог', native], [''], ['x'.repeat(64_001)]]) {
    const answer = new PlainAnswerBuffer(); chunks.forEach(chunk => answer.push(chunk)); assert.equal(answer.finish(), undefined)
  }
  const nativeCall = new PlainAnswerBuffer(); nativeCall.push('Опасный ответ'); nativeCall.reject(); assert.equal(nativeCall.finish(), undefined)
  const budget = { used: false }, stageOne = { budget }, stageTwo = { ...stageOne }
  assert.equal(claimAnswerRecovery(stageOne.budget), true); assert.equal(claimAnswerRecovery(stageTwo.budget), false)
  async function* source() { yield { type: 'text', text: 'Текст <｜DS' }; yield { type: 'text', text: 'ML｜ calls>secret' }; yield { type: 'usage', input: 7 } }
  const chunks = []; for await (const chunk of guardModelText(source())) chunks.push(chunk)
  assert.equal(chunks.filter(x => x.type === 'protocol_error').length, 1)
  assert.equal(chunks.find(x => x.type === 'usage')?.input, 7)
  assert.equal(chunks.filter(x => x.type === 'text').map(x => x.text).join(''), 'Текст ')
  const logs: unknown[] = [], process = new ToolProcess(16, 'ru', entry => logs.push(entry))
  process.outputProtocolDetected(); process.answerRecovery('started'); process.answerRecovery('failed')
  await assert.rejects(process.execute('execute_code', {}, async () => 'MUST NOT RUN'), /budget closed/)
  assert.match(process.checkpoint(), /Служебный ответ/); assert.doesNotMatch(JSON.stringify(logs), /DSML|SECRET_CODE/)
  console.log('PASS every stream split, native token variants, normal code/math/HTML, incomplete tokens, recovery validation, usage passthrough and closed action budget')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
