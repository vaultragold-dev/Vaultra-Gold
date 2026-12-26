async function openShopAdmin(jid) {
  try {
    const r = await api(`/master/jewellers/${jid}/impersonate-token`, { method: 'POST' });
    window.open(r.admin_url, 'shop-' + jid);  // one tab per shop: a second click returns to that shop's tab
    toast(`Opening ${r.business_name} Admin Panel...`);
  } catch (e) {
    toast(e.message, true);
  }
}

/* Master console: App Studio — white-label app per jeweller */
S.studio = null; S.studioSel = ''; S.draft = null; S.buildState = {}; S.buildLocal = {}; S.buildShowAssembly = {}; S.buildMaxPct = {}; S.buildTimer = null; S.buildClockTimer = null; S.buildTypeTimer = null; S.studioSubmit = false;
const loadStudio = () => safe(async () => {
  S.studio = await api('/master/app-studio');
  ensureStudioFonts();
  if (!S.studio.apps.some((a) => a.id === S.studioSel)) S.studioSel = S.studio.apps[0]?.id || '';
  pickDraft();
  if (S.studioSel) { checkBuildStatus(S.studioSel); loadSigning(S.studioSel); loadWebApp(S.studioSel); }
}, 'studio');

function pickDraft() {
  const a = (S.studio?.apps || []).find((x) => x.id === S.studioSel);
  const p = a ? (S.studio?.presets?.[a.theme_preset || 'royal_gold'] || {}) : {};
  const legacyPair = !!a && String(a.primary_color || '').toUpperCase() === '#D4AF37' && String(a.secondary_color || '').toUpperCase() === '#1A1A2E';
  S.draft = a ? {
    app_name: a.app_name || `${a.business_name.split(' ')[0]} Gold`,
    bundle_id: a.bundle_id || a.suggested_bundle_id,
    theme_preset: a.theme_preset || 'royal_gold',
    // gold + navy is what every shop used to be created with (never a choice): show the preset's own colours instead
    primary_color: (legacyPair ? '' : a.primary_color) || p.primaryColor || '#D4AF37',
    secondary_color: (legacyPair ? '' : a.secondary_color) || p.secondaryColor || '#C5A028',
    accent_color: a.accent_color || p.accentColor || '#111827',
    background_color: a.background_color || p.backgroundColor || '#FDF8E8',
    text_color: a.text_color || '#FFFFFF',
    app_font: a.app_font || 'classic',
    font_scale: a.font_scale || 1,
    button_color: a.button_color || '',
    store_lat: a.store_lat ?? null,
    store_lng: a.store_lng ?? null,
    store_hours: a.store_hours || '',
    logo_url: a.logo_url,
    splash_url: a.splash_url,
    app_version: a.app_version,
    store_creds_key: a.store_creds_key || '',
    support_email: a.support_email || a.email,
    domain: a.domain || '',
    admin_domain: a.admin_domain || '',
    play_store_url: a.play_store_url || '',
    app_store_url: a.app_store_url || '',
    store_short: a.store_short || a.config.store.shortDescription,
    store_long: a.store_long || a.config.store.longDescription,
    store_keywords: a.store_keywords || a.config.store.keywords
  } : null;
}

function studioSelect(id) {
  if (S.buildTimer) { clearTimeout(S.buildTimer); S.buildTimer = null; }
  if (S.buildTypeTimer) { clearInterval(S.buildTypeTimer); S.buildTypeTimer = null; }
  S.studioSel = id;
  pickDraft();
  render();
  checkBuildStatus(id);
  loadSigning(id);
  loadWebApp(id);
}
function dset(k, v, rerender) {
  S.draft[k] = v;
  if (rerender) render();
  else {
    const pv = $('#studio-preview');
    if (pv && !isBuildPhoneActive(S.studioSel)) pv.innerHTML = phone();
  }
}

/* ── Step 2 live colour / font editing: only the phone preview repaints, so typing and dragging never lose focus ── */
function refreshStudioPreview() {
  const pv = $('#studio-preview');
  if (pv && !isBuildPhoneActive(S.studioSel)) pv.innerHTML = phone();
}
function studioColorNote(key) {
  const d = S.draft || {};
  if (key === 'text_color') {
    const t = (d.text_color || '').toUpperCase();
    return _HEX6.test(t) && studioInk(d) !== t
      ? '<span style="color:#B42318">⚠ Too dark for the app background — customers would see white text. Pick a light shade.</span>'
      : '<span style="color:#15803D">✓ Readable on the app background</span>';
  }
  if (key === 'background_color') {
    return studioCustomBackdrop(d, S.studio && S.studio.presets)
      ? '<span style="color:#15803D">✓ Your own background tone is used</span>'
      : '<span style="color:#64748b">Preset background tone (pick a colour that is not near-white to use your own)</span>';
  }
  return '';
}
function studioColor(key, raw) {
  let v = String(raw || '').trim().toUpperCase();
  if (v && v[0] !== '#') v = '#' + v;
  const hexEl = document.getElementById('st_hex_' + key);
  const pickEl = document.getElementById('st_pick_' + key);
  if (!_HEX6.test(v)) {  // half-typed code: wait for all 6 digits, keep the last good colour in the preview
    if (hexEl) hexEl.style.borderColor = v.length >= 7 ? '#B42318' : '';
    return;
  }
  S.draft[key] = v;
  if (hexEl) { hexEl.style.borderColor = ''; if (document.activeElement !== hexEl) hexEl.value = v; }
  if (pickEl && pickEl.value.toUpperCase() !== v) pickEl.value = v.toLowerCase();
  ['text_color', 'background_color'].forEach((k) => { const n = document.getElementById('st_note_' + k); if (n) n.innerHTML = studioColorNote(k); });
  refreshStudioPreview();
}
function studioColorBlur(key) {
  const hexEl = document.getElementById('st_hex_' + key);
  if (hexEl) { hexEl.value = S.draft[key] || ''; hexEl.style.borderColor = ''; }
}
function studioPickPreset(key) {
  const P = (S.studio && S.studio.presets && S.studio.presets[key]) || null;
  if (!P) return;
  Object.assign(S.draft, { button_color: '', theme_preset: key, primary_color: P.primaryColor, secondary_color: P.secondaryColor,
    accent_color: P.accentColor, background_color: P.backgroundColor, text_color: '#FFFFFF' });
  if (P.style === 'glass') S.previewScheme = S.previewScheme || 'light';
  render();
}
function studioPickFont(key) {
  // the Master's own saved pairings are stored on the shop as "body|heading", so they keep working if the pairing is deleted
  const p = (((S.studio && S.studio.fonts) || {}).pairs || {})[key];
  S.draft.app_font = p && p.custom ? `${p.body}|${p.display}` : key;
  render();
}
function studioFontScale(v) {
  S.draft.font_scale = Math.min(1.25, Math.max(0.85, Number(v) || 1));
  render();
}
async function studioSavePair() {
  const [b, x] = studioFontIds(S.draft);
  const lib = ((S.studio && S.studio.fonts) || {}).fonts || {};
  const label = prompt(`Name for this pairing (${(lib[b] || {}).name} + ${(lib[x] || {}).name}):`, '');
  if (label === null) return;
  if (label.trim().length < 2) return toast('Give the pairing a name (at least 2 letters)', true);
  try { S.studio.fonts = await api('/master/app-studio/font-pairs', { method: 'POST', body: { label: label.trim(), body: b, display: x } }); toast('Saved to Ready pairings'); render(); } catch (e) { toast(e.message, true); }
}
async function studioDeletePair(key) {
  const p = (((S.studio && S.studio.fonts) || {}).pairs || {})[key];
  if (!p || !confirm(`Remove "${p.label}" from Ready pairings? Shops already using these fonts keep them.`)) return;
  try { S.studio.fonts = await api('/master/app-studio/font-pairs/' + encodeURIComponent(key), { method: 'DELETE' }); toast('Pairing removed'); render(); } catch (e) { toast(e.message, true); }
}
function studioPickFontPart(part, id) {
  const [b, x] = studioFontIds(S.draft);
  const pair = part === 'body' ? [id, x] : [b, id];
  const hit = Object.entries(((S.studio && S.studio.fonts) || {}).pairs || {}).find(([, p]) => p.body === pair[0] && p.display === pair[1]);
  S.draft.app_font = hit ? hit[0] : pair.join('|');
  render();
}

