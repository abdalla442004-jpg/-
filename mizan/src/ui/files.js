// File export: one entry point for every download in the app (backups, CSV, reports).
// Inside Claude the page runs in a sandboxed frame where <a download> does nothing, so the `downloads`
// capability is used; elsewhere a normal browser download. Never throws.
import { isClaudeHost, useCapability, claudeErrorMessage } from '../claude/runtime.js';
import { downloadText } from '../data/backup.js';

const MSG_NO_FILE = 'مقدرناش نجهّز الملف ده. جرّب تاني.';
const MSG_NO_DOWNLOAD = 'التنزيل مش متاح هنا. جرّب تفتح ميزان في نافذة المتصفح العادية.';

function blobDownload(filename, data, mime) {
  const doc = globalThis.document;
  if (!doc || typeof Blob === 'undefined' || !globalThis.URL?.createObjectURL) return false;
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = doc.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
}

/**
 * saveFile({ filename, data, mime }) -> Promise<{ ok: true } | { ok: false, error }> (error is Arabic).
 * `data` is a string (text/CSV/JSON) or a Blob/ArrayBuffer/typed array (outside Claude only).
 * Call it from an explicit user click (the Claude downloads capability requires one).
 * Options (tests): { claude: boolean, downloads: capability|null }.
 */
export async function saveFile({ filename, data, mime = 'application/json' } = {}, opts = {}) {
  try {
    if (!filename || typeof filename !== 'string' || data === undefined || data === null) return { ok: false, error: MSG_NO_FILE };
    const inClaude = opts.claude !== undefined ? opts.claude : isClaudeHost();
    if (inClaude) {
      const downloads = opts.downloads !== undefined ? opts.downloads : await useCapability('downloads');
      if (!downloads || typeof downloads.save !== 'function') return { ok: false, error: claudeErrorMessage('downloads_unavailable') };
      await downloads.save({ filename, data });
      return { ok: true };
    }
    const ok = typeof data === 'string' ? downloadText(filename, data, mime) : blobDownload(filename, data, mime);
    return ok ? { ok: true } : { ok: false, error: MSG_NO_DOWNLOAD };
  } catch (e) {
    return { ok: false, error: claudeErrorMessage(e && e.code) };
  }
}
