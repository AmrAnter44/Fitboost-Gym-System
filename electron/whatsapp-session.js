/**
 * WhatsAppSession - encapsulates a single Baileys connection
 * One instance per phone number (up to 4).
 *
 * DB operations go through Next.js API (Prisma) via HTTP – no direct DB access.
 */
const fs = require('fs');
const path = require('path');
const { toWhatsAppNumber } = require('./phoneFormat');

const { API_BASE } = require('./service-ports');

//  📞 Baileys 7: الواتساب بقى يبعت أحياناً «معرّف» (xxx@lid) بدل رقم التليفون (xxx@s.whatsapp.net).
//  بنرجّع رقم التليفون بس — ولو مفيش غير المعرّف بنرجّع null (عشان مانسجّلش المعرّف كأنه رقم).
function jidToPhone(jid) {
  if (!jid || typeof jid !== 'string') return null;
  if (!jid.endsWith('@s.whatsapp.net')) return null;
  return jid.split('@')[0].split(':')[0] || null;
}

//  ❗ رسالة الخطأ اللي بتوصل للواجهة — رد الواتساب (bad-request…) بيتسجل كامل في اللوج للتشخيص
function sendErrorText(err) {
  const msg = String(err?.message || err || 'Unknown error');
  const node = err?.data ? (() => { try { return JSON.stringify(err.data).slice(0, 500); } catch { return ''; } })() : '';
  console.error('[WhatsApp] send failed:', msg, node);
  return msg;
}

function internalHeaders() {
  const tok = process.env.INTERNAL_API_TOKEN;
  const headers = { 'Content-Type': 'application/json' };
  if (tok) headers['x-internal-token'] = tok;
  return headers;
}

class WhatsAppSession {
  constructor(sessionIndex, authBasePath, { broadcast, loadDeps }) {
    if (!Number.isInteger(sessionIndex) || sessionIndex < 0 || sessionIndex >= 10) {
      throw new Error('Invalid session index');
    }
    this.sessionIndex = sessionIndex;
    this.authPath = path.join(authBasePath, `session_${sessionIndex}`);
    this.sock = null;
    this.isReady = false;
    this.qrCode = null;
    this.isInitializing = false;
    this.reconnecting = false;   // بيعيد الاتصال دلوقتي (بعد 515 مثلاً) — عشان الواجهة تقول «جاري الاتصال» مش «غير متصل»
    this.generation = 0;
    this.reconnectCount = 0;
    this.MAX_RECONNECTS = 8;          // محاولات سريعة (backoff) — بعدها بنكمّل كل دقيقة، مش بنبطّل
    this.SLOW_RETRY_MS = 60000;
    this._retryTimer = null;          // المحاولة الجاية المتجدولة (بنلغيها لو حد عمل reset/stop)
    this.lastDisconnect = null;       // آخر فصل { at, code, reason, kind }
    this.disconnectHistory = [];      // آخر 10 فصلات — بتتحفظ على الديسك عشان تفضل بعد إعادة التشغيل
    this._cachedVersion = null;  // نكاش نسخة Baileys عشان الـ reconnect يبقى أسرع
    this.phoneNumber = null;
    this.broadcast = broadcast;
    this.loadDeps = loadDeps;

    // Baileys version fallback
    this.BAILEYS_VERSION_FALLBACK = [2, 3000, 1023123128];

    this._loadDisconnectHistory();
  }

  // ── HTTP helper to call Next.js internal API ────────────────────────────
  async _api(endpoint, data) {
    try {
      const res = await fetch(`${API_BASE}/api/whatsapp/internal/${endpoint}`, {
        method: 'POST',
        headers: internalHeaders(),
        body: JSON.stringify(data),
      });
      return await res.json();
    } catch (err) {
      console.error(`[WhatsApp:${this.sessionIndex}] API call ${endpoint} failed:`, err.message);
      return { success: false, error: err.message };
    }
  }

  _ensureAuthDir() {
    try { fs.mkdirSync(this.authPath, { recursive: true }); } catch {}
  }