function fmtElapsed(ms) {
  const sec = Math.max(0, Math.floor((ms || 0) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

function platFriendlyLabel(p) {
  if (p === 'android_apk') return 'Android .APK';
  if (p === 'android_bundle') return 'Play Store .AAB';
  if (p === 'ios') return 'iOS .IPA';
  if (p === 'all') return 'Android + iOS';
  return 'Mobile App';
}

function computeBuildProgress(id) {
  const cur = (S.studio?.apps || []).find((x) => x.id === id) || {};
  const st = (S.buildState && S.buildState[id]) || { status: 'idle', jobs: [], downloads: {} };
  const loc = (S.buildLocal && S.buildLocal[id]) || null;

  const ghStatus = st.status || 'idle';
  const ghConcl = st.conclusion || null;
  const ghRunning = ghStatus === 'queued' || ghStatus === 'in_progress' || ghStatus === 'waiting' || ghStatus === 'requested';
  const ghDoneOk = ghStatus === 'completed' && ghConcl === 'success';
  const ghCancelled = ghStatus === 'completed' && ghConcl === 'cancelled';
  const ghFail = ghStatus === 'completed' && !ghDoneOk && !ghCancelled;

  const locActive = !!(loc && (loc.phase === 'saving' || loc.phase === 'dispatching'));
  const locSaving = !!(loc && loc.phase === 'saving');
  const locDispatch = !!(loc && loc.phase === 'dispatching');
  const locErr = !!(loc && loc.phase === 'error' && loc.error);

  const isRunning = locActive || ghRunning;
  const isDoneOk = !isRunning && !locErr && ghDoneOk;
  const isCancelled = !isRunning && !locErr && ghCancelled;
  const isDoneFail = !isRunning && (locErr || ghFail);

  const platform = (loc && loc.platform) || st.platform || 'android_apk';
  const platLabel = platFriendlyLabel(platform);
  const buildNumber = Number((loc && loc.buildNo) || st.build_number || (isRunning ? Number(cur.app_build_number || 0) + 1 : cur.app_build_number || 0));

  const jobs = Array.isArray(st.jobs) ? st.jobs : [];
  const stepText = (step) => String(step?.name || '');
  const findJob = (rx) => jobs.find((j) => rx.test(String(j.name || '')));
  const assetsJob = findJob(/generate branded|assets/i) || jobs[0] || null;
  const androidJob = findJob(/build android/i) || null;
  const iosJob = findJob(/build ios/i) || null;

  let activeJob = null;
  let activeStep = null;
  let failJob = null;
  let failStep = null;
  const allSteps = [];
  for (const j of jobs) {
    const js = Array.isArray(j.steps) ? j.steps : [];
    for (const s of js) allSteps.push({ job: j, step: s });
    if (j.status === 'in_progress' && !activeJob) {
      activeJob = j;
      activeStep = js.find((s) => s.status === 'in_progress') || js.slice().reverse().find((s) => s.status === 'completed') || null;
    }
    if (j.conclusion === 'failure' && !failJob) {
      failJob = j;
      failStep = js.find((s) => s.conclusion === 'failure') || null;
    }
  }

  const anyStepStarted = (rx) => allSteps.some(({ step }) => rx.test(stepText(step)) && (step.status === 'in_progress' || step.status === 'completed'));

  let phonePhase = 1;
  let stageLabel = 'Ready to Build';
  let pct = 0;

  if (isDoneOk) {
    phonePhase = 8;
    stageLabel = 'Installed on Phone';
    pct = 100;
  } else if (locSaving) {
    phonePhase = 1;
    stageLabel = 'App Identity & Package';
    pct = 8;
  } else if (locDispatch) {
    phonePhase = 2;
    stageLabel = 'Brand Logo & Luxury Theme';
    pct = 14;
  } else if (ghRunning) {
    if (anyStepStarted(/Upload Ready-to-Install|Upload iOS Build|Upload to Google Play|Upload to TestFlight/i)) {
      phonePhase = 8; stageLabel = 'Packaging Store Binary';
    } else if (anyStepStarted(/Build Android APK|Verify release signature|Archive \(automatic|Export signed \.ipa/i)) {
      phonePhase = 7; stageLabel = 'Compiling & Signing Binary';
    } else if (anyStepStarted(/Configure release signing|Resolve Apple signing/i)) {
      phonePhase = 6; stageLabel = 'Release Keystore Signing';
    } else if (anyStepStarted(/Expo Prebuild|Install CocoaPods/i)) {
      phonePhase = 5; stageLabel = 'Instant Buy & Catalogue UI';
    } else if (anyStepStarted(/Install Frontend|Setup Gradle|Accept Android SDK|Set up Node|Set up JDK/i)) {
      phonePhase = 4; stageLabel = 'Karat Rates & Actions UI';
    } else if (anyStepStarted(/Generate tenant\.config|Download Branded Assets|Upload Branded App Kit/i) || (assetsJob && assetsJob.conclusion === 'success')) {
      phonePhase = 3; stageLabel = 'Injecting Live Gold Rates';
    } else if (jobs.length) {
      phonePhase = 2; stageLabel = 'Brand Logo & Luxury Theme';
    } else {
      phonePhase = 2; stageLabel = 'Waiting for Cloud Runner';
    }
    const expectedSteps = platform === 'all' ? 31 : platform === 'ios' ? 18 : 19;
    let doneCnt = 0;
    let actCnt = 0;
    for (const { step } of allSteps) {
      if (step.status === 'completed') doneCnt += 1;
      else if (step.status === 'in_progress') actCnt += 1;
    }
    const rawPct = Math.round(18 + ((doneCnt + actCnt * 0.5) / expectedSteps) * 78);
    const prevMax = Number((S.buildMaxPct && S.buildMaxPct[id]) || 16);
    pct = Math.max(prevMax, Math.min(96, rawPct));
    if (S.buildMaxPct) S.buildMaxPct[id] = pct;
  } else if (isDoneFail) {
    phonePhase = Number((loc && loc.lastPhase) || 3);
    stageLabel = 'Build Stopped';
    pct = Math.max(12, Number((S.buildMaxPct && S.buildMaxPct[id]) || 35));
  } else if (isCancelled) {
    phonePhase = 1;
    stageLabel = 'Build Cancelled';
    pct = Number((S.buildMaxPct && S.buildMaxPct[id]) || 20);
  }

  if (loc && isRunning) loc.lastPhase = phonePhase;

  // Ordered pipeline timeline for the left console
  const saveState = locSaving ? 'act' : (locErr && loc.failedAt === 'save') ? 'fail' : (loc?.saveOk || ghRunning || isDoneOk || ghFail || ghCancelled) ? 'done' : 'pend';
  const dispatchState = locDispatch ? 'act' : (locErr && loc.failedAt === 'dispatch') ? 'fail' : (loc?.dispatchOk || ghRunning || isDoneOk || ghFail || ghCancelled) ? 'done' : 'pend';

  const jobState = (job, prevDone, pendingRun) => {
    if (!job) return pendingRun ? (ghStatus === 'queued' ? 'act' : 'pend') : 'pend';
    if (job.conclusion === 'success') return 'done';
    if (job.conclusion === 'failure' || job.conclusion === 'timed_out') return 'fail';
    if (job.conclusion === 'cancelled') return 'fail';
    if (job.status === 'in_progress') return 'act';
    if (job.status === 'queued' && prevDone) return 'act';
    return 'pend';
  };

  const mapSubsteps = (job, allowList) => {
    if (!job || !Array.isArray(job.steps)) return [];
    const filtered = allowList
      ? job.steps.filter((s) => allowList.test(stepText(s)))
      : job.steps.filter((s) => !/^Set up job$|^Complete job$|^Post /i.test(stepText(s)));
    return filtered.slice(0, 6).map((s) => ({
      name: stepText(s),
      state: s.conclusion === 'success' ? 'done' : (s.conclusion === 'failure' || s.conclusion === 'cancelled') ? 'fail' : s.status === 'in_progress' ? 'act' : 'pend',
    }));
  };

  const assetsState = jobState(assetsJob, dispatchState === 'done', ghRunning);
  const steps = [
    {
      title: '1. Save App Details & Branding',
      state: saveState,
      tag: saveState === 'done' ? 'saved ✓' : saveState === 'act' ? 'saving…' : saveState === 'fail' ? 'error' : 'pending',
    },
    {
      title: '2. Release Keystore & Cloud Dispatch',
      state: dispatchState,
      tag: st.run_id && dispatchState === 'done' ? `Run #${st.run_id}` : dispatchState === 'done' ? 'dispatched ✓' : dispatchState === 'act' ? 'checking…' : dispatchState === 'fail' ? 'error' : 'pending',
    },
    {
      title: '3. Generate Branded Assets & Config',
      state: assetsState,
      tag: assetsJob ? (assetsJob.conclusion || assetsJob.status || 'queued') : (ghRunning ? 'queued…' : 'waiting'),
      substeps: (assetsState === 'act' || assetsState === 'fail') ? mapSubsteps(assetsJob, /Checkout|Guard|Generate tenant|Upload Branded/i) : [],
    },
  ];

  if (platform !== 'ios') {
    const aState = jobState(androidJob, assetsState === 'done', false);
    const curAndroidStep = androidJob && (androidJob.steps || []).find((s) => s.status === 'in_progress');
    steps.push({
      title: `4. Compile & Sign Android (${platform === 'android_bundle' ? '.AAB' : '.APK'})`,
      state: aState,
      tag: curAndroidStep ? curAndroidStep.name.slice(0, 26) : (androidJob ? (androidJob.conclusion || androidJob.status || 'queued') : (assetsState === 'done' && ghRunning ? 'starting…' : 'waiting')),
      substeps: (aState === 'act' || aState === 'fail') ? mapSubsteps(androidJob, /Expo Prebuild|Configure release|Build Android|Verify release|Upload Ready|Upload to Google/i) : [],
    });
  }
  if (platform === 'ios' || platform === 'all') {
    const iState = jobState(iosJob, assetsState === 'done', false);
    const curIosStep = iosJob && (iosJob.steps || []).find((s) => s.status === 'in_progress');
    steps.push({
      title: `${platform === 'all' ? '5' : '4'}. Compile & Sign iOS (.IPA)`,
      state: iState,
      tag: curIosStep ? curIosStep.name.slice(0, 26) : (iosJob ? (iosJob.conclusion || iosJob.status || 'queued') : (assetsState === 'done' && ghRunning ? 'starting…' : 'waiting')),
      substeps: (iState === 'act' || iState === 'fail') ? mapSubsteps(iosJob, /Xcode|Resolve Apple|Expo Prebuild|CocoaPods|Archive|Export signed|Upload iOS|TestFlight/i) : [],
    });
  }
  steps.push({
    title: `${platform === 'all' ? '6' : '5'}. Ready for Download`,
    state: isDoneOk ? 'done' : isDoneFail ? 'fail' : 'pend',
    tag: isDoneOk ? `${platLabel} ✓` : isDoneFail ? 'stopped' : 'pending',
  });

  // Live API / Runner Response line
  let responseText = 'Ready — click any build button below to start live cloud build';
  let responseTone = 'idle';
  if (locErr) {
    responseText = `Error: ${loc.error}`;
    responseTone = 'err';
  } else if (locSaving) {
    responseText = `PUT /master/app-studio/${id} -> Saving name, colors & bundle ID...`;
    responseTone = 'run';
  } else if (locDispatch) {
    responseText = `POST /master/app-studio/${id}/build -> Auto-checking Android keystore & starting GitHub Actions...`;
    responseTone = 'run';
  } else if (isRunning) {
    responseTone = 'run';
    if (activeJob && activeStep) {
      responseText = `${activeJob.name} -> ${activeStep.name} (${activeStep.status.replace('_', ' ')})`;
    } else if (assetsJob && assetsJob.status === 'in_progress') {
      responseText = `${assetsJob.name} -> Running...`;
    } else if (loc && loc.apiResponse) {
      responseText = `${loc.apiResponse}${st.run_id ? ` · Run #${st.run_id}` : ''}`;
    } else {
      responseText = `GitHub Actions ${st.run_id ? `Run #${st.run_id} ` : ''}(${ghStatus.replace('_', ' ')}) — streaming steps every 3s`;
    }
  } else if (isDoneOk) {
    responseTone = 'ok';
    responseText = `Build #${buildNumber || 1} (${platLabel}) succeeded — ready for download below!`;
  } else if (isDoneFail) {
    responseTone = 'err';
    const where = failJob && failStep ? `${failJob.name} -> ${failStep.name}` : failJob ? failJob.name : 'Cloud runner';
    responseText = st.error ? `${where}: ${st.error}` : `Build stopped at ${where}`;
  } else if (isCancelled) {
    responseTone = 'err';
    responseText = 'Cloud build was cancelled';
  }

  let startedMs = Date.now();
  if (loc && loc.clickedAt && (locActive || ghRunning || (Date.now() - loc.clickedAt) < 1800000)) {
    startedMs = loc.clickedAt;
  } else if (st.started_at || st.run_started_at || st.created_at) {
    const parsed = Date.parse(st.started_at || st.run_started_at || st.created_at);
    if (!Number.isNaN(parsed)) startedMs = parsed;
  }

  let elapsedEndMs = Date.now();
  if (!isRunning && (st.updated_at || st.jobs?.[st.jobs.length - 1]?.completed_at)) {
    const endParsed = Date.parse(st.updated_at || st.jobs[st.jobs.length - 1].completed_at);
    if (!Number.isNaN(endParsed) && endParsed >= startedMs) elapsedEndMs = endParsed;
  }

  return {
    st, loc, platform, platLabel, buildNumber,
    isRunning, ghRunning, isDoneOk, isDoneFail, isCancelled,
    pct, phonePhase, stageLabel, steps,
    responseText, responseTone,
    errorText: (locErr && loc.error) || (isDoneFail && st.error) || '',
    startedMs, elapsedMs: Math.max(0, elapsedEndMs - startedMs),
  };
}

function isBuildPhoneActive(id) {
  if (!id || S.studioSel !== id || !S.draft || S.studioStep !== 5) return false;
  if (S.buildShowAssembly && S.buildShowAssembly[id] === false) return false;
  const info = computeBuildProgress(id);
  if (info.isRunning) return true;
  if (S.studioStep === 5 && S.buildShowAssembly && S.buildShowAssembly[id] && (info.isDoneOk || info.isDoneFail || info.isCancelled)) return true;
  return false;
}

function ensureBuildClock(id) {
  const info = id ? computeBuildProgress(id) : null;
  if (!info || !info.isRunning) {
    if (S.buildClockTimer) { clearInterval(S.buildClockTimer); S.buildClockTimer = null; }
    return;
  }
  if (S.buildClockTimer) return;
  S.buildClockTimer = setInterval(() => {
    const el = document.getElementById('lb-elapsed');
    if (!el || !el.dataset.start) {
      if (S.buildClockTimer) { clearInterval(S.buildClockTimer); S.buildClockTimer = null; }
      return;
    }
    el.textContent = fmtElapsed(Date.now() - Number(el.dataset.start));
  }, 1000);
}

function exitBuildAssembly(id) {
  if (S.buildShowAssembly && id) S.buildShowAssembly[id] = false;
  if (S.buildTypeTimer) { clearInterval(S.buildTypeTimer); S.buildTypeTimer = null; }
  S.phonePreviewTab = 'home';
  const pv = $('#studio-preview');
  if (pv) pv.innerHTML = phone();
  document.querySelectorAll('.pv-tab-btn').forEach((b) => {
    b.className = (b.dataset.tab === 'home' ? 'btn primary' : 'btn ghost') + ' pv-tab-btn';
  });
}

function triggerNameTypingIfNeeded(pv, fullName, phase) {
  const nameEl = pv ? pv.querySelector('#pa-typed-name') : null;
  const caretEl = pv ? pv.querySelector('#pa-caret') : null;
  if (!nameEl) return;
  if (S.buildTypeTimer) { clearInterval(S.buildTypeTimer); S.buildTypeTimer = null; }
  const target = String(fullName || 'Jeweller App');
  if (phase >= 2) {
    nameEl.textContent = target;
    if (caretEl) caretEl.style.display = 'none';
    return;
  }
  let idx = 0;
  nameEl.textContent = '';
  if (caretEl) caretEl.style.display = 'inline-block';
  S.buildTypeTimer = setInterval(() => {
    const cur = document.querySelector('#studio-preview #pa-typed-name');
    if (!cur) { clearInterval(S.buildTypeTimer); S.buildTypeTimer = null; return; }
    idx += 1;
    cur.textContent = target.slice(0, idx);
    if (idx >= target.length) {
      clearInterval(S.buildTypeTimer);
      S.buildTypeTimer = null;
      const c2 = document.querySelector('#studio-preview #pa-caret');
      if (c2) c2.style.display = 'none';
    }
  }, 55);
}

function renderBuildPhoneShell(id, info) {
  const d = S.draft || {};
  const cur = (S.studio?.apps || []).find((x) => x.id === id) || {};
  const th = getPhoneTheme(d, S.studio?.presets);
  const k = cur.karats || S.studio?.karats || {};
  const nodata = S.studio?.price?.has_live === false;
  const fmt2 = (v) => nodata || !v ? '—' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmt0 = (v) => nodata || !v ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 });
  const goldBuy = k['24K'] || S.studio?.price?.buy || 12458.90;
  const silverBuy = cur.silver_buy || S.studio?.price?.silver?.buy || 152.40;
  const gPrice = fmt0(goldBuy);
  const sPrice = fmt2(silverBuy);
  const k24 = fmt2(k['24K'] || goldBuy);
  const k22 = fmt2(k['22K'] || (goldBuy * 22 / 24));
  const k18 = fmt2(k['18K'] || (goldBuy * 18 / 24));
  const name = d.app_name || 'Your app';
  const ver = esc(d.app_version || '1.0.0');
  const buildNo = Number(info.buildNumber || 1);
  const credKey = (d.store_creds_key || cur.store_creds_key || '').trim();
  const ph = info.phonePhase;
  const onCls = (minPh) => ph >= minPh ? 'on' : '';
  const iconContent = d.logo_url
    ? `<img src="${esc(d.logo_url)}" style="width:100%;height:100%;object-fit:cover">`
    : `<div style="width:100%;height:100%;background:linear-gradient(135deg,${th.primary},${th.secondary});color:#FFFFFF;font-size:20px;font-weight:800;display:flex;align-items:center;justify-content:center">${esc(initials(name || 'G'))}</div>`;

  const innerUi = applyPreviewTone(`
    <!-- Status Bar -->
    <div style="display:flex;justify-content:space-between;align-items:center;color:rgba(255,255,255,0.92);font-size:9px;font-weight:700;padding:8px 14px 4px;z-index:15;position:relative">
      <span>9:41</span>
      <div style="display:flex;align-items:center;gap:4px">
        <span style="font-size:8px">5G</span>
        <span style="display:inline-block;width:15px;height:8px;border:1px solid rgba(255,255,255,0.8);border-radius:2.5px;padding:1px">
          <span style="display:block;height:100%;width:85%;background:#10B981;border-radius:1px"></span>
        </span>
      </div>
    </div>

    <!-- Stage Indicator Pill -->
    <div class="pa-stage-bar">
      <span>⚡ <span id="pa-step-no">${ph}/8</span> · <span id="pa-stage-lbl">${esc(info.stageLabel)}</span></span>
      <span id="pa-pct-lbl">${info.pct}%</span>
    </div>

    <!-- Body -->
    <div style="flex:1;overflow:hidden;padding:24px 0 54px;display:flex;flex-direction:column;gap:5px;position:relative;z-index:5">

      <!-- Phase 1 & 2: Header Identity (clean name on Home; logo lives in side menu) -->
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 10px">
        <div style="display:flex;align-items:center;gap:6px;min-width:0">
          <div class="pa-pc ${onCls(2)}" data-min-phase="2" style="width:26px;height:26px;border-radius:9px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.22);display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;flex-shrink:0">☰</div>
          <div class="pa-pc ${onCls(1)}" data-min-phase="1" style="display:flex;flex-direction:column;line-height:1.15;min-width:0">
            <b style="font-size:12px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:138px"><span id="pa-typed-name">${ph >= 2 ? esc(name) : ''}</span><span class="pa-caret" id="pa-caret" style="${ph >= 2 ? 'display:none' : ''}"></span></b>
            <span style="font-size:6.5px;color:${th.primary};font-weight:700;letter-spacing:0.3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:142px">${esc(d.bundle_id || 'com.vaultra.app')} · v${ver}</span>
          </div>
        </div>
        <div class="pa-pc ${onCls(2)}" data-min-phase="2" style="display:flex;align-items:center;gap:4px;flex-shrink:0">
          <div style="background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.22);border-radius:16px;padding:2.5px 6px;font-size:7.5px;color:#fff;font-weight:700">0.00g</div>
        </div>
      </div>

      <!-- Phase 3: Live Ticker + Gold/Silver Cards -->
      <div class="pa-pc ${onCls(3)}" data-min-phase="3">
        <div style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.18);border-radius:20px;padding:3px 9px;margin:2px 10px 4px;display:flex;align-items:center;justify-content:space-between;font-size:7px;color:#fff">
          <div style="display:flex;align-items:center;gap:3px">
            <span style="width:5px;height:5px;border-radius:50%;background:#10B981;box-shadow:0 0 6px #10B981"></span>
            <span style="font-weight:800">LIVE TICKER</span>
          </div>
          <span>Gold ₹${gPrice} · Silver ₹${sPrice}</span>
        </div>
        <div style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.20);border-radius:20px;padding:8px;margin:3px 10px;box-shadow:0 4px 14px rgba(0,0,0,0.16)">
          <div style="display:flex;gap:6px">
            <div style="flex:1;background:rgba(0,0,0,0.24);border:1px solid rgba(255,255,255,0.18);border-radius:13px;padding:7px">
              <div style="display:flex;justify-content:space-between;font-size:7px;color:#fff;font-weight:800"><span>GOLD 24K</span><span style="color:#10B981">▲0.8%</span></div>
              <div style="font-size:12px;font-weight:900;color:#fff;margin:4px 0 5px">₹${gPrice}<span style="font-size:7px;opacity:0.75">/g</span></div>
              <div style="background:linear-gradient(135deg,${th.primary},${th.secondary});color:#FFFFFF;border-radius:10px;text-align:center;font-size:7.5px;font-weight:800;padding:3.5px 5px">Buy Gold →</div>
            </div>
            <div style="flex:1;background:rgba(0,0,0,0.24);border:1px solid rgba(255,255,255,0.18);border-radius:13px;padding:7px">
              <div style="display:flex;justify-content:space-between;font-size:7px;color:#cbd5e1;font-weight:800"><span>SILVER 999</span><span style="color:#10B981">▲1.2%</span></div>
              <div style="font-size:12px;font-weight:900;color:#fff;margin:4px 0 5px">₹${sPrice}<span style="font-size:7px;opacity:0.75">/g</span></div>
              <div style="background:rgba(255,255,255,0.12);color:#fff;border:1px solid rgba(255,255,255,0.25);border-radius:10px;text-align:center;font-size:7.5px;font-weight:800;padding:3.5px 5px">Buy Silver →</div>
            </div>
          </div>

          <!-- Phase 4 inside glass card: Quick Actions -->
          <div class="pa-pc ${onCls(4)}" data-min-phase="4" style="display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin-top:7px">
            <div style="background:rgba(212,175,55,0.18);border:1px solid rgba(212,175,55,0.5);border-radius:11px;padding:5px 2px;text-align:center;color:#fff"><div style="font-size:11px;line-height:1">🪙</div><div style="font-size:7px;font-weight:800;margin-top:2px">Buy</div></div>
            <div style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.22);border-radius:11px;padding:5px 2px;text-align:center;color:#fff"><div style="font-size:11px;line-height:1">🔄</div><div style="font-size:7px;font-weight:700;margin-top:2px">SIP</div></div>
            <div style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.22);border-radius:11px;padding:5px 2px;text-align:center;color:#fff"><div style="font-size:11px;line-height:1">🏛️</div><div style="font-size:7px;font-weight:700;margin-top:2px">Vault</div></div>
            <div style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.22);border-radius:11px;padding:5px 2px;text-align:center;color:#fff"><div style="font-size:11px;line-height:1">🏪</div><div style="font-size:7px;font-weight:700;margin-top:2px">Store</div></div>
          </div>
        </div>
      </div>

      <!-- Phase 4: Festive Banner & Karat Rates -->
      <div class="pa-pc ${onCls(4)}" data-min-phase="4">
        <div style="background:linear-gradient(135deg,rgba(255,255,255,0.13) 0%,rgba(255,255,255,0.05) 100%);border:1px solid rgba(255,255,255,0.24);border-radius:14px;padding:7px 9px;margin:2px 10px;display:flex;align-items:center;justify-content:space-between;color:#fff">
          <div><div style="font-size:6.5px;color:${th.primary};font-weight:800">FESTIVE OFFER</div><div style="font-size:9px;font-weight:800">0% Making on Gold Coins</div></div>
          <div style="background:linear-gradient(135deg,${th.primary},${th.secondary});color:#FFFFFF;border-radius:7px;font-size:7.5px;font-weight:800;padding:3.5px 7px">Explore →</div>
        </div>
        <div style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.18);border-radius:14px;padding:7px 9px;margin:2px 10px;font-size:7.5px;color:#fff">
          <div style="display:flex;justify-content:space-between;margin-bottom:4px"><span style="font-weight:800;color:${th.primary}">LIVE KARAT RATES</span><span style="font-size:6.5px;color:#10B981;font-weight:700">● HALLMARKED</span></div>
          <div style="display:flex;justify-content:space-between;padding:1.5px 0;border-bottom:1px solid rgba(255,255,255,0.08)"><span>Gold 24K (999.0)</span><b>₹${k24}/g</b></div>
          <div style="display:flex;justify-content:space-between;padding:1.5px 0;border-bottom:1px solid rgba(255,255,255,0.08)"><span>Gold 22K (916)</span><b>₹${k22}/g</b></div>
          <div style="display:flex;justify-content:space-between;padding:1.5px 0"><span>Gold 18K (750)</span><b>₹${k18}/g</b></div>
        </div>
      </div>

      <!-- Phase 5: Instant Buy & Categories -->
      <div class="pa-pc ${onCls(5)}" data-min-phase="5" style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.22);border-radius:15px;padding:8px 9px;margin:2px 10px;color:#fff">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px">
          <span style="font-size:9px;font-weight:800">Instant Buy 24K Gold</span>
          <span style="font-size:6.5px;color:${th.primary}">🔒 5-Min Lock</span>
        </div>
        <div style="display:flex;gap:3.5px;margin-bottom:5px">
          <div style="flex:1;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.2);border-radius:7px;padding:2.5px 0;text-align:center;font-size:7px">₹500</div>
          <div style="flex:1;background:rgba(212,175,55,0.22);border:1px solid ${th.primary};border-radius:7px;padding:2.5px 0;text-align:center;font-size:7px;font-weight:800">₹1,000</div>
          <div style="flex:1;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.2);border-radius:7px;padding:2.5px 0;text-align:center;font-size:7px">₹2,000</div>
          <div style="flex:1;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.2);border-radius:7px;padding:2.5px 0;text-align:center;font-size:7px">₹5,000</div>
        </div>
        <div style="background:linear-gradient(135deg,${th.primary},${th.secondary});color:#FFFFFF;border-radius:10px;padding:5px;text-align:center;font-size:8px;font-weight:800">Proceed to Buy →</div>
      </div>
    </div>

    <!-- Phase 6: Glass Dock -->
    <div class="pa-pc ${onCls(6)}" data-min-phase="6" style="position:absolute;bottom:6px;left:8px;right:8px;height:40px;background:rgba(255,255,255,0.12);backdrop-filter:blur(24px);border:1px solid rgba(255,255,255,0.28);border-radius:24px;display:flex;align-items:center;justify-content:space-around;padding:0 3px;z-index:25">
      <div style="display:flex;flex-direction:column;align-items:center;color:#fff"><span style="font-size:11px">🏠</span><span style="font-size:6px;font-weight:800;color:${th.primary}">Home</span></div>
      <div style="display:flex;flex-direction:column;align-items:center;color:rgba(255,255,255,0.7)"><span style="font-size:11px">🏛️</span><span style="font-size:6px">Vault</span></div>
      <div style="display:flex;flex-direction:column;align-items:center;color:rgba(255,255,255,0.7)"><span style="font-size:11px">💎</span><span style="font-size:6px">Jewels</span></div>
      <div style="display:flex;flex-direction:column;align-items:center;color:rgba(255,255,255,0.7)"><span style="font-size:11px">🔄</span><span style="font-size:6px">SIP</span></div>
      <div style="display:flex;flex-direction:column;align-items:center;color:rgba(255,255,255,0.7)"><span style="font-size:11px">👤</span><span style="font-size:6px">Profile</span></div>
    </div>
  `, th);

  return `<div class="phone pa-shell" data-build-phone="1" data-tenant="${esc(id)}" style="width:280px;height:575px;border-radius:38px;border:8px solid #16140F;box-shadow:0 22px 50px rgba(0,0,0,0.45);position:relative;display:flex;flex-direction:column;overflow:hidden;background:${th.bgGradient};font-family:'${studioFont(d).body}',Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
    <div class="pa-wire ${ph >= 2 ? 'off' : ''}" id="pa-wire"><div class="pa-grid"></div></div>
    <div class="pa-scan" id="pa-scan" style="${info.isRunning && ph < 8 ? '' : 'display:none'}"></div>

    <!-- Dynamic Island -->
    <div style="position:absolute;top:6px;left:50%;transform:translateX(-50%);width:74px;height:18px;background:#000;border-radius:20px;z-index:20;display:flex;align-items:center;justify-content:space-between;padding:0 7px">
      <div style="width:7px;height:7px;border-radius:50%;background:#09090b"></div>
      <div style="width:5px;height:5px;border-radius:50%;background:#1e1b4b;opacity:0.7"></div>
    </div>

    ${innerUi}

    <!-- Phase 6: Security Signing Badge -->
    <div class="pa-seal pa-pc ${onCls(6)}" data-min-phase="6">
      <span>🔐 ${info.platform === 'ios' ? 'App Store Signed' : 'Release Keystore Signed'}</span>
      <span style="font-family:monospace;font-size:7.5px;color:#A7F3D0">${esc(credKey || 'AUTO-KEY')}</span>
    </div>

    <!-- Phase 7: Compiling Bar -->
    <div class="pa-compile" id="pa-compile-bar" style="${ph === 7 && info.isRunning ? '' : 'display:none'}">
      <div style="display:flex;justify-content:space-between;align-items:center;font-size:8.5px;font-weight:700">
        <span>⚙ Compiling ${esc(info.platLabel)}…</span>
        <span style="color:#F2D27A" id="pa-comp-pct">${info.pct}%</span>
      </div>
      <div style="height:4px;background:rgba(255,255,255,0.14);border-radius:99px;overflow:hidden">
        <div id="pa-comp-fill" style="height:100%;width:${info.pct}%;background:linear-gradient(90deg,#B8892B,#F2D27A);border-radius:99px;transition:width .5s ease"></div>
      </div>
    </div>

    <!-- Failure / Stopped Overlay Footer -->
    <div class="pa-compile" id="pa-fail-bar" style="border-color:rgba(239,68,68,.6);${(info.isDoneFail || info.isCancelled) ? '' : 'display:none'}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:8.5px;font-weight:700;color:#FCA5A5">
        <span>⚠ ${esc(info.isCancelled ? 'Build cancelled' : 'Build stopped')}</span>
        <button type="button" onclick="exitBuildAssembly('${esc(id)}')" style="border:0;background:rgba(255,255,255,.15);color:#fff;border-radius:6px;padding:2px 7px;font-size:8px;cursor:pointer">View App UI</button>
      </div>
    </div>

    <!-- Phase 8: Installed Home Screen Celebration -->
    <div class="pa-install-screen ${ph >= 8 ? 'on' : ''}" id="pa-install-screen">
      <div style="text-align:center;color:#fff;margin-top:6px">
        <div style="display:inline-flex;align-items:center;gap:4px;background:rgba(16,185,129,.22);border:1px solid rgba(16,185,129,.55);color:#A7F3D0;font-size:8.5px;font-weight:800;padding:3px 9px;border-radius:99px">
          ${info.isDoneOk ? '✓ INSTALLED ON PHONE' : '📦 PACKAGING BINARY…'}
        </div>
        <div style="font-size:9px;color:rgba(255,255,255,.8);margin-top:5px">${esc(name)} · v${ver} (#${buildNo})</div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:14px 6px;text-align:center">
        <div style="display:flex;flex-direction:column;align-items:center">
          <div style="width:42px;height:42px;border-radius:12px;background:#F8CB46;display:flex;align-items:center;justify-content:center"><span style="font-size:9px;font-weight:900;color:#0C831F">blinkit</span></div>
          <span style="font-size:8.5px;color:#fff;margin-top:4px">Blinkit</span>
        </div>
        <div style="display:flex;flex-direction:column;align-items:center">
          <div style="width:42px;height:42px;border-radius:12px;background:#25D366;display:flex;align-items:center;justify-content:center;font-size:15px">💬</div>
          <span style="font-size:8.5px;color:#fff;margin-top:4px">WhatsApp</span>
        </div>
        <div style="display:flex;flex-direction:column;align-items:center">
          <div style="width:42px;height:42px;border-radius:12px;background:#fff;display:flex;align-items:center;justify-content:center;font-size:15px">📁</div>
          <span style="font-size:8.5px;color:#fff;margin-top:4px">Files</span>
        </div>
        <div style="display:flex;flex-direction:column;align-items:center">
          <div class="pa-ripple pa-app-pop" style="width:44px;height:44px;border-radius:13px;overflow:hidden;box-shadow:0 6px 16px rgba(0,0,0,.45);border:2px solid #F2D27A">
            ${iconContent}
          </div>
          <span style="font-size:8.5px;color:#fff;font-weight:800;margin-top:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:52px">${esc(name)}</span>
        </div>
      </div>

      <div style="text-align:center">
        <button type="button" onclick="exitBuildAssembly('${esc(id)}')" style="background:#fff;color:#16140F;border:0;border-radius:99px;padding:6px 14px;font-size:10px;font-weight:700;cursor:pointer;box-shadow:0 4px 12px rgba(0,0,0,.25)">Open App UI Preview →</button>
      </div>
    </div>
  </div>`;
}

function updateBuildPhoneClasses(pv, id, info) {
  const ph = info.phonePhase;
  const wire = pv.querySelector('#pa-wire');
  if (wire) wire.classList.toggle('off', ph >= 2);
  const scan = pv.querySelector('#pa-scan');
  if (scan) scan.style.display = (info.isRunning && ph < 8) ? '' : 'none';
  const stepEl = pv.querySelector('#pa-step-no');
  if (stepEl) stepEl.textContent = `${ph}/8`;
  const lblEl = pv.querySelector('#pa-stage-lbl');
  if (lblEl) lblEl.textContent = info.stageLabel;
  const pctEl = pv.querySelector('#pa-pct-lbl');
  if (pctEl) pctEl.textContent = `${info.pct}%`;

  pv.querySelectorAll('.pa-pc[data-min-phase]').forEach((el) => {
    const req = Number(el.dataset.minPhase || 1);
    el.classList.toggle('on', ph >= req);
  });

  // Finish typing safely without truncating if Phase 2 arrived quickly
  if (ph >= 2 && !S.buildTypeTimer) {
    const nameEl = pv.querySelector('#pa-typed-name');
    const caretEl = pv.querySelector('#pa-caret');
    if (nameEl && S.draft) nameEl.textContent = S.draft.app_name || 'Your app';
    if (caretEl) caretEl.style.display = 'none';
  }

  const compBar = pv.querySelector('#pa-compile-bar');
  if (compBar) {
    compBar.style.display = (ph === 7 && info.isRunning) ? '' : 'none';
    const cp = pv.querySelector('#pa-comp-pct'); if (cp) cp.textContent = `${info.pct}%`;
    const cf = pv.querySelector('#pa-comp-fill'); if (cf) cf.style.width = `${info.pct}%`;
  }
  const failBar = pv.querySelector('#pa-fail-bar');
  if (failBar) failBar.style.display = (info.isDoneFail || info.isCancelled) ? '' : 'none';
  const inst = pv.querySelector('#pa-install-screen');
  if (inst) {
    inst.classList.toggle('on', ph >= 8);
    // Keep top pill accurate on celebration screen
    const pill = inst.querySelector('div div');
    if (pill) pill.textContent = info.isDoneOk ? '✓ INSTALLED ON PHONE' : '📦 PACKAGING BINARY…';
  }
}

function syncStudioPhone(id) {
  const pv = $('#studio-preview');
  if (!pv || S.studioSel !== id) return;
  const info = computeBuildProgress(id);
  const useAsm = isBuildPhoneActive(id);
  if (!useAsm) {
    if (pv.querySelector('[data-build-phone]')) pv.innerHTML = phone();
    return;
  }
  const curEl = pv.querySelector('[data-build-phone]');
  if (!curEl || curEl.getAttribute('data-tenant') !== String(id)) {
    pv.innerHTML = renderBuildPhoneShell(id, info);
    triggerNameTypingIfNeeded(pv, S.draft?.app_name || 'Your app', info.phonePhase);
    return;
  }
  updateBuildPhoneClasses(pv, id, info);
}

async function checkBuildStatus(id) {
  if (!id) return;
  try {
    const prevInfo = computeBuildProgress(id);
    const st = await api(`/master/app-studio/${id}/build-status`);
    S.buildState[id] = st;
    if (st && st.status === 'completed') {
      if (st.build_number) {
        const cur = (S.studio?.apps || []).find((x) => x.id === id);
        if (cur) cur.app_build_number = Math.max(Number(cur.app_build_number || 0), Number(st.build_number));
      }
      if (S.buildLocal[id] && S.buildLocal[id].phase !== 'error') {
        S.buildLocal[id].phase = 'completed';
      }
      if (prevInfo.isRunning) loadSigning(id);
    } else if (st && (st.status === 'queued' || st.status === 'in_progress')) {
      if (!S.buildShowAssembly) S.buildShowAssembly = {};
      if (S.buildShowAssembly[id] === undefined) S.buildShowAssembly[id] = true;
      if (S.buildLocal[id] && S.buildLocal[id].phase !== 'error') {
        S.buildLocal[id].saveOk = true;
        S.buildLocal[id].dispatchOk = true;
        S.buildLocal[id].phase = st.status;
      }
    }
    const box = $('#studio-build-box');
    if (box && S.studioSel === id) box.innerHTML = renderBuildCenter(id);
    if (S.studioSel === id) {
      syncStudioPhone(id);
      ensureBuildClock(id);
    }
    if (S.buildTimer) { clearTimeout(S.buildTimer); S.buildTimer = null; }
    const stillVisible = typeof document !== 'undefined' && document.body && document.body.contains(document.querySelector('.studio'));
    if (stillVisible && st && (st.status === 'queued' || st.status === 'in_progress' || st.status === 'waiting' || st.status === 'requested')) {
      S.buildTimer = setTimeout(() => checkBuildStatus(id), 3000);
    }
  } catch (_) {}
}

function renderBuildCenter(id) {
  const cur = (S.studio?.apps || []).find((x) => x.id === id) || {};
  const info = computeBuildProgress(id);
  const st = info.st;
  const dl = st.downloads || {};
  const isRunning = info.isRunning;

  const statusBadgeHtml = isRunning
    ? `<span class="badge gold">⚡ Building ${esc(info.platLabel)} (${info.pct}%) · Live every 3s</span>`
    : info.isDoneOk
    ? `<span class="badge green">✓ Build #${info.buildNumber || 1} Ready for Direct Download</span>`
    : info.isDoneFail
    ? `<span class="badge red">⚠ Build stopped — see details below</span>`
    : info.isCancelled
    ? `<span class="badge amber">⏹ Build cancelled</span>`
    : (dl.apk || dl.aab || dl.ipa)
    ? `<span class="badge green">✓ Build Ready for Direct Download</span>`
    : `<span class="badge">Ready to Build</span>`;

  const toneCls = isRunning ? 'run' : info.isDoneOk ? 'ok' : info.isDoneFail ? 'err' : '';
  const dotCls = info.responseTone === 'ok' ? 'ok' : info.responseTone === 'err' ? 'err' : '';
  const stepIcon = (s) => s === 'done' ? '<span style="color:#15803D">✓</span>' : s === 'fail' ? '<span style="color:#B42318">✕</span>' : s === 'act' ? '<span class="lb-spin" style="width:12px;height:12px"></span>' : '<span style="opacity:.45">○</span>';

  const monitorHtml = `<div class="lb-panel ${toneCls}">
    <div class="lb-head">
      <div class="lb-stat">
        ${isRunning ? '<span class="lb-spin"></span>' : info.isDoneOk ? '<span style="font-size:15px">✅</span>' : info.isDoneFail ? '<span style="font-size:15px">⚠️</span>' : '<span style="font-size:15px">🚀</span>'}
        <div>
          <b style="font-size:13px">${isRunning ? `Live Cloud Build #${info.buildNumber} · ${esc(info.platLabel)}` : info.isDoneOk ? `Build #${info.buildNumber || 1} Complete` : info.isDoneFail ? 'Cloud Build Stopped' : 'Live Cloud Build Console'}</b>
          <div class="sub">${isRunning ? `Preview phase ${info.phonePhase}/8: ${esc(info.stageLabel)}` : st.run_id ? `GitHub Run #${st.run_id}` : 'Real-time HTTP & GitHub Actions step monitor'}</div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px">
        ${st.html_url ? `<a href="${esc(st.html_url)}" target="_blank" class="btn sm" style="height:26px;font-size:11px;padding:0 9px;text-decoration:none">Logs ↗</a>` : ''}
        ${(isRunning || st.run_id) ? `<span class="lb-clock" id="lb-elapsed" data-start="${isRunning ? info.startedMs : ''}">${fmtElapsed(info.elapsedMs)}</span>` : ''}
      </div>
    </div>

    ${(isRunning || info.pct > 0) ? `<div class="lb-bar-row">
      <div class="lb-bar-track"><div class="lb-bar-fill" style="width:${info.pct}%"></div></div>
      <span class="lb-pct">${info.pct}%</span>
    </div>` : ''}

    <div class="lb-resp">
      <span class="lb-resp-dot ${dotCls}"></span>
      <span class="lb-resp-txt" title="${esc(info.responseText)}">${esc(info.responseText)}</span>
    </div>

    ${(isRunning || info.loc || (st.jobs && st.jobs.length) || info.isDoneFail) ? `<div class="lb-steps">
      ${info.steps.map((s) => `<div class="lb-step ${s.state}">
        <div class="lb-step-l"><span class="lb-step-ic">${stepIcon(s.state)}</span><span>${esc(s.title)}</span></div>
        <span class="lb-step-tag">${esc(s.tag)}</span>
      </div>${s.substeps && s.substeps.length ? `<div class="lb-substeps">${s.substeps.map((ss) => `<div class="lb-substep">${stepIcon(ss.state)} <span>${esc(ss.name)}</span></div>`).join('')}</div>` : ''}`).join('')}
    </div>` : ''}

    ${info.errorText ? `<div class="lb-errbox"><b>Failure details:</b> ${esc(info.errorText)}</div>` : ''}
  </div>`;

  const credKey = (S.draft && S.studio && S.studioSel === id ? S.draft.store_creds_key : cur.store_creds_key) || '';
  const lastNo = Number(cur.app_build_number || 0);
  const submitOn = !!S.studioSubmit;
  return `<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
      <div><b style="font-size:14px">📲 Multi-Tenant App Builder & Direct Downloads (Android & iOS)</b>
        <div class="sub">Compiles store-signed Android (.AAB / .APK) and iOS (.IPA) binaries in GitHub Actions cloud runners · ${lastNo ? `last build #${lastNo}` : 'no build yet'} · next build #${lastNo + 1} · v${esc(cur.app_version || '1.0.0')}</div></div>
      ${statusBadgeHtml}
    </div>
    <div style="font-size:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px;margin-bottom:8px">
      🔐 Signing &amp; store account: <b>${credKey ? esc(credKey) + ' (jeweller\'s own Play / App Store account)' : 'Vaultra default secrets'}</b> ·
      backend <b>${esc(((cur.config || {}).apiBaseUrl) || '')}</b>${/^https:\/\//i.test(((cur.config || {}).apiBaseUrl) || '') ? '' : ' <span class="badge red">must be https:// for store builds</span>'}
      <div class="sub" style="margin-top:4px">Apple (4.2.6 / 4.3) and Google reject many re-skinned apps from one account — each jeweller's app goes to the jeweller's own developer account. Signing keys are handled in <b>Store Signing &amp; Accounts</b> above: the Android keystore is created automatically, the Apple account is connected once. Live rates, markups, banners and store details update instantly without rebuilding the store app.</div>
    </div>
    <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;margin-bottom:6px;cursor:pointer">
      <input type="checkbox" id="studio-submit" ${submitOn ? 'checked' : ''} onchange="S.studioSubmit=this.checked" ${isRunning ? 'disabled' : ''}>
      <span><b>Upload to store after build</b> — .AAB → Google Play internal testing track, .IPA → TestFlight (needs PLAY_SERVICE_ACCOUNT_JSON / App Store Connect API key secrets; the app entry must already exist in Play Console)</span>
    </label>
    ${monitorHtml}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
      <button class="btn gold" onclick="studioBuild('${id}','android_apk')" id="studio-build-apk" ${isRunning ? 'disabled' : ''}>
        ⚡ Fast Build Android .APK (~4 min)
      </button>
      <button class="btn" onclick="studioBuild('${id}','android_bundle')" id="studio-build-aab" ${isRunning ? 'disabled' : ''}>
        📦 Build Play Store .AAB
      </button>
      <button class="btn" onclick="studioBuild('${id}','ios')" id="studio-build-ios" ${isRunning ? 'disabled' : ''}>
        🍎 Build iOS .IPA
      </button>
      <button class="btn" onclick="studioBuild('${id}','all')" id="studio-build-all" ${isRunning ? 'disabled' : ''}>
        🚀 Build All (APK + AAB + iOS)
      </button>
      ${isRunning ? `<button class="btn red" onclick="studioCancelBuild('${id}')" id="studio-cancel">⏹ Cancel Stuck Build</button>` : ''}
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
      <button class="btn ${dl.apk ? 'primary' : ''}" onclick="studioDownload('${id}','apk')" ${dl.apk ? '' : 'disabled title="Run Fast Build Android .APK first"'}>
        📲 Download Android .APK ${dl.apk ? '✓' : '(Build first)'}
      </button>
      <button class="btn ${dl.aab ? 'primary' : ''}" onclick="studioDownload('${id}','aab')" ${dl.aab ? '' : 'disabled title="Run Build Play Store .AAB first"'}>
        📦 Download Play Store .AAB ${dl.aab ? '✓' : '(Build first)'}
      </button>
      <button class="btn ${dl.ipa ? 'primary' : ''}" onclick="studioDownload('${id}','ipa')" ${dl.ipa ? '' : 'disabled title="Run Build iOS .IPA first"'}>
        🍎 Download iOS .IPA ${dl.ipa ? '✓' : '(Build first)'}
      </button>
      <button class="btn" onclick="studioDownload('${id}','kit')">
        🖼 Download Store Graphics (.ZIP)
      </button>
      <button class="btn" onclick="checkBuildStatus('${id}')" title="Refresh build status">↻ Refresh Status</button>
    </div>`;
}

const SECTION_LABEL = { prices: 'Live prices', karats: '24K · 22K · 18K', sip: 'Auto SIP', banners: 'Offers', buy: 'Buy gold', categories: 'Categories', trending: 'Trending', promos: 'Gift & refer' };
S.phonePreviewTab = S.phonePreviewTab || 'home';
function setPhoneTab(tab) {
  S.phonePreviewTab = tab;
  if (S.studioSel) {
    if (!S.buildShowAssembly) S.buildShowAssembly = {};
    S.buildShowAssembly[S.studioSel] = (tab === 'build');
  }
  const pv = $('#studio-preview');
  if (pv) pv.innerHTML = phone();
  if (tab === 'build' && S.studioSel) {
    syncStudioPhone(S.studioSel);
    ensureBuildClock(S.studioSel);
  }
  document.querySelectorAll('.pv-tab-btn').forEach(b => {
    b.className = (b.dataset.tab === tab ? 'btn primary' : 'btn ghost') + ' pv-tab-btn';
  });
}

/* Colour maths shared with the customer app (frontend/src/theme.ts): the preview builds the backdrop the SAME way the
   app does, so what the admin sees here is what customers get. */
const _HEX6 = /^#[0-9a-f]{6}$/i;
function _hexRgb(h) {
  const c = (h || '').replace('#', '').trim();
  const f = c.length === 3 ? c.split('').map((x) => x + x).join('') : c;
  const n = parseInt(f || 'D4AF37', 16);
  return Number.isNaN(n) ? [212, 175, 55] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function _rgbHsl(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const dd = max - min;
  const s = l > 0.5 ? dd / (2 - max - min) : dd / (max + min);
  let h;
  if (max === rn) h = ((gn - bn) / dd + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / dd + 2) * 60;
  else h = ((rn - gn) / dd + 4) * 60;
  return [h, s, l];
}
function _hslHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round((v + m) * 255))).toString(16).padStart(2, '0')).join('');
}
function _brandChroma(hex) {
  if (!hex || !hex.startsWith('#')) return false;
  const [r, g, b] = _hexRgb(hex);
  const [, s, l] = _rgbHsl(r, g, b);
  return Math.max(r, g, b) - Math.min(r, g, b) >= 30 && s >= 0.18 && l > 0.06 && l < 0.88;
}
/** Background colour the admin actually changed (same rule as the server: differs from the preset's default). */
function studioCustomBackdrop(d, presets) {
  const bg = (d.background_color || '').trim();
  if (!_HEX6.test(bg)) return '';
  if (_rgbHsl(..._hexRgb(bg))[2] > 0.9) return '';  // near-white: older light-theme setting, not a background choice
  const def = ((presets && presets[d.theme_preset]) || {}).backgroundColor || '';
  return bg.toLowerCase() === def.toLowerCase() ? '' : bg;
}
/** Text colour the app will use: only light shades are readable on the dark velvet backdrop. */
function studioInk(d) {
  const t = (d.text_color || '').trim();
  return _HEX6.test(t) && _rgbHsl(..._hexRgb(t))[2] >= 0.62 ? t.toUpperCase() : '#FFFFFF';
}

function glassPhoneTheme(P, d) {
  const g = P.glass || {};
  const dark = S.previewScheme === 'dark';
  const bg = dark ? (g.dark || ['#66778A', '#4B5A6A', '#313C48']) : (g.light || ['#F1EDE6', '#E6E0D6', '#D8D0C3']);
  const acc = (d.primary_color && _HEX6.test(d.primary_color)) ? d.primary_color : (g.accent || '#9A8A60');
  return {
    ...P, glassStyle: true, dark,
    ink: dark ? '#FFFFFF' : '#1B1A17', inkCustom: !dark, textColor: dark ? '#FFFFFF' : '#1B1A17', customBackdrop: '',
    bgA: bg[0], bgB: bg[1], bgC: bg[2],
    bgGradient: dark ? `radial-gradient(120% 55% at 15% 0%,rgba(255,255,255,.16),transparent 55%),linear-gradient(165deg, ${bg[0]} 0%, ${bg[1]} 55%, ${bg[2]} 100%)`
      : `radial-gradient(120% 55% at 10% 0%,rgba(255,255,255,.9),transparent 55%),linear-gradient(165deg, ${bg[0]} 0%, ${bg[1]} 55%, ${bg[2]} 100%)`,
    primary: acc, secondary: dark ? 'rgba(255,255,255,0.35)' : ((d.secondary_color && _HEX6.test(d.secondary_color)) ? d.secondary_color : (g.soft || acc)), brandPrimary: acc,
  };
}

function getPhoneTheme(d, presets) {
  const pKey = d.theme_preset || 'wine_maroon';
  const P0 = (presets && presets[pKey]) || {};
  if (P0.style === 'glass') return glassPhoneTheme(P0, d);
  const P = Object.assign({
    primaryColor: '#D4AF37',
    secondaryColor: '#AA820A',
    accentColor: '#261119',
    backgroundColor: '#4F2633',
    cardRadius: 20
  }, (presets && presets[pKey]) || {});

  if (d.primary_color) P.primaryColor = d.primary_color;
  if (d.secondary_color) P.secondaryColor = d.secondary_color;
  if (d.accent_color) P.accentColor = d.accent_color;
  if (d.background_color) P.backgroundColor = d.background_color;

  // Same priority as the app: custom background -> non-gold primary -> non-gold secondary -> chromatic accent
  const isGoldHue = (h) => h >= 28 && h <= 66;
  const pri = _HEX6.test(P.primaryColor) ? P.primaryColor : '#D4AF37';
  const sec = _HEX6.test(P.secondaryColor || '') ? P.secondaryColor : '';
  const acc = _HEX6.test(P.accentColor || '') ? P.accentColor : '';
  const custom = studioCustomBackdrop(d, presets);
  let hueHex = pri;
  const [ph, ps] = _rgbHsl(..._hexRgb(pri));
  if (custom) {
    hueHex = custom;
  } else if (isGoldHue(ph) || ps < 0.14) {
    for (const cand of [sec, acc]) {
      if (!_brandChroma(cand)) continue;
      if (!isGoldHue(_rgbHsl(..._hexRgb(cand))[0])) { hueHex = cand; break; }
    }
    if (hueHex === pri) {
      for (const cand of [sec, acc]) {
        if (!cand) continue;
        const [ch, cs] = _rgbHsl(..._hexRgb(cand));
        if (cs >= 0.18 && !isGoldHue(ch) && cand.toLowerCase() !== '#111827') { hueHex = cand; break; }
      }
    }
  }
  const [h, s] = _rgbHsl(..._hexRgb(hueHex));
  const neutral = !!custom && s < 0.1;
  const goldLike = !neutral && isGoldHue(h);
  const satLight = neutral ? 0.03 : goldLike ? Math.min(0.20, Math.max(0.11, s * 0.32)) : Math.min(0.50, Math.max(0.18, s * 0.78));
  // royal velvet backdrop (frontend/src/theme.ts BACKDROP)
  const satVelvet = satLight * (goldLike ? 1 : 0.94);
  const bgA = _hslHex(h, satVelvet, 0.255);
  const bgB = _hslHex(h, satVelvet, 0.165);
  const bgC = _hslHex(h, satVelvet, 0.08);
  const ink = studioInk(d);
  // champagne-gold accent: the jeweller's own gold tone if one of its colours is gold, else champagne (applyRoyal)
  let gh = 42, gs = 0.52;
  for (const cand of [sec, pri, acc]) {
    if (!cand) continue;
    const [ch, cs, cl] = _rgbHsl(..._hexRgb(cand));
    if (isGoldHue(ch) && cs >= 0.2 && cl > 0.2 && cl < 0.85) { gh = ch; gs = Math.min(0.62, Math.max(0.52, cs * 1.15)); break; }
  }
  // the jeweller's own button colour (any hue) replaces the gold accent - same rule as the app (applyRoyal)
  if (_HEX6.test(d.button_color || '')) { const [bh, bs] = _rgbHsl(..._hexRgb(d.button_color)); gh = bh; gs = Math.min(0.7, Math.max(0.35, bs)); }
  const gold = _hslHex(gh, gs, 0.62), goldBright = _hslHex(gh, Math.min(0.72, gs * 1.22), 0.74);

  return {
    ...P,
    textColor: ink,
    ink,
    inkCustom: ink !== '#FFFFFF',
    customBackdrop: custom,
    bgA, bgB, bgC,
    bgGradient: `linear-gradient(160deg, ${bgA} 0%, ${bgB} 48%, ${bgC} 100%)`,
    // main buttons in the app are champagne gold (royal look)
    primary: gold,
    secondary: goldBright,
    brandPrimary: pri
  };
}

/* App fonts: any body font + any heading font from the library, loaded from /api/fonts for a live preview */
function ensureStudioFonts() {
  if (!S.studio || !S.studio.fonts || typeof document === 'undefined' || document.getElementById('studio-font-faces')) return;
  const lib = S.studio.fonts.fonts || {};
  const css = Object.values(lib).flatMap((f) => Object.entries(f.files || {}).map(([w, url]) =>
    `@font-face{font-family:'${f.name}';font-weight:${w};font-style:normal;font-display:swap;src:url(${url}) format('truetype')}`)).join('\n');
  const st = document.createElement('style');
  st.id = 'studio-font-faces';
  st.textContent = css;
  document.head.appendChild(st);
}
function studioFontIds(d) {
  const cat = (S.studio && S.studio.fonts) || {};
  const pairs = cat.pairs || {}, lib = cat.fonts || {};
  const v = (d && d.app_font) || 'classic';
  if (pairs[v]) return [pairs[v].body, pairs[v].display];
  const [b, x] = String(v).split('|');
  return lib[b] && lib[x] ? [b, x] : ['inter', 'playfair-display'];
}
function studioFont(d) {
  const lib = ((S.studio && S.studio.fonts) || {}).fonts || {};
  const [b, x] = studioFontIds(d);
  return { body: (lib[b] || {}).name || 'Inter', display: (lib[x] || {}).name || 'Playfair Display' };
}

/** The phone preview shows the jeweller's text size too (every px font size in the mock-up is scaled). */
function scalePreviewFonts(h) {
  const k = Number((S.draft || {}).font_scale) || 1;
  return Math.abs(k - 1) < 0.005 ? h : h.replace(/font-size:\s*(\d+(?:\.\d+)?)px/g, (_m, n) => `font-size:${Math.round(n * k * 10) / 10}px`);
}
function applyPreviewTone(h, th) {
  h = scalePreviewFonts(h);
  if (th.glassStyle && !th.dark) return lightGlassHtml(h);
  if (th.glassStyle) return h;
  return th.inkCustom ? h.replace(/([;"\s])color:#fff(?![0-9a-f])/gi, `$1color:${th.ink}`) : h;
}
function lightGlassHtml(h) {
  return h
    .replace(/([;"\s])color:#fff(?![0-9a-f])/gi, '$1color:#1B1A17')
    .replace(/color:rgba\(255,\s*255,\s*255,\s*0?\.(\d+)\)/gi, (m, a) => `color:rgba(27,26,23,${Math.min(0.75, Number('0.' + a) * 0.85).toFixed(2)})`)
    .replace(/color:#cbd5e1/gi, 'color:#55524B').replace(/color:#94A3B8/gi, 'color:#6B665C')
    .replace(/background:rgba\(255,\s*255,\s*255,\s*0?\.(\d+)\)/gi, (m, a) => `background:rgba(255,255,255,${Math.min(0.72, 0.36 + Number('0.' + a) * 1.4).toFixed(2)})`)
    .replace(/background:rgba\(0,\s*0,\s*0,\s*0?\.(\d+)\)/gi, 'background:rgba(255,255,255,0.40)')
    .replace(/border:1px solid rgba\(255,\s*255,\s*255,\s*0?\.\d+\)/gi, 'border:1px solid rgba(255,255,255,0.85)')
    .replace(/border:1\.5px solid rgba\(255,\s*255,\s*255,\s*0?\.\d+\)/gi, 'border:1.5px solid rgba(255,255,255,0.9)')
    .replace(/box-shadow:0 4px 14px rgba\(0,0,0,0\.16\)/g, 'box-shadow:0 10px 26px -12px rgba(60,50,30,0.30)');
}

function phone(small) {
  if (!small && typeof isBuildPhoneActive === 'function' && isBuildPhoneActive(S.studioSel)) {
    const info = computeBuildProgress(S.studioSel);
    setTimeout(() => ensureBuildClock(S.studioSel), 0);
    return renderBuildPhoneShell(S.studioSel, info);
  }
  const d = S.draft;
  const P = Object.assign({}, S.studio.presets[d.theme_preset]);
  if (d.primary_color) P.primaryColor = d.primary_color;
  if (d.secondary_color) P.secondaryColor = d.secondary_color;
  if (d.accent_color) P.accentColor = d.accent_color;
  if (d.background_color) P.backgroundColor = d.background_color;
  P.textColor = d.text_color || '#111827';
  const cur = S.studio.apps.find((x) => x.id === S.studioSel) || {};
  const k = cur.karats || S.studio.karats || {};
  const nodata = S.studio.price?.has_live === false;
  const r = P.cardRadius;
  const name = esc(d.app_name || 'Your app');
  const val = (v) => nodata || !v ? '—' : '₹' + Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const logo = d.logo_url ? `<img src="${esc(d.logo_url)}" style="width:100%;height:100%;object-fit:cover">` : esc(initials(d.app_name || 'G'));

  if (!small && S.phonePreviewTab === 'icon') {
    const iconContent = d.logo_url
      ? `<img src="${esc(d.logo_url)}" style="width:100%;height:100%;object-fit:cover">`
      : `<div style="width:100%;height:100%;background:linear-gradient(135deg,${P.primaryColor},${P.secondaryColor});color:#fff;font-size:20px;font-weight:800;display:flex;align-items:center;justify-content:center">${esc(initials(d.app_name || 'G'))}</div>`;

    return `<div class="phone" style="background:linear-gradient(180deg,#4a779d 0%,#28527a 100%);display:flex;flex-direction:column;justify-content:space-between;padding:16px 12px;position:relative;overflow:hidden;box-shadow:0 12px 36px rgba(0,0,0,0.3)">
      <div style="display:flex;justify-content:space-between;color:rgba(255,255,255,0.9);font-size:9.5px;font-weight:600;padding:0 4px">
        <span>16:50</span>
        <span>5G · 97%</span>
      </div>

      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:16px 6px;margin-top:20px;text-align:center">
        <div style="display:flex;flex-direction:column;align-items:center">
          <div style="width:44px;height:44px;border-radius:13px;background:#F8CB46;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(0,0,0,0.2)">
            <span style="font-size:9.5px;font-weight:900;color:#0C831F">blinkit</span>
          </div>
          <span style="font-size:9px;color:#fff;margin-top:4px;text-shadow:0 1px 2px rgba(0,0,0,0.6)">Blinkit</span>
        </div>

        <div style="display:flex;flex-direction:column;align-items:center">
          <div style="width:44px;height:44px;border-radius:13px;background:#25D366;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(0,0,0,0.2)">
            <span style="font-size:16px;color:#fff">💬</span>
          </div>
          <span style="font-size:9px;color:#fff;margin-top:4px;text-shadow:0 1px 2px rgba(0,0,0,0.6)">WhatsApp</span>
        </div>

        <div style="display:flex;flex-direction:column;align-items:center">
          <div style="width:44px;height:44px;border-radius:13px;background:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(0,0,0,0.2)">
            <span style="font-size:16px">📁</span>
          </div>
          <span style="font-size:9px;color:#fff;margin-top:4px;text-shadow:0 1px 2px rgba(0,0,0,0.6)">Files</span>
        </div>

        <div style="display:flex;flex-direction:column;align-items:center">
          <div style="width:44px;height:44px;border-radius:13px;background:#C8A04A;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(0,0,0,0.2);color:#064E3B;font-weight:800;font-size:13px">
            NG
          </div>
          <span style="font-size:9px;color:#fff;margin-top:4px;text-shadow:0 1px 2px rgba(0,0,0,0.6)">Nick Gold</span>
        </div>

        <!-- CURRENT JEWELLER APP ICON -->
        <div style="display:flex;flex-direction:column;align-items:center">
          <div style="width:44px;height:44px;border-radius:13px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.35);border:1.5px solid rgba(255,255,255,0.6)">
            ${iconContent}
          </div>
          <span style="font-size:9px;color:#fff;font-weight:700;margin-top:4px;text-shadow:0 1px 3px rgba(0,0,0,0.8);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:48px">${name}</span>
        </div>
      </div>

      <div style="margin-top:auto">
        <div style="background:rgba(255,255,255,0.85);backdrop-filter:blur(8px);border-radius:20px;padding:6px 12px;display:flex;align-items:center;gap:6px;box-shadow:0 2px 6px rgba(0,0,0,0.15)">
          <span style="color:#64748b;font-size:10px">🔍 Search apps</span>
        </div>
        <div style="display:flex;justify-content:space-around;color:rgba(255,255,255,0.7);font-size:11px;margin-top:10px">
          <span>|||</span><span>○</span><span>&lt;</span>
        </div>
      </div>
    </div>`;
  }

  if (!small && S.phonePreviewTab === 'splash') {
    if (d.splash_url) {
      return `<div class="phone" style="padding:0;overflow:hidden;background:#000;display:flex;align-items:center;justify-content:center;box-shadow:0 12px 36px rgba(0,0,0,0.3)">
        <img src="${esc(d.splash_url)}" style="width:100%;height:100%;object-fit:cover;display:block">
      </div>`;
    }
    return `<div class="phone" style="background:${P.accentColor};display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center;box-shadow:0 12px 36px rgba(0,0,0,0.3);position:relative">
      <div style="width:68px;height:68px;border-radius:16px;background:linear-gradient(135deg,${P.primaryColor},${P.secondaryColor});display:flex;align-items:center;justify-content:center;color:#fff;font-size:24px;font-weight:800;box-shadow:0 6px 18px rgba(0,0,0,0.25);margin-bottom:14px;overflow:hidden">
        ${logo}
      </div>
      <div style="font-size:17px;font-weight:800;color:#fff;letter-spacing:0.5px">${name}</div>
      <div style="font-size:10px;font-weight:600;color:${P.primaryColor};margin-top:5px;letter-spacing:1px">24K DIGITAL GOLD</div>
      <div style="position:absolute;bottom:16px;font-size:8px;color:rgba(255,255,255,0.4);letter-spacing:0.5px">POWERED BY VAULTRA GOLD</div>
    </div>`;
  }

  // ════════════════════════════════════════════════════════════════════════════
  // 3-LAYER SPATIAL LIQUID GLASS NATIVE iOS CUSTOMER APP PREVIEW (REAL UI/UX)
  // ════════════════════════════════════════════════════════════════════════════
  const th = getPhoneTheme(d, S.studio?.presets);
  const fnt = studioFont(d);
  const dispFF = `font-family:'${fnt.display}',Georgia,serif;`;
  const fmt2 = (v) => nodata || !v ? '—' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmt0 = (v) => nodata || !v ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 });

  const goldBuy = k['24K'] || S.studio.price?.buy || 12458.90;
  const silverBuy = cur.silver_buy || S.studio.price?.silver?.buy || 152.40;
  const k24 = fmt2(k['24K'] || goldBuy);
  const k22 = fmt2(k['22K'] || (goldBuy * 22 / 24));
  const k18 = fmt2(k['18K'] || (goldBuy * 18 / 24));
  const gPrice = fmt0(goldBuy);
  const sPrice = fmt2(silverBuy);

  const homeHtml = `<div class="phone ${small ? 'sm' : ''}" style="width:280px;height:575px;border-radius:38px;border:8px solid #16140F;box-shadow:0 22px 50px rgba(0,0,0,0.45);position:relative;display:flex;flex-direction:column;overflow:hidden;background:${th.bgGradient};font-family:'${fnt.body}',Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
    
    <!-- iPhone Dynamic Island -->
    <div style="position:absolute;top:6px;left:50%;transform:translateX(-50%);width:74px;height:18px;background:#000;border-radius:20px;z-index:20;display:flex;align-items:center;justify-content:space-between;padding:0 7px;box-shadow:0 1px 4px rgba(0,0,0,0.4)">
      <div style="width:7px;height:7px;border-radius:50%;background:#09090b;box-shadow:inset 0 0 2px rgba(255,255,255,0.4)"></div>
      <div style="width:5px;height:5px;border-radius:50%;background:#1e1b4b;opacity:0.7"></div>
    </div>

    <!-- iOS Status Bar -->
    <div style="display:flex;justify-content:space-between;align-items:center;color:rgba(255,255,255,0.92);font-size:9px;font-weight:700;padding:8px 14px 4px;z-index:15;position:relative">
      <span>9:41</span>
      <div style="display:flex;align-items:center;gap:4px">
        <span style="font-size:8px">5G</span>
        <span style="display:inline-block;width:15px;height:8px;border:1px solid rgba(255,255,255,0.8);border-radius:2.5px;padding:1px">
          <span style="display:block;height:100%;width:80%;background:#10B981;border-radius:1px"></span>
        </span>
      </div>
    </div>

    <!-- Scrollable Screen Body (Simulates Live Mobile App Scrolling) -->
    <div class="phone-screen-scroll" style="flex:1;overflow-y:auto;overflow-x:hidden;scrollbar-width:none;-ms-overflow-style:none;padding-bottom:54px;display:flex;flex-direction:column;gap:5px">
      
      <!-- Top Liquid Glass App Header (clean shop name on Home; logo is in side menu) -->
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 10px 4px;position:relative;z-index:10">
        <div style="display:flex;align-items:center;gap:7px;min-width:0">
          <div style="width:26px;height:26px;border-radius:9px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.22);display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;flex-shrink:0">☰</div>
          <div style="display:flex;flex-direction:column;line-height:1.15;min-width:0">
            <b style="font-size:12px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:128px;${dispFF}">${name}</b>
            <span style="font-size:6.5px;color:${th.primary};font-weight:700;letter-spacing:0.5px">24K 999.0 DIGITAL GOLD</span>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:4px">
          <div style="background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.22);border-radius:16px;padding:2.5px 6px;display:flex;align-items:center;gap:3px;font-size:7.5px;color:#fff;font-weight:700">
            <span style="color:${th.primary}">🪙</span> 0.00g
          </div>
          <div style="width:24px;height:24px;border-radius:50%;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.22);display:flex;align-items:center;justify-content:center;position:relative;font-size:9.5px;color:#fff">
            🔔
            <span style="position:absolute;top:3px;right:3px;width:4px;height:4px;border-radius:50%;background:#EF4444"></span>
          </div>
        </div>
      </div>

      <!-- Live Ticker Capsule -->
      <div style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.18);border-radius:20px;padding:3px 9px;margin:2px 10px 4px;display:flex;align-items:center;justify-content:space-between;font-size:7.5px;color:#fff">
        <div style="display:flex;align-items:center;gap:3px">
          <span style="width:5px;height:5px;border-radius:50%;background:#10B981;box-shadow:0 0 6px #10B981"></span>
          <span style="font-weight:800;letter-spacing:0.4px">LIVE TICKER</span>
        </div>
        <div style="display:flex;gap:6px;font-size:7.5px">
          <span>Gold 24K: <b>₹${gPrice}</b> <span style="color:#10B981">▲0.8%</span></span>
          <span style="opacity:0.35">|</span>
          <span>Silver: <b>₹${sPrice}</b> <span style="color:#10B981">▲1.2%</span></span>
        </div>
      </div>

      <!-- 3-Layer Spatial Glass Rate & Quick Action Card (Core Mobile UI Component) -->
      <div style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.20);border-radius:20px;padding:8px;margin:3px 10px;box-shadow:0 4px 14px rgba(0,0,0,0.16)">
        <div style="display:flex;gap:6px">
          <!-- Gold 24K Card -->
          <div style="flex:1;background:rgba(0,0,0,0.24);border:1px solid rgba(255,255,255,0.18);border-radius:13px;padding:7px;display:flex;flex-direction:column;justify-content:space-between">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <div style="display:flex;align-items:center;gap:3px">
                <span style="width:4px;height:4px;border-radius:50%;background:#fff"></span>
                <span style="font-size:7px;color:#fff;font-weight:800;letter-spacing:0.4px">GOLD 24K</span>
              </div>
              <span style="font-size:7px;color:#10B981;font-weight:800">▲0.8%</span>
            </div>
            <div style="font-size:12px;font-weight:900;color:#fff;margin:4px 0 6px;${dispFF}">
              ₹${gPrice}<span style="font-size:7.5px;font-weight:500;opacity:0.75">/g</span>
            </div>
            <div style="background:linear-gradient(135deg,${th.primary},${th.secondary});color:#fff;border-radius:10px;text-align:center;font-size:7.5px;font-weight:800;padding:3.5px 5px;box-shadow:0 2px 6px rgba(0,0,0,0.2)">
              Buy Gold →
            </div>
          </div>
          <!-- Silver 999 Card -->
          <div style="flex:1;background:rgba(0,0,0,0.24);border:1px solid rgba(255,255,255,0.18);border-radius:13px;padding:7px;display:flex;flex-direction:column;justify-content:space-between">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <div style="display:flex;align-items:center;gap:3px">
                <span style="width:4px;height:4px;border-radius:50%;background:#fff"></span>
                <span style="font-size:7px;color:#cbd5e1;font-weight:800;letter-spacing:0.4px">SILVER 999</span>
              </div>
              <span style="font-size:7px;color:#10B981;font-weight:800">▲1.2%</span>
            </div>
            <div style="font-size:12px;font-weight:900;color:#fff;margin:4px 0 6px;${dispFF}">
              ₹${sPrice}<span style="font-size:7.5px;font-weight:500;opacity:0.75">/g</span>
            </div>
            <div style="background:rgba(255,255,255,0.12);color:#fff;border:1px solid rgba(255,255,255,0.25);border-radius:10px;text-align:center;font-size:7.5px;font-weight:800;padding:3.5px 5px">
              Buy Silver →
            </div>
          </div>
        </div>

        <!-- 4 Squircle Quick Action Tiles -->
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin-top:7px">
          <div style="background:rgba(212,175,55,0.18);border:1px solid rgba(212,175,55,0.5);border-radius:11px;padding:5px 2px;text-align:center;color:#fff">
            <div style="font-size:11px;line-height:1">🪙</div>
            <div style="font-size:7px;font-weight:800;margin-top:2px">Buy</div>
          </div>
          <div style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.22);border-radius:11px;padding:5px 2px;text-align:center;color:#fff">
            <div style="font-size:11px;line-height:1">🔄</div>
            <div style="font-size:7px;font-weight:700;margin-top:2px;opacity:0.9">SIP</div>
          </div>
          <div style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.22);border-radius:11px;padding:5px 2px;text-align:center;color:#fff">
            <div style="font-size:11px;line-height:1">🏛️</div>
            <div style="font-size:7px;font-weight:700;margin-top:2px;opacity:0.9">Vault</div>
          </div>
          <div style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.22);border-radius:11px;padding:5px 2px;text-align:center;color:#fff">
            <div style="font-size:11px;line-height:1">🏪</div>
            <div style="font-size:7px;font-weight:700;margin-top:2px;opacity:0.9">Store</div>
          </div>
        </div>
      </div>

      <!-- Festive Offer Promo Banner -->
      <div style="background:linear-gradient(135deg,rgba(255,255,255,0.13) 0%,rgba(255,255,255,0.05) 100%);border:1px solid rgba(255,255,255,0.24);border-radius:14px;padding:7px 9px;margin:2px 10px;display:flex;align-items:center;justify-content:space-between;color:#fff">
        <div>
          <div style="font-size:6.5px;color:${th.primary};font-weight:800;letter-spacing:0.5px">FESTIVE GOLD DHAMAKA</div>
          <div style="font-size:9px;font-weight:800;line-height:1.2">0% Making on Gold Coins</div>
          <div style="font-size:7px;opacity:0.8;margin-top:1px">Start Auto SIP from ₹100/day</div>
        </div>
        <div style="background:linear-gradient(135deg,${th.primary},${th.secondary});color:#fff;border-radius:7px;font-size:7.5px;font-weight:800;padding:3.5px 7px;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.25)">
          Explore →
        </div>
      </div>

      <!-- Hallmarked Karat Rates Card -->
      <div style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.18);border-radius:14px;padding:7px 9px;margin:2px 10px;font-size:7.5px;color:#fff">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px">
          <span style="font-weight:800;color:${th.primary};letter-spacing:0.4px">LIVE KARAT RATES</span>
          <span style="font-size:6.5px;color:#10B981;font-weight:700">● 100% HALLMARKED</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:2.5px">
          <div style="display:flex;justify-content:space-between;padding:1.5px 0;border-bottom:1px solid rgba(255,255,255,0.08)">
            <span style="opacity:0.85">Gold 24K (999.0 Purity)</span>
            <b>₹${k24} /g</b>
          </div>
          <div style="display:flex;justify-content:space-between;padding:1.5px 0;border-bottom:1px solid rgba(255,255,255,0.08)">
            <span style="opacity:0.85">Gold 22K (916 Jewellery)</span>
            <b>₹${k22} /g</b>
          </div>
          <div style="display:flex;justify-content:space-between;padding:1.5px 0;border-bottom:1px solid rgba(255,255,255,0.08)">
            <span style="opacity:0.85">Gold 18K (750 Diamond)</span>
            <b>₹${k18} /g</b>
          </div>
          <div style="display:flex;justify-content:space-between;padding:1.5px 0">
            <span style="opacity:0.85">Silver 999 (Fine Silver)</span>
            <b>₹${sPrice} /g</b>
          </div>
        </div>
      </div>

      <!-- Instant Buy Widget -->
      <div style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.22);border-radius:15px;padding:8px 9px;margin:3px 10px;color:#fff">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px">
          <span style="font-size:9px;font-weight:800">Instant Buy 24K Gold</span>
          <span style="font-size:6.5px;color:${th.primary};background:rgba(255,255,255,0.09);padding:1.5px 5px;border-radius:8px">🔒 5-Min Price Lock</span>
        </div>
        <!-- Toggle -->
        <div style="display:flex;background:rgba(0,0,0,0.25);border-radius:16px;padding:2px;margin-bottom:5px">
          <div style="flex:1;background:rgba(255,255,255,0.18);border-radius:14px;text-align:center;font-size:7px;font-weight:800;padding:2.5px;color:#fff">₹ In Rupees</div>
          <div style="flex:1;text-align:center;font-size:7px;font-weight:600;padding:2.5px;color:rgba(255,255,255,0.6)">gm In Grams</div>
        </div>
        <!-- Chips -->
        <div style="display:flex;gap:3.5px;margin-bottom:5px">
          <div style="flex:1;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.2);border-radius:7px;padding:2.5px 0;text-align:center;font-size:7px;color:rgba(255,255,255,0.85)">₹500</div>
          <div style="flex:1;background:rgba(212,175,55,0.22);border:1px solid ${th.primary};border-radius:7px;padding:2.5px 0;text-align:center;font-size:7px;font-weight:800;color:#fff">₹1,000</div>
          <div style="flex:1;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.2);border-radius:7px;padding:2.5px 0;text-align:center;font-size:7px;color:rgba(255,255,255,0.85)">₹2,000</div>
          <div style="flex:1;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.2);border-radius:7px;padding:2.5px 0;text-align:center;font-size:7px;color:rgba(255,255,255,0.85)">₹5,000</div>
        </div>
        <!-- Amount Box -->
        <div style="background:rgba(0,0,0,0.32);border:1px solid rgba(255,255,255,0.2);border-radius:9px;padding:4.5px 7px;display:flex;justify-content:space-between;align-items:center;margin-bottom:3px">
          <span style="font-size:10.5px;font-weight:900;color:#fff;${dispFF}">₹ 1,000</span>
          <span style="font-size:7px;color:#94A3B8">Est: ~0.0802 gm</span>
        </div>
        <div style="font-size:6px;color:rgba(255,255,255,0.65);text-align:right;margin-bottom:5px">Incl. 3% GST · 100% Insured IDBI Trusteeship</div>
        <div style="background:linear-gradient(135deg,${th.primary},${th.secondary});color:#fff;border-radius:10px;padding:6px;text-align:center;font-size:8.5px;font-weight:800;letter-spacing:0.3px;box-shadow:0 3px 10px rgba(0,0,0,0.3)">
          Proceed to Buy →
        </div>
      </div>

      <!-- Categories Row -->
      <div style="padding:3px 10px;margin-bottom:3px">
        <div style="font-size:7px;font-weight:800;color:rgba(255,255,255,0.7);letter-spacing:0.4px;margin-bottom:4px">SHOP BY CATEGORY</div>
        <div style="display:flex;gap:5px">
          <div style="flex:1;text-align:center">
            <div style="height:32px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.22);border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:13px">💍</div>
            <div style="font-size:6.5px;color:rgba(255,255,255,0.85);margin-top:2px">Rings</div>
          </div>
          <div style="flex:1;text-align:center">
            <div style="height:32px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.22);border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:13px">⭕</div>
            <div style="font-size:6.5px;color:rgba(255,255,255,0.85);margin-top:2px">Bangles</div>
          </div>
          <div style="flex:1;text-align:center">
            <div style="height:32px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.22);border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:13px">⛓️</div>
            <div style="font-size:6.5px;color:rgba(255,255,255,0.85);margin-top:2px">Chains</div>
          </div>
          <div style="flex:1;text-align:center">
            <div style="height:32px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.22);border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:13px">🪙</div>
            <div style="font-size:6.5px;color:rgba(255,255,255,0.85);margin-top:2px">Coins</div>
          </div>
        </div>
      </div>

      <!-- Auto SIP Banner -->
      <div style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.18);border-radius:12px;padding:6px 9px;margin:2px 10px 10px;display:flex;align-items:center;justify-content:space-between">
        <div>
          <div style="font-size:6.5px;color:${th.primary};font-weight:800">DAILY GOLD SIP</div>
          <div style="font-size:8px;font-weight:800;color:#fff">Save daily from ₹100</div>
        </div>
        <span style="font-size:11px;color:#fff">→</span>
      </div>
    </div>

    <!-- Pinned Floating Glass Tab Bar -->
    <div style="position:absolute;bottom:6px;left:8px;right:8px;height:40px;background:rgba(255,255,255,0.12);backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);border:1px solid rgba(255,255,255,0.28);border-radius:24px;display:flex;align-items:center;justify-content:space-around;padding:0 3px;z-index:25;box-shadow:0 6px 20px rgba(0,0,0,0.35)">
      <div style="display:flex;flex-direction:column;align-items:center;color:#fff">
        <span style="font-size:11px">🏠</span>
        <span style="font-size:6px;font-weight:800;color:${th.primary}">Home</span>
      </div>
      <div style="display:flex;flex-direction:column;align-items:center;color:rgba(255,255,255,0.7)">
        <span style="font-size:11px">🏛️</span>
        <span style="font-size:6px;font-weight:600">Vault</span>
      </div>
      <div style="display:flex;flex-direction:column;align-items:center;color:rgba(255,255,255,0.7)">
        <span style="font-size:11px">💎</span>
        <span style="font-size:6px;font-weight:600">Jewellery</span>
      </div>
      <div style="display:flex;flex-direction:column;align-items:center;color:rgba(255,255,255,0.7)">
        <span style="font-size:11px">🔄</span>
        <span style="font-size:6px;font-weight:600">SIP</span>
      </div>
      <div style="display:flex;flex-direction:column;align-items:center;color:rgba(255,255,255,0.7)">
        <span style="font-size:11px">👤</span>
        <span style="font-size:6px;font-weight:600">Profile</span>
      </div>
    </div>
    <!-- iOS Home Indicator -->
    <div style="position:absolute;bottom:2px;left:50%;transform:translateX(-50%);width:70px;height:3px;background:rgba(255,255,255,0.6);border-radius:99px;z-index:30"></div>
  </div>`;
  return applyPreviewTone(homeHtml, th);
}


function stepper(a) {
  const st = S.studio.statuses; const cur = st.findIndex((s) => s.key === a.app_status);
  return `<div class="stepper">${st.map((s, i) => `<div class="step ${i < cur ? 'done' : i === cur ? 'on' : ''}"><span>${i < cur ? '✓' : i + 1}</span><b>${s.label}</b></div>`).join('')}</div>`;
}

S.studioStep = S.studioStep || 1;
function setStudioStep(step) {
  S.studioStep = step;
  render();
  if (step === 5 && S.studioSel) {
    checkBuildStatus(S.studioSel);
    loadSigning(S.studioSel);
    loadWebApp(S.studioSel);
    ensureBuildClock(S.studioSel);
  }
}
async function studioSaveAndNext(nextStep) {
  const b = document.getElementById('studio-save'); if (b) b.disabled = true;
  try {
    const r = await api('/master/app-studio/' + S.studioSel, { method: 'PUT', body: S.draft });
    S.studio.apps = S.studio.apps.map((x) => x.id === r.id ? r : x);
    pickDraft();
    toast('Step details saved successfully!');
    if (nextStep) S.studioStep = nextStep;
    render();
  } catch (e) {
    toast(e.message, true);
    if (b) b.disabled = false;
  }
}

function vStudio() {
  const head = ph('App Studio — Multi-Tenant App Builder', 'Guided 5-step wizard to brand, configure, domain-link and compile native Android (.APK / .AAB) and iOS apps per jeweller.');
  const s = S.studio; if (!s) return head + loading;
  if (!s.apps.length) return head + '<div class="card"><div class="empty"><b>No shops yet. Go to Shops -> Onboard Shop to add your first jeweller.</b></div></div>';
  const a = s.apps.find((x) => x.id === S.studioSel); const d = S.draft;
  if (!a || !d) return head + '<div class="card"><div class="empty"><b>Select a shop to begin</b></div></div>';

  const label = Object.fromEntries(s.statuses.map((x) => [x.key, x.label]));
  const list = `<div class="card studio-list" style="margin-bottom:14px"><div style="padding:10px 14px;font-size:12px;font-weight:700;color:#64748b;border-bottom:1px solid #e2e8f0">SELECT JEWELLER STORE</div>${s.apps.map((x) => `<button class="studio-item ${x.id === S.studioSel ? 'on' : ''}" onclick="studioSelect('${x.id}')" data-testid="studio-shop-${x.id}">
      <div><b>${esc(x.app_name || x.business_name)}</b><div class="sub">${esc(x.business_name)}${x.city ? ' · ' + esc(x.city) : ''}</div></div>
      <span class="badge ${x.app_status === 'live' ? 'green' : x.app_status === 'details_pending' ? 'amber' : 'gold'}">${label[x.app_status] || x.app_status}</span></button>`).join('')}</div>`;

  const cnameTarget = s.cname_target || window.location.hostname || 'master.vaultragold.com';
  const serverIp = s.server_ip || '13.233.54.98';

  const wizardTabs = `<div style="display:flex;gap:6px;margin-bottom:14px;background:#f8fafc;padding:6px;border-radius:10px;border:1px solid #e2e8f0;overflow-x:auto">
    <button class="btn ${S.studioStep === 1 ? 'primary' : 'ghost'}" onclick="setStudioStep(1)" style="flex:1;min-width:130px;font-size:12px;padding:8px 10px">
      <b>1. Store Identity</b>
    </button>
    <button class="btn ${S.studioStep === 2 ? 'primary' : 'ghost'}" onclick="setStudioStep(2)" style="flex:1;min-width:130px;font-size:12px;padding:8px 10px">
      <b>2. Theme & Visuals</b>
    </button>
    <button class="btn ${S.studioStep === 3 ? 'primary' : 'ghost'}" onclick="setStudioStep(3)" style="flex:1;min-width:130px;font-size:12px;padding:8px 10px">
      <b>3. Rates & Margins</b>
    </button>
    <button class="btn ${S.studioStep === 4 ? 'primary' : 'ghost'}" onclick="setStudioStep(4)" style="flex:1;min-width:150px;font-size:12px;padding:8px 10px">
      <b>4. Custom Subdomain & Shop Panel</b>
    </button>
    <button class="btn ${S.studioStep === 5 ? 'primary' : 'ghost'}" onclick="setStudioStep(5)" style="flex:1;min-width:150px;font-size:12px;padding:8px 10px">
      <b>5. Cloud Build & Publish</b>
    </button>
  </div>`;

  let stepContent = '';

  if (S.studioStep === 1) {
    stepContent = `<div class="card pad">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <h3 class="card-t" style="margin:0">Step 1: Store & App Identity</h3>
        <span class="badge">Basic Details</span>
      </div>
      <p class="sub" style="margin-top:0;margin-bottom:14px">Set the public app name, Play Store / App Store bundle ID, support contacts and store listing.</p>
      
      <div class="field"><label>App Name (shown under app icon on customer phone) *</label><input class="input" id="st_name" maxlength="30" value="${esc(d.app_name)}" oninput="dset('app_name',this.value)"></div>
      <div class="field"><label>App ID / Package Name *</label><input class="input" id="st_bundle" value="${esc(d.bundle_id)}" oninput="dset('bundle_id',this.value.toLowerCase())"><div class="hint">e.g. in.vaultra.${esc(a.business_name.split(' ')[0].toLowerCase())} • Used for Play Store and App Store publishing • cannot change after publish</div></div>
      
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px;margin-bottom:16px">
        <h4 style="margin:0 0 10px 0;font-size:13px;color:#0f172a;display:flex;align-items:center;gap:6px">
          <span>🎨 App Icon & Splash Screen Dimensions</span>
          <span class="badge blue">Store & Launcher Compliant</span>
        </h4>
        
        <div class="grid g2">
          <!-- App Icon Box -->
          <div style="background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:12px;display:flex;flex-direction:column;justify-content:space-between">
            <div>
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                <label style="font-weight:700;font-size:12px;color:#0f172a">App Icon (Adaptive Squircle & iOS)</label>
                <span class="badge gold" style="font-size:10px">1024 x 1024 px</span>
              </div>
              <div style="font-size:11px;color:#64748b;line-height:1.45;margin-bottom:10px">
                • <b>Exact Size:</b> 1024×1024 px (Square 1:1 PNG)<br>
                • <b>Safe Zone:</b> Keep main emblem & text inside central <b>60% (~620px circle)</b> so Samsung squircle, Pixel circle & iOS rounded corners never touch or clip the logo edges.<br>
                • <b>Style:</b> Full-bleed brand background or transparent emblem.
              </div>
            </div>
            <div>
              <input type="file" accept="image/png,image/jpeg,image/webp" onchange="studioUpload(this,'logo_url')" id="st_logo">
              ${d.logo_url ? `
                <div style="margin-top:10px;display:flex;align-items:center;gap:10px;background:#f1f5f9;padding:8px;border-radius:8px">
                  <div style="width:42px;height:42px;border-radius:11px;background:#1e293b;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,0.18);overflow:hidden">
                    <img src="${esc(d.logo_url)}" style="width:100%;height:100%;object-fit:cover">
                  </div>
                  <div>
                    <span class="badge green" style="font-size:10.5px">✓ 1024×1024 Icon Configured</span>
                    <div style="font-size:10px;color:#475569;margin-top:2px">Adaptive safe zone auto-scaled (never clipped)</div>
                  </div>
                </div>` : '<div class="hint" style="margin-top:6px">Fallback: Branded initial badge with luxury gradient</div>'}
            </div>
          </div>

          <!-- Splash Screen Box -->
          <div style="background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:12px;display:flex;flex-direction:column;justify-content:space-between">
            <div>
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                <label style="font-weight:700;font-size:12px;color:#0f172a">Launch Splash Screen</label>
                <span class="badge gold" style="font-size:10px">1080 x 1920 px poster</span>
              </div>
              <div style="font-size:11px;color:#64748b;line-height:1.45;margin-bottom:10px">
                • <b>Full-screen poster (recommended):</b> upload a 1080×1920 px (9:16) image. The app shows it edge to edge exactly like the preview on the right.<br>
                • Keep logo and text inside the middle area (about 15% margin from every edge) - different phones crop the edges slightly.<br>
                • Any splash image you upload is shown <b>full screen</b> - there is no small logo splash before it (the phone only shows the poster's background colour for a split second while the app starts).<br>
                • <b>Auto-Fallback:</b> If omitted, your App Icon is automatically used on luxury theme background.
              </div>
            </div>
            <div>
              <input type="file" accept="image/png,image/jpeg,image/webp" onchange="studioUpload(this,'splash_url')" id="st_splash">
              ${d.splash_url ? `
                <div style="margin-top:10px;display:flex;align-items:center;gap:10px;background:#f1f5f9;padding:8px;border-radius:8px">
                  <div style="width:36px;height:36px;border-radius:9px;background:#1e293b;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,0.18);overflow:hidden">
                    <img src="${esc(d.splash_url)}" style="width:100%;height:100%;object-fit:cover">
                  </div>
                  <div>
                    <span class="badge green" style="font-size:10.5px">✓ Splash Screen Configured</span>
                    <div style="font-size:10px;color:#475569;margin-top:2px">Seamless full-bleed launch display</div>
                  </div>
                </div>` : '<div class="hint" style="margin-top:6px">Fallback: Auto-generated luxury splash screen</div>'}
            </div>
          </div>
        </div>
      </div>
      
      <div class="grid g3">
        <div class="field"><label>App Release Version <span class="sub" style="font-weight:400">· build #${Number((S.studio.apps.find((x) => x.id === S.studioSel) || {}).app_build_number || 0) + 1} next</span></label><input class="input" value="${esc(d.app_version)}" placeholder="1.0.0" oninput="dset('app_version',this.value)">
          <div class="hint">Bump (1.0.1 …) before each public release. The build number (versionCode) increases automatically on every cloud build.</div></div>
        <div class="field"><label>Customer Support Email *</label><input class="input" type="email" data-fmt="email" placeholder="support@yourstore.com" value="${esc(d.support_email)}" oninput="dset('support_email',this.value)"></div>
        <div class="field"><label>Store account key</label><input class="input" maxlength="40" placeholder="e.g. SHARMA (blank = Vaultra default)" value="${esc(d.store_creds_key || '')}" oninput="dset('store_creds_key',this.value.toUpperCase().replace(/[^A-Z0-9_]/g,''))">
          <div class="hint">Suffix of the GitHub secrets that hold THIS jeweller's Play Console / App Store Connect credentials (ANDROID_KEYSTORE_BASE64_<b>KEY</b>, PLAY_SERVICE_ACCOUNT_JSON_<b>KEY</b>, APPLE_TEAM_ID_<b>KEY</b>, ASC_KEY_ID_<b>KEY</b> …). Apple &amp; Google require each jeweller's app to be published from the jeweller's own developer account.</div></div>
      </div>

      <div style="margin-top:16px;padding-top:16px;border-top:1px solid #e2e8f0">
        <h4 style="margin:0 0 4px 0;font-size:13.5px">📍 Store Locator (shown in the app)</h4>
        <div class="sub" style="margin-bottom:10px">Address comes from the shop profile${S.studio.apps.find((x) => x.id === S.studioSel)?.address ? ': <b>' + esc(S.studio.apps.find((x) => x.id === S.studioSel).address) + '</b>' : ''}. Add map pin (optional) for exact directions.</div>
        <div class="grid g3">
          <div class="field"><label>Latitude</label><input class="input" id="st_lat" type="number" step="0.000001" value="${d.store_lat ?? ''}" placeholder="23.0225" oninput="dset('store_lat',this.value === '' ? null : Number(this.value))"></div>
          <div class="field"><label>Longitude</label><input class="input" id="st_lng" type="number" step="0.000001" value="${d.store_lng ?? ''}" placeholder="72.5714" oninput="dset('store_lng',this.value === '' ? null : Number(this.value))"></div>
          <div class="field"><label>Store Timings</label><input class="input" id="st_hours" maxlength="120" value="${esc(d.store_hours)}" placeholder="10:00 AM – 8:00 PM (Mon–Sat)" oninput="dset('store_hours',this.value)"></div>
        </div>
      </div>

      <div style="margin-top:16px;padding-top:16px;border-top:1px solid #e2e8f0">
        <h4 style="margin:0 0 10px 0;font-size:13.5px">Store Listing (Google Play & Apple App Store)</h4>
        <div class="field"><label>Short Description (80 chars max for Play Store listing)</label><input class="input" maxlength="80" value="${esc(d.store_short)}" oninput="dset('store_short',this.value)"></div>
        <div class="field"><label>Full Store Description</label><textarea class="input" rows="5" oninput="dset('store_long',this.value)">${esc(d.store_long)}</textarea></div>
        <div class="field"><label>Search Keywords (comma-separated)</label><input class="input" maxlength="100" value="${esc(d.store_keywords)}" oninput="dset('store_keywords',this.value)"></div>
      </div>

      <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:18px;padding-top:14px;border-top:1px solid #e2e8f0">
        <button class="btn primary" onclick="studioSaveAndNext(2)" id="studio-save">Save Details & Next: Theme & Visuals →</button>
      </div>
    </div>`;
  } else if (S.studioStep === 2) {
    const setPreset = (key) => {
      d.theme_preset = key;
      const curP = s.presets[key];
      if (curP) {
        d.primary_color = curP.primaryColor;
        d.secondary_color = curP.secondaryColor;
        d.accent_color = curP.accentColor;
      }
      render();
    };

    const themeBtn = ([key, P]) => {
      const pv = getPhoneTheme({ theme_preset: key, primary_color: P.primaryColor, secondary_color: P.secondaryColor, accent_color: P.accentColor, background_color: P.backgroundColor }, s.presets);
      return `<button class="theme-opt ${d.theme_preset === key ? 'on' : ''}" onclick="studioPickPreset('${key}')" data-testid="theme-${key}">
      <div class="sw">${P.style === 'glass'
        ? `<i style="background:linear-gradient(160deg,${P.glass.light[0]},${P.glass.light[2]});width:30px" title="Light mode"></i><i style="background:linear-gradient(160deg,${P.glass.dark[0]},${P.glass.dark[2]});width:30px" title="Dark mode"></i><i style="background:${P.glass.accent}"></i>`
        : `<i style="background:${pv.bgGradient};width:34px" title="App background"></i>${[P.primaryColor, P.secondaryColor, P.accentColor].map((c) => `<i style="background:${c}"></i>`).join('')}`}</div><b>${P.label}</b><span>${P.style === 'glass' ? 'Light frosted glass · dark slate glass' : `Radius ${P.cardRadius} · ${P.homeLayout.slice(0, 3).map((x) => SECTION_LABEL[x]).join(' → ')}`}</span></button>`;
    };
    const groups = {};
    Object.entries(s.presets).forEach(([key, P]) => { const g = P.group || 'Royal Velvet (dark)'; (groups[g] = groups[g] || []).push([key, P]); });
    const groupOrder = ['Light & Premium Glass', 'Royal Velvet (dark)'];
    const themes = Object.keys(groups).sort((x, y) => groupOrder.indexOf(x) - groupOrder.indexOf(y)).map((g) => `<div style="grid-column:1/-1;margin:${g === groupOrder[0] ? 0 : 10}px 0 2px;font-weight:700;font-size:12.5px;color:#334155">${g === 'Light & Premium Glass' ? '✨ Light & Premium Glass <span class="sub" style="font-weight:400">— frosted light glass with black text, slate glass with white text in dark mode</span>' : '👑 Royal Velvet (dark) <span class="sub" style="font-weight:400">— deep velvet with champagne gold</span>'}</div>${groups[g].map(themeBtn).join('')}`).join('');

    const fcat = s.fonts || {}, flib = fcat.fonts || {}, fpairs = fcat.pairs || {};
    const [curBody, curDisp] = studioFontIds(d);
    const fontOpts = (cur) => { const by = {}; Object.entries(flib).forEach(([id, f]) => { (by[f.group] = by[f.group] || []).push([id, f]); });
      return Object.entries(by).map(([g, list]) => `<optgroup label="${esc(g)}">${list.map(([id, f]) => `<option value="${id}" ${id === cur ? 'selected' : ''} style="font-family:'${f.name}'">${esc(f.name)}</option>`).join('')}</optgroup>`).join(''); };
    const curPair = Object.entries(fpairs).find(([, p]) => p.body === curBody && p.display === curDisp);
    const fontCards = `<div class="grid g3" style="align-items:end">
        <div class="field"><label>Body font (all text)</label><select class="select" id="st_font_body" onchange="studioPickFontPart('body',this.value)" data-testid="font-body">${fontOpts(curBody)}</select></div>
        <div class="field"><label>Heading font (prices &amp; titles)</label><select class="select" id="st_font_disp" onchange="studioPickFontPart('display',this.value)" data-testid="font-display">${fontOpts(curDisp)}</select></div>
        <div class="field"><label>Ready pairing</label><select class="select" onchange="if(this.value)studioPickFont(this.value)" data-testid="font-pair"><option value="">— choose a pairing —</option>${Object.entries(fpairs).map(([k, p]) => `<option value="${k}" ${curPair && curPair[0] === k ? 'selected' : ''}>${p.custom ? '★ ' : ''}${esc(p.label)} · ${esc((flib[p.body] || {}).name || '')} + ${esc((flib[p.display] || {}).name || '')}</option>`).join('')}</select></div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px">
        ${curPair ? (curPair[1].custom
          ? `<span class="sub">★ Your own pairing “${esc(curPair[1].label)}”</span><button class="btn sm" onclick="studioDeletePair('${esc(curPair[0])}')" data-testid="font-pair-delete">Remove from list</button>`
          : `<span class="sub">This combination is the ready pairing “${esc(curPair[1].label)}”.</span>`)
          : `<span class="sub">Like this combination? Keep it for other jewellers too:</span><button class="btn sm primary" onclick="studioSavePair()" data-testid="font-pair-save">★ Save as my Ready Pair</button>`}
      </div>
      <div class="field" style="margin-top:12px"><label>Text size in the app · <b>${Math.round((d.font_scale || 1) * 100)}%</b></label>
        <div style="display:flex;gap:6px;flex-wrap:wrap">${[[0.9, 'Small'], [1, 'Normal'], [1.08, 'Large'], [1.15, 'Extra large']].map(([v, l]) => `<button class="btn sm ${Math.abs((d.font_scale || 1) - v) < 0.005 ? 'primary' : ''}" onclick="studioFontScale(${v})" data-testid="font-scale-${v}">${l}</button>`).join('')}
          <input type="range" min="0.85" max="1.25" step="0.01" value="${d.font_scale || 1}" onchange="studioFontScale(this.value)" style="flex:1;min-width:140px" data-testid="font-scale-range"></div>
        <div class="hint" style="font-size:10.5px;color:#64748b;margin-top:3px">Applies to all text in this jeweller's app. Customers get it the next time they open the app — no new build.</div></div>
      <div style="margin-top:10px;padding:14px;border:1px solid #e2e8f0;border-radius:12px;background:#fff">
        <div style="font-family:'${(flib[curDisp] || {}).name}',Georgia,serif;font-size:${Math.round(26 * (d.font_scale || 1))}px;font-weight:700;line-height:1.15">₹12,537.00 <span style="font-size:${Math.round(15 * (d.font_scale || 1))}px">Gold 24K</span></div>
        <div style="font-family:'${(flib[curBody] || {}).name}',sans-serif;font-size:${Math.round(14 * (d.font_scale || 1) * 10) / 10}px;margin-top:4px;color:#334155">Buy 24K digital gold from ₹100 · BIS Hallmarked jewellery · Auto SIP every month</div>
      </div>`;

    const presetP = s.presets[d.theme_preset] || {};
    const activePrimary = d.primary_color || presetP.primaryColor;
    const activeSecondary = d.secondary_color || presetP.secondaryColor;
    const activeAccent = d.accent_color || presetP.accentColor;
    const activeBg = d.background_color || presetP.backgroundColor;
    const activeText = _HEX6.test(d.text_color || '') ? d.text_color : '#FFFFFF';
    const colorField = (key, label, val, hint) => `<div class="field"><label>${label}</label>
            <div style="display:flex;gap:8px;align-items:center">
              <input type="color" id="st_pick_${key}" value="${esc(val)}" oninput="studioColor('${key}',this.value)" style="width:40px;height:38px;padding:2px;border-radius:6px;cursor:pointer">
              <input class="input" id="st_hex_${key}" value="${esc(val)}" maxlength="7" spellcheck="false" oninput="studioColor('${key}',this.value)" onblur="studioColorBlur('${key}')" style="flex:1;font-family:ui-monospace,monospace;text-transform:uppercase">
            </div>
            <div class="hint" style="font-size:10.5px;color:#64748b;margin-top:3px">${hint}</div>
            <div class="hint" id="st_note_${key}" style="font-size:10.5px;margin-top:2px">${studioColorNote(key)}</div>
          </div>`;

    stepContent = `<div class="card pad">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <h3 class="card-t" style="margin:0">Step 2: Theme, Colours & Fonts</h3>
        <span class="badge gold">Branding</span>
      </div>
      <p class="sub" style="margin-top:0;margin-bottom:14px">Pick a preset, then fine-tune colours and the font style. The phone on the right shows exactly what customers will see — it updates as you type or drag the colour picker.</p>

      <div style="margin-bottom:16px"><label style="font-weight:700;font-size:12.5px;color:#334155">1. Luxury Preset</label>
        <div class="themes" style="margin-top:8px">${themes}</div>
      </div>

      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px;margin-top:14px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap">
          <h4 style="margin:0;font-size:13px;color:#0f172a">2. 🎨 Custom Colours (optional)</h4>
          <button class="btn sm" onclick="studioPickPreset('${esc(d.theme_preset)}')" title="Put back this preset's colours">↺ Reset to preset colours</button>
        </div>
        <div class="grid g3">
          ${colorField('primary_color', 'Primary Brand Colour', activePrimary, 'Main buttons & highlights. A non-gold colour (wine, emerald…) also sets the background tone.')}
          ${colorField('secondary_color', 'Secondary Colour', activeSecondary, 'Gradients & badges. Used for the background tone when the primary is a gold shade.')}
          ${colorField('accent_color', 'Accent Colour', activeAccent, 'Backup tone for the background when both colours above are gold.')}
          ${colorField('background_color', 'App Background Colour', activeBg, 'Change it to choose the background tone yourself. The app keeps it deep & rich so text stays readable.')}
          ${colorField('text_color', 'Text Colour', activeText, 'Light shades only (white, ivory, cream, champagne).')}
          ${presetP.style === 'glass' ? '' : colorField('button_color', 'Button Colour', _HEX6.test(d.button_color || '') ? d.button_color : '#D9BC7A', 'Main buttons, icons and rate numbers. Leave it (or press Reset) for the champagne gold of the theme. The app keeps it bright enough to read on the dark background.')}
        </div>
      </div>

      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px;margin-top:14px">
        <h4 style="margin:0 0 4px 0;font-size:13px;color:#0f172a">3. 🔤 Fonts</h4>
        <div class="sub" style="margin-bottom:10px">36 fonts — pick any body font and any heading font (or a ready pairing). Each jeweller can have its own.</div>
        ${fontCards}
      </div>

      <div class="note" style="margin-top:12px;font-size:12px;background:#FFFBEB;border:1px solid #FDE68A;border-radius:8px;padding:8px 10px;color:#92400E">
        After <b>Save</b>, customers' apps pick up the new colours and font the next time they open the app — no Play Store / App Store update. Apps built before this update need one new build for font styles and the background/text colour options.
      </div>

      <div style="display:flex;justify-content:space-between;gap:10px;margin-top:18px;padding-top:14px;border-top:1px solid #e2e8f0">
        <button class="btn" onclick="setStudioStep(1)">← Back to Identity</button>
        <button class="btn primary" onclick="studioSaveAndNext(3)" id="studio-save">Save Theme & Next: Rates & Margins →</button>
      </div>
    </div>`;
  } else if (S.studioStep === 3) {
    stepContent = `<div class="card pad">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <h3 class="card-t" style="margin:0">Step 3: Rates, Margins & Karat Controls</h3>
        <span class="badge green">Pricing Engine</span>
      </div>
      <p class="sub" style="margin-top:0;margin-bottom:14px">Configure this jeweller's custom margins on top of the live bullion rate. Customers will see these exact calibrated prices in the app.</p>
      
      <div class="grid g2">
        <div class="field">
          <label>24K Gold margin (+₹ per gram)</label>
          <input class="input num" type="number" min="0" max="1000" step="1" value="${esc(Math.max(0, a.gold_commission_per_g || 0))}" id="st_m_gold_markup" placeholder="0">
          <div class="hint">Added to the live 24K rate the customer buys at. Same as Master → Pricing.</div>
        </div>
        <div class="field">
          <label>999 Silver margin (+₹ per gram)</label>
          <input class="input num" type="number" min="0" max="100" step="0.5" value="${esc(Math.max(0, a.silver_commission_per_g || 0))}" id="st_m_silver" placeholder="0">
          <div class="hint">Added to the live silver rate the customer buys at</div>
        </div>
      </div>

      <div class="grid g2" style="margin-top:8px">
        <div class="field">
          <label>22K Jewellery rate margin (+₹ per gram)</label>
          <input class="input num" type="number" min="0" max="1000" step="1" value="${esc(Math.max(0, a.gold22_commission_per_g || 0))}" id="st_m_gold22" placeholder="0">
          <div class="hint">Adjusts the live 22K (916 Hallmarked) rate for showroom shopping</div>
        </div>
        <div class="field">
          <label>18K Jewellery rate margin (+₹ per gram)</label>
          <input class="input num" type="number" min="0" max="1000" step="1" value="${esc(Math.max(0, a.gold18_commission_per_g || 0))}" id="st_m_gold18" placeholder="0">
          <div class="hint">Adjusts the live 18K (750) rate for showroom shopping</div>
        </div>
      </div>

      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;margin-top:14px">
        <div style="font-weight:700;font-size:12px;color:#0f172a;margin-bottom:6px">📊 Live Preview of Customer App Rates (Calculated Right Now):</div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;font-size:12px">
          <div>24K Gold: <b>₹${(a.karats?.['24K'] || S.studio?.karats?.['24K'] || 0).toLocaleString('en-IN')} /g</b></div>
          <div>22K Gold: <b>₹${(a.karats?.['22K'] || S.studio?.karats?.['22K'] || 0).toLocaleString('en-IN')} /g</b></div>
          <div>18K Gold: <b>₹${(a.karats?.['18K'] || S.studio?.karats?.['18K'] || 0).toLocaleString('en-IN')} /g</b></div>
          <div>Silver: <b>₹${(a.silver_buy || S.studio?.price?.silver?.buy || 0).toLocaleString('en-IN')} /g</b></div>
        </div>
      </div>

      <div style="display:flex;justify-content:space-between;gap:10px;margin-top:18px;padding-top:14px;border-top:1px solid #e2e8f0">
        <button class="btn" onclick="setStudioStep(2)">← Back to Theme</button>
        <button class="btn primary" onclick="saveMarginsAndNext(4)" id="studio-save">Save Margins & Next: Custom Domain →</button>
      </div>
    </div>`;
  } else if (S.studioStep === 4) {
    stepContent = `<div class="card pad">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <h3 class="card-t" style="margin:0">Step 4: Custom Subdomain & Shop Admin Panel</h3>
        <span class="badge blue">Domain & DNS</span>
      </div>
      <p class="sub" style="margin-top:0;margin-bottom:14px">Connect the jeweller's website so that <code>shop.jewellerdomain.com</code> automatically loads their private Shop Admin panel with SSL.</p>
      
      <div class="grid g2">
        <div class="field">
          <label>Jeweller Admin Portal Domain *</label>
          <input class="input" id="st_admin_domain" placeholder="e.g. shop.mvzajewels.in" value="${esc(d.admin_domain || '')}" oninput="dset('admin_domain',this.value);refreshDnsGuide()">
          <div class="hint">Private portal for jeweller orders, KYC approval & rate controls (do not type https://)</div>
        </div>
        <div class="field">
          <label>Customer Web / App Page Domain (optional)</label>
          <input class="input" id="st_domain" placeholder="e.g. gold.mvzajewels.in" value="${esc(d.domain || '')}" oninput="dset('domain',this.value);refreshDnsGuide()">
          <div class="hint">Address of this shop's web app (iPhone) and app page. Leave it empty to get one automatically. Customers who already added the web app to their Home Screen must add it again if you change this later.</div>
        </div>
      </div>

      <div id="dns-guide-box">${renderDnsGuide(d, s)}</div>

      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:14px 0">
        <button class="btn primary" onclick="checkDomainDNS('${a.id}')" id="btn-check-dns">🔍 Live Verify DNS & SSL</button>
        ${d.admin_domain ? `<a class="btn" href="https://${esc(cleanDnsDomain(d.admin_domain))}" target="_blank" rel="noopener">🌐 Open ${esc(cleanDnsDomain(d.admin_domain))} ↗</a>` : ''}
        <button class="btn" onclick="openShopAdmin('${a.id}')" style="background:#16a34a;color:#fff">⚡ 1-Click Test Shop Admin ↗</button>
        <div id="dns-verify-result" style="font-size:12px;width:100%;display:flex;gap:6px;flex-wrap:wrap"></div>
      </div>

      <div style="display:flex;justify-content:space-between;gap:10px;margin-top:18px;padding-top:14px;border-top:1px solid #e2e8f0">
        <button class="btn" onclick="setStudioStep(3)">← Back to Rates</button>
        <button class="btn primary" onclick="studioSaveAndNext(5)" id="studio-save">Save Domains & Next: Build Center →</button>
      </div>
    </div>`;
  } else if (S.studioStep === 5) {
    stepContent = `<div class="card pad">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <h3 class="card-t" style="margin:0">Step 5: Cloud Build & Store Publishing Center</h3>
        <span class="badge gold">Production Compiles</span>
      </div>
      <p class="sub" style="margin-top:0;margin-bottom:14px">Compile real production Android (.APK / .AAB) and iOS binaries in the cloud. Once downloaded, upload directly to Google Play Console and Apple App Store!</p>

      <div id="studio-signing-box" style="margin-bottom:16px">
        ${renderSigning(a.id)}
      </div>

      <div id="studio-build-box">
        ${renderBuildCenter(a.id)}
      </div>

      <div id="studio-webapp-box" style="margin-top:16px">${renderWebApp(a.id)}</div>

      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px;margin-top:16px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
          <div>
            <h4 style="margin:0 0 2px 0;font-size:13.5px">📱 Customer App Links &amp; Store URLs:</h4>
            <div style="font-size:12px;color:#475569">Shown in this shop's <b>Settings → Customer app link</b> (never points to Master Console).</div>
          </div>
          <a href="${esc(a.app_page_url || ('/api/app/' + a.id))}" target="_blank" rel="noopener" class="btn sm primary">🌐 Open App Showcase Page ↗</a>
        </div>
        <div class="grid g2">
          <div class="field"><label>Google Play Store Link <span class="sub">(when published)</span></label>
            <input class="input" id="st_play_url" placeholder="https://play.google.com/store/apps/details?id=${esc(d.bundle_id || a.suggested_bundle_id)}" value="${esc(d.play_store_url || '')}" oninput="dset('play_store_url',this.value)"></div>
          <div class="field"><label>Apple App Store Link <span class="sub">(when published)</span></label>
            <input class="input" id="st_ios_url" placeholder="https://apps.apple.com/in/app/..." value="${esc(d.app_store_url || '')}" oninput="dset('app_store_url',this.value)"></div>
        </div>
        <div style="display:flex;justify-content:flex-end;margin-top:6px"><button class="btn sm primary" id="studio-save" onclick="studioSave()">Save Store Links</button></div>
      </div>

      <div style="display:flex;justify-content:space-between;gap:10px;margin-top:18px;padding-top:14px;border-top:1px solid #e2e8f0">
        <button class="btn" onclick="setStudioStep(4)">← Back to Custom Domain</button>
        <button class="btn green" onclick="toast('Jeweller app and shop setup completed! You can build or download above.')">✓ Setup Complete</button>
      </div>
    </div>`;
  }

  return head + `<div class="studio">
    ${list}
    <div class="studio-main">
      <div class="card pad" style="margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
          <div>
            <h3 style="margin:0 0 2px 0;font-size:16px">👑 ${esc(a.business_name)}</h3>
            <div class="sub">App Name: <b>${esc(d.app_name)}</b> • Package: <code>${esc(d.bundle_id)}</code></div>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <button class="btn sm" onclick="openShopAdmin('${a.id}')" style="background:#16a34a;color:#fff">🏪 Open Shop Admin ↗</button>
            <select class="select" style="width:auto;font-size:12px" onchange="studioStatus('${a.id}',this.value)">${s.statuses.map((x) => `<option value="${x.key}" ${x.key === a.app_status ? 'selected' : ''}>${x.label}</option>`).join('')}</select>
          </div>
        </div>
        <div style="margin-top:10px">${stepper(a)}</div>
      </div>

      ${wizardTabs}

      <div class="studio-grid">
        <div style="min-width:0">${stepContent}</div>
        <div class="studio-preview-col">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;width:100%;max-width:280px">
            <div class="sub" style="font-weight:700;margin:0">📱 ${isBuildPhoneActive(a.id) ? 'Live Build' : 'Live Preview'}</div>
            <div style="display:flex;gap:3px">
              ${computeBuildProgress(a.id).isRunning ? `<button class="btn ${isBuildPhoneActive(a.id) ? 'primary' : 'ghost'} pv-tab-btn" data-tab="build" onclick="setPhoneTab('build')" style="font-size:10.5px;padding:3px 7px">⚡ Build</button>` : ''}
              <button class="btn ${!isBuildPhoneActive(a.id) && (S.phonePreviewTab || 'home') === 'home' ? 'primary' : 'ghost'} pv-tab-btn" data-tab="home" onclick="setPhoneTab('home')" style="font-size:10.5px;padding:3px 8px">Home</button>
              <button class="btn ${!isBuildPhoneActive(a.id) && S.phonePreviewTab === 'icon' ? 'primary' : 'ghost'} pv-tab-btn" data-tab="icon" onclick="setPhoneTab('icon')" style="font-size:10.5px;padding:3px 8px">App Icon</button>
              <button class="btn ${!isBuildPhoneActive(a.id) && S.phonePreviewTab === 'splash' ? 'primary' : 'ghost'} pv-tab-btn" data-tab="splash" onclick="setPhoneTab('splash')" style="font-size:10.5px;padding:3px 8px">Splash</button>
            </div>
          </div>
          ${((s.presets[d.theme_preset] || {}).style === 'glass') ? `<div style="display:flex;gap:4px;margin-bottom:8px" data-testid="preview-scheme">
            <button class="btn sm ${S.previewScheme !== 'dark' ? 'primary' : ''}" onclick="S.previewScheme='light';refreshStudioPreview();render()">☀️ Light mode</button>
            <button class="btn sm ${S.previewScheme === 'dark' ? 'primary' : ''}" onclick="S.previewScheme='dark';refreshStudioPreview();render()">🌙 Dark mode</button></div>` : ''}
          <div id="studio-preview">${phone()}</div>
          <div class="sub" style="margin-top:10px">Connected to <code>https://master.vaultragold.com</code></div>
        </div>
      </div>
    </div>
  </div>`;
}

async function saveMarginsAndNext(nextStep) {
  const n = (id) => Number(document.getElementById(id)?.value || 0);
  const body = { gold_per_g: n('st_m_gold_markup'), silver_per_g: n('st_m_silver'), gold22_per_g: n('st_m_gold22'), gold18_per_g: n('st_m_gold18') };
  if (Object.values(body).some((v) => !(v >= 0))) return toast('Margins cannot be negative', true);
  // Only a margin that was changed here is saved: "Next" alone must never write this page's old values over the shop's.
  const seen = (id) => Number(document.getElementById(id)?.defaultValue || 0);
  const was = { gold_per_g: seen('st_m_gold_markup'), silver_per_g: seen('st_m_silver'), gold22_per_g: seen('st_m_gold22'), gold18_per_g: seen('st_m_gold18') };
  if (Object.keys(body).every((k) => body[k] === was[k])) return studioSaveAndNext(nextStep);
  const b = document.getElementById('studio-save'); if (b) b.disabled = true;
  const a = (S.studio?.apps || []).find((x) => x.id === S.studioSel);
  try {
    await api('/master/v3/pricing/' + S.studioSel, { method: 'PUT', body: { ...body, was } });
    if (a) Object.assign(a, { gold_commission_per_g: body.gold_per_g, silver_commission_per_g: body.silver_per_g, gold22_commission_per_g: body.gold22_per_g, gold18_commission_per_g: body.gold18_per_g });
    toast('Margins saved');
  } catch (e) {
    toast(e.message, true); if (b) b.disabled = false;
    if (e.status === 409 && a) {  // the shop changed them meanwhile: show what is saved now
      try {
        const now = (await api('/master/v3/pricing')).shops.find((x) => x.id === a.id);
        if (now) { for (const k of ['gold', 'silver', 'gold22', 'gold18']) a[k + '_commission_per_g'] = now[k + '_commission_per_g']; render(); }
      } catch (_) { /* the message above already says to refresh */ }
    }
    return;
  }
  studioSaveAndNext(nextStep);
}


function cleanDnsDomain(raw) {
  return String(raw || '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').split('/')[0].split('?')[0].split(':')[0].replace(/\.+$/, '');
}
function splitDnsHost(raw, platformRoot) {
  const dom = cleanDnsDomain(raw);
  if (!dom || !dom.includes('.')) return null;
  const parts = dom.split('.');
  const twoLvl = new Set(['co.in', 'net.in', 'org.in', 'firm.in', 'gen.in', 'ind.in', 'com.au', 'co.uk', 'org.uk']);
  const rootLen = (parts.length >= 3 && twoLvl.has(parts.slice(-2).join('.'))) ? 3 : 2;
  const zone = parts.slice(-rootLen).join('.');
  const host = parts.length > rootLen ? parts.slice(0, -rootLen).join('.') : '@';
  const pZone = cleanDnsDomain(platformRoot).split('.').slice(-2).join('.');
  return { clean: dom, zone, host, isApex: host === '@', isPlatform: !!pZone && zone === pZone };
}
function renderDnsGuide(d, s) {
  const cnameTarget = s?.cname_target || 'master.vaultragold.com';
  const serverIp = s?.server_ip || '13.233.54.98';
  const items = [
    ['Shop Admin Panel', d.admin_domain],
    ['Customer App / Web', d.domain],
  ].map(([label, raw]) => ({ label, info: splitDnsHost(raw, cnameTarget) })).filter((x) => x.info);
  if (!items.length) {
    return `<div class="note gray" style="margin:14px 0">Enter the jeweller's <b>Admin Domain</b> (for example <code>shop.mvzajewels.in</code>) above to generate exact DNS instructions.</div>`;
  }
  const hasOwn = items.some((x) => !x.info.isPlatform);
  const hasPlat = items.some((x) => x.info.isPlatform);
  const shopPlatClash = items.some((x) => x.info.isPlatform && x.info.host === 'shop');
  const rows = items.map(({ label, info }) => {
    const recType = info.isApex ? 'A' : 'CNAME';
    const target = info.isApex
      ? `<code>${esc(serverIp)}</code>`
      : `<code>${esc(cnameTarget)}</code> <span class="sub">(or <b>A</b> record → <code>${esc(serverIp)}</code>)</span>`;
    const panelName = info.isPlatform
      ? `<b>${esc(info.zone)}</b> <span class="badge amber">Vaultra DNS</span>`
      : `<b>${esc(info.zone)}</b> <span class="badge green">Jeweller's own DNS</span>`;
    return `<tr style="border-bottom:1px solid #e2e8f0">
      <td style="padding:8px 10px"><b>${label}</b><div class="sub">${esc(info.clean)}</div></td>
      <td style="padding:8px 10px">${panelName}</td>
      <td style="padding:8px 10px;font-weight:700">${recType}</td>
      <td style="padding:8px 10px"><code>${esc(info.host)}</code></td>
      <td style="padding:8px 10px">${target}</td>
      <td style="padding:8px 10px">Automatic / 3600</td>
    </tr>`;
  }).join('');
  return `<div style="background:#f0fdf4;border:1px solid #86efac;border-radius:8px;padding:14px;margin:16px 0">
    <div style="font-weight:700;color:#166534;font-size:13px;margin-bottom:6px">📋 Exact DNS Records — Where &amp; What to Add</div>
    ${hasOwn ? `<div style="font-size:12px;color:#14532d;margin-bottom:6px"><b>• Jeweller's own domain:</b> Add inside the <b>jeweller's own Hostinger / GoDaddy / Cloudflare</b> (NOT inside Vaultra's <code>vaultragold.com</code> DNS!). Each jeweller can use <code>Host = shop</code> in their own domain without clashing.</div>` : ''}
    ${hasPlat ? `<div style="font-size:12px;color:#92400e;margin-bottom:6px"><b>• On Vaultra's <code>vaultragold.com</code> DNS:</b> Use a <b>unique</b> subdomain per shop (e.g. <code>mvza</code>, <code>ratnam</code> — not <code>shop</code> for everyone), or add one wildcard <code>A</code> record <code>* → ${esc(serverIp)}</code> once.</div>` : ''}
    ${shopPlatClash ? `<div class="badge red" style="margin-bottom:8px">⚠ <code>shop.vaultragold.com</code> can only belong to one shop — use the jeweller's own domain (<code>shop.mvzajewels.in</code>) or a unique prefix like <code>mvza.vaultragold.com</code>.</div>` : ''}
    <table style="width:100%;font-size:12px;border-collapse:collapse;background:#fff;border-radius:6px;overflow:hidden;border:1px solid #86efac">
      <thead><tr style="background:#dcfce7;text-align:left;color:#166534">
        <th style="padding:6px 10px">Portal</th><th style="padding:6px 10px">Add in DNS Panel</th><th style="padding:6px 10px">Type</th><th style="padding:6px 10px">Host / Name</th><th style="padding:6px 10px">Points To / Target</th><th style="padding:6px 10px">TTL</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div style="font-size:11.5px;color:#166534;margin-top:8px">🔒 Once DNS resolves to <code>${esc(serverIp)}</code>, Let's Encrypt HTTPS SSL issues automatically within 1–2 minutes (use <b>Live Verify DNS &amp; SSL</b> below to check).</div>
  </div>`;
}
function refreshDnsGuide() {
  const box = $('#dns-guide-box');
  if (box && S.draft && S.studio) box.innerHTML = renderDnsGuide(S.draft, S.studio);
}

async function checkDomainDNS(id) {
  const resBox = $('#dns-verify-result');
  if (resBox) resBox.innerHTML = '<span class="badge">Checking DNS & SSL…</span>';
  try {
    const saved = await api('/master/app-studio/' + id, { method: 'PUT', body: S.draft });
    S.studio.apps = S.studio.apps.map((x) => x.id === saved.id ? saved : x);
    const r = await api(`/master/jewellers/${id}/domain-check`);
    if (!resBox) return;
    const doms = r.domains || [];
    if (!doms.length) {
      resBox.innerHTML = '<span class="badge amber">No custom domain entered yet. Add Admin Domain or Customer Domain above.</span>';
      return;
    }
    const htmls = doms.map((d) => {
      const label = d.kind === 'app' ? 'Customer Domain' : 'Admin Domain';
      if (d.points_here) {
        const ssl = d.ssl_ready
          ? '<span class="badge green">🔒 HTTPS SSL Active</span>'
          : '<span class="badge amber">⏳ DNS Ready — SSL issuing (~1–2 min)</span>';
        return `<span class="badge green">✓ ${label} (${esc(d.domain)}) → ${(d.resolves_to||[]).join(', ')}</span> ${ssl}`;
      }
      const ips = (d.resolves_to && d.resolves_to.length) ? d.resolves_to.join(', ') : 'No IP found';
      return `<span class="badge red">✗ ${label} (${esc(d.domain)}) resolves to [${esc(ips)}], expected ${esc((r.target_ips||['13.233.54.98']).join(', '))}</span>`;
    });
    resBox.innerHTML = htmls.join(' ');
  } catch (e) {
    if (resBox) resBox.innerHTML = `<span class="badge red">DNS verification error: ${esc(e.message)}</span>`;
  }
}

async function studioUpload(inp, key) {
  const f = inp.files[0]; if (!f) return;
  try {
    const url = await uploadImage(f, 'master_token', '/master/v3/upload');
    S.draft[key] = url;
    if (key === 'logo_url') S.phonePreviewTab = 'icon';
    else if (key === 'splash_url') S.phonePreviewTab = 'splash';
    toast(key === 'logo_url' ? 'App Icon uploaded (1024x1024) · save to keep it' : 'Splash Screen uploaded (1080x1920) · save to keep it');
    render();
  } catch (e) {
    toast(e.message, true);
  } finally {
    try { inp.value = ''; } catch (_) {}
  }
}

async function studioSave() {
  const b = $('#studio-save'); if (b) b.disabled = true;
  try {
    const r = await api('/master/app-studio/' + S.studioSel, { method: 'PUT', body: S.draft });
    S.studio.apps = S.studio.apps.map((x) => x.id === r.id ? r : x);
    pickDraft();
    toast('App details & custom domains saved');
    render();
  } catch (e) { toast(e.message, true); if (b) b.disabled = false; }
}

async function studioStatus(id, status) {
  try { const r = await api(`/master/app-studio/${id}/status`, { method: 'PUT', body: { status } }); S.studio.apps = S.studio.apps.map((x) => x.id === r.id ? r : x); toast('Status updated'); render(); } catch (e) { toast(e.message, true); render(); }
}

async function studioBuild(id, platform) {
  const plat = platform || 'android_apk';
  const cur = (S.studio?.apps || []).find((x) => x.id === id) || {};
  const prevBuildState = S.buildState[id];
  if (S.buildTimer) { clearTimeout(S.buildTimer); S.buildTimer = null; }
  if (S.buildClockTimer) { clearInterval(S.buildClockTimer); S.buildClockTimer = null; }
  if (S.buildTypeTimer) { clearInterval(S.buildTypeTimer); S.buildTypeTimer = null; }

  S.buildMaxPct[id] = 8;
  S.buildShowAssembly[id] = true;
  S.phonePreviewTab = 'build';
  S.buildLocal[id] = {
    phase: 'saving',
    platform: plat,
    clickedAt: Date.now(),
    buildNo: Number(cur.app_build_number || 0) + 1,
    saveOk: false,
    dispatchOk: false,
    apiResponse: '',
    error: '',
    failedAt: '',
    lastPhase: 1,
  };
  S.buildState[id] = {
    status: 'queued',
    conclusion: null,
    platform: plat,
    build_number: S.buildLocal[id].buildNo,
    started_at: new Date().toISOString(),
    jobs: [],
    downloads: (prevBuildState && prevBuildState.downloads) || {},
    error: '',
  };

  const paintNow = () => {
    const box = $('#studio-build-box');
    if (box && S.studioSel === id) box.innerHTML = renderBuildCenter(id);
    if (S.studioSel === id) {
      syncStudioPhone(id);
      ensureBuildClock(id);
    }
  };
  paintNow();

  let stage = 'save';
  try {
    const saved = await api('/master/app-studio/' + id, { method: 'PUT', body: S.draft });
    S.studio.apps = S.studio.apps.map((x) => x.id === saved.id ? saved : x);
    if (S.buildLocal[id]) {
      S.buildLocal[id].saveOk = true;
      S.buildLocal[id].phase = 'dispatching';
    }
    S.buildMaxPct[id] = 14;
    paintNow();

    stage = 'dispatch';
    const submit = !!S.studioSubmit && plat !== 'android_apk';
    if (!!S.studioSubmit && plat === 'android_apk') toast('Test APKs are never uploaded to a store — building without upload');
    const res = await api(`/master/app-studio/${id}/build`, { method: 'POST', body: { platform: plat, submit } });
    if (res.row) S.studio.apps = S.studio.apps.map((x) => x.id === res.row.id ? res.row : x);
    if (S.buildLocal[id]) {
      S.buildLocal[id].dispatchOk = true;
      S.buildLocal[id].phase = 'queued';
      S.buildLocal[id].apiResponse = res.message || `Cloud build #${S.buildLocal[id].buildNo} started`;
    }
    S.buildMaxPct[id] = 18;
    if (res.run_id && S.buildState[id]) S.buildState[id].run_id = res.run_id;
    toast(res.message || 'Cloud build started! Progress updates every 3s.');
    await checkBuildStatus(id);
    loadSigning(id);
  } catch (e) {
    const msg = e.message || 'Cloud build failed';
    if (S.buildLocal[id]) {
      S.buildLocal[id].phase = 'error';
      S.buildLocal[id].failedAt = stage;
      S.buildLocal[id].error = msg;
    }
    S.buildState[id] = Object.assign({}, prevBuildState || {}, {
      status: 'completed',
      conclusion: 'failure',
      error: msg,
      downloads: (prevBuildState && prevBuildState.downloads) || {},
    });
    paintNow();
    toast(msg, true);
    loadSigning(id);
  }
}

