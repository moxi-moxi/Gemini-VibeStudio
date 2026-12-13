const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SECRETS_FILE_PATH } = require('./paths');

function resolveDefaultSafeStorage() {
  try {
    if (process.versions && process.versions.electron) {
      const electron = require('electron');
      if (electron && electron.safeStorage) {
        return electron.safeStorage;
      }
    }
  } catch {
    // 非 Electron 测试环境忽略
  }
  return null;
}

function maskSecretValue(secret) {
  const s = String(secret || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

function buildFallbackKey() {
  const seed = `${os.hostname()}|${os.userInfo().username}|vibe-studio-2-local-secrets`;
  return crypto.createHash('sha256').update(seed, 'utf8').digest();
}

function aesEncrypt(plainText) {
  const iv = crypto.randomBytes(12);
  const key = buildFallbackKey();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

function aesDecrypt(payloadB64) {
  const buf = Buffer.from(payloadB64, 'base64');
  if (buf.length < 28) {
    throw new Error('密文结构受损');
  }
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const encrypted = buf.subarray(28);
  const key = buildFallbackKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

/**
 * 创建本机凭据加密存储，将 GEMINI_API_KEY 与兼容渠道密钥安全保存在 profile-electron/secrets.bin
 * 绝不写入 config/，绝不向渲染层返回明文密钥
 */
function createSecretStore({
  filePath = SECRETS_FILE_PATH,
  safeStorageProvider = resolveDefaultSafeStorage,
} = {}) {
  function canUseOsSafeStorage() {
    const ss = typeof safeStorageProvider === 'function' ? safeStorageProvider() : safeStorageProvider;
    try {
      return Boolean(ss && typeof ss.isEncryptionAvailable === 'function' && ss.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  function getSafeStorage() {
    return typeof safeStorageProvider === 'function' ? safeStorageProvider() : safeStorageProvider;
  }

  function readPayload() {
    try {
      if (!fs.existsSync(filePath)) return {};
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return {};

      if (parsed.scheme === 'electron-safe-storage' && parsed.cipher) {
        if (!canUseOsSafeStorage()) {
          return {};
        }
        const ss = getSafeStorage();
        const decrypted = ss.decryptString(Buffer.from(parsed.cipher, 'base64'));
        const obj = JSON.parse(decrypted);
        return obj && typeof obj === 'object' ? obj : {};
      }

      if (parsed.scheme === 'aes-256-gcm' && parsed.cipher) {
        const decrypted = aesDecrypt(parsed.cipher);
        const obj = JSON.parse(decrypted);
        return obj && typeof obj === 'object' ? obj : {};
      }
      return {};
    } catch {
      return {};
    }
  }

  function writePayload(dataObj) {
    const clean = dataObj && typeof dataObj === 'object' ? dataObj : {};
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const serialized = JSON.stringify(clean);

    if (canUseOsSafeStorage()) {
      const ss = getSafeStorage();
      const encryptedBuf = ss.encryptString(serialized);
      fs.writeFileSync(
        filePath,
        JSON.stringify(
          {
            version: 1,
            scheme: 'electron-safe-storage',
            cipher: encryptedBuf.toString('base64'),
            updatedAt: new Date().toISOString(),
          },
          null,
          2
        ),
        'utf8'
      );
      return 'electron-safe-storage';
    }

    fs.writeFileSync(
      filePath,
      JSON.stringify(
        {
          version: 1,
          scheme: 'aes-256-gcm',
          cipher: aesEncrypt(serialized),
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );
    return 'aes-256-gcm';
  }

  function normalizeProviderId(providerId) {
    return String(providerId || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 48);
  }

  function hasAnyStoredKeys(data) {
    if (!data || typeof data !== 'object') return false;
    if (typeof data.geminiApiKey === 'string' && data.geminiApiKey.trim()) return true;
    const map = data.compatKeys;
    if (map && typeof map === 'object') {
      return Object.values(map).some((v) => typeof v === 'string' && v.trim());
    }
    return false;
  }

  function getSecretStatus() {
    const data = readPayload();
    const apiKey = typeof data.geminiApiKey === 'string' ? data.geminiApiKey.trim() : '';
    const compatKeys = {};
    const rawCompat = data.compatKeys && typeof data.compatKeys === 'object' ? data.compatKeys : {};
    for (const [pid, rawVal] of Object.entries(rawCompat)) {
      const cleanPid = normalizeProviderId(pid);
      const val = typeof rawVal === 'string' ? rawVal.trim() : '';
      if (cleanPid && val) {
        compatKeys[cleanPid] = {
          hasKey: true,
          maskedKey: maskSecretValue(val),
        };
      }
    }
    return {
      hasGeminiApiKey: Boolean(apiKey),
      maskedKey: maskSecretValue(apiKey),
      compatKeys,
      hasAnyCompatKey: Object.keys(compatKeys).length > 0,
      encryptionAvailable: canUseOsSafeStorage(),
      scheme: canUseOsSafeStorage() ? 'electron-safe-storage' : 'aes-256-gcm',
      filePath,
    };
  }

  function setGeminiApiKey(rawKey) {
    const trimmed = String(rawKey || '').trim();
    if (!trimmed) {
      return clearGeminiApiKey();
    }
    const existing = readPayload();
    existing.geminiApiKey = trimmed;
    writePayload(existing);
    return { ok: true, status: getSecretStatus() };
  }

  function clearGeminiApiKey() {
    const existing = readPayload();
    delete existing.geminiApiKey;
    if (!hasAnyStoredKeys(existing)) {
      try {
        if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
      } catch {
        writePayload({});
      }
    } else {
      writePayload(existing);
    }
    return { ok: true, status: getSecretStatus() };
  }

  function getGeminiApiKeyInternal() {
    const data = readPayload();
    return typeof data.geminiApiKey === 'string' ? data.geminiApiKey.trim() : '';
  }

  function setCompatApiKey(providerId, rawKey) {
    const pid = normalizeProviderId(providerId);
    if (!pid) return { ok: false, error: '渠道 ID 无效', status: getSecretStatus() };
    const trimmed = String(rawKey || '').trim();
    if (!trimmed) {
      return clearCompatApiKey(pid);
    }
    const existing = readPayload();
    const nextCompat =
      existing.compatKeys && typeof existing.compatKeys === 'object' && !Array.isArray(existing.compatKeys)
        ? { ...existing.compatKeys }
        : {};
    nextCompat[pid] = trimmed;
    existing.compatKeys = nextCompat;
    writePayload(existing);
    return { ok: true, status: getSecretStatus() };
  }

  function clearCompatApiKey(providerId) {
    const pid = normalizeProviderId(providerId);
    if (!pid) return { ok: false, error: '渠道 ID 无效', status: getSecretStatus() };
    const existing = readPayload();
    if (existing.compatKeys && typeof existing.compatKeys === 'object') {
      delete existing.compatKeys[pid];
      if (Object.keys(existing.compatKeys).length === 0) {
        delete existing.compatKeys;
      }
    }
    if (!hasAnyStoredKeys(existing)) {
      try {
        if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
      } catch {
        writePayload({});
      }
    } else {
      writePayload(existing);
    }
    return { ok: true, status: getSecretStatus() };
  }

  function getCompatApiKeyInternal(providerId) {
    const pid = normalizeProviderId(providerId);
    if (!pid) return '';
    const data = readPayload();
    const raw = data.compatKeys && typeof data.compatKeys === 'object' ? data.compatKeys[pid] : '';
    return typeof raw === 'string' ? raw.trim() : '';
  }

  return {
    getSecretStatus,
    setGeminiApiKey,
    clearGeminiApiKey,
    getGeminiApiKeyInternal,
    setCompatApiKey,
    clearCompatApiKey,
    getCompatApiKeyInternal,
  };
}

module.exports = {
  createSecretStore,
  maskSecretValue,
};