  getStatus() {
    return {
      sessionIndex: this.sessionIndex,
      isReady: this.isReady,
      qrCode: this.qrCode,
      hasClient: this.sock !== null,
      phoneNumber: this.phoneNumber,
      //  جاري إعادة الاتصال (بعد 515 مثلاً) — الواجهة تعرضها كـ «جاري الاتصال» مش فصل
      reconnecting: this.reconnecting,
      //  🔍 سبب آخر فصل + آخر 10 فصلات (عشان نعرف الواتساب بيخرج ليه)
      lastDisconnect: this.lastDisconnect,
      disconnectHistory: this.disconnectHistory,
    };
  }

  // ── 🔍 سجل أسباب الفصل ────────────────────────────────────────────────────
  _historyFile() {
    return path.join(this.authPath, 'disconnect-history.json');
  }

  _loadDisconnectHistory() {
    try {
      const raw = JSON.parse(fs.readFileSync(this._historyFile(), 'utf8'));
      if (Array.isArray(raw)) {
        this.disconnectHistory = raw.slice(0, 10);
        this.lastDisconnect = this.disconnectHistory[0] || null;
      }
    } catch {}
  }

  _recordDisconnect(code, reason, kind) {
    const entry = { at: new Date().toISOString(), code: code ?? null, reason: String(reason || '').slice(0, 300), kind };
    this.lastDisconnect = entry;
    this.disconnectHistory = [entry, ...this.disconnectHistory].slice(0, 10);
    console.warn(`[WhatsApp:${this.sessionIndex}] disconnected — code=${entry.code} kind=${kind} reason=${entry.reason}`);
    try {
      this._ensureAuthDir();
      fs.writeFileSync(this._historyFile(), JSON.stringify(this.disconnectHistory, null, 2));
    } catch {}
  }

