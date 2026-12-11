/**
 * XYZW 协议核心（与 xyzw-build 主程序同源协议，独立零依赖实现）
 * ---------------------------------------------------------------
 *  · BON 编解码（与游戏客户端一致的 tag 二进制序列化）
 *  · "x" 通道加密（0x70 0x78 魔数 + 随机密钥异或），并兼容 px / pl / pt 解包
 *  · WebSocket 客户端：_sys/ack 心跳、seq/ack、请求-响应配对、超时、重连
 *  · 业务任务：怪异塔爬塔 / 领取钥匙 / 合成 / 梦境购买 / 竞技场
 *  · 命令探测：命令名未知时用差分探测自动确认
 *
 * 说明：本文件不依赖任何框架，浏览器里用 <script type="module">，
 *       Node 里可直接 import 做单元测试（Agent 需要全局 WebSocket）。
 */

/* ==========================================================================
 * 1. BON 编解码
 * ========================================================================== */

const TAG = {
  NULL: 0, INT: 1, LONG: 2, FLOAT: 3, DOUBLE: 4, STRING: 5,
  BOOL: 6, BINARY: 7, MAP: 8, ARRAY: 9, DATE: 10, STRING_REF: 99,
};

class BONWriter {
  constructor() {
    this.buf = new Uint8Array(1024);
    this.pos = 0;
    this._view = null;
  }
  _ensure(n) {
    if (this.pos + n <= this.buf.length) return;
    const size = Math.max(Math.floor(this.buf.length * 1.5), this.pos + n);
    const nb = new Uint8Array(size);
    nb.set(this.buf.subarray(0, this.pos));
    this.buf = nb;
    this._view = null;
  }
  get view() {
    if (!this._view) {
      this._view = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
    }
    return this._view;
  }
  u8(v) { this._ensure(1); this.buf[this.pos++] = v & 0xff; }
  i32(v) {
    this._ensure(4);
    v |= 0;
    this.buf[this.pos++] = v & 0xff;
    this.buf[this.pos++] = (v >> 8) & 0xff;
    this.buf[this.pos++] = (v >> 16) & 0xff;
    this.buf[this.pos++] = (v >> 24) & 0xff;
  }
  i64(v) {
    this.i32(v);
    const hi = v < 0 ? ~Math.floor(-v / 4294967296) : Math.floor(v / 4294967296) | 0;
    this.i32(hi);
  }
  f32(v) { this._ensure(4); this.view.setFloat32(this.pos, v, true); this.pos += 4; }
  f64(v) { this._ensure(8); this.view.setFloat64(this.pos, v, true); this.pos += 8; }
  vint(v) {
    v = v >>> 0;
    while (v >= 128) { this.u8((v & 0xff) | 0x80); v >>>= 7; }
    this.u8(v & 0x7f);
  }
  utf8(str) {
    const bytes = new TextEncoder().encode(str);
    this.vint(bytes.length);
    this._ensure(bytes.length);
    this.buf.set(bytes, this.pos);
    this.pos += bytes.length;
  }
  raw(bytes) {
    this._ensure(bytes.length);
    this.buf.set(bytes, this.pos);
    this.pos += bytes.length;
  }
  bytes() { return this.buf.slice(0, this.pos); }
}

