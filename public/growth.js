// WHO weight-for-age, 0 to 24 months, for comparing a baby's weighings with the WHO Child Growth Standards.
// No screen code here. The table is the WHO's own (the weianthro table in the WHO anthro R package),
// thinned to every week up to 13 weeks and every month after that: [age in days, L, M, S].
// M is the median weight in kg; L and S give the spread (the LMS method). Ages between rows are interpolated.

const WEIGHT = {
  female: [
    [0, 0.3809, 3.2322, 0.14171],
    [7, 0.2671, 3.3388, 0.146],
    [14, 0.2304, 3.5693, 0.14339],
    [21, 0.2024, 3.8352, 0.1406],
    [28, 0.1789, 4.0987, 0.13805],
    [35, 0.1582, 4.3476, 0.13583],
    [42, 0.1395, 4.5793, 0.13392],
    [49, 0.1224, 4.795, 0.13228],
    [56, 0.1065, 4.9959, 0.13087],
    [63, 0.0918, 5.1842, 0.12966],
    [70, 0.0779, 5.3618, 0.12861],
    [77, 0.0648, 5.5295, 0.1277],
    [84, 0.0525, 5.6883, 0.12691],
    [91, 0.0407, 5.8393, 0.12622],
    [122, -0.0053, 6.428, 0.12401],
    [152, -0.0428, 6.8959, 0.12274],
    [183, -0.0759, 7.3016, 0.12204],
    [213, -0.1039, 7.6416, 0.12178],
    [244, -0.1292, 7.9534, 0.12181],
    [274, -0.1507, 8.2259, 0.12199],
    [304, -0.1698, 8.4769, 0.12222],
    [335, -0.1873, 8.7207, 0.12247],
    [365, -0.2022, 8.9462, 0.12267],
    [396, -0.216, 9.1722, 0.12283],
    [426, -0.2277, 9.3861, 0.12294],
    [457, -0.2385, 9.6038, 0.12299],
    [487, -0.2478, 9.8124, 0.12303],
    [517, -0.2561, 10.0196, 0.12305],
    [548, -0.2637, 10.2324, 0.12309],
    [578, -0.2702, 10.4372, 0.12315],
    [609, -0.2763, 10.6481, 0.12324],
    [639, -0.2814, 10.8521, 0.12335],
    [670, -0.2862, 11.0633, 0.12351],
    [700, -0.2903, 11.2684, 0.12369],
    [730, -0.294, 11.4741, 0.12389],
  ],
  male: [
    [0, 0.3487, 3.3464, 0.14602],
    [7, 0.2776, 3.4879, 0.14483],
    [14, 0.2581, 3.7529, 0.14142],
    [21, 0.2442, 4.0603, 0.13807],
    [28, 0.2331, 4.3671, 0.13497],
    [35, 0.2237, 4.659, 0.13215],
    [42, 0.2155, 4.9303, 0.1296],
    [49, 0.2081, 5.1817, 0.12729],
    [56, 0.2014, 5.4149, 0.1252],
    [63, 0.1952, 5.6319, 0.1233],
    [70, 0.1894, 5.8346, 0.12157],
    [77, 0.184, 6.0242, 0.12001],
    [84, 0.1789, 6.2019, 0.1186],
    [91, 0.174, 6.369, 0.11732],
    [122, 0.1551, 7.0069, 0.11313],
    [152, 0.1396, 7.5077, 0.11081],
    [183, 0.1256, 7.9389, 0.10957],
    [213, 0.1134, 8.2963, 0.10902],
    [244, 0.1019, 8.62, 0.10882],
    [274, 0.0917, 8.9019, 0.10881],
    [304, 0.0821, 9.1618, 0.1089],
    [335, 0.0729, 9.4136, 0.10906],
    [365, 0.0645, 9.646, 0.10925],
    [396, 0.0563, 9.8772, 0.10949],
    [426, 0.0487, 10.0944, 0.10976],
    [457, 0.0412, 10.3139, 0.11008],
    [487, 0.0343, 10.5228, 0.11041],
    [517, 0.0276, 10.7289, 0.11078],
    [548, 0.021, 10.9393, 0.1112],
    [578, 0.0149, 11.1409, 0.11163],
    [609, 0.0087, 11.3478, 0.11212],
    [639, 0.0029, 11.5474, 0.11261],
    [670, -0.0029, 11.7528, 0.11315],
    [700, -0.0083, 11.951, 0.11369],
    [730, -0.0136, 12.1482, 0.11425],
  ],
};

