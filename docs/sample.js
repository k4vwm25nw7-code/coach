// Sample coach_data.json generator. Shown when Supabase is not configured, you are signed out, or the data is
// unreachable; the page labels it as sample data. Never saved anywhere. All values are made up.
window.makeSample = function () {
  let seed = 11;
  const r = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const pick = a => a[Math.floor(r() * a.length)];
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const add = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const r5 = m => Math.max(5, Math.round(m / 5) * 5);

  // A 12-week plan that started 3 weeks ago: maintenance, then a mass gain from 23 days after today, then a deload week.
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const start = add(now, -(now.getDay() + 3 * 7)); // a Sunday, 3 weeks back
  const todayS = ymd(now), bulkFrom = ymd(add(now, 23));
  const NW = 12, curWeek = Math.floor((now - start) / 864e5 / 7) + 1;
  const weekOf = s => Math.floor((new Date(s + 'T00:00') - start) / 864e5 / 7) + 1;
  const bulkW = weekOf(bulkFrom);

  const phases = [
    { id: 'maintenance', name: 'Maintenance', week_from: 1, week_to: bulkW - 1, start: ymd(start), end: ymd(add(start, (bulkW - 1) * 7 - 1)) },
    { id: 'bulk', name: 'Mass gain', week_from: bulkW, week_to: NW - 1, start: ymd(add(start, (bulkW - 1) * 7)), end: ymd(add(start, (NW - 1) * 7 - 1)) },
    { id: 'deload', name: 'Deload', week_from: NW, week_to: NW, start: ymd(add(start, (NW - 1) * 7)), end: ymd(add(start, NW * 7 - 1)) }
  ];
  const SLOTS = { climb_a: 90, climb_b: 90, climb_c: 75, easy_run: 40, zone2_run: 60, mobility: 20 };
  const weeks = [];
  for (let w = 1; w <= NW; w++) {
    const deload = w === NW, slot = {};
    for (const k in SLOTS) slot[k] = deload ? r5(SLOTS[k] * .6) : SLOTS[k];
    weeks.push({ week: w, start: ymd(add(start, (w - 1) * 7)), end: ymd(add(start, w * 7 - 1)), phase: phases.find(p => w >= p.week_from && w <= p.week_to).id, recovery_week: deload, target_hours: null, slot_minutes: slot });
  }

  const T = [
    [0, '18:30', 'climb', 'climb_a', 'Climb A: limit bouldering', 'Warm-up on easy problems, then 45 min on limit problems with full rest.',
      { goal: 'Power on limit problems', targets: { rpe: '8' }, steps: [{ kind: 'warmup', min: 20, text: 'Easy problems, 4 grades below max', grade: 'V0–V3' }, { kind: 'project', min: 50, text: 'Limit problems, full rest between tries', grade: 'V6–V7', rest: '3 min' }, { kind: 'cooldown', min: 10, text: 'Easy traverse, forearm stretch' }] }],
    [1, '07:00', 'run', 'zone2_run', 'Zone 2 run', 'Steady easy run. HR 145–150 at most, walk the hills if needed.',
      { goal: 'Aerobic base', targets: { hr_bpm: [145, 150] }, steps: [{ kind: 'work', min: 60, zone: 'Z2', hr_bpm: 150, text: 'Easy, conversational' }] }],
    [2, '18:30', 'climb', 'climb_b', 'Climb B: board', 'Board session: 6 problems at V5–V6, 3 tries each.', null],
    [3, '07:00', 'run', 'easy_run', 'Easy run', 'Short easy run, HR under 150.', null],
    [4, '18:00', 'climb', 'climb_c', 'Climb C: volume', 'Volume on problems 2 grades below max: 20–25 problems.', null],
    [5, '17:00', 'mobility', null, 'Mobility', 'Hips, shoulders and wrists. 20 min.', null]
  ];
  const BG = ['V2', 'V3', 'V4', 'V4', 'V5', 'V5', 'V6', 'V6', 'V7'];
  const climbsFor = (w, n) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const hard = i > n * .6, g = BG[Math.min(BG.length - 1, Math.floor((hard ? 4 : 1) + w * .4 + r() * 3))];
      const sent = g === 'V7' ? false : r() < (hard ? .45 : .9);
      out.push({ grade: g, type: 'boulder', result: sent ? (r() < .25 ? 'flash' : 'send') : 'attempt', sec: 40 + Math.round(r() * 80), avg_hr: Math.round(125 + r() * 25), max_hr: Math.round(150 + r() * 25), attempts: sent ? 1 + Math.floor(r() * 3) : 2 + Math.floor(r() * 3) });
    }
    return out;
  };
  const sessions = [];
  for (let w = 1; w <= Math.min(NW, curWeek + 1); w++) {
    const wk = weeks[w - 1];
    for (const [d, st, sport, slot, title, desc, workout] of T) {
      const date = ymd(add(start, (w - 1) * 7 + d));
      const pm = slot ? wk.slot_minutes[slot] : wk.slot_minutes.mobility;
      const [hh, mm] = st.split(':').map(Number), endM = hh * 60 + mm + pm;
      const end = `${String(Math.floor(endM / 60) % 24).padStart(2, '0')}:${String(endM % 60).padStart(2, '0')}`;
      const s = { date, start: st, end, sport, title, description: desc, planned_min: pm, status: 'planned', actual: null };
      if (slot) s.slot = slot;
      if (workout) s.workout = workout;
      if (date < todayS) {
        if (r() < .07) s.status = 'skipped';
        else {
          s.status = 'done';
          const min = Math.round(pm * (.9 + r() * .18));
          if (sport === 'run') { const hr = Math.round(141 + r() * 12); s.actual = { min, avg_hr: hr, load: Math.round(min * 1.1), ...(r() < .6 ? { z2_min: hr <= 150 ? min - Math.round(r() * 6) : Math.round(min * .4) } : {}) }; }
          else if (sport === 'climb') s.actual = { min, avg_hr: Math.round(118 + r() * 15), max_hr: Math.round(160 + r() * 15), load: Math.round(min * .8), rpe: 6 + Math.floor(r() * 4), climbs: climbsFor(w, 10 + Math.floor(r() * 5)) };
          else s.actual = { min, avg_hr: null };
        }
      }
      sessions.push(s);
    }
  }

  // 60 days of Garmin data and morning weight. Weight has two gaps; today has no sleep.
  const daily = [];
  let hrvHist = [];
  for (let i = 59; i >= 0; i--) {
    const d = add(now, -i), isToday = i === 0, k = 59 - i;
    const hrv = r() < .05 ? null : Math.round(58 + k * .1 + (r() - .5) * 14);
    if (hrv != null) hrvHist.push(hrv); hrvHist = hrvHist.slice(-7);
    const sh = isToday ? null : +(6.4 + r() * 1.8).toFixed(1);
    const rd = isToday ? 74 : Math.round(42 + r() * 48);
    const noWeigh = (i >= 37 && i <= 38) || (i >= 12 && i <= 14);
    daily.push({
      date: ymd(d),
      weight_kg: noWeigh ? null : +(71.6 + k * .008 + (r() - .5) * .7).toFixed(1),
      sleep_score: sh == null ? null : Math.round(55 + (sh - 6) * 15 + r() * 8),
      sleep_hours: sh,
      rhr_bpm: r() < .03 ? null : Math.round(52 - k * .03 + (r() - .5) * 4),
      hrv_overnight_ms: hrv,
      hrv_7d_ms: hrvHist.length ? Math.round(hrvHist.reduce((a, b) => a + b, 0) / hrvHist.length) : null,
      training_readiness: rd,
      body_battery_charged: Math.round(45 + r() * 45),
      acute_load: Math.round(240 + k * 2 + (r() - .5) * 60),
      training_status: pick(['PRODUCTIVE', 'MAINTAINING', 'PRODUCTIVE', 'RECOVERY']),
      readiness_flag: rd >= 65 ? 'green' : rd >= 45 ? 'yellow' : 'red',
      note: isToday ? 'HRV and resting HR at baseline. Sleep did not sync, so judge by feel: climb as planned, stop early if tired.' : (r() < .12 ? pick(['Short sleep, keep today easy.', 'Forearms tired after the board, keep the climbing easy today.', 'Good recovery, session as planned.']) : null)
    });
  }
  const last7 = daily.slice(-7).map(x => x.sleep_hours).filter(x => x != null);

  // Food: the last 6 days in full, and today so far. Some meals were logged from a photo.
  const MEALS = [['Breakfast', '08:00', 'Oats, yogurt, banana, honey', 620, 32], ['Lunch', '13:00', 'Chicken, rice, salad, tahini', 850, 52], ['Snack', '16:30', 'Protein shake, dates', 380, 30], ['Dinner', '20:00', 'Salmon, potatoes, vegetables', 820, 45]];
  daily.slice(-7).forEach((x, k) => {
    const today = k === 6, ms = MEALS.slice(0, today ? 2 : 4).map(([name, time, items, kcal, p], j) => ({ name, time, items, kcal: kcal + Math.round((r() - .5) * 120), protein_g: p + Math.round((r() - .5) * 8), ...(j % 2 ? { source: 'photo' } : {}) }));
    const kin = ms.reduce((a, m) => a + m.kcal, 0) + (today ? 0 : Math.round(r() * 250)), pro = ms.reduce((a, m) => a + m.protein_g, 0);
    x.nutrition = { kcal_in: kin, kcal_out: today ? null : 2650 + Math.round(r() * 300), protein_g: pro, carbs_g: Math.round(kin * .5 / 4), fat_g: Math.round(kin * .27 / 9), targets: { kcal_in: 2700, protein_g: 150 }, meals: ms, estimated: true,
      note: today ? 'Two meals so far. Aim for 50 g more protein tonight.' : null };
  });

  const hb = [[10, 4, 0], [7, 5, 0], [4, 5, 0], [1, 6, 3]].map(([ago, kg, pain]) => ({ date: ymd(add(now, -ago)), added_kg: kg, hang_sec: 7, reps: 6, sets: 3, finger_pain: pain, ...(pain ? { note: 'Left ring finger sore on the last set' } : {}) }));
  const pull = [14, 13, 15], dips = [18, 20];
  return {
    updated: new Date().toISOString(),
    plan: {
      name: 'Coach', start_date: weeks[0].start, horizon_end: weeks[NW - 1].end, race: null,
      goals: [
        { goal: 'Gain 4 kg, mostly muscle', priority: 1, height_cm: 180, weight_kg: 76 },
        { goal: 'Send V7', priority: 2 },
        { goal: 'Easy runs with HR 145–150 at most', priority: 3 }
      ],
      nutrition: { note: 'Hold weight until the mass gain starts, then a small surplus with protein at every meal.', bulk_from: bulkFrom, kcal_target: 2700, protein_target_g: 150, bulk_rate_kg_per_month: [1, 1.5] }
    },
    current: { week: curWeek, week_start: weeks[curWeek - 1].start, phase: weeks[curWeek - 1].phase, recovery_week: weeks[curWeek - 1].recovery_week },
    phases, weeks, sessions, daily,
    zones: {
      run: { hr_max_bpm: 190, easy_hr_range_bpm: [145, 150], hr_zones_bpm: { z1: [100, 120], z2: [121, 150], z3: [151, 163], z4: [164, 176], z5: [177, 190] } }
    },
    tests: [
      { test: 'Max hang 20 mm', week: 1, date: ymd(add(start, 3)), value: 10, unit: 'kg added', sport: 'climb' },
      { test: 'Max hang 20 mm', week: 3, date: ymd(add(start, 17)), value: 12, unit: 'kg added', sport: 'climb' }
    ],
    hangboard: { edge: '20 mm', board: 'Beastmaker 1000', protocol: '7 s on, 3 s off, 6 reps, 3 sets', starts: ymd(add(now, -10)), rule: 'Any finger pain above 0: stop hangboarding and tell the coach.', sessions: hb },
    climbing: {
      goal_grade: 'V7',
      projects: [
        { name: 'Blue roof', grade: 'V6', status: 'sent', sessions: 5, sent_date: ymd(add(now, -9)) },
        { name: 'Pink crimps', grade: 'V7', status: 'project', sessions: 3, note: 'Crux is the left crimp' },
        { name: 'Yellow slab', grade: 'V6', status: 'project', sessions: 1 }
      ]
    },
    calisthenics: {
      paused_until: ymd(add(now, 9)), reentry_until: ymd(add(now, 23)),
      exercises: [
        { name: 'Pull-ups', unit: 'reps', log: pull.map((v, k) => ({ date: ymd(add(now, -40 + k * 7)), value: v })) },
        { name: 'Dips', unit: 'reps', log: dips.map((v, k) => ({ date: ymd(add(now, -40 + k * 7)), value: v })) }
      ]
    },
    baselines: { rhr_28d: 50, hrv_baseline: 62, sleep_hours_7d: last7.length ? +(last7.reduce((a, b) => a + b, 0) / last7.length).toFixed(1) : null },
    coach_log: [
      { date: weeks[0].start, change: 'Plan created: maintenance first, then a slow mass gain, three climbing sessions and two easy runs a week.' },
      { date: weeks[1].start, change: 'Calisthenics paused for a sore elbow; gradual return planned.' }
    ]
  };
};
