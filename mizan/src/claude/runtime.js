// Thin, safe wrappers around the Claude artifact runtime (SPEC 14.1).
// Everything here is safe in Node and in plain browsers: nothing throws and nothing
// touches `window.claude` members other than `use`.

const DEFAULT_TIMEOUT_MS = 20000;

// Capability requests per window object (WeakMap so windows can be collected): name -> Promise<result>.
// Concurrent calls share one request. Only a success stays cached: a timeout, a refusal or an empty answer
// is forgotten, so the next call asks the host again (a slow first answer or a declined prompt can be retried).
const memo = new WeakMap();

function hostWindow(win) {
  if (win !== undefined && win !== null) return win;
  return typeof globalThis === 'undefined' ? null : globalThis;
}

const timeoutOf = (ms) => (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_TIMEOUT_MS);
const failure = (reason, code = null) => ({ ok: false, reason, code });

function codeOf(e) {
  try {
    return e && typeof e === 'object' && typeof e.code === 'string' && e.code ? e.code : null;
  } catch {
    return null;
  }
}

/** True only when the page runs inside Claude (window.claude.use is a function). */
export function isClaudeHost(win = globalThis) {
  try {
    return typeof win?.claude?.use === 'function';
  } catch {
    return false;
  }
}

/**
 * Asks the host for a capability namespace and says why it is missing when it is:
 * -> Promise<{ ok: true, value } | { ok: false, reason: 'absent' | 'rejected' | 'timeout', code: string | null }>.
 * 'absent': not inside Claude, or the host answered with nothing. 'rejected': the host refused (`code` is its error
 * code, e.g. 'not_granted'). 'timeout': no answer within `timeoutMs` (the caller can offer "جرّب تاني").
 * Concurrent calls share one request; only a success is remembered. Never throws.
 */
export function requestCapability(name, opts) {
  const { timeoutMs, win } = opts || {};
  const w = hostWindow(win);
  if (!w || typeof w !== 'object' || !isClaudeHost(w)) return Promise.resolve(failure('absent'));
  let byName = memo.get(w);
  if (!byName) { byName = new Map(); memo.set(w, byName); }
  const key = String(name);
  if (byName.has(key)) return byName.get(key);

  let resolveResult;
  const promise = new Promise((resolve) => { resolveResult = resolve; });
  byName.set(key, promise);
  let done = false;
  let timer = null;
  const finish = (result) => {
    if (done) return;
    done = true;
    if (timer !== null) clearTimeout(timer);
    if (!result.ok && byName.get(key) === promise) byName.delete(key);
    resolveResult(result);
  };
  timer = setTimeout(() => finish(failure('timeout', 'timeout')), timeoutOf(timeoutMs));
  try {
    Promise.resolve(w.claude.use(name)).then(
      (value) => finish(value === undefined || value === null ? failure('absent') : { ok: true, value }),
      (e) => finish(failure('rejected', codeOf(e))),
    );
  } catch (e) {
    finish(failure('rejected', codeOf(e)));
  }
  return promise;
}

/**
 * Resolves a capability namespace (db, user, sample, dictation, downloads, ...) or null on absence, rejection or
 * timeout. Successes are memoized per name per window object; failures are not (the next call retries). Never throws.
 * Use requestCapability() to learn why a capability is missing.
 */
export function useCapability(name, opts) {
  return requestCapability(name, opts).then((r) => (r.ok ? r.value : null));
}

const GENERIC_MESSAGE = 'حصلت مشكلة غير متوقعة مع Claude. جرّب تاني بعد شوية.';

