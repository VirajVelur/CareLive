// CareLive's symptom checklist and guidance, by diagnosis.
//
// Each entry is written from the public guidance of the expert body named in `source`, and every
// one errs toward getting help. CareLive never diagnoses; it only says how urgently to get help.
// The live MedlinePlus lookup (see medlinePlus below) adds the National Library of Medicine's current
// page for each diagnosis, so families always have a source that updates as research changes.
//
// level:   'emergency' (call 911), 'call_doctor' or 'watch'
// severe:  the level to use instead when the caregiver marks it severe (default: call_doctor)

const SRC = {
  aha_heart: { name: 'American Heart Association', url: 'https://www.heart.org/en/health-topics/heart-attack/warning-signs-of-a-heart-attack' },
  cdc_stroke: { name: 'CDC', url: 'https://www.cdc.gov/stroke/signs-symptoms/index.html' },
  cdc_seizure: { name: 'CDC', url: 'https://www.cdc.gov/epilepsy/first-aid-for-seizures/index.html' },
  medline_emergency: { name: 'MedlinePlus (NIH)', url: 'https://medlineplus.gov/ency/article/001927.htm' },
  medline_choking: { name: 'MedlinePlus (NIH)', url: 'https://medlineplus.gov/ency/article/000049.htm' },
  medline_anaphylaxis: { name: 'MedlinePlus (NIH)', url: 'https://medlineplus.gov/ency/article/000844.htm' },
  medline_head: { name: 'MedlinePlus (NIH)', url: 'https://medlineplus.gov/ency/article/000028.htm' },
  medline_fever: { name: 'MedlinePlus (NIH)', url: 'https://medlineplus.gov/ency/article/003090.htm' },
  medline_dehydration: { name: 'MedlinePlus (NIH)', url: 'https://medlineplus.gov/ency/article/000982.htm' },
  medline_delirium: { name: 'MedlinePlus (NIH)', url: 'https://medlineplus.gov/ency/article/000740.htm' },
  medline_swallow: { name: 'MedlinePlus (NIH)', url: 'https://medlineplus.gov/swallowingdisorders.html' },
  cdc_falls: { name: 'CDC', url: 'https://www.cdc.gov/falls/about/index.html' },
  lifeline: { name: '988 Suicide & Crisis Lifeline', url: 'https://988lifeline.org/' },
  alz_stages: { name: "Alzheimer's Association", url: 'https://www.alz.org/alzheimers-dementia/stages' },
  nia_alz: { name: 'National Institute on Aging', url: 'https://www.nia.nih.gov/health/alzheimers-and-dementia' },
  nia_wander: { name: 'National Institute on Aging', url: 'https://www.nia.nih.gov/health/alzheimers-changes-behavior-and-communication/coping-alzheimers-behaviors-wandering-and' },
  pd: { name: "Parkinson's Foundation", url: 'https://www.parkinson.org/understanding-parkinsons' },
  nci_infection: { name: 'National Cancer Institute', url: 'https://www.cancer.gov/about-cancer/treatment/side-effects/infection' },
  nci_staging: { name: 'National Cancer Institute', url: 'https://www.cancer.gov/about-cancer/diagnosis-staging/staging' },
  aha_hf: { name: 'American Heart Association', url: 'https://www.heart.org/en/health-topics/heart-failure/warning-signs-of-heart-failure' },
  aha_hf_class: { name: 'American Heart Association', url: 'https://www.heart.org/en/health-topics/heart-failure/what-is-heart-failure/classes-of-heart-failure' },
  ada_low: { name: 'American Diabetes Association', url: 'https://diabetes.org/living-with-diabetes/hypoglycemia-low-blood-glucose' },
  ala_copd: { name: 'American Lung Association', url: 'https://www.lung.org/lung-health-diseases/lung-disease-lookup/copd' },
};

const S = (id, label, level, advice, source, extra = {}) => ({ id, label, level, advice, source: SRC[source], ...extra });