async function studioCancelBuild(id) {
  if (!confirm('Cancel the currently running cloud build?')) return;
  try {
    await api(`/master/app-studio/${id}/cancel`, { method: 'POST' });
    if (S.buildLocal[id]) S.buildLocal[id].phase = 'cancelled';
    toast('Build cancelled.');
    await checkBuildStatus(id);
  } catch (e) { toast(e.message, true); }
}

async function studioDownload(id, kind) {
  try {
    if (kind === 'kit') {
      const saved = await api('/master/app-studio/' + id, { method: 'PUT', body: S.draft });
      S.studio.apps = S.studio.apps.map((x) => x.id === saved.id ? saved : x);
    }
    toast(`Preparing ${kind.toUpperCase()} download…`);
    const tok = localStorage.getItem('master_token') || '';
    if (!tok) { if (typeof logout === 'function') logout(); throw new Error('Session expired — please sign in again'); }
    const r = await fetch(API + `/master/app-studio/${id}/download/${kind}`, { headers: { Authorization: 'Bearer ' + tok } });
    if (!r.ok) {
      if (r.status === 401) throw new Error(endSession('master_token', r));
      const d = await r.json().catch(() => ({})); throw new Error(d.detail || 'Download failed');
    }
    const blob = await r.blob(); const cd = r.headers.get('Content-Disposition') || ''; const fn = (cd.match(/filename="([^"]+)"/) || [])[1] || `app.${kind}`;
    const u = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = u; a.download = fn; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(u);
    toast(`Downloaded ${fn}`);
  } catch (e) { toast(e.message, true); }
}

