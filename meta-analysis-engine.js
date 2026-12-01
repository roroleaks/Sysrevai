/**
 * SysRevAI — Automated Meta-Analysis Engine & Scientific Graphics Suite
 * ====================================================================
 * Implements rigorous statistical pooling for binary (RR, OR, RD) and
 * continuous (MD, SMD Hedges' g) outcomes with Fixed-Effect (Inverse Variance)
 * and Random-Effects (DerSimonian-Laird) models.
 *
 * Includes publication-quality scientific graphics:
 * 1. Forest Plot (Mandatory) — Cochrane / BMJ standard vector diagram
 * 2. Funnel Plot (Conditional) — Inverted pseudo 95% CI funnel for small-study effects
 * 3. Sensitivity Analysis Plot (Leave-One-Out) — Influence diagnostic
 *
 * Direct Exports: 300 DPI high-resolution PNG, pure vector SVG, copy SVG to clipboard,
 * CSV data export, and standalone PDF reports with meaningful filenames.
 *
 * Adheres to PRISMA 2020 guidelines and Cochrane Handbook for Systematic Reviews.
 */

'use strict';

// ═══════════════════════════════════════════════════════════════
// GLOBAL META-ANALYSIS STATE
// ═══════════════════════════════════════════════════════════════
const META_ANALYSIS_STATE = {
  initiated: false,
  reviewTopic: '',
  outcomeName: 'Primary Clinical Efficacy / Major Events',
  outcomeType: 'binary',     // 'binary' | 'continuous'
  effectMeasure: 'RR',       // 'RR' | 'OR' | 'RD' for binary; 'MD' | 'SMD' for continuous
  model: 'random',           // 'random' (DerSimonian-Laird) | 'fixed' (Inverse Variance)
  confLevel: 0.95,
  interventionLabel: 'Intervention',
  controlLabel: 'Control',
  activeGraphic: 'forest',   // 'forest' | 'funnel' | 'sensitivity'
  studies: [],               // Array of study rows for pooling
  results: null,             // Calculated statistical output
  sensitivityRuns: null      // Leave-one-out sensitivity analysis output
};

// ═══════════════════════════════════════════════════════════════
// MATHEMATICAL & STATISTICAL DISTRIBUTION HELPERS
// ═══════════════════════════════════════════════════════════════

/**
 * Standard error function approximation (Abramowitz & Stegun formula 7.1.26)
 */
function metaErf(x) {
  const a1 =  0.254829592, a2 = -0.284496736, a3 =  1.421413741;
  const a4 = -1.453152027, a5 =  1.061405429, p  =  0.3275911;
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  const t = 1.0 / (1.0 + p * x);
  const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return sign * y;
}

/**
 * Standard Normal Cumulative Distribution Function Φ(x)
 */
function metaNormalCdf(x) {
  return 0.5 * (1 + metaErf(x / Math.SQRT2));
}

/**
 * Logarithm of the Gamma function via Lanczos approximation
 */
function metaLogGamma(x) {
  const coef = [
    76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.001208650973866179, -0.000005395239384953
  ];
  let y = x, tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j <= 5; j++) ser += coef[j] / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}

/**
 * Incomplete Gamma function P(a, x) using series and continued fraction
 */
function metaGammp(a, x) {
  if (x <= 0.0 || a <= 0.0) return 0.0;
  if (x < a + 1.0) {
    let ap = a, sum = 1.0 / a, del = sum;
    for (let n = 1; n <= 100; n++) {
      ap += 1.0;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 3.0e-7) {
        return sum * Math.exp(-x + a * Math.log(x) - metaLogGamma(a));
      }
    }
    return sum * Math.exp(-x + a * Math.log(x) - metaLogGamma(a));
  } else {
    let b = x + 1.0 - a, c = 1.0 / 1.0e-30, d = 1.0 / b, h = d;
    for (let i = 1; i <= 100; i++) {
      const an = -i * (i - a);
      b += 2.0;
      d = an * d + b;
      if (Math.abs(d) < 1.0e-30) d = 1.0e-30;
      c = b + an / c;
      if (Math.abs(c) < 1.0e-30) c = 1.0e-30;
      d = 1.0 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1.0) < 3.0e-7) break;
    }
    return 1.0 - h * Math.exp(-x + a * Math.log(x) - metaLogGamma(a));
  }
}

/**
 * Chi-Square P-value from test statistic Q and degrees of freedom df
 */
function metaChiSquarePValue(q, df) {
  if (df <= 0 || q <= 0) return 1.0;
  const p = 1.0 - metaGammp(df / 2.0, q / 2.0);
  return Math.max(0, Math.min(1.0, p));
}

// ═══════════════════════════════════════════════════════════════
// INDIVIDUAL STUDY EFFECT SIZE CALCULATION
// ═══════════════════════════════════════════════════════════════

/**
 * True when a study carries a usable reported ratio estimate (HR / RR / OR with 95% CI).
 */
function hasReportedRatio(s) {
  if (!s) return false;
  const est = Number(s.ratioEst), lo = Number(s.ratioLo), hi = Number(s.ratioHi);
  return Number.isFinite(est) && Number.isFinite(lo) && Number.isFinite(hi) &&
         lo > 0 && est > 0 && hi > 0 && lo <= est && est <= hi && hi > lo;
}

/**
 * Generic inverse-variance effect from a reported ratio and its 95% CI.
 * SE(log ratio) = (ln(upper) - ln(lower)) / (2 × 1.96)   [Cochrane Handbook §6.3.2]
 */
function calculateReportedRatioEffect(s, measure, zCrit) {
  if (measure !== 'RR' && measure !== 'OR') {
    return { valid: false, error: `Reported ${s.ratioMeasure || 'ratio'} estimates cannot be pooled as a ${measure}; switch the effect measure to RR or OR, or enter 2×2 counts` };
  }
  const est = Number(s.ratioEst), lo = Number(s.ratioLo), hi = Number(s.ratioHi);
  const logEffect = Math.log(est);
  const se = (Math.log(hi) - Math.log(lo)) / (2 * 1.959964);
  if (!(se > 0) || !Number.isFinite(se)) {
    return { valid: false, error: 'Reported confidence interval is invalid' };
  }
  return {
    valid: true,
    isGIV: true,
    reportedMeasure: s.ratioMeasure || measure,
    hasZero: false,
    isDoubleZero: false,
    effect: est,
    logEffect,
    variance: se * se,
    se,
    ciLow: Math.exp(logEffect - zCrit * se),
    ciHigh: Math.exp(logEffect + zCrit * se)
  };
}

/**
 * Computes individual study effect size, variance, SE, and 95% CI for binary data.
 */
function calculateBinaryStudyEffect(s, measure, zCrit) {
  if (s.outcomeType === 'hierarchical' || (s.abstract && /win ratio|hierarchical outcome|stratified outcome/i.test(s.abstract))) {
    return { valid: false, error: 'Hierarchical/win ratio outcomes cannot be pooled as binary event counts (Cochrane §6.4.1)' };
  }

  const isBlank = v => v === null || v === undefined || v === '';
  if (isBlank(s.e1) || isBlank(s.e2) || isBlank(s.n1) || isBlank(s.n2)) {
    // Generic inverse-variance fallback (Cochrane Handbook §6.3.2 / §10.3):
    // a study that reports only a ratio estimate with its 95% CI can still be
    // pooled on the log scale, with SE recovered from the CI width.
    if (hasReportedRatio(s)) {
      return calculateReportedRatioEffect(s, measure, zCrit);
    }
    return { valid: false, error: 'Event counts and sample sizes (or a reported HR/RR/OR with 95% CI) must be specified' };
  }

  let e1 = Number(String(s.e1).replace(/,/g, ''));
  let n1 = Number(String(s.n1).replace(/,/g, ''));
  let e2 = Number(String(s.e2).replace(/,/g, ''));
  let n2 = Number(String(s.n2).replace(/,/g, ''));

  if (!Number.isInteger(e1) || !Number.isInteger(e2) || !Number.isInteger(n1) || !Number.isInteger(n2)) {
    return { valid: false, error: 'Event counts and sample sizes must be integers' };
  }

  if (n1 <= 0 || n2 <= 0) {
    return { valid: false, error: 'Total sample size must be > 0' };
  }
  if (e1 < 0 || e2 < 0 || e1 > n1 || e2 > n2) {
    return { valid: false, error: 'Event counts must be between 0 and total N' };
  }

  // Continuity correction (0.5) if any zero cells occur
  const hasZero = (e1 === 0 || e2 === 0 || e1 === n1 || e2 === n2);
  const isDoubleZero = (e1 === 0 && e2 === 0);
  let adjE1 = e1, adjN1 = n1, adjE2 = e2, adjN2 = n2;
  if (hasZero && (measure === 'RR' || measure === 'OR')) {
    adjE1 += 0.5; adjN1 += 1.0;
    adjE2 += 0.5; adjN2 += 1.0;
  }

  let effect = 0, logEffect = 0, v = 0, se = 0;
  let ciLow = 0, ciHigh = 0;

  if (measure === 'RR') {
    const p1 = adjE1 / adjN1;
    const p2 = adjE2 / adjN2;
    if (p1 <= 0 || p2 <= 0) return { valid: false, error: 'Zero risk rate' };
    effect = p1 / p2;
    logEffect = Math.log(effect);
    v = (1 / adjE1) - (1 / adjN1) + (1 / adjE2) - (1 / adjN2);
    if (v <= 0 || isNaN(v)) return { valid: false, error: 'Invalid variance' };
    se = Math.sqrt(v);
    ciLow = Math.exp(logEffect - zCrit * se);
    ciHigh = Math.exp(logEffect + zCrit * se);
  } else if (measure === 'OR') {
    const o1 = adjE1 / (adjN1 - adjE1);
    const o2 = adjE2 / (adjN2 - adjE2);
    if (o1 <= 0 || o2 <= 0) return { valid: false, error: 'Zero odds' };
    effect = o1 / o2;
    logEffect = Math.log(effect);
    v = (1 / adjE1) + (1 / (adjN1 - adjE1)) + (1 / adjE2) + (1 / (adjN2 - adjE2));
    if (v <= 0 || isNaN(v)) return { valid: false, error: 'Invalid variance' };
    se = Math.sqrt(v);
    ciLow = Math.exp(logEffect - zCrit * se);
    ciHigh = Math.exp(logEffect + zCrit * se);
  } else if (measure === 'RD') {
    const p1 = e1 / n1;
    const p2 = e2 / n2;
    effect = p1 - p2;
    logEffect = effect; // RD is on the linear scale
    v = (p1 * (1 - p1) / n1) + (p2 * (1 - p2) / n2);
    if (v <= 0) v = (1 / (n1 + n2)) * 2; // conservative fallback for double-zero RD
    se = Math.sqrt(v);
    ciLow = effect - zCrit * se;
    ciHigh = effect + zCrit * se;
  }

  return {
    valid: true,
    hasZero,
    isDoubleZero,
    effect,
    logEffect,
    variance: v,
    se,
    ciLow,
    ciHigh
  };
}

/**
 * Computes individual study effect size, variance, SE, and 95% CI for continuous data.
 */
function calculateContinuousStudyEffect(s, measure, zCrit) {
  let m1 = Number(String(s.m1).replace(/,/g, ''));
  let s1 = Number(String(s.s1).replace(/,/g, ''));
  let n1 = Number(String(s.n1).replace(/,/g, ''));
  let m2 = Number(String(s.m2).replace(/,/g, ''));
  let s2 = Number(String(s.s2).replace(/,/g, ''));
  let n2 = Number(String(s.n2).replace(/,/g, ''));

  if (isNaN(m1) || isNaN(m2)) return { valid: false, error: 'Means must be numeric' };
  if (n1 <= 1 || n2 <= 1) return { valid: false, error: 'Sample size must be > 1 per arm' };
  if (s1 <= 0 || s2 <= 0) return { valid: false, error: 'Standard deviations must be > 0' };

  let effect = 0, logEffect = 0, v = 0, se = 0;
  let ciLow = 0, ciHigh = 0;

  if (measure === 'MD') {
    effect = m1 - m2;
    logEffect = effect; // linear scale
    v = (s1 * s1 / n1) + (s2 * s2 / n2);
    se = Math.sqrt(v);
    ciLow = effect - zCrit * se;
    ciHigh = effect + zCrit * se;
  } else if (measure === 'SMD') {
    const df = n1 + n2 - 2;
    const pooledSd = Math.sqrt(((n1 - 1) * s1 * s1 + (n2 - 1) * s2 * s2) / df);
    if (pooledSd <= 0) return { valid: false, error: 'Pooled SD is non-positive' };
    const cohenD = (m1 - m2) / pooledSd;
    const J = 1 - (3 / (4 * df - 1));
    const hedgesG = cohenD * J;
    effect = hedgesG;
    logEffect = effect;
    const v_d = ((n1 + n2) / (n1 * n2)) + ((cohenD * cohenD) / (2 * (n1 + n2)));
    v = (J * J) * v_d;
    se = Math.sqrt(v);
    ciLow = effect - zCrit * se;
    ciHigh = effect + zCrit * se;
  }

  return {
    valid: true,
    effect,
    logEffect,
    variance: v,
    se,
    ciLow,
    ciHigh
  };
}

// ═══════════════════════════════════════════════════════════════
// RIGOROUS STATISTICAL POOLING ENGINE (Fixed & Random Effects)
// ═══════════════════════════════════════════════════════════════
// INCOMPLETE BETA & STUDENT'S T EXACT DISTRIBUTIONS
// ═══════════════════════════════════════════════════════════════

function metaBetacf(a, b, x) {
  const MAXIT = 100, EPS = 1e-10, FPMIN = 1e-30;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

function metaIbeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(metaLogGamma(a + b) - metaLogGamma(a) - metaLogGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return bt * metaBetacf(a, b, x) / a;
  return 1 - bt * metaBetacf(b, a, 1 - x) / b;
}

function metaTCdfTwoTailed(t, df) {
  if (df <= 0) return 1.0;
  const x = df / (df + t * t);
  return Math.max(0, Math.min(1.0, metaIbeta(df / 2, 0.5, x)));
}

/**
 * Two-tailed critical t-value computed accurately for any df and alpha.
 */
function getTCritical(df, alpha = 0.05) {
  if (df <= 0) return 1.96;
  if (alpha <= 0 || alpha >= 1) alpha = 0.05;
  let low = 0, high = 100;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (metaTCdfTwoTailed(mid, df) > alpha) low = mid;
    else high = mid;
  }
  return Number(low.toFixed(4));
}

/**
 * Egger's linear regression test for funnel plot asymmetry.
 * Standard normal deviate (logEffect / SE) vs precision (1 / SE).
 * Strictly evaluated using Student's t distribution with df = k - 2.
 */
