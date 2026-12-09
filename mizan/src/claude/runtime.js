// Thin, safe wrappers around the Claude artifact runtime (SPEC 14.1).
// Everything here is safe in Node and in plain browsers: nothing throws and nothing
// touches `window.claude` members other than `use`.

const DEFAULT_TIMEOUT_MS = 20000;

// Memoized capability promises, per window object (WeakMap so windows can be collected).
const memo = new WeakMap();

function hostWindow(win) {
  if (win !== undefined && win !== null) return win;
  return typeof globalThis === 'undefined' ? null : globalThis;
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
 * Resolves a capability namespace (db, user, sample, dictation, downloads, ...) or null on
 * absence, rejection or timeout. Memoized per name per window object. Never throws.
 */
export function useCapability(name, { timeoutMs = DEFAULT_TIMEOUT_MS, win } = {}) {
  const w = hostWindow(win);
  if (!w || typeof w !== 'object' || !isClaudeHost(w)) return Promise.resolve(null);
  let byName = memo.get(w);
  if (!byName) { byName = new Map(); memo.set(w, byName); }
  if (byName.has(name)) return byName.get(name);

  const promise = new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value === undefined ? null : value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      Promise.resolve(w.claude.use(name)).then(finish, () => finish(null));
    } catch {
      finish(null);
    }
  });
  byName.set(name, promise);
  return promise;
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
  offline: 'مفيش اتصال بالإنترنت. هتتحفظ بياناتك أول ما الاتصال يرجع.',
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
  downloads_unavailable: 'التنزيل مش متاح هنا. جرّب تفتح الصفحة من Claude.',
  invalid_filename: 'اسم الملف مش صالح.',
  invalid_data: 'بيانات الملف مش صالحة.',
};

/** Arabic sentence for a Claude runtime error code (or an error-like object with `.code`). */
export function claudeErrorMessage(code) {
  let key = code;
  if (key && typeof key === 'object') key = key.code;
  if (typeof key !== 'string') return GENERIC_MESSAGE;
  return Object.prototype.hasOwnProperty.call(MESSAGES, key) ? MESSAGES[key] : GENERIC_MESSAGE;
}

/** Codes that have a dedicated Arabic message (exported for tests and callers). */
export const CLAUDE_ERROR_CODES = Object.keys(MESSAGES);

/**
 * Saves a file through the `downloads` capability. Only call it from an explicit user click.
 * Returns { ok: true } or { ok: false, error } (Arabic). Never throws.
 */
export async function saveDownload({ filename, data } = {}, { win, timeoutMs } = {}) {
  try {
    const downloads = await useCapability('downloads', { win, timeoutMs });
    if (!downloads || typeof downloads.save !== 'function') {
      return { ok: false, error: claudeErrorMessage('downloads_unavailable') };
    }
    await downloads.save({ filename, data });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: claudeErrorMessage(e && e.code) };
  }
}