/* Master console: Security & Controls — live-rate visibility, booking switch, limits, and auto price-dip alerts */
S.ctl = null; S.dip = null;
const loadCtl = () => safe(async () => {
  const [c, d] = await Promise.all([api('/master/v3/controls'), api('/master/v3/dip-alerts').catch(() => null)]);
  S.ctl = c;
  if (d) S.dip = d;
}, 'security');
const sw = (id, on, onchange) => `<label class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} onchange="${onchange}"><span></span></label>`;
function vSecurity() {
  const head = ph('Security & Controls', 'Turn live rates and booking on or off for all shops, or per shop. Switches apply to customer apps immediately.');
  const c = S.ctl; if (!c) return head + loading;
  const g = c.global;
  const dip = S.dip;
  const dc = dip?.config || {};
  const ds = dip?.status || {};
  const dipSection = dip ? `<div class="card pad section" data-testid="dip-alerts-card">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:10px">
      <div><h3 class="card-t" style="margin:0">Automatic Gold &amp; Silver Rate Alerts <span class="badge ${dc.enabled ? 'green' : 'plain'}">Dip ${dc.enabled ? 'on' : 'off'}</span> <span class="badge ${dc.rise_enabled !== false ? 'green' : 'plain'}">Rise ${dc.rise_enabled !== false ? 'on' : 'off'}</span></h3>
        <div class="sub" style="margin-top:2px">When Gold or Silver suddenly <b>drops</b> from its 24-hour high or <b>jumps</b> from its 24-hour low by a configured %, all active customers automatically receive a <b>Push Notification</b>, an <b>in-app Bell notice</b> and (when switched on below) a <b>pop-up when they open the app</b>.</div></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn sm" onclick="dipTest('gold')">⚡ Send Gold Dip Alert</button>
        <button class="btn sm" onclick="dipTest('silver')">⚡ Send Silver Dip Alert</button>
        <button class="btn sm" onclick="dipTest('gold', 'up')">⚡ Send Gold Rise Alert</button>
        <button class="btn sm" onclick="dipTest('silver', 'up')">⚡ Send Silver Rise Alert</button>
        <button class="btn sm primary" id="dip-save" onclick="dipSave()">Save Rate Alerts</button>
      </div>
    </div>
    <div class="grid g2" style="margin-bottom:12px">
      <div class="card pad" style="background:var(--goldbg,#fdfaf3);border-color:var(--goldline,#eadfc8)">
        <div style="display:flex;justify-content:space-between;align-items:center"><b>Gold 24K · 24h Tracker</b><span class="badge ${ds.gold?.drop_pct > 0 ? 'amber' : 'green'}">${ds.gold?.drop_pct ? '-' + ds.gold.drop_pct + '% from high' : 'At 24h high'}</span></div>
        <div class="sub" style="margin-top:6px">Current: <b>${inr(ds.gold?.current)}/g</b> · 24h High: <b>${inr(ds.gold?.peak)}/g</b> · 24h Low: <b>${inr(ds.gold?.low)}/g</b>${ds.gold?.rise_pct ? ` · <b>+${ds.gold.rise_pct}%</b> from low` : ''}</div>
      </div>
      <div class="card pad" style="background:#f8fafc;border-color:#e2e8f0">
        <div style="display:flex;justify-content:space-between;align-items:center"><b>Silver 999 · 24h Tracker</b><span class="badge ${ds.silver?.drop_pct > 0 ? 'amber' : 'green'}">${ds.silver?.drop_pct ? '-' + ds.silver.drop_pct + '% from high' : 'At 24h high'}</span></div>
        <div class="sub" style="margin-top:6px">Current: <b>${inr(ds.silver?.current)}/g</b> · 24h High: <b>${inr(ds.silver?.peak)}/g</b> · 24h Low: <b>${inr(ds.silver?.low)}/g</b>${ds.silver?.rise_pct ? ` · <b>+${ds.silver.rise_pct}%</b> from low` : ''}</div>
      </div>
    </div>
    <div class="ctl-row"><div><b>Enable automatic price-dip notifications</b><div class="sub">Monitors live rates 24/7 and pushes alerts automatically when a dip threshold is crossed</div></div>${sw('dip_on', dc.enabled !== false, '')}</div>
    <div class="grid g3" style="margin-top:12px">
      <div class="field"><label>Gold dip % triggers <span class="sub">(comma-separated)</span></label><input class="input" id="dip_g_th" value="${esc((dc.gold_thresholds || [1, 2, 3]).join(', '))}" placeholder="1, 2, 3"></div>
      <div class="field"><label>Silver dip % triggers <span class="sub">(comma-separated)</span></label><input class="input" id="dip_s_th" value="${esc((dc.silver_thresholds || [2, 3, 5]).join(', '))}" placeholder="2, 3, 5"></div>
      <div class="field"><label>Cooldown between alerts (hours)</label><input class="input num" id="dip_cd" type="number" min="1" max="168" value="${dc.cooldown_hours || 24}"></div>
      <div class="field"><label>Quiet hours from <span class="sub">(hour 0-23, Indian time)</span></label><input class="input num" id="dip_qs" type="number" min="0" max="23" value="${Number(dc.quiet_start ?? 22)}"></div>
      <div class="field"><label>Quiet hours until <span class="sub">(same hour twice = send any time)</span></label><input class="input num" id="dip_qe" type="number" min="0" max="23" value="${Number(dc.quiet_end ?? 8)}"></div>
    </div>
    <div class="grid g2" style="margin-top:10px">
      <div class="field"><label>Gold notification title <span class="sub">({pct}, {rate})</span></label><input class="input" id="dip_gt" maxlength="120" value="${esc(dc.gold_title || '')}"></div>
      <div class="field"><label>Silver notification title <span class="sub">({pct}, {rate})</span></label><input class="input" id="dip_st" maxlength="120" value="${esc(dc.silver_title || '')}"></div>
      <div class="field"><label>Gold notification message</label><textarea class="input" id="dip_gm" rows="2" maxlength="500" style="height:auto;padding:8px 10px">${esc(dc.gold_message || '')}</textarea></div>
      <div class="field"><label>Silver notification message</label><textarea class="input" id="dip_sm" rows="2" maxlength="500" style="height:auto;padding:8px 10px">${esc(dc.silver_message || '')}</textarea></div>
    </div>
    <div class="ctl-row" style="margin-top:14px"><div><b>Enable automatic sudden-rise notifications</b><div class="sub">Alerts every customer when the rate jumps by a trigger % from its 24-hour low. Uses the same cooldown and quiet hours as dip alerts</div></div>${sw('rise_on', dc.rise_enabled !== false, '')}</div>
    <div class="grid g2" style="margin-top:12px">
      <div class="field"><label>Gold rise % triggers <span class="sub">(comma-separated)</span></label><input class="input" id="rise_g_th" value="${esc((dc.gold_rise_thresholds || [1, 2, 3]).join(', '))}" placeholder="1, 2, 3"></div>
      <div class="field"><label>Silver rise % triggers <span class="sub">(comma-separated)</span></label><input class="input" id="rise_s_th" value="${esc((dc.silver_rise_thresholds || [2, 3, 5]).join(', '))}" placeholder="2, 3, 5"></div>
      <div class="field"><label>Gold rise title <span class="sub">({pct}, {rate})</span></label><input class="input" id="rise_gt" maxlength="120" value="${esc(dc.gold_rise_title || '')}"></div>
      <div class="field"><label>Silver rise title <span class="sub">({pct}, {rate})</span></label><input class="input" id="rise_st" maxlength="120" value="${esc(dc.silver_rise_title || '')}"></div>
      <div class="field"><label>Gold rise message</label><textarea class="input" id="rise_gm" rows="2" maxlength="500" style="height:auto;padding:8px 10px">${esc(dc.gold_rise_message || '')}</textarea></div>
      <div class="field"><label>Silver rise message</label><textarea class="input" id="rise_sm" rows="2" maxlength="500" style="height:auto;padding:8px 10px">${esc(dc.silver_rise_message || '')}</textarea></div>
    </div>
    <div class="ctl-row" style="margin-top:14px"><div><b>Show a pop-up when the customer opens the app</b><div class="sub">The newest unread rate alert (up to 12 hours old) and unread messages from Master or the shop (up to 7 days old) open as a pop-up on top of the app. Each is shown once. Needs an app build that has the pop-up</div></div>${sw('popup_on', dc.popup_enabled !== false, '')}</div>
    ${(dip.history || []).length ? `<div class="table-wrap" style="margin-top:14px"><table><thead><tr><th>When</th><th>Metal</th><th>Trigger</th><th class="r">Rate</th><th class="r">24h High / Low</th><th class="r">Customers Notified</th></tr></thead><tbody>
      ${dip.history.slice(0, 8).map((h) => `<tr><td>${dt(h.at)}</td><td>${metalTag(h.metal)}</td><td><span class="badge ${h.manual ? 'blue' : 'amber'}">${h.pct}% ${h.dir === 'up' ? 'rise' : 'dip'}${h.manual ? ' (manual)' : ''}</span></td><td class="r num">${inr(h.rate)}/g</td><td class="r num">${inr(h.peak)}/g</td><td class="r num"><b>${h.recipients}</b></td></tr>`).join('')}</tbody></table></div>` : ''}
  </div>` : '';
  return head + `<div class="card pad"><h3 class="card-t">All shops <span class="sub">switches save &amp; sync to all customer apps immediately</span></h3>
    <div class="ctl-row"><div><b>Show live rates</b><div class="sub">Off hides every price in all customer apps immediately</div></div>${sw('g_rates', g.rates, 'ctlSave(true)')}</div>
    <div class="ctl-row"><div><b>Allow booking</b><div class="sub">Off stops all new buys, SIPs and scheme bookings on every shop immediately</div></div>${sw('g_booking', g.booking, 'ctlSave(true)')}</div>
    <div class="ctl-row"><div><b>Pause buying when rates stop moving</b><div class="sub">If gold and silver do not move for 3 minutes during market hours (Mon-Fri, 9:00 am to 11:30 pm), new buys and SIPs wait until the rate updates again. On MCX holidays, nights and weekends buying stays open at the last closing rate. Turn this off only for a holiday declared at short notice.</div></div>${sw('g_freeze', g.freeze_guard !== false, 'ctlSave(true)')}</div>
    <div class="ctl-row"><div><b>Minimum investment (gold &amp; silver)</b><div class="sub">Smallest buy or SIP amount a customer can place</div></div><div class="prefix" style="width:140px"><span>₹</span><input class="input num" id="g_min" type="number" min="10" step="50" value="${g.min_investment}" oninput="ctlSet()"></div></div>
    <div class="ctl-row"><div><b>Maximum purchase per order</b><div class="sub">Largest single buy a customer can place (gold &amp; silver)</div></div><div class="prefix" style="width:160px"><span>₹</span><input class="input num" id="g_max" type="number" min="100" step="1000" value="${g.max_investment || 200000}" oninput="ctlSet()"></div></div>
    <div class="ctl-row"><div><b>Daily purchase limit per customer</b><div class="sub">Total a customer can buy in one day across all orders</div></div><div class="prefix" style="width:160px"><span>₹</span><input class="input num" id="g_daily" type="number" min="100" step="1000" value="${g.daily_limit || 200000}" oninput="ctlSet()"></div></div>
    <div style="margin-top:12px;display:flex;align-items:center;gap:12px"><button class="btn primary" onclick="ctlSave(false)" id="ctl-save">Save controls</button><span class="sub" id="ctl-sync-note">All toggles sync instantly over live WebSocket</span></div></div>
    <div class="card section"><div class="card-h"><h3>Per shop <span class="sub" style="font-weight:400">only that shop's customers are affected · toggles save instantly</span></h3></div><div class="table-wrap"><table><thead><tr><th>Shop</th><th>Live rates</th><th>Booking</th><th>KYC needed to buy</th><th>Customers see</th></tr></thead><tbody>
    ${c.shops.map((s) => `<tr><td><b>${esc(s.name)}</b><div class="sub">${statusBadge(s.status)}</div></td><td>${sw('r_' + s.id, s.rates, 'ctlSave(true)')}</td><td>${sw('b_' + s.id, s.booking, 'ctlSave(true)')}</td><td>${sw('k_' + s.id, s.kyc_buy !== false, 'ctlSave(true)')}${s.kyc_buy === false ? ' <span class="badge amber">Testing: no KYC</span>' : ''}</td>
      <td>${s.effective.rates ? '<span class="badge green">Rates on</span>' : '<span class="badge red">Rates hidden</span>'} ${s.effective.booking && s.effective.rates ? '<span class="badge green">Booking on</span>' : '<span class="badge red">Booking off</span>'}</td></tr>`).join('')}</tbody></table></div></div>` + dipSection;
}
function ctlSet() { const b = $('#ctl-save'); if (b) b.textContent = 'Save controls · unsaved changes'; }
async function ctlSave(instant) {
  if (!S.ctl) return;
  const shops = {};
  S.ctl.shops.forEach((s) => {
    shops[s.id] = { rates: !!$('#r_' + s.id)?.checked, booking: !!$('#b_' + s.id)?.checked, kyc_buy: !!$('#k_' + s.id)?.checked };
  });
  const body = {
    rates: !!$('#g_rates')?.checked,
    booking: !!$('#g_booking')?.checked,
    freeze_guard: !!$('#g_freeze')?.checked,
    min_investment: Number($('#g_min')?.value || 500),
    max_investment: Number($('#g_max')?.value || 200000),
    daily_limit: Number($('#g_daily')?.value || 200000),
    shops,
  };
  try {
    await api('/master/v3/controls', { method: 'PUT', body });
    toast(instant ? 'Applied & pushed to customer apps' : 'Controls saved & pushed to customer apps');
    loadCtl();
  } catch (e) { toast(e.message, true); loadCtl(); }
}
function _parsePctList(str) {
  return String(str || '').split(/[\s,]+/).map((x) => parseFloat(x.replace('%', ''))).filter((n) => !isNaN(n) && n >= 0.1 && n <= 50);
}
async function dipSave() {
  const b = $('#dip-save'); if (b) b.disabled = true;
  try {
    const body = {
      enabled: !!$('#dip_on')?.checked,
      gold_thresholds: _parsePctList($('#dip_g_th')?.value),
      silver_thresholds: _parsePctList($('#dip_s_th')?.value),
      cooldown_hours: Math.max(1, Math.min(168, Number($('#dip_cd')?.value || 24))),
      quiet_start: Math.max(0, Math.min(23, Math.round(Number($('#dip_qs')?.value ?? 22)) || 0)),
      quiet_end: Math.max(0, Math.min(23, Math.round(Number($('#dip_qe')?.value ?? 8)) || 0)),
      gold_title: ($('#dip_gt')?.value || '').trim(),
      gold_message: ($('#dip_gm')?.value || '').trim(),
      silver_title: ($('#dip_st')?.value || '').trim(),
      silver_message: ($('#dip_sm')?.value || '').trim(),
      rise_enabled: !!$('#rise_on')?.checked,
      gold_rise_thresholds: _parsePctList($('#rise_g_th')?.value),
      silver_rise_thresholds: _parsePctList($('#rise_s_th')?.value),
      gold_rise_title: ($('#rise_gt')?.value || '').trim(),
      gold_rise_message: ($('#rise_gm')?.value || '').trim(),
      silver_rise_title: ($('#rise_st')?.value || '').trim(),
      silver_rise_message: ($('#rise_sm')?.value || '').trim(),
      popup_enabled: !!$('#popup_on')?.checked,
    };
    await api('/master/v3/dip-alerts', { method: 'PUT', body });
    toast('Rate alert settings saved');
    loadCtl();
  } catch (e) { toast(e.message, true); if (b) b.disabled = false; }
}
async function dipTest(metal, direction = 'down') {
  const up = direction === 'up'; const word = up ? 'rise' : 'dip';
  const pctStr = prompt(`Send a live ${metal === 'silver' ? 'Silver 999' : 'Gold 24K'} ${word} push + bell alert to ALL active customers right now?\n\nEnter ${word} percentage to show (e.g. ${up ? '2 or 3' : '5 or 10'}):`, up ? '2' : '5');
  if (pctStr === null) return;
  const pct = parseFloat(pctStr);
  if (isNaN(pct) || pct <= 0 || pct > 50) return toast('Enter a valid percentage between 0.1 and 50', true);
  try {
    const r = await api('/master/v3/dip-alerts/test', { method: 'POST', body: { metal, pct, direction } });
    toast(`${up ? 'Rise' : 'Dip'} alert sent to ${r.recipients} customer${r.recipients === 1 ? '' : 's'} (Bell + Push)`);
    loadCtl();
  } catch (e) { toast(e.message, true); }
}