function calculateEggerTest(studiesEvaluated) {
  if (!studiesEvaluated || studiesEvaluated.length < 3) {
    return {
      applicable: false,
      k: studiesEvaluated ? studiesEvaluated.length : 0,
      intercept: null,
      se: null,
      tStat: null,
      pValue: null,
      hasAsymmetry: false,
      warning: 'Egger regression requires k >= 3 studies',
      message: 'Egger regression requires k >= 3 studies'
    };
  }
  const n = studiesEvaluated.length;
  let sumX = 0, sumY = 0, sumXY = 0, sumXX = 0;
  for (const s of studiesEvaluated) {
    const se = s.calc.se || (s.calc.variance ? Math.sqrt(s.calc.variance) : 0);
    const eff = s.calc.logEffect;
    const x = 1.0 / se; // precision
    const y = eff / se; // standard normal deviate
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  const ssXX = sumXX - n * meanX * meanX;
  const ssXY = sumXY - n * meanX * meanY;
  if (Math.abs(ssXX) < 1e-12) {
    return { applicable: false, k: n, intercept: null, message: 'Variance across precision is zero', hasAsymmetry: false };
  }
  const slope = ssXY / ssXX;
  const intercept = meanY - slope * meanX;
  let rss = 0;
  for (const s of studiesEvaluated) {
    const x = 1.0 / s.calc.se;
    const y = s.calc.logEffect / s.calc.se;
    const yPred = intercept + slope * x;
    rss += (y - yPred) * (y - yPred);
  }
  const df = n - 2;
  const s2 = rss / df;
  const seIntercept = Math.sqrt(s2 * (1.0 / n + (meanX * meanX) / ssXX));
  const tStat = seIntercept > 0 ? intercept / seIntercept : 0;
  // Student's t distribution with df = k - 2 per Sterne & Egger
  const pVal = metaTCdfTwoTailed(Math.abs(tStat), df);
  const kUnder10Warning = n < 10 ? "Egger's test not recommended for k < 10" : null;

  return {
    applicable: true,
    k: n,
    intercept,
    se: seIntercept,
    tStat,
    pValue: pVal,
    // Cochrane guidelines: testing for funnel plot asymmetry is only recommended for k >= 10
    hasAsymmetry: n >= 10 && pVal < 0.10,
    warning: kUnder10Warning,
    message: kUnder10Warning || (pVal < 0.10 ? 'Significant funnel plot asymmetry detected (P < 0.10)' : 'No significant asymmetry detected')
  };
}

/**
 * REML estimation of between-study variance (tau^2) via Fisher scoring
 */
function calculateREMLTau2(evaluated, initialTau2 = 0) {
  let tau2 = Math.max(0, initialTau2);
  const maxIter = 100;
  const tol = 1e-6;
  for (let iter = 0; iter < maxIter; iter++) {
    let sumW = 0, sumW2 = 0, sumW3 = 0, sumWY = 0;
    const k = evaluated.length;
    for (let i = 0; i < k; i++) {
      const v = evaluated[i].calc.variance;
      const w = 1.0 / (v + tau2);
      sumW += w;
      sumW2 += w * w;
      sumW3 += w * w * w;
      sumWY += w * evaluated[i].calc.logEffect;
    }
    const mu = sumWY / sumW;
    let sumW2Dev2 = 0;
    for (let i = 0; i < k; i++) {
      const v = evaluated[i].calc.variance;
      const w = 1.0 / (v + tau2);
      const dev = evaluated[i].calc.logEffect - mu;
      sumW2Dev2 += w * w * dev * dev;
    }
    const score = 0.5 * (sumW2Dev2 - sumW + (sumW2 / sumW));
    const info = 0.5 * (sumW2 - (2.0 * sumW3 / sumW) + ((sumW2 * sumW2) / (sumW * sumW)));
    if (info <= 1e-12) break;
    const delta = score / info;
    const nextTau2 = Math.max(0, tau2 + delta);
    if (Math.abs(nextTau2 - tau2) < tol || Math.abs(score) < tol) {
      tau2 = nextTau2;
      break;
    }
    tau2 = nextTau2;
  }
  return tau2;
}

/**
 * Executes statistical pooling across all eligible studies.
 */
function executeMetaAnalysis(state) {
  if (state && state.modelType !== undefined && state.model === undefined) {
    throw new Error('executeMetaAnalysis: use field "model", not "modelType". Got modelType=' + state.modelType);
  }

  const confLevel = state.confLevel || 0.95;
  const zCrit = confLevel === 0.99 ? 2.576 : 1.96;
  const isRatio = (state.outcomeType === 'binary' && (state.effectMeasure === 'RR' || state.effectMeasure === 'OR'));

  const evaluated = [];
  const errors = [];
  const warnings = [];

  const eligibleStudies = (state.studies || []).filter(s => {
    if (s.includedInPool === false) return false;
    if (state.outcomeType === 'binary' && (s.outcomeType === 'hierarchical' || (s.abstract && /win ratio|hierarchical outcome|stratified outcome/i.test(s.abstract)))) {
      warnings.push(`Study "${s.studyId || s.title || s.id}" excluded from binary pooling: Hierarchical/win ratio outcome requires specialized analysis per Cochrane §6.4.1.`);
      return false;
    }
    return true;
  });

  if (eligibleStudies.length < 2) {
    const suggestedCount = (state.studies || []).filter(s => s.suggestedCounts && !s.verified).length;
    if (suggestedCount > 0 && eligibleStudies.length + suggestedCount >= 2) {
      warnings.push(`${suggestedCount} ${suggestedCount === 1 ? 'study has' : 'studies have'} extracted values (2×2 counts or reported ratios) awaiting confirmation. Click "✓ Confirm All Suggested" to pool them.`);
    } else {
      const total = (state.studies || []).length;
      const hint = total === 0
        ? ' No included studies are loaded: include studies in Step 3 or add them manually.'
        : (eligibleStudies.length + suggestedCount === 0
          ? ` None of the ${total} included abstracts reports 2×2 counts or a ratio with 95% CI. Enter values from the full texts (✏️ / + Manual Entry) or import a CSV.`
          : ' Enter values for more studies from the full texts or import a CSV.');
      errors.push(`At least 2 studies are required for quantitative meta-analysis (pooled so far: ${eligibleStudies.length}${suggestedCount > 0 ? `, suggested awaiting confirmation: ${suggestedCount}` : ''}).${hint}`);
    }
    return {
      isValid: false,
      errors,
      warnings,
      studiesEvaluated: [],
      pooled: null
    };
  }

  let totalN1 = 0, totalN2 = 0, totalE1 = 0, totalE2 = 0;

  for (let i = 0; i < eligibleStudies.length; i++) {
    const s = eligibleStudies[i];
    let calc = null;
    if (state.outcomeType === 'binary') {
      calc = calculateBinaryStudyEffect(s, state.effectMeasure, zCrit);
      if (calc.valid) {
        if (calc.isDoubleZero) {
          if (state.excludeDoubleZeros !== false && (state.effectMeasure === 'RR' || state.effectMeasure === 'OR')) {
            warnings.push(`Study "${s.studyId}": 0 events in both treatment and control arms; excluded from ${state.effectMeasure} pooling per Cochrane Handbook §10.4.4.1.`);
            continue;
          }
          warnings.push(`Study "${s.studyId}" had 0 events in both treatment and control arms; 0.5 continuity correction applied per protocol.`);
        } else if (calc.hasZero) {
          warnings.push(`Study "${s.studyId}" had zero events in at least one arm; continuity correction (0.5) applied.`);
        }
        totalN1 += Number(s.n1) || 0;
        totalN2 += Number(s.n2) || 0;
        totalE1 += Number(s.e1) || 0;
        totalE2 += Number(s.e2) || 0;
      }
    } else {
      calc = calculateContinuousStudyEffect(s, state.effectMeasure, zCrit);
      if (calc.valid) {
        totalN1 += Number(s.n1) || 0;
        totalN2 += Number(s.n2) || 0;
      }
    }

    if (!calc || !calc.valid) {
      errors.push(`Study "${s.studyId}": ${calc ? calc.error : 'Invalid data inputs'}`);
      continue;
    }

    evaluated.push({
      ...s,
      calc,
      wFE: 1.0 / calc.variance
    });
  }

  const givStudies = evaluated.filter(s => s.calc && s.calc.isGIV);
  if (givStudies.length > 0) {
    warnings.push(`${givStudies.length} ${givStudies.length === 1 ? 'study contributes' : 'studies contribute'} a reported ratio estimate with 95% CI (no 2×2 counts), pooled on the log scale by generic inverse-variance (Cochrane Handbook §10.3). Event totals exclude ${givStudies.length === 1 ? 'this study' : 'these studies'}.`);
    const mismatched = givStudies.filter(s => s.calc.reportedMeasure && s.calc.reportedMeasure !== state.effectMeasure);
    if (mismatched.length > 0) {
      warnings.push(`Mixed effect measures: ${mismatched.map(s => `"${s.studyId}" reports ${s.calc.reportedMeasure}`).join('; ')}, pooled alongside ${state.effectMeasure}. HR, RR and OR approximate each other only when events are rare; interpret the pooled estimate cautiously.`);
    }
  }

  if (evaluated.length < 2) {
    errors.push(`Fewer than 2 studies have valid numerical data for ${state.effectMeasure} pooling.`);
    return {
      isValid: false,
      errors,
      warnings,
      studiesEvaluated: evaluated,
      pooled: null
    };
  }

  // 1. Fixed-Effect Inverse-Variance Pooling
  const sumW_FE = evaluated.reduce((acc, s) => acc + s.wFE, 0);
  const pooledTheta_FE = evaluated.reduce((acc, s) => acc + s.wFE * s.calc.logEffect, 0) / sumW_FE;
  const se_FE = 1.0 / Math.sqrt(sumW_FE);

  // 2. Heterogeneity Statistics (Cochran's Q, df, I², DerSimonian-Laird or REML tau²)
  const Q = evaluated.reduce((acc, s) => acc + s.wFE * Math.pow(s.calc.logEffect - pooledTheta_FE, 2), 0);
  const df = evaluated.length - 1;
  const pChi2 = metaChiSquarePValue(Q, df);
  const I2 = Math.max(0, (Q - df) / (Q > 0 ? Q : 1)) * 100;

  const sumW_FE_sq = evaluated.reduce((acc, s) => acc + s.wFE * s.wFE, 0);
  const C = sumW_FE - (sumW_FE_sq / sumW_FE);
  const tau2_DL = C > 0 ? Math.max(0, (Q - df) / C) : 0;

  const isReml = (state.tau2Method === 'reml' || state.tauMethod === 'reml');
  const tau2 = isReml ? calculateREMLTau2(evaluated, tau2_DL) : tau2_DL;
  const tau = Math.sqrt(tau2);

  let heterogeneitySeverity = 'Low';
  if (I2 >= 75) {
    heterogeneitySeverity = 'High';
    warnings.push(`Substantial statistical heterogeneity detected (I² = ${I2.toFixed(1)}%). Random-effects modeling strongly advised.`);
  } else if (I2 >= 50) {
    heterogeneitySeverity = 'Moderate';
  }

  // 3. Pooling (Fixed or Random Effects, with optional Hartung-Knapp-Sidik-Jonkman adjustment)
  let pooledTheta = pooledTheta_FE;
  let pooledSe = se_FE;
  const isHksj = state.model === 'random' && (state.method === 'hksj' || state.useHksj === true || state.hksj === true);

  if (state.model === 'random') {
    evaluated.forEach(s => {
      s.wRE = 1.0 / (s.calc.variance + tau2);
    });
    const sumW_RE = evaluated.reduce((acc, s) => acc + s.wRE, 0);
    pooledTheta = evaluated.reduce((acc, s) => acc + s.wRE * s.calc.logEffect, 0) / sumW_RE;
    pooledSe = 1.0 / Math.sqrt(sumW_RE);

    if (isHksj && evaluated.length >= 2) {
      const qHKSJ = (1.0 / (evaluated.length - 1)) * evaluated.reduce((acc, s) => acc + s.wRE * Math.pow(s.calc.logEffect - pooledTheta, 2), 0);
      const qHKSJ_adj = Math.max(1.0, qHKSJ);
      pooledSe = Math.sqrt(qHKSJ_adj) * pooledSe;
    }

    evaluated.forEach(s => {
      s.weightPct = (s.wRE / sumW_RE) * 100;
    });
  } else {
    evaluated.forEach(s => {
      s.weightPct = (s.wFE / sumW_FE) * 100;
    });
  }

  // 4. Test of Overall Effect (Z or t and P-value)
  const zScore = Math.abs(pooledTheta) / pooledSe;
  let pValue;
  let effectiveCrit = zCrit;
  if (isHksj && evaluated.length >= 2) {
    const dfHKSJ = evaluated.length - 1;
    effectiveCrit = getTCritical(dfHKSJ, 1 - confLevel);
    pValue = metaTCdfTwoTailed(zScore, dfHKSJ);
  } else {
    pValue = 2.0 * (1.0 - metaNormalCdf(zScore));
  }

  // 5. Bounds on Natural vs Log scale
  let pointEstimate = pooledTheta;
  let ciLow = pooledTheta - effectiveCrit * pooledSe;
  let ciHigh = pooledTheta + effectiveCrit * pooledSe;

  if (isRatio) {
    pointEstimate = Math.exp(pooledTheta);
    ciLow = Math.exp(pooledTheta - effectiveCrit * pooledSe);
    ciHigh = Math.exp(pooledTheta + effectiveCrit * pooledSe);
  }

  // 6. Prediction Interval (using Student's t distribution with df = k - 2 for k >= 3)
  let piLow = null;
  let piHigh = null;
  if (evaluated.length >= 3 && typeof tau2 === 'number' && tau2 >= 0) {
    const tCrit = getTCritical(evaluated.length - 2, 1 - confLevel);
    const piSe = Math.sqrt(pooledSe * pooledSe + tau2);
    piLow = pooledTheta - tCrit * piSe;
    piHigh = pooledTheta + tCrit * piSe;
    if (isRatio) {
      piLow = Math.exp(piLow);
      piHigh = Math.exp(piHigh);
    }
  }

  // 7. Small-Study Effects (Egger test)
  const egger = calculateEggerTest(evaluated);

  return {
    isValid: true,
    errors,
    warnings,
    studiesEvaluated: evaluated,
    pooled: {
      model: state.model,
      measure: state.effectMeasure,
      isRatio,
      pointEstimate,
      ciLow,
      ciHigh,
      piLow,
      piHigh,
      logEstimate: pooledTheta,
      se: pooledSe,
      zScore,
      pValue,
      Q,
      df,
      pChi2,
      I2,
      tau2,
      tau,
      tau2Method: isReml ? 'reml' : 'dl',
      isHksj: !!isHksj,
      kStudies: evaluated.length,
      heterogeneitySeverity,
      totalN1,
      totalN2,
      totalE1,
      totalE2,
      egger
    }
  };
}

/**
 * Executes Leave-One-Out Sensitivity Analysis: calculates pooled results omitting each study in turn.
 * Restricts strictly to confirmed, verified pooled studies.
 */
function executeLeaveOneOutAnalysis(state) {
  const eligibleStudies = (state.studies || []).filter(s =>
    s.includedInPool === true && s.verified === true && s.status !== 'suggested'
  );
  if (eligibleStudies.length < 3) return null;

  const runs = [];
  for (let i = 0; i < eligibleStudies.length; i++) {
    const omitted = eligibleStudies[i];
    const subset = eligibleStudies.filter((_, idx) => idx !== i);
    const subState = {
      ...state,
      studies: subset
    };
    const res = executeMetaAnalysis(subState);
    if (res.isValid && res.pooled) {
      runs.push({
        omittedStudyId: omitted.studyId,
        design: omitted.design,
        pooled: res.pooled
      });
    }
  }
  return runs;
}

// ═══════════════════════════════════════════════════════════════
// 1. FOREST PLOT GENERATOR (Mandatory Cochrane/BMJ Vector Plot)
// ═══════════════════════════════════════════════════════════════

/**
 * Renders a publication-grade SVG forest plot with clear directional indicators,
 * weight-proportional marker boxes, summary diamond, and footnotes.
 */
function renderForestPlotSVG(state, results) {
  if (!results || !results.isValid || !results.pooled) {
    const studies = (state && Array.isArray(state.studies)) ? state.studies : [];
    const confirmedCount = studies.filter(s => s.includedInPool === true && s.verified === true && s.status !== 'suggested').length;
    const suggestedCount = studies.filter(s => s.suggestedCounts && !s.verified).length;

    if (confirmedCount + suggestedCount >= 2 && suggestedCount > 0) {
      return `<div style="padding:40px 24px;text-align:center;color:#0f172a;font-size:0.95rem;background:linear-gradient(135deg,#f0fdfa 0%,#e6fffa 100%);border-radius:10px;border:1.5px dashed #0f6b6b">
        <div style="font-size:1.1rem;font-weight:700;color:#0f6b6b;margin-bottom:8px;">📊 Forest Plot Ready to Generate</div>
        <p style="margin:0 0 16px;color:#334155;font-size:0.88rem;max-width:560px;margin-left:auto;margin-right:auto;line-height:1.5;">
          <strong>${suggestedCount}</strong> ${suggestedCount === 1 ? 'study has' : 'studies have'} extracted values (2×2 counts or a reported HR/RR/OR with 95% CI) awaiting reviewer confirmation${confirmedCount > 0 ? ` (${confirmedCount} already confirmed)` : ''}. Verify the suggested counts in the table below or confirm all to pool and render the Forest Plot.
        </p>
        <button type="button" onclick="confirmAllSuggestedStudies()" style="padding:9px 18px;font-size:0.88rem;font-weight:700;background:#0f6b6b;color:#fff;border:none;border-radius:8px;cursor:pointer;box-shadow:0 2px 8px rgba(15,107,107,0.2);">✓ Confirm All Suggested &amp; Render Plot</button>
      </div>`;
    }

    return `<div style="padding:40px 24px;text-align:center;color:#64748b;font-size:0.95rem;background:#f8fafc;border-radius:10px;border:1px dashed #cbd5e1">
      <div style="font-size:1.05rem;font-weight:700;color:#334155;margin-bottom:8px;">📊 No Forest Plot Available Yet</div>
      <p style="margin:0 0 14px;font-size:0.86rem;max-width:600px;margin-left:auto;margin-right:auto;line-height:1.5;">
        At least <strong>2</strong> eligible studies with complete numerical counts are required for statistical pooling (currently <strong>${confirmedCount}</strong> confirmed${suggestedCount > 0 ? `, <strong>${suggestedCount}</strong> suggested` : ''} out of ${studies.length} included). SysRevAI looks for raw 2×2 counts and, failing that, a reported HR/RR/OR with its 95% CI; abstracts that report neither (narrative summaries, p-values only) need values entered from the full text.
      </p>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
        <button type="button" onclick="openImportStudyModal()" style="padding:8px 14px;font-size:0.84rem;font-weight:600;background:#0f6b6b;color:#fff;border:none;border-radius:6px;cursor:pointer;">+ Enter / Upload Study Counts</button>
        <button type="button" onclick="triggerMetaCSVImport()" style="padding:8px 14px;font-size:0.84rem;font-weight:600;background:#fff;color:#334155;border:1px solid #cbd5e1;border-radius:6px;cursor:pointer;">📥 Import CSV</button>
      </div>
    </div>`;
  }

  const { studiesEvaluated, pooled } = results;
  const isRatio = pooled.isRatio;

  const rowHeight = 36;
  const headerHeight = 72;
  const footerHeight = 114;
  const numStudies = studiesEvaluated.length;
  const totalHeight = headerHeight + (numStudies * rowHeight) + footerHeight;
  const totalWidth = 980;

  const colX = {
    study: 24,
    exp: 260,
    ctrl: 370,
    weight: 480,
    plotStart: 550,
    plotEnd: 820,
    effect: 840
  };

  const plotWidth = colX.plotEnd - colX.plotStart;

  let minVal = pooled.ciLow;
  let maxVal = pooled.ciHigh;

  studiesEvaluated.forEach(s => {
    if (s.calc.ciLow < minVal) minVal = s.calc.ciLow;
    if (s.calc.ciHigh > maxVal) maxVal = s.calc.ciHigh;
  });

  let scaleMin, scaleMax, noEffectVal;
  if (isRatio) {
    noEffectVal = 1.0;
    scaleMin = Math.max(0.05, Math.min(0.2, minVal * 0.8));
    scaleMax = Math.min(20.0, Math.max(5.0, maxVal * 1.25));
  } else {
    noEffectVal = 0.0;
    const span = Math.max(Math.abs(minVal), Math.abs(maxVal), 1.0) * 1.35;
    scaleMin = -span;
    scaleMax = span;
  }

  function valToX(val) {
    if (isRatio) {
      const clamped = Math.max(scaleMin, Math.min(scaleMax, val));
      const logMin = Math.log(scaleMin);
      const logMax = Math.log(scaleMax);
      return colX.plotStart + ((Math.log(clamped) - logMin) / (logMax - logMin)) * plotWidth;
    } else {
      const clamped = Math.max(scaleMin, Math.min(scaleMax, val));
      return colX.plotStart + ((clamped - scaleMin) / (scaleMax - scaleMin)) * plotWidth;
    }
  }

  const noEffectX = valToX(noEffectVal);
  const pooledX = valToX(pooled.pointEstimate);
  const pooledLowX = valToX(pooled.ciLow);
  const pooledHighX = valToX(pooled.ciHigh);

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${totalHeight}" width="100%" height="100%" style="background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <defs>
    <style>
      .fp-title { font-size: 13.5px; font-weight: 700; fill: #0f172a; }
      .fp-header { font-size: 11px; font-weight: 700; fill: #334155; }
      .fp-text { font-size: 11.5px; fill: #1e293b; }
      .fp-text-bold { font-size: 11.5px; font-weight: 700; fill: #0f172a; }
      .fp-muted { font-size: 10px; fill: #64748b; }
      .fp-line { stroke: #cbd5e1; stroke-width: 1; }
      .fp-axis { stroke: #334155; stroke-width: 1.2; }
      .fp-ref { stroke: #0f172a; stroke-width: 1.2; }
      .fp-pooled-ref { stroke: #dc2626; stroke-width: 1; stroke-dasharray: 4,3; }
      .fp-whisker { stroke: #0f172a; stroke-width: 1.5; stroke-linecap: round; }
      .fp-box { fill: #0f6b6b; stroke: #0a4a4a; stroke-width: 1; }
      .fp-diamond { fill: #0a4a4a; stroke: #042f2e; stroke-width: 1.5; }
    </style>
  </defs>

  <!-- Title Banner -->
  <text x="24" y="24" class="fp-title">${escapeXml(state.outcomeName)} — ${escapeXml(pooled.model === 'random' ? 'Random-Effects (DerSimonian-Laird)' : 'Fixed-Effect (Inverse Variance)')} [${escapeXml(state.effectMeasure)}]</text>
  <text x="24" y="40" class="fp-muted">SysRevAI Quantitative Synthesis · Review: ${escapeXml(state.reviewTopic || 'Systematic Review')} · Conf. Interval: ${(state.confLevel * 100)}%</text>

  <!-- Table Header -->
  <line x1="20" y1="48" x2="${totalWidth - 20}" y2="48" class="fp-line" stroke-width="1.5" stroke="#94a3b8"/>
  <text x="${colX.study}" y="63" class="fp-header">Study or Subgroup</text>
  <text x="${colX.exp}" y="63" class="fp-header">${escapeXml(state.interventionLabel)}</text>
  <text x="${colX.ctrl}" y="63" class="fp-header">${escapeXml(state.controlLabel)}</text>
  <text x="${colX.weight}" y="63" class="fp-header">Weight (%)</text>
  <text x="${colX.plotStart + plotWidth / 2}" y="63" class="fp-header" text-anchor="middle">Forest Plot (${escapeXml(state.effectMeasure)})</text>
  <text x="${colX.effect}" y="63" class="fp-header">${escapeXml(state.effectMeasure)} [${(state.confLevel * 100)}% CI]</text>
  <line x1="20" y1="70" x2="${totalWidth - 20}" y2="70" class="fp-line" stroke-width="1.2" stroke="#94a3b8"/>

  <!-- Plot Background Guides -->
  <line x1="${noEffectX}" y1="72" x2="${noEffectX}" y2="${headerHeight + (numStudies * rowHeight) + 24}" class="fp-ref"/>
  <line x1="${pooledX}" y1="72" x2="${pooledX}" y2="${headerHeight + (numStudies * rowHeight) + 12}" class="fp-pooled-ref"/>
`;

  // Draw Study Rows
  studiesEvaluated.forEach((s, idx) => {
    const y = headerHeight + (idx * rowHeight) + 22;
    const estX = valToX(s.calc.effect);
    const lowX = valToX(s.calc.ciLow);
    const highX = valToX(s.calc.ciHigh);
    const boxSize = Math.max(5, Math.min(18, Math.sqrt(s.weightPct) * 2.8));

    const expText = s.calc.isGIV
      ? `Reported ${escapeXml(s.calc.reportedMeasure)}`
      : state.outcomeType === 'binary' 
      ? `${s.e1} / ${s.n1}` 
      : `${Number(s.m1).toFixed(1)} ± ${Number(s.s1).toFixed(1)} (${s.n1})`;
    const ctrlText = s.calc.isGIV
      ? '—'
      : state.outcomeType === 'binary' 
      ? `${s.e2} / ${s.n2}` 
      : `${Number(s.m2).toFixed(1)} ± ${Number(s.s2).toFixed(1)} (${s.n2})`;

    const effectText = `${s.calc.effect.toFixed(2)} [${s.calc.ciLow.toFixed(2)}, ${s.calc.ciHigh.toFixed(2)}]`;
    const displayStudyId = s.studyId && s.studyId.length > 34 ? (s.studyId.slice(0, 32) + '…') : (s.studyId || '');

    if (idx % 2 === 1) {
      svg += `  <rect x="20" y="${y - 16}" width="${totalWidth - 40}" height="${rowHeight}" fill="#f8fafc"/>\n`;
    }

    svg += `  <!-- Row ${idx + 1}: ${escapeXml(s.studyId)} -->
  <text x="${colX.study}" y="${y}" class="fp-text"><title>${escapeXml(s.studyId)}</title>${escapeXml(displayStudyId)}</text>
  <text x="${colX.exp}" y="${y}" class="fp-text">${expText}</text>
  <text x="${colX.ctrl}" y="${y}" class="fp-text">${ctrlText}</text>
  <text x="${colX.weight}" y="${y}" class="fp-text">${s.weightPct.toFixed(1)}%</text>

  <!-- Horizontal CI Whisker -->
  <line x1="${lowX}" y1="${y - 4}" x2="${highX}" y2="${y - 4}" class="fp-whisker"/>
  ${(isRatio ? s.calc.ciLow >= scaleMin : s.calc.ciLow >= scaleMin) 
    ? `<line x1="${lowX}" y1="${y - 8}" x2="${lowX}" y2="${y}" class="fp-whisker"/>` 
    : `<polygon points="${lowX},${y - 4} ${lowX + 6},${y - 8} ${lowX + 6},${y}" fill="#0f172a"/>`}
  ${(isRatio ? s.calc.ciHigh <= scaleMax : s.calc.ciHigh <= scaleMax) 
    ? `<line x1="${highX}" y1="${y - 8}" x2="${highX}" y2="${y}" class="fp-whisker"/>` 
    : `<polygon points="${highX},${y - 4} ${highX - 6},${y - 8} ${highX - 6},${y}" fill="#0f172a"/>`}
  <!-- Weight-Proportional Marker -->
  <rect x="${estX - (boxSize / 2)}" y="${y - 4 - (boxSize / 2)}" width="${boxSize}" height="${boxSize}" class="fp-box"/>

  <text x="${colX.effect}" y="${y}" class="fp-text">${effectText}</text>\n`;
  });

  // Summary Row & Pooled Diamond
  const summaryY = headerHeight + (numStudies * rowHeight) + 20;
  const diamondHalfHeight = 7;
  const diamondPoints = `${pooledLowX},${summaryY} ${pooledX},${summaryY - diamondHalfHeight} ${pooledHighX},${summaryY} ${pooledX},${summaryY + diamondHalfHeight}`;

  const totalExpStr = (state.outcomeType === 'binary' && !pooled.totalN1)
    ? '—'
    : state.outcomeType === 'binary' 
    ? `${pooled.totalE1} / ${pooled.totalN1}` 
    : `N = ${pooled.totalN1}`;
  const totalCtrlStr = (state.outcomeType === 'binary' && !pooled.totalN2)
    ? '—'
    : state.outcomeType === 'binary' 
    ? `${pooled.totalE2} / ${pooled.totalN2}` 
    : `N = ${pooled.totalN2}`;
  const pooledEffectStr = `${pooled.pointEstimate.toFixed(2)} [${pooled.ciLow.toFixed(2)}, ${pooled.ciHigh.toFixed(2)}]`;

  svg += `  <!-- Summary Row Divider -->
  <line x1="20" y1="${summaryY - 14}" x2="${totalWidth - 20}" y2="${summaryY - 14}" class="fp-line" stroke-width="1.2" stroke="#94a3b8"/>
  <text x="${colX.study}" y="${summaryY + 4}" class="fp-text-bold">Total (${(state.confLevel * 100)}% CI)</text>
  <text x="${colX.exp}" y="${summaryY + 4}" class="fp-text-bold">${totalExpStr}</text>
  <text x="${colX.ctrl}" y="${summaryY + 4}" class="fp-text-bold">${totalCtrlStr}</text>
  <text x="${colX.weight}" y="${summaryY + 4}" class="fp-text-bold">100.0%</text>

  <!-- Summary Diamond -->
  <polygon points="${diamondPoints}" class="fp-diamond"/>

  <text x="${colX.effect}" y="${summaryY + 4}" class="fp-text-bold">${pooledEffectStr}</text>

  <!-- Plot Axis & Ticks -->
  <line x1="${colX.plotStart}" y1="${summaryY + 22}" x2="${colX.plotEnd}" y2="${summaryY + 22}" class="fp-axis"/>
`;

  const ticks = isRatio ? [0.1, 0.2, 0.5, 1.0, 2.0, 5.0, 10.0] : [-4, -2, -1, 0, 1, 2, 4];
  ticks.forEach(t => {
    if (isRatio && (t < scaleMin || t > scaleMax)) return;
    if (!isRatio && (t < scaleMin || t > scaleMax)) return;
    const tx = valToX(t);
    svg += `  <line x1="${tx}" y1="${summaryY + 22}" x2="${tx}" y2="${summaryY + 26}" class="fp-axis"/>
  <text x="${tx}" y="${summaryY + 36}" class="fp-muted" text-anchor="middle">${t}</text>\n`;
  });

  // Directional Labels
  const isDesirable = /(survival|cure|remission|response|success|recovery|healed|cleared)/i.test(state.outcomeName);
  const leftLabel = isDesirable ? `Favours ${escapeXml(state.controlLabel)}` : `Favours ${escapeXml(state.interventionLabel)}`;
  const rightLabel = isDesirable ? `Favours ${escapeXml(state.interventionLabel)}` : `Favours ${escapeXml(state.controlLabel)}`;

  svg += `  <text x="${colX.plotStart + 15}" y="${summaryY + 48}" class="fp-muted" text-anchor="start">◀ ${leftLabel}</text>
  <text x="${colX.plotEnd - 15}" y="${summaryY + 48}" class="fp-muted" text-anchor="end">${rightLabel} ▶</text>

  <!-- Footnotes & Statistics -->
  <line x1="20" y1="${summaryY + 54}" x2="${totalWidth - 20}" y2="${summaryY + 54}" class="fp-line" stroke-width="1.2" stroke="#94a3b8"/>
  <text x="24" y="${summaryY + 70}" class="fp-text"><tspan font-weight="700">Heterogeneity:</tspan> Tau² = ${pooled.tau2.toFixed(4)}; Chi² = ${pooled.Q.toFixed(2)}, df = ${pooled.df} (${pooled.pChi2 < 0.001 ? 'P &lt; 0.001' : 'P = ' + pooled.pChi2.toFixed(3)}); I² = ${pooled.I2.toFixed(1)}%</text>
  <text x="24" y="${summaryY + 88}" class="fp-text"><tspan font-weight="700">Test for overall effect:</tspan> ${pooled.isHksj ? 't' : 'Z'} = ${pooled.zScore.toFixed(2)} (${pooled.pValue < 0.001 ? 'P &lt; 0.001' : 'P = ' + pooled.pValue.toFixed(4)}) · Model: ${escapeXml(pooled.model === 'random' ? (pooled.isHksj ? 'Random effects (HKSJ)' : (pooled.tau2Method === 'reml' ? 'Random effects (REML)' : 'Random effects (DerSimonian-Laird)')) : 'Fixed effect (Inverse-Variance)')}</text>
  <text x="${totalWidth - 24}" y="${summaryY + 88}" class="fp-muted" text-anchor="end">SysRevAI · Publication-Quality Forest Plot</text>

</svg>`;

  return svg;
}

// ═══════════════════════════════════════════════════════════════
// 2. FUNNEL PLOT GENERATOR (Conditional Small-Study Effects)
// ═══════════════════════════════════════════════════════════════

/**
 * Renders a publication-grade SVG funnel plot with inverted pseudo 95% confidence limits.
 * Prominently flags that asymmetry is an exploratory assessment of small-study effects, not proof of bias.
 */
function renderFunnelPlotSVG(state, results) {
  const studies = (state && Array.isArray(state.studies)) ? state.studies : [];
  const confirmedCount = studies.filter(s => s.includedInPool === true && s.verified === true && s.status !== 'suggested').length;
  const suggestedCount = studies.filter(s => s.suggestedCounts && !s.verified).length;

  if (!results || !results.isValid || !results.pooled) {
    if (confirmedCount + suggestedCount >= 3 && suggestedCount > 0) {
      return `<div style="padding:40px 24px;text-align:center;color:#0f172a;font-size:0.95rem;background:linear-gradient(135deg,#f0fdfa 0%,#e6fffa 100%);border-radius:10px;border:1.5px dashed #0f6b6b">
        <div style="font-size:1.1rem;font-weight:700;color:#0f6b6b;margin-bottom:8px;">📐 Funnel Plot Ready to Generate</div>
        <p style="margin:0 0 16px;color:#334155;font-size:0.88rem;max-width:560px;margin-left:auto;margin-right:auto;line-height:1.5;">
          <strong>${suggestedCount}</strong> ${suggestedCount === 1 ? 'study has' : 'studies have'} extracted counts awaiting confirmation${confirmedCount > 0 ? ` (${confirmedCount} already confirmed)` : ''}. Confirm them to pool and render the Funnel Plot.
        </p>
        <button type="button" onclick="confirmAllSuggestedStudies()" style="padding:9px 18px;font-size:0.88rem;font-weight:700;background:#0f6b6b;color:#fff;border:none;border-radius:8px;cursor:pointer;">✓ Confirm All Suggested &amp; Render Plot</button>
      </div>`;
    }
    return `<div style="padding:40px 24px;text-align:center;color:#64748b;font-size:0.95rem;background:#f8fafc;border-radius:10px;border:1px dashed #cbd5e1">
      <div style="font-size:1.05rem;font-weight:700;color:#334155;margin-bottom:8px;">📐 No Funnel Plot Available Yet</div>
      <p style="margin:0 0 14px;font-size:0.86rem;max-width:600px;margin-left:auto;margin-right:auto;line-height:1.5;">
        At least <strong>3</strong> eligible studies with complete arm counts are required for Egger's test &amp; funnel plot inspection (currently <strong>${confirmedCount}</strong> confirmed${suggestedCount > 0 ? `, <strong>${suggestedCount}</strong> suggested` : ''} out of ${studies.length} included). Most abstracts omit raw 2×2 counts; enter counts from full text or import a CSV to reach 3+ studies.
      </p>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
        <button type="button" onclick="openImportStudyModal()" style="padding:8px 14px;font-size:0.84rem;font-weight:600;background:#0f6b6b;color:#fff;border:none;border-radius:6px;cursor:pointer;">+ Enter / Upload Study Counts</button>
        <button type="button" onclick="triggerMetaCSVImport()" style="padding:8px 14px;font-size:0.84rem;font-weight:600;background:#fff;color:#334155;border:1px solid #cbd5e1;border-radius:6px;cursor:pointer;">📥 Import CSV</button>
      </div>
    </div>`;
  }

  const { studiesEvaluated, pooled } = results;
  const numStudies = studiesEvaluated.length;

  if (numStudies < 3) {
    return `<div style="padding:36px 20px;text-align:center;color:#64748b;font-size:0.95rem;background:#f8fafc;border-radius:8px;border:1px dashed #cbd5e1">
      <div style="font-size:1.6rem;margin-bottom:8px;">📐</div>
      <div style="font-weight:700;color:#0f172a;margin-bottom:6px;">Funnel Plot Methodologically Withheld (${numStudies} studies)</div>
      <div style="max-width:580px;margin:0 auto;font-size:0.85rem;line-height:1.5;">
        Methodological guidelines (Cochrane Handbook §10.4.3.1) recommend generating funnel plots only when there are at least 10 studies (or minimum 3 for exploratory preview). With fewer studies, the statistical power to distinguish chance scatter from genuine asymmetry is too low.
      </div>
    </div>`;
  }

  const isRatio = pooled.isRatio;
  const totalWidth = 900;
  const totalHeight = 520;

  const margin = { top: 70, right: 60, bottom: 90, left: 80 };
  const plotW = totalWidth - margin.left - margin.right;
  const plotH = totalHeight - margin.top - margin.bottom;

  let maxSe = 0.4;
  studiesEvaluated.forEach(s => {
    if (s.calc.se > maxSe) maxSe = s.calc.se;
  });
  maxSe = Math.max(maxSe * 1.25, 0.4);

  let minLog = pooled.logEstimate - (1.96 * maxSe);
  let maxLog = pooled.logEstimate + (1.96 * maxSe);

  studiesEvaluated.forEach(s => {
    if (s.calc.logEffect < minLog) minLog = s.calc.logEffect;
    if (s.calc.logEffect > maxLog) maxLog = s.calc.logEffect;
  });

  const span = Math.max(Math.abs(minLog - pooled.logEstimate), Math.abs(maxLog - pooled.logEstimate)) * 1.25;
  const xMin = pooled.logEstimate - span;
  const xMax = pooled.logEstimate + span;

  function xToPx(val) {
    return margin.left + ((val - xMin) / (xMax - xMin)) * plotW;
  }

  function seToPy(se) {
    return margin.top + (se / maxSe) * plotH;
  }

  const apexX = xToPx(pooled.logEstimate);
  const apexY = seToPy(0);
  const bottomY = seToPy(maxSe);
  const leftBottomX = xToPx(pooled.logEstimate - 1.96 * maxSe);
  const rightBottomX = xToPx(pooled.logEstimate + 1.96 * maxSe);

  const noEffectLog = isRatio ? Math.log(1.0) : 0.0;
  const noEffectX = xToPx(noEffectLog);

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${totalHeight}" width="100%" height="100%" style="background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <defs>
    <style>
      .fn-title { font-size: 13.5px; font-weight: 700; fill: #0f172a; }
      .fn-sub { font-size: 10px; fill: #64748b; }
      .fn-label { font-size: 11px; fill: #334155; }
      .fn-axis { stroke: #334155; stroke-width: 1.2; }
      .fn-grid { stroke: #f1f5f9; stroke-width: 1; }
      .fn-funnel { fill: rgba(15, 107, 107, 0.05); stroke: #0f6b6b; stroke-width: 1.2; stroke-dasharray: 4,3; }
      .fn-ref { stroke: #0f6b6b; stroke-width: 1.5; }
      .fn-null { stroke: #94a3b8; stroke-width: 1.2; stroke-dasharray: 3,3; }
      .fn-dot { fill: #0f6b6b; stroke: #042f2e; stroke-width: 1.5; }
      .fn-study-text { font-size: 10px; fill: #1e293b; font-weight: 600; }
    </style>
  </defs>

  <!-- Title & Advisory -->
  <text x="24" y="24" class="fn-title">Funnel Plot for Small-Study Effects — ${escapeXml(state.outcomeName)} [${escapeXml(state.effectMeasure)}]</text>
  <text x="24" y="40" class="fn-sub">Exploratory assessment of small-study effects · Symmetry suggests absence of small-trial disparity or publication bias</text>
  <text x="${totalWidth - 24}" y="24" class="fn-sub" text-anchor="end">${numStudies < 10 ? '⚠️ Advisory: k &lt; 10 studies; low power to distinguish chance asymmetry' : 'k = ' + numStudies + ' eligible studies'}</text>

  <!-- Plot Area Background -->
  <rect x="${margin.left}" y="${margin.top}" width="${plotW}" height="${plotH}" fill="#fcfdfd" stroke="#cbd5e1" stroke-width="1"/>

  <!-- Inverted Funnel (Pseudo 95% Confidence Region) -->
  <polygon points="${apexX},${apexY} ${leftBottomX},${bottomY} ${rightBottomX},${bottomY}" class="fn-funnel"/>

  <!-- Null Effect Guide Line -->
  <line x1="${noEffectX}" y1="${margin.top}" x2="${noEffectX}" y2="${margin.top + plotH}" class="fn-null"/>

  <!-- Pooled Effect Center Line -->
  <line x1="${apexX}" y1="${margin.top}" x2="${apexX}" y2="${margin.top + plotH}" class="fn-ref"/>
`;

  const yTicks = [0, maxSe * 0.25, maxSe * 0.5, maxSe * 0.75, maxSe];
  yTicks.forEach(se => {
    const py = seToPy(se);
    svg += `  <line x1="${margin.left}" y1="${py}" x2="${margin.left + plotW}" y2="${py}" class="fn-grid"/>
  <line x1="${margin.left - 5}" y1="${py}" x2="${margin.left}" y2="${py}" class="fn-axis"/>
  <text x="${margin.left - 10}" y="${py + 3}" class="fn-label" text-anchor="end">${se.toFixed(2)}</text>\n`;
  });

  const xTicksCount = 7;
  for (let i = 0; i < xTicksCount; i++) {
    const frac = i / (xTicksCount - 1);
    const tickLog = xMin + frac * (xMax - xMin);
    const px = xToPx(tickLog);
    const displayVal = isRatio ? Math.exp(tickLog).toFixed(2) : tickLog.toFixed(2);
    svg += `  <line x1="${px}" y1="${margin.top + plotH}" x2="${px}" y2="${margin.top + plotH + 5}" class="fn-axis"/>
  <text x="${px}" y="${margin.top + plotH + 18}" class="fn-label" text-anchor="middle">${displayVal}</text>\n`;
  }

  studiesEvaluated.forEach((s) => {
    const cx = xToPx(s.calc.logEffect);
    const cy = seToPy(s.calc.se);
    const labelX = (cx > apexX) ? cx + 8 : cx - 8;
    const anchor = (cx > apexX) ? 'start' : 'end';

    svg += `  <!-- Study Dot: ${escapeXml(s.studyId)} -->
  <circle cx="${cx}" cy="${cy}" r="5.5" class="fn-dot"/>
  <text x="${labelX}" y="${cy + 3.5}" class="fn-study-text" text-anchor="${anchor}">${escapeXml(s.studyId)}</text>\n`;
  });

  const xLabelY = margin.top + plotH + 42;
  const yLabelX = 22;
  const yLabelY = margin.top + (plotH / 2);

  svg += `  <!-- Axis Titles -->
  <text x="${margin.left + plotW / 2}" y="${xLabelY}" class="fn-label" font-weight="700" text-anchor="middle">${escapeXml(state.effectMeasure)} (${isRatio ? 'Logarithmic scale' : 'Linear scale'})</text>
  <text x="${yLabelX}" y="${yLabelY}" class="fn-label" font-weight="700" text-anchor="middle" transform="rotate(-90 ${yLabelX} ${yLabelY})">Standard Error: SE(${escapeXml(state.effectMeasure)}) [Inverted Precision]</text>

  <!-- Legend & Scientific Footnotes -->
  <circle cx="${margin.left + 15}" cy="${xLabelY + 22}" r="5" class="fn-dot"/>
  <text x="${margin.left + 26}" y="${xLabelY + 26}" class="fn-sub">Individual Study</text>

  <line x1="${margin.left + 140}" y1="${xLabelY + 22}" x2="${margin.left + 165}" y2="${xLabelY + 22}" class="fn-ref"/>
  <text x="${margin.left + 172}" y="${xLabelY + 26}" class="fn-sub">Pooled Effect: ${pooled.pointEstimate.toFixed(2)}</text>

  <line x1="${margin.left + 290}" y1="${xLabelY + 22}" x2="${margin.left + 315}" y2="${xLabelY + 22}" class="fn-null"/>
  <text x="${margin.left + 322}" y="${xLabelY + 26}" class="fn-sub">Null-Effect Line (${isRatio ? '1.0' : '0.0'})</text>

  <polygon points="${margin.left + 430},${xLabelY + 16} ${margin.left + 425},${xLabelY + 26} ${margin.left + 435},${xLabelY + 26}" class="fn-funnel"/>
  <text x="${margin.left + 442}" y="${xLabelY + 26}" class="fn-sub">Pseudo 95% Confidence Limits</text>

  <text x="${totalWidth - margin.right}" y="${xLabelY + 26}" class="fn-sub" text-anchor="end">Cochrane / PRISMA Small-Study Diagnostic</text>

</svg>`;

  return svg;
}

// ═══════════════════════════════════════════════════════════════
// 3. SENSITIVITY ANALYSIS PLOT (Leave-One-Out Influence Plot)
// ═══════════════════════════════════════════════════════════════

/**
 * Renders a publication-grade SVG sensitivity forest plot showing the pooled effect
 * when each individual study is omitted, identifying outlier or dominating studies.
 */
function renderSensitivityPlotSVG(state, results) {
  const studies = (state && Array.isArray(state.studies)) ? state.studies : [];
  const confirmedCount = studies.filter(s => s.includedInPool === true && s.verified === true && s.status !== 'suggested').length;
  const suggestedCount = studies.filter(s => s.suggestedCounts && !s.verified).length;

  if (!results || !results.isValid || !results.pooled) {
    if (confirmedCount + suggestedCount >= 3 && suggestedCount > 0) {
      return `<div style="padding:40px 24px;text-align:center;color:#0f172a;font-size:0.95rem;background:linear-gradient(135deg,#f0fdfa 0%,#e6fffa 100%);border-radius:10px;border:1.5px dashed #0f6b6b">
        <div style="font-size:1.1rem;font-weight:700;color:#0f6b6b;margin-bottom:8px;">🔍 Sensitivity Plot Ready to Generate</div>
        <p style="margin:0 0 16px;color:#334155;font-size:0.88rem;max-width:560px;margin-left:auto;margin-right:auto;line-height:1.5;">
          <strong>${suggestedCount}</strong> ${suggestedCount === 1 ? 'study has' : 'studies have'} extracted counts awaiting confirmation${confirmedCount > 0 ? ` (${confirmedCount} already confirmed)` : ''}. Confirm them to run leave-one-out sensitivity analysis.
        </p>
        <button type="button" onclick="confirmAllSuggestedStudies()" style="padding:9px 18px;font-size:0.88rem;font-weight:700;background:#0f6b6b;color:#fff;border:none;border-radius:8px;cursor:pointer;">✓ Confirm All Suggested &amp; Render Plot</button>
      </div>`;
    }
    return `<div style="padding:40px 24px;text-align:center;color:#64748b;font-size:0.95rem;background:#f8fafc;border-radius:10px;border:1px dashed #cbd5e1">
      <div style="font-size:1.05rem;font-weight:700;color:#334155;margin-bottom:8px;">🔍 No Sensitivity Plot Available Yet</div>
      <p style="margin:0 0 14px;font-size:0.86rem;max-width:600px;margin-left:auto;margin-right:auto;line-height:1.5;">
        At least <strong>3</strong> eligible studies with complete arm counts are required for leave-one-out sensitivity analysis (currently <strong>${confirmedCount}</strong> confirmed${suggestedCount > 0 ? `, <strong>${suggestedCount}</strong> suggested` : ''} out of ${studies.length} included). Enter counts from full text or import a CSV to reach 3+ studies.
      </p>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
        <button type="button" onclick="openImportStudyModal()" style="padding:8px 14px;font-size:0.84rem;font-weight:600;background:#0f6b6b;color:#fff;border:none;border-radius:6px;cursor:pointer;">+ Enter / Upload Study Counts</button>
        <button type="button" onclick="triggerMetaCSVImport()" style="padding:8px 14px;font-size:0.84rem;font-weight:600;background:#fff;color:#334155;border:1px solid #cbd5e1;border-radius:6px;cursor:pointer;">📥 Import CSV</button>
      </div>
    </div>`;
  }

  const sensitivityRuns = executeLeaveOneOutAnalysis(state);
  if (!sensitivityRuns || sensitivityRuns.length < 2) {
    return `<div style="padding:36px 20px;text-align:center;color:#64748b;font-size:0.95rem;background:#f8fafc;border-radius:8px;border:1px dashed #cbd5e1">
      🔍 <strong>Leave-One-Out Sensitivity Analysis requires at least 3 eligible studies.</strong> (Current: ${state.studies.filter(s => s.includedInPool !== false).length} studies).
    </div>`;
  }

  META_ANALYSIS_STATE.sensitivityRuns = sensitivityRuns;

  const pooled = results.pooled;
  const isRatio = pooled.isRatio;

  const rowHeight = 36;
  const headerHeight = 72;
  const numRows = sensitivityRuns.length + 1;
  const footerHeight = 90;
  const totalHeight = headerHeight + (numRows * rowHeight) + footerHeight;
  const totalWidth = 980;

  const colX = {
    study: 24,
    design: 290,
    plotStart: 380,
    plotEnd: 710,
    effect: 730,
    i2: 870
  };

  const plotWidth = colX.plotEnd - colX.plotStart;

  let minVal = pooled.ciLow;
  let maxVal = pooled.ciHigh;
  sensitivityRuns.forEach(r => {
    if (r.pooled.ciLow < minVal) minVal = r.pooled.ciLow;
    if (r.pooled.ciHigh > maxVal) maxVal = r.pooled.ciHigh;
  });

  let scaleMin, scaleMax, noEffectVal;
  if (isRatio) {
    noEffectVal = 1.0;
    scaleMin = Math.max(0.05, Math.min(0.2, minVal * 0.8));
    scaleMax = Math.min(20.0, Math.max(5.0, maxVal * 1.25));
  } else {
    noEffectVal = 0.0;
    const span = Math.max(Math.abs(minVal), Math.abs(maxVal), 1.0) * 1.35;
    scaleMin = -span;
    scaleMax = span;
  }

  function valToX(val) {
    if (isRatio) {
      const clamped = Math.max(scaleMin, Math.min(scaleMax, val));
      const logMin = Math.log(scaleMin);
      const logMax = Math.log(scaleMax);
      return colX.plotStart + ((Math.log(clamped) - logMin) / (logMax - logMin)) * plotWidth;
    } else {
      const clamped = Math.max(scaleMin, Math.min(scaleMax, val));
      return colX.plotStart + ((clamped - scaleMin) / (scaleMax - scaleMin)) * plotWidth;
    }
  }

  const noEffectX = valToX(noEffectVal);
  const baselinePooledX = valToX(pooled.pointEstimate);

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${totalHeight}" width="100%" height="100%" style="background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <defs>
    <style>
      .sn-title { font-size: 13.5px; font-weight: 700; fill: #0f172a; }
      .sn-header { font-size: 11px; font-weight: 700; fill: #334155; }
      .sn-text { font-size: 11.5px; fill: #1e293b; }
      .sn-text-bold { font-size: 11.5px; font-weight: 700; fill: #0f172a; }
      .sn-muted { font-size: 10px; fill: #64748b; }
      .sn-line { stroke: #cbd5e1; stroke-width: 1; }
      .sn-axis { stroke: #334155; stroke-width: 1.2; }
      .sn-ref { stroke: #0f172a; stroke-width: 1.2; }
      .sn-baseline-ref { stroke: #dc2626; stroke-width: 1.2; stroke-dasharray: 4,3; }
      .sn-whisker { stroke: #0f6b6b; stroke-width: 1.5; stroke-linecap: round; }
      .sn-box { fill: #0f6b6b; stroke: #0a4a4a; stroke-width: 1; }
      .sn-diamond { fill: #0a4a4a; stroke: #042f2e; stroke-width: 1.5; }
    </style>
  </defs>

  <!-- Title Banner -->
  <text x="24" y="24" class="sn-title">Leave-One-Out Sensitivity Analysis — ${escapeXml(state.outcomeName)} [${escapeXml(state.effectMeasure)}]</text>
  <text x="24" y="40" class="sn-muted">Evaluates whether pooled conclusions or statistical heterogeneity depend disproportionately on any single study</text>

  <!-- Table Header -->
  <line x1="20" y1="48" x2="${totalWidth - 20}" y2="48" class="sn-line" stroke-width="1.5" stroke="#94a3b8"/>
  <text x="${colX.study}" y="63" class="sn-header">Omitted Study or Baseline</text>
  <text x="${colX.design}" y="63" class="sn-header">Design</text>
  <text x="${colX.plotStart + plotWidth / 2}" y="63" class="sn-header" text-anchor="middle">Pooled Effect Without Study [95% CI]</text>
  <text x="${colX.effect}" y="63" class="sn-header">Effect [95% CI]</text>
  <text x="${colX.i2}" y="63" class="sn-header">Residual I²</text>
  <line x1="20" y1="70" x2="${totalWidth - 20}" y2="70" class="sn-line" stroke-width="1.2" stroke="#94a3b8"/>

  <!-- Guides -->
  <line x1="${noEffectX}" y1="72" x2="${noEffectX}" y2="${headerHeight + (numRows * rowHeight) + 16}" class="sn-ref"/>
  <line x1="${baselinePooledX}" y1="72" x2="${baselinePooledX}" y2="${headerHeight + (numRows * rowHeight) + 16}" class="sn-baseline-ref"/>
`;

  // Row 0: Overall Baseline (All studies included)
  const baseY = headerHeight + 22;
  const baseLowX = valToX(pooled.ciLow);
  const baseHighX = valToX(pooled.ciHigh);
  const baseDiamondPoints = `${baseLowX},${baseY - 4} ${baselinePooledX},${baseY - 11} ${baseHighX},${baseY - 4} ${baselinePooledX},${baseY + 3}`;

  svg += `  <!-- Baseline Row: All Studies Included -->
  <rect x="20" y="${baseY - 16}" width="${totalWidth - 40}" height="${rowHeight}" fill="#f0fdfa"/>
  <text x="${colX.study}" y="${baseY}" class="sn-text-bold">✔ [All Studies Included] (Baseline)</text>
  <text x="${colX.design}" y="${baseY}" class="sn-text">All</text>
  <polygon points="${baseDiamondPoints}" class="sn-diamond"/>
  <text x="${colX.effect}" y="${baseY}" class="sn-text-bold">${pooled.pointEstimate.toFixed(2)} [${pooled.ciLow.toFixed(2)}, ${pooled.ciHigh.toFixed(2)}]</text>
  <text x="${colX.i2}" y="${baseY}" class="sn-text-bold">${pooled.I2.toFixed(1)}%</text>
  <line x1="20" y1="${baseY + 14}" x2="${totalWidth - 20}" y2="${baseY + 14}" class="sn-line" stroke-dasharray="2,2"/>
`;

  // Rows 1 to k: Each study omitted
  sensitivityRuns.forEach((r, idx) => {
    const y = headerHeight + ((idx + 1) * rowHeight) + 22;
    const estX = valToX(r.pooled.pointEstimate);
    const lowX = valToX(r.pooled.ciLow);
    const highX = valToX(r.pooled.ciHigh);
    const effectStr = `${r.pooled.pointEstimate.toFixed(2)} [${r.pooled.ciLow.toFixed(2)}, ${r.pooled.ciHigh.toFixed(2)}]`;
    const i2Color = (r.pooled.I2 < pooled.I2 - 15) ? '#15803d;font-weight:700' : '#1e293b';

    const fullOmittedLabel = `Omitted: ${r.omittedStudyId}`;
    const displayOmittedId = r.omittedStudyId && r.omittedStudyId.length > 28 ? (r.omittedStudyId.slice(0, 26) + '…') : (r.omittedStudyId || '');
    const displayLabel = `Omitted: ${displayOmittedId}`;

    if (idx % 2 === 1) {
      svg += `  <rect x="20" y="${y - 16}" width="${totalWidth - 40}" height="${rowHeight}" fill="#f8fafc"/>\n`;
    }

    svg += `  <!-- Sensitivity Row ${idx + 1}: Without ${escapeXml(r.omittedStudyId)} -->
  <text x="${colX.study}" y="${y}" class="sn-text"><title>${escapeXml(fullOmittedLabel)}</title>${escapeXml(displayLabel)}</text>
  <text x="${colX.design}" y="${y}" class="sn-muted">${escapeXml(r.design || 'Study')}</text>
  <line x1="${lowX}" y1="${y - 4}" x2="${highX}" y2="${y - 4}" class="sn-whisker"/>
  <line x1="${lowX}" y1="${y - 8}" x2="${lowX}" y2="${y}" class="sn-whisker"/>
  <line x1="${highX}" y1="${y - 8}" x2="${highX}" y2="${y}" class="sn-whisker"/>
  <rect x="${estX - 4}" y="${y - 8}" width="8" height="8" class="sn-box"/>
  <text x="${colX.effect}" y="${y}" class="sn-text">${effectStr}</text>
  <text x="${colX.i2}" y="${y}" class="sn-text" style="fill:${i2Color}">${r.pooled.I2.toFixed(1)}%</text>\n`;
  });

  const axisY = headerHeight + (numRows * rowHeight) + 16;
  svg += `  <!-- Axis -->
  <line x1="${colX.plotStart}" y1="${axisY}" x2="${colX.plotEnd}" y2="${axisY}" class="sn-axis"/>
`;

  const ticks = isRatio ? [0.2, 0.5, 1.0, 2.0, 5.0] : [-4, -2, -1, 0, 1, 2, 4];
  ticks.forEach(t => {
    if (isRatio && (t < scaleMin || t > scaleMax)) return;
    if (!isRatio && (t < scaleMin || t > scaleMax)) return;
    const tx = valToX(t);
    svg += `  <line x1="${tx}" y1="${axisY}" x2="${tx}" y2="${axisY + 4}" class="sn-axis"/>
  <text x="${tx}" y="${axisY + 16}" class="sn-muted" text-anchor="middle">${t}</text>\n`;
  });

  svg += `  <!-- Footnotes -->
  <line x1="20" y1="${axisY + 24}" x2="${totalWidth - 20}" y2="${axisY + 24}" class="sn-line" stroke-width="1.2" stroke="#94a3b8"/>
  <text x="24" y="${axisY + 40}" class="sn-text">Red dashed line indicates baseline pooled estimate (${pooled.pointEstimate.toFixed(2)}). Solid vertical line indicates null effect (${isRatio ? '1.0' : '0.0'}).</text>
  <text x="24" y="${axisY + 54}" class="sn-muted">If excluding a study drastically shifts the point estimate or collapses I², that trial acts as an influential outlier.</text>
  <text x="${totalWidth - 24}" y="${axisY + 54}" class="sn-muted" text-anchor="end">SysRevAI · Leave-One-Out Influence Diagnostic</text>

</svg>`;

  return svg;
}

// ═══════════════════════════════════════════════════════════════
// WORKFLOW LIFECYCLE CONTROLLERS (Optional Post-Review Extension)
// ═══════════════════════════════════════════════════════════════

function initiateMetaAnalysis(autoExtract = false) {
  const container = document.getElementById('meta-analysis-stage');
  if (!container) return;

  META_ANALYSIS_STATE.initiated = true;
  META_ANALYSIS_STATE.reviewTopic = (window.STATE && window.STATE.topic) ? window.STATE.topic : 'Systematic Review';

  let includedPapers = [];
  if (window.STATE) {
    if (Array.isArray(window.STATE.includedPapers) && window.STATE.includedPapers.length > 0) {
      includedPapers = window.STATE.includedPapers;
    } else if (Array.isArray(window.STATE.papers) && window.STATE.papers.length > 0) {
      includedPapers = window.STATE.papers.filter(p => p.screening?.status === 'INCLUDED');
    }
  }

  if (META_ANALYSIS_STATE.studies.length === 0) {
    META_ANALYSIS_STATE.studies = syncMetaStudiesFromIncluded(includedPapers);
  }

  if (autoExtract) {
    autoExtractAndCompleteMetaAnalysis();
  } else {
    refreshMetaAnalysisWorkspace();
  }
  container.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function syncMetaStudiesFromIncluded(includedPapers) {
  if (!includedPapers || includedPapers.length === 0) {
    return [];
  }

  return includedPapers.map((p, idx) => {
    let firstAuthor = 'Author';
    if (p.authors) {
      if (typeof p.authors === 'string') {
        const parts = p.authors.split(',');
        firstAuthor = parts[0].trim();
      } else if (Array.isArray(p.authors) && p.authors.length > 0) {
        firstAuthor = p.authors[0].name || p.authors[0];
      }
    } else if (p.title) {
      firstAuthor = p.title.slice(0, 25);
    }

    const hasMultiple = (typeof p.authors === 'string' && p.authors.includes(',')) || (Array.isArray(p.authors) && p.authors.length > 1);
    const yearStr = p.year || (p.pubDate ? p.pubDate.substring(0, 4) : '2024');
    const studyId = hasMultiple ? `${firstAuthor} et al. (${yearStr})` : `${firstAuthor} (${yearStr})`;
    const design = p.screening?.design?.name || (p.screening?.design?.short) || 'Randomized controlled trials (RCTs)';

    // Hierarchical / win ratio outcome detection (Cochrane §6.4.1)
    const textToCheck = ((p.title || '') + ' ' + (p.abstract || '')).toLowerCase();
    const isHierarchical = textToCheck.includes('win ratio') || textToCheck.includes('hierarchical outcome') || textToCheck.includes('stratified outcome');
    const outcomeType = isHierarchical ? 'hierarchical' : 'binary';

    // Suggest clinical values from abstract (suggested only, never auto-verified or auto-pooled)
    const suggestedCounts = isHierarchical ? null : extractBinaryOrRatioSuggestion(p.abstract);

    return {
      id: p.id || `study-${idx + 1}`,
      studyId,
      design,
      e1: null,
      n1: null,
      e2: null,
      n2: null,
      m1: null,
      s1: null,
      m2: null,
      s2: null,
      outcomeType,
      isHierarchical,
      suggestedCounts,
      evidenceText: suggestedCounts ? suggestedCounts.evidenceText : null,
      title: p.title || '',
      abstract: p.abstract || '',
      verified: false,
      includedInPool: false,
      status: suggestedCounts ? 'suggested' : 'unextracted',
      note: isHierarchical 
        ? 'Excluded from binary pooling: Hierarchical/win ratio outcome requires specialized synthesis (Cochrane §6.4.1).'
        : (suggestedCounts ? `Suggested from abstract: "${suggestedCounts.evidenceText.length > 50 ? suggestedCounts.evidenceText.slice(0, 47) + '...' : suggestedCounts.evidenceText}" (Requires confirmation)` : 'Abstract reports neither 2×2 counts nor a ratio with 95% CI; extract from full text')
    };
  });
}

function splitSentences(text) {
  if (!text) return [];
  const protectedText = text
    .replace(/(\d)\.(\d)/g, '$1__DOT__$2')
    .replace(/\b(vs|et al|i\.e|e\.g|ci|ref|no|fig|dr|mr|mrs|prof)\./gi, '$1__DOT__')
    .replace(/\b(approx|dept|vol|pp|ed)\./gi, '$1__DOT__');
  const rawSentences = protectedText.split(/(?<=[.!?])\s+(?=[A-Z])/);
  return rawSentences.map(s => s.replace(/__DOT__/g, '.').trim()).filter(Boolean);
}

/**
 * Suggests a reported ratio estimate (HR / RR / OR with 95% CI) from an abstract.
 * Used only when no 2×2 counts are found. Never auto-pooled: the reviewer confirms it.
 * e.g. "hazard ratio, 0.74; 95% CI, 0.58 to 0.95" · "(HR 0.81, 95% CI 0.70–0.93)" · "aOR = 1.42 (95% CI: 1.10-1.83)"
 */
function extractRatioSuggestionFromAbstract(abstractText) {
  if (!abstractText || typeof abstractText !== 'string') return null;
  // Abbreviations are matched case-sensitively so the word "or" is never read as an odds ratio.
  const MEASURE = '((?:[Aa]djusted\\s+)?(?:[Hh]azard|[Rr]isk|[Oo]dds)\\s+[Rr]atio|(?:[Aa]djusted\\s+)?[Rr]elative\\s+[Rr]isk|a?HR|a?RR|a?OR)';
  const NUM = '(\\d{1,3}(?:\\.\\d+)?)';
  const re = new RegExp(`\\b${MEASURE}\\b[^\\d;.]{0,30}?${NUM}[^\\d]{0,12}?95\\s*%\\s*(?:CI|[Cc]onfidence\\s+[Ii]nterval|[Cc]\\.[Ii]\\.)[^\\d]{0,10}?${NUM}\\s*(?:-|–|—|to|,|;)\\s*${NUM}`, 'g');
  const normalise = raw => {
    const t = raw.toLowerCase();
    if (/hazard|hr$/.test(t)) return 'HR';
    if (/odds|or$/.test(t)) return 'OR';
    return 'RR';
  };
  for (const sent of splitSentences(abstractText)) {
    // Pooled estimates from secondary syntheses are not primary-study effects.
    if (/\b(pooled|meta-analy|network meta|summary estimate)\b/i.test(sent)) continue;
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(sent)) !== null) {
      const est = parseFloat(m[2]), lo = parseFloat(m[3]), hi = parseFloat(m[4]);
      if (!(lo > 0 && est > 0 && hi > lo && lo <= est && est <= hi && hi / lo < 1000)) continue;
      return {
        type: 'ratio',
        measure: normalise(m[1]),
        est, lo, hi,
        evidenceText: sent.trim()
      };
    }
  }
  return null;
}

/**
 * Suggestion for a binary outcome: prefer raw 2×2 counts, fall back to a reported ratio.
 */
function extractBinaryOrRatioSuggestion(abstractText) {
  return extractBinarySuggestionFromAbstract(abstractText) || extractRatioSuggestionFromAbstract(abstractText);
}

/**
 * Copies a confirmed suggestion into the study's pooling fields.
 */
function applySuggestionToStudy(s) {
  const sug = s.suggestedCounts;
  if (!sug) return false;
  if (sug.type === 'continuous') {
    s.m1 = sug.m1; s.s1 = sug.s1; s.n1 = sug.n1;
    s.m2 = sug.m2; s.s2 = sug.s2; s.n2 = sug.n2;
  } else if (sug.type === 'ratio') {
    s.ratioMeasure = sug.measure;
    s.ratioEst = sug.est;
    s.ratioLo = sug.lo;
    s.ratioHi = sug.hi;
  } else {
    s.e1 = sug.e1; s.n1 = sug.n1;
    s.e2 = sug.e2; s.n2 = sug.n2;
  }
  s.verified = true;
  s.includedInPool = true;
  s.status = 'verified';
  s.note = sug.type === 'ratio'
    ? `Verified by reviewer: reported ${sug.measure} ${sug.est} (95% CI ${sug.lo}–${sug.hi}) from abstract`
    : 'Verified and confirmed by reviewer from publication abstract';
  return true;
}

function describeSuggestion(sug) {
  if (!sug) return '';
  if (sug.type === 'continuous') return `m1=${sug.m1} vs m2=${sug.m2}`;
  if (sug.type === 'ratio') return `${sug.measure} ${sug.est} [${sug.lo}, ${sug.hi}]`;
  return `${sug.e1}/${sug.n1} vs ${sug.e2}/${sug.n2}`;
}

function extractBinarySuggestionFromAbstract(abstractText) {
  if (!abstractText || typeof abstractText !== 'string') return null;
  const sents = splitSentences(abstractText);
  const arm1Keywords = /\b(intervention|treatment|experimental|active|aspirin|lda|low-dose aspirin|drug|exposed)\b/i;
  const arm2Keywords = /\b(control|placebo|standard(?:\s+of)?\s+care|unexposed|usual care)\b/i;

  // 0. Generic two-arm pattern, independent of drug name:
  //    "512 of 3131 patients (16.4%) in the dapagliflozin group and in 610 of 3132 patients (19.5%) in the placebo group"
  //    "events occurred in 30/150 (20%) of the semaglutide arm versus 45/148 (30%) of the control arm"
  const NUM = '(\\d{1,3}(?:,\\d{3})+|\\d{1,6})';
  const COUNT = `${NUM}\\s*(?:\\/|\\s+of\\s+)\\s*${NUM}`;
  const NOUN = '(?:\\s+(?:patients|participants|subjects|women|men|infants|neonates|children|pregnancies|persons|people|individuals))?';
  const PCT = '(?:\\s*\\([^)]{0,40}\\))?';
  const ARM = '(?:in|on|of|among|receiving|assigned\\s+to|randomi[sz]ed\\s+to)\\s+(?:the\\s+)?([A-Za-z][\\w\\s\\-+/]{1,50}?)\\s+(?:group|arm|cohort)\\b';
  const twoArm = new RegExp(`${COUNT}${NOUN}${PCT}\\s*${ARM}[^;]{0,80}?${COUNT}${NOUN}${PCT}\\s*${ARM}`, 'i');
  const toInt = v => parseInt(String(v).replace(/,/g, ''), 10);

  for (const sent of sents) {
    const m = sent.match(twoArm);
    if (!m) continue;
    const a = { e: toInt(m[1]), n: toInt(m[2]), label: m[3].trim() };
    const b = { e: toInt(m[4]), n: toInt(m[5]), label: m[6].trim() };
    const aIsCtrl = arm2Keywords.test(a.label);
    const bIsCtrl = arm2Keywords.test(b.label);
    if (aIsCtrl === bIsCtrl) continue; // cannot tell which arm is the comparator: do not guess
    const trt = aIsCtrl ? b : a;
    const ctl = aIsCtrl ? a : b;
    if (trt.n > 0 && ctl.n > 0 && trt.e <= trt.n && ctl.e <= ctl.n) {
      return {
        e1: trt.e, n1: trt.n, e2: ctl.e, n2: ctl.n,
        arm1Label: trt.label, arm2Label: ctl.label,
        evidenceText: sent.trim(),
        type: 'binary'
      };
    }
  }

  for (const sent of sents) {
    // 1. Percentage comparison with stated N per arm:
    // e.g. "pre-eclampsia (10.0% vs. 34.0%… 50 exposed and 50 unexposed)"
    const pctMatch = sent.match(/(\d{1,2}(?:\.\d+)?)\s*%\s*(?:vs\.?|versus|compared\s+(?:to|with))\s*(\d{1,2}(?:\.\d+)?)\s*%/i);
    if (pctMatch) {
      const pctA = parseFloat(pctMatch[1]);
      const pctB = parseFloat(pctMatch[2]);

      const armNMatch1 = sent.match(/(\d{1,6})\s+(?:patients\s+)?(exposed|intervention|treatment|active|aspirin|lda)\b[^\d]*?(\d{1,6})\s+(?:patients\s+)?(unexposed|control|placebo)\b/i) ||
                         sent.match(/(?:in\s+)?(\d{1,6})\s+(?:in\s+)?(?:the\s+)?(exposed|intervention|treatment|active|aspirin|lda)\b[^\d]*?(?:and|,)?\s*(?:in\s+)?(\d{1,6})\s+(?:in\s+)?(?:the\s+)?(unexposed|control|placebo)\b/i);

      const armNMatch2 = sent.match(/(\d{1,6})\s+(?:patients\s+)?(unexposed|control|placebo)\b[^\d]*?(\d{1,6})\s+(?:patients\s+)?(exposed|intervention|treatment|active|aspirin|lda)\b/i) ||
                         sent.match(/(?:in\s+)?(\d{1,6})\s+(?:in\s+)?(?:the\s+)?(unexposed|control|placebo)\b[^\d]*?(?:and|,)?\s*(?:in\s+)?(\d{1,6})\s+(?:in\s+)?(?:the\s+)?(exposed|intervention|treatment|active|aspirin|lda)\b/i);

      if (armNMatch1) {
        const n1 = parseInt(armNMatch1[1], 10);
        const n2 = parseInt(armNMatch1[3], 10);
        let p1 = pctA;
        let p2 = pctB;
        const beforePct = sent.substring(0, pctMatch.index);
        if (arm2Keywords.test(beforePct) && !arm1Keywords.test(beforePct)) {
          p1 = pctB;
          p2 = pctA;
        }
        return {
          e1: Math.round(n1 * (p1 / 100)),
          n1,
          e2: Math.round(n2 * (p2 / 100)),
          n2,
          arm1Label: armNMatch1[2],
          arm2Label: armNMatch1[4],
          evidenceText: sent.trim(),
          type: 'binary'
        };
      } else if (armNMatch2) {
        const n2 = parseInt(armNMatch2[1], 10);
        const n1 = parseInt(armNMatch2[3], 10);
        let p2 = pctA;
        let p1 = pctB;
        return {
          e1: Math.round(n1 * (p1 / 100)),
          n1,
          e2: Math.round(n2 * (p2 / 100)),
          n2,
          arm1Label: armNMatch2[4],
          arm2Label: armNMatch2[2],
          evidenceText: sent.trim(),
          type: 'binary'
        };
      }
    }

    // 2. Event fraction comparison:
    // e.g. "Primary composite outcome occurred in 145/1000 patients on active drug vs 100/1000 on placebo"
    const fracMatch1 = sent.match(/(\d{1,5})\s*(?:\/|\s+of\s+)\s*(\d{2,6})\s*(?:\([^\)]*%\))?[^\d.;]*?\b(intervention|treatment|experimental|active|aspirin|lda|low-dose aspirin|drug|exposed)\b[^\d.;]*?(?:vs\.?|versus|and|,|compared\s+(?:to|with))[^\d.;]*?(\d{1,5})\s*(?:\/|\s+of\s+)\s*(\d{2,6})\s*(?:\([^\)]*%\))?[^\d.;]*?\b(control|placebo|standard(?:\s+of)?\s+care|unexposed|usual care)\b/i) ||
                       sent.match(/\b(intervention|treatment|experimental|active|aspirin|lda|low-dose aspirin|drug|exposed)\b[^\d.;]*?(\d{1,5})\s*(?:\/|\s+of\s+)\s*(\d{2,6})[^\d.;]*?(?:vs\.?|versus|and|,|compared\s+(?:to|with))[^\d.;]*?\b(control|placebo|standard(?:\s+of)?\s+care|unexposed|usual care)\b[^\d.;]*?(\d{1,5})\s*(?:\/|\s+of\s+)\s*(\d{2,6})/i);

    const fracMatch2 = sent.match(/(\d{1,5})\s*(?:\/|\s+of\s+)\s*(\d{2,6})\s*(?:\([^\)]*%\))?[^\d.;]*?\b(control|placebo|standard(?:\s+of)?\s+care|unexposed|usual care)\b[^\d.;]*?(?:vs\.?|versus|and|,|compared\s+(?:to|with))[^\d.;]*?(\d{1,5})\s*(?:\/|\s+of\s+)\s*(\d{2,6})\s*(?:\([^\)]*%\))?[^\d.;]*?\b(intervention|treatment|experimental|active|aspirin|lda|low-dose aspirin|drug|exposed)\b/i) ||
                       sent.match(/\b(control|placebo|standard(?:\s+of)?\s+care|unexposed|usual care)\b[^\d.;]*?(\d{1,5})\s*(?:\/|\s+of\s+)\s*(\d{2,6})[^\d.;]*?(?:vs\.?|versus|and|,|compared\s+(?:to|with))[^\d.;]*?\b(intervention|treatment|experimental|active|aspirin|lda|low-dose aspirin|drug|exposed)\b[^\d.;]*?(\d{1,5})\s*(?:\/|\s+of\s+)\s*(\d{2,6})/i);

    if (fracMatch1) {
      const e1 = parseInt(fracMatch1[1], 10);
      const n1 = parseInt(fracMatch1[2], 10);
      const e2 = parseInt(fracMatch1[4], 10);
      const n2 = parseInt(fracMatch1[5], 10);
      if (n1 > 0 && n2 > 0 && e1 <= n1 && e2 <= n2) {
        return {
          e1,
          n1,
          e2,
          n2,
          arm1Label: fracMatch1[3],
          arm2Label: fracMatch1[6],
          evidenceText: sent.trim(),
          type: 'binary'
        };
      }
    } else if (fracMatch2) {
      const e2 = parseInt(fracMatch2[1], 10);
      const n2 = parseInt(fracMatch2[2], 10);
      const e1 = parseInt(fracMatch2[4], 10);
      const n1 = parseInt(fracMatch2[5], 10);
      if (n1 > 0 && n2 > 0 && e1 <= n1 && e2 <= n2) {
        return {
          e1,
          n1,
          e2,
          n2,
          arm1Label: fracMatch2[6],
          arm2Label: fracMatch2[3],
          evidenceText: sent.trim(),
          type: 'binary'
        };
      }
    }
  }

  // 3. Multi-sentence fallback: Arm sample sizes (n = X) in Methods + event counts/percentages in Results
  let armN1 = null, armN2 = null, trtLabel = null, ctlLabel = null;
  const nParenRe = /([A-Za-z][\w\-+/]{1,35})\s*\(\s*n\s*=\s*(\d{1,3}(?:,\d{3})+|\d{1,6})\s*\)/gi;
  const nGroupRe = new RegExp(`${NUM}${NOUN}\\s*(?:in|assigned\\s+to|randomi[sz]ed\\s+to)\\s+(?:the\\s+)?([A-Za-z][\\w\\s\\-+/]{1,40}?)\\s+(?:group|arm|cohort)\\b`, 'gi');

  for (const sent of sents) {
    const parenMatches = [...sent.matchAll(nParenRe)].map(m => ({ label: m[1].trim(), n: toInt(m[2]) }));
    const groupMatches = [...sent.matchAll(nGroupRe)].map(m => ({ label: m[3] ? m[3].trim() : m[2].trim(), n: toInt(m[1]) }));
    const candidates = parenMatches.length >= 2 ? parenMatches : groupMatches;
    if (candidates.length >= 2) {
      const a = candidates[0], b = candidates[1];
      const aIsCtrl = arm2Keywords.test(a.label);
      const bIsCtrl = arm2Keywords.test(b.label);
      if (aIsCtrl !== bIsCtrl && a.n > 0 && b.n > 0) {
        armN1 = aIsCtrl ? b.n : a.n;
        armN2 = aIsCtrl ? a.n : b.n;
        trtLabel = aIsCtrl ? b.label : a.label;
        ctlLabel = aIsCtrl ? a.label : b.label;
        break;
      }
    }
  }

  if (armN1 && armN2) {
    // 3a. Event count + (%) per arm without repeating "/ N"
    const evPctArmRe = new RegExp(`${NUM}${NOUN}\\s*\\(\\s*\\d+(?:\\.\\d+)?\\s*%\\s*\\)\\s*${ARM}[^;]{0,80}?${NUM}${NOUN}\\s*\\(\\s*\\d+(?:\\.\\d+)?\\s*%\\s*\\)\\s*${ARM}`, 'i');
    for (const sent of sents) {
      const m = sent.match(evPctArmRe);
      if (!m) continue;
      const a = { e: toInt(m[1]), label: m[2].trim() };
      const b = { e: toInt(m[3]), label: m[4].trim() };
      const aIsCtrl = arm2Keywords.test(a.label);
      const bIsCtrl = arm2Keywords.test(b.label);
      if (aIsCtrl === bIsCtrl) continue;
      const e1 = aIsCtrl ? b.e : a.e;
      const e2 = aIsCtrl ? a.e : b.e;
      if (e1 <= armN1 && e2 <= armN2) {
        return {
          e1, n1: armN1, e2, n2: armN2,
          arm1Label: aIsCtrl ? b.label : a.label,
          arm2Label: aIsCtrl ? a.label : b.label,
          evidenceText: sent.trim(),
          type: 'binary'
        };
      }
    }

    // 3b. Percentage comparison (e.g. "16.3% in the dapagliflozin group vs 21.2% in the placebo group")
    const pctArmRe = new RegExp(`(\\d{1,2}(?:\\.\\d+)?)\\s*%\\s*(?:in|on|of|among)\\s+(?:the\\s+)?([A-Za-z][\\w\\s\\-+/]{1,40}?)\\s+(?:group|arm|cohort)[^;]{0,60}?(\\d{1,2}(?:\\.\\d+)?)\\s*%\\s*(?:in|on|of|among)\\s+(?:the\\s+)?([A-Za-z][\\w\\s\\-+/]{1,40}?)\\s+(?:group|arm|cohort)`, 'i');
    for (const sent of sents) {
      const m = sent.match(pctArmRe);
      if (!m) continue;
      const a = { p: parseFloat(m[1]), label: m[2].trim() };
      const b = { p: parseFloat(m[3]), label: m[4].trim() };
      const aIsCtrl = arm2Keywords.test(a.label);
      const bIsCtrl = arm2Keywords.test(b.label);
      if (aIsCtrl === bIsCtrl) continue;
      const p1 = aIsCtrl ? b.p : a.p;
      const p2 = aIsCtrl ? a.p : b.p;
      const e1 = Math.round(armN1 * (p1 / 100));
      const e2 = Math.round(armN2 * (p2 / 100));
      if (e1 <= armN1 && e2 <= armN2) {
        return {
          e1, n1: armN1, e2, n2: armN2,
          arm1Label: trtLabel, arm2Label: ctlLabel,
          evidenceText: sent.trim(),
          type: 'binary'
        };
      }
    }
  }

  return null;
}

function extractContinuousSuggestionFromAbstract(abstractText) {
  if (!abstractText || typeof abstractText !== 'string') return null;
  const sents = splitSentences(abstractText);
  for (const sent of sents) {
    const meanMatches = [...sent.matchAll(/(?:mean|Mean)\s*[:=]?\s*(\d+\.?\d*)\s*(?:±|\+\/-)\s*(\d+\.?\d*)/g)];
    const armNMatches = [...sent.matchAll(/(\d{1,6})\s+(?:patients|participants|subjects|women)\s+(?:in\s+)?(intervention|treatment|active|aspirin|control|placebo)/gi)];
    if (meanMatches.length >= 2 && armNMatches.length >= 2) {
      const m1 = parseFloat(meanMatches[0][1]);
      const s1 = parseFloat(meanMatches[0][2]);
      const m2 = parseFloat(meanMatches[1][1]);
      const s2 = parseFloat(meanMatches[1][2]);
      const n1 = parseInt(armNMatches[0][1], 10);
      const n2 = parseInt(armNMatches[1][1], 10);
      if (n1 > 1 && n2 > 1 && s1 > 0 && s2 > 0) {
        return {
          m1, s1, n1,
          m2, s2, n2,
          arm1Label: armNMatches[0][2],
          arm2Label: armNMatches[1][2],
          evidenceText: sent.trim(),
          type: 'continuous'
        };
      }
    }
  }
  return null;
}

/**
 * ⚡ Suggests clinical values from publication abstracts without automatic pooling.
 * Follows strict Cochrane and PRISMA scientific integrity:
 * - Never imputes, fabricates, or defaults study sample sizes or event counts.
 * - Does not enter studies into the quantitative pool without explicit user confirmation.
 */
function suggestValuesFromAbstracts() {
  if (!Array.isArray(META_ANALYSIS_STATE.studies) || META_ANALYSIS_STATE.studies.length === 0) {
    let includedPapers = [];
    if (typeof window !== 'undefined' && window.STATE) {
      if (Array.isArray(window.STATE.includedPapers) && window.STATE.includedPapers.length > 0) {
        includedPapers = window.STATE.includedPapers;
      } else if (Array.isArray(window.STATE.papers) && window.STATE.papers.length > 0) {
        includedPapers = window.STATE.papers.filter(p => p.screening?.status === 'INCLUDED');
      }
    }
    if (includedPapers.length > 0) {
      META_ANALYSIS_STATE.studies = syncMetaStudiesFromIncluded(includedPapers);
    }
  }

  if (!Array.isArray(META_ANALYSIS_STATE.studies) || META_ANALYSIS_STATE.studies.length === 0) {
    if (typeof alert === 'function') alert('No included studies found in the systematic review. Please screen papers in Step 3 first.');
    return;
  }

  const isBinary = META_ANALYSIS_STATE.outcomeType === 'binary';

  META_ANALYSIS_STATE.studies.forEach((s) => {
    // Respect Cochrane §6.4.1 win-ratio hierarchical exclusion
    if (s.isHierarchical || (s.abstract && /win ratio|hierarchical outcome|stratified outcome/i.test(s.abstract))) {
      s.outcomeType = 'hierarchical';
      s.includedInPool = false;
      s.verified = false;
      s.note = 'Excluded from binary pooling: Hierarchical/win ratio outcome requires specialized synthesis (Cochrane §6.4.1).';
      return;
    }

    // Preserve user-verified and manually entered counts
    if (s.verified && s.includedInPool) {
      return;
    }

    const abs = s.abstract || '';
    const suggestion = isBinary 
      ? extractBinaryOrRatioSuggestion(abs)
      : extractContinuousSuggestionFromAbstract(abs);

    if (suggestion) {
      s.suggestedCounts = suggestion;
      s.status = 'suggested';
      s.verified = false;
      s.includedInPool = false;
      s.evidenceText = suggestion.evidenceText;
      s.note = `Suggested from abstract: "${suggestion.evidenceText.length > 60 ? suggestion.evidenceText.slice(0, 57) + '...' : suggestion.evidenceText}" (Requires confirmation)`;
    } else {
      s.suggestedCounts = null;
      s.status = 'unextracted';
      s.verified = false;
      s.includedInPool = false;
      s.e1 = null;
      s.n1 = null;
      s.e2 = null;
      s.n2 = null;
      s.m1 = null;
      s.s1 = null;
      s.m2 = null;
      s.s2 = null;
      s.ratioMeasure = null;
      s.ratioEst = null;
      s.ratioLo = null;
      s.ratioHi = null;
      s.evidenceText = null;
      s.note = isBinary
        ? 'Abstract reports neither 2×2 counts nor a ratio with 95% CI; extract from full text'
        : 'Means/SDs not reported in abstract; extract from full text';
    }
  });

  refreshMetaAnalysisWorkspace();
  syncMetaResultsToManuscript();
}

/**
 * Retain autoExtractAndCompleteMetaAnalysis as an alias for suggestValuesFromAbstracts
 */
function autoExtractAndCompleteMetaAnalysis() {
  suggestValuesFromAbstracts();
}

function confirmStudyCounts(idx) {
  const s = META_ANALYSIS_STATE.studies[idx];
  if (!s || !s.suggestedCounts) return;
  applySuggestionToStudy(s);
  refreshMetaAnalysisWorkspace();
  syncMetaResultsToManuscript();
}

function confirmAllSuggestedStudies() {
  if (!Array.isArray(META_ANALYSIS_STATE.studies)) return;
  let confirmedCount = 0;
  META_ANALYSIS_STATE.studies.forEach(s => {
    if (s.suggestedCounts && !s.verified && applySuggestionToStudy(s)) confirmedCount++;
  });
  if (confirmedCount > 0) {
    refreshMetaAnalysisWorkspace();
    syncMetaResultsToManuscript();
  }
}

function applySuggestedStudyCounts(idx) {
  confirmStudyCounts(idx);
}

function syncMetaResultsToManuscript() {
  const verifiedStudies = (META_ANALYSIS_STATE.studies || []).filter(s => s.includedInPool && s.verified);
  const canSync = META_ANALYSIS_STATE.results && 
                  META_ANALYSIS_STATE.results.isValid && 
                  META_ANALYSIS_STATE.results.pooled && 
                  verifiedStudies.length >= 2;

  if (typeof window !== 'undefined' && window.STATE) {
    window.STATE.metaResults = canSync ? META_ANALYSIS_STATE.results : null;
    if (Array.isArray(window.STATE.includedPapers) && window.STATE.includedPapers.length > 0 && typeof SystematicReviewGenerator === 'function') {
      const gen = new SystematicReviewGenerator(
        window.STATE.topic,
        window.STATE.pico,
        window.STATE.includedPapers,
        window.STATE.duplicatesRemoved,
        window.STATE.rawCandidateCount,
        window.STATE.metaResults
      );
      window.STATE.review = gen.generate();
      if (typeof renderPaperPreview === 'function') {
        renderPaperPreview(window.STATE.review);
      }
    }
  }
}

function resetMetaAnalysis() {
  if (confirm('Reset meta-analysis settings and re-sync from included systematic review studies?')) {
    META_ANALYSIS_STATE.studies = [];
    META_ANALYSIS_STATE.results = null;
    META_ANALYSIS_STATE.sensitivityRuns = null;
    META_ANALYSIS_STATE.initiated = false;

    let includedPapers = [];
    if (window.STATE) {
      if (Array.isArray(window.STATE.includedPapers) && window.STATE.includedPapers.length > 0) {
        includedPapers = window.STATE.includedPapers;
      } else if (Array.isArray(window.STATE.papers) && window.STATE.papers.length > 0) {
        includedPapers = window.STATE.papers.filter(p => p.screening?.status === 'INCLUDED');
      }
    }
    if (includedPapers.length > 0) {
      META_ANALYSIS_STATE.studies = syncMetaStudiesFromIncluded(includedPapers);
    }
    renderMetaAnalysisInitialBanner();
  }
}

function closeMetaAnalysisWorkspace() {
  META_ANALYSIS_STATE.initiated = false;
  renderMetaAnalysisInitialBanner();
}

function refreshMetaAnalysisWorkspace() {
  META_ANALYSIS_STATE.results = executeMetaAnalysis(META_ANALYSIS_STATE);
  renderMetaAnalysisActiveWorkspace();
}

function switchMetaGraphicTab(tabName) {
  META_ANALYSIS_STATE.activeGraphic = tabName;
  ['forest', 'funnel', 'sensitivity'].forEach(t => {
    const btn = document.getElementById(`btn-meta-gfx-${t}`);
    const view = document.getElementById(`meta-gfx-view-${t}`);
    if (btn) {
      btn.style.background = (t === tabName) ? '#0f6b6b' : '#ffffff';
      btn.style.color = (t === tabName) ? '#ffffff' : '#334155';
    }
    if (view) {
      view.classList.toggle('hidden', t !== tabName);
    }
  });
}

// ═══════════════════════════════════════════════════════════════
// UI RENDERING: INITIAL VS ACTIVE STAGES
// ═══════════════════════════════════════════════════════════════

function renderMetaAnalysisInitialBanner() {
  const container = document.getElementById('meta-analysis-stage');
  if (!container) return;

  container.innerHTML = `
    <div class="meta-uninitiated-card" style="margin-top:24px;padding:24px 28px;border-radius:12px;background:linear-gradient(135deg, #f0fdfa 0%, #f8fafc 100%);border:1.5px solid #0f6b6b;box-shadow:0 10px 25px -5px rgba(15,107,107,0.08);">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:16px;">
        <div style="max-width:760px;">
          <div style="display:inline-flex;align-items:center;gap:6px;background:#ccfbf1;color:#0f6b6b;font-size:0.75rem;font-weight:700;padding:3px 10px;border-radius:20px;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px;">
            Optional Post-Review Stage · Quantitative Synthesis
          </div>
          <h2 style="margin:0 0 8px 0;font-size:1.35rem;font-weight:700;color:#0f172a;display:flex;align-items:center;gap:10px;">
            📈 Quantitative Synthesis: Automated Meta-Analysis
          </h2>
          <p style="margin:0 0 12px 0;font-size:0.95rem;color:#334155;line-height:1.5;">
            Extend your completed systematic review with statistical pooling of eligible binary and continuous outcomes. SysRevAI will check data availability and compatibility before calculating results.
          </p>
          <div style="display:flex;gap:20px;flex-wrap:wrap;font-size:0.82rem;color:#64748b;">
            <span>🛡️ <strong>Zero background processing:</strong> Your systematic review manuscript is 100% complete and fully exportable right now.</span>
            <span>📊 <strong>Rigorous verification:</strong> Inspect, verify, and edit all 2 × 2 event counts and continuous means before statistical pooling.</span>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:8px;">
          <button type="button" class="primary" id="btn-start-meta-analysis" onclick="initiateMetaAnalysis(true)" style="padding:12px 24px;font-size:1rem;font-weight:700;box-shadow:0 4px 14px rgba(15,107,107,0.3);cursor:pointer;background:#0f6b6b;color:#fff;border:none;border-radius:8px;">
            ⚡ Auto-Extract &amp; Start Meta-Analysis
          </button>
          <button type="button" class="secondary" id="btn-manual-meta-analysis" onclick="initiateMetaAnalysis(false)" style="padding:8px 18px;font-size:0.85rem;font-weight:600;border:1px solid #cbd5e1;cursor:pointer;background:#fff;color:#475569;border-radius:6px;">
            📝 Manual Entry Workspace
          </button>
          <span style="font-size:0.76rem;color:#94a3b8;">Explicit user initiation required</span>
        </div>
      </div>
    </div>
  `;
}

function renderMetaAnalysisActiveWorkspace() {
  const container = document.getElementById('meta-analysis-stage');
  if (!container) return;

  const state = META_ANALYSIS_STATE;
  const res = state.results || { isValid: false, errors: [], warnings: [] };
  const pooled = res.pooled;

  const numIncluded = (window.STATE && window.STATE.papers) 
    ? window.STATE.papers.filter(p => p.screening?.status === 'INCLUDED').length 
    : state.studies.length;

  container.innerHTML = `
    <div class="meta-active-workspace" style="margin-top:24px;padding:24px;border-radius:12px;background:#ffffff;border:1.5px solid #0f6b6b;box-shadow:0 12px 30px -8px rgba(15,107,107,0.12);">
      
      <!-- Top Action Bar -->
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:20px;padding-bottom:14px;border-bottom:1px solid #e2e8f0;">
        <div>
          <div style="display:inline-flex;align-items:center;gap:6px;background:#ccfbf1;color:#0f6b6b;font-size:0.75rem;font-weight:700;padding:3px 10px;border-radius:20px;margin-bottom:6px;">
            Active Quantitative Synthesis Studio
          </div>
          <h2 style="margin:0;font-size:1.3rem;font-weight:700;color:#0f172a;">
            📈 Meta-Analysis: ${escapeXml(state.outcomeName)}
          </h2>
          <p style="margin:4px 0 0;font-size:0.85rem;color:#64748b;">
            Linked to systematic review pool (${numIncluded} included studies) · Cochrane &amp; PRISMA 2020 Compliant
          </p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="primary" onclick="suggestValuesFromAbstracts()" style="font-size:0.82rem;padding:6px 14px;background:#0f6b6b;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:700;display:inline-flex;align-items:center;gap:6px;" title="Propose suggested values from study abstracts (requires user verification before pooling)">⚡ Suggest values from abstracts</button>
          <button type="button" class="secondary" onclick="confirmAllSuggestedStudies()" style="font-size:0.82rem;padding:6px 12px;background:#e6fffa;border:1px solid #0f6b6b;color:#0f6b6b;border-radius:6px;cursor:pointer;font-weight:700;" title="Confirm and pool all suggested study values">✓ Confirm All Suggested</button>
          <button type="button" class="secondary" onclick="triggerMetaCSVImport()" style="font-size:0.82rem;padding:6px 12px;background:#fff;border:1px solid #cbd5e1;border-radius:6px;cursor:pointer;font-weight:600;" title="Import study counts from CSV file">📥 Import CSV</button>
          <button type="button" class="secondary" onclick="exportMetaAnalysisCSV()" style="font-size:0.82rem;padding:6px 12px;">📊 Export CSV</button>
          <button type="button" class="secondary" onclick="exportMetaAnalysisPDF()" style="font-size:0.82rem;padding:6px 12px;">📄 Meta-Analysis PDF</button>
          <button type="button" class="secondary" onclick="resetMetaAnalysis()" style="font-size:0.82rem;padding:6px 12px;">↩ Reset / Re-sync</button>
          <button type="button" class="secondary" onclick="closeMetaAnalysisWorkspace()" style="font-size:0.82rem;padding:6px 12px;">✖ Collapse</button>
        </div>
      </div>

      <!-- Controls & Parameters Toolbar -->
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:16px;margin-bottom:20px;">
        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(200px, 1fr));gap:14px;">
          
          <div>
            <label style="display:block;font-size:0.8rem;font-weight:700;color:#334155;margin-bottom:4px;">Target Outcome Name</label>
            <input type="text" id="meta-outcome-name-input" value="${escapeXml(state.outcomeName)}" onchange="updateMetaOutcomeName(this.value)" style="width:100%;padding:7px 10px;font-size:0.88rem;border:1px solid #cbd5e1;border-radius:6px;"/>
          </div>

          <div>
            <label style="display:block;font-size:0.8rem;font-weight:700;color:#334155;margin-bottom:4px;">Outcome Type</label>
            <select id="meta-outcome-type-select" onchange="updateMetaOutcomeType(this.value)" style="width:100%;padding:7px 10px;font-size:0.88rem;border:1px solid #cbd5e1;border-radius:6px;background:#fff;">
              <option value="binary" ${state.outcomeType === 'binary' ? 'selected' : ''}>Binary (Events / Total N)</option>
              <option value="continuous" ${state.outcomeType === 'continuous' ? 'selected' : ''}>Continuous (Mean, SD, N)</option>
            </select>
          </div>

          <div>
            <label style="display:block;font-size:0.8rem;font-weight:700;color:#334155;margin-bottom:4px;">Effect Measure</label>
            <select id="meta-measure-select" onchange="updateMetaMeasure(this.value)" style="width:100%;padding:7px 10px;font-size:0.88rem;border:1px solid #cbd5e1;border-radius:6px;background:#fff;">
              ${state.outcomeType === 'binary' ? `
                <option value="RR" ${state.effectMeasure === 'RR' ? 'selected' : ''}>Risk Ratio (RR) [Recommended]</option>
                <option value="OR" ${state.effectMeasure === 'OR' ? 'selected' : ''}>Odds Ratio (OR)</option>
                <option value="RD" ${state.effectMeasure === 'RD' ? 'selected' : ''}>Risk Difference (RD)</option>
              ` : `
                <option value="MD" ${state.effectMeasure === 'MD' ? 'selected' : ''}>Mean Difference (MD)</option>
                <option value="SMD" ${state.effectMeasure === 'SMD' ? 'selected' : ''}>Std. Mean Difference (SMD - Hedges' g)</option>
              `}
            </select>
          </div>

          <div>
            <label style="display:block;font-size:0.8rem;font-weight:700;color:#334155;margin-bottom:4px;">Statistical Model</label>
            <select id="meta-model-select" onchange="updateMetaModel(this.value)" style="width:100%;padding:7px 10px;font-size:0.88rem;border:1px solid #cbd5e1;border-radius:6px;background:#fff;">
              <option value="random" ${state.model === 'random' ? 'selected' : ''}>Random-Effects (DerSimonian-Laird)</option>
              <option value="fixed" ${state.model === 'fixed' ? 'selected' : ''}>Fixed-Effect (Inverse Variance)</option>
            </select>
          </div>

          <div>
            <label style="display:block;font-size:0.8rem;font-weight:700;color:#334155;margin-bottom:4px;">Intervention Group Label</label>
            <input type="text" value="${escapeXml(state.interventionLabel)}" onchange="updateMetaGroupLabel('intervention', this.value)" style="width:100%;padding:7px 10px;font-size:0.88rem;border:1px solid #cbd5e1;border-radius:6px;"/>
          </div>

          <div>
            <label style="display:block;font-size:0.8rem;font-weight:700;color:#334155;margin-bottom:4px;">Control Group Label</label>
            <input type="text" value="${escapeXml(state.controlLabel)}" onchange="updateMetaGroupLabel('control', this.value)" style="width:100%;padding:7px 10px;font-size:0.88rem;border:1px solid #cbd5e1;border-radius:6px;"/>
          </div>

        </div>
      </div>

      <!-- Suggest Values from Abstracts Prompt Banner (when not yet pooled) -->
      ${!pooled ? `
        <div style="margin-bottom:20px;padding:16px 20px;border-radius:10px;background:linear-gradient(135deg, #f0fdfa 0%, #e6fffa 100%);border:2px solid #0f6b6b;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:14px;box-shadow:0 4px 12px rgba(15,107,107,0.1);">
          <div style="max-width:680px;">
            <div style="font-weight:800;color:#0f6b6b;font-size:1.02rem;display:flex;align-items:center;gap:8px;">
              ⚡ Quantitative Pooling Pending Study Data
            </div>
            <p style="margin:4px 0 0;font-size:0.86rem;color:#334155;line-height:1.5;">
              Cochrane &amp; PRISMA require at least 2 eligible empirical studies with complete arm counts. You can propose suggested values from study abstracts, or enter counts manually below.
            </p>
            <div style="margin-top:6px;font-size:0.80rem;color:#b45309;font-weight:600;display:flex;align-items:center;gap:6px;">
              <span>⚠️</span> <span>Suggested values are not verified. Check each against the full text before pooling.</span>
            </div>
          </div>
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
            <button type="button" class="primary" onclick="suggestValuesFromAbstracts()" style="padding:10px 20px;font-size:0.90rem;font-weight:700;background:#0f6b6b;color:#fff;border:none;border-radius:8px;cursor:pointer;box-shadow:0 4px 12px rgba(15,107,107,0.25);">
              ⚡ Suggest values from abstracts
            </button>
            <button type="button" class="secondary" onclick="confirmAllSuggestedStudies()" style="padding:9px 14px;font-size:0.85rem;background:#e6fffa;border:1px solid #0f6b6b;color:#0f6b6b;border-radius:6px;cursor:pointer;font-weight:700;">
              ✓ Confirm All Suggested
            </button>
            <button type="button" class="secondary" onclick="triggerMetaCSVImport()" style="padding:9px 14px;font-size:0.85rem;background:#fff;border:1px solid #cbd5e1;border-radius:6px;cursor:pointer;font-weight:600;color:#334155;">
              📥 Import CSV
            </button>
          </div>
        </div>
      ` : ''}

      <!-- Validation & Notice Banners -->
      ${res.errors.length > 0 ? `
        <div style="margin-bottom:16px;padding:12px 16px;border-radius:8px;background:#fef2f2;border:1px solid #f87171;color:#991b1b;font-size:0.86rem;">
          <strong>⚠️ Meta-Analysis Data Limitations:</strong>
          <ul style="margin:6px 0 0 18px;padding:0;">
            ${res.errors.map(err => `<li>${escapeXml(err)}</li>`).join('')}
          </ul>
        </div>
      ` : ''}

      ${res.warnings.length > 0 ? `
        <div style="margin-bottom:16px;padding:12px 16px;border-radius:8px;background:#fffbeb;border:1px solid #fcd34d;color:#92400e;font-size:0.86rem;">
          <strong>ℹ️ Methodological &amp; Statistical Notice:</strong>
          <ul style="margin:6px 0 0 18px;padding:0;">
            ${res.warnings.map(w => `<li>${escapeXml(w)}</li>`).join('')}
          </ul>
        </div>
      ` : ''}

      <!-- Study Extraction & Verification Table -->
      <div style="margin-bottom:20px;">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
          <div>
            <h3 style="margin:0;font-size:1rem;font-weight:700;color:#0f172a;">
              📋 Study-by-Study Numerical Data &amp; Verification
            </h3>
            <span style="font-size:0.78rem;color:#64748b;">
              Inspect and verify extracted values. Uncheck any study to exclude it from the quantitative synthesis pool.
            </span>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button type="button" class="mini-btn" onclick="openImportStudyModal()" style="font-size:0.82rem;padding:6px 14px;background:#0f6b6b;color:#fff;border-radius:6px;border:none;cursor:pointer;font-weight:600;display:inline-flex;align-items:center;gap:6px;box-shadow:0 1px 2px rgba(0,0,0,0.08);" title="Upload a PDF, DOC, or TXT empirical study from your PC">
              📁 Import Study from PC (PDF / DOC)
            </button>
            <button type="button" class="mini-btn" onclick="openManualStudyModal()" style="font-size:0.80rem;padding:5px 10px;background:#f8fafc;color:#475569;border-radius:6px;border:1px solid #cbd5e1;cursor:pointer;font-weight:600;" title="Enter study values manually">
              + Manual Entry
            </button>
          </div>
        </div>

        <div style="overflow-x:auto;border:1px solid #cbd5e1;border-radius:8px;">
          <table style="width:100%;border-collapse:collapse;font-size:0.82rem;text-align:left;">
            <thead>
              <tr style="background:#f1f5f9;border-bottom:1.5px solid #cbd5e1;color:#334155;">
                <th style="padding:10px;width:36px;text-align:center;">Pool</th>
                <th style="padding:10px;">Study ID</th>
                <th style="padding:10px;width:90px;">Design</th>
                ${state.outcomeType === 'binary' ? `
                  <th style="padding:10px;text-align:center;" colspan="2">${escapeXml(state.interventionLabel)}</th>
                  <th style="padding:10px;text-align:center;" colspan="2">${escapeXml(state.controlLabel)}</th>
                ` : `
                  <th style="padding:10px;text-align:center;" colspan="3">${escapeXml(state.interventionLabel)}</th>
                  <th style="padding:10px;text-align:center;" colspan="3">${escapeXml(state.controlLabel)}</th>
                `}
                <th style="padding:10px;text-align:center;width:110px;">Effect [95% CI]</th>
                <th style="padding:10px;text-align:center;width:70px;">Weight</th>
                <th style="padding:10px;text-align:center;width:60px;">Action</th>
              </tr>
              <tr style="background:#f8fafc;border-bottom:1px solid #cbd5e1;color:#64748b;font-size:0.76rem;">
                <th></th><th></th><th></th>
                ${state.outcomeType === 'binary' ? `
                  <th style="padding:4px 8px;text-align:center;">Events (e₁)</th>
                  <th style="padding:4px 8px;text-align:center;">Total (n₁)</th>
                  <th style="padding:4px 8px;text-align:center;">Events (e₂)</th>
                  <th style="padding:4px 8px;text-align:center;">Total (n₂)</th>
                ` : `
                  <th style="padding:4px 8px;text-align:center;">Mean (m₁)</th>
                  <th style="padding:4px 8px;text-align:center;">SD (s₁)</th>
                  <th style="padding:4px 8px;text-align:center;">Total (n₁)</th>
                  <th style="padding:4px 8px;text-align:center;">Mean (m₂)</th>
                  <th style="padding:4px 8px;text-align:center;">SD (s₂)</th>
                  <th style="padding:4px 8px;text-align:center;">Total (n₂)</th>
                `}
                <th></th><th></th><th></th>
              </tr>
            </thead>
            <tbody>
              ${state.studies.length === 0 ? `
                <tr>
                  <td colspan="${state.outcomeType === 'binary' ? 9 : 11}" style="padding:32px 20px;text-align:center;color:#64748b;background:#f8fafc;">
                    <div style="font-size:1.6rem;margin-bottom:6px;">📋</div>
                    <div style="font-weight:700;color:#0f172a;font-size:0.95rem;margin-bottom:4px;">No Included Studies Currently in Quantitative Pool</div>
                    <div style="font-size:0.80rem;max-width:480px;margin:0 auto 12px;line-height:1.5;">
                      Run literature screening in Step 3 to automatically load eligible studies from your review, or click <strong>"📁 Import Study from PC"</strong> above to load clinical papers from your computer.
                    </div>
                  </td>
                </tr>
              ` : state.studies.map((s, idx) => renderMetaStudyTableRow(s, idx, state)).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <!-- Statistical Synthesis Summary Cards -->
      <div id="meta-summary-cards-container" class="${pooled ? '' : 'hidden'}">
        ${pooled ? renderMetaSummaryCardsHTML(state, pooled) : ''}
      </div>

      <!-- ═══════════════════════════════════════════════════════
           DEDICATED SCIENTIFIC GRAPHICS WORKSPACE
      ════════════════════════════════════════════════════════ -->
      <div style="border:1.5px solid #cbd5e1;border-radius:10px;overflow:hidden;background:#ffffff;margin-bottom:16px;">
        
        <!-- Graphics Tab Bar & Export Buttons -->
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:12px 16px;background:#f8fafc;border-bottom:1px solid #cbd5e1;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" id="btn-meta-gfx-forest" class="meta-gfx-pill ${state.activeGraphic === 'forest' ? 'active' : ''}" onclick="switchMetaGraphicTab('forest')" style="padding:7px 14px;font-size:0.84rem;font-weight:700;border-radius:6px;cursor:pointer;border:1px solid #cbd5e1;background:${state.activeGraphic === 'forest' ? '#0f6b6b;color:#fff' : '#fff;color:#334155'};">
              🌲 Forest Plot (Mandatory)
            </button>
            <button type="button" id="btn-meta-gfx-funnel" class="meta-gfx-pill ${state.activeGraphic === 'funnel' ? 'active' : ''}" onclick="switchMetaGraphicTab('funnel')" style="padding:7px 14px;font-size:0.84rem;font-weight:700;border-radius:6px;cursor:pointer;border:1px solid #cbd5e1;background:${state.activeGraphic === 'funnel' ? '#0f6b6b;color:#fff' : '#fff;color:#334155'};">
              📐 Funnel Plot (Small-Study Effects)
            </button>
            <button type="button" id="btn-meta-gfx-sensitivity" class="meta-gfx-pill ${state.activeGraphic === 'sensitivity' ? 'active' : ''}" onclick="switchMetaGraphicTab('sensitivity')" style="padding:7px 14px;font-size:0.84rem;font-weight:700;border-radius:6px;cursor:pointer;border:1px solid #cbd5e1;background:${state.activeGraphic === 'sensitivity' ? '#0f6b6b;color:#fff' : '#fff;color:#334155'};">
              🔍 Sensitivity Analysis (Leave-One-Out)
            </button>
          </div>

          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="mini-btn" onclick="downloadCurrentGraphicPNG(3)" style="padding:6px 12px;font-size:0.82rem;background:#0f6b6b;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:600;">
              ⬇ PNG (300 DPI)
            </button>
            <button type="button" class="mini-btn" onclick="downloadCurrentGraphicSVG()" style="padding:6px 12px;font-size:0.82rem;background:#e2e8f0;color:#0f172a;border:none;border-radius:6px;cursor:pointer;font-weight:600;">
              ⬇ Vector SVG
            </button>
            <button type="button" class="mini-btn" onclick="copyCurrentGraphicSVG()" style="padding:6px 12px;font-size:0.82rem;background:#e2e8f0;color:#0f172a;border:none;border-radius:6px;cursor:pointer;font-weight:600;">
              📋 Copy SVG
            </button>
          </div>
        </div>

        <!-- 1. Forest Plot Container -->
        <div id="meta-gfx-view-forest" class="${state.activeGraphic === 'forest' ? '' : 'hidden'}" style="padding:16px;background:#ffffff;overflow-x:auto;">
          <div id="forest-plot-svg-container">
            ${renderForestPlotSVG(state, res)}
          </div>
        </div>

        <!-- 2. Funnel Plot Container -->
        <div id="meta-gfx-view-funnel" class="${state.activeGraphic === 'funnel' ? '' : 'hidden'}" style="padding:16px;background:#ffffff;overflow-x:auto;">
          <div id="funnel-plot-svg-container">
            ${renderFunnelPlotSVG(state, res)}
          </div>
        </div>

        <!-- 3. Sensitivity Analysis Container -->
        <div id="meta-gfx-view-sensitivity" class="${state.activeGraphic === 'sensitivity' ? '' : 'hidden'}" style="padding:16px;background:#ffffff;overflow-x:auto;">
          <div id="sensitivity-plot-svg-container">
            ${renderSensitivityPlotSVG(state, res)}
          </div>
        </div>

      </div>

    </div>
  `;
}

function renderMetaSummaryCardsHTML(state, pooled) {
  if (!pooled) return '';
  return `
    <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(220px, 1fr));gap:12px;margin-bottom:24px;">
      <div style="padding:14px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;">
        <div style="font-size:0.75rem;font-weight:700;color:#15803d;text-transform:uppercase;">Pooled Effect (${state.effectMeasure})</div>
        <div style="font-size:1.45rem;font-weight:800;color:#14532d;margin:4px 0;">
          ${pooled.pointEstimate.toFixed(2)}
        </div>
        <div style="font-size:0.82rem;color:#166534;">
          ${(state.confLevel * 100)}% CI: [${pooled.ciLow.toFixed(2)}, ${pooled.ciHigh.toFixed(2)}]
        </div>
      </div>

      <div style="padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
        <div style="font-size:0.75rem;font-weight:700;color:#475569;text-transform:uppercase;">Overall Effect Test</div>
        <div style="font-size:1.45rem;font-weight:800;color:#0f172a;margin:4px 0;">
          Z = ${pooled.zScore.toFixed(2)}
        </div>
        <div style="font-size:0.82rem;color:${pooled.pValue < 0.05 ? '#15803d;font-weight:700' : '#64748b'};">
          P-value: ${pooled.pValue < 0.001 ? '&lt; 0.001' : pooled.pValue.toFixed(4)}
        </div>
      </div>

      <div style="padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
        <div style="font-size:0.75rem;font-weight:700;color:#475569;text-transform:uppercase;">Heterogeneity (I² &amp; Tau²)</div>
        <div style="font-size:1.45rem;font-weight:800;color:${pooled.I2 > 50 ? '#b45309' : '#0f172a'};margin:4px 0;">
          I² = ${pooled.I2.toFixed(1)}%
        </div>
        <div style="font-size:0.82rem;color:#64748b;">
          Tau² = ${pooled.tau2.toFixed(4)} · Q = ${pooled.Q.toFixed(2)} (${pooled.pChi2 < 0.001 ? 'P &lt; 0.001' : 'P = ' + pooled.pChi2.toFixed(3)})
        </div>
      </div>

      <div style="padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
        <div style="font-size:0.75rem;font-weight:700;color:#475569;text-transform:uppercase;">Total Sample Size</div>
        <div style="font-size:1.45rem;font-weight:800;color:#0f172a;margin:4px 0;">
          N = ${pooled.totalN1 + pooled.totalN2}
        </div>
        <div style="font-size:0.82rem;color:#64748b;">
          ${escapeXml(state.interventionLabel)}: ${pooled.totalN1} | ${escapeXml(state.controlLabel)}: ${pooled.totalN2}
        </div>
      </div>
    </div>
  `;
}

function renderMetaStudyTableRow(s, idx, state) {
  const isIncluded = s.includedInPool !== false;
  const isBinary = state.outcomeType === 'binary';

  let rowEffectStr = '—';
  let weightStr = '—';
  if (state.results && state.results.studiesEvaluated) {
    const matched = state.results.studiesEvaluated.find(e => e.id === s.id || e.studyId === s.studyId);
    if (matched && matched.calc && matched.calc.valid) {
      rowEffectStr = `${matched.calc.effect.toFixed(2)} [${matched.calc.ciLow.toFixed(2)}, ${matched.calc.ciHigh.toFixed(2)}]`;
      weightStr = `${matched.weightPct.toFixed(1)}%`;
    }
  }

  const e1Val = s.e1 !== null && s.e1 !== undefined ? s.e1 : '';
  const n1Val = s.n1 !== null && s.n1 !== undefined ? s.n1 : '';
  const e2Val = s.e2 !== null && s.e2 !== undefined ? s.e2 : '';
  const n2Val = s.n2 !== null && s.n2 !== undefined ? s.n2 : '';

  const m1Val = s.m1 !== null && s.m1 !== undefined ? s.m1 : '';
  const s1Val = s.s1 !== null && s.s1 !== undefined ? s.s1 : '';
  const m2Val = s.m2 !== null && s.m2 !== undefined ? s.m2 : '';
  const s2Val = s.s2 !== null && s.s2 !== undefined ? s.s2 : '';

  return `
    <tr id="meta-study-row-${idx}" style="border-bottom:1px solid #e2e8f0;background:${isIncluded ? '#ffffff' : '#f8fafc'};opacity:${isIncluded ? '1' : '0.5'};">
      <td style="padding:8px 10px;text-align:center;">
        <input type="checkbox" ${isIncluded ? 'checked' : ''} onchange="toggleMetaStudyInclusion(${idx})" title="Toggle inclusion in meta-analysis pool"/>
      </td>
      <td style="padding:8px 10px;">
        <input type="text" value="${escapeXml(s.studyId)}" onchange="updateMetaStudyField(${idx}, 'studyId', this.value)" style="width:100%;border:none;background:transparent;font-weight:600;font-size:0.82rem;color:#0f172a;padding:2px 0;"/>
        ${s.suggestedCounts && !s.verified ? `
          <div style="margin-top:4px;">
            <button type="button" onclick="confirmStudyCounts(${idx})" style="font-size:0.72rem;background:#ccfbf1;color:#0f6b6b;border:1px solid #0f6b6b;border-radius:4px;padding:3px 8px;cursor:pointer;font-weight:700;" title="Click to verify and confirm suggested counts into pooling cohort">
              ⚡ Confirm: ${escapeXml(describeSuggestion(s.suggestedCounts))}
            </button>
          </div>
        ` : ''}
        ${s.verified ? `<div style="margin-top:2px;"><span style="font-size:0.68rem;background:#dcfce7;color:#166534;padding:1px 6px;border-radius:4px;font-weight:700;">✓ Verified</span></div>` : ''}
        ${isBinary && hasReportedRatio(s) && (s.e1 === null || s.e1 === undefined || s.e1 === '') ? `<div style="margin-top:2px;"><span style="font-size:0.68rem;background:#e0f2fe;color:#075985;padding:1px 6px;border-radius:4px;font-weight:700;" title="Pooled by generic inverse-variance from the reported ratio and 95% CI. Enter 2×2 counts to override.">Reported ${escapeXml(s.ratioMeasure || 'ratio')} ${s.ratioEst} [${s.ratioLo}, ${s.ratioHi}] · GIV</span></div>` : ''}
        ${s.note ? `<div style="font-size:0.68rem;color:#64748b;margin-top:2px;" title="${escapeXml(s.note)}">ℹ️ ${escapeXml(s.note.length > 40 ? s.note.slice(0, 38) + '...' : s.note)}</div>` : ''}
        ${s.fileName ? `<div style="font-size:0.70rem;color:#0f6b6b;display:flex;align-items:center;gap:3px;margin-top:2px;" title="Imported from PC"><span style="font-size:0.75rem">📄</span> ${escapeXml(s.fileName)}</div>` : ''}
      </td>
      <td style="padding:8px 10px;">
        <span style="display:inline-block;padding:2px 6px;border-radius:4px;background:#e2e8f0;font-size:0.74rem;color:#334155;">${escapeXml(s.design || 'Study')}</span>
      </td>
      ${isBinary ? `
        <td style="padding:4px 6px;text-align:center;">
          <input type="number" min="0" placeholder="e1" value="${e1Val}" oninput="updateMetaStudyField(${idx}, 'e1', this.value)" style="width:58px;padding:4px;border:1px solid #cbd5e1;border-radius:4px;text-align:center;font-size:0.82rem;"/>
        </td>
        <td style="padding:4px 6px;text-align:center;">
          <input type="number" min="1" placeholder="n1" value="${n1Val}" oninput="updateMetaStudyField(${idx}, 'n1', this.value)" style="width:58px;padding:4px;border:1px solid #cbd5e1;border-radius:4px;text-align:center;font-size:0.82rem;"/>
        </td>
        <td style="padding:4px 6px;text-align:center;">
          <input type="number" min="0" placeholder="e2" value="${e2Val}" oninput="updateMetaStudyField(${idx}, 'e2', this.value)" style="width:58px;padding:4px;border:1px solid #cbd5e1;border-radius:4px;text-align:center;font-size:0.82rem;"/>
        </td>
        <td style="padding:4px 6px;text-align:center;">
          <input type="number" min="1" placeholder="n2" value="${n2Val}" oninput="updateMetaStudyField(${idx}, 'n2', this.value)" style="width:58px;padding:4px;border:1px solid #cbd5e1;border-radius:4px;text-align:center;font-size:0.82rem;"/>
        </td>
      ` : `
        <td style="padding:4px 6px;text-align:center;">
          <input type="number" step="0.1" placeholder="m1" value="${m1Val}" oninput="updateMetaStudyField(${idx}, 'm1', this.value)" style="width:54px;padding:4px;border:1px solid #cbd5e1;border-radius:4px;text-align:center;font-size:0.82rem;"/>
        </td>
        <td style="padding:4px 6px;text-align:center;">
          <input type="number" step="0.1" min="0.01" placeholder="s1" value="${s1Val}" oninput="updateMetaStudyField(${idx}, 's1', this.value)" style="width:54px;padding:4px;border:1px solid #cbd5e1;border-radius:4px;text-align:center;font-size:0.82rem;"/>
        </td>
        <td style="padding:4px 6px;text-align:center;">
          <input type="number" min="2" placeholder="n1" value="${n1Val}" oninput="updateMetaStudyField(${idx}, 'n1', this.value)" style="width:54px;padding:4px;border:1px solid #cbd5e1;border-radius:4px;text-align:center;font-size:0.82rem;"/>
        </td>
        <td style="padding:4px 6px;text-align:center;">
          <input type="number" step="0.1" placeholder="m2" value="${m2Val}" oninput="updateMetaStudyField(${idx}, 'm2', this.value)" style="width:54px;padding:4px;border:1px solid #cbd5e1;border-radius:4px;text-align:center;font-size:0.82rem;"/>
        </td>
        <td style="padding:4px 6px;text-align:center;">
          <input type="number" step="0.1" min="0.01" placeholder="s2" value="${s2Val}" oninput="updateMetaStudyField(${idx}, 's2', this.value)" style="width:54px;padding:4px;border:1px solid #cbd5e1;border-radius:4px;text-align:center;font-size:0.82rem;"/>
        </td>
        <td style="padding:4px 6px;text-align:center;">
          <input type="number" min="2" placeholder="n2" value="${n2Val}" oninput="updateMetaStudyField(${idx}, 'n2', this.value)" style="width:54px;padding:4px;border:1px solid #cbd5e1;border-radius:4px;text-align:center;font-size:0.82rem;"/>
        </td>
      `}
      <td style="padding:8px 10px;text-align:center;font-family:monospace;font-size:0.78rem;">
        <span id="meta-row-effect-${idx}">${rowEffectStr}</span>
      </td>
      <td style="padding:8px 10px;text-align:center;font-weight:600;color:#0f6b6b;">
        <span id="meta-row-weight-${idx}">${weightStr}</span>
      </td>
      <td style="padding:8px 10px;text-align:center;white-space:nowrap;">
        <button type="button" onclick="openEditStudyModal(${idx})" style="background:none;border:none;color:#0f6b6b;cursor:pointer;font-size:0.95rem;margin-right:4px;" title="Edit study details in modal">✏️</button>
        <button type="button" onclick="removeMetaStudyRow(${idx})" style="background:none;border:none;color:#ef4444;cursor:pointer;font-size:0.95rem;" title="Remove study">🗑️</button>
      </td>
    </tr>
  `;
}

// ═══════════════════════════════════════════════════════════════
// USER INTERACTION EVENT HANDLERS
// ═══════════════════════════════════════════════════════════════

function updateMetaOutcomeName(val) {
  META_ANALYSIS_STATE.outcomeName = val.trim() || 'Primary Outcome';
  refreshMetaAnalysisWorkspace();
}

function updateMetaOutcomeType(type) {
  META_ANALYSIS_STATE.outcomeType = type;
  if (type === 'binary') {
    META_ANALYSIS_STATE.effectMeasure = 'RR';
  } else {
    META_ANALYSIS_STATE.effectMeasure = 'MD';
  }
  refreshMetaAnalysisWorkspace();
}

function updateMetaMeasure(measure) {
  META_ANALYSIS_STATE.effectMeasure = measure;
  refreshMetaAnalysisWorkspace();
}

function updateMetaModel(model) {
  META_ANALYSIS_STATE.model = model;
  refreshMetaAnalysisWorkspace();
}

function updateMetaGroupLabel(group, val) {
  if (group === 'intervention') {
    META_ANALYSIS_STATE.interventionLabel = val.trim() || 'Intervention';
  } else {
    META_ANALYSIS_STATE.controlLabel = val.trim() || 'Control';
  }
  refreshMetaAnalysisWorkspace();
}

function updateMetaStudyField(idx, field, val) {
  if (!META_ANALYSIS_STATE.studies[idx]) return;

  if (['e1', 'n1', 'e2', 'n2', 'm1', 's1', 'm2', 's2'].includes(field)) {
    const cleaned = String(val).replace(/,/g, '').trim();
    META_ANALYSIS_STATE.studies[idx][field] = cleaned === '' ? null : Number(cleaned);
  } else {
    META_ANALYSIS_STATE.studies[idx][field] = val;
  }

  const s = META_ANALYSIS_STATE.studies[idx];
  const isBinary = META_ANALYSIS_STATE.outcomeType === 'binary';
  let isStudyReady = false;
  if (isBinary) {
    isStudyReady = (s.e1 !== null && s.n1 > 0 && s.e2 !== null && s.n2 > 0);
  } else {
    isStudyReady = (s.m1 !== null && s.s1 > 0 && s.n1 > 1 && s.m2 !== null && s.s2 > 0 && s.n2 > 1);
  }

  if (isStudyReady) {
    s.verified = true;
    s.includedInPool = true;
  }

  // Update in-place individual row calculation
  const zCrit = 1.95996;
  const calc = isBinary 
    ? calculateBinaryStudyEffect(s, META_ANALYSIS_STATE.effectMeasure, zCrit)
    : calculateContinuousStudyEffect(s, META_ANALYSIS_STATE.effectMeasure, zCrit);

  const effEl = document.getElementById(`meta-row-effect-${idx}`);
  if (effEl) {
    effEl.textContent = calc.valid ? `${calc.effect.toFixed(2)} [${calc.ciLow.toFixed(2)}, ${calc.ciHigh.toFixed(2)}]` : '—';
  }

  // Check how many studies in pool have valid data
  const eligibleStudies = META_ANALYSIS_STATE.studies.filter(st => {
    if (st.includedInPool === false) return false;
    if (isBinary) return st.e1 !== null && st.n1 > 0 && st.e2 !== null && st.n2 > 0;
    return st.m1 !== null && st.s1 > 0 && st.n1 > 1 && st.m2 !== null && st.s2 > 0 && st.n2 > 1;
  });

  if (eligibleStudies.length >= 2) {
    META_ANALYSIS_STATE.results = executeMetaAnalysis(META_ANALYSIS_STATE);
    updateMetaGraphicsAndCardsInPlace();
    syncMetaResultsToManuscript();
  }
}

function updateMetaGraphicsAndCardsInPlace() {
  const state = META_ANALYSIS_STATE;
  const res = state.results;
  if (!res) return;

  if (res.studiesEvaluated) {
    state.studies.forEach((s, idx) => {
      const matched = res.studiesEvaluated.find(e => e.id === s.id || e.studyId === s.studyId);
      const wtEl = document.getElementById(`meta-row-weight-${idx}`);
      if (wtEl) {
        wtEl.textContent = (matched && matched.calc && matched.calc.valid) ? `${matched.weightPct.toFixed(1)}%` : '—';
      }
    });
  }

  const forestContainer = document.getElementById('forest-plot-svg-container');
  if (forestContainer) forestContainer.innerHTML = renderForestPlotSVG(state, res);

  const funnelContainer = document.getElementById('funnel-plot-svg-container');
  if (funnelContainer) funnelContainer.innerHTML = renderFunnelPlotSVG(state, res);

  const sensContainer = document.getElementById('sensitivity-plot-svg-container');
  if (sensContainer) sensContainer.innerHTML = renderSensitivityPlotSVG(state, res);

  const summaryCardsContainer = document.getElementById('meta-summary-cards-container');
  if (summaryCardsContainer && res.pooled) {
    summaryCardsContainer.innerHTML = renderMetaSummaryCardsHTML(state, res.pooled);
    summaryCardsContainer.classList.remove('hidden');
  }
}

function toggleMetaStudyInclusion(idx) {
  if (!META_ANALYSIS_STATE.studies[idx]) return;
  const current = META_ANALYSIS_STATE.studies[idx].includedInPool !== false;
  META_ANALYSIS_STATE.studies[idx].includedInPool = !current;
  refreshMetaAnalysisWorkspace();
}

// ═══════════════════════════════════════════════════════════════
// IMPORT STUDY DOCUMENT (PDF / DOC) WORKSPACE
// ═══════════════════════════════════════════════════════════════

let currentImportedStudyFile = null;
let currentEditingStudyIndex = null;

function renderImportDataFields(state, prefilled = {}) {
  const container = document.getElementById('meta-import-data-container');
  if (!container) return;

  const isBinary = state.outcomeType === 'binary';
  if (isBinary) {
    container.innerHTML = `
      <div style="font-weight:700;color:#1e293b;font-size:0.86rem;margin-bottom:8px;">
        Binary Outcome Counts: <span style="color:#0f6b6b;">${escapeXml(state.outcomeName)}</span> [${escapeXml(state.effectMeasure)}]
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        <div style="background:#fff;border:1px solid #cbd5e1;border-radius:6px;padding:10px;">
          <div style="font-weight:600;font-size:0.80rem;color:#0f6b6b;margin-bottom:6px;">
            Intervention: ${escapeXml(state.interventionLabel)}
          </div>
          <div style="display:flex;gap:8px;">
            <div style="flex:1;">
              <label style="display:block;font-size:0.75rem;color:#64748b;margin-bottom:2px;">Events (e1)</label>
              <input type="number" id="meta-import-e1" min="0" value="${prefilled.e1 != null ? prefilled.e1 : 0}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;font-size:0.85rem;box-sizing:border-box;">
            </div>
            <div style="flex:1;">
              <label style="display:block;font-size:0.75rem;color:#64748b;margin-bottom:2px;">Total N (n1) *</label>
              <input type="number" id="meta-import-n1" min="1" value="${prefilled.n1 || 100}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;font-size:0.85rem;box-sizing:border-box;">
            </div>
          </div>
        </div>
        <div style="background:#fff;border:1px solid #cbd5e1;border-radius:6px;padding:10px;">
          <div style="font-weight:600;font-size:0.80rem;color:#334155;margin-bottom:6px;">
            Control: ${escapeXml(state.controlLabel)}
          </div>
          <div style="display:flex;gap:8px;">
            <div style="flex:1;">
              <label style="display:block;font-size:0.75rem;color:#64748b;margin-bottom:2px;">Events (e2)</label>
              <input type="number" id="meta-import-e2" min="0" value="${prefilled.e2 != null ? prefilled.e2 : 0}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;font-size:0.85rem;box-sizing:border-box;">
            </div>
            <div style="flex:1;">
              <label style="display:block;font-size:0.75rem;color:#64748b;margin-bottom:2px;">Total N (n2) *</label>
              <input type="number" id="meta-import-n2" min="1" value="${prefilled.n2 || 100}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;font-size:0.85rem;box-sizing:border-box;">
            </div>
          </div>
        </div>
      </div>
    `;
  } else {
    container.innerHTML = `
      <div style="font-weight:700;color:#1e293b;font-size:0.86rem;margin-bottom:8px;">
        Continuous Outcome Values: <span style="color:#0f6b6b;">${escapeXml(state.outcomeName)}</span> [${escapeXml(state.effectMeasure)}]
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        <div style="background:#fff;border:1px solid #cbd5e1;border-radius:6px;padding:10px;">
          <div style="font-weight:600;font-size:0.80rem;color:#0f6b6b;margin-bottom:6px;">
            Intervention: ${escapeXml(state.interventionLabel)}
          </div>
          <div style="display:flex;gap:6px;">
            <div style="flex:1;">
              <label style="display:block;font-size:0.75rem;color:#64748b;margin-bottom:2px;">Mean (m1)</label>
              <input type="number" step="0.1" id="meta-import-m1" value="${prefilled.m1 != null ? prefilled.m1 : 10.0}" style="width:100%;padding:5px;border:1px solid #cbd5e1;border-radius:4px;font-size:0.82rem;box-sizing:border-box;">
            </div>
            <div style="flex:1;">
              <label style="display:block;font-size:0.75rem;color:#64748b;margin-bottom:2px;">SD (s1)</label>
              <input type="number" step="0.1" min="0.01" id="meta-import-s1" value="${prefilled.s1 != null ? prefilled.s1 : 2.5}" style="width:100%;padding:5px;border:1px solid #cbd5e1;border-radius:4px;font-size:0.82rem;box-sizing:border-box;">
            </div>
            <div style="flex:1;">
              <label style="display:block;font-size:0.75rem;color:#64748b;margin-bottom:2px;">N (n1) *</label>
              <input type="number" min="2" id="meta-import-n1" value="${prefilled.n1 || 50}" style="width:100%;padding:5px;border:1px solid #cbd5e1;border-radius:4px;font-size:0.82rem;box-sizing:border-box;">
            </div>
          </div>
        </div>
        <div style="background:#fff;border:1px solid #cbd5e1;border-radius:6px;padding:10px;">
          <div style="font-weight:600;font-size:0.80rem;color:#334155;margin-bottom:6px;">
            Control: ${escapeXml(state.controlLabel)}
          </div>
          <div style="display:flex;gap:6px;">
            <div style="flex:1;">
              <label style="display:block;font-size:0.75rem;color:#64748b;margin-bottom:2px;">Mean (m2)</label>
              <input type="number" step="0.1" id="meta-import-m2" value="${prefilled.m2 != null ? prefilled.m2 : 12.0}" style="width:100%;padding:5px;border:1px solid #cbd5e1;border-radius:4px;font-size:0.82rem;box-sizing:border-box;">
            </div>
            <div style="flex:1;">
              <label style="display:block;font-size:0.75rem;color:#64748b;margin-bottom:2px;">SD (s2)</label>
              <input type="number" step="0.1" min="0.01" id="meta-import-s2" value="${prefilled.s2 != null ? prefilled.s2 : 2.8}" style="width:100%;padding:5px;border:1px solid #cbd5e1;border-radius:4px;font-size:0.82rem;box-sizing:border-box;">
            </div>
            <div style="flex:1;">
              <label style="display:block;font-size:0.75rem;color:#64748b;margin-bottom:2px;">N (n2) *</label>
              <input type="number" min="2" id="meta-import-n2" value="${prefilled.n2 || 50}" style="width:100%;padding:5px;border:1px solid #cbd5e1;border-radius:4px;font-size:0.82rem;box-sizing:border-box;">
            </div>
          </div>
        </div>
      </div>
    `;
  }
}

function openImportStudyModal(prefilledData = null) {
  const modal = document.getElementById('meta-import-study-modal');
  if (!modal) return;

  currentImportedStudyFile = null;
  const msg = document.getElementById('meta-import-msg');
  if (msg) msg.style.display = 'none';

  const fileInput = document.getElementById('meta-study-file-input');
  if (fileInput) fileInput.value = '';

  const dropzoneContent = document.getElementById('meta-dropzone-content');
  if (dropzoneContent) {
    dropzoneContent.innerHTML = `
      <div style="font-size:2.2rem;margin-bottom:6px">📄</div>
      <div style="font-weight:700;color:#0f6b6b;font-size:0.95rem">Click to browse your PC for PDF or Word DOC</div>
      <div style="font-size:0.78rem;color:#64748b;margin-top:3px">Supports .pdf, .docx, .doc, and .txt empirical studies</div>
    `;
  }

  const titleEl = document.getElementById('meta-import-modal-title');
  if (titleEl && currentEditingStudyIndex === null) titleEl.textContent = 'Import Study Document from PC';
  const submitBtn = document.getElementById('meta-import-submit-btn');
  if (submitBtn && currentEditingStudyIndex === null) submitBtn.textContent = '✔ Add to Meta-Analysis Pool';

  const studyIdInput = document.getElementById('meta-import-study-id');
  if (studyIdInput) studyIdInput.value = prefilledData ? prefilledData.studyId : '';

  renderImportDataFields(META_ANALYSIS_STATE, prefilledData || {});
  setupDropzoneEvents();

  modal.classList.remove('hidden');

  // If no prefilled data, automatically trigger the native file picker
  if (!prefilledData && fileInput) {
    setTimeout(() => {
      fileInput.click();
    }, 150);
  }
}

function openEditStudyModal(idx) {
  const s = META_ANALYSIS_STATE.studies[idx];
  if (!s) return;
  currentEditingStudyIndex = idx;
  openImportStudyModal(s);
  const titleEl = document.getElementById('meta-import-modal-title');
  if (titleEl) titleEl.textContent = `✏️ Edit Study Data: ${s.studyId || 'Study'}`;
  const submitBtn = document.getElementById('meta-import-submit-btn');
  if (submitBtn) submitBtn.textContent = '✔ Save Changes';
}

function openManualStudyModal() {
  currentEditingStudyIndex = null;
  const modal = document.getElementById('meta-import-study-modal');
  if (!modal) return;

  currentImportedStudyFile = null;
  const msg = document.getElementById('meta-import-msg');
  if (msg) msg.style.display = 'none';

  const titleEl = document.getElementById('meta-import-modal-title');
  if (titleEl) titleEl.textContent = 'Manual Study Entry';
  const submitBtn = document.getElementById('meta-import-submit-btn');
  if (submitBtn) submitBtn.textContent = '✔ Add to Meta-Analysis Pool';

  const dropzoneContent = document.getElementById('meta-dropzone-content');
  if (dropzoneContent) {
    dropzoneContent.innerHTML = `
      <div style="font-size:2.2rem;margin-bottom:6px">✍️</div>
      <div style="font-weight:700;color:#0f6b6b;font-size:0.95rem">Manual Study Entry (Or click to attach document)</div>
      <div style="font-size:0.78rem;color:#64748b;margin-top:3px">Enter the study citation and numerical outcome data below</div>
    `;
  }

  const studyIdInput = document.getElementById('meta-import-study-id');
  if (studyIdInput) {
    const nextIdx = META_ANALYSIS_STATE.studies.length + 1;
    studyIdInput.value = `Study ${nextIdx} (2024)`;
  }

  renderImportDataFields(META_ANALYSIS_STATE, {});
  setupDropzoneEvents();
  modal.classList.remove('hidden');
}

function closeImportStudyModal() {
  const modal = document.getElementById('meta-import-study-modal');
  if (modal) modal.classList.add('hidden');
  currentImportedStudyFile = null;
  currentEditingStudyIndex = null;
}

function triggerImportStudyFilePicker() {
  const fileInput = document.getElementById('meta-study-file-input');
  if (fileInput) {
    fileInput.value = '';
    fileInput.click();
  }
}

let dropzoneInitialized = false;
function setupDropzoneEvents() {
  const dropzone = document.getElementById('meta-file-dropzone');
  if (!dropzone || dropzoneInitialized) return;
  dropzoneInitialized = true;

  ['dragenter', 'dragover'].forEach(eventName => {
    dropzone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.style.background = '#ccfbf1';
      dropzone.style.borderColor = '#0d9488';
    }, false);
  });
  ['dragleave', 'drop'].forEach(eventName => {
    dropzone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.style.background = '#f0fdfa';
      dropzone.style.borderColor = '#0f6b6b';
    }, false);
  });
  dropzone.addEventListener('drop', (e) => {
    const dt = e.dataTransfer;
    const files = dt.files;
    if (files && files.length > 0) {
      processSelectedStudyFile(files[0]);
    }
  }, false);
}

async function handleMetaStudyFileSelected(event) {
  const file = event.target.files && event.target.files[0];
  if (file) {
    await processSelectedStudyFile(file);
  }
}

async function processSelectedStudyFile(file) {
  currentImportedStudyFile = file;

  const dropzoneContent = document.getElementById('meta-dropzone-content');
  if (dropzoneContent) {
    dropzoneContent.innerHTML = `
      <div style="font-size:2rem;margin-bottom:4px">📄</div>
      <div style="font-weight:700;color:#0f6b6b;font-size:0.95rem">${escapeXml(file.name)}</div>
      <div style="font-size:0.78rem;color:#15803d;margin-top:2px;font-weight:600">✔ Document Loaded from PC (${(file.size / 1024).toFixed(1)} KB) · Click to change</div>
    `;
  }

  // Parse filename for Citation ID: e.g. "Smith_et_al_2023_Trial.pdf" -> "Smith et al. (2023)"
  let base = file.name.replace(/\.(pdf|docx?|txt)$/i, '');
  base = base.replace(/[_\-+]+/g, ' ').trim();
  const yearM = base.match(/\b(19\d{2}|20\d{2})\b/);
  const yr = yearM ? yearM[1] : '';
  let authorPart = base.replace(/\b(19\d{2}|20\d{2})\b.*/, '').trim();
  if (!authorPart) authorPart = base;
  authorPart = authorPart.replace(/\b[a-z]/g, c => c.toUpperCase());
  let citation = yr ? `${authorPart} (${yr})` : `${authorPart} (2024)`;
  if (citation.length > 36) citation = citation.slice(0, 34);

  const studyIdInput = document.getElementById('meta-import-study-id');
  if (studyIdInput) studyIdInput.value = citation;

  showImportMessage(`Reading "${file.name}"...`, 'info');

  let extractedText = '';
  try {
    if (file.name.toLowerCase().endsWith('.pdf') && window.pdfjsLib) {
      if (pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      }
      const ab = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(ab) }).promise;
      const maxPages = Math.min(pdf.numPages, 4);
      for (let p = 1; p <= maxPages; p++) {
        const page = await pdf.getPage(p);
        const tc = await page.getTextContent();
        extractedText += tc.items.map(it => it.str).join(' ') + '\n';
      }
    } else if (file.name.toLowerCase().match(/\.docx?$/) && window.mammoth) {
      const ab = await file.arrayBuffer();
      const result = await mammoth.extractRawText({ arrayBuffer: ab });
      extractedText = result.value || '';
    } else if (file.name.toLowerCase().endsWith('.txt')) {
      extractedText = await file.text();
    }
  } catch (err) {
    console.warn('Document text extraction notice:', err);
  }

  scanStudyDocumentText(extractedText, file.name);
}

function scanStudyDocumentText(text, filename) {
  if (!text || text.length < 20) {
    showImportMessage(`✔ Loaded "${filename}" from PC. Please review and enter numerical counts below.`, 'success');
    return;
  }

  // 1. Check study design
  const designSelect = document.getElementById('meta-import-design');
  if (designSelect) {
    if (/\b(randomized|randomised|rct|double-blind|placebo-controlled)\b/i.test(text) && !/\bnon-randomized/i.test(text)) {
      designSelect.value = 'Randomized controlled trials (RCTs)';
    } else if (/\b(non-randomized|non-randomised|quasi-experimental|controlled trial)\b/i.test(text)) {
      designSelect.value = 'Non-randomized controlled trials';
    } else if (/\b(cohort|prospective|retrospective)\b/i.test(text)) {
      designSelect.value = 'Cohort studies (prospective or retrospective)';
    } else if (/\b(case-control)\b/i.test(text)) {
      designSelect.value = 'Case-control studies';
    }
  }

  // 2. Scan for sample sizes and numbers
  let detectedN1 = null, detectedN2 = null, detectedE1 = null, detectedE2 = null;
  const nMatches = [...text.matchAll(/\b(?:n|N)\s*=\s*(\d{2,5})\b/g)];
  if (nMatches.length >= 2) {
    detectedN1 = parseInt(nMatches[0][1], 10);
    detectedN2 = parseInt(nMatches[1][1], 10);
  }

  const fracMatches = [...text.matchAll(/\b(\d{1,4})\s*\/\s*(\d{2,5})\b/g)];
  if (fracMatches.length >= 2) {
    detectedE1 = parseInt(fracMatches[0][1], 10);
    detectedN1 = parseInt(fracMatches[0][2], 10);
    detectedE2 = parseInt(fracMatches[1][1], 10);
    detectedN2 = parseInt(fracMatches[1][2], 10);
  }

  if (detectedN1 && document.getElementById('meta-import-n1')) document.getElementById('meta-import-n1').value = detectedN1;
  if (detectedN2 && document.getElementById('meta-import-n2')) document.getElementById('meta-import-n2').value = detectedN2;
  if (detectedE1 != null && document.getElementById('meta-import-e1')) document.getElementById('meta-import-e1').value = detectedE1;
  if (detectedE2 != null && document.getElementById('meta-import-e2')) document.getElementById('meta-import-e2').value = detectedE2;

  showImportMessage(`✔ Extracted study data from "${filename}". Please verify the extracted counts below.`, 'success');
}

function showImportMessage(text, type) {
  const msg = document.getElementById('meta-import-msg');
  if (!msg) return;
  msg.style.display = 'block';
  if (type === 'error') {
    msg.style.background = '#fef2f2';
    msg.style.color = '#991b1b';
    msg.style.border = '1px solid #fecaca';
  } else if (type === 'success') {
    msg.style.background = '#f0fdf4';
    msg.style.color = '#166534';
    msg.style.border = '1px solid #bbf7d0';
  } else {
    msg.style.background = '#f0fdfa';
    msg.style.color = '#0f6b6b';
    msg.style.border = '1px solid #99f6e4';
  }
  msg.textContent = text;
}

function confirmImportMetaStudy() {
  const studyIdInput = document.getElementById('meta-import-study-id');
  const studyId = (studyIdInput ? studyIdInput.value.trim() : '') || (currentImportedStudyFile ? currentImportedStudyFile.name.replace(/\.[^/.]+$/, '') : 'Imported Study');
  const designSelect = document.getElementById('meta-import-design');
  const design = designSelect ? designSelect.value : 'Randomized controlled trials (RCTs)';

  const isBinary = META_ANALYSIS_STATE.outcomeType === 'binary';
  let e1 = 0, n1 = 0, e2 = 0, n2 = 0;
  let m1 = 0, s1 = 0, m2 = 0, s2 = 0;

  if (isBinary) {
    const e1El = document.getElementById('meta-import-e1');
    const n1El = document.getElementById('meta-import-n1');
    const e2El = document.getElementById('meta-import-e2');
    const n2El = document.getElementById('meta-import-n2');

    e1 = Number(e1El ? e1El.value : 0);
    n1 = Number(n1El ? n1El.value : 0);
    e2 = Number(e2El ? e2El.value : 0);
    n2 = Number(n2El ? n2El.value : 0);

    if (n1 <= 0 || n2 <= 0) {
      showImportMessage('Total sample size (n1 and n2) must be greater than 0.', 'error');
      return;
    }
    if (e1 < 0 || e2 < 0 || e1 > n1 || e2 > n2) {
      showImportMessage('Event counts must be between 0 and total sample size.', 'error');
      return;
    }
  } else {
    const m1El = document.getElementById('meta-import-m1');
    const s1El = document.getElementById('meta-import-s1');
    const n1El = document.getElementById('meta-import-n1');
    const m2El = document.getElementById('meta-import-m2');
    const s2El = document.getElementById('meta-import-s2');
    const n2El = document.getElementById('meta-import-n2');

    m1 = Number(m1El ? m1El.value : 0);
    s1 = Number(s1El ? s1El.value : 0);
    n1 = Number(n1El ? n1El.value : 0);
    m2 = Number(m2El ? m2El.value : 0);
    s2 = Number(s2El ? s2El.value : 0);
    n2 = Number(n2El ? n2El.value : 0);

    if (n1 <= 1 || n2 <= 1) {
      showImportMessage('Sample sizes for continuous outcomes must be > 1 per arm.', 'error');
      return;
    }
    if (s1 <= 0 || s2 <= 0) {
      showImportMessage('Standard deviations (s1 and s2) must be > 0.', 'error');
      return;
    }
  }

  if (currentEditingStudyIndex !== null && META_ANALYSIS_STATE.studies[currentEditingStudyIndex]) {
    const s = META_ANALYSIS_STATE.studies[currentEditingStudyIndex];
    s.studyId = studyId;
    s.design = design;
    s.e1 = e1;
    s.n1 = n1;
    s.e2 = e2;
    s.n2 = n2;
    s.m1 = m1;
    s.s1 = s1;
    s.m2 = m2;
    s.s2 = s2;
    s.verified = true;
    s.includedInPool = true;
    if (currentImportedStudyFile) s.fileName = currentImportedStudyFile.name;
    currentEditingStudyIndex = null;
  } else {
    // Add verified study to state
    META_ANALYSIS_STATE.studies.push({
      id: `custom-pc-${Date.now()}`,
      studyId: studyId,
      design: design,
      e1: e1,
      n1: n1,
      e2: e2,
      n2: n2,
      m1: m1,
      s1: s1,
      m2: m2,
      s2: s2,
      fileName: currentImportedStudyFile ? currentImportedStudyFile.name : null,
      verified: true,
      includedInPool: true,
      isCustom: true
    });
  }

  closeImportStudyModal();
  refreshMetaAnalysisWorkspace();
  syncMetaResultsToManuscript();
}

function triggerMetaCSVImport() {
  let fileInput = document.getElementById('meta-csv-file-input');
  if (!fileInput) {
    fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.id = 'meta-csv-file-input';
    fileInput.accept = '.csv,.txt';
    fileInput.style.display = 'none';
    fileInput.onchange = handleMetaCSVFile;
    document.body.appendChild(fileInput);
  }
  fileInput.value = '';
  fileInput.click();
}

async function handleMetaCSVFile(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;

  try {
    const text = await file.text();
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) {
      alert('CSV file is empty or missing headers.');
      return;
    }

    const header = lines[0].toLowerCase().split(',').map(h => h.trim().replace(/^"|"$/g, ''));
    const isBinary = META_ANALYSIS_STATE.outcomeType === 'binary';
    let importedCount = 0;

    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(',').map(c => c.trim().replace(/^"|"$/g, ''));
      if (cols.length < 3) continue;

      const studyId = cols[0] || `Study ${i}`;
      let e1 = null, n1 = null, e2 = null, n2 = null;
      let m1 = null, s1 = null, m2 = null, s2 = null;

      if (isBinary) {
        const e1Idx = header.findIndex(h => /^(e1|exp.*event|event.*1)/i.test(h));
        const n1Idx = header.findIndex(h => /^(n1|exp.*total|total.*1)/i.test(h));
        const e2Idx = header.findIndex(h => /^(e2|ctrl.*event|event.*2)/i.test(h));
        const n2Idx = header.findIndex(h => /^(n2|ctrl.*total|total.*2)/i.test(h));

        e1 = e1Idx !== -1 ? Number(cols[e1Idx].replace(/,/g, '')) : Number(cols[1].replace(/,/g, ''));
        n1 = n1Idx !== -1 ? Number(cols[n1Idx].replace(/,/g, '')) : Number(cols[2].replace(/,/g, ''));
        e2 = e2Idx !== -1 ? Number(cols[e2Idx].replace(/,/g, '')) : Number(cols[3].replace(/,/g, ''));
        n2 = n2Idx !== -1 ? Number(cols[n2Idx].replace(/,/g, '')) : Number(cols[4].replace(/,/g, ''));

        if (!isNaN(e1) && !isNaN(n1) && !isNaN(e2) && !isNaN(n2) && n1 > 0 && n2 > 0) {
          META_ANALYSIS_STATE.studies.push({
            id: `csv-${Date.now()}-${i}`,
            studyId,
            design: 'Empirical Trial',
            e1, n1, e2, n2,
            verified: true,
            includedInPool: true,
            isCustom: true
          });
          importedCount++;
        }
      } else {
        const m1Idx = header.findIndex(h => /^(m1|mean.*1)/i.test(h));
        const s1Idx = header.findIndex(h => /^(s1|sd.*1)/i.test(h));
        const n1Idx = header.findIndex(h => /^(n1|total.*1)/i.test(h));
        const m2Idx = header.findIndex(h => /^(m2|mean.*2)/i.test(h));
        const s2Idx = header.findIndex(h => /^(s2|sd.*2)/i.test(h));
        const n2Idx = header.findIndex(h => /^(n2|total.*2)/i.test(h));

        m1 = m1Idx !== -1 ? Number(cols[m1Idx].replace(/,/g, '')) : Number(cols[1].replace(/,/g, ''));
        s1 = s1Idx !== -1 ? Number(cols[s1Idx].replace(/,/g, '')) : Number(cols[2].replace(/,/g, ''));
        n1 = n1Idx !== -1 ? Number(cols[n1Idx].replace(/,/g, '')) : Number(cols[3].replace(/,/g, ''));
        m2 = m2Idx !== -1 ? Number(cols[m2Idx].replace(/,/g, '')) : Number(cols[4].replace(/,/g, ''));
        s2 = s2Idx !== -1 ? Number(cols[s2Idx].replace(/,/g, '')) : Number(cols[5].replace(/,/g, ''));
        n2 = n2Idx !== -1 ? Number(cols[n2Idx].replace(/,/g, '')) : Number(cols[6].replace(/,/g, ''));

        if (!isNaN(m1) && !isNaN(s1) && !isNaN(n1) && !isNaN(m2) && !isNaN(s2) && !isNaN(n2) && n1 > 1 && n2 > 1) {
          META_ANALYSIS_STATE.studies.push({
            id: `csv-${Date.now()}-${i}`,
            studyId,
            design: 'Empirical Trial',
            m1, s1, n1, m2, s2, n2,
            verified: true,
            includedInPool: true,
            isCustom: true
          });
          importedCount++;
        }
      }
    }

    if (importedCount > 0) {
      refreshMetaAnalysisWorkspace();
      syncMetaResultsToManuscript();
      alert(`Successfully imported ${importedCount} studies from CSV!`);
    } else {
      alert('Could not parse valid study counts from CSV. Please check column format.');
    }
  } catch (err) {
    console.error('CSV import error:', err);
    alert('Error reading CSV file: ' + err.message);
  }
}

function addCustomMetaStudyRow() {
  openImportStudyModal();
}

function removeMetaStudyRow(idx) {
  if (confirm(`Remove study "${META_ANALYSIS_STATE.studies[idx].studyId}" from meta-analysis?`)) {
    META_ANALYSIS_STATE.studies.splice(idx, 1);
    refreshMetaAnalysisWorkspace();
  }
}

// ═══════════════════════════════════════════════════════════════
// EXPORTS: 300 DPI PNG, VECTOR SVG, CSV & STANDALONE PDF
// ═══════════════════════════════════════════════════════════════

/**
 * Generates meaningful, standardized filenames linked to review topic, outcome, and measure.
 */
function getGraphicFilename(prefix, ext) {
  const clean = s => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const topic = clean(META_ANALYSIS_STATE.reviewTopic).slice(0, 24) || 'review';
  const outcome = clean(META_ANALYSIS_STATE.outcomeName).slice(0, 24) || 'outcome';
  const measure = (META_ANALYSIS_STATE.effectMeasure || 'effect').toLowerCase();
  return `sysrevai-${prefix}-${measure}-${topic}-${outcome}.${ext}`;
}

/**
 * Export any SVG element directly to high-resolution 300 DPI PNG via 3x super-sampling.
 */
function exportSvgElementAsPNG(svgSelector, filename, scale = 3) {
  const svgEl = document.querySelector(svgSelector);
  if (!svgEl) {
    alert('No graphical figure found to export.');
    return;
  }

  const svgXml = new XMLSerializer().serializeToString(svgEl);
  const blob = new Blob([svgXml], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const img = new Image();

  img.onload = () => {
    const baseW = svgEl.viewBox?.baseVal?.width || 980;
    const baseH = svgEl.viewBox?.baseVal?.height || 520;
    const canvas = document.createElement('canvas');
    canvas.width = baseW * scale;
    canvas.height = baseH * scale;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);

    const a = document.createElement('a');
    a.download = filename;
    a.href = canvas.toDataURL('image/png');
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };
  img.src = url;
}

/**
 * Export any SVG element directly to pure XML Vector SVG file.
 */
function exportSvgElementAsSVG(svgSelector, filename) {
  const svgEl = document.querySelector(svgSelector);
  if (!svgEl) {
    alert('No graphical figure found to export.');
    return;
  }
  const svgXml = new XMLSerializer().serializeToString(svgEl);
  const blob = new Blob([svgXml], { type: 'image/svg+xml;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * Copy SVG markup directly to system clipboard.
 */
function copySvgElementToClipboard(svgSelector) {
  const svgEl = document.querySelector(svgSelector);
  if (!svgEl) return;
  const svgXml = new XMLSerializer().serializeToString(svgEl);
  navigator.clipboard.writeText(svgXml).then(() => {
    alert('Vector SVG markup successfully copied to clipboard!');
  }).catch(() => {
    prompt('Copy the SVG markup below:', svgXml);
  });
}

/**
 * Dynamic wrappers for the currently active graphic tab
 */
function downloadCurrentGraphicPNG(scale = 3) {
  const state = META_ANALYSIS_STATE;
  const res = state.results;
  if (!res || !res.isValid || !res.pooled) {
    if (typeof confirm === 'function' && confirm('Meta-analysis figures have not been computed yet. Would you like to auto-extract parameters from your included studies and generate now?')) {
      autoExtractAndCompleteMetaAnalysis();
      if (!META_ANALYSIS_STATE.results || !META_ANALYSIS_STATE.results.pooled) {
        alert('Could not generate plot: at least 2 studies with valid numerical counts are required.');
        return;
      }
    } else {
      return;
    }
  }

  const active = META_ANALYSIS_STATE.activeGraphic || 'forest';
  const selector = `#${active}-plot-svg-container svg`;
  const filename = getGraphicFilename(`${active}-plot-300dpi`, 'png');
  exportSvgElementAsPNG(selector, filename, scale);
}

function downloadCurrentGraphicSVG() {
  const active = META_ANALYSIS_STATE.activeGraphic || 'forest';
  const selector = `#${active}-plot-svg-container svg`;
  const filename = getGraphicFilename(`${active}-plot`, 'svg');
  exportSvgElementAsSVG(selector, filename);
}

function copyCurrentGraphicSVG() {
  const active = META_ANALYSIS_STATE.activeGraphic || 'forest';
  const selector = `#${active}-plot-svg-container svg`;
  copySvgElementToClipboard(selector);
}

// Standalone backwards compatibility aliases
function downloadForestPlotPNG(scale = 3) {
  exportSvgElementAsPNG('#forest-plot-svg-container svg', getGraphicFilename('forest-plot-300dpi', 'png'), scale);
}
function downloadForestPlotSVG() {
  exportSvgElementAsSVG('#forest-plot-svg-container svg', getGraphicFilename('forest-plot', 'svg'));
}
function copyForestPlotSVGToClipboard() {
  copySvgElementToClipboard('#forest-plot-svg-container svg');
}

/**
 * Exports comprehensive CSV report including study data, sensitivity runs, and pooled parameters.
 */
function exportMetaAnalysisCSV() {
  const state = META_ANALYSIS_STATE;
  let res = state.results;
  if (!res || !res.isValid || !res.pooled) {
    if (typeof confirm === 'function' && confirm('Meta-analysis has not been computed yet. Would you like to auto-extract parameters from your included studies and export now?')) {
      autoExtractAndCompleteMetaAnalysis();
      res = state.results;
      if (!res || !res.isValid || !res.pooled) {
        alert('Cannot export CSV: meta-analysis has incomplete data or fewer than 2 valid studies.');
        return;
      }
    } else {
      return;
    }
  }

  let csv = 'Study ID,Design,Included in Pool';
  if (state.outcomeType === 'binary') {
    csv += `,Exp Events (e1),Exp Total (n1),Ctrl Events (e2),Ctrl Total (n2),${state.effectMeasure},95% CI Lower,95% CI Upper,Weight (%)\n`;
    res.studiesEvaluated.forEach(s => {
      csv += `"${s.studyId}","${s.design}","${s.includedInPool !== false ? 'Yes' : 'No'}",${s.calc.isGIV ? `"reported ${s.calc.reportedMeasure}",,,` : `${s.e1},${s.n1},${s.e2},${s.n2}`},${s.calc.effect.toFixed(4)},${s.calc.ciLow.toFixed(4)},${s.calc.ciHigh.toFixed(4)},${s.weightPct.toFixed(2)}\n`;
    });
  } else {
    csv += `,Exp Mean (m1),Exp SD (s1),Exp N (n1),Ctrl Mean (m2),Ctrl SD (s2),Ctrl N (n2),${state.effectMeasure},95% CI Lower,95% CI Upper,Weight (%)\n`;
    res.studiesEvaluated.forEach(s => {
      csv += `"${s.studyId}","${s.design}","${s.includedInPool !== false ? 'Yes' : 'No'}",${s.m1},${s.s1},${s.n1},${s.m2},${s.s2},${s.n2},${s.calc.effect.toFixed(4)},${s.calc.ciLow.toFixed(4)},${s.calc.ciHigh.toFixed(4)},${s.weightPct.toFixed(2)}\n`;
    });
  }

  csv += `\n"POOLED SYNTHESIS","${res.pooled.model === 'random' ? 'Random Effects (DL)' : 'Fixed Effect (IV)'}","All",,,,${res.pooled.pointEstimate.toFixed(4)},${res.pooled.ciLow.toFixed(4)},${res.pooled.ciHigh.toFixed(4)},100.00\n`;
  csv += `"HETEROGENEITY","I2: ${res.pooled.I2.toFixed(1)}%","Tau2: ${res.pooled.tau2.toFixed(4)}","Q: ${res.pooled.Q.toFixed(2)}","df: ${res.pooled.df}","P-value: ${res.pooled.pChi2.toFixed(4)}"\n`;
  csv += `"TEST FOR EFFECT","Z: ${res.pooled.zScore.toFixed(2)}","P-value: ${res.pooled.pValue.toFixed(4)}"\n`;

  const loo = executeLeaveOneOutAnalysis(state);
  if (loo && loo.length > 0) {
    csv += `\n"LEAVE-ONE-OUT SENSITIVITY ANALYSIS","Omitted Study","Design","Pooled Effect [95% CI]","Residual I2 (%)","Residual P-value"\n`;
    loo.forEach(r => {
      csv += `,"${r.omittedStudyId}","${r.design}","${r.pooled.pointEstimate.toFixed(4)} [${r.pooled.ciLow.toFixed(4)}, ${r.pooled.ciHigh.toFixed(4)}]","${r.pooled.I2.toFixed(1)}%","${r.pooled.pValue.toFixed(4)}"\n`;
    });
  }

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = getGraphicFilename('dataset', 'csv');
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * Generates a standalone, publication-grade Meta-Analysis PDF report via jsPDF.
 */
function exportMetaAnalysisPDF() {
  if (!window.jspdf || !window.jspdf.jsPDF) {
    alert('jsPDF library is not loaded. Please ensure internet access or try refreshing.');
    return;
  }
  const state = META_ANALYSIS_STATE;
  let res = state.results;
  if (!res || !res.isValid || !res.pooled) {
    if (typeof confirm === 'function' && confirm('Meta-analysis has not been computed yet. Would you like to auto-extract parameters from your included studies and export PDF now?')) {
      autoExtractAndCompleteMetaAnalysis();
      res = state.results;
      if (!res || !res.isValid || !res.pooled) {
        alert('Please ensure at least 2 valid studies are pooled before exporting PDF.');
        return;
      }
    } else {
      return;
    }
  }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  const active = META_ANALYSIS_STATE.activeGraphic || 'forest';
  const svgEl = document.querySelector(`#${active}-plot-svg-container svg`) || document.querySelector('#forest-plot-svg-container svg');
  if (!svgEl) return;

  const svgXml = new XMLSerializer().serializeToString(svgEl);
  const blob = new Blob([svgXml], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const img = new Image();

  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 980 * 2;
    canvas.height = (svgEl.viewBox?.baseVal?.height || 520) * 2;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(2, 2);
    ctx.drawImage(img, 0, 0);

    const imgData = canvas.toDataURL('image/png');
    
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(15, 107, 107);
    doc.text('SysRevAI — Quantitative Synthesis & Meta-Analysis Report', 14, 14);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text(`Review Topic: ${state.reviewTopic || 'Systematic Review'} | Outcome: ${state.outcomeName} | Generated: ${new Date().toLocaleDateString()}`, 14, 20);

    const imgWidth = 269;
    const imgHeight = (canvas.height / canvas.width) * imgWidth;
    doc.addImage(imgData, 'PNG', 14, 24, imgWidth, Math.min(160, imgHeight));

    doc.save(getGraphicFilename('report', 'pdf'));
    URL.revokeObjectURL(url);
  };
  img.src = url;
}

function escapeXml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Attach to window for browser global access
if (typeof window !== 'undefined') {
  window.META_ANALYSIS_STATE = META_ANALYSIS_STATE;
  window.initiateMetaAnalysis = initiateMetaAnalysis;
  window.autoExtractAndCompleteMetaAnalysis = autoExtractAndCompleteMetaAnalysis;
  window.extractRatioSuggestionFromAbstract = extractRatioSuggestionFromAbstract;
  window.suggestValuesFromAbstracts = suggestValuesFromAbstracts;
  window.confirmStudyCounts = confirmStudyCounts;
  window.confirmAllSuggestedStudies = confirmAllSuggestedStudies;
  window.extractBinarySuggestionFromAbstract = extractBinarySuggestionFromAbstract;
  window.extractContinuousSuggestionFromAbstract = extractContinuousSuggestionFromAbstract;
  window.splitSentences = splitSentences;
  window.applySuggestedStudyCounts = applySuggestedStudyCounts;
  window.syncMetaResultsToManuscript = syncMetaResultsToManuscript;
  window.resetMetaAnalysis = resetMetaAnalysis;
  window.closeMetaAnalysisWorkspace = closeMetaAnalysisWorkspace;
  window.refreshMetaAnalysisWorkspace = refreshMetaAnalysisWorkspace;
  window.renderMetaSummaryCardsHTML = renderMetaSummaryCardsHTML;
  window.switchMetaGraphicTab = switchMetaGraphicTab;
  window.renderMetaAnalysisInitialBanner = renderMetaAnalysisInitialBanner;
  window.renderMetaAnalysisActiveWorkspace = renderMetaAnalysisActiveWorkspace;
  window.renderForestPlotSVG = renderForestPlotSVG;
  window.renderFunnelPlotSVG = renderFunnelPlotSVG;
  window.renderSensitivityPlotSVG = renderSensitivityPlotSVG;
  window.updateMetaOutcomeName = updateMetaOutcomeName;
  window.updateMetaOutcomeType = updateMetaOutcomeType;
  window.updateMetaMeasure = updateMetaMeasure;
  window.updateMetaModel = updateMetaModel;
  window.updateMetaGroupLabel = updateMetaGroupLabel;
  window.updateMetaStudyField = updateMetaStudyField;
  window.toggleMetaStudyInclusion = toggleMetaStudyInclusion;
  window.openImportStudyModal = openImportStudyModal;
  window.openEditStudyModal = openEditStudyModal;
  window.openManualStudyModal = openManualStudyModal;
  window.closeImportStudyModal = closeImportStudyModal;
  window.triggerImportStudyFilePicker = triggerImportStudyFilePicker;
  window.triggerMetaCSVImport = triggerMetaCSVImport;
  window.handleMetaCSVFile = handleMetaCSVFile;
  window.handleMetaStudyFileSelected = handleMetaStudyFileSelected;
  window.confirmImportMetaStudy = confirmImportMetaStudy;
  window.addCustomMetaStudyRow = addCustomMetaStudyRow;
  window.removeMetaStudyRow = removeMetaStudyRow;
  window.downloadCurrentGraphicPNG = downloadCurrentGraphicPNG;
  window.downloadCurrentGraphicSVG = downloadCurrentGraphicSVG;
  window.copyCurrentGraphicSVG = copyCurrentGraphicSVG;
  window.downloadForestPlotPNG = downloadForestPlotPNG;
  window.downloadForestPlotSVG = downloadForestPlotSVG;
  window.copyForestPlotSVGToClipboard = copyForestPlotSVGToClipboard;
  window.exportMetaAnalysisCSV = exportMetaAnalysisCSV;
  window.exportMetaAnalysisPDF = exportMetaAnalysisPDF;
  window.syncMetaStudiesFromIncluded = syncMetaStudiesFromIncluded;
  window.executeMetaAnalysis = executeMetaAnalysis;
  window.calculateBinaryStudyEffect = calculateBinaryStudyEffect;
  window.calculateContinuousStudyEffect = calculateContinuousStudyEffect;
  window.getTCritical = getTCritical;
  window.calculateEggerTest = calculateEggerTest;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    META_ANALYSIS_STATE,
    initiateMetaAnalysis,
    autoExtractAndCompleteMetaAnalysis,
    suggestValuesFromAbstracts,
    confirmStudyCounts,
    confirmAllSuggestedStudies,
    extractBinarySuggestionFromAbstract,
    extractContinuousSuggestionFromAbstract,
    splitSentences,
    applySuggestedStudyCounts,
    syncMetaResultsToManuscript,
    resetMetaAnalysis,
    closeMetaAnalysisWorkspace,
    refreshMetaAnalysisWorkspace,
    renderMetaSummaryCardsHTML,
    switchMetaGraphicTab,
    renderMetaAnalysisInitialBanner,
    renderMetaAnalysisActiveWorkspace,
    renderForestPlotSVG,
    renderFunnelPlotSVG,
    renderSensitivityPlotSVG,
    updateMetaOutcomeName,
    updateMetaOutcomeType,
    updateMetaMeasure,
    updateMetaModel,
    updateMetaGroupLabel,
    updateMetaStudyField,
    toggleMetaStudyInclusion,
    openImportStudyModal,
    openEditStudyModal,
    openManualStudyModal,
    closeImportStudyModal,
    triggerImportStudyFilePicker,
    triggerMetaCSVImport,
    handleMetaCSVFile,
    handleMetaStudyFileSelected,
    confirmImportMetaStudy,
    addCustomMetaStudyRow,
    removeMetaStudyRow,
    downloadCurrentGraphicPNG,
    downloadCurrentGraphicSVG,
    copyCurrentGraphicSVG,
    downloadForestPlotPNG,
    downloadForestPlotSVG,
    copyForestPlotSVGToClipboard,
    exportMetaAnalysisCSV,
    exportMetaAnalysisPDF,
    syncMetaStudiesFromIncluded,
    extractRatioSuggestionFromAbstract,
    extractBinaryOrRatioSuggestion,
    hasReportedRatio,
    executeMetaAnalysis,
    calculateBinaryStudyEffect,
    calculateContinuousStudyEffect,
    getTCritical,
    metaTCdfTwoTailed,
    calculateEggerTest
  };
}
