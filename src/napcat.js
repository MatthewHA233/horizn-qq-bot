/**
 * NapCat WebSocket 客户端
 * 基于 OneBot v11 协议
 */
import WebSocket from 'ws'
import { textToSegments } from './qqFace.js'

// NeroNet 会把个别群员的群名片原样回成没解码的底层字节（103957093：'\n\x0b\x12\t年年年\n\x03\n\x01y\x10\x00'），
// 带 \u0000 交给 Supabase 时 jsonb 不收，整批同步失败（2026-12-16）。昵称和群名片里不该有控制字符，取回时剥掉。
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g

export function cleanMemberName(value) {
  return String(value ?? '').replace(CONTROL_CHARS, '')
}

// 2026-12-19 号主定：所有机器人每发一句话之前都先等一下，均值 0.3 秒（0.1～0.5 秒均匀随机），
// 回复是先等再发，连着发的几句之间也按这个间隔一句一句排开。只管发消息类动作，查询类不等。
// 艾米莉亚（mw-monitor 仓库 bot/src/napcat.js）同一套，改一边要同步另一边。
export const SEND_GAP_MIN_MS = 100
export const SEND_GAP_MAX_MS = 500
const PACED_ACTION = /^(send_|upload_)/

export function sendGap(random = Math.random) {
  return SEND_GAP_MIN_MS + random() * (SEND_GAP_MAX_MS - SEND_GAP_MIN_MS)
}

export class NapCatClient {
  constructor(options = {}) {
    this.random = options.random || Math.random
    this.sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.nextSendAt = 0
    this.wsUrl = options.wsUrl || 'ws://localhost:3001'
    this.token = options.token || ''
    this.reconnectInterval = options.reconnectInterval || 5000
    this.ws = null
    this.isConnected = false
    this.messageHandlers = []
    this.echoCallbacks = new Map()
    this.echoCounter = 0
  }

  /**
   * 连接到 NapCat WebSocket 服务
   */
  connect() {
    return new Promise((resolve, reject) => {
      const url = this.token ? `${this.wsUrl}?access_token=${this.token}` : this.wsUrl

      console.log(`[NapCat] 正在连接: ${this.wsUrl}`)

      this.ws = new WebSocket(url)

      this.ws.on('open', () => {
        console.log('[NapCat] WebSocket 连接成功')
        this.isConnected = true
        resolve()
      })

      this.ws.on('message', (data) => {
        try {
          const message = JSON.parse(data.toString())
          this._handleMessage(message)
        } catch (err) {
          console.error('[NapCat] 解析消息失败:', err)
        }
      })

      this.ws.on('close', () => {
        console.log('[NapCat] WebSocket 连接关闭')
        this.isConnected = false
        this._scheduleReconnect()
      })

      this.ws.on('error', (err) => {
        console.error('[NapCat] WebSocket 错误:', err.message)
        if (!this.isConnected) {
          reject(err)
        }
      })
    })
  }

  /**
   * 处理收到的消息
   */
  _handleMessage(message) {
    // 处理 API 调用响应
    if (message.echo) {
      const callback = this.echoCallbacks.get(message.echo)
      if (callback) {
        callback(message)
        this.echoCallbacks.delete(message.echo)
      }
      return
    }

    // 处理事件上报
    if (message.post_type) {
      for (const handler of this.messageHandlers) {
        try {
          handler(message)
        } catch (err) {
          console.error('[NapCat] 消息处理器错误:', err)
        }
      }
    }
  }

  /**
   * 自动重连
   */
  _scheduleReconnect() {
    console.log(`[NapCat] ${this.reconnectInterval / 1000}秒后尝试重连...`)
    setTimeout(() => {
      this.connect().catch(() => {})
    }, this.reconnectInterval)
  }

  /**
   * 注册消息处理器
   */
  onMessage(handler) {
    this.messageHandlers.push(handler)
  }

  /** 给这一句排个发送时刻：上一句的发送时刻（或现在，取晚的）再加一段随机间隔，到点再发。
   *  按发出的时刻排、不等上一句发完：一句发得慢不会把后面的都堵住。 */
  async paceSend() {
    const now = Date.now()
    const at = Math.max(now, this.nextSendAt) + sendGap(this.random)
    this.nextSendAt = at
    if (at > now) await this.sleep(at - now)
  }

