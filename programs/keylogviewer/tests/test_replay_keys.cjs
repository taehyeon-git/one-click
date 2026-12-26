'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Decoder, Editor, graphemes } = require('../ucc_viewer/static/replay-keys.js');

function replay(...fragments) {
  const decoder = new Decoder();
  const editor = new Editor();
  for (const fragment of fragments) {
    for (const token of decoder.push(fragment)) editor.apply(token);
  }
  return { decoder, editor, view: editor.view() };
}

function assertViewConsistent(view) {
  assert.equal(view.before + view.selected + view.after, view.text);
  assert.equal(typeof view.caretAtStart, 'boolean');
  assert.equal(typeof view.notice, 'string');
}

test('recognized keys survive every split boundary across database updates', () => {
  const examples = [
    '[BACKSPACE]', '[backspace]', '[BaCkSpAcE]', '[enter]', '[return]',
    '[delete]', '[del]', '[left]', '[right]', '[up]', '[down]', '[home]', '[end]',
    '[tab]', '[space]', '[shift]', '[shift_l]', '[shift_r]', '[ctrl]',
    '[ctrl_l]', '[ctrl_r]', '[control]', '[alt]', '[alt_gr]', '[cmd]',
    '[win]', '[super]', '[esc]', '[escape]', '[caps_lock]', '[print_screen]',
    '[page_up]', '[page_down]', '[F1]', '[F12]',
  ];
  for (const source of examples) {
    const full = new Decoder().push(source);
    assert.equal(full.length, 1, `${source} must be one key event`);
    assert.equal(full[0].type, 'key', source);
    for (let split = 0; split <= source.length; split += 1) {
      const decoder = new Decoder();
      const pieces = [...decoder.push(source.slice(0, split)), ...decoder.push(source.slice(split))];
      assert.deepEqual(pieces, full, `${source} split at ${split}`);
      assert.equal(decoder.pending, '', source);
    }
  }
});

test('aliases decode into common editing key names', () => {
  assert.deepEqual(new Decoder().push('[RETURN][Del][CONTROL][shift_l][shift_r]'), [
    { type: 'key', key: 'enter' },
    { type: 'key', key: 'delete' },
    { type: 'key', key: 'ctrl' },
    { type: 'key', key: 'shift' },
    { type: 'key', key: 'shift' },
  ]);
});

test('plain text and HTML-looking text remain literal', () => {
  const value = '<script>alert(1)</script> & 한글 👩‍💻';
  assert.equal(replay(value).view.text, value);
  assert.equal(replay('plain ', 'text', ' suffix').view.text, 'plain text suffix');
});

test('unknown bracket text is preserved without waiting indefinitely', () => {
  const decoder = new Decoder();
  const tokens = decoder.push('[hello');
  assert.equal(tokens.map((token) => token.value || '').join(''), '[hello');
  assert.equal(decoder.pending, '');
  assert.equal(replay('[hello]', ' [unknown key] ', '[BACKSPACE_typo]').view.text,
    '[hello] [unknown key] [BACKSPACE_typo]');
  assert.equal(replay('[' + 'x'.repeat(1000)).decoder.pending, '');
});

test('a partial recognized token stays buffered and later applies as one operation', () => {
  const decoder = new Decoder();
  const editor = new Editor();
  for (const token of decoder.push('ab[BACK')) editor.apply(token);
  assert.equal(editor.view().text, 'ab');
  assert.equal(decoder.pending, '[BACK');
  for (const token of decoder.push('SPACE]Z')) editor.apply(token);
  assert.equal(editor.view().text, 'aZ');
  assert.equal(decoder.pending, '');
});

test('backspace removes complete Korean and combining emoji graphemes', () => {
  assert.deepEqual(graphemes('가👩‍💻e\u0301'), ['가', '👩‍💻', 'e\u0301']);
  assert.equal(replay('가👩‍💻e\u0301[BACKSPACE][BACKSPACE]').view.text, '가');
  assert.equal(replay('한글[BACKSPACE]국').view.text, '한국');
  assert.equal(replay('[BACKSPACE][DELETE]').view.text, '');
});