/* ── App Studio: Store Signing & Accounts (auto Android keystore, Apple account, Play upload key) ── */
S.signing = S.signing || {}; S.signTab = S.signTab || 'android'; S.appleNew = false;

/* Web app: the customer app in the browser, made for every shop by itself. iPhone customers use it until the App Store app is out. */
S.webApps = {};
async function loadWebApp(id) {
  if (!id) return;
  try { S.webApps[id] = await api('/master/web-app/' + id); syncWebDomain(id); } catch (e) { S.webApps[id] = { error: e.message }; }
  paintWebApp(id);
  // DNS and the certificate become ready on their own: look again while this card is on the screen
  clearTimeout(S.webAppTimer);
  const w = S.webApps[id];
  if (w.enabled && w.built && !w.live) S.webAppTimer = setTimeout(() => { if (S.studioSel === id && $('#studio-webapp-box')) loadWebApp(id); }, 30000);
}
// An address given automatically after the page was opened must also be in the form, or the next Save would clear it
function syncWebDomain(id) {
  const w = S.webApps[id], a = (S.studio?.apps || []).find((x) => x.id === id);
  if (!a || !w.domain || a.domain) return;
  a.domain = w.domain;
  if (S.studioSel === id && S.draft && !S.draft.domain) S.draft.domain = w.domain;
}
function paintWebApp(id) { const box = $('#studio-webapp-box'); if (box && S.studioSel === id) box.innerHTML = renderWebApp(id); }
async function setWebApp(id, on) {
  if (S.webApps[id]) { S.webApps[id].enabled = on; paintWebApp(id); }
  try { S.webApps[id] = await api('/master/web-app/' + id, { method: 'PUT', body: { enabled: on } }); syncWebDomain(id); toast(on ? 'Web app is ON' : 'Web app is OFF'); }
  catch (e) { if (S.webApps[id]) S.webApps[id].enabled = !on; toast(e.message, true); }
  paintWebApp(id);
}
function webAppMessage(id) {
  const w = S.webApps[id], a = (S.studio?.apps || []).find((x) => x.id === id) || {};
  const name = a.app_name || a.business_name || 'Our app';
  return `${name} is now on iPhone.\n\n1. Open this link in Safari: ${w.url}\n2. Tap Share, then "Add to Home Screen"\n3. Open the new icon and log in with your mobile number`;
}
function renderWebApp(id) {
  const w = S.webApps[id];
  const badge = !w || w.error ? '' : !w.enabled ? '<span class="badge gray">OFF</span>' : w.live ? '<span class="badge green">✓ Live</span>'
    : w.dns_ready ? '<span class="badge amber">SSL issuing, about 2 minutes</span>' : '<span class="badge amber">Waiting for DNS</span>';
  const head = `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <div><b style="font-size:14px">Web App for iPhone</b> ${badge}
        <div class="sub">Made automatically for every shop. Customers add it to the Home Screen until the App Store app is ready. No build and no store review.</div></div>
      ${w && !w.error ? `<label class="switch" title="Web app on / off"><input type="checkbox" id="webapp-on" ${w.enabled ? 'checked' : ''} onchange="setWebApp('${id}', this.checked)"><span></span></label>` : ''}</div>`;
  const box = (body) => `<div style="background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:14px">${head}${body}</div>`;
  if (!w) return box('<div class="sub" style="margin-top:10px">Loading…</div>');
  if (w.error) return box(`<div class="badge red" style="margin-top:10px">${esc(w.error)}</div>`);
  if (!w.built) return box('<div class="note gray" style="margin-top:10px">The web app files are not on this server yet.</div>');
  if (!w.enabled) return box('<div class="note gray" style="margin-top:10px">Customers who open the link see the shop\'s app page with the store buttons instead.</div>');
  const dnsHelp = (w.domain && !w.auto)
    ? `<b>${esc(w.domain)}</b> does not reach this server yet. The exact DNS record is in Step 4 (Custom Domain).`
    : `Add this record <b>once</b> in the DNS of <b>${esc(w.root)}</b>. After that every shop, old and new, gets its own web address by itself.
       <div style="margin-top:8px"><code>Type: A</code> &nbsp; <code>Name: *</code> &nbsp; <code>Points to: ${esc(w.server_ip)}</code></div>`;
  const help = w.live ? '' : w.dns_ready ? '<div class="note gray" style="margin-top:10px">The address works. Its HTTPS certificate is being made now.</div>' : `<div class="note" style="margin-top:10px"><span>${dnsHelp}</span></div>`;
  const link = !w.url ? '' : `<div style="display:flex;gap:16px;margin-top:12px;flex-wrap:wrap;align-items:flex-start">
      ${w.qr ? `<div style="width:132px;flex-shrink:0;border:1px solid #e2e8f0;border-radius:8px;padding:4px;line-height:0" id="webapp-qr">${w.qr.replace('<svg ', '<svg style="width:100%;height:auto" ')}</div>` : ''}
      <div style="flex:1;min-width:240px;display:flex;flex-direction:column;gap:10px">
        <div class="field"><label>Web app link</label><div class="copy"><code id="webapp-url">${esc(w.url)}</code><a class="btn sm ghost" href="${esc(w.url)}/?app=1" target="_blank" rel="noopener" title="Open">↗</a><button class="btn sm ghost" onclick="copyText('${esc(w.url)}')">${icon('copy')}</button></div></div>
        <div class="sub" style="line-height:1.6"><b>On the iPhone:</b> open the link in Safari → Share → Add to Home Screen → open the new icon and log in.<br>
          <b>Android</b> customers who open it see the Google Play button${w.app_store_url ? '; iPhone customers are now sent to the App Store.' : '.'}</div>
        <div><button class="btn sm" onclick="copyText(webAppMessage('${id}'))">${icon('copy')} Copy message for customers</button></div>
      </div></div>`;
  return box(help + link);
}