class BONReader {
  constructor(bytes) {
    this.b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.pos = 0;
    this._view = null;
  }
  get view() {
    if (!this._view) {
      this._view = new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength);
    }
    return this._view;
  }
  eof() { return this.pos >= this.b.length; }
  u8() { return this.b[this.pos++]; }
  i32() {
    const b = this.b, p = this.pos;
    this.pos += 4;
    return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) | 0;
  }
  i64() {
    const lo = this.i32();
    let n = lo;
    if (n < 0) n += 4294967296;
    const hi = this.i32();
    return n + 4294967296 * hi;
  }
  f32() { const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
  f64() { const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }
  vint() {
    let r = 0, shift = 0, b;
    do { b = this.u8(); r |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
    return r >>> 0;
  }
  utf8() {
    const n = this.vint();
    const s = new TextDecoder('utf-8').decode(this.b.subarray(this.pos, this.pos + n));
    this.pos += n;
    return s;
  }
  bin(n) { const s = this.b.subarray(this.pos, this.pos + n); this.pos += n; return s; }
}

function bonEncodeValue(w, v, strMap) {
  if (v === null || v === undefined) { w.u8(TAG.NULL); return; }
  switch (typeof v) {
    case 'number':
      if ((v | 0) === v) { w.u8(TAG.INT); w.i32(v); }
      else if (Math.floor(v) === v) { w.u8(TAG.LONG); w.i64(v); }
      else { w.u8(TAG.DOUBLE); w.f64(v); }
      return;
    case 'boolean': w.u8(TAG.BOOL); w.u8(v ? 1 : 0); return;
    case 'string': {
      const idx = strMap.get(v);
      if (idx !== undefined) { w.u8(TAG.STRING_REF); w.vint(idx); return; }
      w.u8(TAG.STRING); w.utf8(v); strMap.set(v, strMap.size); return;
    }
    case 'object':
      break;
    default:
      w.u8(TAG.NULL); return;
  }
  if (v instanceof Date) { w.u8(TAG.DATE); w.i64(v.getTime()); return; }
  if (v instanceof Uint8Array) { w.u8(TAG.BINARY); w.vint(v.byteLength); w.raw(v); return; }
  if (Array.isArray(v)) {
    w.u8(TAG.ARRAY); w.vint(v.length);
    for (const x of v) bonEncodeValue(w, x, strMap);
    return;
  }
  if (v instanceof Map) {
    w.u8(TAG.MAP); w.vint(v.size);
    for (const [k, val] of v) { bonEncodeValue(w, k, strMap); bonEncodeValue(w, val, strMap); }
    return;
  }
  // 普通对象：跳过下划线开头 / 函数 / undefined 字段（与客户端一致）
  const keys = [];
  for (const k in v) {
    if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
    if (k.startsWith('_')) continue;
    const t = typeof v[k];
    if (t === 'function' || t === 'undefined') continue;
    keys.push(k);
  }
  w.u8(TAG.MAP); w.vint(keys.length);
  for (const k of keys) { bonEncodeValue(w, k, strMap); bonEncodeValue(w, v[k], strMap); }
}

function bonDecodeValue(r, strArr) {
  const tag = r.u8();
  switch (tag) {
    case TAG.NULL: return null;
    case TAG.INT: return r.i32();
    case TAG.LONG: return r.i64();
    case TAG.FLOAT: return r.f32();
    case TAG.DOUBLE: return r.f64();
    case TAG.STRING: { const s = r.utf8(); strArr.push(s); return s; }
    case TAG.BOOL: return r.u8() === 1;
    case TAG.BINARY: { const n = r.vint(); return r.bin(n); }
    case TAG.MAP: {
      const n = r.vint(); const o = {};
      for (let i = 0; i < n; i++) { const k = bonDecodeValue(r, strArr); o[k] = bonDecodeValue(r, strArr); }
      return o;
    }
    case TAG.ARRAY: {
      const n = r.vint(); const a = new Array(n);
      for (let i = 0; i < n; i++) a[i] = bonDecodeValue(r, strArr);
      return a;
    }
    case TAG.DATE: return new Date(r.i64());
    case TAG.STRING_REF: return strArr[r.vint()];
    default: return null;
  }
}

export const BON = {
  /** 编码任意 JS 值 → Uint8Array */
  encode(value) {
    const w = new BONWriter();
    bonEncodeValue(w, value, new Map());
    return w.bytes();
  },
  /** 解码 Uint8Array → JS 值 */
  decode(bytes) {
    if (!bytes || bytes.length === 0) return null;
    return bonDecodeValue(new BONReader(bytes), []);
  },
};

/* ==========================================================================
 * 2. 通道加密（x 通道；兼容解 px / pl / pt）
 * ========================================================================== */

const MAGIC_PX = [0x70, 0x78]; // "px"  seed + xor
const MAGIC_PL = [0x70, 0x6c]; // "pl"  pako 压缩 + xor
const MAGIC_PT = [0x70, 0x74]; // "pt"  XXTEA

/** x 通道加密：4 字节随机种子 + 随机字节异或，魔数写在头部并隐藏密钥 */
export function encryptX(payload) {
  const n = new Uint8Array(payload.length + 4);
  const seed = (Math.random() * 4294967295) >>> 0;
  n[0] = seed & 0xff;
  n[1] = (seed >>> 8) & 0xff;
  n[2] = (seed >>> 16) & 0xff;
  n[3] = (seed >>> 24) & 0xff;
  n.set(payload, 4);
  const k = 2 + Math.floor(Math.random() * 248); // 2..249
  for (let i = n.length - 1; i >= 0; i--) n[i] ^= k;
  n[0] = MAGIC_PX[0];
  n[1] = MAGIC_PX[1];
  n[2] = (n[2] & 0xaa) | (((k >> 7) & 1) << 6) | (((k >> 6) & 1) << 4) | (((k >> 5) & 1) << 2) | ((k >> 4) & 1);
  n[3] = (n[3] & 0xaa) | (((k >> 3) & 1) << 6) | (((k >> 2) & 1) << 4) | (((k >> 1) & 1) << 2) | (k & 1);
  return n;
}

function extractXorKey(e) {
  return (((e[2] >> 6) & 1) << 7) | (((e[2] >> 4) & 1) << 6) | (((e[2] >> 2) & 1) << 5) |
         ((e[2] & 1) << 4) | (((e[3] >> 6) & 1) << 3) | (((e[3] >> 4) & 1) << 2) |
         (((e[3] >> 2) & 1) << 1) | (e[3] & 1);
}

/** 自动识别通道并解包，返回 BON 明文 */
export async function decryptAny(input) {
  const e = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (e.length < 4) throw new Error('报文过短: ' + e.length);
  const m0 = e[0], m1 = e[1];
  if (m0 === MAGIC_PX[0] && m1 === MAGIC_PX[1]) {
    const k = extractXorKey(e);
    const out = e.slice();
    for (let i = out.length; --i >= 4;) out[i] ^= k;
    return out.subarray(4);
  }
  if (m0 === MAGIC_PL[0] && m1 === MAGIC_PL[1]) {
    const k = extractXorKey(e);
    const out = e.slice();
    for (let i = Math.min(out.length, 100); --i >= 0;) out[i] ^= k;
    // pako 压缩：优先 zlib(deflate)，失败再试 raw deflate
    for (const fmt of ['deflate', 'deflate-raw']) {
      try {
        const ds = new DecompressionStream(fmt);
        const stream = new Blob([out.subarray(4)]).stream().pipeThrough(ds);
        const buf = await new Response(stream).arrayBuffer();
        return new Uint8Array(buf);
      } catch (_) { /* try next */ }
    }
    // Some game-server builds mark the packet as pl but only obfuscate the
    // first 100 bytes. The BON body follows a short binary prefix.
    for (let start = 4; start < Math.min(out.length, 128); start++) {
      try {
        const value = BON.decode(out.subarray(start));
        if (value && typeof value === 'object' && (
          value.cmd || value.body || value.roleToken || value.roleId
        )) return out.subarray(start);
      } catch (_) { /* try next offset */ }
    }
    throw new Error('pl 报文解压失败');
  }
  if (m0 === MAGIC_PT[0] && m1 === MAGIC_PT[1]) {
    throw new Error('收到 pt(XXTEA) 报文，当前页面未启用该通道');
  }
  throw new Error('未知报文魔数: ' + m0.toString(16) + ' ' + m1.toString(16));
}

/* ==========================================================================
 * 3. 账号 / Token 工具
 * ========================================================================== */

export const WS_HOST = 'wss://xxz-xyzw.hortorgames.com/agent';
export const CLIENT_VERSION = '2.1.5-wx';

/** 兼容 base64 / dataURL / JSON 包裹的 token */
export function normalizeToken(raw) {
  if (raw === null || raw === undefined) return '';
  let s = String(raw).replace(/^data:.*base64,/, '').trim();
  if (!s) return '';
  try {
    const dec = atob(s);
    try {
      const j = JSON.parse(dec);
      return String(j.token || j.gameToken || dec);
    } catch (_) { return dec; }
  } catch (_) { return s; }
}

export function buildWsUrl(token) {
  return `${WS_HOST}?p=${encodeURIComponent(token)}&e=x&lang=chinese`;
}

/** 与客户端一致的 randomSeed：last:login:time 哈希 */
export function randomSeedOf(loginTime) {
  if (loginTime === null || loginTime === undefined) return 0;
  const t = Number(loginTime);
  if (Number.isNaN(t)) return 0;
  let n = t | 0;
  n ^= 2118920861;
  n = ((n << 16) | (n >>> 16)) >>> 0;
  n ^= 797788954;
  n ^= 1513922175;
  return n >>> 0;
}

const RESPONSE_COMMAND_ALIASES = Object.freeze({
  activity_warorderclaimresp: 'activity_recyclewarorderrewardclaim',
  evotowerinforesp: 'evotower_getinfo',
  evotowerclaimrewardresp: 'evotower_claimreward',
  bosstower_startbossreso: 'bosstower_startboss',
  bosstower_startbossresp: 'bosstower_startboss',
  collectioninforesp: 'collection_getinfo',
});

/**
 * Maps a response command to the command that opened the pending request.
 * Most responses use `<request>resp`; a few legacy endpoints use aliases.
 */
export function responseCommandKey(command) {
  const cmd = String(command || '').trim().toLowerCase();
  if (!cmd) return '';
  if (RESPONSE_COMMAND_ALIASES[cmd]) return RESPONSE_COMMAND_ALIASES[cmd];
  return cmd.endsWith('resp') ? cmd.slice(0, -4) : '';
}

/* ==========================================================================
 * 4. WebSocket 客户端
 * ========================================================================== */

export class Agent {
  constructor(token, opts = {}) {
    this.token = token;
    this.url = opts.wsUrl || buildWsUrl(token);
    this.onLog = opts.onLog || (() => {});
    this.onPush = opts.onPush || (() => {});
    this.heartbeatMs = opts.heartbeatMs || 5000;
    this.ws = null;
    this.ack = 0;
    this.seq = 0;
    this.connected = false;
    this.pending = new Map(); // cmd -> [{resolve, reject, timer}]（同一命令并发时排队，不再互相覆盖）
    this.noReplyWaiters = []; // "无回执命令" 等 syncresp 的地方
    this._hb = null;
    this._closed = false;
  }

  connect(timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try { this.ws && this.ws.close(); } catch (_) {}
        reject(new Error('WebSocket 连接超时'));
      }, timeoutMs);
      try {
        this.ws = new WebSocket(this.url);
        this.ws.binaryType = 'arraybuffer';
      } catch (e) {
        clearTimeout(timer);
        reject(e);
        return;
      }
      this.ws.onopen = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.connected = true;
        this._startHeartbeat();
        this.onLog('ok', 'WS 已连接');
        resolve();
      };
      this.ws.onmessage = (ev) => { this._onData(ev.data).catch((e) => this.onLog('error', '报文解析失败: ' + e.message)); };
      this.ws.onerror = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(new Error('WebSocket 连接错误（token 失效或网络不通）'));
      };
      this.ws.onclose = (ev) => {
        this.connected = false;
        this._stopHeartbeat();
        this._failAll('连接已关闭 code=' + ev.code);
        if (!done) { done = true; clearTimeout(timer); reject(new Error('WebSocket 被关闭 code=' + ev.code)); }
        if (!this._closed) this.onLog('warn', `WS 断开 code=${ev.code}`);
      };
    });
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this._hb = setInterval(() => {
      if (!this.connected) return;
      try { this._raw({ ack: this.ack, seq: 0, time: Date.now(), cmd: '_sys/ack', body: {} }); } catch (_) {}
    }, this.heartbeatMs);
  }
  _stopHeartbeat() { if (this._hb) { clearInterval(this._hb); this._hb = null; } }

  _failAll(reason) {
    for (const [, queue] of this.pending) {
      for (const p of queue) { clearTimeout(p.timer); p.reject(new Error(reason)); }
    }
    this.pending.clear();
    for (const w of this.noReplyWaiters) { clearTimeout(w.timer); w.resolve({ cmd: w.cmd, code: -1, error: reason, synced: false }); }
    this.noReplyWaiters = [];
  }

  _raw(packet) {
    if (!this.ws || this.ws.readyState !== 1) throw new Error('WebSocket 未连接');
    const body = packet.body instanceof Uint8Array ? packet.body : BON.encode(packet.body || {});
    const full = { ack: packet.ack | 0, seq: packet.seq | 0, time: packet.time || Date.now(), cmd: packet.cmd, body };
    const plain = BON.encode(full);
    this.ws.send(encryptX(plain));
  }

  async _onData(data) {
    let buf;
    if (typeof data === 'string') { this.onLog('info', '文本帧: ' + data.slice(0, 200)); return; }
    if (data instanceof ArrayBuffer) buf = new Uint8Array(data);
    else if (data instanceof Blob) buf = new Uint8Array(await data.arrayBuffer());
    else if (data instanceof Uint8Array) buf = data;
    else return;

    const plain = await decryptAny(buf);
    const msg = BON.decode(plain);
    if (!msg) return;
    if (msg.seq) this.ack = msg.seq;

    const cmd = String(msg.cmd || '').toLowerCase();
    let body = null;
    if (msg.body instanceof Uint8Array && msg.body.length) {
      try { body = BON.decode(msg.body); } catch (e) { body = { _decodeError: e.message, _hex: toHex(msg.body).slice(0, 400) }; }
    }
    const res = {
      cmd,
      code: msg.code === undefined || msg.code === null ? 0 : Number(msg.code),
      error: msg.error,
      time: msg.time, ack: msg.ack, seq: msg.seq, body, raw: msg,
    };

    if (cmd === '_sys/ack') return;

    // 服务器对「只上报、不回执」的命令（分享/加钟、点金等）不会回 <cmd>resp，
    // 而是回一条 syncresp，body 里带一份增量 role。这里把 syncresp 也当作回执处理，
    // 否则调用方会干等到超时（这就是"请求超时：system_mysharecallback"的来源）。
    if (cmd === 'syncresp' || cmd === 'syncrewardresp') {
      // 优先按序号对齐（syncresp 的 seq 会回带请求的 seq），对不上再按先来先到
      let idx = this.noReplyWaiters.findIndex((w) => w.reqSeq != null && w.reqSeq === res.seq);
      if (idx < 0 && this.noReplyWaiters.length) idx = 0;
      const w = idx >= 0 ? this.noReplyWaiters.splice(idx, 1)[0] : null;
      if (w) {
        clearTimeout(w.timer);
        w.resolve({ cmd: w.cmd, code: res.code, error: res.error, body: res.body, role: res.body && res.body.role, synced: true });
      }
      this.onPush(res);
      return;
    }

    const key = responseCommandKey(cmd);
    if (key) {
      const queue = this.pending.get(key);
      if (queue && queue.length) {
        const p = queue.shift();
        if (!queue.length) this.pending.delete(key);
        clearTimeout(p.timer);
        p.resolve(res);
        return;
      }
    }
    if (!cmd && res.raw && res.raw.resp != null) {
      for (const [pendingKey, queue] of this.pending) {
        const index = queue.findIndex((item) => item.reqSeq === Number(res.raw.resp));
        if (index < 0) continue;
        const pending = queue.splice(index, 1)[0];
        if (!queue.length) this.pending.delete(pendingKey);
        clearTimeout(pending.timer);
        pending.resolve(res);
        return;
      }
    }
    this.onPush(res);
  }

  /** 发完就走，不等响应（适合 fight_* 这类会推状态的命令） */
  sendNoWait(cmd, body = {}) {
    if (!this.connected) throw new Error('WebSocket 未连接');
    this._raw({ ack: this.ack, seq: ++this.seq, time: Date.now(), cmd, body: BON.encode(body) });
  }

  /**
   * 发送命令并等待 `<cmd>resp`
   * @returns {Promise<{cmd,code,error,body}>}
   */
  send(cmd, body = {}, timeoutMs = 15000) {
    const key = cmd.toLowerCase();
    return new Promise((resolve, reject) => {
      if (!this.connected) { reject(new Error('WebSocket 未连接')); return; }
      const queue = this.pending.get(key) || [];
      const w = { resolve, reject, timer: null, reqSeq: null };
      const drop = () => {
        const q = this.pending.get(key);
        if (!q) return;
        const i = q.indexOf(w);
        if (i >= 0) q.splice(i, 1);
        if (!q.length) this.pending.delete(key);
      };
      w.timer = setTimeout(() => { drop(); reject(new Error(`请求超时: ${cmd} (${timeoutMs}ms)`)); }, timeoutMs);
      queue.push(w);
      this.pending.set(key, queue);
      try {
        w.reqSeq = this.seq + 1;
        this._raw({ ack: this.ack, seq: ++this.seq, time: Date.now(), cmd, body: BON.encode(body) });
      } catch (e) {
        clearTimeout(w.timer);
        drop();
        reject(e);
      }
    });
  }

  /**
   * 发送「无回执」命令：服务器不会回 <cmd>resp，只会回一条 syncresp（带增量 role）。
   * 最多等 waitMs 抓那条 syncresp；抓到/没抓到都算发送成功，绝不报超时。
   * @returns {Promise<{cmd,code,synced,role?,body?,error?}>}
   */
  sendNoReply(cmd, body = {}, waitMs = 3000) {
    if (!this.connected) throw new Error('WebSocket 未连接');
    return new Promise((resolve) => {
      const w = { cmd, resolve, timer: null, reqSeq: null };
      const drop = () => {
        const i = this.noReplyWaiters.indexOf(w);
        if (i >= 0) this.noReplyWaiters.splice(i, 1);
      };
      w.timer = setTimeout(() => { drop(); resolve({ cmd, code: 0, synced: false }); }, waitMs);
      this.noReplyWaiters.push(w);
      try {
        w.reqSeq = this.seq + 1;
        this._raw({ ack: this.ack, seq: ++this.seq, time: Date.now(), cmd, body: BON.encode(body) });
      } catch (e) {
        clearTimeout(w.timer);
        drop();
        resolve({ cmd, code: -1, error: e.message, synced: false });
      }
    });
  }

  close() {
    this._closed = true;
    this._stopHeartbeat();
    this._failAll('主动关闭');
    try { this.ws && this.ws.close(); } catch (_) {}
    this.connected = false;
  }
}

