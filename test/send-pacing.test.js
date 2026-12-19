import test from 'node:test'
import assert from 'node:assert/strict'
import { NapCatClient, sendGap, SEND_GAP_MIN_MS, SEND_GAP_MAX_MS } from '../src/napcat.js'

// 2026-12-19：每句话发出前等 0.1～0.5 秒（均值 0.3），连着发的几句一句一句排开；查询类动作不等。
function fakeClient(random = () => 0.5) {
  const sleeps = []
  const sent = []
  const c = new NapCatClient({ random, sleep: async (ms) => { sleeps.push(ms) } })
  c.isConnected = true
  c.ws = {
    send(raw) {
      const m = JSON.parse(raw)
      sent.push(m.action)
      setImmediate(() => c._handleMessage({ echo: m.echo, status: 'ok', data: { message_id: sent.length } }))
    }
  }
  return { c, sleeps, sent }
}

test('gap is uniform between 0.1 and 0.5 seconds, mean 0.3', () => {
  assert.equal(sendGap(() => 0), SEND_GAP_MIN_MS)
  assert.equal(sendGap(() => 0.999999) < SEND_GAP_MAX_MS, true)
  assert.equal(sendGap(() => 0.5), 300)
})

test('a reply waits before it goes out', async () => {
  const f = fakeClient()
  await f.c.replyGroupMessage(1, 99, 'hi')
  assert.equal(f.sleeps.length, 1)
  assert.ok(f.sleeps[0] >= 290 && f.sleeps[0] <= 300, String(f.sleeps[0]))
  assert.deepEqual(f.sent, ['send_group_msg'])
})

test('sentences sent together are spaced one gap apart', async () => {
  const f = fakeClient()
  await Promise.all([f.c.sendGroupMessage(1, 'a'), f.c.sendGroupMessage(1, 'b'), f.c.sendPrivateMessage(2, 'c')])
  assert.equal(f.sleeps.length, 3)
  const [a, b, c] = f.sleeps
  assert.ok(b - a >= 290 && b - a <= 310 && c - b >= 290 && c - b <= 310, JSON.stringify(f.sleeps))
})

test('queries and recalls are not delayed', async () => {
  const f = fakeClient()
  await f.c.getLoginInfo()
  await f.c.callApi('delete_msg', { message_id: 1 })
  assert.deepEqual(f.sleeps, [])
})
