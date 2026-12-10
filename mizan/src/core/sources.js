// Sources registry (SPEC 15.1). Every piece of advice that names an outside body cites a source from here.
// Admission rule: a source enters SOURCES only together with at least one claim whose `quote` was copied from the
// page as opened on `checkedAt` — never from memory, a search snippet, a guessed URL, number or year.
// Ids match /^[a-z0-9]+(?:[:-][a-z0-9]+)*$/ and stay stable once published. Entries are frozen.
import { isValidISO } from './dates.js';

export const SOURCE_KINDS = Object.freeze({
  sharia: Object.freeze({ label: 'جهة شرعية' }),
  regulator: Object.freeze({ label: 'جهة رقابية' }),
  research: Object.freeze({ label: 'أبحاث ودراسات' }),
  provider: Object.freeze({ label: 'مقدّم خدمة' }),
});

// Source: { id, name (Arabic), publisher, title, number: string|null, year: number|null, url (https://…),
//           kind (SOURCE_KINDS key), lang: 'ar'|'en', checkedAt (ISO date) }
export const SOURCES = Object.freeze([
  Object.freeze({
    id: 'finra-asset-allocation', kind: 'regulator', lang: 'en', publisher: 'FINRA',
    name: 'FINRA الأمريكية: توزيع الأصول والتنويع',
    title: 'Asset Allocation and Diversification',
    number: null, year: null, checkedAt: '2026-12-09',
    url: 'https://www.finra.org/investors/investing/investing-basics/asset-allocation-diversification',
  }),
  Object.freeze({
    id: 'finra-risk-tolerance', kind: 'regulator', lang: 'en', publisher: 'FINRA',
    name: 'FINRA الأمريكية: اعرف قدرتك على تحمّل المخاطرة',
    title: 'Know Your Risk Tolerance',
    number: null, year: 2024, checkedAt: '2026-12-09',
    url: 'https://www.finra.org/investors/insights/know-your-risk-tolerance',
  }),
  Object.freeze({
    id: 'finra-concentration-risk', kind: 'regulator', lang: 'en', publisher: 'FINRA',
    name: 'FINRA الأمريكية: مخاطر التركّز',
    title: 'Concentrate on Concentration Risk',
    number: null, year: 2022, checkedAt: '2026-12-09',
    url: 'https://www.finra.org/investors/insights/concentration-risk',
  }),
  Object.freeze({
    id: 'finra-company-stock', kind: 'regulator', lang: 'en', publisher: 'FINRA',
    name: 'FINRA الأمريكية: الاستثمار في سهم الشركة اللي بتشتغل فيها',
    title: 'Love Your Company Stock? Here’s What to Know.',
    number: null, year: 2023, checkedAt: '2026-12-09',
    url: 'https://www.finra.org/investors/insights/love-your-company-stock-what-to-know',
  }),
  Object.freeze({
    id: 'finra-financial-hardship', kind: 'regulator', lang: 'en', publisher: 'FINRA',
    name: 'FINRA الأمريكية: الاستعداد للأزمات المالية وصندوق الطوارئ',
    title: 'How to Prepare for and Survive Financial Hardship',
    number: null, year: 2024, checkedAt: '2026-12-09',
    url: 'https://www.finra.org/investors/insights/prepare-survive-financial-hardship',
  }),
  Object.freeze({
    id: 'finra-financial-foundations', kind: 'regulator', lang: 'en', publisher: 'FINRA',
    name: 'FINRA الأمريكية: أساسيات مالية والتعامل مع الديون',
    title: 'Financial Foundations',
    number: null, year: null, checkedAt: '2026-12-09',
    url: 'https://www.finra.org/investors/investing/investing-basics/financial-foundations',
  }),
  Object.freeze({
    id: 'finra-fees', kind: 'regulator', lang: 'en', publisher: 'FINRA',
    name: 'FINRA الأمريكية: الرسوم والعمولات',
    title: 'Fees and Commissions',
    number: null, year: null, checkedAt: '2026-12-09',
    url: 'https://www.finra.org/investors/investing/investing-basics/fees-commissions',
  }),
  Object.freeze({
    id: 'finra-dollar-cost-averaging', kind: 'regulator', lang: 'en', publisher: 'FINRA',
    name: 'FINRA الأمريكية: الاستثمار بمبلغ ثابت على فترات منتظمة',
    title: 'The Benefits and Limitations of Dollar-Cost Averaging',
    number: null, year: 2026, checkedAt: '2026-12-09',
    url: 'https://www.finra.org/investors/insights/dollar-cost-averaging',
  }),
  Object.freeze({
    id: 'finra-turbulent-markets', kind: 'regulator', lang: 'en', publisher: 'FINRA',
    name: 'FINRA الأمريكية: نصايح للمستثمر وقت تقلب الأسواق',
    title: 'Investor Tips for Turbulent Markets',
    number: null, year: 2024, checkedAt: '2026-12-09',
    url: 'https://www.finra.org/investors/insights/tips-turbulent-market',
  }),
  Object.freeze({
    id: 'finra-red-flags', kind: 'regulator', lang: 'en', publisher: 'FINRA',
    name: 'FINRA الأمريكية: علامات النصب الاستثماري',
    title: 'Watch for Red Flags',
    number: null, year: null, checkedAt: '2026-12-09',
    url: 'https://www.finra.org/investors/protect-your-money/watch-red-flags',
  }),
  Object.freeze({
    id: 'vanguard-rebalancing-edge', kind: 'research', lang: 'en', publisher: 'Vanguard',
    name: 'أبحاث Vanguard: إعادة التوازن بالحد مقابل التقويم',
    title: 'The rebalancing edge: Optimizing target-date fund rebalancing through threshold-based strategies',
    number: null, year: 2024, checkedAt: '2026-12-09',
    url: 'https://corporate.vanguard.com/content/dam/corp/research/pdf/the_rebalancing_edge_optimizing_target_date_fund_rebalancing_through_threshold_based_strategies.pdf',
  }),
  Object.freeze({
    id: 'vanguard-principles', kind: 'provider', lang: 'en', publisher: 'Vanguard',
    name: 'Vanguard: مبادئ الاستثمار الناجح',
    title: 'Vanguard\'s Principles for Investing Success',
    number: null, year: null, checkedAt: '2026-12-09',
    url: 'https://corporate.vanguard.com/content/corporatesite/us/en/corp/about-our-funds/how-we-invest/principles-for-investing-success.html',
  }),
  Object.freeze({
    id: 'vanguard-cost-averaging', kind: 'research', lang: 'en', publisher: 'Vanguard',
    name: 'أبحاث Vanguard: تستثمر المبلغ مرة واحدة ولا على دفعات؟',
    title: 'Cost averaging: Invest now or temporarily hold your cash?',
    number: null, year: 2023, checkedAt: '2026-12-09',
    url: 'https://corporate.vanguard.com/content/dam/corp/research/pdf/cost_averaging_invest_now_or_temporarily_hold_your_cash.pdf',
  }),
  Object.freeze({
    id: 'mof-sah-launch', kind: 'provider', lang: 'en', publisher: 'وزارة المالية السعودية',
    name: 'وزارة المالية السعودية: إطلاق صكوك «صح» الادخارية للأفراد',
    title: 'Saudi Ministry of Finance and National Debt Management Center (NDMC) Launch First Individual Savings Product',
    number: null, year: 2024, checkedAt: '2026-12-09',
    url: 'https://www.mof.gov.sa/en/w/saudi-ministry-of-finance-and-national-debt-management-center-ndmc-launch-first-individual-savings-product',
  }),
  Object.freeze({
    id: 'mof-sah-ijara', kind: 'provider', lang: 'en', publisher: 'وزارة المالية السعودية',
    name: 'وزارة المالية السعودية: صكوك «صح» بصيغة الإجارة',
    title: 'Saudi Ministry of Finance and The National Debt Management Center (NDMC) Announce Development of “Sah” Savings Sukuk Program through Ijara Sukuk Issuance',
    number: null, year: 2025, checkedAt: '2026-12-09',
    url: 'https://www.mof.gov.sa/en/w/saudi-ministry-of-finance-and-the-national-debt-management-center-ndmc-announce-development-of-sah-savings-sukuk-program-through-ijara-sukuk-issuance',
  }),
  Object.freeze({
    id: 'cma-authorised-persons', kind: 'regulator', lang: 'en', publisher: 'هيئة السوق المالية',
    name: 'هيئة السوق المالية السعودية: التعامل مع المرخّص لهم بس',
    title: 'The Capital Market Authority encourages investors in securities to deal only with Authorised Persons',
    number: null, year: 2011, checkedAt: '2026-12-09',
    url: 'https://cma.gov.sa/en/MediaCenter/PR/Pages/warningtoinvestors.aspx',
  }),
  Object.freeze({
    id: 'cma-unauthorised-persons', kind: 'regulator', lang: 'en', publisher: 'هيئة السوق المالية',
    name: 'هيئة السوق المالية السعودية: تجنّب التعامل مع غير المرخّص لهم',
    title: 'CMA: Avoid Dealing with Unauthorised Persons to Do Securities Business',
    number: null, year: 2015, checkedAt: '2026-12-09',
    url: 'https://cma.gov.sa/en/MediaCenter/PR/Pages/Avoid-Dealing-with-Unauthorized-Persons.aspx',
  }),
  Object.freeze({
    id: 'fra-warning-2026', kind: 'regulator', lang: 'en', publisher: 'الهيئة العامة للرقابة المالية',
    name: 'الهيئة العامة للرقابة المالية في مصر: تحذير من المنصات غير المرخّصة',
    title: 'FRA Warns Citizens: Avoid Unlicensed Platforms and Entities Promising Unrealistic Returns',
    number: null, year: 2026, checkedAt: '2026-12-09',
    url: 'https://fra.gov.eg/en/?p=22703125',
  }),
  Object.freeze({
    id: 'fra-warning-2025', kind: 'regulator', lang: 'en', publisher: 'الهيئة العامة للرقابة المالية',
    name: 'الهيئة العامة للرقابة المالية في مصر: القائمة السلبية ورابط التحقق من الترخيص',
    title: 'FRA Reiterates Warning Against Unlicensed Financial Entities',
    number: null, year: 2025, checkedAt: '2026-12-09',
    url: 'https://fra.gov.eg/en/?p=16517259',
  }),
  Object.freeze({
    id: 'ifta-fatwa-820', kind: 'sharia', lang: 'ar', publisher: 'دار الإفتاء المصرية',
    name: 'دار الإفتاء المصرية: حكم بيع الذهب المصوغ بالتقسيط',
    title: 'حكم بيع الذهب المصوغ بالتقسيط',
    number: '820', year: 2007, checkedAt: '2026-12-09',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/12007/%D8%AD%D9%83%D9%85-%D8%A8%D9%8A%D8%B9-%D8%A7%D9%84%D8%B0%D9%87%D8%A8-%D8%A7%D9%84%D9%85%D8%B5%D9%88%D8%BA-%D8%A8%D8%A7%D9%84%D8%AA%D9%82%D8%B3%D9%8A%D8%B7',
  }),
  Object.freeze({
    id: 'ifta-fatwa-3397', kind: 'sharia', lang: 'ar', publisher: 'دار الإفتاء المصرية',
    name: 'دار الإفتاء المصرية: البيع والشراء في البورصة',
    title: 'حكم المعاملات المالية بالبيع والشراء في البورصة',
    number: '3397', year: 2008, checkedAt: '2026-12-09',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/12872/%d8%ad%d9%83%d9%85-%d8%a7%d9%84%d9%85%d8%b9%d8%a7%d9%85%d9%84%d8%a7%d8%aa-%d8%a7%d9%84%d9%85%d8%a7%d9%84%d9%8a%d8%a9-%d8%a8%d8%a7%d9%84%d8%a8%d9%8a%d8%b9-%d9%88%d8%a7%d9%84%d8%b4%d8%b1%d8%a7%d8%a1-%d9%81%d9%8a-%d8%a7%d9%84%d8%a8%d9%88%d8%b1%d8%b5%d8%a9',
  }),
  Object.freeze({
    id: 'ifta-fatwa-4001', kind: 'sharia', lang: 'ar', publisher: 'دار الإفتاء المصرية',
    name: 'دار الإفتاء المصرية: شراء وبيع الذهب بالتقسيط',
    title: 'حكم شراء وبيع الذهب بالتقسيط',
    number: '4001', year: 2017, checkedAt: '2026-12-09',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/13702/%d8%ad%d9%83%d9%85-%d8%b4%d8%b1%d8%a7%d8%a1-%d9%88%d8%a8%d9%8a%d8%b9-%d8%a7%d9%84%d8%b0%d9%87%d8%a8-%d8%a8%d8%a7%d9%84%d8%aa%d9%82%d8%b3%d9%8a%d8%b7',
  }),
  Object.freeze({
    id: 'ifta-fatwa-5018', kind: 'sharia', lang: 'ar', publisher: 'دار الإفتاء المصرية',
    name: 'دار الإفتاء المصرية: شراء الذهب والفضة عن طريق الإنترنت',
    title: 'حكم شراء الذهب والفضة عن طريق الإنترنت',
    number: '5018', year: 2020, checkedAt: '2026-12-09',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/15509/%d8%ad%d9%83%d9%85-%d8%b4%d8%b1%d8%a7%d8%a1-%d8%a7%d9%84%d8%b0%d9%87%d8%a8-%d9%88%d8%a7%d9%84%d9%81%d8%b6%d8%a9-%d8%b9%d9%86-%d8%b7%d8%b1%d9%8a%d9%82-%d8%a7%d9%84%d8%a5%d9%86%d8%aa%d8%b1%d9%86%d8%aa',
  }),
  Object.freeze({
    id: 'ifta-fatwa-5075', kind: 'sharia', lang: 'ar', publisher: 'دار الإفتاء المصرية',
    name: 'دار الإفتاء المصرية: شراء الأوراق المالية بالهامش',
    title: 'حكم شراء الأوراق المالية بالهامش',
    number: '5075', year: 2019, checkedAt: '2026-12-09',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/15657/%d8%ad%d9%83%d9%85-%d8%b4%d8%b1%d8%a7%d8%a1-%d8%a7%d9%84%d8%a3%d9%88%d8%b1%d8%a7%d9%82-%d8%a7%d9%84%d9%85%d8%a7%d9%84%d9%8a%d8%a9-%d8%a8%d8%a7%d9%84%d9%87%d8%a7%d9%85%d8%b4',
  }),
  Object.freeze({
    id: 'ifta-fatwa-8767', kind: 'sharia', lang: 'ar', publisher: 'دار الإفتاء المصرية',
    name: 'دار الإفتاء المصرية: حساب الزكاة على المال المستثمر في الأسهم',
    title: 'كيفية حساب الزكاة على المال المستثمر في الأسهم',
    number: '8767', year: 2025, checkedAt: '2026-12-09',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/22181/%d9%83%d9%8a%d9%81%d9%8a%d8%a9-%d8%ad%d8%b3%d8%a7%d8%a8-%d8%a7%d9%84%d8%b2%d9%83%d8%a7%d8%a9-%d8%b9%d9%84%d9%89-%d8%a7%d9%84%d9%85%d8%a7%d9%84-%d8%a7%d9%84%d9%85%d8%b3%d8%aa%d8%ab%d9%85%d8%b1-%d9%81%d9%8a-%d8%a7%d9%84%d8%a3%d8%b3%d9%87%d9%85',
  }),
  Object.freeze({
    id: 'ifta-fatwa-8848', kind: 'sharia', lang: 'ar', publisher: 'دار الإفتاء المصرية',
    name: 'دار الإفتاء المصرية: زكاة الذهب الذي تتخذه المرأة للزينة',
    title: 'حكم زكاة الذهب الذي تتخذه المرأة للزينة',
    number: '8848', year: 2025, checkedAt: '2026-12-10',
    url: 'https://www.dar-alifta.org/ar/Fatwa/Details/22484/%D8%AD%D9%83%D9%85-%D8%B2%D9%83%D8%A7%D8%A9-%D8%A7%D9%84%D8%B0%D9%87%D8%A8-%D8%A7%D9%84%D8%B0%D9%8A-%D8%AA%D8%AA%D8%AE%D8%B0%D9%87-%D8%A7%D9%84%D9%85%D8%B1%D8%A3%D8%A9-%D9%84%D9%84%D8%B2%D9%8A%D9%86%D8%A9',
  }),
  Object.freeze({
    id: 'ifta-fatwa-6851', kind: 'sharia', lang: 'ar', publisher: 'دار الإفتاء المصرية',
    name: 'دار الإفتاء المصرية: وقت إخراج زكاة عروض التجارة لمن ينتظر زيادة الربح عند البيع',
    title: 'وقت إخراج زكاة عروض التجارة لمن ينتظر زيادة الربح عند البيع',
    number: '6851', year: 2021, checkedAt: '2026-12-10',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/17585/%D9%88%D9%82%D8%AA-%D8%A5%D8%AE%D8%B1%D8%A7%D8%AC-%D8%B2%D9%83%D8%A7%D8%A9-%D8%B9%D8%B1%D9%88%D8%B6-%D8%A7%D9%84%D8%AA%D8%AC%D8%A7%D8%B1%D8%A9-%D9%84%D9%85%D9%86-%D9%8A%D9%86%D8%AA%D8%B8%D8%B1-%D8%B2%D9%8A%D8%A7%D8%AF%D8%A9-%D8%A7%D9%84%D8%B1%D8%A8%D8%AD-%D8%B9%D9%86%D8%AF-%D8%A7%D9%84%D8%A8%D9%8A%D8%B9',
  }),
  Object.freeze({
    id: 'ifta-fatwa-8087', kind: 'sharia', lang: 'ar', publisher: 'دار الإفتاء المصرية',
    name: 'دار الإفتاء المصرية: مقدار النصاب في زكاة عروض التجارة',
    title: 'مقدار النصاب في زكاة عروض التجارة',
    number: '8087', year: 2023, checkedAt: '2026-12-10',
    url: 'https://www.dar-alifta.org/ar/fatwa/details/19768/%D9%85%D9%82%D8%AF%D8%A7%D8%B1-%D8%A7%D9%84%D9%86%D8%B5%D8%A7%D8%A8-%D9%81%D9%8A-%D8%B2%D9%83%D8%A7%D8%A9-%D8%B9%D8%B1%D9%88%D8%B6-%D8%A7%D9%84%D8%AA%D8%AC%D8%A7%D8%B1%D8%A9',
  }),
  Object.freeze({
    id: 'aaoifi-ss21', kind: 'sharia', lang: 'en', publisher: 'AAOIFI',
    name: 'أيوفي (هيئة المحاسبة والمراجعة للمؤسسات المالية الإسلامية): المعيار الشرعي للأوراق المالية (الأسهم والسندات)',
    title: 'Shari’ah Standard No. (21): Financial Paper (Shares and Bonds)',
    number: '21', year: 2004, checkedAt: '2026-12-09',
    url: 'https://aaoifi.com/wp-content/uploads/2020/08/SS-21-Financial-Paper-Shares-and-Bonds.pdf',
  }),
  Object.freeze({
    id: 'aaoifi-ss17', kind: 'sharia', lang: 'en', publisher: 'AAOIFI',
    name: 'أيوفي: المعيار الشرعي لصكوك الاستثمار',
    title: 'Shari’ah Standard No. (17): Investment Sukuk',
    number: '17', year: 2003, checkedAt: '2026-12-09',
    url: 'https://aaoifi.com/wp-content/uploads/2020/08/SS-17-Investment-Sukuk.pdf',
  }),
  Object.freeze({
    id: 'aaoifi-ss35', kind: 'sharia', lang: 'en', publisher: 'AAOIFI',
    name: 'أيوفي: المعيار الشرعي للزكاة',
    title: 'Shari’ah Standard No. (35): Zakah',
    number: '35', year: 2008, checkedAt: '2026-12-09',
    url: 'https://aaoifi.com/wp-content/uploads/2020/08/SS-35-Zakah.pdf',
  }),
  Object.freeze({
    id: 'iifa-63', kind: 'sharia', lang: 'ar', publisher: 'مجمع الفقه الإسلامي الدولي',
    name: 'مجمع الفقه الإسلامي الدولي: قرار الأسواق المالية',
    title: 'قرار رقم 63 (7/1) بشأن الأسواق المالية',
    number: '63 (7/1)', year: 1992, checkedAt: '2026-12-09',
    url: 'https://iifa-aifi.org/ar/1845.html',
  }),
  Object.freeze({
    id: 'iifa-28', kind: 'sharia', lang: 'ar', publisher: 'مجمع الفقه الإسلامي الدولي',
    name: 'مجمع الفقه الإسلامي الدولي: قرار زكاة الأسهم في الشركات',
    title: 'قرار رقم 28 (4/3) بشأن زكاة الأسهم في الشركات',
    number: '28 (4/3)', year: 1988, checkedAt: '2026-12-09',
    url: 'https://iifa-aifi.org/ar/1707.html',
  }),
  Object.freeze({
    id: 'iifa-121', kind: 'sharia', lang: 'ar', publisher: 'مجمع الفقه الإسلامي الدولي',
    name: 'مجمع الفقه الإسلامي الدولي: زكاة الأسهم المقتناة للاستفادة من ريعها',
    title: 'قرار رقم 121 (13/3) بشأن زكاة الأسهم المقتناة بغرض الاستفادة من ريعها',
    number: '121 (13/3)', year: 2001, checkedAt: '2026-12-09',
    url: 'https://iifa-aifi.org/ar/2093.html',
  }),
  Object.freeze({
    id: 'iifa-84', kind: 'sharia', lang: 'ar', publisher: 'مجمع الفقه الإسلامي الدولي',
    name: 'مجمع الفقه الإسلامي الدولي: قرار تجارة الذهب',
    title: 'قرار رقم 84 (9/1) بشأن تجارة الذهب، الحلول الشرعية لاجتماع الصرف والحوالة',
    number: '84 (9/1)', year: 1995, checkedAt: '2026-12-09',
    url: 'https://iifa-aifi.org/ar/1986.html',
  }),
  Object.freeze({
    id: 'iifa-178', kind: 'sharia', lang: 'ar', publisher: 'مجمع الفقه الإسلامي الدولي',
    name: 'مجمع الفقه الإسلامي الدولي: قرار الصكوك الإسلامية وتداولها',
    title: 'قرار رقم 178 (19/4) بشأن الصكوك الإسلامية (التوريق) وتطبيقاتها المعاصرة وتداولها',
    number: '178 (19/4)', year: 2009, checkedAt: '2026-12-09',
    url: 'https://iifa-aifi.org/ar/2300.html',
  }),
  Object.freeze({
    id: 'msci-islamic-indexes', kind: 'provider', lang: 'en', publisher: 'MSCI',
    name: 'MSCI (مزوّد مؤشرات): منهجية المؤشرات الإسلامية',
    title: 'MSCI Islamic Index Series Methodology',
    number: null, year: 2025, checkedAt: '2026-12-09',
    url: 'https://www.msci.com/documents/10199/11c651fc-44a0-2740-be99-2163f074fcce',
  }),
]);