test('a literal opening bracket does not swallow a following recorded key', () => {
  assert.equal(replay('[[BACKSPACE]').view.text, '');
  assert.equal(replay('[', '[BACK', 'SPACE]').view.text, '');
  assert.equal(replay('[unknown][BACKSPACE]').view.text, '[unknown');
});

test('an unknown unfinished bracket prefix still allows later key tokens', () => {
  assert.equal(replay('[hello[BACKSPACE]').view.text, '[hell');
  assert.equal(replay('[hello', '[BACKSPACE]').view.text, '[hell');
  assert.equal(replay('[hello[BA', 'CKSPACE]X').view.text, '[hellX');
});

test('graphemes spanning database updates remain one deletion unit', () => {
  assert.equal(replay('prefix e', '\u0301', '[BACKSPACE]').view.text, 'prefix ');
  assert.equal(replay('prefix 👩', '\u200d', '💻', '[BACKSPACE]').view.text, 'prefix ');
  assert.equal(replay('prefix ᄒ', 'ᅡ', 'ᆫ', '[BACKSPACE]').view.text, 'prefix ');
});

test('arrow movement, insertion, and deletion operate at the visible caret', () => {
  const first = replay('abc[left][backspace]X').view;
  assert.equal(first.text, 'aXc');
  assert.equal(first.before, 'aX');
  assert.equal(first.after, 'c');
  assertViewConsistent(first);
  assert.equal(replay('abc[left][delete]X').view.text, 'abX');
  assert.equal(replay('abc[left][left]X[right]Y').view.text, 'aXbYc');
});

test('enter, tab, space, Home and End replay within logical lines', () => {
  assert.equal(replay('ab[enter]cd[home]X[end]Y').view.text, 'ab\nXcdY');
  assert.equal(replay('a[tab]b[space]c').view.text, 'a\tb c');
  assert.equal(replay('ab\ncd').view.text, 'ab\ncd');
  assert.equal(replay('ab\bX').view.text, 'aX');
  assert.equal(replay('ab[left]\x7fX').view.text, 'aX');
});

test('up and down navigate logical line columns', () => {
  assert.equal(replay('ab\ncd[up]X[down]Y').view.text, 'abX\ncdY');
  assert.equal(replay('ab\ncd[home][up]X').view.text, 'Xab\ncd');
});

test('Shift movement selects a grapheme and the next character replaces it', () => {
  const { decoder, editor } = replay('ab👩‍💻[shift][left]');
  const selected = editor.view();
  assert.equal(selected.selected, '👩‍💻');
  assert.equal(selected.caretAtStart, true);
  assertViewConsistent(selected);
  for (const token of decoder.push('X')) editor.apply(token);
  assert.equal(editor.view().text, 'abX');
  assert.equal(editor.view().selected, '');
});

test('Ctrl+A selects all and typing replaces the selection', () => {
  const { decoder, editor } = replay('alpha[ctrl]a');
  assert.equal(editor.view().selected, 'alpha');
  assertViewConsistent(editor.view());
  for (const token of decoder.push('새 내용')) editor.apply(token);
  assert.equal(editor.view().text, '새 내용');
});

test('modifiers can cross database polls without inserting shortcut letters', () => {
  const result = replay('hello', '[ct', 'rl][sh', 'ift]', 'V');
  assert.equal(result.view.text, 'hello');
  assert.match(result.view.notice, /붙여넣기/);
  assert.equal(result.decoder.pending, '');
  assert.equal(replay('hello[ctrl]c[ctrl]v').view.text, 'hello');
  assert.equal(replay('hello[ctrl]p').view.text, 'hello');
});

test('shift preserves already recorded character casing', () => {
  assert.equal(replay('[shift]Gyun[shift]!!').view.text, 'Gyun!!');
  assert.equal(replay('[shift]g').view.text, 'g');
});

test('nontext keys produce a notice instead of literal bracket text', () => {
  for (const key of ['[esc]', '[caps_lock]', '[print_screen]', '[F12]']) {
    const result = replay('hello', key).view;
    assert.equal(result.text, 'hello', key);
    assert.ok(result.notice.length > 0, key);
  }
});

