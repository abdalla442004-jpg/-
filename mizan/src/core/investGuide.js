// Investment guide (SPEC §15.2): the Arabic tips on the advice screen's learn tab, plus the shared labels and notes.
// Copy rules (tested in tests/unit/investGuide.test.js):
// - Every Mizan number is a {placeholder} that renderGuideText fills from INVEST_DEFAULTS, HORIZONS and settings, so
//   the copy and the code never disagree. A digit written in the copy is a source's number: it appears only in a tip
//   that cites the claim whose quote holds it.
// - A tip names an outside body only when it cites a source of that body (sourceIds). provenance 'source' means the
//   cited quotes support the whole tip; a tip with another provenance may still cite claims as references.
// - Returns are "متوقع"; "مضمون" only negated or inside «…». No company, fund, bank or product is recommended.
import { INVEST_DEFAULTS } from './investDefaults.js';
import { sourceIdsForClaims } from './sources.js';
import { HORIZONS, DEFAULT_SETTINGS } from './constants.js';
import { formatNumber, formatMoney } from './money.js';

export const PROVENANCE_LABELS = Object.freeze({
  source: 'المصدر',
  data: 'محسوبة من بياناتك',
  mizan_default: 'افتراض من ميزان',
  mizan_rule: 'من قواعد ميزان الشرعية',
  mizan_guidance: 'نصيحة عامة من ميزان',
});

// Shown next to the sources: some advice is sourced, the rest is labelled as Mizan's calculation, default or rule.
export const SOURCES_PENDING_NOTE = 'مش كل النصايح ليها مصدر لسه. اللي عليها «المصدر» مربوطة بنص منقول حرفيًا من صفحة '
  + 'الجهة نفسها، وتقدر تفتح الرابط وتتأكد بنفسك. والباقي يا إما محسوب من بياناتك، يا إما افتراض أو قاعدة من ميزان، '
  + 'ومكتوب جنبه ده. وده كله مش فتوى ولا استشارة مالية مرخّصة.';

export const ADVICE_DISCLAIMER = 'ميزان أداة تنظيم وحساب، مش جهة فتوى ولا مستشار مالي مرخّص. العوائد متوقعة ومش '
  + 'مضمونة، والقرار في الآخر قرارك. في حالتك الخاصة اسأل عالم تثق فيه.';

const freezeAction = (a) => Object.freeze({ ...a, ...(a.params ? { params: Object.freeze({ ...a.params }) } : {}) });

/** A frozen tip; sourceIds always follow the claims. */
function tip({ id, title, body, provenance, claimIds = [], defaultsUsed, settingsUsed, action }) {
  const t = {
    id, title, body, provenance,
    claimIds: Object.freeze([...claimIds]),
    sourceIds: Object.freeze(sourceIdsForClaims(claimIds)),
  };
  if (defaultsUsed) t.defaultsUsed = Object.freeze([...defaultsUsed]);
  if (settingsUsed) t.settingsUsed = Object.freeze([...settingsUsed]);
  if (action) t.action = freezeAction(action);
  return Object.freeze(t);
}

const section = (id, title, icon, intro, tips) => Object.freeze({ id, title, icon, intro, tips: Object.freeze(tips) });

const BALANCE = { label: 'افتح وازن', route: 'advice', params: { tab: 'balance' } };
const LEARN_PROHIBITED = { label: 'الممنوع وبدائله', route: 'learn' };