async function loadSigning(id) {
  if (!id) return;
  try { S.signing[id] = await api(`/master/app-studio/${id}/signing`); } catch (e) { S.signing[id] = { error: e.message }; }
  paintSigning(id);
}
function paintSigning(id) { const box = $('#studio-signing-box'); if (box && S.studioSel === id) box.innerHTML = renderSigning(id); }
function setSignTab(t) { S.signTab = t; paintSigning(S.studioSel); }
const sgDate = (v) => v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const sgRow = (k, v) => `<div style="display:flex;gap:10px;padding:3px 0;font-size:12px"><span style="width:120px;color:#64748b;flex-shrink:0">${k}</span><span style="min-width:0;overflow:hidden;text-overflow:ellipsis">${v}</span></div>`;

function renderSigning(id) {
  const s = S.signing[id];
  const head = `<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
      <div><b style="font-size:14px">🔐 Store Signing &amp; Accounts</b>
        <div class="sub">Android keystore is created automatically · Apple account is connected once · keys are saved encrypted in GitHub Secrets</div></div>
      ${s && s.store_key ? `<span class="badge">Store account key: <code>${esc(s.store_key)}</code></span>` : ''}
    </div>`;
  if (!s) return `<div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px">${head}<div class="sub">Loading signing status…</div></div>`;
  if (s.error) return `<div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px">${head}<span class="badge red">${esc(s.error)}</span> <button class="btn sm" onclick="loadSigning('${id}')">↻ Retry</button></div>`;
  const gh = s.github && !s.github.ok ? `<div class="note" style="margin-bottom:8px;background:#FEF2F2;border:1px solid #FECACA;color:#991B1B;padding:8px 10px;border-radius:8px;font-size:12px">⚠ ${esc(s.github.error || 'GitHub token cannot save secrets')}</div>` : '';
  const tab = (k, l, ok) => `<button class="btn sm ${S.signTab === k ? 'primary' : ''}" onclick="setSignTab('${k}')">${l} ${ok ? '✓' : ''}</button>`;
  let body = '';

  if (S.signTab === 'android') {
    const a = s.android || {};
    body = a.ready ? `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><b>Android upload keystore</b><span class="badge green">✓ Ready · saved in GitHub</span></div>
      ${sgRow('Alias', `<code>${esc(a.alias)}</code>`)}${sgRow('Password', `<code>${esc(a.password)}</code>`)}
      ${sgRow('Created', `${sgDate(a.created_at)} · valid till ${sgDate(a.valid_to)}`)}${sgRow('SHA-256', `<code style="font-size:11px">${esc(a.sha256)}</code>`)}
      ${sgRow('GitHub', `4 secrets · <code>ANDROID_*_${esc(s.store_key)}</code> · synced ${sgDate(a.synced_at)}`)}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <button class="btn sm primary" onclick="signBackup('${id}')">⬇ Download Keystore Backup (.zip)</button>
        <button class="btn sm" onclick="signAndroid('${id}', false)">↻ Re-sync to GitHub</button>
        <button class="btn sm danger" onclick="signAndroid('${id}', true)" title="Never after the app is live on Play Store">⚠ Replace keystore</button>
      </div>
      <div class="sub" style="margin-top:6px">Every update is signed with this same keystore. Keep the backup safe — it is also stored encrypted on the server.</div>`
    : `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><b>Android upload keystore</b><span class="badge amber">${a.created ? '⚠ Created, not yet saved to GitHub' : '⏳ Created automatically on the first build'}</span></div>
      <div class="sub" style="line-height:1.5">When you press <b>Build</b>, the server creates this shop's keystore (strong password, valid 25 years), saves the 4 secrets in GitHub and keeps an encrypted backup — nothing to type.</div>
      <div style="margin-top:8px"><button class="btn sm primary" onclick="signAndroid('${id}', false)">⚡ ${a.created ? 'Save to GitHub now' : 'Create now (without building)'}</button></div>`;
  } else if (S.signTab === 'ios') {
    const ap = s.apple || {}; const accs = ap.accounts || [];
    const sel = S.appleNew || (!ap.selected && !accs.length) ? 'new' : (ap.selected || 'default');
    const def = accs.find((x) => x.is_default);
    const opts = `<option value="default" ${sel === 'default' ? 'selected' : ''}>Vaultra default Apple account${def ? ' — ' + esc(def.name) : ''}</option>`
      + accs.map((x) => `<option value="${x.id}" ${sel === x.id ? 'selected' : ''}>${esc(x.name)} (Team ${esc(x.team_id)})</option>`).join('')
      + `<option value="new" ${sel === 'new' ? 'selected' : ''}>+ Connect a new Apple account…</option>`;
    const cur = accs.find((x) => x.id === sel);
    body = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><b>Apple Developer account</b>
        ${ap.synced_at ? '<span class="badge green">✓ Connected</span>' : sel === 'default' && def ? '<span class="badge green">✓ Using Vaultra default</span>' : '<span class="badge amber">Connect once</span>'}</div>
      <select class="select" onchange="appleSelect('${id}', this.value)" style="margin-bottom:8px">${opts}</select>
      ${sel === 'new' ? `
        <div class="sub" style="margin-bottom:8px;line-height:1.5">Apple does not let software create these keys — copy them once from App Store Connect → Users and Access → Integrations → App Store Connect API (role <b>App Manager</b>). After this, certificates and provisioning profiles are created automatically on every build.</div>
        <div class="grid g2">
          <div class="field"><label>Account name</label><input class="input" id="ap_name" placeholder="XYZ Jewellers Pvt Ltd"></div>
          <div class="field"><label>Team ID</label><input class="input" id="ap_team" maxlength="10" placeholder="A1B2C3D4E5" oninput="this.value=this.value.toUpperCase()"></div>
          <div class="field"><label>Key ID</label><input class="input" id="ap_kid" maxlength="12" placeholder="2X9R4HXF34" oninput="this.value=this.value.toUpperCase()"></div>
          <div class="field"><label>Issuer ID</label><input class="input" id="ap_iss" placeholder="69a6de7e-xxxx-xxxx-xxxx-xxxxxxxxxxxx"></div>
          <div class="field" style="grid-column:1/-1"><label>.p8 key file (downloadable only once from Apple)</label><input class="input" type="file" id="ap_p8" accept=".p8" style="padding-top:8px"></div>
        </div>
        <button class="btn sm primary" id="ap_btn" onclick="appleConnect('${id}')">🔗 Verify with Apple &amp; Connect</button>`
      : cur ? `${sgRow('Team ID', `<code>${esc(cur.team_id)}</code>`)}${sgRow('Key ID', `<code>${esc(cur.key_id)}</code>`)}${sgRow('Apple check', `✓ verified ${sgDate(cur.verified_at)}`)}
          ${sgRow('GitHub', ap.synced_at && ap.selected === cur.id ? `4 secrets · <code>*_${esc(s.store_key)}</code> · synced ${sgDate(ap.synced_at)}` : '—')}
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
            <button class="btn sm" onclick="appleSelect('${id}', '${cur.id}')">↻ Re-sync to GitHub</button>
            ${cur.is_default ? '' : `<button class="btn sm" onclick="appleDefault('${cur.id}')">★ Make Vaultra default</button>`}
          </div>`
      : `<div class="sub">${def ? `Builds use the Vaultra default Apple account (${esc(def.name)}).` : 'No Vaultra default Apple account yet — connect one and press "Make Vaultra default", or connect this jeweller\'s own account.'}</div>`}
      <div class="sub" style="margin-top:8px">Once connected, an Apple account can be picked for other jewellers from this list — no need to fill the form again.</div>`;
  } else {
    const p = s.play || {};
    body = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><b>Google Play auto-upload</b>${p.ready ? `<span class="badge green">✓ ${esc(p.client_email)}</span>` : '<span class="badge">Optional</span>'}</div>
      <div class="sub" style="line-height:1.5;margin-bottom:8px">Only needed for <b>"Upload to store after build"</b>. Without it, download the .AAB and upload it in Play Console. Google requires the <b>first</b> .AAB of a new app to be uploaded by hand; later updates can go automatically.</div>
      <div class="field"><label>Service account JSON (Play Console → Setup → API access, role Release manager)</label><input class="input" type="file" id="pl_json" accept=".json,application/json" style="padding-top:8px"></div>
      <button class="btn sm primary" id="pl_btn" onclick="playUpload('${id}')">Save to GitHub</button>`;
  }

  return `<div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;background:#fff">${head}${gh}
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">${tab('android', '🤖 Android signing', s.android?.ready)}${tab('ios', '🍎 Apple account', !!s.apple?.synced_at)}${tab('play', '▶ Play auto-upload (optional)', s.play?.ready)}</div>
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px">${body}</div></div>`;
}

