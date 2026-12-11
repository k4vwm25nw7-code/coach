// Sample coach_data.json generator. Shown when Supabase is not configured, you are signed out, or the data is
// unreachable; the page labels it as sample data. Never saved anywhere.
window.makeSample = function () {
  let seed = 11;
  const r = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const pick = a => a[Math.floor(r() * a.length)];
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const add = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const r5 = m => Math.max(5, Math.round(m / 5) * 5);

  // A 30-week plan to a marathon that started 8 weeks ago, so the sample always has history and a future.
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const start = add(now, -((now.getDay()) + 8 * 7)); // a Sunday, 8 weeks back
  const todayS = ymd(now);
  const NW = 30, curWeek = Math.min(NW, Math.max(1, Math.floor((now - start) / 864e5 / 7) + 1));

  const P = [['base', 'Base', 1, 10], ['build', 'Build', 11, 22], ['peak', 'Marathon-specific', 23, 28], ['taper', 'Taper', 29, 30]];
  const phases = P.map(([id, name, a, b]) => ({ id, name, week_from: a, week_to: b, start: ymd(add(start, (a - 1) * 7)), end: ymd(add(start, b * 7 - 1)) }));
  const mix = { long_run: .26, easy_run: .14, quality_run: .16, climb1: .17, climb2: .15, strength_each: .07, mobility: .05 };

  const weeks = [];
  for (let w = 1; w <= NW; w++) {
    const p = P.find(p => w >= p[2] && w <= p[3]);
    let h = 5 + Math.min(w, 26) * .14;
    const rec = w % 4 === 0 && w < 28;
    if (rec) h *= .7;
    if (w === 29) h = 5; if (w === 30) h = 3.5;
    h = Math.round(h * 2) / 2;
    const slot = {}; for (const k in mix) slot[k] = r5(h * 60 * mix[k]);
    weeks.push({ week: w, start: ymd(add(start, (w - 1) * 7)), end: ymd(add(start, w * 7 - 1)), phase: p[0], recovery_week: rec, target_hours: h, slot_minutes: slot });
  }

  const STRENGTH_BLOCK = [
    { kind: 'strength', label: 'Strength', text: 'Push-ups', sets: 3, reps_each: '10' },
    { kind: 'strength', label: 'Strength', text: 'Reverse wrist curls (band)', sets: 2, reps_each: '15' },
    { kind: 'strength', label: 'Strength', text: 'Hanging knee raises', sets: 3, reps_each: '8' }
  ];
  const T = [
    [0, '18:30', 'climb', .17, 'Bouldering', 'Warm-up on easy problems, then 45 min of limit bouldering, 3 min rest between tries. Finish with the strength block.',
      { goal: 'Power on limit problems', targets: { rpe: '8' }, steps: [{ kind: 'warmup', min: 15, text: 'Easy problems, 4 grades below max', grade: 'V0–V2' }, { kind: 'project', min: 45, text: 'Limit problems, full rest between tries', grade: 'V4–V5', rest: '3 min' }, ...STRENGTH_BLOCK] }],
    [1, '07:00', 'run', .14, 'Easy run Z2', 'Conversational pace, HR under the Z2 cap the whole run. Finish with 4×20s relaxed strides.', null],
    [2, '19:00', 'strength', .07, 'Strength: legs and core', 'Goblet squat 3×10, Romanian deadlift 3×8, split squat 2×10/side, plank 3×45s.', null],
    [3, '07:00', 'run', .16, 'Tempo run', 'Warm-up 15 min easy. 3×10 min @ tempo (just below LTHR), 3 min jog between. Cool-down 10 min.', null],
    [4, '18:00', 'climb', .15, 'Rope climbing', 'Volume on routes 2 grades below max: 8–10 routes, then 2 tries on a project.', null],
    [5, '08:00', 'run', .26, 'Long run Z2', 'Easy long run. Keep HR under the Z2 cap; walk the hills if needed.', null],
    [6, '17:00', 'mobility', .05, 'Mobility', 'Hips, ankles, shoulders. 20 min.', null]
  ];
  const BG = ['V2', 'V3', 'V3', 'V4', 'V4', 'V5', 'V5', 'V6'], RG = ['6a', '6a+', '6b', '6b+', '6c', '6c+', '7a'];
  const climbsFor = (w, rope) => {
    const out = [], n = rope ? 8 + Math.floor(r() * 3) : 10 + Math.floor(r() * 5), lvl = Math.min(w / 12, 1);
    for (let i = 0; i < n; i++) {
      const hard = i > n * .6, gi = Math.min((rope ? RG : BG).length - 1, Math.floor((hard ? 3 : 1) + lvl * 2 + r() * 2));
      const g = (rope ? RG : BG)[gi], sent = r() < (hard ? .45 : .9);
      out.push({ grade: g, type: rope ? 'rope' : 'boulder', result: sent ? (r() < .25 ? 'flash' : 'send') : 'attempt', sec: rope ? 240 + Math.round(r() * 240) : 40 + Math.round(r() * 80), avg_hr: Math.round(125 + r() * 25), max_hr: Math.round(150 + r() * 25), attempts: sent ? 1 + Math.floor(r() * 3) : 2 + Math.floor(r() * 3) });
    }
    return out;
  };
  const sessions = [];
  for (let w = 1; w <= Math.min(NW, curWeek + 1); w++) {
    const wk = weeks[w - 1];
    for (const [d, st, sport, frac, title, desc, workout] of T) {
      const date = ymd(add(start, (w - 1) * 7 + d));
      const pm = r5(wk.target_hours * 60 * frac);
      let t = title;
      if (wk.recovery_week && /Tempo/.test(t)) t = 'Easy run Z2';
      const [hh, mm] = st.split(':').map(Number), endM = hh * 60 + mm + pm;
      const end = `${String(Math.floor(endM / 60) % 24).padStart(2, '0')}:${String(endM % 60).padStart(2, '0')}`;
      const s = { date, start: st, end, sport, title: t, description: desc, planned_min: pm, status: 'planned', actual: null };
      if (workout) s.workout = workout;
      if (date < todayS) {
        const x = r();
        if (x < .07) s.status = 'skipped';
        else {
          s.status = 'done';
          const min = Math.round(pm * (.9 + r() * .18));
          const pace = /Tempo/.test(t) ? 5.0 : 6.0 - w * .01;
          const km = sport === 'run' ? +(min / pace).toFixed(1) : null;
          s.actual = { min, km, avg_hr: sport === 'mobility' ? null : Math.round((sport === 'run' ? 138 : 120) + r() * 22), load: Math.round(min * (sport === 'run' ? 1.2 : sport === 'climb' ? .8 : .6) * (.8 + r() * .5)) };
          if (sport === 'climb') s.actual.climbs = climbsFor(w, /Rope/.test(t));
        }
      }
      sessions.push(s);
    }
  }

  const daily = [];
  let hrvHist = [];
  let i = 0;
  for (let d = new Date(start); d <= now; d = add(d, 1), i++) {
    const hrv = r() < .05 ? null : Math.round(58 + i * .12 + (r() - .5) * 14);
    if (hrv != null) hrvHist.push(hrv); hrvHist = hrvHist.slice(-7);
    const sleepMissing = r() < .04;
    const sh = sleepMissing ? null : +(6.3 + r() * 1.9).toFixed(1);
    const bedM = 22 * 60 + Math.round(r() * 70) - 20;
    const isToday = ymd(d) === todayS;
    const rd = isToday ? 78 : Math.round(42 + r() * 48);
    const flag = rd >= 65 ? 'green' : rd >= 45 ? 'yellow' : 'red';
    daily.push({
      date: ymd(d),
      sleep_score: sh == null ? null : Math.round(55 + (sh - 6) * 15 + r() * 8),
      sleep_hours: sh,
      bedtime: sh == null ? null : `${String(Math.floor(bedM / 60) % 24).padStart(2, '0')}:${String(bedM % 60).padStart(2, '0')}`,
      wake_time: sh == null ? null : `05:${String(10 + Math.round(r() * 40)).padStart(2, '0')}`,
      rhr_bpm: r() < .03 ? null : Math.round(51 - i * .06 + (r() - .5) * 4),
      hrv_overnight_ms: hrv,
      hrv_7d_ms: hrvHist.length ? Math.round(hrvHist.reduce((a, b) => a + b, 0) / hrvHist.length) : null,
      hrv_status: hrv == null ? null : pick(['BALANCED', 'BALANCED', 'BALANCED', 'UNBALANCED']),
      training_readiness: rd,
      body_battery_charged: Math.round(45 + r() * 45),
      acute_load: Math.round(260 + i * 4 + (r() - .5) * 60),
      training_status: pick(['PRODUCTIVE', 'MAINTAINING', 'PRODUCTIVE', 'RECOVERY']),
      readiness_flag: flag,
      note: isToday ? 'HRV back above your 7-day average and RHR at baseline. Green light: run today as planned, keep the Z2 cap honest.' : (r() < .15 ? pick(['Short sleep, keep today easy.', 'Forearms tired after bouldering, keep the climbing easy today.', 'Good recovery, session as planned.']) : null)
    });
  }
  const last7 = daily.slice(-7).map(x => x.sleep_hours).filter(x => x != null);

  daily.slice(-5).forEach((x, k) => { x.nutrition = { kcal_in: 2500 + k * 60, kcal_out: 2600 + k * 40, kcal_active: 600, kcal_bmr: 1950, balance_kcal: -100 + k * 20, status: 'balanced', protein_g: 130 + k * 5, carbs_g: 300, fat_g: 80, targets: { balance_kcal: 0, protein_g: 140, carbs_g: 320, fat_g: 80 }, estimated: true, note: 'Close to balance. Add a protein snack after climbing.' }; });
  return {
    updated: new Date().toISOString(),
    plan: { name: 'Coach', start_date: weeks[0].start, horizon_end: weeks[NW - 1].end, race: { name: 'Marathon', date: weeks[NW - 1].end, distance_km: 42.195, goal_min: 225 } },
    current: { week: curWeek, week_start: weeks[curWeek - 1].start, phase: weeks[curWeek - 1].phase, recovery_week: weeks[curWeek - 1].recovery_week },
    phases, weeks, sessions, daily,
    zones: {
      run: { lthr_bpm: 172, hr_max_bpm: 192, easy_cap_bpm: 150, hr_zones_bpm: { z1: [100, 125], z2: [126, 150], z3: [151, 163], z4: [164, 176], z5: [177, 192] }, pace_zones: { z2: '5:40-6:20 /km', z4: '4:45-5:00 /km' } }
    },
    tests: [
      { test: 'LTHR', week: 2, done: ymd(add(start, 10)), result: '172 bpm (30-min run, last 20 min)' },
      { test: '10K', week: 10, done: null, result: null },
      { test: 'LTHR', week: 12, done: null, result: null }
    ],
    baselines: { rhr_28d: 49, hrv_baseline: 62, sleep_hours_7d: last7.length ? +(last7.reduce((a, b) => a + b, 0) / last7.length).toFixed(1) : null },
    coach_log: [
      { date: weeks[0].start, change: 'Plan created: 30 weeks to the marathon, two climbing sessions a week with strength after the first.' },
      { date: weeks[2].start, change: 'LTHR test done: run zones set from 172 bpm.' }
    ]
  };
};