export const INVEST_GUIDE = Object.freeze([
  section('before', 'قبل ما تستثمر', 'wallet',
    'قبل ما تحط فلوس في استثمار طويل، اتأكد إن الأساس سليم: مصاريفك مغطاة، وطوارئك جاهزة، ومفيش عليك دين بفايدة ولا زكاة متأخرة.', [
      tip({
        id: 'before-liquidity',
        title: 'سيولة الشهر الأول',
        body: 'سيب في حسابك اللي يكفي مصاريفك لحد القبض الجاي، ومعاه أي التزامات قريبة زي قسط أو فاتورة. ميزان بيحسب '
          + 'المبلغ ده من بياناتك ومن إعدادات الدخل والمصاريف، واللي يزيد عنه بس هو اللي يروح للطوارئ والاستثمار.',
        provenance: 'mizan_default',
        action: { label: 'افتح الخطة', route: 'plan' },
      }),
      tip({
        id: 'before-emergency',
        title: 'صندوق الطوارئ قبل الاستثمار',
        body: 'قبل الاستثمار الطويل جهّز صندوق طوارئ يكفي مصاريف {emergencyMonths} شهور، وخلّيه في مكان سائل قليل '
          + 'المخاطرة زي حساب توفير إسلامي أو صندوق نقدي متوافق مع الشريعة. FINRA الأمريكية بتعتبر مدخرات من تلات لست '
          + 'شهور هدف كويس وأي مبلغ تقدر عليه مفيد، وبتنصح تحطها في مكان آمن ما فيهوش مخاطرة استثمار وتقدر تسحب منه '
          + 'فورًا. ميزان بيستخدم {emergencyMonths} شهور، وتقدر تغيّرها من الإعدادات.',
        provenance: 'mizan_default',
        claimIds: ['portfolio:finra-emergency-fund-months', 'portfolio:finra-emergency-fund-liquid'],
        settingsUsed: ['emergencyMonths'],
        action: { label: 'عدّل شهور الطوارئ', route: 'settings', params: { section: 'liquidity' } },
      }),
      tip({
        id: 'before-interest-debt',
        title: 'الدين اللي بفايدة يتسدّ الأول',
        body: 'الدين اللي عليه فايدة ربا، وتكلفته أكيدة كل شهر، أما عائد الاستثمار فمتوقع بس. علشان كده ميزان بيحط '
          + 'سداده قبل أي استثمار جديد. وFINRA الأمريكية كمان بتقول إن سداد الديون عالية الفايدة من أحسن الطرق لتقوية '
          + 'وضعك المالي، وإن اللي بتوفّره ممكن يزيد عن متوسط عوائد أغلب الاستثمارات.',
        provenance: 'mizan_rule',
        claimIds: ['portfolio:finra-high-cost-debt-first'],
        action: { label: 'افتح الديون', route: 'debts' },
      }),
      tip({
        id: 'before-soon-money',
        title: 'الفلوس اللي محتاجها قريب',
        body: 'الفلوس اللي هتحتاجها خلال {shortHorizonMonths} شهر الأحسن ما تدخلش في حاجة سعرها بيتحرك زي الأسهم أو '
          + 'الذهب، واللي هتحتاجها خلال {mediumHorizonMonths} شهر بلاش تحط فيها أسهم أو مشروعات. FINRA الأمريكية بتقول '
          + 'إن لو مدتك قصيرة غالبًا مش هتحب قيمة حسابك تنزل جامد وقت ما تيجي تسحب، وإن الأحسن تفكّر في سيولة استثماراتك '
          + 'مع إمتى هتحتاج الفلوس. المدد دي افتراضات من ميزان، لأن FINRA ما حددتش أرقام.',
        provenance: 'mizan_default',
        claimIds: ['portfolio:finra-horizon-more-risk'],
        defaultsUsed: ['soonMoneyMaxRisk'],
        action: { label: 'افتح الأهداف', route: 'goals' },
      }),
      tip({
        id: 'before-zakat-purify',
        title: 'الزكاة والتطهير قبل أي استثمار جديد',
        body: 'لو عليك زكاة مستحقة أخرجها الأول، ولو وصلك فلوس محتاجة تطهير (فايدة بنك أو نصيب غير حلال من أرباح أسهم) '
          + 'طلّعها، وبعدين استثمر اللي يفضل، لأن الفلوس دي مش من حقك تستثمرها. ومعيار أيوفي للأوراق المالية بيقول إن '
          + 'الجزء المحرم من دخل السهم ما ينفعش يتنفع بيه بأي شكل ولا بحيلة، حتى في دفع الضرايب.',
        provenance: 'mizan_rule',
        claimIds: ['sharia:aaoifi-ss21-purification'],
        action: { label: 'افتح الزكاة', route: 'zakat' },
      }),
      tip({
        id: 'before-risk-profile',
        title: 'اعرف ملفك الاستثماري',
        body: 'جاوب على أسئلة ملفك الاستثماري علشان التوزيع المستهدف يناسب سنك ومدة استثمارك وقد إيه تستحمل نزول '
          + 'الأسعار. FINRA الأمريكية بتقول إن توزيع أصولك بيعتمد على قدرتك على تحمّل المخاطرة وعلى مدة استثمارك، وإن '
          + 'اللي تقدر تتحمّله ماليًا مش لازم يبقى هو اللي ترتاح له نفسيًا. ولحد ما تجاوب، ميزان شغال بملف افتراضي.',
        provenance: 'mizan_guidance',
        claimIds: ['portfolio:finra-risk-tolerance-definition', 'portfolio:finra-allocation-horizon'],
        action: { label: 'جاوب على الأسئلة', route: 'settings', params: { section: 'investing' } },
      }),
    ]),

  section('build', 'ابني محفظتك', 'pie',
    'المحفظة الكويسة متنوعة، وتكاليفها معروفة، ومع جهات مرخّصة. وكل ده جوه الاستثمارات الحلال بس.', [
      tip({
        id: 'build-diversify',
        title: 'نوّع وما تحطش كل فلوسك في مكان واحد',
        body: 'وزّع فلوسك على أكتر من نوع أصول، وجوه كل نوع على أكتر من استثمار، وما تحطش كل فلوسك في شركة واحدة. '
          + 'FINRA الأمريكية بتعرّف التنويع بإنه توزيع استثماراتك بين أنواع الأصول المختلفة وجوه كل نوع. وبتحذّر من '
          + '«مخاطر التركّز»: إن الخسارة ممكن تكبر لما جزء كبير من فلوسك يبقى في استثمار واحد أو نوع أصول واحد أو قطاع '
          + 'واحد من السوق.',
        provenance: 'source',
        claimIds: ['portfolio:finra-diversification-definition', 'portfolio:finra-concentration-risk-definition'],
        action: { label: 'شوف توزيعك', route: 'advice', params: { tab: 'balance' } },
      }),
      tip({
        id: 'build-profile',
        title: 'توزيعك المستهدف',
        body: 'التوزيع المستهدف بييجي من ملفك الاستثماري أو من توزيع مخصص تختاره بنفسك. النسب الجاهزة في كل ملف '
          + 'افتراضات من ميزان، مش توصية من أي جهة، وتقدر تعدّلها من الإعدادات. وفلوس الأهداف القريبة ليها توزيع أهدى '
          + 'حسب مدتها، وFINRA الأمريكية كمان بتقول إن ممكن يبقى لكل حساب أو هدف توزيع مختلف حسب إمتى هتحتاج فلوسه.',
        provenance: 'mizan_default',
        claimIds: ['portfolio:finra-allocation-horizon'],
        action: { label: 'عدّل التوزيع', route: 'settings', params: { section: 'investing' } },
      }),
      tip({
        id: 'build-costs',
        title: 'اسأل عن الرسوم وقارن',
        body: 'FINRA الأمريكية بتنصح تسأل وتقارن قبل ما تختار أي استثمار: بيتكلف قد إيه في الشراء والاحتفاظ والبيع، زي عمولات '
          + 'الشراء والبيع والمصاريف السنوية لإدارة الصناديق. وبتقول إن فرق صغير في نسبة الرسوم ممكن ياكل جزء كبير من عائدك '
          + 'مع الوقت، وصفحتها بتنقل مثال توضيحي بالدولار: رسوم 1% في السنة لمدة 20 سنة على استثمار 100,000 دولار بيكسب 4% '
          + 'تكلفتها 28,000 دولار. وVanguard (شركة صناديق أمريكية) بتقول إن التكاليف بتتراكم مع الوقت، وإنها حاجة في إيدك '
          + 'تتحكم فيها وتقللها.',
        provenance: 'source',
        claimIds: ['portfolio:finra-fees-compound', 'portfolio:vanguard-cost-compounds'],
      }),
      tip({
        id: 'build-licensed',
        title: 'اتعامل مع جهات مرخّصة بس',
        body: 'اتعامل بس مع جهات مرخّصة، واتأكد من الترخيص بنفسك قبل ما تدفع أي مبلغ. في مصر تقدر تدوّر باسم الجهة أو '
          + 'نوع نشاطها على موقع الهيئة العامة للرقابة المالية، وراجع «القائمة السلبية» اللي فيها كيانات ومواقع وصفحات '
          + 'غير مرخّصة. وفي السعودية هيئة السوق المالية بتطلب التعامل في الأوراق المالية مع المرخّص لهم منها بس، '
          + 'وقايمتهم على موقعها. واحذر من اللي بينتحل اسم شركة حقيقية علشان يبان مرخّص.',
        provenance: 'source',
        claimIds: [
          'local:fra-verify-licence-negative-list', 'local:fra-negative-list-licensed-registry-2025',
          'local:cma-deal-only-authorised', 'local:cma-unlicensed-social-media', 'portfolio:finra-check-registration',
        ],
      }),
      tip({
        id: 'build-expected',
        title: 'العائد متوقع مش مضمون',
        body: 'أي عائد بتشوفه في ميزان متوقع ومش مضمون، حتى لو الجهة كاتبة نسبة. في المضاربة والمشاركة والصكوك أنت شريك في '
          + 'الربح والخسارة، وقرار مجمع الفقه الإسلامي الدولي عن الصكوك بيقول إن مدير الصكوك ما بيضمنش قيمتها إلا لو تعدّى أو '
          + 'قصّر. ومعيار أيوفي لصكوك الاستثمار بيقول إن حامل الصك بيتحمّل الخسارة على قد حصته، وإن نشرة الإصدار ما ينفعش '
          + 'تقول إن المُصدِر بيضمن نسبة ربح ثابتة.',
        provenance: 'mizan_rule',
        claimIds: ['sharia:iifa-178-sukuk', 'sharia:aaoifi-ss17-sukuk-vs-bonds'],
      }),
    ]),

  section('manage', 'إدارة المحفظة', 'refresh',
    'بعد ما تبني محفظتك، أهم شغلك إنك ترجّعها لتوزيعها المستهدف من وقت للتاني، وتكمّل استثمار بانتظام من غير ما تتوتر مع كل حركة في السوق.', [
      tip({
        id: 'manage-band',
        title: 'إمتى تعيد التوازن',
        body: 'ميزان بيقترح تعيد التوازن لما فئة تبعد عن نسبتها المستهدفة بأكتر من {rebalanceBandPct} نقطة، والحد ده افتراض من '
          + 'ميزان مش رقم من أي جهة. أبحاث Vanguard على صناديق تقاعد بتتراقب يوميًا لقت إن إعادة التوازن عند حد انحراف متوقع '
          + 'تدّي عائد سنوي أعلى من إعادة التوازن في مواعيد ثابتة، لأن تكاليف التداول بتقل، والنتيجة دي لمحفظة فيها 60% أسهم '
          + 'و40% سندات. وFINRA الأمريكية بتقول إن مفيش موعد رسمي، وممكن تشوف محتاج تعيد التوازن ولا لأ مرة في السنة.',
        provenance: 'mizan_default',
        claimIds: ['portfolio:vanguard-threshold-vs-calendar', 'portfolio:finra-rebalancing-annual-and-methods'],
        defaultsUsed: ['rebalanceBandPct'],
        action: BALANCE,
      }),
      tip({
        id: 'manage-new-money',
        title: 'وازن بالفلوس الجديدة الأول',
        body: 'أسهل طريقة ترجّع بيها التوازن إنك توجّه الفلوس الجديدة للفئات الناقصة. البيع آخر حل، وميزان مش هيقترحه '
          + 'غير لو وافقت، وبيبيع لحد المستهدف بس. وFINRA الأمريكية بتذكر توجيه الفلوس الجديدة للفئات المتأخرة كطريقة '
          + 'لإعادة التوازن، وبتقول إن بعض الناس بيرتاحوا للطرق اللي من غير بيع لأنه صعب عليهم يبيعوا استثمارات كسبانة.',
        provenance: 'mizan_default',
        claimIds: ['portfolio:finra-rebalancing-annual-and-methods'],
        action: BALANCE,
      }),
      tip({
        id: 'manage-monthly',
        title: 'استثمر مبلغ ثابت كل شهر',
        body: 'استثمر مبلغ ثابت كل شهر من اللي بتوفّره أول ما القبض ينزل، ولو لسه مش عارف تبدأ بكام ميزان بيقترح '
          + '{savingsTargetPct}% من دخلك. FINRA الأمريكية بتشرح إن الطريقة دي معناها تستثمر أجزاء متساوية على فترات منتظمة '
          + 'مهما كان حال السوق، وإنها بتشيل جزء من العاطفة من القرار، وإن عيبها (عائد أقل من استثمار المبلغ مرة واحدة) ما '
          + 'بينطبقش لما بتستثمر الفلوس أول ما تكسبها. ولو معاك مبلغ كبير مرة واحدة، أبحاث Vanguard على بيانات تاريخية '
          + 'ومحاكاة لأسواق عالمية (مش للسوق المصري أو السعودي لوحده) لقت إن استثماره مرة واحدة غلب الاستثمار على دفعات في '
          + 'حوالي تلتين المرات، وبتقول إن المستثمر بيستفيد لما ما يأخّرش استثمار الفلوس أول ما تبقى متاحة، وده مش وعد '
          + 'بالمستقبل.',
        provenance: 'mizan_guidance',
        claimIds: ['portfolio:finra-dca-regular-investing', 'portfolio:vanguard-lump-sum-vs-dca'],
        settingsUsed: ['savingsTargetPct'],
        action: { label: 'افتح الخطة', route: 'plan' },
      }),
      tip({
        id: 'manage-concentration',
        title: 'خلي بالك من التركيز',
        body: 'ميزان بينبّهك لو شركة واحدة عدّت {singleHoldingMaxPct}% من استثماراتك، أو لو فئة واحدة سعرها بيتحرك عدّت '
          + '{volatileClassMaxPct}%، ودي افتراضات من ميزان مش قواعد. FINRA الأمريكية بتقول إن مفيش نسبة واحدة تناسب كل '
          + 'المستثمرين، وبتنقل إن بعض الخبراء بيوصوا ما يزيدش السهم الواحد عن 10% من استثماراتك، وإن ده ممكن يبقى كتير '
          + 'حسب أهدافك وظروفك.',
        provenance: 'mizan_default',
        claimIds: ['portfolio:finra-concentration-risk-definition', 'portfolio:finra-single-stock-10pct'],
        defaultsUsed: ['singleHoldingMaxPct', 'volatileClassMaxPct'],
        action: BALANCE,
      }),
      tip({
        id: 'manage-review',
        title: 'راجع محفظتك بانتظام',
        body: 'راجع محفظتك مرة كل {reviewEveryMonths} شهر، وأحسن وقت ميعاد الزكاة لأنك كده كده بتحسب كل حاجة، وكمان كل '
          + 'ما تضيف فلوس جديدة. FINRA الأمريكية بتقول إن مفيش موعد رسمي لإعادة التوازن، وممكن تبص عليها مرة في السنة '
          + 'ضمن مراجعة سنوية لاستثماراتك. وبين المراجعات، ما تاخدش قرارات متسرعة لما السوق يتقلب.',
        provenance: 'mizan_default',
        claimIds: ['portfolio:finra-rebalancing-annual-and-methods', 'portfolio:finra-stay-the-course-volatility'],
        defaultsUsed: ['reviewEveryMonths'],
        action: { label: 'خطتك الاستثمارية', route: 'advice', params: { tab: 'policy' } },
      }),
    ]),

  section('sharia', 'الضوابط الشرعية', 'book',
    'ميزان بيمشي على قواعد شرعية واضحة، ولما المصادر اللي راجعها تختلف بيذكر الرأيين وبيقول ماشي على أنهي واحد وليه. ده تنظيم وحساب مش فتوى.', [
      tip({
        id: 'sharia-no-riba',
        title: 'بعيد عن الربا',
        body: 'ميزان ما بيقترحش أي حاجة قايمة على فايدة: ودايع وشهادات بعائد ثابت، أو سندات، أو أذون خزانة، أو قروض '
          + 'بفايدة. معيار أيوفي للأوراق المالية بيمنع إصدار وتداول السندات اللي بتشترط رد القرض بزيادة، سواء كانت خاصة '
          + 'أو عامة أو حكومية، وبيقول إن البديل الشرعي صكوك الاستثمار. وقرار مجمع الفقه الإسلامي الدولي عن الصكوك '
          + 'بيمنع كمان إصدار وتداول السندات اللي بتمثل دين بفايدة.',
        provenance: 'mizan_rule',
        claimIds: ['sharia:aaoifi-ss21-bonds-prohibited', 'sharia:iifa-178-sukuk'],
        action: LEARN_PROHIBITED,
      }),
      tip({
        id: 'sharia-prohibited',
        title: 'عقود ممنوعة والتقابض في الذهب والعملات',
        body: 'ميزان ما بيقترحش الشراء بالهامش ولا البيع على المكشوف ولا الخيارات ولا العقود المستقبلية: معيار أيوفي للأوراق '
          + 'المالية بيمنعها كلها، وقرار مجمع الفقه الإسلامي الدولي عن الأسواق المالية بيمنع الهامش والبيع على المكشوف '
          + 'والخيارات. وفي الذهب والعملات، قرار المجمع عن تجارة الذهب اشترط التقابض في المجلس حتى لو الدفع بشيك مصدّق، '
          + 'وقراره عن الأسواق المالية ما بيجيزش بيع العملات وشراءها بتسليم مؤجل، وميزان ماشي على إن الذهب والعملات يتبادلوا '
          + 'يد بيد. دار الإفتاء المصرية ليها رأي تاني: أجازت عقد تمويل شراء بالهامش بالصورة اللي وردت في السؤال، وشراء الذهب '
          + 'المصوغ بالتقسيط أو أونلاين، وميزان ماشي على الرأي الأحوط اللي في المعيار وقرارات المجمع، ولو حالتك محتاجة اسأل '
          + 'عالم تثق فيه.',
        provenance: 'mizan_rule',
        claimIds: [
          'sharia:aaoifi-ss21-margin-short-sale-derivatives', 'sharia:iifa-63-default-prohibition-and-trading-bans',
          'sharia:iifa-84-gold-possession', 'sharia:ifta-5075-margin', 'local:dar-alifta-gold-fatwa-820',
          'sharia:ifta-4001-gold-installments', 'sharia:ifta-5018-gold-online',
        ],
        action: LEARN_PROHIBITED,
      }),
      tip({
        id: 'sharia-stocks',
        title: 'فحص الأسهم',
        body: 'السهم بيتفحص على نشاط الشركة الأساسي وعلى نسبها المالية، ومعيار أيوفي للأوراق المالية بيستثنيه من المنع لو '
          + 'القروض بفايدة ما تزيدش عن 30% من القيمة السوقية للشركة، والودايع بفايدة ما تزيدش عن 30%، والدخل المحرم ما يزيدش '
          + 'عن 5% من إجمالي دخلها. أداة الفحص في ميزان بتبدأ بـ {screenDebtPct}/{screenDepositsPct}/{screenIncomePct}% '
          + '(والنسبة اللي تساوي الحد بتعدّي)، وتقدر تغيّر النسب والمقام منها. الطرق بتختلف: قرار مجمع الفقه الإسلامي الدولي '
          + 'عن الأسواق المالية أشد وما حددش في نصه نسب مسموحة (وحاشيته بتحيل لقرارين تانيين ميزان ما راجعهمش)، ودار الإفتاء '
          + 'المصرية أجازت أسهم الشركات اللي نشاطها حلال بقصد المشاركة من غير ما تحدد نسب، ومنهجية مؤشرات MSCI الإسلامية '
          + '(منهجية مؤشر مش فتوى) بتستخدم مقام تاني زي إجمالي الأصول. ميزان ماشي على نسب المعيار لأنها ضوابط واضحة بتتحسب '
          + 'بالأرقام، ولو محتار اسأل عالم تثق فيه.',
        provenance: 'mizan_default',
        claimIds: [
          'sharia:aaoifi-ss21-screening-thresholds', 'sharia:iifa-63-default-prohibition-and-trading-bans',
          'sharia:ifta-3397-bourse-shares', 'sharia:msci-islamic-screening-ratios',
        ],
        defaultsUsed: ['screen'],
        action: { label: 'افحص سهم', route: 'advice', params: { tab: 'screen' } },
      }),
      tip({
        id: 'sharia-purify',
        title: 'تطهير أرباح الأسهم',
        body: 'لو الشركة ليها إيراد صغير من نشاط مش حلال، ميزان بيحسب التطهير كنسبة من التوزيعات اللي تاخدها، ودي طريقة أبسط '
          + 'من طريقة معيار أيوفي للأوراق المالية: المعيار بيحسب نصيب السهم من الدخل المحرم للشركة في عدد أسهمك آخر الفترة '
          + 'المالية، حتى لو الشركة ما وزّعتش أرباح، ودي محتاجة رقم الدخل المحرم من قوائمها. والمعيار ما اتكلمش عن تطهير '
          + 'الأرباح الرأسمالية، فميزان سايبه اختيار في الإعدادات، ولو محتار اسأل عالم تثق فيه.',
        provenance: 'mizan_rule',
        claimIds: ['sharia:aaoifi-ss21-purification'],
        settingsUsed: ['purifyCapitalGains'],
        action: { label: 'إعدادات التطهير', route: 'settings', params: { section: 'zakat' } },
      }),
      tip({
        id: 'sharia-certificates',
        title: 'الشهادات البنكية بعائد ثابت',
        body: 'الشهادات والودايع البنكية بعائد ثابت متحدد مسبقًا مسألة فيها خلاف معروف بين العلماء المعاصرين. ميزان ما '
          + 'بيقترحهاش، لأن قاعدته إنه ما يقترحش أي عائد ثابت متحدد مسبقًا، وبيقترح بدايل بعائد متوقع زي الشهادات والودايع '
          + 'الإسلامية. ولو عندك شهادات فعلًا أو حالتك محتاجة، اسأل عالم تثق فيه.',
        provenance: 'mizan_rule',
        action: { label: 'الاستثمار الحلال', route: 'learn' },
      }),
      tip({
        id: 'sharia-not-fatwa',
        title: 'ميزان مش جهة فتوى',
        body: 'ميزان بينظّم فلوسك ويحسب، وبيعرض الأحكام زي ما هي في المصادر اللي جنب كل نصيحة، لكنه مش جهة فتوى. ولما '
          + 'المصادر تختلف بنذكر الرأيين ونقول ميزان ماشي على أنهي واحد وليه. وفي حالتك الخاصة اسأل عالم تثق فيه.',
        provenance: 'mizan_rule',
        action: { label: 'الدليل الشرعي', route: 'learn' },
      }),
    ]),

  section('protect', 'احمِ نفسك', 'shield',
    'أغلب الخساير الكبيرة بتيجي من عروض شكلها حلو. شوية أسئلة بسيطة قبل ما تدفع بتحميك.', [
      tip({
        id: 'protect-guaranteed',
        title: 'احذر من «العائد المضمون»',
        body: 'خلي بالك جدًا من أي عرض بيقولك «عائد عالي مضمون». FINRA الأمريكية بتقول اشكّ في أي حد بيضمن أداء معيّن '
          + 'أو بيوعد بعائد كبير، لأن كل استثمار فيه درجة من المخاطرة، والأرباح الثابتة بشكل غريب مهما السوق اتحرك علامة '
          + 'تشكّ فيها. والهيئة العامة للرقابة المالية في مصر بتحذّر إن النصابين بيبدأوا بإعلانات بعوائد عالية وأرباح صغيرة '
          + 'وهمية في الأول، وساعات يرجّعوا رأس المال علشان تحط مبلغ أكبر أو تجيب ناس تانية.',
        provenance: 'source',
        claimIds: ['portfolio:finra-fraud-red-flags', 'local:fra-fraud-pattern-small-profits'],
      }),
      tip({
        id: 'protect-understand',
        title: 'افهم قبل ما تدفع',
        body: 'ما تحطش فلوسك في حاجة مش قادر تشرحها لنفسك ببساطة: هي إيه، ومخاطرها إيه، وبتكسب منين. FINRA الأمريكية '
          + 'بتقول إن لازم تفهم أي استثمار بتفكر فيه كويس، وإن المحترف الحقيقي يقدر يشرح بوضوح هو بيعمل إيه، فابعد عن '
          + 'اللي بيرجّع نجاح غير عادي لطريقة معقدة جدًا. وأي حد بيضغط عليك تقرر حالًا، ابعد عنه.',
        provenance: 'source',
        claimIds: ['portfolio:finra-fraud-red-flags'],
      }),
      tip({
        id: 'protect-records',
        title: 'احتفظ بالورق وسجّل كل حاجة',
        body: 'احتفظ بكل عقد وفاتورة وإيصال، وصوّر الورق المهم واحفظه في مكان آمن. وسجّل كل حركة في ميزان أول بأول، '
          + 'علشان حساب الزكاة والتطهير وتوزيع محفظتك يفضل مظبوط. ولو حصلت مشكلة مع أي جهة، الورق ده هو اللي هيحميك.',
        provenance: 'mizan_guidance',
        action: { label: 'سجّل حركة', route: 'transactions' },
      }),
    ]),

  section('egypt', 'لو فلوسك بالجنيه', 'coins',
    'اختيارات للفلوس اللي بالجنيه، من غير ترشيح لبنك أو شركة أو منتج بعينه. اسأل أي جهة عن هيئتها الشرعية وترخيصها قبل ما تتعامل.', [
      tip({
        id: 'egypt-options',
        title: 'اختيارات للفلوس اللي بالجنيه',
        body: 'للسيولة والطوارئ: حسابات التوفير الإسلامية والصناديق النقدية المتوافقة مع الشريعة. وللمدى الطويل: صناديق '
          + 'الأسهم المتوافقة، وصناديق الصكوك، والذهب يد بيد. قبل ما تتعامل مع أي جهة اسأل عن هيئتها الشرعية، ولو شركة '
          + 'صناديق أو وساطة أو منصة استثمار اتأكد من ترخيصها على موقع الهيئة العامة للرقابة المالية.',
        provenance: 'mizan_guidance',
        claimIds: ['local:fra-verify-licence-negative-list'],
        action: { label: 'افتح الاستثمارات', route: 'investments' },
      }),
      tip({
        id: 'egypt-inflation',
        title: 'التضخم بياكل الفلوس المركونة',
        body: 'الفلوس المركونة من غير استثمار بتخسر من قيمتها مع التضخم، حتى لو رقمها ثابت. ميزان بيقدّر الخسارة دي من '
          + 'نسبة التضخم اللي في إعداداتك ({inflationPct}% في السنة)، وتقدر تعدّلها من الإعدادات. علشان كده اللي يزيد عن '
          + 'سيولتك وطوارئك الأحسن يروح لاستثمار حلال يناسب مدتك.',
        provenance: 'mizan_default',
        settingsUsed: ['inflationPct'],
        action: { label: 'نسبة التضخم', route: 'settings', params: { section: 'investing' } },
      }),
    ]),

  section('saudi', 'لو فلوسك بالريال', 'bank',
    'اختيارات للفلوس اللي بالريال، من غير ترشيح لبنك أو شركة أو منتج بعينه، ومن غير أرقام عوائد لأنها بتتغير.', [
      tip({
        id: 'saudi-options',
        title: 'اختيارات للفلوس اللي بالريال',
        body: 'اسأل البنوك وشركات الاستثمار عن منتجات الادخار والصناديق المتوافقة مع الشريعة وعن هيئتها الشرعية، ولو هتتعامل في '
          + 'أوراق مالية اتأكد إن الجهة مرخّصة من هيئة السوق المالية. ومن الاختيارات الحكومية صكوك «صح»: وزارة المالية '
          + 'السعودية أعلنت في 2024 إطلاقها كأول منتج ادخاري للأفراد مدعوم من الحكومة ووصفتها بإنها متوافقة مع الشريعة، وقالت '
          + 'وقتها إنها هتتصدر بالريال كل شهر حسب تقويم معلن وهتبقى متاحة من خلال القنوات الرقمية لعدد من المؤسسات المالية، '
          + 'وأعلنت في فبراير 2025 إنها من جولة مارس 2025 هتبقى بصيغة صكوك الإجارة. ميزان ما بيعرضش عائد ليها لأن العائد ممكن '
          + 'يتغير من إصدار للتاني، فراجع من القنوات الرسمية إذا كانت لسه بتتصدر، والعائد والشروط ومين يقدر يشترك، قبل ما '
          + 'تخطط عليها.',
        provenance: 'mizan_guidance',
        claimIds: ['local:cma-deal-only-authorised', 'local:sah-launch-gov-savings-sukuk', 'local:sah-ijara-structure-2025'],
        action: { label: 'افتح الاستثمارات', route: 'investments' },
      }),
      tip({
        id: 'saudi-currency',
        title: 'لو هتصرف بالجنيه بعدين',
        body: 'لو الفلوس اللي بالريال هتصرفها بالجنيه بعدين، زي شقة أو مصاريف في مصر، فتغيّر سعر الصرف مخاطرة لوحده، '
          + 'وممكن ييجي معاك أو ضدك. فكّر تحوّل جزء من فلوس الأهداف المصرية للجنيه كل ما الهدف يقرب. وميزان بيعرض لك '
          + 'المبالغ بالعملتين علشان تشوف الصورة كاملة.',
        provenance: 'mizan_guidance',
        action: { label: 'أسعار الصرف', route: 'settings', params: { section: 'fx' } },
      }),
    ]),
]);