// Everyone gets these. Emergency signs come first so they are the first thing a caregiver sees.
export const GENERAL = [
  S('chest_pain', 'Chest pain, pressure or tightness', 'emergency', 'Call 911. Chest pain can be a heart attack, even when it feels like pressure or heartburn.', 'aha_heart'),
  S('breathing', "Trouble breathing or can't catch their breath", 'emergency', 'Call 911.', 'medline_emergency'),
  S('unresponsive', "Fainted, collapsed or won't wake up", 'emergency', 'Call 911. Check whether they are breathing.', 'medline_emergency'),
  S('stroke', 'Face drooping, arm weakness or slurred speech', 'emergency', 'Call 911 and note the time it started. These are the warning signs of a stroke, and every minute counts.', 'cdc_stroke'),
  S('seizure', 'Seizure (shaking or jerking they cannot stop)', 'emergency', 'Call 911. Keep them from getting hurt, turn them on their side, and time the seizure.', 'cdc_seizure'),
  S('bleeding', "Bleeding that won't stop, or vomiting or coughing up blood", 'emergency', 'Call 911. Press firmly on a wound that is bleeding.', 'medline_emergency'),
  S('choking', "Choking or can't swallow or speak", 'emergency', 'Call 911.', 'medline_choking'),
  S('allergic', 'Swelling of the face, lips, tongue or throat', 'emergency', 'Call 911. This can be a severe allergic reaction.', 'medline_anaphylaxis'),
  S('head_injury', 'Hit their head', 'emergency', 'Call 911, especially if they passed out, vomit, seem more confused or take a blood thinner.', 'medline_head'),
  S('self_harm', 'Talking about dying or hurting themselves', 'emergency', 'Call 911 if they are in danger now. You can also call or text 988, the Suicide & Crisis Lifeline.', 'lifeline'),

  S('fever', 'Fever or feels hot', 'call_doctor', 'Call the doctor today and tell them the temperature.', 'medline_fever'),
  S('fall', "Fell (didn't hit their head)", 'call_doctor', 'Call the doctor today, even if they seem fine. A fall can be a sign that something else is wrong.', 'cdc_falls'),
  S('confusion', 'New or sudden confusion', 'call_doctor', 'Call the doctor today. Sudden confusion is often caused by an infection or a medicine and can be treated.', 'medline_delirium', { severe: 'emergency' }),
  S('not_drinking', 'Not eating or drinking', 'call_doctor', 'Call the doctor today. Older adults can get dehydrated quickly.', 'medline_dehydration'),
  S('vomiting', 'Vomiting', 'call_doctor', 'Call the doctor, especially if they cannot keep fluids down.', 'medline_dehydration'),
  S('diarrhea', 'Diarrhea', 'call_doctor', 'Call the doctor if it lasts more than a day or they seem dehydrated.', 'medline_dehydration'),
  S('dizzy', 'Dizzy or lightheaded', 'call_doctor', 'Help them sit or lie down so they do not fall, and call the doctor.', 'medline_emergency'),
  S('pain', 'New pain', 'call_doctor', 'Call the doctor and say where it hurts and how bad it is.', 'medline_emergency'),
  S('swallowing', 'Coughing or choking when eating or drinking', 'call_doctor', 'Call the doctor. Trouble swallowing can lead to choking or pneumonia.', 'medline_swallow'),
  S('rash', 'New rash', 'call_doctor', 'Call the doctor, especially if it started after a new medicine.', 'medline_anaphylaxis'),
  S('med_problem', 'Missed a dose or took too much', 'call_doctor', "Call the doctor or pharmacist and ask what to do. Don't give an extra dose unless they say to.", 'medline_emergency'),

  S('sleep', 'Trouble sleeping', 'watch', 'Keep an eye on it and log it if it keeps happening.', 'nia_alz'),
  S('tired', 'More tired than usual', 'watch', 'Keep an eye on it. Call the doctor if it is sudden or comes with other changes.', 'medline_emergency'),
  S('appetite', 'Eating less than usual', 'watch', 'Keep an eye on it. Call the doctor if they stop eating or drinking.', 'medline_dehydration'),
  S('mood', 'Low mood or withdrawn', 'watch', 'Keep an eye on it and mention it to the doctor.', 'nia_alz'),
];