test('decoder and editor reset clears pending input, content, selection and modifiers', () => {
  const decoder = new Decoder();
  const editor = new Editor();
  for (const token of decoder.push('old[ctrl]a[BACK')) editor.apply(token);
  assert.equal(editor.view().selected, 'old');
  assert.equal(decoder.pending, '[BACK');
  decoder.reset();
  editor.reset();
  assert.equal(decoder.pending, '');
  assert.equal(editor.view().text, '');
  assert.equal(editor.view().selected, '');
  for (const token of decoder.push('new')) editor.apply(token);
  assert.equal(editor.view().text, 'new');
  assertViewConsistent(editor.view());
});

function feedReplay(editor, decoder, fragment) {
  for (const token of decoder.push(fragment)) editor.apply(token);
  return editor.view();
}

function koreanReplay(...fragments) {
  const decoder = new Decoder();
  const editor = new Editor({ initialMode: 'ko' });
  for (const fragment of fragments) feedReplay(editor, decoder, fragment);
  return { decoder, editor, view: editor.view() };
}

test('Shift+Space toggles EN to KO and composes a complete Korean greeting', () => {
  const result = replay('[shift][space]dkssudgktpdy');
  assert.equal(result.view.text, '안녕하세요');
  assert.equal(result.view.inputMode, 'ko');
  assert.equal(result.view.composing, true);
  assertViewConsistent(result.view);
  feedReplay(result.editor, result.decoder, '[shift][space] Hello');
  assert.equal(result.editor.view().text, '안녕하세요 Hello');
  assert.equal(result.editor.view().inputMode, 'en');
  assert.equal(result.editor.view().composing, false);
});

test('Hangul toggle spellings and literal Shift space survive every update boundary', () => {
  const toggles = ['[shift][space]', '[shift] ', '[Shift+Space]', '[Hangul]', '[Key.hangul]'];
  for (const toggle of toggles) {
    const source = toggle + 'dkssudgktpdy';
    for (let split = 0; split <= source.length; split += 1) {
      const result = replay(source.slice(0, split), source.slice(split));
      assert.equal(result.view.text, '안녕하세요', `${toggle}, split ${split}`);
      assert.equal(result.view.inputMode, 'ko', `${toggle}, split ${split}`);
      assert.equal(result.decoder.pending, '');
    }
  }
});

test('Ctrl or Alt with Shift+Space is not interpreted as a language toggle', () => {
  for (const shortcut of ['[ctrl][shift][space]', '[ctrl][shift] ', '[ctrl][Shift+Space]', '[alt][shift][space]']) {
    const result = replay(shortcut + 'abc');
    assert.equal(result.view.inputMode, 'en', shortcut);
    assert.equal(result.view.text, 'abc', shortcut);
  }
});

test('dedicated Hangul key names and numeric wrappers toggle at every update boundary', () => {
  const names = [
    'Hangul', 'Hangeul', 'Hanguel', 'HangulMode', 'hangul_toggle',
    '한/영', '한영', '한영키', 'VK_HANGUL', 'VK_HANGUEL', 'XK_Hangul', 'KEY_HANGEUL',
  ];
  const toggles = names.flatMap((name) => [`[${name}]`, `[Key.${name}]`])
    .concat(['<21>', '[<21>]', '<65329>', '[<65329>]']);
  for (const toggle of toggles) {
    const source = `${toggle}gks${toggle} hello`;
    for (let split = 0; split <= source.length; split += 1) {
      const result = replay(source.slice(0, split), source.slice(split));
      assert.equal(result.view.text, '한 hello', `${toggle}, split ${split}`);
      assert.equal(result.view.inputMode, 'en', `${toggle}, split ${split}`);
      assert.equal(result.view.composing, false);
      assert.equal(result.decoder.pending, '');
    }
    const result = replay(...Array.from(`${toggle}gks${toggle}[BACKSPACE]`));
    assert.equal(result.view.text, '', `${toggle} must commit the composed syllable`);
  }
});

test('ordinary numbers, Hanja keys and unrelated angle brackets do not toggle Hangul', () => {
  for (const source of ['21 [21] 65329 [65329]', '<22>', '<65332>', '[Hanja]', '[Hangul_Hanja]', '<script>', '<21x>']) {
    for (let split = 0; split <= source.length; split += 1) {
      const result = replay(source.slice(0, split), source.slice(split));
      assert.equal(result.view.text, source);
      assert.equal(result.view.inputMode, 'en');
      assert.equal(result.decoder.pending, '');
    }
  }
});