const MESSAGES = {
  // db
  not_granted: 'ميزان محتاج إذن للوصول لبياناتك في Claude. وافق على الإذن وجرّب تاني.',
  rate_limited: 'الطلبات كترت شوية. استنى لحظات وجرّب تاني.',
  quota_exceeded: 'مساحة بيانات ميزان في Claude اتملت. امسح نسخ احتياطية قديمة أو بيانات مش محتاجها وجرّب تاني.',
  resource_exhausted: 'الخدمة مشغولة أو الحد المسموح خلص مؤقتًا. جرّب تاني بعد شوية.',
  revoked: 'الإذن اتسحب، فالبيانات بقت للقراءة بس. فعّل الإذن من إعدادات Claude عشان تقدر تحفظ.',
  unavailable: 'خدمة التخزين في Claude مش متاحة دلوقتي. جرّب تاني بعد شوية.',
  session_expired: 'الجلسة خلصت. افتح الصفحة تاني من Claude وسجّل دخولك.',
  refused: 'Claude رفض الطلب. راجع الإذن وجرّب تاني.',
  invalid_json: 'الرد اللي رجع من Claude مش بصيغة صحيحة. جرّب تاني.',
  invalid_argument: 'البيانات المطلوب حفظها مش صالحة أو حجمها كبير أوي.',
  permission_denied: 'مفيش صلاحية للوصول لده. راجع الإذن في Claude.',
  unauthenticated: 'لازم تسجّل دخولك في Claude الأول.',
  not_found: 'مش لاقي البيانات المطلوبة.',
  already_exists: 'البيانات دي موجودة بالفعل.',
  aborted: 'العملية اتقطعت بسبب تعديل متزامن. جرّب تاني.',
  deadline_exceeded: 'الطلب أخد وقت أطول من اللازم. جرّب تاني.',
  failed_precondition: 'الحالة الحالية للبيانات مش بتسمح بالعملية دي.',
  offline: 'مفيش اتصال بالإنترنت دلوقتي. خلّي الصفحة مفتوحة وجرّب تاني لما الاتصال يرجع.',
  network: 'مشكلة في الاتصال. اتأكد من الإنترنت وجرّب تاني.',
  timeout: 'الطلب أخد وقت أطول من اللازم. جرّب تاني.',
  // sample
  sampling_disabled: 'ميزة الذكاء الاصطناعي مقفولة في الحساب ده.',
  sample_failed: 'Claude مقدرش يرد دلوقتي. جرّب تاني.',
  cancelled: 'اتلغت العملية.',
  canceled: 'اتلغت العملية.',
  aborted_by_user: 'اتلغت العملية.',
  too_large: 'المحتوى كبير أوي. قلّل الكلام أو قسّمه وجرّب تاني.',
  context_length_exceeded: 'المحادثة بقت طويلة أوي. ابدأ محادثة جديدة.',
  // dictation
  dictation_unavailable: 'الإملاء الصوتي مش متاح على الجهاز ده.',
  mic_denied: 'مفيش إذن للميكروفون. فعّله من إعدادات المتصفح وجرّب تاني.',
  microphone_denied: 'مفيش إذن للميكروفون. فعّله من إعدادات المتصفح وجرّب تاني.',
  no_speech: 'مسمعتش حاجة. قرّب من الميكروفون وجرّب تاني.',
  audio_capture: 'الميكروفون مش شغال. اتأكد إنه متوصل وجرّب تاني.',
  language_not_supported: 'اللغة دي مش مدعومة في الإملاء الصوتي.',
  // downloads
  download_failed: 'التنزيل فشل. جرّب تاني.',
  // only shown inside Claude (saveFile uses the capability only there), so it never says "open the page from Claude"
  downloads_unavailable: 'التنزيل مش متاح في Claude دلوقتي. جرّب تاني بعد شوية.',
  download_not_granted: 'ميزان محتاج إذن عشان ينزّل الملف. وافق على الإذن وجرّب تاني.',
  invalid_filename: 'اسم الملف مش صالح.',
  invalid_data: 'بيانات الملف مش صالحة.',
};

const hasMessage = (key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(MESSAGES, key);

/** Arabic sentence for a Claude runtime error code (or an error-like object with `.code`). */
export function claudeErrorMessage(code) {
  let key = code;
  if (key && typeof key === 'object') key = codeOf(key);
  return hasMessage(key) ? MESSAGES[key] : GENERIC_MESSAGE;
}

/** Codes that have a dedicated Arabic message (exported for tests and callers). */
export const CLAUDE_ERROR_CODES = Object.keys(MESSAGES);

// Downloads speak about the file, not about "your data": a refused permission gets its own sentence.
function downloadMessage(code, fallback) {
  if (code === 'not_granted' || code === 'permission_denied' || code === 'refused') return MESSAGES.download_not_granted;
  return hasMessage(code) ? MESSAGES[code] : MESSAGES[fallback];
}

const DEFAULT_SAVE_TIMEOUT_MS = 120000; // long enough for a permission prompt the user is still reading
const TIMED_OUT = Symbol('timed out');

function settleWithin(promise, ms) {
  let timer = null;
  const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/**
 * Saves a file through the `downloads` capability. Only call it from an explicit user click.
 * opts: { win, timeoutMs (capability request), saveTimeoutMs (the save itself, default 2 min) }.
 * Returns { ok: true } or { ok: false, error } (Arabic). Never throws, whatever the arguments.
 */
export async function saveDownload(file, opts) {
  try {
    const { filename, data } = file || {};
    const { win, timeoutMs, saveTimeoutMs } = opts || {};
    const res = await requestCapability('downloads', { win, timeoutMs });
    if (!res.ok) {
      if (res.reason === 'absent') return { ok: false, error: MESSAGES.downloads_unavailable };
      return { ok: false, error: downloadMessage(res.code, res.reason === 'timeout' ? 'timeout' : 'download_failed') };
    }
    const downloads = res.value;
    if (!downloads || typeof downloads.save !== 'function') return { ok: false, error: MESSAGES.downloads_unavailable };
    const saving = Promise.resolve().then(() => downloads.save({ filename, data }));
    const limit = typeof saveTimeoutMs === 'number' && Number.isFinite(saveTimeoutMs) && saveTimeoutMs >= 0 ? saveTimeoutMs : DEFAULT_SAVE_TIMEOUT_MS;
    if ((await settleWithin(saving, limit)) === TIMED_OUT) return { ok: false, error: MESSAGES.timeout };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: downloadMessage(codeOf(e), 'download_failed') };
  }
}