/* ==========================================================================
 * 5. 通用小工具
 * ========================================================================== */

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const toHex = (u8) => Array.from(u8 || []).map((b) => b.toString(16).padStart(2, '0')).join(' ');

export function isFail(res) {
  if (!res) return true;
  if (res.error) return true;
  if (typeof res.code === 'number' && res.code !== 0) return true;
  const b = res.body;
  if (b && typeof b === 'object') {
    if (b.win === false || b.result === 0 || b.success === false) return true;
  }
  return false;
}

/** 递归找出第一个数值型 targetId / roleId / id */
export function findTargetId(node, depth = 0) {
  if (!node || depth > 6) return null;
  const keys = ['targetId', 'roleId', 'targetid', 'roleid'];
  if (typeof node === 'object') {
    for (const k of keys) {
      const v = node[k];
      if (typeof v === 'number' && v > 0) return v;
      if (typeof v === 'string' && /^\d+$/.test(v) && v !== '0') return Number(v);
    }
    const lists = ['targets', 'targetList', 'rankList', 'roleList', 'list', 'roles'];
    for (const l of lists) if (Array.isArray(node[l])) {
      for (const it of node[l]) { const t = findTargetId(it, depth + 1); if (t) return t; }
    }
    for (const k of Object.keys(node)) {
      if (typeof node[k] === 'object') { const t = findTargetId(node[k], depth + 1); if (t) return t; }
    }
    if (typeof node.id === 'number' && node.id > 0) return node.id;
  }
  return null;
}