test('Alt and Ctrl remain modifiers rather than implicit dedicated Hangul keys', () => {
  for (const modifier of ['[alt_r]', '[alt_gr]', '[ctrl]', '[meta]']) {
    assert.equal(replay(`${modifier}xabc`).view.text, 'abc');
    for (const toggle of ['[한/영]', '[VK_HANGUL]', '<65329>']) {
      const result = replay(`${modifier}${toggle}abc`);
      assert.equal(result.view.text, 'abc');
      assert.equal(result.view.inputMode, 'en');
    }
  }
});

test('KO mode composes compound vowels using standard two-set keys', () => {
  for (const [keys, expected] of Object.entries({
    rhk: '과', rho: '괘', rhl: '괴', rnj: '궈', rnp: '궤', rnl: '귀', rml: '긔',
  })) {
    const result = koreanReplay(keys).view;
    assert.equal(result.text, expected, keys);
    assert.equal(result.composing, true, keys);
  }
});

test('KO mode composes final clusters and moves the final into a following syllable', () => {
  for (const [keys, expected] of Object.entries({
    rksk: '가나', rkrtk: '각사', rkqt: '값', rkqtk: '갑사', dlfr: '읽', dlfrj: '일거',
  })) assert.equal(koreanReplay(keys).view.text, expected, keys);
});

test('uppercase or Shift creates the tense consonants and shifted vowels in KO mode', () => {
  for (const [keys, expected] of Object.entries({
    Rk: '까', Ek: '따', Qk: '빠', Tk: '싸', Wk: '짜', rO: '걔', rP: '계',
    '[shift]rk': '까', 'r[shift]o': '걔',
  })) assert.equal(koreanReplay(keys).view.text, expected, keys);
  assert.equal(replay('[shift]Gyun').view.text, 'Gyun');
});

test('already-composed Korean and punctuation commit preedit without reconversion', () => {
  assert.equal(koreanReplay('한글 그대로 👩‍💻').view.text, '한글 그대로 👩‍💻');
  assert.equal(koreanReplay('rk나sk').view.text, '가나나');
  const result = koreanReplay('rk!');
  assert.equal(result.view.text, '가!');
  assert.equal(result.view.composing, false);
  feedReplay(result.editor, result.decoder, 'k');
  assert.equal(result.editor.view().text, '가!ㅏ');
});

test('backspace unwinds active Korean composition one physical key at a time', () => {
  const { editor, decoder } = koreanReplay('gks');
  assert.equal(editor.view().text, '한');
  for (const expected of ['하', 'ㅎ', '']) {
    assert.equal(feedReplay(editor, decoder, '[BACKSPACE]').text, expected);
  }
  assert.equal(editor.view().composing, false);
  const compound = koreanReplay('rhk');
  assert.equal(feedReplay(compound.editor, compound.decoder, '[backspace]').text, '고');
  assert.equal(feedReplay(compound.editor, compound.decoder, '[backspace]').text, 'ㄱ');
  const final = koreanReplay('rkqt');
  assert.equal(feedReplay(final.editor, final.decoder, '[backspace]').text, '갑');
  assert.equal(feedReplay(final.editor, final.decoder, '[backspace]').text, '가');
});

test('space, Enter, navigation, and a mode toggle commit a Korean syllable', () => {
  assert.equal(koreanReplay('gks[space][BACKSPACE][BACKSPACE]').view.text, '');
  assert.equal(koreanReplay('gks[enter][BACKSPACE][BACKSPACE]').view.text, '한\n');
  assert.equal(koreanReplay('rk[left][right][BACKSPACE]').view.text, '');
  const result = koreanReplay('gks[shift][space]');
  assert.equal(result.view.composing, false);
  assert.equal(result.view.inputMode, 'en');
  assert.equal(feedReplay(result.editor, result.decoder, '[BACKSPACE]').text, '');
});