// Diagnoses a family can pick. `details` are the optional sub-questions for that diagnosis.
export const CONDITIONS = {
  alzheimers: {
    name: "Alzheimer's disease", icd10: 'G30.9', source: SRC.alz_stages,
    details: [
      { key: 'stage', label: 'Stage', options: ['Mild (early stage)', 'Moderate (middle stage)', 'Severe (late stage)'] },
      { key: 'onset_year', label: 'Year symptoms started', type: 'year' },
    ],
    symptoms: [
      S('wander', 'Wandered off or got lost', 'call_doctor', "If they are missing right now, call 911 and say they have dementia. Otherwise tell the doctor and the team.", 'nia_wander', { severe: 'emergency' }),
      S('hallucinate', 'Seeing or hearing things that are not there', 'call_doctor', 'Call the doctor. It can be caused by an infection or a medicine.', 'nia_alz'),
      S('aggression', 'Angry, aggressive or very agitated', 'call_doctor', 'Stay calm and keep everyone safe. Call the doctor; pain or infection can cause this.', 'nia_alz'),
      S('sundown', 'More confused in the late afternoon or evening', 'watch', 'This is common (sundowning). Log it so the doctor can see the pattern.', 'nia_alz'),
      S('repeat', 'Repeating questions or stories', 'watch', 'This is common. Log it if it is getting worse.', 'alz_stages'),
    ],
  },
  dementia: {
    name: 'Other dementia', icd10: 'F03.90', source: SRC.nia_alz,
    details: [
      { key: 'type', label: 'Type, if known', type: 'text', placeholder: 'Vascular, Lewy body, frontotemporal…' },
      { key: 'onset_year', label: 'Year symptoms started', type: 'year' },
    ],
    symptoms: [
      S('wander', 'Wandered off or got lost', 'call_doctor', "If they are missing right now, call 911 and say they have dementia. Otherwise tell the doctor and the team.", 'nia_wander', { severe: 'emergency' }),
      S('hallucinate', 'Seeing or hearing things that are not there', 'call_doctor', 'Call the doctor. It can be caused by an infection or a medicine.', 'nia_alz'),
      S('aggression', 'Angry, aggressive or very agitated', 'call_doctor', 'Stay calm and keep everyone safe. Call the doctor; pain or infection can cause this.', 'nia_alz'),
      S('sundown', 'More confused in the late afternoon or evening', 'watch', 'This is common (sundowning). Log it so the doctor can see the pattern.', 'nia_alz'),
    ],
  },
  parkinsons: {
    name: "Parkinson's disease", icd10: 'G20', source: SRC.pd,
    details: [
      { key: 'stage', label: 'Stage (Hoehn and Yahr)', options: ['Stage 1', 'Stage 2', 'Stage 3', 'Stage 4', 'Stage 5'] },
      { key: 'onset_year', label: 'Year diagnosed', type: 'year' },
    ],
    symptoms: [
      S('freezing', 'Freezing in place or shuffling, nearly fell', 'call_doctor', 'Call the doctor; falls are a big risk with Parkinson’s.', 'pd'),
      S('wearing_off', 'Symptoms come back before the next dose is due', 'watch', 'Log the times. The doctor may change the schedule; do not change it yourself.', 'pd'),
      S('pd_hallucinate', 'Seeing things that are not there', 'call_doctor', 'Call the doctor. It can be a side effect of Parkinson’s medicines.', 'pd'),
      S('tremor', 'Tremor or stiffness worse than usual', 'watch', 'Log it so the doctor can see the pattern.', 'pd'),
    ],
  },
  cancer: {
    name: 'Cancer', icd10: 'C80.1', source: SRC.nci_staging,
    details: [
      { key: 'type', label: 'Type of cancer', type: 'text', placeholder: 'Breast, lung, colon…' },
      { key: 'stage', label: 'Stage', options: ['Stage 0', 'Stage I', 'Stage II', 'Stage III', 'Stage IV', 'Not staged / not sure'] },
      { key: 'treatment', label: 'Current treatment', options: ['Chemotherapy', 'Radiation', 'Immunotherapy', 'Surgery recovery', 'Hospice or comfort care', 'None right now'] },
    ],
    symptoms: [
      S('chemo_fever', 'Fever of 100.4°F (38°C) or higher', 'call_doctor', 'Call the cancer care team right away, even at night. During treatment a fever can mean a serious infection. If they also have chills, confusion or trouble breathing, call 911.', 'nci_infection', { severe: 'emergency' }),
      S('cant_keep_fluids', "Can't keep food or fluids down", 'call_doctor', 'Call the cancer care team today.', 'nci_infection'),
      S('bruising', 'Unusual bruising or bleeding gums', 'call_doctor', 'Call the cancer care team today.', 'nci_infection'),
      S('mouth_sores', 'Mouth sores', 'watch', 'Tell the care team at the next visit, sooner if they cannot eat or drink.', 'nci_infection'),
    ],
  },
  heart_failure: {
    name: 'Heart failure', icd10: 'I50.9', source: SRC.aha_hf_class,
    details: [
      { key: 'stage', label: 'Class (NYHA)', options: ['Class I', 'Class II', 'Class III', 'Class IV'] },
    ],
    symptoms: [
      S('weight_gain', 'Gained 2–3 lb in a day or 5 lb in a week', 'call_doctor', 'Call the doctor today. Fast weight gain can mean fluid is building up.', 'aha_hf'),
      S('leg_swelling', 'Swollen feet, ankles or legs', 'call_doctor', 'Call the doctor today.', 'aha_hf'),
      S('breathless_flat', 'Short of breath lying down, or needs more pillows', 'call_doctor', 'Call the doctor today. If they are short of breath at rest, call 911.', 'aha_hf', { severe: 'emergency' }),
      S('cough', 'Cough that will not go away', 'call_doctor', 'Call the doctor.', 'aha_hf'),
    ],
  },
  diabetes: {
    name: 'Diabetes', icd10: 'E11.9', source: SRC.ada_low,
    details: [
      { key: 'type', label: 'Type', options: ['Type 1', 'Type 2', 'Other / not sure'] },
    ],
    symptoms: [
      S('low_sugar', 'Shaky, sweaty or suddenly confused (low blood sugar?)', 'call_doctor', 'Check their blood sugar if you can and follow the low blood sugar plan from their doctor. If they cannot swallow safely or will not wake up, call 911.', 'ada_low', { severe: 'emergency' }),
      S('high_sugar', 'Very thirsty and peeing a lot', 'call_doctor', 'Check their blood sugar if you can and call the doctor.', 'ada_low'),
      S('foot_sore', 'Sore or cut on the foot that is not healing', 'call_doctor', 'Call the doctor. Foot wounds can get infected quickly with diabetes.', 'ada_low'),
    ],
  },
  copd: {
    name: 'COPD', icd10: 'J44.9', source: SRC.ala_copd,
    details: [
      { key: 'stage', label: 'Stage (GOLD)', options: ['GOLD 1 (mild)', 'GOLD 2 (moderate)', 'GOLD 3 (severe)', 'GOLD 4 (very severe)'] },
      { key: 'oxygen', label: 'Uses oxygen at home', options: ['Yes', 'No'] },
    ],
    symptoms: [
      S('more_breathless', 'More short of breath than usual', 'call_doctor', 'Follow their COPD action plan and call the doctor. If they cannot speak in full sentences, call 911.', 'ala_copd', { severe: 'emergency' }),
      S('blue_lips', 'Lips or fingertips look blue or grey', 'emergency', 'Call 911.', 'ala_copd'),
      S('mucus', 'Mucus changed color or there is more of it', 'call_doctor', 'Call the doctor; it can be an infection.', 'ala_copd'),
    ],
  },
  stroke_history: {
    name: 'Past stroke', icd10: 'I69.30', source: SRC.cdc_stroke,
    details: [
      { key: 'onset_year', label: 'Year of the stroke', type: 'year' },
    ],
    symptoms: [
      S('weak_side', 'Weakness on one side is worse than usual', 'emergency', 'Call 911. New or worse weakness can be another stroke.', 'cdc_stroke'),
    ],
  },
  epilepsy: {
    name: 'Epilepsy or seizures', icd10: 'G40.909', source: SRC.cdc_seizure,
    details: [
      { key: 'type', label: 'Seizure type, if known', type: 'text', placeholder: 'Focal, tonic-clonic…' },
    ],
    // For someone with epilepsy, a short typical seizure is not always a 911 call; a long one is.
    replaces: ['seizure'],
    symptoms: [
      S('seizure_long', 'Seizure longer than 5 minutes, or one after another', 'emergency', 'Call 911. Keep them from getting hurt and turn them on their side.', 'cdc_seizure'),
      S('seizure_short', 'Their usual kind of seizure, under 5 minutes, and they recovered', 'call_doctor', 'Follow their seizure plan and tell the doctor. Call 911 if they got hurt, have trouble breathing or do not wake up.', 'cdc_seizure', { severe: 'emergency' }),
    ],
  },
};