/* ==========================================================================
 * 6. 任务实现
 * ========================================================================== */

const DEFAULT_OPT = {
  maxFloors: 30,      // 爬塔最多挑战次数
  delay: 800,         // 每步间隔 ms
  arenaTimes: 3,      // 竞技场场次
  arenaForce: true,   // 忽略 8:00-22:00 时间限制
  nightmareGoods: [], // 梦境购买商品 ID 列表（留空则用空参数试一次）
  nightmareTimes: 1,  // 每个商品购买次数
};

function logOf(agent) {
  return (level, msg, data) => agent.onLog(level, msg, data);
}

/** 从任意响应里找当前层数（layer/floor/level/layerId） */
function findLayer(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 4) return null;
  for (const k of ['layer', 'floor', 'level', 'layerId', 'floorId', 'stage']) {
    const v = node[k];
    if (typeof v === 'number' && v >= 0 && v < 100000) return v;
  }
  for (const k of Object.keys(node)) {
    if (node[k] && typeof node[k] === 'object') {
      const r = findLayer(node[k], depth + 1);
      if (r !== null) return r;
    }
  }
  return null;
}

/** 读取怪异塔状态（同时把响应完整打出来，便于确认字段名） */
export async function evoTowerInfo(agent, log) {
  const r = await agent.send('evotower_getinfo', {}, 12000);
  log(isFail(r) ? 'warn' : 'info', '怪异塔状态 ' + JSON.stringify(r.body ?? r), r.body);
  return r;
}