async function signAndroid(id, replace) {
  let confirmText = '';
  if (replace) {
    confirmText = prompt('Replacing the keystore means an app already on Play Store can NOT be updated any more (unless Google resets the upload key).\nThe old keystore is kept as a backup.\n\nType REPLACE to continue:') || '';
    if (confirmText.trim().toUpperCase() !== 'REPLACE') return;
  }
  toast('Working on the Android keystore…');
  try { const r = await api(`/master/app-studio/${id}/signing/android`, { method: 'POST', body: { replace, confirm: confirmText } }); toast(r.message); }
  catch (e) { toast(e.message, true); }
  loadSigning(id);
}

async function signAuthFetch(path, opts = {}) {
  const tok = localStorage.getItem('master_token') || '';
  if (!tok) { if (typeof logout === 'function') logout(); throw new Error('Session expired — please sign in again'); }
  const r = await fetch(API + path, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + tok } });
  if (r.status === 401) throw new Error(endSession('master_token', r));
  if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error((typeof d.detail === 'string' && d.detail) || 'Request failed'); }
  return r;
}

async function signBackup(id) {
  try {
    const r = await signAuthFetch(`/master/app-studio/${id}/signing/android/backup`);
    const blob = await r.blob(); const cd = r.headers.get('Content-Disposition') || '';
    const fn = (cd.match(/filename="([^"]+)"/) || [])[1] || 'keystore-backup.zip';
    const u = URL.createObjectURL(blob); const el = document.createElement('a'); el.href = u; el.download = fn; document.body.appendChild(el); el.click(); el.remove(); URL.revokeObjectURL(u);
    toast('Keystore backup downloaded — keep it safe');
  } catch (e) { toast(e.message, true); }
}