export const OTHER_NOTICE = "If this is an emergency, call 911 now. Don't wait to log it.";

// The checklist for one patient: general signs plus those for each of their diagnoses, without duplicates.
export function checklistFor(diagnoses = []) {
  const replaced = new Set(diagnoses.flatMap(d => CONDITIONS[d.condition]?.replaces || []));
  const seen = new Set();
  const out = [];
  const add = (s, group) => { if (seen.has(s.id) || replaced.has(s.id)) return; seen.add(s.id); out.push({ ...s, group }); };
  for (const d of diagnoses) for (const s of CONDITIONS[d.condition]?.symptoms || []) if (s.level === 'emergency') add(s, CONDITIONS[d.condition].name);
  for (const s of GENERAL) if (s.level === 'emergency') add(s, 'Call 911 for these');
  for (const d of diagnoses) for (const s of CONDITIONS[d.condition]?.symptoms || []) add(s, CONDITIONS[d.condition].name);
  for (const s of GENERAL) add(s, 'Common');
  return out;
}

export function findSymptom(id, diagnoses = []) {
  return checklistFor(diagnoses).find(s => s.id === id) || null;
}

// The public catalog the apps use to build the diagnosis form.
export const catalog = () => Object.entries(CONDITIONS).map(([key, c]) => ({ key, name: c.name, details: c.details, source: c.source }));

// MedlinePlus Connect (U.S. National Library of Medicine): free, no key. Returns NLM's current page for a
// diagnosis code. Cached for a day; returns null on any failure so the app never depends on it.
const cache = new Map();
export async function medlinePlus(icd10) {
  if (!icd10 || process.env.CARELIVE_OFFLINE) return null;
  const hit = cache.get(icd10);
  if (hit && Date.now() - hit.at < 24 * 3600e3) return hit.data;
  try {
    const url = `https://connect.medlineplus.gov/service?mainSearchCriteria.v.cs=2.16.840.1.113883.6.90&mainSearchCriteria.v.c=${encodeURIComponent(icd10)}&knowledgeResponseType=application/json`;
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const e = (await r.json())?.feed?.entry?.[0];
    if (!e) return null;
    const strip = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const summary = strip(e.summary?._value);
    const data = { title: e.title?._value, url: String(e.link?.[0]?.href || '').split('?')[0], summary: summary.length > 600 ? summary.slice(0, 597).replace(/\s+\S*$/, '') + '…' : summary, from: 'MedlinePlus, U.S. National Library of Medicine' };
    cache.set(icd10, { at: Date.now(), data });
    return data;
  } catch { return null; }
}