// ---------------------------------------------------------------------------------------------------------------
// Placeholders
// ---------------------------------------------------------------------------------------------------------------

/** A numeric setting, or its default when missing or not a finite number. */
function settingNumber(settings, key) {
  const v = settings[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_SETTINGS[key];
}

const PLACEHOLDERS = Object.freeze({
  emergencyMonths: (s) => settingNumber(s, 'emergencyMonths'),
  shortHorizonMonths: () => HORIZONS.short.maxMonths,
  mediumHorizonMonths: () => HORIZONS.medium.maxMonths,
  rebalanceBandPct: () => INVEST_DEFAULTS.rebalanceBandPct,
  singleHoldingMaxPct: () => INVEST_DEFAULTS.singleHoldingMaxPct,
  volatileClassMaxPct: () => INVEST_DEFAULTS.volatileClassMaxPct,
  screenDebtPct: () => INVEST_DEFAULTS.screen.debtPct,
  screenDepositsPct: () => INVEST_DEFAULTS.screen.depositsPct,
  screenIncomePct: () => INVEST_DEFAULTS.screen.impermissiblePct,
  reviewEveryMonths: () => INVEST_DEFAULTS.reviewEveryMonths,
  savingsTargetPct: (s) => settingNumber(s, 'savingsTargetPct'),
  inflationPct: (s) => settingNumber(s, 'inflationPct'),
});

const ARAB_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const ARAB_SEPARATORS = { ',': '٬', '.': '٫' };
// A {placeholder}, or a number written in the copy (a source's number, e.g. "100,000").
const TOKEN_RE = /\{([A-Za-z]+)\}|(\d+(?:[.,]\d+)*)/g;

/**
 * Fill the {placeholders} of a guide text from INVEST_DEFAULTS, HORIZONS and settings ({minActionAmount} as money in
 * the base currency), with numbers per settings.digits; numbers written in the copy follow settings.digits too.
 * An unknown placeholder is left as is.
 */
export function renderGuideText(text, settings) {
  const s = settings && typeof settings === 'object' ? settings : DEFAULT_SETTINGS;
  const digits = s.digits === 'arab' ? 'arab' : 'latn';
  return String(text ?? '').replace(TOKEN_RE, (match, name, written) => {
    if (written !== undefined) {
      return digits === 'arab' ? written.replace(/[0-9.,]/g, (c) => ARAB_SEPARATORS[c] || ARAB_DIGITS[Number(c)]) : written;
    }
    if (name === 'minActionAmount') {
      return formatMoney(settingNumber(s, 'minActionAmount'), { digits, currency: s.currency || DEFAULT_SETTINGS.currency });
    }
    const value = Object.prototype.hasOwnProperty.call(PLACEHOLDERS, name) ? PLACEHOLDERS[name](s) : null;
    return value === null ? match : formatNumber(value, { digits, decimals: 2 });
  });
}

/** { section, tip } for a tip id, or null. */
export function findTip(id) {
  for (const sec of INVEST_GUIDE) {
    const found = sec.tips.find((t) => t.id === id);
    if (found) return { section: sec, tip: found };
  }
  return null;
}