  /**
   * 调用 OneBot API（发消息类先排队等一个随机间隔）
   */
  callApi(action, params = {}) {
    if (PACED_ACTION.test(action)) return this.paceSend().then(() => this._call(action, params))
    return this._call(action, params)
  }

  _call(action, params) {
    return new Promise((resolve, reject) => {
      if (!this.isConnected) {
        reject(new Error('WebSocket 未连接'))
        return
      }

      const echo = `${Date.now()}_${++this.echoCounter}`

      const request = {
        action,
        params,
        echo
      }

      // 10秒超时；收到回包就清掉定时器
      const timer = setTimeout(() => {
        if (this.echoCallbacks.has(echo)) {
          this.echoCallbacks.delete(echo)
          reject(new Error('API 调用超时'))
        }
      }, 10000)

      this.echoCallbacks.set(echo, (response) => {
        clearTimeout(timer)
        if (response.status === 'ok') {
          resolve(response.data)
        } else {
          reject(new Error(response.message || 'API 调用失败'))
        }
      })

      this.ws.send(JSON.stringify(request))
    })
  }

  /**
   * 发送群消息
   */
  async sendGroupMessage(groupId, message) {
    return this.callApi('send_group_msg', {
      group_id: groupId,
      message
    })
  }

  /**
   * 发送群消息（回复格式）
   */
  async replyGroupMessage(groupId, messageId, text) {
    // 使用 CQ 码格式回复
    const message = [
      { type: 'reply', data: { id: messageId } },
      ...textToSegments(text)
    ]
    return this.sendGroupMessage(groupId, message)
  }

  /**
   * 发送群消息（引用 + @发送者 + 内容）
   */
  async replyGroupMessageWithAt(groupId, messageId, userId, text) {
    const message = [
      { type: 'reply', data: { id: messageId } },
      { type: 'at', data: { qq: String(userId) } },
      ...textToSegments(' ' + text)
    ]
    return this.sendGroupMessage(groupId, message)
  }

  /**
   * 发送群消息（@指定成员 + 内容，不引用）
   */
  async sendGroupMessageWithAt(groupId, userId, text) {
    const message = [
      { type: 'at', data: { qq: String(userId) } },
      ...textToSegments(' ' + text)
    ]
    return this.sendGroupMessage(groupId, message)
  }

  /**
   * 发送私聊消息
   */
  async sendPrivateMessage(userId, message) {
    return this.callApi('send_private_msg', {
      user_id: userId,
      message: typeof message === 'string' ? message : message
    })
  }

  /**
   * 发送私聊消息（引用格式）
   */
  async replyPrivateMessage(userId, messageId, text) {
    const message = [
      { type: 'reply', data: { id: messageId } },
      ...textToSegments(text)
    ]
    return this.sendPrivateMessage(userId, message)
  }

  /**
   * 撤回消息
   */
  async deleteMessage(messageId) {
    return this.callApi('delete_msg', { message_id: messageId })
  }

  /**
   * 获取 QQ 群成员列表
   * @param {{noCache?: boolean}} options - noCache 绕过 NapCat 缓存（新人刚进群时缓存里可能还没有）
   */
  async getGroupMemberList(groupId, { noCache = false } = {}) {
    const data = await this.callApi('get_group_member_list', { group_id: groupId, no_cache: noCache })
    return data.map(m => ({
      qq_id: m.user_id,
      nickname: cleanMemberName(m.nickname),
      card: cleanMemberName(m.card),
      role: m.role || 'member',
      join_time: m.join_time || 0,
      last_sent_time: m.last_sent_time || 0,
      level: m.level || ''
    }))
  }

  /**
   * 获取登录信息
   */
  async getLoginInfo() {
    return this.callApi('get_login_info')
  }

  /**
   * 关闭连接
   */
  close() {
    if (this.ws) {
      this.ws.close()
      this.ws = null
    }
  }
}
