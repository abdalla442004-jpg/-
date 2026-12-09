// Shared helper for the §15 tests (SPEC 15.0). Not a test file (no .test.js suffix).
// New §15 code and copy never name an outside body as an authority unless SOURCES holds a source from it.
export const UNVERIFIED_TERMS = Object.freeze([
  /AAOIFI/i, /أيوف[يى]/, /هيئة المحاسبة والمراجعة/, /IIFA/, /\bOIC\b/, /مجمع الفقه/, /Dar al-Ifta/i, /دار الإفتاء/,
  /الأزهر/, /مجمع البحوث/, /كبار العلماء/, /\bSEC\b/, /investor\.gov/i, /FINRA/i, /Vanguard/i, /Bogleheads/i,
  /\bFRA\b/, /الرقابة المالية/, /\bCMA\b/, /هيئة السوق المالية/, /\bSAMA\b/, /\bCBE\b/, /البنك المركزي/, /وزارة المالية/,
  /EGX/i, /البورصة المصرية/, /Tadawul/i, /MSCI/, /S&P/, /Dow Jones/i, /FTSE/, /\bSah\b/i, /«صح»/,
  /صكوك\s*«?صح(?![ء-ي])/,
]);

/**
 * The UNVERIFIED_TERMS patterns found in text. A pattern is skipped only when it matches the `publisher` or `name`
 * of one of the given verified sources (pass SOURCES from src/core/sources.js).
 */
export const findUnverifiedTerms = (text, sources = []) => {
  const names = (Array.isArray(sources) ? sources : []).flatMap((s) => [s && s.publisher, s && s.name])
    .filter((n) => typeof n === 'string' && n !== '');
  return UNVERIFIED_TERMS.filter((re) => re.test(String(text ?? '')) && !names.some((n) => re.test(n)));
};

// "مضمون" (guaranteed) is allowed only right after "مش " or "غير ", or inside «…» (a quoted phrase to beware of).
export const hasUnnegatedGuarantee = (text) =>
  /(?<!(?:مش|غير) )مضمون/.test(String(text ?? '').replace(/«[^»]*»/g, ''));