// Claim: { id, sourceId, summary (Arabic: what Mizan takes from it), quote (verbatim from the opened page),
//          locator (section/page/paragraph or null), checkedAt (ISO date) }
export const CLAIMS = Object.freeze([
  // Building and managing a portfolio (FINRA, Vanguard)
  Object.freeze({
    id: 'portfolio:finra-allocation-horizon', sourceId: 'finra-asset-allocation', checkedAt: '2026-12-09',
    summary: 'توزيع أصولك بيعتمد على قدرتك على تحمّل المخاطرة وعلى مدة استثمارك، وممكن يبقى لكل حساب أو هدف توزيع مختلف: فلوس هدف قريب أغلبها سيولة، وفلوس هدف بعيد ممكن يبقى فيها نصيب أكبر للأصول اللي سعرها بيتحرك. ميزان بياخد المبدأ ده بس، أما المدد والنسب نفسها فافتراضات من ميزان.',
    quote: 'Your asset allocation will depend on a number of factors, including your risk tolerance and your investment horizon. You may also have a different target asset allocation for different accounts. For example, you may invest more heavily in cash or cash equivalents in your down payment fund if you\'re getting ready to buy a house, while simultaneously investing more heavily in stocks in your retirement fund if retirement is still decades away.',
    locator: 'section intro, paragraph after \'Different categories of investments...\'',
  }),
  Object.freeze({
    id: 'portfolio:finra-risk-tolerance-definition', sourceId: 'finra-risk-tolerance', checkedAt: '2026-12-09',
    summary: 'تحمّل المخاطرة هو قد إيه أنت مستعد وقادر تتقبّل مخاطرة في استثمارك، وده بيختلف من شخص للتاني وبيتأثر بأكتر من عامل. واللي تقدر تتحمّله ماليًا مش لازم يبقى هو اللي ترتاح له نفسيًا.',
    quote: 'It all depends on your risk tolerance—the amount of investment risk you’re willing and able to accept—which is impacted by a variety of factors and is unique to you. … The amount of risk you can technically afford to take isn\'t necessarily the same as the amount of risk you’re comfortable taking.',
    locator: 'intro and \'Risk Tolerance Factors\' (four factors)',
  }),
  Object.freeze({
    id: 'portfolio:finra-horizon-more-risk', sourceId: 'finra-risk-tolerance', checkedAt: '2026-12-09',
    summary: 'لو مدة استثمارك طويلة تقدر غالبًا تتحمّل مخاطرة أكبر لأن قدامك وقت تعوّض الخسارة، ولو قصيرة فالأحسن ما تعرّضش فلوسك لنزول كبير قبل ما تسحبها، وتفكّر في سيولة استثماراتك حسب إمتى هتحتاجها. FINRA ما حطتش أرقام للمدد، فحدود المدة في ميزان افتراضات من ميزان.',
    quote: 'you can probably afford to take on more risk. You have decades to make up for losses your account might sustain. If your timeline is short, however, you likely don’t want to risk your account value seeing a significant decrease just as it’s time for you to withdraw. You might want to consider the liquidity of your investments in tandem with when you expect to need funds.',
    locator: '\'Investment Time Horizon\' factor',
  }),
  Object.freeze({
    id: 'portfolio:finra-diversification-definition', sourceId: 'finra-asset-allocation', checkedAt: '2026-12-09',
    summary: 'التنويع معناه توزيع استثماراتك بين أنواع أصول مختلفة، وكمان جوه كل نوع. وفي ميزان التنويع بيكون جوه الاستثمارات الحلال بس.',
    quote: 'Diversification is the spreading of your investments both among and within different asset classes.',
    locator: '\'Defining Diversification\'',
  }),
  Object.freeze({
    id: 'portfolio:finra-concentration-risk-definition', sourceId: 'finra-concentration-risk', checkedAt: '2026-12-09',
    summary: 'مخاطر التركّز هي خسارة أكبر ممكن تحصل لما جزء كبير من محفظتك يبقى في استثمار واحد أو نوع أصل واحد أو قطاع واحد من السوق. الصفحة دي ما حطتش نسبة محددة للتركّز.',
    quote: 'concentration risk—the risk of amplified losses that may occur from having a large portion of your holdings in a particular investment, asset class or market segment relative to your overall portfolio.',
    locator: 'opening paragraph; \'Tips to Manage Concentration Risk\' tip 1',
  }),
  Object.freeze({
    id: 'portfolio:finra-single-stock-10pct', sourceId: 'finra-company-stock', checkedAt: '2026-12-09',
    summary: 'FINRA بتقول إن مفيش نسبة واحدة تناسب كل المستثمرين، وإنها كجهة رقابية ما تقدرش تدّي النصيحة دي، وبتنقل إن بعض الخبراء بيوصوا إن السهم الواحد ما يزيدش عن 10% من إجمالي استثماراتك، وده ممكن يبقى كتير حسب أهدافك وظروفك. يعني الـ 10% رأي خبراء بتنقله FINRA مش حد منها، وسقف ميزان للشركة الواحدة افتراض من ميزان.',
    quote: 'There’s no single formula or percentage that suits all investors—and, as a regulator, FINRA cannot provide that sort of advice. Some experts recommend investing no more than 10 percent of total investment assets in a single stock, including stock of your company—and that could be too high, depending on your goals and circumstances.',
    locator: 'final section before \'The bottom line\'',
  }),
  Object.freeze({
    id: 'portfolio:finra-rebalancing-annual-and-methods', sourceId: 'finra-asset-allocation', checkedAt: '2026-12-09',
    summary: 'مفيش جدول رسمي لإعادة التوازن، وممكن تفكّر فيها مرة في السنة ضمن مراجعة سنوية لاستثماراتك. وFINRA بتذكر تلات طرق شائعة: توجّه فلوس للفئات المتأخرة لحد ما ترجع لنسبتها في توزيعك الأصلي، أو تضيف استثمارات جديدة للفئات المتأخرة وتركّز عليها نسبة أكبر من مساهماتك، أو تبيع جزء من الفئات اللي أداؤها أحسن وتستثمر الربح في المتأخرة. التلاتة شغالين، بس بعض الناس بيرتاحوا لأول طريقتين (اللي من غير بيع) لأنه بيصعب عليهم يبيعوا استثمار ماشي كويس. FINRA ما حددتش حد للانحراف، فحد ميزان افتراض من ميزان.',
    quote: 'Although there’s no official timeline that determines when you should rebalance your portfolio, you may want to consider whether you need to rebalance once a year as part of an annual review of your investments. … Three common approaches include: redirecting money to the lagging asset classes until they return to the percentage of your total portfolio that they held in your original allocation; adding new investments to the lagging asset classes, concentrating a larger percentage of your contributions on those classes; and selling off a portion of your holdings within the asset classes that are outperforming others. You may then reinvest the profits in the lagging asset classes. All three approaches work well, but some people are more comfortable with the first two as they may find it hard to imagine selling off investments that are doing well in order to put money into those that aren\'t.',
    locator: '\'Role of Rebalancing\' (yearly review; the three common approaches)',
  }),
  Object.freeze({
    id: 'portfolio:vanguard-threshold-vs-calendar', sourceId: 'vanguard-rebalancing-edge', checkedAt: '2026-12-09',
    summary: 'بحث من Vanguard على صناديق التقاعد ذات التاريخ المستهدف لقى إن إعادة التوازن بالحد (لما التوزيع يبعد عن المستهدف بمقدار محدد) متوقع تدي عائد سنوي أعلى من إعادة التوازن بالتقويم بسبب تكاليف تداول أقل، والنتيجة دي لمحفظة 60/40 (60% أسهم و40% سندات). وفي طريقة الحد اللي في البحث المحافظ بتتراقب يوميًا والحد بيبقى زي 100 أو 200 نقطة أساس، فحد ميزان افتراض من ميزان ومش مأخوذ من البحث ده.',
    quote: 'For a 60% stock/40% bond portfolio (a “60/40” portfolio), Vanguard’s threshold-based rebalancing methodology is expected to generate higher annual returns relative to calendar-based rebalancing approaches due to reduced transaction costs. … 2. Threshold-based rebalancing: In this approach, portfolios are monitored daily and rebalanced when the asset allocation has drifted from the target by a predetermined threshold, such as 100 or 200 bps.',
    locator: 'Key points (page 1) and description of calendar-based vs threshold-based rebalancing (page 2)',
  }),
  Object.freeze({
    id: 'portfolio:finra-emergency-fund-months', sourceId: 'finra-financial-hardship', checkedAt: '2026-12-09',
    summary: 'صندوق طوارئ بيكفي من تلات لست شهور هدف كويس، وأي مبلغ تقدر تحطه فيه بيفيد. ميزان بيستخدم عدد الشهور اللي في إعداداتك، وتقدر تغيّره.',
    quote: 'Three to six months of savings in an emergency fund is a good goal, but putting aside any amount that you can afford is helpful.',
    locator: '\'Build an emergency fund\'',
  }),
  Object.freeze({
    id: 'portfolio:finra-emergency-fund-liquid', sourceId: 'finra-financial-hardship', checkedAt: '2026-12-09',
    summary: 'فلوس الطوارئ تتحط في مكان آمن ما فيهوش مخاطرة استثمارية وتقدر تسحب منه فورًا. FINRA بتقول حساب توفير، وميزان بياخد المبدأ ده مع البدايل الإسلامية زي حساب التوفير الإسلامي، ومن غير أي حساب بفايدة.',
    quote: 'Keep these funds in a savings account or other safe place where you don’t incur investment risk and can have immediate access to the money if you need it.',
    locator: '\'Build an emergency fund\'',
  }),
  Object.freeze({
    id: 'portfolio:finra-high-cost-debt-first', sourceId: 'finra-financial-foundations', checkedAt: '2026-12-09',
    summary: 'سداد الديون الكبيرة، خصوصًا اللي فايدتها عالية زي ديون بطاقات الائتمان، من أحسن الطرق لتحسين أساسك المالي، واللي بتوفره من سدادها ممكن يزيد عن متوسط عائد أغلب الاستثمارات. FINRA ما بتحطش ترتيب صارم وبتسيبك توازن بين سداد الدين وبناء صندوق الطوارئ، وأولوية سداد الدين اللي بفايدة في ميزان سببها إنه ربا.',
    quote: 'Paying down excessive debt, particularly when it carries a high interest rate like credit card debt, is one of the best ways to improve your financial foundation. The money you save by paying off high-interest debt might exceed the average returns available from most investments.',
    locator: '\'Manage Debt\' section',
  }),
  Object.freeze({
    id: 'portfolio:finra-fees-compound', sourceId: 'finra-fees', checkedAt: '2026-12-09',
    summary: 'فرق صغير في نسبة الرسوم ممكن ياكل جزء كبير من عائدك مع الوقت، والصفحة بتنقل مثال: رسوم 1% في السنة لمدة 20 سنة على استثمار 100,000 دولار بيكسب 4% تكلفتها 28,000 دولار، وده مثال توضيحي بالدولار. ومن التكاليف عمولات البيع والشراء والمصاريف السنوية لتشغيل الصناديق (بتغطي إدارتها وتسويقها)، وFINRA بتنصح تسأل وتقارن قبل ما تختار، وتسأل الاستثمار بيتكلف قد إيه في الشراء والاحتفاظ والبيع.',
    quote: 'A small percentage difference in fees can eat away a big chunk of your overall investment returns over time. The SEC … just how big a bite a fee of only 1 percent per year for 20 years on a $100,000 investment earning 4 percent really is—$28,000! … Commissions, which are charged to compensate an investment professional for buying and selling stocks and other securities. … Mutual funds and exchange-traded funds have annual operating expenses to cover the professional management and marketing of the funds. … As with any significant purchase, it pays to ask questions and shop around. … Also ask what it costs to purchase, maintain and sell investments.',
    locator: 'opening paragraphs; \'Transaction costs\' and \'Ongoing expenses\'; \'Be a Smart Consumer\'',
  }),
  Object.freeze({
    id: 'portfolio:vanguard-cost-compounds', sourceId: 'vanguard-principles', checkedAt: '2026-12-09',
    summary: 'التكاليف بتفضل وبتتراكم مع الوقت لحد ما تعمل فرق كبير جدًا في نتيجة المستثمر، وهي من الحاجات اللي في إيدك تتحكم فيها. وأهمها الضرايب وتكاليف الاستثمار زي نسبة المصروفات ورسوم التداول وعمولات البيع.',
    quote: 'Costs are enduring and over time compound to make very large differences in the outcomes for investors. … While markets and financial returns may be hard to predict, one thing investors can control is costs. There are two broad categories of costs investors should try to minimize: taxes and investment costs, which can include expense ratios, transaction costs, and sales charges.',
    locator: 'video transcript, \'Cost\'; page section \'Minimize costs\'',
  }),
  Object.freeze({
    id: 'portfolio:finra-dca-regular-investing', sourceId: 'finra-dollar-cost-averaging', checkedAt: '2026-12-09',
    summary: 'الاستثمار بمبلغ ثابت على فترات منتظمة يعني تستثمر أجزاء متساوية كل فترة مهما كانت حالة السوق. FINRA بتقول إنه ممكن يشيل جزء من العاطفة من الاستثمار ويساعدك تتجنب القرارات المتسرعة، وإنه أداة مفيدة لتقليل المخاطرة، بس لو معاك مبلغ جاهز وقسّطته فغالبًا عائده أقل من استثماره مرة واحدة خصوصًا على المدد الطويلة، وممكن رسومه تبقى أعلى لو كل عملية عليها عمولة. وبتقول إن حجة العائد الأقل دي ما بتنطبقش لما بتستثمر الفلوس أول ما تكسبها زي خطط التقاعد اللي بتستقطع من المرتب، لأنك مش شايل فلوس كاش مستنية.',
    quote: 'With dollar-cost averaging, you invest your money in equal portions, at regular intervals, regardless of current market conditions. … dollar-cost averaging can remove some of the emotion from investing and might help you avoid making impulsive decisions. … While dollar-cost averaging can be a helpful tool in lowering risk, following this strategy can also potentially impact returns. Holding onto your money as cash longer and spreading out your investments gradually has lower risk but often produces lower returns than lump sum investing, especially over longer periods of time. … This opportunity cost argument against dollar-cost averaging doesn’t apply when your funds are coming from a defined contribution plan since you’re investing the money as you earn it, not holding money in cash for future investment. … If you pay commissions or other fees for each transaction, dollar-cost averaging might result in higher fees than lump sum investing due to the greater number of transactions you’ll have, which could erode your returns.',
    locator: 'intro; \'Potential Benefits\' and \'Limitations\' sections',
  }),
  Object.freeze({
    id: 'portfolio:vanguard-lump-sum-vs-dca', sourceId: 'vanguard-cost-averaging', checkedAt: '2026-12-09',
    summary: 'بحث من Vanguard لقى إن استثمار المبلغ كله مرة واحدة كسب على الاستثمار على دفعات في حوالي تلتين المرات حسب بيانات السوق التاريخية والمحاكاة، والحساب الأساسي على مؤشر أسهم عالمي من 1976 لـ 2022، ومفيش فيه تحليل للسوق المصري أو السعودي لوحده. والبحث بيقول إن ميزة الدفعة الواحدة بتقل كل ما عائد الكاش يزيد، وإن الدفعات ممكن تناسب اللي خايف جدًا من المخاطرة والخسارة وكان هيسيب المبلغ كله كاش، وإن حتى من غير مبلغ كبير المستثمر بيستفيد لما ما يأخّرش استثمار الفلوس أول ما تبقى متاحة. والنتايج اللي فاتت مش وعد باللي جاي.',
    quote: 'Lump-sum investment strategies beat common cost averaging investment strategies two-thirds of the time, according to historical and simulated market data. … Despite the expectation of lower returns, cost averaging might be considered for investors with very high aversion to both risk and losses who might be tempted to hold a lump sum entirely in cash. … Even without a lump sum to invest, investors can benefit from maximizing their time in the market by using retirement account front-loading and withdrawal sequence strategies, or simply by not delaying when funds are available for investment. … Calculations are made using MSCI World Index returns for 1976–2022. Source: Vanguard. Past performance is no guarantee of future returns. … as cash interest increases, LS’s advantage diminishes, all other things being equal.',
    locator: 'Key points (page 1); Figure 2 notes; the paragraph on adding cash interest',
  }),
  Object.freeze({
    id: 'portfolio:finra-stay-the-course-volatility', sourceId: 'finra-turbulent-markets', checkedAt: '2026-12-09',
    summary: 'وقت تقلب الأسواق أو تغيّر الظروف الاقتصادية، تجنّب القرارات المتسرعة وارجع لأهدافك وخطتك طويلة المدى. ده إرشاد سلوكي مش وعد إن السوق هيرجع.',
    quote: 'Avoid impulsive decisions when markets become volatile or economic conditions change.',
    locator: 'tip 3 \'Focus on your future\'',
  }),
  // Published id, kept stable (SPEC 15.1): the claim's only source is Vanguard (vanguard-principles); FINRA has no part in it.
  Object.freeze({
    id: 'portfolio:finra-vanguard-written-plan', sourceId: 'vanguard-principles', checkedAt: '2026-12-09',
    summary: 'Vanguard بتقول إن الانضباط هو إنك تلتزم بخطة استثمار مع الوقت، والخطة بتتعمل بتحديد أهدافك واختيار توزيع أصول مناسب وتقليل التكاليف. الصفحة ما بتقولش «اكتب خطتك»، فملخص السياسة المكتوب في ميزان أداة من ميزان نفسه.',
    quote: 'Discipline in investing is the ability to adhere, over time, to an investment plan. Once investors have created a plan by defining their goals, choosing an appropriate asset allocation, and minimizing costs, discipline is what will help them get them closer to achieving their objectives.',
    locator: 'section \'Discipline: Maintain perspective and long-term discipline.\'',
  }),
  Object.freeze({
    id: 'portfolio:finra-fraud-red-flags', sourceId: 'finra-red-flags', checkedAt: '2026-12-09',
    summary: 'اشكّ في أي حد بيوعدك إن الاستثمار هيعمل أداء معيّن أو بعائد كبير، لأن كل استثمار فيه درجة من المخاطرة، والأرباح الثابتة بشكل غريب مهما السوق اتحرك علامة تشكّ فيها. ولازم تفهم أي استثمار بتفكر فيه كويس (هو إيه، ومخاطره إيه، وبيكسب إزاي)، وابعد عن اللي بيضغط عليك تقرر فورًا.',
    quote: 'Be suspicious of anyone who guarantees that an investment will perform a certain way or promises a lofty return. All investments carry some degree of risk. … Any investment that consistently goes up month after month—or that provides remarkably steady returns regardless of market conditions—should raise suspicions, especially during turbulent times. … Avoid anyone who credits a highly complex investing technique for unusual success. Legitimate professionals should be able to explain clearly what they\'re doing. It\'s critical that you fully understand any investment you\'re seriously considering—including what it is, what the risks are and how the investment makes money. … No reputable investment professional should push you to make an immediate decision about an investment or tell you that you\'ve got to "act now." If someone pressures you to decide on a sale or purchase, steer clear.',
    locator: '\'Red Flags of Investment Fraud\': Guarantees; Overly Consistent Returns; Complex Strategies; Pushy Salespeople',
  }),
  Object.freeze({
    id: 'portfolio:finra-check-registration', sourceId: 'finra-red-flags', checkedAt: '2026-12-09',
    summary: 'ناس كتير بتشتغل برا قواعد السوق وتنظيمه بتبقى ورا عمليات نصب مالي، فاتأكد دايمًا إن اللي بيبيع لك الاستثمار مسجّل وقانوني، واحذر من اللي بينتحل اسم شركات أو محترفين حقيقيين علشان يبان قانوني. FINRA جهة أمريكية؛ وميزان بيضيف: في مصر والسعودية اتأكد من الترخيص عند الجهة الرقابية في بلدك.',
    quote: 'Bad actors who are operating outside industry rules and regulations are behind many financial scams. Always research the seller of an investment product to make sure they\'re registered and legitimate. And be alert to imposter investment scams in which scammers misuse the name of real registered investment professionals or firms to create the appearance of legitimacy.',
    locator: '\'Red Flags of Investment Fraud\': Unlicensed or Unregistered Sellers',
  }),
  // Egypt and Saudi Arabia: regulators, the Sah programme, one Dar al-Ifta fatwa on gold
  Object.freeze({
    id: 'local:sah-launch-gov-savings-sukuk', sourceId: 'mof-sah-launch', checkedAt: '2026-12-09',
    summary: 'وزارة المالية السعودية أعلنت في بيان سنة 2024 إطلاق صكوك «صح»، أول منتج ادخاري للأفراد مدعوم من الحكومة، ووصفته بإنه متوافق مع الشريعة، وقالت إنه هيتصدر بالريال كل شهر حسب تقويم معلن وهيبقى متاح من خلال القنوات الرقمية لعدد من المؤسسات المالية، وإن الاكتتاب في أول إصدار محدد له فبراير 2024. البيان ما فيهوش مدة ولا حد أدنى ولا حد أقصى ولا نسبة عائد ولا شروط أهلية، فميزان ما بيذكرهمش.',
    quote: 'announced the launch of the first government-backed savings product for individuals, named “Sah" … these sukuk fall under the local Saudi Riyal-denominated sukuk program and will be issued monthly according to the announced calendar for the “Sah" product … Shariah-compliant savings product “Sah" offers attractive returns and will be made available through the digital channels of several financial institutions … The subscription period for the first issuance of the “Sah" product is scheduled for February 2024, from the 4th to the 6th of the month.',
    locator: 'News body, paragraphs 1-5',
  }),
  Object.freeze({
    id: 'local:sah-ijara-structure-2025', sourceId: 'mof-sah-ijara', checkedAt: '2026-12-09',
    summary: 'من جولة إصدار مارس 2025 برنامج صكوك «صح» الادخارية بقى بيتصدر بصيغة صكوك الإجارة، والإصدارات الجاية على نفس الهيكل. البيان ما بيذكرش العائد ولا المدة ولا الحدود، وميزان ما بيعرضش أي عائد لها.',
    quote: '“Sah" Savings Sukuk Program through Ijara Sukuk Issuance will commence in the March 2025 issuance round, taking place from March 2 to 4. Future issuances will also follow this structure.',
    locator: 'News body, paragraph 3',
  }),
  Object.freeze({
    id: 'local:cma-deal-only-authorised', sourceId: 'cma-authorised-persons', checkedAt: '2026-12-09',
    summary: 'هيئة السوق المالية السعودية بتطلب من المستثمرين يتعاملوا في الأوراق المالية مع المرخّص لهم منها بس، ويتأكدوا من الترخيص قبل التعامل، وتقدر تراجع قائمة المرخّص لهم على موقعها. وغير المرخّص له ما يحقلوش يجمع فلوس أو يقدّم خدمات أوراق مالية، والعقود اللي بيمارس بيها النشاط ده باطلة.',
    quote: 'limit their dealings to CMA Authorised Persons and to be cautious and not deal with persons who are not authorised by the CMA to conduct securities business … The CMA further urged the investors to verify that the institutions they are dealing with are authorised by the CMA to conduct securities business, adding that persons who are not authorised by the CMA are not permitted to collect money or provide any service or product related to securities in the Kingdom … The CMA has also clarified that contractual agreements which result in the practice of securities business by a person not authorised by CMA to conduct such business in the Kingdom are considered to be void. … Investors can also check the list of persons authorised by the CMA to conduct securities business in the Kingdom on the CMA’s website',
    locator: 'Press release, paragraphs 1-4',
  }),
  Object.freeze({
    id: 'local:cma-unlicensed-social-media', sourceId: 'cma-unauthorised-persons', checkedAt: '2026-12-09',
    summary: 'هيئة السوق المالية بتعتبر أي حد بيمارس أعمال الأوراق المالية من غير ترخيصها مخالف للنظام ومعرّض لعقوبات، وبتحث على الإبلاغ عن أي حد غير مرخّص بيدّي توصيات بيع أو شراء أسهم مدرجة على المواقع أو وسائل التواصل أو الرسائل. وبتطلب ما تستثمرش أي مبلغ مع مؤسسة مالية قبل ما تتأكد إنها واخدة كل التراخيص اللازمة.',
    quote: 'CMA states that anyone who conducts securities business without its authorization or approval as a violator of the Capital Market Law and its Implementing Regulations and is liable for penalties. … CMA urges all investors to immediately report, through its official channels, any unauthorized person that conducts brokerage business or gives recommendations to buy or sell listed shares via websites, blogs, social media, SMS, newspapers, TV channels or any other means of communication. CMA also stresses that investors should make sure that the entities they deal with are authorized by the authority itself. … CMA urges all investors and participants in the capital market to not to invest any amount in a financial institution without first confirming that it had obtained all the necessary licenses to do so.',
    locator: 'Press release, paragraphs 1-5',
  }),
  Object.freeze({
    id: 'local:fra-verify-licence-negative-list', sourceId: 'fra-warning-2026', checkedAt: '2026-12-09',
    summary: 'الهيئة العامة للرقابة المالية في مصر بتحذّر إن التعامل مع منصات غير مرخّصة ممكن يضيّع فلوسك كلها وبياناتك وحقك القانوني، لأن مفيش رقابة تحمي المشاركين. وتقدر تتأكد من الترخيص من موقع الهيئة بالبحث باسم الجهة أو نوع النشاط، والهيئة عندها قائمة سلبية بالكيانات والمواقع والصفحات غير المرخّصة، ودليل محدّث بالمؤسسات المالية غير المصرفية المرخّصة.',
    quote: 'Engaging with these platforms can lead to total loss of funds, personal data theft, and the forfeiture of legal rights, as there is no regulatory oversight to protect participants. Verifying a provider’s license has become a simple process. Citizens can search FRA website by entity name or activity type, or submit an inquiry via the dedicated email address. Additionally, FRA has introduced a “Negative List” (available at: … ), which includes unlicensed entities, websites, and social media pages identified through public reports. The Authority also maintains an updated directory of licensed non-banking financial institutions, allowing citizens to ensure the legitimacy of an entity before engagement.',
    locator: 'News release, paragraphs on unlicensed platforms, checking a licence, the Negative List and the directory of licensed institutions',
  }),
  Object.freeze({
    id: 'local:fra-fraud-pattern-small-profits', sourceId: 'fra-warning-2026', checkedAt: '2026-12-09',
    summary: 'الهيئة العامة للرقابة المالية بتشرح نمط النصب: إعلانات جذابة بعوائد عالية، وبعدين أرباح صغيرة وهمية في الأول لكسب الثقة، وساعات رد رأس المال لو طلبته، علشان الضحية يحط مبالغ أكبر أو يجيب ناس تانية. الهيئة ما حددتش رقم للعائد اللي يعتبر مش واقعي، فميزان ما بيحطش رقم.',
    quote: 'scammers employ several tactics to entrap victims, starting with attractive ads promising high returns. They often provide small “fake” profits initially to gain trust, sometimes even returning the principal amount upon request in the early stages to encourage the victim to invest larger sums or recruit others.',
    locator: 'Section \'Monitoring Emerging Criminal Patterns\', paragraph 3',
  }),
  Object.freeze({
    id: 'local:fra-negative-list-licensed-registry-2025', sourceId: 'fra-warning-2025', checkedAt: '2026-12-09',
    summary: 'الهيئة العامة للرقابة المالية نشرت «قائمة سلبية» بالجهات المخالفة لقوانين الأنشطة المالية غير المصرفية وبتحدّثها دوريًا، وعملت رابط إلكتروني تتأكد منه فورًا من ترخيص أي شركة بتروّج لتمويل أو استثمار، علشان تتعامل مع جهات مرخّصة بس.',
    quote: 'FRA has issued a “negative list” of entities violating non-bank financial laws to inform investors and the public. … To further bolster transparency and safeguard stakeholders, FRA has innovatively developed an electronic link. This essential tool empowers individuals to instantly verify the licensing status of companies and entities promoting financing or investment activities, thereby ensuring that all dealings are conducted solely with officially licensed and regulated bodies. … This negative list will be updated periodically to reflect new developments',
    locator: 'News release, body paragraphs on electronic link, negative list and registry',
  }),
  Object.freeze({
    id: 'local:dar-alifta-gold-fatwa-820', sourceId: 'ifta-fatwa-820', checkedAt: '2026-12-09',
    summary: 'دار الإفتاء المصرية أجازت بيع الذهب المصوغ بالتقسيط، لأن الصياغة خرّجته عن كونه من الأثمان فبقى زي أي سلعة، بشرط إن الصياغة نفسها مش محرمة. الفتوى عن المصوغات بس وما ذكرتش السبائك ولا الجنيهات الذهب، وميزان ماشي على التقابض الفوري في كل الذهب.',
    quote: 'يجوز شرعًا بيع الذهب المصوغ بالتقسيط؛ لأنه خرج عن كونه من الأثمان بسبب الصياغة فصار كأي سلعة من السلع التي يجوز فيها البيع حالًّا وبالتقسيط. … وهذا كله بشرط أن لا تكون الصياغة مُحَرَّمة كالمشغولات الذهبية التي من شأنها أن لا يلبسها إلا الذكور من غير أن تكون لهم رخصة فيها.',
    locator: 'الجواب والتفاصيل (فتوى رقم 820)',
  }),
  // Sharia standards, fiqh-academy resolutions, Dar al-Ifta fatwas and one index methodology
  Object.freeze({
    id: 'sharia:aaoifi-ss21-screening-thresholds', sourceId: 'aaoifi-ss21', checkedAt: '2026-12-09',
    summary: 'معيار أيوفي للأوراق المالية: الأصل منع شراء وتداول أسهم الشركات اللي بتتعامل أحيانًا بالربا حتى لو نشاطها الأساسي حلال، ويُستثنى السهم لو عقد تأسيس الشركة ما بيذكرش التعامل بالربا أو المحرمات كغرض، والقروض بفايدة ما تزيدش عن 30% من القيمة السوقية للشركة، والودائع بفايدة ما تزيدش عن 30%، والدخل المحرم ما يزيدش عن 5% من إجمالي دخلها. النسب بتتحسب من آخر ميزانية أو مركز مالي معتمد، ولازم تفضل متحققة طول فترة الاستثمار، ولو ما اتحققتش يجب الخروج من السهم. والمؤسسة بتطبّق القواعد دي سواء استثمرت بنفسها أو من خلال غيرها، ولنفسها أو لغيرها بالوساطة أو بإدارة الأموال زي الصناديق. المقام هنا القيمة السوقية مش إجمالي الأصول، والنسبة اللي تساوي الحد بالظبط بتعدّي.',
    quote: 'The fundamental rule is that of prohibition of acquiring shares of and transactions (investment and trading) in the shares of corporations that sometimes undertake transactions in Riba and other prohibited things even when their primary activity is permissible, but from this rule subscription and transactions (investment or trading) are exempted with the following conditions: 3/4/1 That the corporation does not state in its memorandum of association that one of its objectives is to deal in interest, or in prohibited goods or materials like pork (swine) and the like. 3/4/2 That the collective amount raised as loan on interest – whether long-term or short-term debt – does not exceed 30% of the market capitalization of the corporation … 3/4/3 That the total amount of interest-taking deposits, whether short-, medium- or long-term, shall not exceed 30% of the market capitalization of total equity … 3/4/4 That the amount of income generated from prohibited component does not exceed 5% of the total income of the corporation … 3/4/5 For the determination of these percentages, recourse is to be had to the last budget or verified financial position. … 3/4/7 The institution will apply the above rules whether it does so directly or through another and whether it is trading for itself or for another by way of intermediation or management of wealth, like funds, or is doing so as the agent of another. 3/4/8 It is necessary to observe these rules throughout the period of participation or trading. If the rules cannot be applied, it is obligatory to give up such investment.',
    locator: 'Clause 3/4 (heading paragraph) and items 3/4/1 to 3/4/5, 3/4/7 and 3/4/8; PDF pp. 563-565',
  }),
  Object.freeze({
    id: 'sharia:aaoifi-ss21-purification', sourceId: 'aaoifi-ss21', checkedAt: '2026-12-09',
    summary: 'التطهير واجب على اللي مالك السهم في نهاية الفترة المالية، مستثمر أو متاجر، واللي باع قبلها مش عليه تطهير. ومبلغه = إجمالي الدخل المحرم للشركة ÷ عدد أسهمها × عدد أسهمك، سواء الشركة وزّعت أرباح أو لأ وسواء كسبت أو خسرت، ومينفعش تنتفع بالجزء ده بأي شكل حتى في دفع الضرايب. والمعيار ما اتكلمش عن تطهير الأرباح الرأسمالية، وحاسبة ميزان (نسبة من التوزيعات) طريقة أبسط من طريقة المعيار.',
    quote: '3/4/6/1 The elimination of prohibited income is obligatory on one who is the owner of the share, whether an investor or a trader, at the end of the financial period … Accordingly, elimination is not obligatory for one who sells the shares before the end of the financial period. 3/4/6/2 The subject-matter of elimination is the prohibited income specific to the share whether or not the profits have been distributed and whether or not the corporation has declared a profit or suffered a loss. … 3/4/6/4 The figure, whose elimination is obligatory on the person dealing in shares, is arrived at by dividing the total prohibited income of the corporation whose shares are traded by the number of shares of the corporation, thus, the figure specific to each share is obtained. Thereafter the result is multiplied by the number of shares owned by the dealer – individual, institution, fund or another – and the result is what is to be eliminated as an obligation. 3/4/6/5 It is not permissible to utilise the prohibited component in any way whatsoever nor is any legal fiction to be … created to do so even if this is through the payment of taxes.',
    locator: 'Items 3/4/6/1, 3/4/6/2, 3/4/6/4 and 3/4/6/5; PDF pp. 564-565',
  }),
  Object.freeze({
    id: 'sharia:aaoifi-ss21-margin-short-sale-derivatives', sourceId: 'aaoifi-ss21', checkedAt: '2026-12-09',
    summary: 'ممنوع شراء الأسهم بقروض بفايدة من السمسار أو غيره (الشراء بالهامش)، وممنوع رهن الأسهم لقرض زي ده، وممنوع بيع أسهم مش ملكك (البيع على المكشوف) حتى لو السمسار وعدك يسلفهالك، وممنوعة العقود المستقبلية والخيارات والمبادلات على الأسهم. دار الإفتاء المصرية لها رأي تاني في عقد تمويل الشراء بالهامش، وميزان ماشي على المعيار.',
    quote: '3/5 It is not permissible to purchase shares by raising interest-bearing loans through a broker or another (margin sales), just as it is not permitted to mortgage the shares for such a loan. … 3/6 It is not permissible to sell shares that the seller does not own (short sale), and the promise of a broker to lend these at the time of delivery is of no consequence. … 3/12 It is not permissible to conclude futures contracts for shares. … 3/13 It is not permissible to conclude contracts of options for shares. … 3/14 It is not permitted to conclude swap contracts with respect to shares and their returns.',
    locator: 'Items 3/5, 3/6, 3/12, 3/13, 3/14; PDF pp. 565-566',
  }),
  Object.freeze({
    id: 'sharia:aaoifi-ss21-bonds-prohibited', sourceId: 'aaoifi-ss21', checkedAt: '2026-12-09',
    summary: 'السندات اللي بتشترط رد أصل القرض وزيادة بأي شكل ممنوع إصدارها، وكمان سندات الجوائز، سواء كانت خاصة أو عامة أو حكومية، وممنوع بيعها وشراؤها ورهنها. والبديل الشرعي هو صكوك الاستثمار، والعبرة بنوع الورقة مش بالجهة اللي أصدرتها.',
    quote: 'The issuance of all kinds of bonds is prohibited when these bonds include stipulations for the return of the amount of loan and excess in any form … Likewise, prize bonds are also prohibited. This applies irrespective of the bonds being private, public or governmental. … Trading in bonds, both sale and purchase, is prohibited and so is their pledging and endorsement and so on. … The Shari’ah substitute for bonds are investment Sukuk.',
    locator: 'Sections 4 (Rules for Issuance of Bonds), 5 (The Rule for Trading in Bonds), 6 (Shari’ah Substitute for Bonds); PDF pp. 567-568',
  }),
  Object.freeze({
    id: 'sharia:aaoifi-ss17-sukuk-vs-bonds', sourceId: 'aaoifi-ss17', checkedAt: '2026-12-09',
    summary: 'صكوك الاستثمار حسب معيار أيوفي شهادات متساوية القيمة بتمثل حصص شائعة في ملكية أصول حقيقية أو منافع أو خدمات أو مشروع معيّن، ومش دين على المُصدِر زي السند. وحاملها بيشارك في العائد حسب نشرة الإصدار وبيتحمّل الخسارة على قد اللي يملكه. ونشرة الإصدار ما ينفعش يبقى فيها إن المُصدِر هيعوّض حامل الصك لحد القيمة الاسمية إلا في التعدي والتقصير، ولا إنه بيضمن نسبة ربح ثابتة، ومينفعش المُصدِر يتعهد يشتري الصكوك المتداولة بقيمتها الاسمية (بالقيمة السوقية يجوز)، فكل إصدار لازم يتراجع هيكله.',
    quote: 'Investment Sukuk are certificates of equal value representing undivided shares in ownership of tangible assets, usufruct and services or (in the ownership of) the assets of particular projects or special investment activity … These Sukuk do not represent a debt owed to the issuer by the certificate holder. … 4/5 The owners of these certificates share the return as stated in the subscription prospectus and bear the losses in proportion to the certificates owned (held) by them. … 5/1/8/7 The prospectus must not include any statement to the effect that the issuer of the certificate accepts the liability to compensate the owner of the certificate up to the nominal value of the certificate in situations … other than torts and negligence nor that he guarantees a fixed percentage of profit. … 5/2/2 In the case of negotiable Sukuk, it is permissible for the issuer to undertake, through the prospectus of issue, to purchase at market value, after the completion of the process of issue, any certificate that may be offered to him, however, it is not permissible for the issuer to undertake to purchase the Sukuk at their nominal value … 5/2/13 It is permissible to trade in or redeem Istisna’a certificates if the funds have been converted, within the period of the Istisna’a, into assets owned by certificate holders. If the realised funds are immediately paid as a price in a parallel Istisna’a contract or the manufactured item is submitted to the ultimate purchaser, then trading in Istisna’a certificates is subject to rules of disposal of debts. 5/2/14 It is not permissible to trade in Salam certificates. 5/2/15 It is not permissible to trade in Murabahah certificates after delivery of the Murabahah commodity to the buyer. However, trading of Murabahah certificates is permissible after purchasing the Murabahah commodity and before selling it to the buyer. 5/2/16 It is permissible to trade in Mudarabah, Musharakah and investment agency certificates after closing of subscription, allotment of the certificates and commencement of activity with respect to the assets and usufructs.',
    locator: 'Section 2 (Definition, p. 468); items 4/2 (p. 471), 4/5 (p. 472), 5/1/8/7 (pp. 477-478), 5/2/2 (p. 479), 5/2/13 to 5/2/16 (p. 481)',
  }),
  Object.freeze({
    id: 'sharia:aaoifi-ss35-zakah-shares-funds', sourceId: 'aaoifi-ss35', checkedAt: '2026-12-09',
    summary: 'معيار أيوفي للزكاة: لو الأسهم للاقتناء، الزكاة على نصيب السهم من الأموال الزكوية للشركة (نقدية وبضاعة وديون مستحقة) لو معروف، ولو مش معروف بيتقدّر، ولو الشركة ما عندهاش أموال زكوية الزكاة على صافي الدخل المتبقي آخر السنة. المعيار مكتوب للمؤسسات وتطبيقه على الأفراد بالقياس، ومجمع الفقه ودار الإفتاء المصرية ليهم تفاصيل مختلفة في أسهم الريع.',
    quote: '4/2/4 Investments in shares with the aim of retaining them … If it is possible to know through the company what is the exact amount of Zakatable assets (cash, articles of trade and repayable debts) per share, Zakah can be levied on that amount, otherwise Zakah is to be levied on the portion of zakatable assets per share, … which has to be reached through estimation. If the company has no zakatable assets, Zakah is obligatory on the remaining part of the net income at the end of the year.',
    locator: 'Items 4/2/4 (pp. 875-876), 5/1/4/3 (p. 878), 5/3/4/13 (p. 885)',
  }),
  Object.freeze({
    id: 'sharia:iifa-63-default-prohibition-and-trading-bans', sourceId: 'iifa-63', checkedAt: '2026-12-09',
    summary: 'قرار مجمع الفقه الإسلامي الدولي 63 عن الأسواق المالية: الأصل حرمة المساهمة في شركات بتتعامل أحيانًا بالمحرمات زي الربا حتى لو نشاطها الأساسي مشروع، والقرار ده نفسه ما حددش نسب مسموحة، وده أشد من استثناء معيار أيوفي (قروض وودايع بفايدة ما تزيدش عن 30% ودخل محرم ما يزيدش عن 5%)، لكن حاشيته بتحيل للقرارين 77 (8/8) و87 (9/4) اللي ميزان ما راجعهمش. وكمان ممنوع شراء السهم بقرض ربوي من السمسار مقابل رهنه، وبيع سهم مش ملكك على وعد السمسار يسلفهولك، وعقود الخيارات، وبيع وشراء المؤشر نفسه لأنه مقامرة (يعني العقود على رقم المؤشر، مش صندوق بيشتري أسهمه)، وشراء العملات وبيعها بعقود تسليم مؤجل (الطريقتين التالتة والرابعة)، أما التسليم والدفع في الحال (الطريقتين الأولى والتانية) فجايز بشرط استيفاء شروط الصرف المعروفة.',
    quote: 'ج- الأصل حرمة الإسهام في شركات تتعامل أحيانًا بالمحرمات، كالربا ونحوه، بالرغم من أن أنشطتها الأساسية مشروعة [2] … أ- لا يجوز شراء السهم بقرض ربوي يقدمه السمسار أو غيره للمشترى لقاء رهن السهم … ب- لا يجوز أيضًا بيع سهم لا يملكه البائع وإنما يتلقى وعدًا من السمسار بإقراضه السهم في موعد التسليم … إن عقود الاختيارات -كما تجري اليوم في الأسواق المالية العالمية- هي عقود مستحدثة لا تنضوي تحت أي عقد من العقود الشرعية المسماة. وبما أن المعقود عليه ليس مالًا ولا منفعة ولا حقًّا ماليًّا يجوز الاعتياض عنه فإنه عقد غير جائز شرعًا. … الطريقة الأولى: أن يتضمن العقد حق تسلم المبيع وتسلم الثمن في الحال … الطريقة الثانية: أن يتضمن العقد حق تسلم المبيع وتسلم الثمن في الحال … الطريقة الثالثة: أن يكون العقد على تسليم سلعة موصوفة في الذمة في موعد آجل … الطريقة الرابعة: أن يكون العقد على تسليم سلعة موصوفة في الذمة في موعد آجل … 2- التعامل بالعملات: يتم التعامل بالعملات في الأسواق المنظمة بإحدى الطرق الأربع المذكورة في التعامل بالسلع. ولا يجوز شراء العملات وبيعها بالطريقتين الثالثة والرابعة. أما الطريقتان الأولى والثانية فيجوز فيهما شراء العملات وبيعها بشرط استيفاء شروط الصرف المعروفة. … ولا يجوز بيع وشراء المؤشر لأنه مقامرة بحتة وهو بيع شيء خيالي لا يمكن وجوده. … [2] انظر القرار رقم 77 (8/8)، والقرار رقم 87 (9/4).',
    locator: 'أولًا: الأسهم — 1- الإسهام في الشركات (ج) وحاشيتها [2]؛ 7- التعامل في الأسهم بطرق ربوية (أ) و(ب)؛ ثانيًا: عقود الاختيارات، ب- حكمها الشرعي؛ ثالثًا: 1- السلع (الطرق الأربع)، 2- التعامل بالعملات، 3- التعامل بالمؤشر',
  }),
  Object.freeze({
    id: 'sharia:iifa-28-zakah-shares', sourceId: 'iifa-28', checkedAt: '2026-12-09',
    summary: 'قرار مجمع الفقه 28 (4/3): زكاة الأسهم على أصحابها، والشركة بتخرجها نيابة عنهم لو نظامها أو جمعيتها العمومية أو قانون الدولة أو تفويض المساهم بيقول كده. ولو الشركة ما زكّتش ومش عارف نصيبك من حساباتها: أسهم الريع ما عليهاش زكاة في أصلها والزكاة ربع العشر في الريع بعد حول من قبضه، وأسهم التجارة بتتزكّى زي عروض التجارة بقيمتها السوقية. وحاشية القرار على موقع المجمع بتقول إن قرار 120 (13/3) صدر لتوضيح وتعديل زكاة الأسهم المقصود ريعها، وده نفس موضوع القرار اللي صفحته على الموقع مرقّمة 121 (13/3) من نفس الدورة (لما الشركة يبقى عندها أموال زكوية).',
    quote: 'تجب زكاة الأسهم على أصحابها، وتخرجها إدارة الشركة نيابة عنهم إذا نص في نظامها الأساسي على ذلك، أو صدر به قرار من الجمعية العمومية، أو كان قانون الدولة يلزم الشركات بإخراج الزكاة، أو حصل تفويض من صاحب الأسهم لإخراج إدارة الشركة زكاة أسهمه. … فإن صاحب هذه الأسهم لا زكاة عليه في أصل السهم، وإنما تجب الزكاة في الريع، وهي ربع العشر بعد دوران الحول من يوم قبض الريع … وإن كان المساهم قد اقتنى الأسهم بقصد التجارة، زكاها زكاة عروض التجارة، فإذا جاء حول زكاته وهي في ملكه، زكى قيمتها السوقية … [3] صدر قرار رقم 120 (13/3) لتوضيح وتعديل زكاة الأسهم المقصود ريعها.',
    locator: 'البنود أولًا وثالثًا، والحاشية [3]',
  }),
  Object.freeze({
    id: 'sharia:iifa-121-zakah-income-shares', sourceId: 'iifa-121', checkedAt: '2026-12-09',
    summary: 'قرار مجمع الفقه 121 (13/3): لو الشركة عندها أموال زكوية (نقود وعروض تجارة وديون على مدينين قادرين) وما زكّتش، ومش عارف نصيبك منها من حساباتها، تتحرى على قد ما تقدر وتزكّي ما يقابل أسهمك من الأموال الزكوية، إلا لو ديون الشركة مستغرقة أصولها. ولو الشركة ما عندهاش أموال زكوية تزكّي الريع بس. وحاشية قرار 28 على موقع المجمع بتحيل لقرار 120 (13/3) في نفس الموضوع، أما صفحة القرار ده نفسها فرقمها 121 (13/3).',
    quote: 'إذا كانت الشركات لديها أموال تجب فيها الزكاة كنقود وعروض تجارة وديون مستحقة على المدينين الأملياء ولم تزك أموالها ولم يستطع المساهم أن يعرف من حسابات الشركة ما يخصّ أسهمه من الموجودات الزكوية فإنه يجب عليه أن يتحرى، ما أمكنه، ويزكي ما يقابل أصل أسهمه من الموجودات الزكوية. وهذا ما لم تكن الشركة في حالة عجز كبير بحيث تستغرق ديونها موجوداتها. أما إذا كانت الشركات ليس لديها أموال تجب فيها الزكاة، فإنه ينطبق عليها ما جاء في القرار رقم 28 (4/3) من أنه يزكي الريع فقط ولا يزكي أصل السهم.',
    locator: 'قرر المجمع ما يلي (الفقرتان كاملتان)',
  }),
  Object.freeze({
    id: 'sharia:iifa-84-gold-possession', sourceId: 'iifa-84', checkedAt: '2026-12-09',
    summary: 'قرار مجمع الفقه 84 (9/1): يجوز شراء الذهب والفضة بالشيكات المصدقة بشرط التقابض في المجلس، وما يجوزش مبادلة ذهب مصوغ بذهب غير مصوغ أكتر منه في الوزن لأن الجودة والصياغة ما لهمش اعتبار في مبادلة الذهب بالذهب. والمجمع أجّل الحكم في أسهم شركات استخراج الذهب وفي تملّك الذهب بشهادات.',
    quote: 'أ- يجوز شراء الذهب والفضة بالشيكات المصدقة، على أن يتم التقابض بالمجلس. ب- تأكيد ما ذهب إليه عامة الفقهاء من عدم جواز مبادلة الذهب المصوغ بذهب غير مصوغ أكثر مقدارًا منه، لأنه لا عبرة في مبادلة الذهب بالذهب بالجودة أو الصياغة … د- بما أن المسائل التالية تحتاج إلى مزيد من التصورات والبحوث الفنية والشرعية عنها فقد أرجئ اتخاذ قرارات فيها، بعد إثبات البيانات التي يقع بها التمييز بينها وهي: شراء أسهم شركة تعمل في استخراج الذهب أو الفضة. تملك وتمليك الذهب من خلال تسليم وتسلم شهادات تمثل مقادير معينة منه موجودة في خزائن مُصدر الشهادات',
    locator: 'أولًا: بشأن تجارة الذهب، الفقرات (أ) و(ب) و(د)',
  }),
  Object.freeze({
    id: 'sharia:iifa-178-sukuk', sourceId: 'iifa-178', checkedAt: '2026-12-09',
    summary: 'قرار مجمع الفقه 178 (19/4): السندات اللي بتمثل دين بفايدة ما يجوزش إصدارها ولا تداولها. والصك الإسلامي حصة شائعة في ملكية حقيقية، بيشارك في الربح بالنسبة المحددة ويتحمّل الخسارة على قد حصته، ومينفعش يتحدد لصاحبه نسبة مسبقة من قيمته الاسمية أو مبلغ مقطوع، ومدير الصكوك ما بيضمنش قيمة الصك إلا لو تعدّى أو قصّر، والإطفاء بالقيمة السوقية أو المتفق عليها وقت الإطفاء مش بالقيمة الاسمية. فراجع شروط كل إصدار قبل ما تشتري.',
    quote: 'التوريق التقليدي: تحويل الديون إلى أوراق مالية (سندات) متساوية القيمة قابلة للتداول، وهذه السندات تمثل دينًا بفائدة لحاملها في ذمة مصدرها، ولا يجوز إصدار هذه السندات ولا تداولها شرعًا. … (1) يمثل الصك حصة شائعة في ملكية حقيقية. … (4) أن تشترك الصكوك في استحقاق الربح بالنسبة المحددة وتحمّل الخسارة بقدر الحصة التي يمثلها الصك، ويمنع حصول صاحبه على نسبة محددة مسبقًا من قيمته الاسمية أو على مبلغ مقطوع. … (2) مدير الصكوك أمين لا يضمن قيمة الصك إلا بالتعدي أو التقصير أو مخالفة شروط المضاربة أو المشاركة أو الوكالة في الاستثمار. (3) لا يجوز إطفاء الصكوك بقيمتها الاسمية بل يكون الاطفاء بقيمتها السوقية، أو بالقيمة التي يتفق عليها عند الإطفاء.',
    locator: 'أولًا (المقصود بالتوريق والتصكيك)؛ ثانيًا: خصائص الصكوك (1) و(3) و(4)؛ ثالثًا: أحكام الصكوك (1) و(2) و(3)',
  }),
  Object.freeze({
    id: 'sharia:msci-islamic-screening-ratios', sourceId: 'msci-islamic-indexes', checkedAt: '2026-12-09',
    summary: 'منهجية مؤشرات MSCI الإسلامية منهجية مؤشر معتمدة من هيئتها الشرعية الخاصة، مش فتوى. سلسلة المؤشرات الإسلامية بتقسم على إجمالي الأصول، وسلسلة M بتقسم على متوسط القيمة السوقية، وده مختلف عن معيار أيوفي اللي بيقسم على القيمة السوقية للشركة، والمنهجيات دي بتتغير فلازم تتراجع.',
    quote: 'The MSCI Islamic Index Series uses Total Assets as the denominator while the MSCI Islamic M-Series Index uses Average Market Capitalization as the denominator',
    locator: 'Section 1 (Introduction, p. 3), 2.1 (Business Activity Screening, p. 4), 2.2 (Financial Ratio Screening, p. 6), 2.2.1 and 2.2.2 (threshold tables, pp. 7-8), 2.3 (Dividend Purification, p. 8)',
  }),
  Object.freeze({
    id: 'sharia:ifta-3397-bourse-shares', sourceId: 'ifta-fatwa-3397', checkedAt: '2026-12-09',
    summary: 'دار الإفتاء المصرية: شراء وبيع أسهم الشركات اللي بتتعامل في الحلال جائز لو القصد المشاركة في نشاط الشركة، أما المضاربة بقصد إفساد الأسعار والتدليس على المتعاملين فما تجوزش لأن فيها نوع مقامرة، والتعامل في صناديق أسهمها لمؤسسات وشركات ونشاطات مباحة جائز. الفتوى ما حددتش نسب مالية للفحص، وميزان ماشي على فحص النسب اللي في معيار أيوفي.',
    quote: 'والتعامل فيها بشراء أسهم الشركات التي تتعامل فيما أَحَلَّه اللهُ تعالى أو بيعِها جائزٌ شرعًا؛ بشرط أن يكون الشراء أو البيع بقصد المشاركة في التجارة أو الصناعة أو النشاط الخِدَمِي الذي تقوم به المؤسسة مصدرة الأسهم، أما إذا كان بقصد المضاربة على هذه الأسهم لإفساد الواقع المالي لهذه الأسهم والتدليس على جمهور المتعاملين فلا يجوز شرعًا؛ لأن فيه نوعَ مقامرةٍ … فمتى ما كانت الأسهم التي يحتويها هذا الصندوق تخصُّ مؤسسات مالية أو شركات أو مصانع أو نشاطات خدمية مباحة فالتعامل في هذه الأسهم من خلال هذه الصناديق يكون جائزًا شرعًا.',
    locator: 'الجواب (فتوى رقم 3397)',
  }),
  Object.freeze({
    id: 'sharia:ifta-4001-gold-installments', sourceId: 'ifta-fatwa-4001', checkedAt: '2026-12-09',
    summary: 'دار الإفتاء المصرية: شراء الذهب المصوغ وبيعه بثمن مؤجل كله أو بعضه جائز عندها، وكمان استبدال الذهب الجديد بالقديم مع دفع المصنعية، بشرط إن الصياغة نفسها مش محرمة. الفتوى عن المصوغات بس، وده مختلف عن قرار مجمع الفقه، وميزان ماشي على التقابض الفوري في كل الذهب.',
    quote: 'وهذا كله بشرط أن لا تكون الصياغة مُحَرَّمة كالمشغولات الذهبية التي من شأنها أن لا يلبسها إلا الذكور مِن غير أن تكون لهم رخصة فيها. … فإنه لا مانع شرعًا من شراء الذهب المصوغ وبيعه بثمنٍ: كلّه أو بعضه آجلٌ، كما يجوز استبدال الذهب الجديد منه بالقديم مع دفع ثمن الصناعة',
    locator: 'الجواب: التفاصيل والفقرة الختامية «وبناءً على ما سبق» (فتوى رقم 4001)',
  }),
  Object.freeze({
    id: 'sharia:ifta-5018-gold-online', sourceId: 'ifta-fatwa-5018', checkedAt: '2026-12-09',
    summary: 'دار الإفتاء المصرية: شراء الذهب والفضة أونلاين جائز عندها، لأن شرط الحلول والتقابض ما بيجريش في الذهب المصوغ اللي دخلته الصناعة. الفتوى عن المصوغات ومش بتقول إن السبائك أو العملات الذهب ينفع تتشري بتسليم مؤجل، وميزان ماشي على التقابض الفوري.',
    quote: 'لا مانعَ منه شرعًا؛ وذلك لأنَّ الحلولَ والتقابُضَ المشروطَيْنِ في بيْع الذهب والفضَّة لا يجْريان في الذهب المصوغ، أي: الذي دخلته الصناعة',
    locator: 'الجواب (فتوى رقم 5018)',
  }),
  Object.freeze({
    id: 'sharia:ifta-5075-margin', sourceId: 'ifta-fatwa-5075', checkedAt: '2026-12-09',
    summary: 'دار الإفتاء المصرية: العقد اللي ورد في السؤال (شركة وساطة في البورصة بتموّل جزء من ثمن الأسهم اللي العميل عايز يشتريها مقابل ضمانات منه زي رهن سندات أو أسهم، وبتشترط عليه ربح معيّن: عمولة على البيع والشراء أو نسبة كل شهر) اتكيّف عندها كعقد تمويل جائز. ده مختلف عن موقف معيار أيوفي للأوراق المالية وقرار مجمع الفقه عن الأسواق المالية في الشراء بالهامش، وميزان مش بيقترح الشراء بالهامش.',
    quote: 'اتفاقٍ بين العميل وشركة الوساطة العاملة في البورصة المصرية على حجم التمويل وفق جزءٍ من ثمن الأسهم التي يريد شراءها، وتحصلُ الشركة على كافَّة الضمانات من العميل كرهن سندات أو أسهم أخرى أو حسابات بنكية لأموال مملوكة له لضمان أموالها … وتَشترطُ الشركةُ على العميل ربحًا معينًا على إحدى طريقتين: إما 2,5% عمولات بيع وشراء، أو 1,5% يدفعها العميل كلَّ شهر لشركة الوساطة حتى انتهاء المعاملة. … العقد الوارد بالسؤال وهو "عقد توفير تمويل شراء أوراق مالية بالهامش" يُكَيَّف شرعًا على أنه عقدُ تمويلٍ بين شركة الوساطة العاملة في البورصة المصرية والعميل، وهو من العقود الجائزة شرعًا',
    locator: 'السؤال (شروط العقد) والجواب (فتوى رقم 5075)',
  }),
  Object.freeze({
    id: 'sharia:ifta-8767-zakah-shares', sourceId: 'ifta-fatwa-8767', checkedAt: '2026-12-09',
    summary: 'دار الإفتاء المصرية: لو الأسهم مش تجارية (زي أسهم الشركات الخدمية والإنتاجية والصناعية) ومش شاريها للتجارة، مفيش زكاة على أصل السهم، والزكاة ربع العشر على الربح بس لو بلغ النصاب وعدّى عليه حول من قبضه. ولو الشركة تجارية أو اشتريت السهم علشان تبيعه لما يغلى، بيتزكّى زي عروض التجارة بقيمته السوقية آخر الحول مع الأرباح وبعد خصم الديون. ده مختلف عن معيار أيوفي للزكاة وقرار مجمع الفقه 121 اللي بيوجبوا الزكاة على نصيب السهم من الأموال الزكوية لما الشركة يبقى عندها.',
    quote: 'فإن كانت في شركة تجارية أصالة، أو غير تجارية واشتراها المساهم متربصًا بها غلاء الأسعار ليبيعها، زُكيت حينئذ زكاة عروض التجارة، بحساب قيمتها السوقية في نهاية الحول، مع إضافة الأرباح إن وجدت، وخصم الديون إن كان ثمة ديون، ثم إخراج ربع العشر (2.5%)، وإن كانت الأسهم غير تجارية كالأسهم الخدمية والإنتاجية والصناعية ولم يشترها صاحبها بغرض التجارة فيها، فلا زكاة في أصل السهم، وإنما تجب الزكاة في ربحها فقط بنسبة ربع العشر، إذا بلغ الربح النصاب وحال عليه الحول من يوم قبض الربح.',
    locator: 'الجواب (فتوى رقم 8767)',
  }),
  Object.freeze({
    id: 'sharia:ifta-8848-jewelry-zakat', sourceId: 'ifta-fatwa-8848', checkedAt: '2026-12-10',
    summary: 'دار الإفتاء المصرية: في الذهب والفضة اللي الست بتتخذه للزينة رأيين: الحنفية، ومعاهم قول للإمام الشافعي ورواية عن الإمام أحمد، بيوجبوا فيه الزكاة، وأبو حنيفة بيقول إن الحُلي اللي يبلغ النصاب فيه زكاة. وجمهور الفقهاء من المالكية والشافعية في الأظهر والحنابلة في ظاهر المذهب بيقولوا مفيش فيه زكاة. والمختار للفتوى عندها إن مفيش زكاة في حُلي الست اللي متاخد للزينة، ولو اتاخد للتجارة أو لمجرد الادخار أو للاستثمار ففيه زكاة لو بلغ النصاب. ميزان بيذكر الرأيين ومين بيقول بكل واحد، وافتراضيه إن الحُلي الشخصي مفيهوش زكاة، وتقدر تختار الرأي التاني من الإعدادات.',
    quote: 'أما ما كان من الذهب والفضة وتتخذه المرأة للتزين والتجمل به، فقد تعددت كلمة الفقهاء بين موجِب للزكاة فيه وغير موجِب، وممن ذهب إلى وجوب الزكاة فيه: الحنفية، وقول للإمام الشافعي، ورواية عن الإمام أحمد … وقال أبو حنيفة: ليس من ذهب ولا فضة حلي ولا غيره يبلغ ما يجب فيه الزكاة إلا وجب فيه الزكاة … بينما ذهب جمهور الفقهاء من المالكية، والشافعية في الأظهر، والحنابلة في ظاهر المذهب، إلى عدم وجوب الزكاة فيه … المختار للفتوى هو: عدم وجوب الزكاة في حلي المرأة المتخذ بقصد الزينة … فإذا اتخذ الحلي من أجل التجارة أو محض الادخار أو الاستثمار وجبت فيه الزكاة إذا بلغ النصاب الشرعي',
    locator: 'التفاصيل: «حكم زكاة الذهب والفضة الذي تتخذه المرأة للزينة» و«المختار للفتوى في حكم زكاة الذهب المتخذ للزينة» (فتوى رقم 8848)',
  }),
  Object.freeze({
    id: 'sharia:ifta-6851-trade-goods-mutarabbis', sourceId: 'ifta-fatwa-6851', checkedAt: '2026-12-10',
    summary: 'دار الإفتاء المصرية: التاجر المتربّص هو اللي بيشتري السلعة ويحبسها عن البيع لحد ما السوق يعلى، والعلماء اختلفوا فيه: الجمهور من الحنفية والشافعية والحنابلة شايفين إن عليه الزكاة كل سنة بقيمتها حتى لو ما اتباعتش (وده قول بعض المالكية كمان)، والمالكية شايفين إن مفيش عليه زكاة إلا بعد البيع، ولما يبيع يزكّي عن سنة واحدة بس ولو فضلت عنده أكتر من سنة. والدار اختارت للفتوى رأي المالكية في الفتوى دي، وكانت عن أسهم بيشتريها صاحبها ويستنى سعرها يعلى. ده مختلف عن قاعدة ميزان: ميزان ماشي على رأي الجمهور وبيحسب زكاة العقار المشترى للتجارة كل حول بقيمته السوقية. وكمان فتواها 8767 بتقول إن السهم اللي اشتراه صاحبه مستني غلاء سعره عشان يبيعه بيتزكّى زكاة عروض التجارة بقيمته السوقية في نهاية الحول.',
    quote: 'يقول السائل: أنا رجل أضارب في أسهم بعض الشركات من خلال البورصة، وربما أشتري الأسهم وأنتظر فترة طويلة حتى يرتفع سعر الأسهم ثم أبيعها … الصورة المسئول عنها تُعْرَف في مصطلح الفقهاء بـ"التَّربُّص"، ويُقْصَد به: شراء السلعة ثم حبسها عن البيع انتظارًا لارتفاع السوق … إلا أنهم اختلفوا في هذا النوع من التجارة الذي لا يحصل النماء فيها إلَّا بمرور السنين، وهو ما يعرف بـ"التاجر المتربِّص". … فيرى الجمهور من الحنفية والشافعية والحنابلة: أنه يجب على هذا التاجر مع مرور كلّ حول إخراج زكاته –أي: زكاة العروض- ما دامت السِّلَع في ملكه وقد تملَّكها بنية التجارة، ولو أقامت عنده سنين، فلم يفرق الجمهور بين التاجر المدير والمحتكر، فمتى مَلَك التاجر السلعة وكان في نيته بيعها؛ فعليه الزكاة لكل سنة بقيمتها، وإن لم تُبَع بالفعل، وهذا قول بعض المالكية أيضًا. … بينما يرى المالكية أَنَّ التاجر الـمُتربِّص لا زكاة عليه في عروضه إلَّا بعد البيع، فإذا باعها زَكَّاها لسنة واحدة، ولو مكثت عنده أكثر من سنة … الذي نختاره للفتوى هو قول المالكية؛ فهو أقرب إلى قواعد الشريعة',
    locator: 'السؤال، والتفاصيل: «وقت إخراج زكاة عروض التجارة لمن ينتظر زيادة الربح عند البيع» و«المختار للفتوى في هذه المسألة» (فتوى رقم 6851)',
  }),
  Object.freeze({
    id: 'sharia:ifta-8087-gold-nisab-21', sourceId: 'ifta-fatwa-8087', checkedAt: '2026-12-10',
    summary: 'دار الإفتاء المصرية: في فتوى عن نصاب زكاة عروض التجارة قالت إن نصابها هو نصاب الذهب والفضة، وإن اللي عليه العمل في زماننا إن النصاب هو ما يعادل 85 جرام من الذهب غير المشغول عيار 21. وميزان بيحسب نصاب الذهب على كده افتراضيًا، بسعر جرام الذهب عيار 21 من غير مصنعية، وتقدر تختار من الإعدادات 85 جرام ذهب عيار 24 (ذهب خالص).',
    quote: 'ما هو نصاب زكاة عروض التجارة؟ … ونصابُ زكاة عُروض التِّجارةِ … هو نِصابُ الذَّهَبِ والفضَّةِ … والذي عليه العمل في زماننا: أن النصاب هو ما يعادل خمسة وثمانين جرامًا مِن الذهب غير المشغول عيار (21).',
    locator: 'السؤال، والجواب: الفقرة قبل الأخيرة (فتوى رقم 8087)',
  }),
  Object.freeze({
    id: 'sharia:ifta-8848-gold-nisab-21-or-equivalent', sourceId: 'ifta-fatwa-8848', checkedAt: '2026-12-10',
    summary: 'دار الإفتاء المصرية: الزكاة بتجب في الذهب اللي بتملكه لمجرد الادخار وحفظ المال أو للاستثمار لما يبلغ النصاب الشرعي، وهو 85 جرام من الذهب عيار 21 أو ما يساويه من العيارات التانية، ويعدّي عليه الحول العربي. ولو سعر عيار 21 مش مسجل، ميزان بيحسبه من سعر عيار 24 (سعر 24 × 21 ÷ 24)، ودي حسبة من ميزان.',
    quote: 'وإنما تجب الزكاة فيما تملكه من الذهب بقصد محض الادخار وحفظ المال أو الاستثمار، وذلك متى بلغ النصاب الشرعي -وهو خمسة وثمانون جرامًا من الذهب عيار واحد وعشرين أو ما يساويه من العيارات الأخرى- وحال عليه الحول العربي.',
    locator: 'الجواب: الفقرة الأولى، وتتكرر في الخلاصة (فتوى رقم 8848)',
  }),
]);