const PARAM_HINT = /param|argument|missing|require|invalid|illegal|参数|缺少|错误|id/i;

/** 爬怪异塔：循环 evotower_fight；参数不对时自动换参数变体重试 */
export async function taskEvotowerClimb(agent, opt = {}, log = () => {}) {
  const o = { ...DEFAULT_OPT, ...opt };

  try {
    const info = await evoTowerInfo(agent, log);
    const layer = findLayer(info.body);
    if (layer !== null) log('info', `识别到当前层数: ${layer}`);
  } catch (e) {
    log('warn', '取塔信息失败: ' + e.message);
  }

  let win = 0;
  for (let i = 1; i <= o.maxFloors; i++) {
    let res = null;
    try {
      const ready = await agent.send('evotower_readyfight', {}, 12000);
      if (isFail(ready)) {
        log('warn', `第 ${i} 次准备战斗失败 code=${ready.code} ${ready.error || ''}`, ready.body);
        break;
      }
      res = await agent.send('evotower_fight', { battleNum: 1, winNum: 1, isSkip: false, isAuto: false }, 20000);
    } catch (e) {
      log('warn', `第 ${i} 次挑战无响应: ${e.message}`);
      break;
    }
    if (isFail(res)) {
      log('warn', `第 ${i} 次挑战未通过，停止爬塔 code=${res.code} ${res.error || ''}`, res.body);
      break;
    }
    win++;
    log('ok', `怪异塔第 ${i} 次挑战成功`);
    await sleep(o.delay);
  }
  log(win ? 'ok' : 'warn', `爬怪异塔结束：成功 ${win} 次`);
  return win;
}

