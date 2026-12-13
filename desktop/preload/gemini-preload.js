/**
 * 零风控红线守护：
 * 对 gemini.google.com 保持 100% 纯净官方浏览态，绝不注入任何自动化桥接 API 或 DOM 脚本。
 * 方案流转统一通过用户手动点击网页原生「复制」后，切回编码台由剪贴板安全载入。
 */
const isGeminiOrigin =
  typeof window !== 'undefined' &&
  window.location &&
  window.location.protocol === 'https:' &&
  window.location.hostname === 'gemini.google.com';

if (isGeminiOrigin) {
  // 故意保持零 contextBridge 暴露与零 DOM 脚本注入
}