const ID_RE = /^[a-z0-9]+(?:[:-][a-z0-9]+)*$/;

const blank = (v) => typeof v !== 'string' || v.trim() === '';

/** The source with this id, or null. */
export function sourceById(id) {
  return SOURCES.find((s) => s.id === id) || null;
}

/** Unique sources for the given ids, in the order given; unknown ids are dropped. */
export function sourcesFor(ids) {
  const out = [];
  const seen = new Set();
  for (const id of Array.isArray(ids) ? ids : []) {
    if (seen.has(id)) continue;
    const s = sourceById(id);
    if (s) { seen.add(id); out.push(s); }
  }
  return out;
}

/** The claim with this id, or null. */
export function claimById(id) {
  return CLAIMS.find((c) => c.id === id) || null;
}

/** Unique source ids of the known claims, in order. */
export function sourceIdsForClaims(claimIds) {
  const out = [];
  for (const id of Array.isArray(claimIds) ? claimIds : []) {
    const c = claimById(id);
    if (c && !out.includes(c.sourceId)) out.push(c.sourceId);
  }
  return out;
}

/** Error messages for a registry; [] when valid. */
export function validateRegistry(sources = SOURCES, claims = CLAIMS) {
  const errors = [];
  const srcIds = new Set();
  for (const s of sources || []) {
    const id = s && s.id;
    const tag = `source ${String(id)}`;
    if (!s || typeof id !== 'string' || !ID_RE.test(id)) errors.push(`${tag}: bad id format`);
    if (srcIds.has(id)) errors.push(`${tag}: duplicate id`);
    srcIds.add(id);
    if (!s) continue;
    if (!Object.prototype.hasOwnProperty.call(SOURCE_KINDS, s.kind)) errors.push(`${tag}: unknown kind ${String(s.kind)}`);
    if (typeof s.url !== 'string' || !s.url.startsWith('https://')) errors.push(`${tag}: url must start with https://`);
    for (const k of ['name', 'publisher', 'title']) if (blank(s[k])) errors.push(`${tag}: empty ${k}`);
    if (s.year !== null && s.year !== undefined && !(Number.isInteger(s.year) && s.year >= 1900 && s.year <= 2100)) {
      errors.push(`${tag}: year must be an integer from 1900 to 2100 or null`);
    }
    if (s.lang !== undefined && s.lang !== 'ar' && s.lang !== 'en') errors.push(`${tag}: lang must be 'ar' or 'en'`);
    if (!isValidISO(s.checkedAt)) errors.push(`${tag}: invalid checkedAt`);
  }
  const claimIds = new Set();
  const backed = new Set();
  for (const c of claims || []) {
    const id = c && c.id;
    const tag = `claim ${String(id)}`;
    if (!c || typeof id !== 'string' || !ID_RE.test(id)) errors.push(`${tag}: bad id format`);
    if (claimIds.has(id)) errors.push(`${tag}: duplicate id`);
    claimIds.add(id);
    if (!c) continue;
    if (!srcIds.has(c.sourceId)) errors.push(`${tag}: unknown sourceId ${String(c.sourceId)}`);
    else backed.add(c.sourceId);
    if (blank(c.quote)) errors.push(`${tag}: empty quote`);
    if (blank(c.summary)) errors.push(`${tag}: empty summary`);
    if (!isValidISO(c.checkedAt)) errors.push(`${tag}: invalid checkedAt`);
  }
  for (const s of sources || []) {
    if (s && srcIds.has(s.id) && !backed.has(s.id)) errors.push(`source ${String(s.id)}: has no claim`);
  }
  return errors;
}
