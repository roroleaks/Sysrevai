/**
 * SysRevAI Scientific Integrity & Methodology Verification Test Suite
 * Strictly enforces Cochrane Handbook, PRISMA 2020, and RoB 2 / ROBINS-I standards.
 * Verifies ZERO data fabrication, truthful manuscript generation, and statistical precision.
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

console.log('================================================================');
console.log('🛡️ SYSREV AI: SCIENTIFIC INTEGRITY AUDIT TEST SUITE');
console.log('================================================================\n');

// 1. Mock Browser Environment
const mockWindow = {
  addEventListener: () => {},
  removeEventListener: () => {},
  STATE: { papers: [], inclusionCriteria: [], exclusionCriteria: [] },
  PRISMA_DIAGRAM_STATE: null,
  META_ANALYSIS_STATE: null,
  jspdf: { jsPDF: function() { return { save: () => {} }; } }
};
global.window = mockWindow;
global.document = {
  getElementById: () => ({ value: '', trim: () => '' }),
  querySelectorAll: () => []
};

const metaModule = require('./meta-analysis-engine.js');
Object.assign(global, metaModule);

// Extract inline scripts from index.html
const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
let inlineCode = '';
let match;
while ((match = scriptRegex.exec(indexHtml)) !== null) {
  if (!match[0].includes('src=')) {
    inlineCode += match[1] + '\n';
  }
}
vm.runInThisContext(inlineCode);

let passCount = 0;
let failCount = 0;

function assert(condition, testName, details = '') {
  if (condition) {
    passCount++;
    console.log(`  ✅ [PASS] ${testName}`);
  } else {
    failCount++;
    console.error(`  ❌ [FAIL] ${testName} - ${details}`);
  }
}

// ─────────────────────────────────────────────────────────────
// PHASE 1 INTEGRITY TESTS
// ─────────────────────────────────────────────────────────────
console.log('▶️ PHASE 1 AUDIT: ZERO FABRICATION & TRUTHFUL REPORTING');

// Test 1: No fabrication when abstracts contain no numbers
const papersWithoutNumbers = [
  {
    id: 'p1',
    title: 'Qualitative analysis of therapy in clinical cohorts',
    authors: 'Miller A et al.',
    year: 2023,
    abstract: 'In this observational cohort, patients were evaluated for clinical outcomes without numerical data reported.',
    screening: { status: 'INCLUDED', design: { name: 'Cohort studies', code: 'cohort' } }
  },
  {
    id: 'p2',
    title: 'Descriptive study of intervention outcomes',
    authors: 'Baker B et al.',
    year: 2024,
    abstract: 'Therapeutic outcomes were observed and described qualitatively across multiple clinic centers.',
    screening: { status: 'INCLUDED', design: { name: 'Cohort studies', code: 'cohort' } }
  },
  {
    id: 'p3',
    title: 'Exploratory investigation of treatment patterns',
    authors: 'Clark C et al.',
    year: 2025,
    abstract: 'Treatment regimens and patient compliance were evaluated narratively throughout follow-up.',
    screening: { status: 'INCLUDED', design: { name: 'Cohort studies', code: 'cohort' } }
  }
];

window.STATE.includedPapers = papersWithoutNumbers;
META_ANALYSIS_STATE.studies = syncMetaStudiesFromIncluded(papersWithoutNumbers);
suggestValuesFromAbstracts();

const allNullCounts = META_ANALYSIS_STATE.studies.every(s => 
  s.e1 === null && s.n1 === null && s.e2 === null && s.n2 === null &&
  s.m1 === null && s.s1 === null && s.m2 === null && s.s2 === null
);
const noneInPool = META_ANALYSIS_STATE.studies.every(s => s.includedInPool === false && s.verified === false);
const emptyPoolResult = executeMetaAnalysis(META_ANALYSIS_STATE);

assert(allNullCounts, 'TEST 1.1: Auto-suggest returns all-null values when abstracts have no numbers');
assert(noneInPool, 'TEST 1.2: Studies with no numbers have includedInPool === false and verified === false');
assert(emptyPoolResult.isValid === false, 'TEST 1.3: executeMetaAnalysis returns isValid: false when no studies are verified in pool');

// Test 2: Correct extraction of percentages with explicit arms
const aganaAbstract = 'Preterm delivery endpoint was pre-eclampsia (10.0% vs. 34.0%… 50 exposed and 50 unexposed).';
const aganaPaper = {
  id: 'p-agana',
  title: 'Trial of Aspirin for Preeclampsia Prevention',
  authors: 'Agana M, Osei K',
  year: 2026,
  abstract: aganaAbstract,
  screening: { status: 'INCLUDED', design: { name: 'Randomized controlled trials (RCTs)', code: 'rct' } }
};

window.STATE.includedPapers = [aganaPaper];
META_ANALYSIS_STATE.studies = syncMetaStudiesFromIncluded([aganaPaper]);
suggestValuesFromAbstracts();

const aganaStudy = META_ANALYSIS_STATE.studies[0];
assert(aganaStudy.suggestedCounts !== null, 'TEST 2.1: Suggested counts found for Agana 2026 abstract');
assert(aganaStudy.suggestedCounts.e1 === 5 && aganaStudy.suggestedCounts.n1 === 50, 'TEST 2.2: Arm 1 (exposed) extracted as 5/50 (10.0% of 50)');
assert(aganaStudy.suggestedCounts.e2 === 17 && aganaStudy.suggestedCounts.n2 === 50, 'TEST 2.3: Arm 2 (unexposed) extracted as 17/50 (34.0% of 50)');
assert(aganaStudy.status === 'suggested' && aganaStudy.verified === false && aganaStudy.includedInPool === false, 'TEST 2.4: Study has status: "suggested" and is NOT pooled until confirmed');

confirmStudyCounts(0);
assert(aganaStudy.verified === true && aganaStudy.includedInPool === true, 'TEST 2.5: Study enters pool and becomes verified upon explicit confirmation');

// Test 3: No invented quote in manuscript generator
const testPapers = [
  {
    id: 'tp1',
    title: 'Trial of Therapy A in High-Risk Cohort',
    authors: 'Johnson T et al.',
    year: 2024,
    abstract: 'In this randomized trial of 200 patients, adverse events were significantly reduced with relative risk 0.72 (95% CI 0.55-0.94).',
    screening: { status: 'INCLUDED', design: { name: 'Randomized controlled trials (RCTs)', code: 'rct' } }
  },
  {
    id: 'tp2',
    title: 'Observational Study Without Effect Sentence',
    authors: 'Davis R et al.',
    year: 2023,
    abstract: 'Demographic patterns of enrolled patients were described across municipal hospitals.',
    screening: { status: 'INCLUDED', design: { name: 'Cohort studies', code: 'cohort' } }
  }
];

const gen = new SystematicReviewGenerator('Therapy Evaluation', { p: 'Patients', i: 'Therapy', c: 'Control', o: 'Adverse events' }, testPapers, 0, 2, null);
const generatedReview = gen.generate();

// Check every occurrence of 'The authors reported: "'
const quoteMatches = [...generatedReview.results.matchAll(/The authors reported:\s*"([^"]+)"/g)];
let allQuotesVerbatim = true;
quoteMatches.forEach(qm => {
  const quoted = qm[1];
  const foundInAbstracts = testPapers.some(p => p.abstract && p.abstract.includes(quoted));
  if (!foundInAbstracts) {
    allQuotesVerbatim = false;
    console.error(`    Found fabricated quote: "${quoted}"`);
  }
});
assert(allQuotesVerbatim, 'TEST 3: Manuscript text never contains "The authors reported: " followed by text absent from abstract');
assert(generatedReview.results.includes('Key finding not extracted; see abstract.'), 'TEST 3.2: Study without extracted finding states "Key finding not extracted; see abstract." without quotes');

// Test 4: No forbidden claims in manuscript
const fullManuscript = `${generatedReview.intro} ${generatedReview.methods} ${generatedReview.results} ${generatedReview.discussion} ${generatedReview.conclusions} ${JSON.stringify(generatedReview.abstractObj)}`;
const forbiddenPhrases = [
  'MeSH',
  'two-stage screening',
  'full-text evaluation',
  '27/27',
  'Clinicians should',
  'substantiate the validity',
  'protocol was pre-specified'
];

let foundForbidden = false;
for (const phrase of forbiddenPhrases) {
  if (fullManuscript.includes(phrase)) {
    foundForbidden = true;
    console.error(`    Found forbidden claim in manuscript: "${phrase}"`);
  }
}
assert(!foundForbidden, 'TEST 4: Manuscript contains none of the forbidden claims (MeSH, two-stage screening, full-text evaluation, 27/27, Clinicians should, substantiate the validity, pre-specified)');

// ─────────────────────────────────────────────────────────────
// PHASE 2 INTEGRITY TESTS: SCREENING, ROB & PRISMA CORRECTNESS
// ─────────────────────────────────────────────────────────────
console.log('\n▶️ PHASE 2 AUDIT: SCREENING, ROB & PRISMA METHODOLOGY');

// Test 5: Unicode hyphen in "meta‐analysis", reviews, commentaries, book chapters, and "nasal spray" vs "ASA"
const metaUnicodePaper = { title: 'SGLT2 inhibitors in heart failure: a meta\u2010analysis', abstract: 'Review of trials.', pubType: ['journal-article'] };
const reviewDashPaper = { title: 'Management of Heart Failure – A Review', abstract: 'Overview of evidence.', pubType: ['journal-article'] };
const commentaryPaper = { title: 'Cardiovascular outcomes in elderly: Invited Commentary', abstract: 'Editorial opinion.', pubType: ['journal-article'] };
const bookChapterPaper = { title: 'SGLT2 Biology and Therapeutics', abstract: 'Comprehensive monograph chapter.', type: 'book-chapter', pubType: [] };

const metaDes = classifyStudyDesign(metaUnicodePaper);
const reviewDes = classifyStudyDesign(reviewDashPaper);
const commDes = classifyStudyDesign(commentaryPaper);
const bookDes = classifyStudyDesign(bookChapterPaper);

assert(metaDes.isEligible === false && metaDes.code === 'ineligible-review', 'TEST 5.1: Unicode hyphen (U+2010) in "meta‐analysis" is recognized and excluded');
assert(reviewDes.isEligible === false && reviewDes.code === 'ineligible-review', 'TEST 5.2: Title ending in "– A Review" (en-dash) is recognized and excluded');
assert(commDes.isEligible === false && commDes.code === 'ineligible-review', 'TEST 5.3: "Invited Commentary" is recognized and excluded');
assert(bookDes.isEligible === false && bookDes.code === 'ineligible-review', 'TEST 5.4: Crossref type: book-chapter is recognized and excluded');

const nasalSprayPaper = {
  title: 'Efficacy of saline nasal spray on allergic rhinitis',
  abstract: 'Patients treated with saline nasal spray showed reduced nasal congestion symptoms over 4 weeks.',
  pubType: ['randomized controlled trial']
};
const nasalScreen = screenPaperAgainstCriteria(nasalSprayPaper, 'Allergic Rhinitis', { i: 'ASA' }, [], []);
assert(nasalScreen.status === 'EXCLUDED' && nasalScreen.decisionRules.some(r => r.rule === 'Target Intervention' && !r.passed), 'TEST 5.5: "nasal spray" does not match intervention "ASA" due to word boundary enforcement');

// Test 6: Risk of Bias correctness
const admittedPaper = {
  title: 'Trial of intensive versus standard therapy in heart failure',
  abstract: 'Patients admitted to the cardiology department were randomized to receive therapy or standard care. Outcomes were recorded.',
  pubType: ['randomized controlled trial']
};
const admittedRoB = evaluateRiskOfBias(admittedPaper);
assert(admittedRoB.domains.d2 !== 'Low', 'TEST 6.1: Abstract containing "admitted" without blinding terms does not get D2 = Low (got: ' + admittedRoB.domains.d2 + ')');

const rctSomeConcerns = {
  title: 'Randomized clinical trial of drug A versus placebo',
  abstract: 'In this double-blind randomized clinical trial, participants were randomly assigned to drug A or placebo. Adjudicated endpoints were measured. Attrition data was not reported.',
  pubType: ['randomized controlled trial']
};
const rctRoB = evaluateRiskOfBias(rctSomeConcerns);
assert(rctRoB.domains.d3 === 'Some Concerns' && rctRoB.overall === 'Some Concerns', 'TEST 6.2: An RCT with one "Some Concerns" domain gets overall "Some Concerns" (overall: ' + rctRoB.overall + ')');

const nonRctPaper = {
  title: 'Prospective observational cohort of surgical outcomes',
  abstract: 'Prospective cohort of 500 patients evaluating postoperative recovery.',
  pubType: ['journal-article']
};
const nonRctRoB = evaluateRiskOfBias(nonRctPaper);
assert(nonRctRoB.tool.includes('ROBINS-I') && nonRctRoB.domains.d1 === 'Not assessed' && nonRctRoB.overall === 'Not assessed', 'TEST 6.3: Non-randomized observational cohort gets ROBINS-I tool and domains "Not assessed"');

// ─────────────────────────────────────────────────────────────
// PHASE 3 INTEGRITY TESTS: STATISTICS, DATA QUALITY & SECURITY
// ─────────────────────────────────────────────────────────────
console.log('\n▶️ PHASE 3 AUDIT: STATISTICS, DATA QUALITY & DEDUPLICATION');

// Test 7: Egger test evaluated strictly with Student's t distribution (df = k - 2)
const eggerStudies = [
  { studyId: 'S1', calc: { logEffect: -0.4, se: 0.15 } },
  { studyId: 'S2', calc: { logEffect: -0.6, se: 0.22 } },
  { studyId: 'S3', calc: { logEffect: -0.3, se: 0.10 } },
  { studyId: 'S4', calc: { logEffect: -0.9, se: 0.35 } },
  { studyId: 'S5', calc: { logEffect: -0.2, se: 0.08 } }
];
const eggerResult = calculateEggerTest(eggerStudies);
const expectedTCdf = metaTCdfTwoTailed(Math.abs(eggerResult.tStat), 3);
assert(eggerResult.applicable === true && eggerResult.k === 5, 'TEST 7.1: Egger regression applicable with k = 5');
assert(eggerResult.pValue.toFixed(3) === expectedTCdf.toFixed(3), 'TEST 7.2: Egger p-value matches Student t (df = 3) distribution to 3 decimals (p = ' + eggerResult.pValue.toFixed(3) + ')');
assert(metaTCdfTwoTailed(2.5, 3).toFixed(3) === '0.088', 'TEST 7.3: Benchmark t = 2.5 with df = 3 evaluates to p = 0.088 (exact Student t vs 0.012 normal)');

// Test 8: Statistics regression (Cochrane benchmark worked example for RR, OR, RD, MD, SMD under FE and DL)
const cochraneBinary = [
  { studyId: 'Study 1', e1: 10, n1: 100, e2: 20, n2: 100 },
  { studyId: 'Study 2', e1: 15, n1: 150, e2: 30, n2: 150 }
];
const pooledRR = executeMetaAnalysis({ outcomeType: 'binary', effectMeasure: 'RR', model: 'fixed', studies: cochraneBinary });
assert(pooledRR.isValid && pooledRR.pooled.pointEstimate.toFixed(3) === '0.500', 'TEST 8.1: Binary RR Fixed-Effect benchmark matches 0.500 (got: ' + pooledRR.pooled.pointEstimate.toFixed(3) + ')');

const pooledOR = executeMetaAnalysis({ outcomeType: 'binary', effectMeasure: 'OR', model: 'fixed', studies: cochraneBinary });
assert(pooledOR.isValid && pooledOR.pooled.pointEstimate.toFixed(3) === '0.444', 'TEST 8.2: Binary OR Fixed-Effect benchmark matches 0.444 (got: ' + pooledOR.pooled.pointEstimate.toFixed(3) + ')');

const pooledRD = executeMetaAnalysis({ outcomeType: 'binary', effectMeasure: 'RD', model: 'fixed', studies: cochraneBinary });
assert(pooledRD.isValid && pooledRD.pooled.pointEstimate.toFixed(3) === '-0.100', 'TEST 8.3: Binary RD Fixed-Effect benchmark matches -0.100 (got: ' + pooledRD.pooled.pointEstimate.toFixed(3) + ')');

const cochraneCont = [
  { studyId: 'Trial 1', m1: 10, s1: 2, n1: 50, m2: 12, s2: 2, n2: 50 },
  { studyId: 'Trial 2', m1: 15, s1: 3, n1: 60, m2: 18, s2: 3, n2: 60 }
];
const pooledMD = executeMetaAnalysis({ outcomeType: 'continuous', effectMeasure: 'MD', model: 'fixed', studies: cochraneCont });
assert(pooledMD.isValid && pooledMD.pooled.pointEstimate.toFixed(3) === '-2.348', 'TEST 8.4: Continuous MD Fixed-Effect benchmark matches -2.348 (got: ' + pooledMD.pooled.pointEstimate.toFixed(3) + ')');

const pooledSMD = executeMetaAnalysis({ outcomeType: 'continuous', effectMeasure: 'SMD', model: 'fixed', studies: cochraneCont });
assert(pooledSMD.isValid && pooledSMD.pooled.pointEstimate.toFixed(3) === '-0.993', 'TEST 8.5: Continuous SMD Fixed-Effect benchmark matches -0.993 (got: ' + pooledSMD.pooled.pointEstimate.toFixed(3) + ')');

// Test 9: Text cleaning preserves < before digits/spaces and handles block tags
const cleanedText = cleanHtmlText('<h4>Results</h4>birth <34 weeks');
assert(cleanedText === 'Results birth <34 weeks', 'TEST 9: cleanHtmlText("<h4>Results</h4>birth <34 weeks") === "Results birth <34 weeks" (got: "' + cleanedText + '")');

// Test 10: XSS prevention (escapeHtml escapes tags)
const xssPayload = '<img src=x onerror=alert(1)>';
const escapedXss = escapeHtml(xssPayload);
assert(!escapedXss.includes('<img') && escapedXss.includes('&lt;img'), 'TEST 10: XSS payload <img tag is safely escaped to &lt;img (got: "' + escapedXss + '")');

// Test 11: PDF Unicode preservation ("Mureșan" and "Lukáčová")
const unicodeRef = 'Mureșan D, Lukáčová M. Aspirin in preeclampsia prevention. 2024.';
const sanitizedPdfRef = sanitizePdfText(unicodeRef);
assert(sanitizedPdfRef.includes('Mureșan') && sanitizedPdfRef.includes('Lukáčová'), 'TEST 11: PDF Unicode characters "Mureșan" and "Lukáčová" preserved without character stripping');

// Test 12: Deduplication: three copies (PMID-only, PMID+DOI, DOI-only) collapse to one
const copy1 = { title: 'Aspirin for Preeclampsia Prevention', pmid: '99887766', source: 'epmc' };
const copy2 = { title: 'Aspirin for Preeclampsia Prevention', pmid: '99887766', doi: '10.1016/j.ajog.2024.01.001', source: 's2' };
const copy3 = { title: 'Aspirin for Preeclampsia Prevention: Secondary Analysis', doi: '10.1016/j.ajog.2024.01.001', source: 'crossref' };
const dedupResult = deduplicatePapers([copy1, copy2, copy3]);
assert(dedupResult.unique.length === 1 && dedupResult.duplicates === 2, 'TEST 12: Three copies (PMID-only, PMID+DOI, DOI-only) collapse into exactly 1 unique record (got unique: ' + dedupResult.unique.length + ', dups: ' + dedupResult.duplicates + ')');

// Test 13: Browser runtime simulation: prisma-generator.js, meta-analysis-engine.js, and index.html co-exist in same global scope
const prismaCode = fs.readFileSync(path.join(__dirname, 'prisma-generator.js'), 'utf8');
const metaCode = fs.readFileSync(path.join(__dirname, 'meta-analysis-engine.js'), 'utf8');
const indexHtmlContent = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const inlineScriptMatch = indexHtmlContent.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/i);

let browserCoexistenceError = null;
const browserSandbox = {
  window: {},
  document: {
    getElementById: () => ({ value: '', classList: { add: () => {}, remove: () => {}, contains: () => false }, style: {}, addEventListener: () => {}, scrollIntoView: () => {}, querySelector: () => ({}) }),
    querySelector: () => ({ style: {} }),
    querySelectorAll: () => [],
    addEventListener: () => {},
    body: { style: {} }
  },
  console: console,
  setTimeout: setTimeout,
  clearTimeout: clearTimeout,
  localStorage: { getItem: () => null, setItem: () => {} },
  navigator: { clipboard: { writeText: () => Promise.resolve() } },
  Date, Math, JSON, String, Number, Array, Object, RegExp, Promise, AbortController
};
browserSandbox.window = browserSandbox;
browserSandbox.global = browserSandbox;
browserSandbox.window.addEventListener = browserSandbox.document.addEventListener;
vm.createContext(browserSandbox);

try {
  vm.runInContext(prismaCode, browserSandbox);
  vm.runInContext(metaCode, browserSandbox);
  if (!inlineScriptMatch) throw new Error('Inline script not found in index.html');
  vm.runInContext(inlineScriptMatch[1], browserSandbox);
} catch (e) {
  browserCoexistenceError = e;
}

assert(!browserCoexistenceError && typeof browserSandbox.runPipeline === 'function' && typeof browserSandbox.setExampleTopic === 'function',
  'TEST 13: All browser scripts parse and co-exist in shared global scope without SyntaxError (runPipeline & setExampleTopic active)' + (browserCoexistenceError ? ' Error: ' + browserCoexistenceError.message : ''));

// Test 14: loadProjectState returns false on empty/missing topic to allow default topic hydration
const emptyStorageSandbox = { ...browserSandbox, localStorage: { getItem: () => JSON.stringify({ state: {} }) } };
const restoredEmpty = browserSandbox.loadProjectState.call(emptyStorageSandbox);
assert(restoredEmpty === false, 'TEST 14: loadProjectState safely rejects empty state object to allow default example topic hydration');

// Test 15: Multi-word exclusion criterion requires >= half of terms (single common word must not exclude)
const rctForExclusionTest = {
  title: 'Randomized Controlled Trial of Dapagliflozin in Heart Failure',
  abstract: 'In this clinical trial, 600 heart failure patients were randomized to dapagliflozin or placebo to evaluate primary cardiovascular mortality outcomes.'
};
const excRes1 = screenPaperAgainstCriteria(
  rctForExclusionTest,
  'Dapagliflozin in heart failure',
  { population: 'heart failure', intervention: 'dapagliflozin', comparator: 'placebo', outcome: 'mortality', studyDesign: 'RCT' },
  [],
  ['Exclude studies without primary clinical data']
);
assert(excRes1.status === 'INCLUDED' && (!excRes1.violatedExclusions || excRes1.violatedExclusions.length === 0), 'TEST 15.1: Multi-word exclusion rule does not exclude RCT on single common words ("primary", "clinical") (got: ' + excRes1.status + ')');

const pediatricPaper = {
  title: 'Randomized Trial in Pediatric Congenital Heart Disease',
  abstract: 'We evaluated children with congenital heart disease in a multicenter trial.'
};
const excRes2 = screenPaperAgainstCriteria(
  pediatricPaper,
  'Dapagliflozin in heart failure',
  { population: 'heart failure', intervention: 'dapagliflozin', comparator: 'placebo', outcome: 'mortality', studyDesign: 'RCT' },
  [],
  ['pediatric congenital heart disease']
);
assert(excRes2.status === 'EXCLUDED', 'TEST 15.2: Multi-word exclusion rule excludes paper matching >= half of its terms (got: ' + excRes2.status + ')');

// Test 16: Generic two-arm binary extraction independent of drug name
const dapaAbstract = 'The primary outcome occurred in 512 of 3131 patients (16.4%) in the dapagliflozin group and in 610 of 3132 patients (19.5%) in the placebo group.';
const dapaExt = extractBinarySuggestionFromAbstract(dapaAbstract);
assert(
  dapaExt && dapaExt.e1 === 512 && dapaExt.n1 === 3131 && dapaExt.e2 === 610 && dapaExt.n2 === 3132 &&
  /dapagliflozin/i.test(dapaExt.arm1Label) && /placebo/i.test(dapaExt.arm2Label),
  'TEST 16.1: Generic two-arm binary extraction parses "512 of 3131 ... in the dapagliflozin group and in 610 of 3132 ... in the placebo group"'
);

const reversedArmAbstract = 'Events occurred in 45/148 (30%) of the control arm versus 30/150 (20%) of the semaglutide arm.';
const reversedExt = extractBinarySuggestionFromAbstract(reversedArmAbstract);
assert(
  reversedExt && reversedExt.e1 === 30 && reversedExt.n1 === 150 && reversedExt.e2 === 45 && reversedExt.n2 === 148 &&
  /semaglutide/i.test(reversedExt.arm1Label) && /control/i.test(reversedExt.arm2Label),
  'TEST 16.2: Generic two-arm binary extraction assigns treatment vs control correctly even when control arm appears first'
);

const ambiguousArmAbstract = 'Outcomes were reported in 10/50 in the drug A group and 12/50 in the drug B group.';
const ambiguousExt = extractBinarySuggestionFromAbstract(ambiguousArmAbstract);
assert(
  ambiguousExt === null,
  'TEST 16.3: Ambiguous two-arm counts without identifiable comparator arm return null instead of guessing'
);

const multiSentAbstract1 = 'Methods: We randomly assigned 4,744 patients with heart failure to receive dapagliflozin (n = 2,373) or placebo (n = 2,371). Results: The primary outcome occurred in 386 patients (16.3%) in the dapagliflozin group and in 502 patients (21.2%) in the placebo group.';
const multiExt1 = extractBinarySuggestionFromAbstract(multiSentAbstract1);
assert(
  multiExt1 && multiExt1.e1 === 386 && multiExt1.n1 === 2373 && multiExt1.e2 === 502 && multiExt1.n2 === 2371,
  'TEST 16.4: Multi-sentence extraction combines Methods (n=2,373 vs n=2,371) with Results event counts (386 vs 502)'
);

const multiSentAbstract2 = 'Methods: We enrolled 2,373 patients in the dapagliflozin group and 2,371 in the placebo group. Results: The primary outcome occurred in 16.3% in the dapagliflozin group vs 21.2% in the placebo group.';
const multiExt2 = extractBinarySuggestionFromAbstract(multiSentAbstract2);
assert(
  multiExt2 && multiExt2.e1 === 387 && multiExt2.n1 === 2373 && multiExt2.e2 === 503 && multiExt2.n2 === 2371,
  'TEST 16.5: Multi-sentence extraction combines Methods arm Ns with Results arm percentages'
);

// Test 17: Context-aware Forest Plot empty state
const pendingState = {
  studies: [
    { studyId: 'Trial A (2024)', includedInPool: false, verified: false, suggestedCounts: { e1: 10, n1: 100, e2: 20, n2: 100 } },
    { studyId: 'Trial B (2024)', includedInPool: false, verified: false, suggestedCounts: { e1: 15, n1: 100, e2: 25, n2: 100 } }
  ]
};
const readySvg = renderForestPlotSVG(pendingState, { isValid: false, pooled: null });
assert(
  readySvg.includes('Forest Plot Ready to Generate') && readySvg.includes('confirmAllSuggestedStudies()'),
  'TEST 17.1: Forest Plot empty state prompts one-click confirmation when >=2 suggested studies are ready'
);

const emptyStateNoCounts = {
  studies: [
    { studyId: 'Trial A (2024)', includedInPool: false, verified: false, suggestedCounts: null }
  ]
};
const emptySvg = renderForestPlotSVG(emptyStateNoCounts, { isValid: false, pooled: null });
assert(
  emptySvg.includes('No Forest Plot Available Yet') && emptySvg.includes('openImportStudyModal()'),
  'TEST 17.2: Forest Plot empty state offers manual entry / CSV import when <2 studies have counts'
);

// Test 18: resetApp clears localStorage, STATE, and META_ANALYSIS_STATE
let removedStorageKey = null;
browserSandbox.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: (k) => { removedStorageKey = k; }
};
browserSandbox.window.scrollTo = () => {};
browserSandbox.STATE.papers = [{ id: 'p1' }];
browserSandbox.STATE.review = { title: 'Old Review' };
browserSandbox.STATE.metaResults = { isValid: true };
browserSandbox.META_ANALYSIS_STATE.studies = [{ id: 's1' }];
browserSandbox.META_ANALYSIS_STATE.results = { isValid: true };
browserSandbox.resetApp();
assert(
  removedStorageKey === 'SYSREVAI_PROJECT_STATE' &&
  browserSandbox.STATE.papers.length === 0 &&
  browserSandbox.STATE.review === null &&
  browserSandbox.STATE.metaResults === null &&
  browserSandbox.META_ANALYSIS_STATE.studies.length === 0 &&
  browserSandbox.META_ANALYSIS_STATE.results === null,
  'TEST 18: resetApp() clears localStorage, STATE, and META_ANALYSIS_STATE for a clean restart'
);

// Test 19: Reported ratio estimates (HR/RR/OR + 95% CI) are suggested when 2×2 counts are absent
const ratioCases = [
  ['The primary outcome occurred less often with semaglutide (hazard ratio, 0.74; 95% confidence interval [CI], 0.58 to 0.95; P<0.001).', 'HR', 0.74, 0.58, 0.95],
  ['MACE was reduced (HR 0.81, 95% CI 0.70–0.93).', 'HR', 0.81, 0.70, 0.93],
  ['Exposure was associated with preeclampsia (aOR = 1.42, 95% CI: 1.10-1.83).', 'OR', 1.42, 1.10, 1.83],
  ['The relative risk was 0.62 (95% CI 0.45 to 0.85) for preterm birth.', 'RR', 0.62, 0.45, 0.85]
];
const ratioOk = ratioCases.every(([txt, m, e, l, h]) => {
  const r = extractRatioSuggestionFromAbstract(txt);
  return r && r.type === 'ratio' && r.measure === m && r.est === e && r.lo === l && r.hi === h;
});
assert(ratioOk, 'TEST 19.1: Ratio extractor reads NEJM/Lancet/JAMA-style HR, OR and RR reporting with 95% CI');

assert(
  extractRatioSuggestionFromAbstract('Patients with diabetes or 95% CI were enrolled 1.2 to 3.4.') === null &&
  extractRatioSuggestionFromAbstract('The pooled HR was 0.86 (95% CI 0.80-0.93) across 8 trials.') === null &&
  extractRatioSuggestionFromAbstract('No significant difference was observed (P = 0.21).') === null,
  'TEST 19.2: Ratio extractor ignores the word "or", pooled secondary estimates, and p-value-only abstracts'
);

const ratioSynced = syncMetaStudiesFromIncluded([
  { title: 'Trial A', authors: 'Smith J, Doe K', year: 2023, abstract: 'MACE was reduced with drug X (HR 0.81, 95% CI 0.70-0.93).' }
]);
assert(
  ratioSynced[0].suggestedCounts && ratioSynced[0].suggestedCounts.type === 'ratio' &&
  ratioSynced[0].includedInPool === false && ratioSynced[0].verified === false &&
  ratioSynced[0].ratioEst === undefined,
  'TEST 19.3: Ratio suggestions require reviewer confirmation and are never auto-pooled'
);

const givState = {
  outcomeType: 'binary', effectMeasure: 'RR', model: 'fixed', confLevel: 0.95,
  studies: [
    { id: 'g1', studyId: 'GIV A', ratioMeasure: 'RR', ratioEst: 0.80, ratioLo: 0.64, ratioHi: 1.00, includedInPool: true, verified: true },
    { id: 'g2', studyId: 'GIV B', ratioMeasure: 'RR', ratioEst: 0.80, ratioLo: 0.64, ratioHi: 1.00, includedInPool: true, verified: true }
  ]
};
const givRes = executeMetaAnalysis(givState);
const expectedSE = (Math.log(1.00) - Math.log(0.64)) / (2 * 1.959964) / Math.sqrt(2);
assert(
  givRes.isValid && Math.abs(givRes.pooled.pointEstimate - 0.80) < 1e-9 &&
  Math.abs(Math.log(givRes.pooled.ciHigh) - Math.log(0.80) - 1.96 * expectedSE) < 1e-3 &&
  givRes.warnings.some(w => /generic inverse-variance/i.test(w)),
  'TEST 19.4: Generic inverse-variance pooling recovers SE from the reported 95% CI (Cochrane §6.3.2)'
);
givState.effectMeasure = 'RD';
assert(!executeMetaAnalysis(givState).isValid, 'TEST 19.5: Reported ratios are refused for risk-difference pooling');

// Test 20: Screening excludes reviews hidden behind "patients" titles, abstract-only NMAs, and Crossref peer-review artefacts
const reviewWithPatients = classifyStudyDesign({ title: 'GLP-1 Receptor Agonists for the Reduction of Atherosclerotic Cardiovascular Risk in Patients With Type 2 Diabetes', abstract: 'Patients with type 2 diabetes are at high risk.', pubType: ['review'] });
const nmaAbstract = classifyStudyDesign({ title: 'Efficacy and Safety of GLP-1 Receptor Agonists for Weight Loss in Adults', abstract: 'METHODS: We conducted a systematic review and Bayesian network meta-analysis (NMA) of 19 randomized controlled trials (RCTs) including 29,506 adults.', pubType: ['article'] });
const peerReviewDoc = classifyStudyDesign({ title: 'Review for "Efficacy and Safety of GLP-1 Receptor Agonists on Cardiovascular Outcomes"', abstract: '', pubType: ['peer-review'] });
const decisionLetter = classifyStudyDesign({ title: 'Decision letter for "Association of GLP-1 Receptor Agonists With Outcomes"', abstract: '', pubType: ['journal-article'] });
const realRct = classifyStudyDesign({ title: 'Semaglutide and Cardiovascular Outcomes in Patients with Type 2 Diabetes', abstract: 'In this randomized, double-blind, placebo-controlled trial, we assigned 3297 patients to semaglutide or placebo.', pubType: ['research-article'] });
assert(
  !reviewWithPatients.isEligible && !nmaAbstract.isEligible && !peerReviewDoc.isEligible && !decisionLetter.isEligible && realRct.isEligible,
  'TEST 20: Screening excludes reviews/NMAs/peer-review reports but keeps primary RCTs',
  JSON.stringify([reviewWithPatients.code, nmaAbstract.code, peerReviewDoc.code, decisionLetter.code, realRct.code])
);

// Test 21: Starting a new search clears the previous review's meta-analysis and PRISMA edits
browserSandbox.STATE.includedPapers = [{ id: 'old' }];
browserSandbox.STATE.metaResults = { isValid: true };
browserSandbox.META_ANALYSIS_STATE.initiated = true;
browserSandbox.META_ANALYSIS_STATE.studies = [{ id: 'old-study' }];
browserSandbox.META_ANALYSIS_STATE.results = { isValid: true };
if (browserSandbox.PRISMA_DIAGRAM_STATE) browserSandbox.PRISMA_DIAGRAM_STATE.isModifiedFromWorkflow = true;
browserSandbox.clearReviewSession();
assert(
  browserSandbox.STATE.includedPapers.length === 0 &&
  browserSandbox.STATE.metaResults === null &&
  browserSandbox.META_ANALYSIS_STATE.initiated === false &&
  browserSandbox.META_ANALYSIS_STATE.studies.length === 0 &&
  browserSandbox.META_ANALYSIS_STATE.results === null &&
  (!browserSandbox.PRISMA_DIAGRAM_STATE || browserSandbox.PRISMA_DIAGRAM_STATE.isModifiedFromWorkflow === false),
  'TEST 21: clearReviewSession() (run at every new search) drops stale meta-analysis, included studies and PRISMA edits'
);
assert(
  /function runPipeline\(\)[\s\S]{0,3000}clearReviewSession\(\);/.test(indexHtml),
  'TEST 21.1: runPipeline() calls clearReviewSession() before retrieval'
);

console.log(`\n================================================================`);
console.log(`🏆 INTEGRITY AUDIT SUMMARY: ${passCount} PASSED | ${failCount} FAILED`);
console.log(`================================================================`);

if (failCount > 0) process.exit(1);
