(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const dom = Object.fromEntries([
    'play-button', 'play-button-label', 'play-symbol', 'restart-button', 'latest-button',
    'fullscreen-button', 'film-button', 'exit-film-button', 'typing-speed', 'speed-value',
    'poll-interval', 'terminal-scroll', 'record-output', 'empty-state', 'empty-title',
    'empty-description', 'playback-badge', 'playback-label', 'current-record-label',
    'stream-origin', 'mode-chip', 'source-name', 'source-detail', 'total-count',
    'completed-count', 'queue-count', 'queue-progress', 'queue-fill', 'queue-note',
    'connection-banner', 'connection-message', 'retry-button', 'connection-indicator',
    'connection-label', 'terminal-footnote', 'truncation-note', 'follow-button',
    'recent-empty', 'recent-list', 'toast', 'active-record-id',
    'replay-mode', 'replay-hint', 'key-action-label', 'initial-language', 'input-mode-label',
  ].map((id) => [id, $(id)]));

  const segmenter = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('ko', { granularity: 'grapheme' }) : null;
  const MAX_DISPLAYED_RECORDS = 120;
  const state = {
    generation: 0, ready: false, playing: true, connected: false, hasLoaded: false,
    fetchedText: new Map(), views: new Map(), queue: [], active: null, completed: 0, displayed: 0, removed: 0,
    total: null, maxQueue: 500, batchLimit: 100, pollMs: 1000, typingMs: 45,
    pollTimer: null, playbackTimer: null, pollGeneration: null, request: null,
    failures: 0, needsLatestBaseline: false, following: true, filming: false,
    toastTimer: null,
    replayMode: 'keys', engines: new Map(), idleCursor: null, followTarget: null, initialMode: 'en',
  };

  function setText(id, value) { dom[id].textContent = value; }
  function formatCount(value) { return value.toLocaleString('ko-KR'); }
  function occupancy() { return state.queue.length + (state.active ? 1 : 0); }
  function graphemes(text) {
    return segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : Array.from(text);
  }
  function shortTime(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toLocaleTimeString('ko-KR', {
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
  }
  function toast(message) {
    clearTimeout(state.toastTimer);
    setText('toast', message);
    dom.toast.hidden = false;
    state.toastTimer = setTimeout(() => { dom.toast.hidden = true; }, 3500);
  }

  function updateControls() {
    setText('play-button-label', state.playing ? '일시정지' : '재생');
    setText('play-symbol', state.playing ? 'Ⅱ' : '▶');
    dom['play-button'].setAttribute('aria-label', state.playing ? '재생 일시정지' : '기록 재생 시작');
    dom['playback-badge'].classList.toggle('playing', state.playing && !!state.active);
    dom['playback-badge'].classList.toggle('paused', !state.playing);
    dom['record-output'].classList.toggle('paused-stream', !state.playing);
    setText('playback-label', !state.ready ? '준비 중' : !state.playing ? '일시정지' : state.active ? '재생 중' : '기록 대기');
    for (const id of ['play-button', 'restart-button', 'latest-button']) dom[id].disabled = !state.ready;
    dom['initial-language'].disabled = state.replayMode !== 'keys';
  }

  function updateStats() {
    setText('total-count', state.total === null ? '—' : formatCount(state.total));
    setText('completed-count', formatCount(state.completed));
    setText('queue-count', formatCount(state.queue.length));
    dom['queue-progress'].setAttribute('aria-valuemax', String(state.maxQueue));
    dom['queue-progress'].setAttribute('aria-valuenow', String(Math.min(occupancy(), state.maxQueue)));
    dom['queue-fill'].style.width = `${Math.min(100, occupancy() / state.maxQueue * 100)}%`;
    setText('queue-note', occupancy() >= state.maxQueue
      ? '대기열이 차면 수신을 쉬고, 재생 후 이어받습니다.'
      : !state.playing && occupancy() > 0 ? '일시정지 중 · 기록을 보관하고 있습니다.'
      : '내용이 늘어나면 이어서 재생합니다.');
    if (!state.active) setText('current-record-label', state.needsLatestBaseline
      ? '현재 내용 확인 중' : state.queue.length > 0 ? `${formatCount(state.queue.length)}개 변경 대기`
      : state.hasLoaded ? '내용 변경을 기다리는 중' : '기록을 불러오는 중');
  }

  function updateConnection(connected, message) {
    state.connected = connected;
    dom['connection-indicator'].classList.toggle('disconnected', !connected);
    setText('connection-label', connected ? '소스 연결됨' : state.ready ? '연결 재시도 중' : '소스 연결 중');
    dom['connection-banner'].hidden = connected || !message;
    if (message) setText('connection-message', message);
    setText('terminal-footnote', !connected && state.ready
      ? '받아둔 기록은 계속 재생할 수 있습니다'
      : '같은 ID에 추가된 내용은 이어서 재생합니다');
  }

  function followOutput() {
    if (!state.following) return;
    const scroll = dom['terminal-scroll'];
    const cursor = state.active ? state.active.cursor : state.idleCursor;
    if (cursor && !cursor.hidden) {
      const caret = cursor.getBoundingClientRect();
      const bounds = scroll.getBoundingClientRect();
      if (caret.bottom > bounds.bottom - 24) scroll.scrollTop += caret.bottom - bounds.bottom + 24;
      else if (caret.top < bounds.top + 20) scroll.scrollTop -= bounds.top + 20 - caret.top;
    } else scroll.scrollTop = scroll.scrollHeight;
    state.followTarget = scroll.scrollTop;
  }

  function renderEditor(view, editor) {
    const snapshot = editor.view();
    view.textNode.data = snapshot.before;
    view.selection.textContent = snapshot.selected;
    view.afterNode.data = snapshot.after;
    view.text.insertBefore(view.cursor, snapshot.caretAtStart ? view.selection : view.afterNode);
    updateLanguage(snapshot.inputMode || state.initialMode, snapshot.composing);
    setText('key-action-label', snapshot.notice || (snapshot.composing ? '한글 조합 중' : 'KEY REPLAY'));
  }

  function updateLanguage(mode, composing = false) {
    setText('input-mode-label', mode === 'raw' ? '원문 / RAW' : mode === 'ko' ? '한글 / KO' : '영어 / EN');
    dom['input-mode-label'].dataset.mode = mode;
    dom['input-mode-label'].classList.toggle('composing', !!composing);
    dom['input-mode-label'].title = composing ? '한글 조합 중' : '재생 중인 기록의 입력 모드';
  }

  function addRecent(record, changeText) {
    dom['recent-empty'].hidden = true;
    const item = document.createElement('li');
    const mark = document.createElement('span');
    mark.className = 'recent-mark';
    mark.setAttribute('aria-hidden', 'true');
    const preview = document.createElement('span');
    preview.className = 'recent-preview';
    preview.textContent = changeText.replace(/\s+/g, ' ').trim() || '(빈 내용으로 변경)';
    preview.title = `기록 #${record.id}`;
    const time = document.createElement('span');
    time.className = 'recent-time';
    time.textContent = shortTime(record.created_at) || `#${record.id}`;
    item.append(mark, preview, time);
    dom['recent-list'].prepend(item);
    while (dom['recent-list'].children.length > 5) dom['recent-list'].lastElementChild.remove();
  }

  function startRecord(change) {
    const { record } = change;
    if (state.idleCursor) state.idleCursor.hidden = true;
    state.idleCursor = null;
    let engine = null;
    if (state.replayMode === 'keys') {
      engine = state.engines.get(record.id);
      if (!engine || change.kind !== 'append') {
        engine = { decoder: new ReplayKeys.Decoder(), editor: new ReplayKeys.Editor({ initialMode: state.initialMode }) };
        state.engines.set(record.id, engine);
      }
    }
    dom['empty-state'].hidden = true;
    setText('active-record-id', record.id);
    let view = state.views.get(record.id);
    if (view) {
      // Keep the active record visible while retaining its already rendered text.
      dom['record-output'].append(view.row);
      view.row.classList.remove('complete');
      view.row.classList.add('current');
      if (change.kind === 'replace') {
        view.textNode.data = '';
        view.selection.textContent = '';
        view.afterNode.data = '';
      }
      view.changeLabel.textContent = change.kind === 'replace' ? '내용 변경 · 현재 내용으로 다시 표시' : '추가된 내용';
      view.changeLabel.className = `record-change ${change.kind === 'append' ? 'append' : ''}`;
    } else {
    state.displayed += 1;
    const row = document.createElement('article');
    row.className = 'record-row current';
    row.dataset.recordId = record.id;
    row.setAttribute('aria-label', `기록 ${record.id}`);
    const number = document.createElement('span');
    number.className = 'record-number';
    number.textContent = String(state.displayed).padStart(2, '0');
    number.setAttribute('aria-hidden', 'true');
    const content = document.createElement('div');
    content.className = 'record-content';
    const info = document.createElement('div');
    info.className = 'record-info';
    const id = document.createElement('span');
    id.textContent = `#${record.id}`;
    info.append(id);
    const time = shortTime(record.created_at);
    if (time) {
      const timestamp = document.createElement('time');
      timestamp.dateTime = record.created_at;
      timestamp.textContent = time;
      info.append(timestamp);
    }
    if (record.session_id) {
      const session = document.createElement('span');
      session.className = 'record-session';
      session.textContent = record.session_id;
      info.append(session);
    }
    const text = document.createElement('div');
    text.className = 'record-text';
    const textNode = document.createTextNode('');
    const selection = document.createElement('span');
    selection.className = 'replay-selection';
    const afterNode = document.createTextNode('');
    const cursor = document.createElement('span');
    cursor.className = 'playhead';
    cursor.setAttribute('aria-hidden', 'true');
    const changeLabel = document.createElement('span');
    changeLabel.className = `record-change ${change.kind === 'append' ? 'append' : ''}`;
    changeLabel.textContent = change.kind === 'replace' ? '내용 변경 · 현재 내용으로 다시 표시'
      : change.kind === 'append' ? '추가된 내용 · 앞선 내용은 화면에서 생략' : '';
    info.append(changeLabel);
    text.append(textNode, selection, cursor, afterNode);
    content.append(info, text);
    row.append(number, content);
    dom['record-output'].append(row);
    view = { row, textNode, selection, afterNode, cursor, text, changeLabel };
    state.views.set(record.id, view);
    while (dom['record-output'].children.length > MAX_DISPLAYED_RECORDS) {
      const previousHeight = dom['terminal-scroll'].scrollHeight;
      state.views.delete(dom['record-output'].firstElementChild.dataset.recordId);
      dom['record-output'].firstElementChild.remove();
      state.removed += 1;
      if (!state.following) dom['terminal-scroll'].scrollTop -= previousHeight - dom['terminal-scroll'].scrollHeight;
    }
    if (state.removed > 0) {
      dom['truncation-note'].hidden = false;
      setText('truncation-note', `앞선 ${formatCount(state.removed)}개 기록은 화면 표시에서 생략했습니다. ‘처음부터’로 다시 재생할 수 있습니다.`);
    }
    }
    view.cursor.hidden = false;
    if (engine) renderEditor(view, engine.editor);
    else {
      setText('key-action-label', 'RAW LOG');
      updateLanguage('raw');
    }
    const parts = engine ? engine.decoder.push(change.text) : graphemes(change.text);
    state.active = { record, changeText: change.text, view, engine, row: view.row,
      textNode: view.textNode, cursor: view.cursor, parts, index: 0 };
    updateControls();
    updateStats();
    followOutput();
  }

  function tickPlayback() {
    clearTimeout(state.playbackTimer);
    state.playbackTimer = null;
    if (!state.playing || !state.ready) return;
    if (!state.active) {
      if (state.queue.length === 0) { updateControls(); return; }
      startRecord(state.queue.shift());
    }
    const active = state.active;
    if (active.index < active.parts.length) {
      if (active.engine) {
        active.engine.editor.apply(active.parts[active.index]);
        renderEditor(active.view, active.engine.editor);
      } else active.textNode.appendData(active.parts[active.index]);
      active.index += 1;
      setText('current-record-label', `기록 #${active.record.id} · ${formatCount(active.index)} / ${formatCount(active.parts.length)}${active.engine ? '동작' : '자'}`);
      followOutput();
    }
    if (active.index >= active.parts.length) {
      state.idleCursor = active.cursor;
      active.row.classList.remove('current');
      active.row.classList.add('complete');
      addRecent(active.record, active.engine ? active.engine.editor.view().text.slice(-100) : active.changeText);
      if (active.engine && active.engine.decoder.pending) setText('key-action-label', '키 기록의 나머지를 기다리는 중');
      state.active = null;
      state.completed += 1;
      updateStats();
      updateControls();
      if (occupancy() === state.maxQueue - 1) schedulePoll(0);
    }
    if (state.active || state.queue.length > 0) state.playbackTimer = setTimeout(tickPlayback, state.typingMs);
  }

  function kickPlayback() {
    if (state.playing && state.playbackTimer === null && !state.active && state.queue.length > 0) tickPlayback();
  }

  function schedulePoll(delay) {
    clearTimeout(state.pollTimer);
    state.pollTimer = setTimeout(poll, delay);
  }

  async function getJSON(path, generation) {
    if (state.request) {
      try { await state.request.promise; } catch (_) { /* A reset may abort the previous request. */ }
    }
    if (generation !== state.generation) throw new DOMException('Superseded request', 'AbortError');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    const request = { controller, promise: null };
    request.promise = (async () => {
      const response = await fetch(path, { signal: controller.signal, cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!response.ok) {
        let message = `응답 오류 (${response.status})`;
        try { const body = await response.json(); if (typeof body.error === 'string') message = body.error; } catch (_) { /* Keep the HTTP status when no JSON error is available. */ }
        throw new Error(message);
      }
      return response.json();
    })();
    state.request = request;
    try { return await request.promise; }
    finally {
      clearTimeout(timeout);
      if (state.request === request) state.request = null;
    }
  }

  function validateSnapshot(data) {
    if (!data || !Array.isArray(data.records) || data.records.length > 200
      || !Number.isSafeInteger(data.total) || data.total < 0) {
      throw new Error('기록 응답 형식을 확인해 주세요.');
    }
    const ids = new Set();
    for (const record of data.records) {
      if (!record || typeof record.id !== 'string' || record.id.length === 0 || ids.has(record.id) || typeof record.text !== 'string'
        || (record.created_at !== null && typeof record.created_at !== 'string')
        || (record.session_id !== null && typeof record.session_id !== 'string')) {
        throw new Error('기록 순서 또는 내용 형식을 확인해 주세요.');
      }
      ids.add(record.id);
    }
    return data;
  }

  async function poll() {
    state.pollTimer = null;
    if (!state.ready) return;
    const generation = state.generation;
    if (state.pollGeneration === generation) return;
    state.pollGeneration = generation;
    let nextDelay = state.pollMs;
    try {
      const available = state.maxQueue - occupancy();
      if (available <= 0) return;
      const baseline = state.needsLatestBaseline;
      const data = validateSnapshot(await getJSON('/api/snapshot', generation));
      if (generation !== state.generation) return;
      state.failures = 0;
      state.total = data.total;
      state.hasLoaded = true;
      updateConnection(true);
      if (baseline) {
        state.fetchedText = new Map(data.records.map((record) => [record.id, record.text]));
        state.needsLatestBaseline = false;
        if (state.replayMode === 'keys') {
          for (const record of data.records) {
            startRecord({ record, text: record.text, kind: 'new' });
            const active = state.active;
            for (const token of active.parts) active.engine.editor.apply(token);
            renderEditor(active.view, active.engine.editor);
            state.idleCursor = active.cursor;
            active.row.classList.remove('current');
            active.row.classList.add('complete');
            active.view.changeLabel.textContent = '현재 상태 · 이후 키 동작부터 재생';
            state.active = null;
          }
          updateControls();
          followOutput();
        }
        nextDelay = state.pollMs;
      } else {
        for (const record of data.records) {
          const previous = state.fetchedText.get(record.id);
          if (previous === record.text) continue;
          if (occupancy() >= state.maxQueue) break;
          const kind = previous === undefined ? 'new' : record.text.startsWith(previous) ? 'append' : 'replace';
          const text = kind === 'append' ? record.text.slice(previous.length) : record.text;
          // Remember a snapshot only after its entire change has entered the queue.
          state.queue.push({ record, kind, text });
          state.fetchedText.set(record.id, record.text);
        }
      }
      updateStats();
      kickPlayback();
    } catch (error) {
      if (generation !== state.generation) return;
      state.failures += 1;
      nextDelay = Math.min(30000, Math.max(1000, state.pollMs) * 2 ** Math.min(state.failures - 1, 5));
      updateConnection(false, `기록 소스에 연결하지 못했습니다. 자동으로 다시 시도합니다. ${error.name === 'AbortError' ? '응답 시간이 초과되었습니다.' : error.message}`);
    } finally {
      if (state.pollGeneration === generation) state.pollGeneration = null;
      if (generation === state.generation) schedulePoll(nextDelay);
    }
  }

  function resetReplay(fromLatest) {
    if (!state.ready) return;
    state.generation += 1;
    if (state.request) state.request.controller.abort();
    clearTimeout(state.pollTimer);
    clearTimeout(state.playbackTimer);
    state.pollTimer = null;
    state.playbackTimer = null;
    state.fetchedText = new Map();
    state.views = new Map();
    state.engines = new Map();
    state.queue = [];
    state.active = null;
    state.idleCursor = null;
    state.followTarget = null;
    state.completed = 0;
    state.displayed = 0;
    state.removed = 0;
    state.failures = 0;
    state.playing = true;
    state.needsLatestBaseline = fromLatest;
    state.following = true;
    state.hasLoaded = false;
    dom['record-output'].replaceChildren();
    dom['recent-list'].replaceChildren();
    dom['empty-state'].hidden = false;
    dom['recent-empty'].hidden = false;
    dom['truncation-note'].hidden = true;
    dom['follow-button'].hidden = true;
    setText('active-record-id', '—');
    setText('key-action-label', state.replayMode === 'keys' ? 'KEY REPLAY' : 'RAW LOG');
    updateLanguage(state.replayMode === 'keys' ? state.initialMode : 'raw');
    setText('stream-origin', fromLatest ? state.replayMode === 'keys' ? '현재 상태부터 키 동작 재생' : '지금부터 새 기록 재생' : '처음부터 재생');
    setText('empty-title', fromLatest ? '다음 기록부터 이어집니다' : '첫 기록을 기다리고 있어요');
    setText('empty-description', fromLatest ? '현재 내용을 확인한 뒤, 새로 추가되는 내용부터 재생합니다.' : '저장된 내용을 한 글자씩 재생하고, 추가된 내용을 이어서 표시합니다.');
    updateStats();
    updateControls();
    schedulePoll(0);
  }

  function togglePlayback() {
    if (!state.ready) return;
    state.playing = !state.playing;
    clearTimeout(state.playbackTimer);
    state.playbackTimer = null;
    updateControls();
    updateStats();
    if (state.playing) tickPlayback();
  }

  function setFilmMode(enabled) {
    state.filming = enabled;
    document.body.classList.toggle('film-mode', enabled);
    dom['exit-film-button'].hidden = !enabled;
    dom['film-button'].setAttribute('aria-pressed', String(enabled));
    (enabled ? dom['exit-film-button'] : dom['film-button']).focus({ preventScroll: true });
    requestAnimationFrame(followOutput);
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
      else toast('이 브라우저에서는 전체 화면 버튼을 지원하지 않습니다.');
    } catch (_) { toast('전체 화면을 열 수 없습니다. 브라우저의 전체 화면 기능을 이용해 주세요.'); }
  }

  function updateSpeed() {
    state.typingMs = Number(dom['typing-speed'].value);
    dom['speed-value'].replaceChildren(document.createTextNode(String(state.typingMs)));
    const unit = document.createElement('span');
    unit.textContent = state.replayMode === 'keys' ? ' ms / 동작' : ' ms / 글자';
    dom['speed-value'].append(unit);
    dom['typing-speed'].style.setProperty('--range-fill', `${(state.typingMs - 10) / 140 * 100}%`);
    dom['typing-speed'].setAttribute('aria-valuetext', `한 ${state.replayMode === 'keys' ? '동작' : '글자'}당 ${state.typingMs}밀리초`);
  }

  async function initialize() {
    const generation = state.generation;
    try {
      if (typeof ReplayKeys === 'undefined') throw new Error('키 재생 파일을 찾을 수 없습니다. 최신 ZIP 전체를 다시 풀어 주세요.');
      const config = await getJSON('/api/config', generation);
      if (generation !== state.generation) return;
      if (!config || !['demo', 'sqlite'].includes(config.mode)) throw new Error('설정 응답 형식을 확인해 주세요.');
      state.pollMs = Math.max(500, Number(config.poll_interval_ms) || 1000);
      state.typingMs = Math.max(10, Math.min(150, Number(config.typing_interval_ms) || 45));
      state.maxQueue = Math.max(1, Math.min(10000, Math.floor(Number(config.max_queued_records) || 500)));
      state.batchLimit = Math.max(1, Math.min(state.maxQueue, Math.floor(Number(config.batch_limit) || 100)));
      state.needsLatestBaseline = config.start_from === 'latest' || config.start_from === 'now';
      dom['typing-speed'].value = String(Math.round(state.typingMs / 5) * 5);
      if (![500, 1000, 2000, 5000].includes(state.pollMs)) {
        const option = document.createElement('option');
        option.value = String(state.pollMs);
        option.textContent = `${state.pollMs / 1000}초마다`;
        dom['poll-interval'].append(option);
      }
      dom['poll-interval'].value = String(state.pollMs);
      updateSpeed();
      setText('mode-chip', config.mode === 'demo' ? '샘플 데이터' : 'DB 기록');
      dom['mode-chip'].classList.toggle('demo', config.mode === 'demo');
      setText('source-name', config.source_label || (config.mode === 'demo' ? '샘플 기록' : '연결된 데이터베이스'));
      setText('source-detail', config.mode === 'demo' ? '화면 확인을 위한 샘플 기록입니다.' : config.table ? `선택된 기록 · ${config.table}` : '저장된 기록을 읽어 재생합니다.');
      setText('stream-origin', state.needsLatestBaseline ? '지금부터 새 기록 재생' : '처음부터 재생');
      state.ready = true;
      state.failures = 0;
      updateControls();
      updateStats();
      schedulePoll(0);
    } catch (error) {
      if (generation !== state.generation) return;
      updateConnection(false, `설정을 불러오지 못했습니다. 자동으로 다시 시도합니다. ${error.name === 'AbortError' ? '응답 시간이 초과되었습니다.' : error.message}`);
      clearTimeout(state.pollTimer);
      state.pollTimer = setTimeout(initialize, 3000);
    }
  }

  dom['play-button'].addEventListener('click', togglePlayback);
  dom['restart-button'].addEventListener('click', () => resetReplay(false));
  dom['latest-button'].addEventListener('click', () => {
    resetReplay(true);
    if (state.replayMode === 'keys') toast('현재 입력 상태를 바로 표시하고, 이후 키 동작부터 재생합니다.');
  });
  dom['replay-mode'].addEventListener('change', () => {
    state.replayMode = dom['replay-mode'].value;
    setText('replay-hint', state.replayMode === 'keys' ? '한/영 키·Shift+Space 전환과 한글 조합을 재현합니다.' : 'DB에 저장된 문자와 키 이름을 그대로 표시합니다.');
    updateSpeed();
    resetReplay(false);
    toast('표시 방식을 바꿨습니다. 현재 DB를 처음부터 재생합니다.');
  });
  dom['initial-language'].addEventListener('change', () => {
    state.initialMode = dom['initial-language'].value;
    resetReplay(false);
    toast('시작 입력 언어를 바꿨습니다. 현재 로그를 처음부터 재생합니다.');
  });
  dom['film-button'].addEventListener('click', () => setFilmMode(!state.filming));
  dom['exit-film-button'].addEventListener('click', () => setFilmMode(false));
  dom['fullscreen-button'].addEventListener('click', toggleFullscreen);
  dom['typing-speed'].addEventListener('input', updateSpeed);
  dom['poll-interval'].addEventListener('change', () => {
    state.pollMs = Number(dom['poll-interval'].value);
    if (state.ready) schedulePoll(0);
  });
  dom['retry-button'].addEventListener('click', () => {
    state.failures = 0;
    clearTimeout(state.pollTimer);
    if (state.ready) schedulePoll(0);
    else if (!state.request) initialize();
  });
  dom['terminal-scroll'].addEventListener('scroll', () => {
    const terminal = dom['terminal-scroll'];
    if (state.followTarget !== null && Math.abs(terminal.scrollTop - state.followTarget) < 2) return;
    state.followTarget = null;
    state.following = terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight < 55;
    dom['follow-button'].hidden = state.following || dom['record-output'].children.length === 0;
  }, { passive: true });
  dom['follow-button'].addEventListener('click', () => {
    state.following = true;
    dom['follow-button'].hidden = true;
    followOutput();
  });
  document.addEventListener('fullscreenchange', () => {
    dom['fullscreen-button'].setAttribute('aria-label', document.fullscreenElement ? '전체 화면 종료' : '전체 화면으로 보기');
    dom['fullscreen-button'].querySelector('span').textContent = document.fullscreenElement ? '전체 화면 종료' : '전체 화면';
    requestAnimationFrame(followOutput);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.filming) { event.preventDefault(); setFilmMode(false); return; }
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.isComposing) return;
    if (event.target.closest('input, select, textarea, button, a, [contenteditable="true"]')) return;
    if (event.code === 'Space') { event.preventDefault(); togglePlayback(); }
    else if (event.key.toLowerCase() === 'f') { event.preventDefault(); toggleFullscreen(); }
    else if (event.key.toLowerCase() === 'c') { event.preventDefault(); setFilmMode(!state.filming); }
  });
  window.addEventListener('beforeunload', () => { if (state.request) state.request.controller.abort(); });
  updateSpeed();
  initialize();
})();