test('cursor movement and selection edit committed Hangul without recomposing it', () => {
  const inserted = koreanReplay('rk[left]sk').view;
  assert.equal(inserted.text, '나가');
  assert.equal(inserted.before, '나');
  assert.equal(inserted.after, '가');
  assertViewConsistent(inserted);
  assert.equal(koreanReplay('rk[shift][left]sk').view.text, '나');
  assert.equal(koreanReplay('rks[ctrl]aek').view.text, '다');
  assert.equal(koreanReplay('rks[ctrl]vk').view.text, '간ㅏ');
});

test('a reconstructed baseline retains active composition for subsequent key updates', () => {
  const decoder = new Decoder();
  const editor = new Editor();
  feedReplay(editor, decoder, '[shift][space]gks');
  assert.equal(editor.view().text, '한');
  assert.equal(feedReplay(editor, decoder, '[BACK').text, '한');
  assert.equal(feedReplay(editor, decoder, 'SPACE]').text, '하');
  assert.equal(feedReplay(editor, decoder, 's').text, '한');
});

test('input mode is per-editor and reset returns to the configured initial mode', () => {
  const english = new Editor();
  const korean = new Editor({ initialMode: 'ko' });
  const englishDecoder = new Decoder();
  const koreanDecoder = new Decoder();
  feedReplay(english, englishDecoder, 'rk');
  feedReplay(korean, koreanDecoder, 'rk');
  assert.equal(english.view().text, 'rk');
  assert.equal(korean.view().text, '가');
  feedReplay(english, englishDecoder, '[shift][space]');
  feedReplay(korean, koreanDecoder, '[shift][space]');
  english.reset();
  korean.reset();
  assert.equal(english.view().inputMode, 'en');
  assert.equal(korean.view().inputMode, 'ko');
  assert.equal(english.view().text, '');
  assert.equal(korean.view().text, '');
  assert.equal(english.view().composing, false);
  assert.equal(korean.view().composing, false);
  feedReplay(korean, koreanDecoder, 'sk');
  assert.equal(korean.view().text, '나');
});

test('standalone vowels and consonants that cannot be finals start distinct preedit units', () => {
  assert.equal(koreanReplay('hk').view.text, 'ㅘ');
  assert.equal(koreanReplay('kn').view.text, 'ㅏㅜ');
  assert.equal(koreanReplay('rkEk').view.text, '가따');
  assert.equal(koreanReplay('rkQk').view.text, '가빠');
  assert.equal(koreanReplay('rkRk').view.text, '가까');
});

test('backspacing a resyllabified final does not reopen the preceding committed syllable', () => {
  const { editor, decoder } = koreanReplay('rkrtk');
  assert.equal(editor.view().text, '각사');
  assert.equal(feedReplay(editor, decoder, '[backspace]').text, '각ㅅ');
  assert.equal(feedReplay(editor, decoder, '[backspace]').text, '각');
  assert.equal(editor.view().composing, false);
  assert.equal(feedReplay(editor, decoder, '[backspace]').text, '');
});

test('Editor rejects invalid initial-language options explicitly', () => {
  for (const options of [null, [], 'ko', { initialMode: 'kr' }, { initialMode: null }]) {
    assert.throws(() => new Editor(options), TypeError);
  }
});

test('backspace preserves Enter-confirmed text for every newline spelling and update boundary', () => {
  for (const newline of ['[enter]', '[RETURN]', '\n', '\r\n']) {
    const source = `saved${newline}abc${'[BACKSPACE]'.repeat(7)}`;
    for (let split = 0; split <= source.length; split += 1) {
      const result = replay(source.slice(0, split), source.slice(split));
      assert.equal(result.view.text, 'saved\n', `${JSON.stringify(newline)}, split ${split}`);
      assert.equal(result.decoder.pending, '');
      assertViewConsistent(result.view);
    }
  }
  assert.equal(replay('first\nsecond\nlast' + '[BACKSPACE]'.repeat(12)).view.text, 'first\nsecond\n');
  assert.equal(replay('saved\nx\b\b').view.text, 'saved\n');
});

