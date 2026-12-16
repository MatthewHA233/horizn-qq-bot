/**
 * QQ 内置小黄脸（OneBot v11 face 消息段）
 *
 * 业务文本里用标准 CQ 码 `[CQ:face,id=N]` 标记小黄脸，发送层再用 textToSegments 拆成
 * text / face 消息段；包进 text 段的 CQ 码不会被 NapCat 解析，只会原样显示。
 *
 * face 段一律带 large: false（2026-12-16）：协议端换成 NeroNet 后，超级表情（如 314 仔细分析）
 * 默认按超级表情元素发，某些内容组合下 QQ 会吞掉同一条消息里排在它后面的文字
 * （查 70F2958259D0E54F 只剩「@扶苏 + 表情」）。large: false 让 NeroNet 按普通小表情发，
 * 和 NapCat 时期一致；不认这个字段的协议端会忽略它。
 */

const FACE_CQ = /\[CQ:face,id=(\d+)\]/g
const FACE_CQ_WITH_SPACE = /\[CQ:face,id=\d+\] ?/g

/** 生成小黄脸标记 */
export function qqFace(id) {
  return `[CQ:face,id=${id}]`
}

/** 文本 → OneBot 消息段数组：只识别小黄脸 CQ 码，其余一律按纯文本发送 */
export function textToSegments(text) {
  const source = String(text ?? '')
  const segments = []
  let last = 0
  for (const match of source.matchAll(FACE_CQ)) {
    if (match.index > last) segments.push({ type: 'text', data: { text: source.slice(last, match.index) } })
    segments.push({ type: 'face', data: { id: match[1], large: false } })
    last = match.index + match[0].length
  }
  if (last < source.length || segments.length === 0) {
    segments.push({ type: 'text', data: { text: source.slice(last) } })
  }
  return segments
}

/** 去掉小黄脸标记（连同其后的一个空格），用于喂给 LLM 的上下文 */
export function stripQQFaces(text) {
  return String(text ?? '').replace(FACE_CQ_WITH_SPACE, '')
}