  // ── إعادة المحاولة: مابنبطّلش، ولو محاولة فشلت قبل ما الاتصال يتفتح بنجدول اللي بعدها ──
  _clearRetry() {
    if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }
  }

  _scheduleRetry(delay) {
    this._clearRetry();
    this._retryTimer = setTimeout(async () => {
      this._retryTimer = null;
      let result;
      try { result = await this.initialize(); } catch (err) { result = { success: false, error: err?.message }; }
      //  initialize() فشلت قبل ما تعمل socket (النت واقع مثلاً) → مفيش حدث close هييجي،
      //  فلازم نجدول المحاولة الجاية بنفسنا بدل ما الجلسة تفضل معلّقة على «جاري الاتصال»
      if (result && !result.success && result.error !== 'Already connected' && result.error !== 'Already initializing') {
        this.reconnectCount++;
        this._scheduleRetry(this._nextDelay());
      }
    }, delay);
  }

  _nextDelay() {
    // أول 8 محاولات: 1.5ث، 3ث، 6ث ... لحد 30ث — بعدها كل دقيقة لحد ما يرجع
    if (this.reconnectCount <= this.MAX_RECONNECTS) return Math.min(1500 * Math.pow(2, Math.max(0, this.reconnectCount - 1)), 30000);
    return this.SLOW_RETRY_MS;
  }

  async initialize() {
    if (this.isInitializing) {
      return { success: false, error: 'Already initializing' };
    }
    if (this.sock) {
      return { success: false, error: 'Already connected' };
    }

    this.isInitializing = true;
    this.generation++;
    const gen = this.generation;
    const idx = this.sessionIndex;


    try {
      this._ensureAuthDir();

      const { default: makeWASocket, useMultiFileAuthState, makeCacheableSignalKeyStore } = this.loadDeps();
      const pino = require('pino');
      const logger = pino({ level: 'silent' });

      const version = await this._resolveVersion();

      const { state, saveCreds } = await useMultiFileAuthState(this.authPath);

      this.sock = makeWASocket({
        version,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, logger)
        },
        printQRInTerminal: false,
        logger,
        browser: [`FitBoost-${idx}`, 'Chrome', '120'],
        markOnlineOnConnect: true,
        // بدون مزامنة التاريخ الكامل: كانت بتنزّل كل رسايل الواتساب القديمة مع كل اتصال
        // وتكتبها في قاعدة البيانات فتخنق السيستم كله. الرسايل الجديدة بتوصل عادي.
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        fireInitQueries: true,
        defaultQueryTimeoutMs: 60000,
        getMessage: async (key) => {
          // Fetch message from DB for retry/decrypt
          try {
            if (!key.id) return undefined;
            const res = await fetch(`${API_BASE}/api/whatsapp/internal/get-message`, {
              method: 'POST',
              headers: internalHeaders(),
              body: JSON.stringify({ whatsappMsgId: key.id }),
            });
            const data = await res.json();
            if (data.content) {
              const { proto } = this.loadDeps();
              return proto?.Message?.create?.({ conversation: data.content }) || { conversation: data.content };
            }
          } catch {}
          return undefined;
        },
      });

      this.sock.ev.on('creds.update', saveCreds);

      // Capture phone number from credentials
      if (state.creds?.me?.id) {
        this.phoneNumber = state.creds.me.id.split(':')[0] || state.creds.me.id.split('@')[0];
      }

      // Connection update handler
      this.sock.ev.on('connection.update', async (update) => {
        if (this.generation !== gen) return;

        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.qrCode = qr;
          this.isReady = false;
          this.broadcast('qr', { qrCode: qr, sessionIndex: idx });
        }

        if (connection === 'connecting') {
          this.broadcast('connecting', { percent: 30, message: 'Connecting...', sessionIndex: idx });
        }

        if (connection === 'open') {
          if (!this.isReady) this.broadcast('ready', { isReady: true, sessionIndex: idx });
          this.isReady = true;
          this.qrCode = null;
          this.reconnecting = false;
          this.reconnectCount = 0;
          this._clearRetry();

          // Extract phone number
          if (this.sock?.user?.id) {
            this.phoneNumber = this.sock.user.id.split(':')[0] || this.sock.user.id.split('@')[0];
          }

          // Update session in database via API
          this._api('update-session', { sessionIndex: idx, status: 'connected', phoneNumber: this.phoneNumber });

          // Start warmup tracking if not already done
          this._api('update-session', { sessionIndex: idx, startWarmup: true });
        }

        if (connection === 'close') {
          const code = lastDisconnect?.error?.output?.statusCode;
          const reason = lastDisconnect?.error?.message || 'unknown';
          this.isReady = false;
          this.qrCode = null;

          this.generation++;
          const old = this.sock;
          this.sock = null;
          try { old?.ws?.close(); } catch {}

          const { DisconnectReason } = this.loadDeps();

          if (code === DisconnectReason.loggedOut) {
            //  تسجيل خروج فعلي (الجهاز اتشال من الموبايل / واتساب شاله) → محتاج QR جديد
            this._recordDisconnect(code, reason, 'logged_out');
            this._clearRetry();
            this.reconnecting = false;
            this._deleteCreds();
            this.reconnectCount = 0;
            this._api('update-session', { sessionIndex: idx, status: 'disconnected' });
            this.broadcast('disconnected', { reason: 'Logged out', sessionIndex: idx });
          } else if (code === DisconnectReason.connectionReplaced) {
            //  نفس الجلسة اتفتحت في مكان تاني — لو رجعنا نتصل هنطرد التانية وهي تطردنا (لفّة مالهاش آخر)
            this._recordDisconnect(code, reason, 'replaced');
            this._clearRetry();
            this.reconnecting = false;
            this.reconnectCount = 0;
            this._api('update-session', { sessionIndex: idx, status: 'disconnected' });
            this.broadcast('disconnected', { reason: 'Connection replaced', sessionIndex: idx });
          } else if (code === DisconnectReason.restartRequired || code === 515) {
            //  ده طبيعي بعد أول مسح — إعادة اتصال سريعة، والواجهة تفضل «جاري الاتصال»
            this.reconnecting = true;
            this._api('update-session', { sessionIndex: idx, status: 'connecting' });
            this.broadcast('connecting', { percent: 60, message: 'Reconnecting...', sessionIndex: idx })
            this._scheduleRetry(800);
          } else {
            //  أي سبب تاني (نت، سيرفر واتساب، timeout...) → نفضل نحاول: سريع الأول وبعدين كل دقيقة
            this._recordDisconnect(code, reason, 'network');
            //  405 = الواتساب رافض رقم النسخة → نجيب رقم جديد قبل المحاولة الجاية بدل ما نلف بنفس الرقم المرفوض
            if (code === 405) this._cachedVersion = null;
            this.reconnecting = true;
            this.reconnectCount++;
            this._api('update-session', { sessionIndex: idx, status: 'connecting' });
            this.broadcast('connecting', { percent: 40, message: 'Reconnecting...', sessionIndex: idx })
            this._scheduleRetry(this._nextDelay());
          }
        }
      });

      // Message handler – process ALL messages (real-time + history sync)
      this.sock.ev.on('messages.upsert', async ({ messages: msgs, type }) => {
        if (this.generation !== gen) return;
        for (const msg of msgs) {
          try {
            await this._handleIncomingMessage(msg, type);
          } catch (err) {
            console.error(`[WhatsApp:${idx}] Error handling message:`, err.message);
          }
        }
      });

      // Chat list – creates conversation entries when Baileys receives the chat list on connect
      const _upsertChats = (chats) => {
        const batch = [];
        for (const chat of chats) {
          if (!chat.id || chat.id.endsWith('@g.us') || chat.id.endsWith('@broadcast')) continue;
          const phone = jidToPhone(chat.id) || jidToPhone(chat.pnJid) || jidToPhone(chat.phoneNumber);
          if (!phone) continue;
          const ts = chat.conversationTimestamp
            ? new Date((typeof chat.conversationTimestamp === 'number' ? chat.conversationTimestamp : Number(chat.conversationTimestamp)) * 1000).toISOString()
            : null;
          batch.push({ phone, name: chat.name || null, timestamp: ts, unreadCount: chat.unreadCount || 0 });
        }
        if (batch.length > 0) {
          this._api('upsert-chats', { sessionIndex: idx, chats: batch }).then(r => {
          });
        }
      };

      this.sock.ev.on('chats.upsert', (chats) => {
        if (this.generation !== gen) return;
        if (chats?.length) _upsertChats(chats);
      });

      this.sock.ev.on('chats.set', ({ chats: setCh }) => {
        if (this.generation !== gen) return;
        if (setCh?.length) _upsertChats(setCh);
      });

      this.sock.ev.on('messaging-history.set', ({ chats: histChats, messages: histMsgs, contacts: histContacts, isLatest }) => {
        if (this.generation !== gen) return;
        if (histChats?.length) _upsertChats(histChats);

        // Save history messages in bulk batches
        if (histMsgs?.length) {
          const currentGen = this.generation;
          const sessionIndex = this.sessionIndex;
          (async () => {
            const BATCH_SIZE = 50;
            let totalSaved = 0, totalSkipped = 0;

            for (let i = 0; i < histMsgs.length; i += BATCH_SIZE) {
              if (this.generation !== currentGen) break;
              const batch = histMsgs.slice(i, i + BATCH_SIZE);
              const prepared = [];

              for (const msg of batch) {
                try {
                  const parsed = this._parseMessage(msg);
                  if (parsed) prepared.push(parsed);
                } catch {}
              }

              if (prepared.length > 0) {
                const result = await this._api('save-messages-bulk', { messages: prepared });
                totalSaved += result.saved || 0;
                totalSkipped += result.skipped || 0;
              }
            }
          })();
        }

        // Update contact names from history
        if (histContacts?.length) {
          const batch = [];
          for (const c of histContacts) {
            if (!c.id || c.id.endsWith('@g.us')) continue;
            const phone = jidToPhone(c.id) || jidToPhone(c.phoneNumber);
            if (!phone) continue;
            const name = c.name || c.notify || null;
            if (name) batch.push({ phone, name });
          }
          if (batch.length > 0) {
            this._api('update-contact-names', { contacts: batch });
          }
        }
      });

      // Update contact names when they arrive
      this.sock.ev.on('contacts.upsert', (contacts) => {
        if (this.generation !== gen) return;
        const batch = [];
        for (const c of contacts) {
          if (!c.id || c.id.endsWith('@g.us')) continue;
          const phone = jidToPhone(c.id) || jidToPhone(c.phoneNumber);
          if (!phone) continue;
          const name = c.name || c.notify || null;
          if (name) batch.push({ phone, name });
        }
        if (batch.length > 0) {
          this._api('update-contact-names', { contacts: batch });
        }
      });

      return { success: true };

    } catch (err) {
      console.error(`[WhatsApp:${idx}] initialize() failed:`, err.message);
      this._recordDisconnect(null, `initialize failed: ${err.message}`, 'init_failed');
      this.sock = null;
      this.isReady = false;
      return { success: false, error: err.message };
    } finally {
      this.isInitializing = false;
    }
  }

  // ── رقم نسخة الواتساب ─────────────────────────────────────────────────────
  //  الواتساب بيرفض (405) أي رقم نسخة قديم. الأول من موقع الواتساب نفسه (السيرفر لازم يوصله أصلاً)،
  //  وبعدين GitHub. رقم احتياطي مابنكاشهوش — عشان المحاولة الجاية تجيب الرقم الصح.
  async _resolveVersion() {
    if (this._cachedVersion) return this._cachedVersion;
    const deps = this.loadDeps();
    const sources = [deps.fetchLatestWaWebVersion, deps.fetchLatestBaileysVersion].filter(f => typeof f === 'function');
    let fallback = null;
    for (const fetchVersion of sources) {
      try {
        const r = await fetchVersion({ timeout: 10000 });
        if (r?.isLatest && Array.isArray(r.version)) {
          this._cachedVersion = r.version;
          return r.version;
        }
        if (!fallback && Array.isArray(r?.version)) fallback = r.version;
      } catch {}
    }
    console.warn(`[WhatsApp:${this.sessionIndex}] couldn't fetch the current WhatsApp version — using a built-in one`);
    return fallback || deps.DEFAULT_CONNECTION_CONFIG?.version || this.BAILEYS_VERSION_FALLBACK;
  }

  _closeSocket() {
    this._clearRetry();
    this.reconnecting = false;
    this.generation++;
    const old = this.sock;
    this.sock = null;
    this.isReady = false;
    this.qrCode = null;
    try { old?.ws?.close(); } catch {}
  }

  _deleteCreds() {
    try {
      const f = path.join(this.authPath, 'creds.json');
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch {}
  }

  async reconnect() {
    this._closeSocket();
    this._deleteCreds();
    this.reconnectCount = 0;
    return this.initialize();
  }

  async resetSession() {
    this._closeSocket();
    try {
      if (fs.existsSync(this.authPath)) {
        fs.rmSync(this.authPath, { recursive: true, force: true });
        fs.mkdirSync(this.authPath, { recursive: true });
      }
      //  سجل أسباب الفصل بيفضل بعد إعادة التعيين (مفيد للتشخيص)
      if (this.disconnectHistory.length) fs.writeFileSync(this._historyFile(), JSON.stringify(this.disconnectHistory, null, 2));
    } catch {}
    this.reconnectCount = 0;
    this.phoneNumber = null;
    this._api('update-session', {
      sessionIndex: this.sessionIndex,
      status: 'disconnected',
      phoneNumber: null,
      warmupComplete: false,
      warmupStartedAt: null
    });
    return this.initialize();
  }

  _formatPhone(phone) {
    const p = toWhatsAppNumber(phone);
    if (p.length < 10 || p.length > 15) {
      throw new Error('Invalid phone number length');
    }
    return p;
  }

  async sendMessage(phone, message) {
    if (!this.isReady || !this.sock) return { success: false, error: 'WhatsApp not connected' };
    try {
      const jid = this._formatPhone(phone) + '@s.whatsapp.net';
      const result = await this.sock.sendMessage(jid, { text: message });
      return { success: true, messageId: result?.key?.id };
    } catch (err) {
      return { success: false, error: sendErrorText(err) };
    }
  }

  async sendImage(phone, imageBase64, caption = '') {
    if (!this.isReady || !this.sock) return { success: false, error: 'WhatsApp not connected' };

    const b64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    const jid = this._formatPhone(phone) + '@s.whatsapp.net';
    const imageBuffer = Buffer.from(b64, 'base64');

    const MAX_ATTEMPTS = 3;
    let lastError = '';

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const result = await this.sock.sendMessage(jid, {
          image: imageBuffer,
          mimetype: 'image/png',
          caption
        });
        return { success: true, messageId: result?.key?.id };
      } catch (err) {
        lastError = sendErrorText(err);
        if (attempt < MAX_ATTEMPTS) {
          await new Promise(r => setTimeout(r, 1500 * attempt));
        }
      }
    }

    return { success: false, error: lastError };
  }

  async sendAudio(phone, audioBase64, ptt = true) {
    if (!this.isReady || !this.sock) return { success: false, error: 'WhatsApp not connected' };
    try {
      const b64 = audioBase64.replace(/^data:audio\/[^;]+;base64,/, '');
      const jid = this._formatPhone(phone) + '@s.whatsapp.net';
      const result = await this.sock.sendMessage(jid, {
        audio: Buffer.from(b64, 'base64'),
        mimetype: 'audio/ogg; codecs=opus',
        ptt
      });
      return { success: true, messageId: result?.key?.id };
    } catch (err) {
      return { success: false, error: sendErrorText(err) };
    }
  }

  async checkNumber(phone) {
    if (!this.isReady || !this.sock) return { exists: false, error: 'WhatsApp not connected' };
    try {
      const jid = this._formatPhone(phone) + '@s.whatsapp.net';
      const [result] = await this.sock.onWhatsApp(jid);
      return { exists: !!result?.exists, jid: result?.jid };
    } catch (err) {
      return { exists: false, error: err.message };
    }
  }

  // Request on-demand history sync from WhatsApp servers
  async requestHistorySync() {
    if (!this.isReady || !this.sock) return { success: false, error: 'WhatsApp not connected' };
    try {
      // Get the oldest message we have per conversation to request history before it
      const res = await fetch(`${API_BASE}/api/whatsapp/internal/oldest-messages`, {
        method: 'POST',
        headers: internalHeaders(),
        body: JSON.stringify({ sessionIndex: this.sessionIndex }),
      });
      const data = await res.json();
      const oldestMessages = data.messages || [];

      if (oldestMessages.length === 0) {
        // No messages yet — just trigger a general sync
        return { success: true, requested: 0, message: 'History will sync automatically' };
      }

      let requested = 0;
      for (const oldest of oldestMessages) {
        try {
          const msgKey = {
            remoteJid: oldest.phone + '@s.whatsapp.net',
            id: oldest.whatsappMsgId,
            fromMe: oldest.direction === 'outgoing',
          };
          await this.sock.fetchMessageHistory(50, msgKey, oldest.timestamp);
          requested++;
        } catch (err) {
        }
      }

      return { success: true, requested };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  hasSavedSession() {
    const credsFile = path.join(this.authPath, 'creds.json');
    return fs.existsSync(credsFile);
  }

  stop() {
    this._closeSocket();
    this._api('update-session', { sessionIndex: this.sessionIndex, status: 'disconnected' });
  }

  //  📞 رقم التليفون من الـ jid — ولو جاي بمعرّف (lid) بنسأل جدول الربط بتاع المكتبة
  async _phoneFromJid(jid, altJid) {
    const direct = jidToPhone(jid) || jidToPhone(altJid);
    if (direct) return direct;
    if (jid && jid.endsWith('@lid')) {
      try {
        const pn = await this.sock?.signalRepository?.lidMapping?.getPNForLID?.(jid);
        return jidToPhone(pn);
      } catch {}
    }
    return null;
  }

  // Unwrap Baileys message wrappers (ephemeral, viewOnce, edited, etc.)
  _unwrapMessage(raw) {
    if (!raw) return null;
    const inner = raw.ephemeralMessage?.message
      || raw.viewOnceMessage?.message
      || raw.viewOnceMessageV2?.message
      || raw.editedMessage?.message?.protocolMessage?.editedMessage
      || raw.documentWithCaptionMessage?.message
      || raw;
    return inner;
  }

  // Parse a Baileys message into a flat object for saving (no HTTP call)
  _parseMessage(msg) {
    const remoteJid = msg.key?.remoteJid;
    if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid.endsWith('@broadcast')) return null;
    if (msg.message?.protocolMessage || msg.message?.reactionMessage || msg.message?.senderKeyDistributionMessage) return null;

    const phone = jidToPhone(remoteJid) || jidToPhone(msg.key.remoteJidAlt);
    if (!phone) return null;
    const direction = msg.key.fromMe ? 'outgoing' : 'incoming';
    const m = this._unwrapMessage(msg.message);
    if (!m) return null;

    const text = m.conversation
      || m.extendedTextMessage?.text
      || m.imageMessage?.caption
      || m.videoMessage?.caption
      || m.documentMessage?.caption
      || m.documentWithCaptionMessage?.message?.documentMessage?.caption
      || '';

    const messageType = m.imageMessage ? 'image'
      : m.videoMessage ? 'video'
      : m.audioMessage || m.pttMessage ? 'audio'
      : m.documentMessage || m.documentWithCaptionMessage ? 'document'
      : m.stickerMessage ? 'sticker'
      : m.contactMessage || m.contactsArrayMessage ? 'contact'
      : m.locationMessage || m.liveLocationMessage ? 'location'
      : 'text';

    if (!text && messageType === 'text') return null;

    const displayText = text || `[${messageType}]`;

    let timestamp = null;
    if (msg.messageTimestamp) {
      const ts = typeof msg.messageTimestamp === 'number'
        ? msg.messageTimestamp
        : Number(msg.messageTimestamp);
      if (ts > 0) timestamp = new Date(ts * 1000).toISOString();
    }

    return {
      sessionIndex: this.sessionIndex,
      phone,
      contactName: msg.pushName || null,
      text: displayText,
      messageType,
      whatsappMsgId: msg.key.id || null,
      direction,
      timestamp,
    };
  }

  async _handleIncomingMessage(msg, upsertType) {
    const remoteJid = msg.key.remoteJid;
    if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid.endsWith('@broadcast')) return;
    if (msg.message?.protocolMessage || msg.message?.reactionMessage || msg.message?.senderKeyDistributionMessage) return;

    const phone = await this._phoneFromJid(remoteJid, msg.key.remoteJidAlt);
    if (!phone) return;
    const direction = msg.key.fromMe ? 'outgoing' : 'incoming';
    const m = this._unwrapMessage(msg.message);
    if (!m) return;

    const text = m.conversation
      || m.extendedTextMessage?.text
      || m.imageMessage?.caption
      || m.videoMessage?.caption
      || m.documentMessage?.caption
      || m.documentWithCaptionMessage?.message?.documentMessage?.caption
      || '';

    const messageType = m.imageMessage ? 'image'
      : m.videoMessage ? 'video'
      : m.audioMessage || m.pttMessage ? 'audio'
      : m.documentMessage || m.documentWithCaptionMessage ? 'document'
      : m.stickerMessage ? 'sticker'
      : m.contactMessage || m.contactsArrayMessage ? 'contact'
      : m.locationMessage || m.liveLocationMessage ? 'location'
      : 'text';

    if (!text && messageType === 'text') return;

    const displayText = text || `[${messageType}]`;
    const contactName = msg.pushName || null;

    // Use original message timestamp for history messages
    let timestamp = null;
    if (msg.messageTimestamp) {
      const ts = typeof msg.messageTimestamp === 'number'
        ? msg.messageTimestamp
        : Number(msg.messageTimestamp);
      if (ts > 0) timestamp = new Date(ts * 1000).toISOString();
    }


    // Download audio media if available (only for real-time, not history – too heavy)
    let mediaUrl = null;
    if (messageType === 'audio' && upsertType === 'notify') {
      try {
        const { downloadMediaMessage } = this.loadDeps();
        const buffer = await downloadMediaMessage(msg, 'buffer', {});
        if (buffer) {
          mediaUrl = `data:audio/ogg;base64,${buffer.toString('base64')}`;
        }
      } catch (err) {
      }
    }

    // Save via Next.js API (handles deduplication via whatsappMsgId)
    const result = await this._api('save-incoming', {
      sessionIndex: this.sessionIndex,
      phone,
      contactName,
      text: displayText,
      messageType,
      whatsappMsgId: msg.key.id,
      mediaUrl,
      direction,
      timestamp,
    });

    // Only broadcast SSE for real-time messages, not history sync
    if (upsertType === 'notify' && result.conversationId) {
      this.broadcast(direction === 'incoming' ? 'incoming_message' : 'message_sent', {
        sessionIndex: this.sessionIndex,
        conversationId: result.conversationId,
        phone,
        contactName,
        text: displayText,
        messageType,
        messageId: result.messageId,
        direction,
      });
    }
  }
}

module.exports = WhatsAppSession;
