import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanMemberName } from '../src/napcat.js'

// 2026-12-16：NeroNet 把群员 103957093 的群名片原样回成没解码的底层字节，带 \u0000，
// 交给 Supabase 时 jsonb 不收，内群同步每 20 分钟整批失败。
test('群名片里的控制字符剥掉，正常名字原样保留', () => {
  assert.equal(cleanMemberName('\n\x0b\x12\t年年年\n\x03\n\x01y\x10\x00'), '年年年y')
  assert.equal(cleanMemberName('地平线『No.182』 CHEERS'), '地平线『No.182』 CHEERS')
  assert.equal(cleanMemberName('Aria Sky🌌夜空の戀🌌'), 'Aria Sky🌌夜空の戀🌌')
  assert.equal(cleanMemberName(undefined), '')
  assert.equal(cleanMemberName(null), '')
})