/** 领取怪异塔钥匙：命令名未知时自动探测 */
export async function taskEvotowerKeys(agent, opt = {}, log = () => {}) {
  const o = { ...DEFAULT_OPT, ...opt };
  const saved = o.cmdKeys || (typeof localStorage !== 'undefined' && JSON.parse(localStorage.getItem('xyzw_batch_cmds') || '{}').keys);
  if (!saved) {
    log('warn', '尚未确认「领取钥匙」的命令名，请先到「协议探测」里探测一次并选用');
    return 0;
  }
  let got = 0;
  for (let i = 1; i <= (o.claimRounds || 5); i++) {
    const r = await agent.send(saved, o.keysParams || {}, 12000);
    if (isFail(r)) { log('warn', `领取钥匙第 ${i} 次失败 code=${r.code} ${r.error || ''}`, r.body); break; }
    got++;
    log('ok', `领取钥匙第 ${i} 次成功`, r.body);
    await sleep(o.delay);
  }
  return got;
}

/** 怪异塔合成：命令名未知时自动探测 */
export async function taskEvotowerMerge(agent, opt = {}, log = () => {}) {
  const o = { ...DEFAULT_OPT, ...opt };
  const saved = o.cmdMerge || (typeof localStorage !== 'undefined' && JSON.parse(localStorage.getItem('xyzw_batch_cmds') || '{}').merge);
  if (!saved) {
    log('warn', '尚未确认「合成」的命令名，请先到「协议探测」里探测一次并选用');
    return 0;
  }
  let n = 0;
  for (let i = 1; i <= (o.mergeRounds || 10); i++) {
    const r = await agent.send(saved, o.mergeParams || {}, 12000);
    if (isFail(r)) { log('info', `合成第 ${i} 次未执行 code=${r.code} ${r.error || ''}`, r.body); break; }
    n++;
    log('ok', `合成第 ${i} 次成功`, r.body);
    await sleep(o.delay);
  }
  log(n ? 'ok' : 'info', `合成结束：${n} 次`);
  return n;
}