test('Ctrl+Backspace clips word and whitespace deletion to the final input line', () => {
  const { editor, decoder } = replay('saved\none two');
  assert.equal(feedReplay(editor, decoder, '[ctrl][BACKSPACE]').text, 'saved\none ');
  assert.equal(feedReplay(editor, decoder, '[ctrl][BACKSPACE]').text, 'saved\n');
  assert.equal(feedReplay(editor, decoder, '[ctrl][BACKSPACE]').text, 'saved\n');
  assert.equal(replay('saved\n   [ctrl][BACKSPACE]').view.text, 'saved\n');
  assert.equal(replay('saved\nnew[up][ctrl][BACKSPACE]').view.text, 'saved\nnew');
});

test('Backspace clips forward and reverse selections instead of erasing confirmed lines', () => {
  for (const select of ['[ctrl]a', '[ctrl][shift][home]', '[ctrl][home][ctrl][shift][end]']) {
    const result = replay(`first\nsecond\nlast${select}[BACKSPACE]`).view;
    assert.equal(result.text, 'first\nsecond\n', select);
    assertViewConsistent(result);
  }
  assert.equal(replay('old\nab[shift][left][shift][left][shift][left][BACKSPACE]').view.text, 'old\n');
  assert.equal(replay('old\nab[ctrl][home][shift][right][shift][right][BACKSPACE]').view.text, 'old\nab');
  assert.equal(replay('old\nab[ctrl]a[ctrl][BACKSPACE]').view.text, 'old\n');
});

test('moving the caret into a confirmed line does not make it backspace-editable', () => {
  for (const navigate of ['[up]', '[ctrl][home][right]', '[home][left]']) {
    assert.equal(replay(`old\nnew${navigate}[BACKSPACE]`).view.text, 'old\nnew', navigate);
  }
  assert.equal(replay('old\n[BACKSPACE][BACKSPACE]').view.text, 'old\n');
});

test('last-line Hangul composition undo and grapheme deletion stop at the newline', () => {
  const { editor, decoder } = koreanReplay('gks[enter]rmf');
  assert.equal(editor.view().text, '한\n글');
  for (const expected of ['한\n그', '한\nㄱ', '한\n', '한\n']) {
    assert.equal(feedReplay(editor, decoder, '[BACKSPACE]').text, expected);
  }
  const glyphs = replay('saved\n한👩', '\u200d', '💻e', '\u0301');
  for (const expected of ['saved\n한👩‍💻', 'saved\n한', 'saved\n', 'saved\n']) {
    assert.equal(feedReplay(glyphs.editor, glyphs.decoder, '[BACKSPACE]').text, expected);
  }
});

test('Backspace cannot undo a Hangul composition inserted into a prior confirmed line', () => {
  const { editor, decoder } = koreanReplay('gks[enter]rmf[ctrl][home]rk');
  assert.equal(editor.view().text, '가한\n글');
  assert.equal(editor.view().composing, true);
  assert.equal(feedReplay(editor, decoder, '[BACKSPACE]').text, '가한\n글');
  assert.equal(feedReplay(editor, decoder, '[ctrl][BACKSPACE]').text, '가한\n글');
});

test('the Backspace boundary is local to each editor and resets with replay', () => {
  const protectedRecord = replay('saved\n');
  const editableRecord = replay('free');
  assert.equal(feedReplay(protectedRecord.editor, protectedRecord.decoder, '[BACKSPACE]').text, 'saved\n');
  assert.equal(feedReplay(editableRecord.editor, editableRecord.decoder, '[BACKSPACE]').text, 'fre');
  protectedRecord.editor.reset();
  protectedRecord.decoder.reset();
  assert.equal(feedReplay(protectedRecord.editor, protectedRecord.decoder, 'new[BACKSPACE]').text, 'ne');
});

test('Delete, ordinary insertion, cut, and navigation retain their prior behavior', () => {
  assert.equal(replay('old\nnew[ctrl][home][end][DELETE]').view.text, 'oldnew');
  assert.equal(replay('old\nnew[ctrl]a[DELETE]').view.text, '');
  assert.equal(replay('old\nnew[ctrl]a[ctrl]x').view.text, '');
  assert.equal(replay('old\nnew[ctrl]aX').view.text, 'X');
  const moved = replay('old\nnew[ctrl][home][right]').view;
  assert.equal(moved.before, 'o');
  assert.equal(moved.after, 'ld\nnew');
});
