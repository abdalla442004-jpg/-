// File export: one entry point for every download in the app (backups, CSV, reports).
// Inside Claude the page runs in a sandboxed frame where <a download> does nothing, so the `downloads`
// capability is used through saveDownload (its own Arabic messages for a refused permission, a missing capability and a
// save that never answers); elsewhere a normal browser download. Never throws.
import { isClaudeHost, saveDownload, claudeErrorMessage } from '../claude/runtime.js';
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
 * Options: { claude: boolean, downloads: capability|null (tests), saveTimeoutMs, win }.
 */
export async function saveFile({ filename, data, mime = 'application/json' } = {}, opts = {}) {
  try {
    if (!filename || typeof filename !== 'string' || data === undefined || data === null) return { ok: false, error: MSG_NO_FILE };
    const inClaude = opts.claude !== undefined ? opts.claude : isClaudeHost();
    if (inClaude) {
      // A capability handed in directly (tests) is served by a stand-in host window, so it takes the same path.
      const win = opts.downloads !== undefined ? { claude: { use: async () => opts.downloads } } : opts.win;
      return await saveDownload({ filename, data }, { win, saveTimeoutMs: opts.saveTimeoutMs });
    }
    const ok = typeof data === 'string' ? downloadText(filename, data, mime) : blobDownload(filename, data, mime);
    return ok ? { ok: true } : { ok: false, error: MSG_NO_DOWNLOAD };
  } catch (e) {
    return { ok: false, error: claudeErrorMessage(e && e.code) };
  }
}