/** 梦境购买 */
export async function taskNightmareBuy(agent, opt = {}, log = () => {}) {
  const o = { ...DEFAULT_OPT, ...opt };
  const saved = o.cmdNightmare || (typeof localStorage !== 'undefined' && JSON.parse(localStorage.getItem('xyzw_batch_cmds') || '{}').nightmare);
  if (!saved) {
    log('warn', '尚未确认「梦境购买」的命令名，请先到「协议探测」里探测一次并选用');
    return 0;
  }
  const goods = (o.nightmareGoods && o.nightmareGoods.length) ? o.nightmareGoods : [null];
  let n = 0;
  for (const g of goods) {
    for (let i = 0; i < (o.nightmareTimes || 1); i++) {
      const body = g === null ? {} : (o.nightmareBodyTemplate ? { ...o.nightmareBodyTemplate, goodsId: g } : { goodsId: g });
      const r = await agent.send(saved, body, 12000);
      if (isFail(r)) { log('warn', `梦境购买(${g ?? '默认'}) 失败 code=${r.code} ${r.error || ''}`, r.body); break; }
      n++;
      log('ok', `梦境购买(${g ?? '默认'}) 成功`, r.body);
      await sleep(o.delay);
    }
  }
  return n;
}

/** 竞技场：开始 → 取目标 → 战斗，最多 arenaTimes 场 */
export async function taskArena(agent, opt = {}, log = () => {}) {
  const o = { ...DEFAULT_OPT, ...opt };
  const hour = new Date().getHours();
  if (!o.arenaForce && (hour < 8 || hour > 22)) {
    log('warn', `当前 ${hour} 点，不在 8:00-22:00 竞技场开放时间（已开启强制模式可忽略）`);
    return 0;
  }
  try {
    const s = await agent.send('arena_startarea', {}, 12000);
    if (isFail(s)) log('warn', `arena_startarea code=${s.code} ${s.error || ''}`, s.body);
  } catch (e) { log('warn', 'arena_startarea 无响应: ' + e.message); }

  let fought = 0;
  for (let i = 1; i <= (o.arenaTimes || 3); i++) {
    let targetId = null, last = null;
    for (const refresh of [false, true]) {
      try {
        const r = await agent.send('arena_getareatarget', { refresh }, 12000);
        last = r;
        targetId = findTargetId(r.body);
        if (targetId) break;
      } catch (e) { log('warn', `取竞技场目标失败(${refresh}): ${e.message}`); }
    }
    if (!targetId) {
      log('warn', '未解析到竞技场目标，原始响应：' + JSON.stringify(last && last.body), last && last.body);
      break;
    }
    let res = null;
    const fightVariants = [{ targetId }, { targetId, refresh: false }, { targetId, type: 1 }];
    for (const body of fightVariants) {
      try {
        res = await agent.send('fight_startareaarena', body, 25000);
        if (!isFail(res)) break;
        if (!PARAM_HINT.test(String(res.error || ''))) break; // 真实失败，不再换参数
      } catch (e) {
        log('warn', `竞技场战斗无响应: ${e.message}`);
        res = null;
        break;
      }
    }
    if (!res) break;
    if (isFail(res)) { log('warn', `竞技场第 ${i} 场失败 code=${res.code} ${res.error || ''}`, res.body); break; }
    fought++;
    log('ok', `竞技场第 ${i}/${o.arenaTimes} 场胜利 targetId=${targetId}`);
    await sleep(o.delay);
  }
  log(fought ? 'ok' : 'warn', `竞技场结束：${fought} 场`);
  return fought;
}

/* ==========================================================================
 * 7. 命令探测（命令名未知时的差分探测）
 * ========================================================================== */

export const CANDIDATES = {
  keys: [
    'evotower_claimkey', 'evotower_getkey', 'evotower_keyclaim', 'evotower_claim',
    'evotower_receivekey', 'evotower_key', 'evotower_claimkeyreward', 'evotower_getkeyreward',
    'evotower_keyreward', 'evotower_claimreward', 'evotower_getreward', 'evotower_receive',
    'evotower_keylist', 'evotower_getkeylist',
  ],
  merge: [
    'evotower_merge', 'evotower_compose', 'evotower_combine', 'evotower_synthesis',
    'evotower_upgrade', 'evotower_levelup', 'evotower_evolve', 'evotower_make',
    'evotower_syn', 'evotower_compound', 'item_merge', 'item_compose', 'item_synthesis',
    'item_combine',
  ],
  nightmare: [
    'nightmare_buy', 'nightmare_shopbuy', 'nightmare_purchase', 'nightmare_exchange',
    'nightmare_buygoods', 'nightmare_shop_buy', 'nightmare_getshop', 'nightmare_shoplist',
    'nightmare_buyshop', 'nightmare_shoprefresh', 'nightmare_getinfo', 'nightmare_getroleinfo',
    'nightmare_shop', 'nightmare_refresh',
  ],
};