async function appleSelect(id, aid) {
  if (aid === 'new') { S.appleNew = true; paintSigning(id); return; }
  S.appleNew = false;
  try { const r = await api(`/master/app-studio/${id}/signing/apple`, { method: 'POST', body: { account_id: aid } }); toast(r.message); }
  catch (e) { toast(e.message, true); }
  loadSigning(id);
}

async function appleConnect(id) {
  const f = $('#ap_p8')?.files?.[0];
  const vals = { name: $('#ap_name').value.trim(), team_id: $('#ap_team').value.trim(), key_id: $('#ap_kid').value.trim(), issuer_id: $('#ap_iss').value.trim() };
  if (!vals.team_id || !vals.key_id || !vals.issuer_id || !f) return toast('Fill Team ID, Key ID, Issuer ID and choose the .p8 file', true);
  const b = $('#ap_btn'); if (b) { b.disabled = true; b.textContent = 'Checking with Apple…'; }
  try {
    const fd = new FormData(); Object.entries(vals).forEach(([k, v]) => fd.append(k, v)); fd.append('jid', id); fd.append('p8', f);
    const r = await (await signAuthFetch('/master/apple-accounts', { method: 'POST', body: fd })).json();
    S.appleNew = false; toast(r.message || 'Apple account connected');
  } catch (e) { toast(e.message, true); if (b) { b.disabled = false; b.textContent = '🔗 Verify with Apple & Connect'; } return; }
  loadSigning(id);
}

async function appleDefault(aid) {
  try { const r = await api(`/master/apple-accounts/${aid}/default`, { method: 'POST', body: {} }); toast(r.message); }
  catch (e) { toast(e.message, true); }
  loadSigning(S.studioSel);
}

async function playUpload(id) {
  const f = $('#pl_json')?.files?.[0]; if (!f) return toast('Choose the service account JSON file', true);
  const b = $('#pl_btn'); if (b) { b.disabled = true; b.textContent = 'Saving…'; }
  try {
    const fd = new FormData(); fd.append('file', f);
    const r = await (await signAuthFetch(`/master/app-studio/${id}/signing/play`, { method: 'POST', body: fd })).json();
    toast(r.message);
  } catch (e) { toast(e.message, true); }
  loadSigning(id);
}