export const SEXES = { female: 'Girl', male: 'Boy' };
export const MAX_DAYS = 730;
// The centile lines drawn on the chart, and their z-scores.
export const CENTILES = [[3, -1.881], [15, -1.036], [50, 0], [85, 1.036], [97, 1.881]];

// L, M and S at an age in days, or null outside 0 to 24 months or without a sex.
export function lms(sex, days) {
  const rows = WEIGHT[sex];
  if (!rows || days < 0 || days > MAX_DAYS) return null;
  const i = rows.findIndex((r) => r[0] >= days);
  if (rows[i][0] === days) return rows[i].slice(1);
  const [a, b] = [rows[i - 1], rows[i]], f = (days - a[0]) / (b[0] - a[0]);
  return [1, 2, 3].map((k) => a[k] + f * (b[k] - a[k]));
}

// The weight in kg at a z-score.
export function weightAt(sex, days, z) {
  const p = lms(sex, days);
  if (!p) return null;
  const [L, M, S] = p;
  return M * (1 + L * S * z) ** (1 / L);
}

// The z-score of a weight. Beyond 3 SD the WHO measures in steps of the distance between 2 and 3 SD,
// so that very light or heavy babies do not get extreme scores (WHO 2006, chapter 7).
export function zScore(sex, days, kg) {
  const p = lms(sex, days);
  if (!p) return null;
  const [L, M, S] = p;
  const z = ((kg / M) ** L - 1) / (L * S);
  if (z > 3) { const sd3 = weightAt(sex, days, 3); return 3 + (kg - sd3) / (sd3 - weightAt(sex, days, 2)); }
  if (z < -3) { const sd3 = weightAt(sex, days, -3); return -3 + (kg - sd3) / (weightAt(sex, days, -2) - sd3); }
  return z;
}

// The share of babies lighter than this, from 0 to 100 (the normal distribution, Abramowitz and Stegun 26.2.17).
export function centile(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = 0.3989423 * Math.exp(-z * z / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return 100 * (z > 0 ? 1 - tail : tail);
}

// '42nd centile', or 'below the 1st' and 'above the 99th' at the ends.
export function centileText(z) {
  const c = centile(z);
  if (c < 1) return 'below the 1st centile';
  if (c > 99) return 'above the 99th centile';
  const n = Math.round(c), end = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${end} centile`;
}

// INTERGROWTH-21st Postnatal Growth Standards for Preterm Infants (Villar and others, Lancet Global Health 2015), for
// babies born before 37 weeks, from 27 to 64 weeks of postmenstrual age: weeks of pregnancy at birth plus weeks since
// birth. The study's own equations for the mean and SD of log weight (kg) at x weeks, as in the gigs R package; they
// match the published table to within 0.005 kg. At 64 weeks the curves meet the WHO's, which take over from there.
export const PRETERM_FROM_DAYS = 27 * 7, PRETERM_TO_DAYS = 64 * 7;
// The centile lines INTERGROWTH-21st draws, and their z-scores.
export const PRETERM_CENTILES = [[3, -1.881], [10, -1.2816], [50, 0], [90, 1.2816], [97, 1.881]];

function pretermMuSigma(sex, pmaDays) {
  if (!WEIGHT[sex] || pmaDays < PRETERM_FROM_DAYS || pmaDays > PRETERM_TO_DAYS) return null;
  const x = pmaDays / 7;
  const mu = 2.591277 - 0.01155 * x ** 0.5 - 2201.705 * x ** -2 + (sex === 'male' ? 0.0911639 : 0);
  const sigma = 0.1470258 + 505.92394 / x ** 2 - 140.0576 / x ** 2 * Math.log(x);
  return [mu, sigma];
}

// The weight in kg at a z-score, at a postmenstrual age in days; null outside 27 to 64 weeks or without a sex.
export function pretermWeightAt(sex, pmaDays, z) {
  const p = pretermMuSigma(sex, pmaDays);
  return p ? Math.exp(p[0] + z * p[1]) : null;
}

// The z-score of a weight in kg at a postmenstrual age in days.
export function pretermZ(sex, pmaDays, kg) {
  const p = pretermMuSigma(sex, pmaDays);
  return p ? (Math.log(kg) - p[0]) / p[1] : null;
}