/**
 * 深度探测：按「前缀 × 动词」组合扩展候选命令（默认关闭，避免过多无效请求）
 * @param {'keys'|'merge'|'nightmare'} kind
 */
export function expandCandidates(kind) {
  const prefixMap = {
    keys: ['evotower', 'evoTower', 'evotower_key', 'tower'],
    merge: ['evotower', 'evoTower', 'evotower_item', 'tower'],
    nightmare: ['nightmare', 'nightmareShop', 'dream', 'nightmare_shop'],
  };
  const verbs = {
    keys: ['claimkey', 'getkey', 'claim', 'get', 'receive', 'buy', 'exchange', 'reward', 'keyreward', 'take'],
    merge: ['merge', 'compose', 'combine', 'synthesis', 'upgrade', 'levelup', 'evolve', 'make', 'syn', 'compound'],
    nightmare: ['buy', 'shopbuy', 'purchase', 'exchange', 'buygoods', 'getshop', 'shoplist', 'buyshop', 'refresh', 'getinfo'],
  };
  const out = new Set(CANDIDATES[kind] || []);
  for (const p of prefixMap[kind] || []) {
    for (const v of verbs[kind] || []) {
      out.add(`${p}_${v}`);
    }
  }
  return Array.from(out);
}


export function classifyProbe(res) {
  if (!res) return 'timeout';
  if (res.code === 0 && !res.error) return 'ok';
  const err = String(res.error || '').toLowerCase();
  if (/unknown|not\s*found|no\s*such|invalid\s*cmd|unsupported|不支持|不存在|未知|没有该/.test(err)) return 'missing';
  if (res.code === undefined && !res.error) return 'unknown';
  return 'exists'; // 命令存在，但参数/条件不满足
}

/** 逐个探测候选命令，返回 [{cmd, verdict, code, error, body}] */
export async function probeCommands(agent, candidates, log = () => {}, timeoutMs = 6000) {
  const out = [];
  for (const cmd of candidates) {
    try {
      const r = await agent.send(cmd, {}, timeoutMs);
      const verdict = classifyProbe(r);
      out.push({ cmd, verdict, code: r.code, error: r.error, body: r.body });
      log(verdict === 'ok' || verdict === 'exists' ? 'ok' : 'info',
        `${cmd} → ${verdict}  code=${r.code ?? '-'}  ${r.error || ''}`);
    } catch (e) {
      out.push({ cmd, verdict: 'timeout', code: '-', error: e.message });
      log('warn', `${cmd} → 超时/无响应`);
    }
    await sleep(250);
  }
  return out;
}

/* ==========================================================================
 * 8. 会话初始化
 * ========================================================================== */

export async function initSession(agent, { syncSeed = true, log = () => {} } = {}) {
  const r = await agent.send('role_getroleinfo', {
    clientVersion: CLIENT_VERSION,
    inviteUid: 0,
    platform: 'hortor',
    platformExt: 'mix',
    scene: '',
  }, 15000);
  const body = r.body || {};
  const role = body.role || body;
  const name = role.name || role.roleName || body.name || '';
  log('info', `角色信息: ${name || '(未解析)'}`, body);

  if (syncSeed) {
    const stat = role.statistics || body.statistics || {};
    const statTime = role.statisticsTime || body.statisticsTime || {};
    const pick = (obj, keys) => { for (const k of keys) { if (obj && obj[k] != null) return obj[k]; } return null; };
    const loginTime = pick(stat, ['last:login:time', 'lastLoginTime', 'last_login_time']) ||
                      pick(statTime, ['last:login:time', 'lastLoginTime', 'last_login_time']);
    if (loginTime) {
      try {
        await agent.send('system_custom', { key: 'randomSeed', value: randomSeedOf(loginTime) }, 6000);
        log('info', `已同步 randomSeed=${randomSeedOf(loginTime)}`);
      } catch (e) { log('warn', 'randomSeed 同步失败: ' + e.message); }
    }
  }
  return body;
}

export default {
  BON, Agent, encryptX, decryptAny, normalizeToken, buildWsUrl, randomSeedOf,
  taskEvotowerClimb, taskEvotowerKeys, taskEvotowerMerge, taskNightmareBuy, taskArena,
  evoTowerInfo, probeCommands, classifyProbe, initSession, CANDIDATES,
  findTargetId, isFail, sleep,
};
