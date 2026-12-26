(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReplayKeys = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const segmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('ko', { granularity: 'grapheme' }) : null;

  function graphemes(value) {
    const text = String(value);
    if (segmenter) return Array.from(segmenter.segment(text), (item) => item.segment);
    // Modern browsers use Intl.Segmenter. Keep combining marks and joined emoji
    // together in the fallback as well, including across editor insertions.
    const result = [];
    for (const point of Array.from(text)) {
      const previous = result[result.length - 1];
      if (previous && (/^[\p{Mark}\uFE0E\uFE0F\u{1F3FB}-\u{1F3FF}]$/u.test(point)
        || point === '\u200d' || previous.endsWith('\u200d'))) {
        result[result.length - 1] += point;
      } else result.push(point);
    }
    return result;
  }

  const aliases = new Map();
  function alias(key, names) {
    for (const name of names) {
      aliases.set(`[${name.toLowerCase()}]`, key);
      aliases.set(`[key.${name.toLowerCase()}]`, key);
    }
  }
  alias('backspace', ['backspace', 'back_space', 'bs']);
  alias('enter', ['enter', 'return']);
  alias('delete', ['delete', 'del']);
  for (const key of ['left', 'right', 'up', 'down', 'home', 'end', 'tab', 'space']) alias(key, [key]);
  alias('shift', ['shift', 'shift_l', 'shift_r']);
  alias('ctrl', ['ctrl', 'control', 'ctrl_l', 'ctrl_r', 'control_l', 'control_r']);
  alias('alt', ['alt', 'alt_l', 'alt_r', 'alt_gr', 'altgr']);
  alias('meta', ['cmd', 'cmd_l', 'cmd_r', 'win', 'windows', 'super', 'meta']);
  alias('escape', ['esc', 'escape']);
  alias('caps_lock', ['caps_lock', 'capslock']);
  alias('print_screen', ['print_screen', 'printscreen', 'prtsc']);
  alias('page_up', ['page_up', 'pageup']);
  alias('page_down', ['page_down', 'pagedown']);
  alias('hangul_toggle', [
    'shift+space', 'shift + space', 'hangul', 'hangeul', 'hanguel',
    'hangulmode', 'hangul_toggle', '한/영', '한영', '한영키',
    'vk_hangul', 'vk_hanguel', 'xk_hangul', 'key_hangeul',
  ]);
  // Some logs retain pynput's numeric KeyCode representation. Only recognize
  // explicit wrappers, not bare numbers: Windows VK_HANGUL=21, X11 XK_Hangul=65329.
  for (const code of [21, 65329]) {
    aliases.set(`<${code}>`, 'hangul_toggle');
    aliases.set(`[<${code}>]`, 'hangul_toggle');
  }
  for (let number = 1; number <= 12; number += 1) alias(`f${number}`, [`f${number}`]);
  const spellings = Array.from(aliases.keys());

  class Decoder {
    constructor() { this.reset(); }

    reset() {
      this.pending = '';
      this.previousCR = false;
    }

    push(fragment) {
      if (typeof fragment !== 'string') throw new TypeError('Replay fragment must be a string.');
      const input = this.pending + fragment;
      this.pending = '';
      const tokens = [];
      let plain = '';
      const flush = () => {
        for (const value of graphemes(plain)) tokens.push({ type: 'text', value });
        plain = '';
      };
      for (let offset = 0; offset < input.length;) {
        const character = input[offset];
        if (character === '\n' && this.previousCR) {
          this.previousCR = false;
          offset += 1;
          continue;
        }
        this.previousCR = false;
        if (character === '\r' || character === '\n' || character === '\b' || character === '\u007f') {
          flush();
          tokens.push({ type: 'key', key: character === '\b' ? 'backspace' : character === '\u007f' ? 'delete' : 'enter' });
          this.previousCR = character === '\r';
          offset += 1;
          continue;
        }
        if (character === '[' || character === '<') {
          const closing = input.indexOf(character === '[' ? ']' : '>', offset + 1);
          if (closing !== -1) {
            const bracketed = input.slice(offset, closing + 1);
            const key = aliases.get(bracketed.toLowerCase());
            if (key) {
              flush();
              tokens.push({ type: 'key', key });
              offset = closing + 1;
            } else {
              // A literal opening delimiter may precede a recorded key.
              // Keep scanning so '[[BACKSPACE]' replays '[' and then deletes it.
              plain += character;
              offset += 1;
            }
            continue;
          }
          const remainder = input.slice(offset);
          const lower = remainder.toLowerCase();
          if (spellings.some((spelling) => spelling.startsWith(lower))) {
            flush();
            this.pending = remainder;
            break;
          }
          plain += character;
          offset += 1;
          continue;
        }
        plain += character;
        offset += 1;
      }
      flush();
      return tokens;
    }
  }

  const modifierNames = { ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', meta: 'Meta' };
  const keyNames = {
    backspace: 'BACKSPACE', delete: 'DELETE', enter: 'ENTER', tab: 'TAB', space: 'SPACE',
    left: '←', right: '→', up: '↑', down: '↓', home: 'HOME', end: 'END',
    escape: 'ESC', caps_lock: 'CAPS LOCK', print_screen: 'PRINT SCREEN',
    page_up: 'PAGE UP', page_down: 'PAGE DOWN',
  };
  const white = (value) => /^\s+$/u.test(value);

  // Standard Korean 2-set layout. Shift changes only these seven keys; the
  // remaining uppercase letters have the same Hangul mapping as lowercase.
  const hangulKeys = {
    r: 'ㄱ', R: 'ㄲ', s: 'ㄴ', e: 'ㄷ', E: 'ㄸ', f: 'ㄹ', a: 'ㅁ',
    q: 'ㅂ', Q: 'ㅃ', t: 'ㅅ', T: 'ㅆ', d: 'ㅇ', w: 'ㅈ', W: 'ㅉ',
    c: 'ㅊ', z: 'ㅋ', x: 'ㅌ', v: 'ㅍ', g: 'ㅎ',
    k: 'ㅏ', o: 'ㅐ', i: 'ㅑ', O: 'ㅒ', j: 'ㅓ', p: 'ㅔ', u: 'ㅕ',
    P: 'ㅖ', h: 'ㅗ', y: 'ㅛ', n: 'ㅜ', b: 'ㅠ', m: 'ㅡ', l: 'ㅣ',
  };
  const initials = Array.from('ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ');
  const vowels = Array.from('ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ');
  const finals = ['', ...Array.from('ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ')];
  const joinedVowels = {
    'ㅗㅏ': 'ㅘ', 'ㅗㅐ': 'ㅙ', 'ㅗㅣ': 'ㅚ', 'ㅜㅓ': 'ㅝ',
    'ㅜㅔ': 'ㅞ', 'ㅜㅣ': 'ㅟ', 'ㅡㅣ': 'ㅢ',
  };
  const joinedFinals = {
    'ㄱㅅ': 'ㄳ', 'ㄴㅈ': 'ㄵ', 'ㄴㅎ': 'ㄶ', 'ㄹㄱ': 'ㄺ',
    'ㄹㅁ': 'ㄻ', 'ㄹㅂ': 'ㄼ', 'ㄹㅅ': 'ㄽ', 'ㄹㅌ': 'ㄾ',
    'ㄹㅍ': 'ㄿ', 'ㄹㅎ': 'ㅀ', 'ㅂㅅ': 'ㅄ',
  };
  const splitFinals = Object.fromEntries(Object.entries(joinedFinals).map(([pair, joined]) => [joined, Array.from(pair)]));
  const isVowel = (jamo) => vowels.includes(jamo);

  function firstJamo(jamo) {
    return { initial: isVowel(jamo) ? '' : jamo, vowel: isVowel(jamo) ? jamo : '', final: '', keys: [jamo] };
  }

  function composeCharacter(composition) {
    if (!composition.initial) return composition.vowel;
    if (!composition.vowel) return composition.initial;
    // Unicode Hangul composition: SBase + (LIndex * 21 + VIndex) * 28 + TIndex.
    // https://www.unicode.org/versions/Unicode16.0.0/core-spec/chapter-3/
    return String.fromCodePoint(0xac00
      + (initials.indexOf(composition.initial) * 21 + vowels.indexOf(composition.vowel)) * 28
      + finals.indexOf(composition.final));
  }

  function extendComposition(composition, jamo) {
    const next = { ...composition, keys: [...composition.keys, jamo] };
    if (!composition.vowel && isVowel(jamo)) next.vowel = jamo;
    else if (composition.vowel && !composition.final && isVowel(jamo)) {
      const joined = joinedVowels[composition.vowel + jamo];
      if (!joined) return null;
      next.vowel = joined;
    } else if (composition.initial && composition.vowel && !isVowel(jamo)) {
      if (!composition.final && finals.includes(jamo)) next.final = jamo;
      else if (joinedFinals[composition.final + jamo]) next.final = joinedFinals[composition.final + jamo];
      else return null;
    } else return null;
    return next;
  }

  function compositionFromKeys(keys) {
    let result = firstJamo(keys[0]);
    for (const jamo of keys.slice(1)) result = extendComposition(result, jamo);
    return result;
  }

  class Editor {
    constructor(options = {}) {
      if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Editor options must be an object.');
      const initialMode = options.initialMode === undefined ? 'en' : options.initialMode;
      if (!['en', 'ko'].includes(initialMode)) throw new TypeError('initialMode must be en or ko.');
      this.initialMode = initialMode;
      this.reset();
    }

    reset() {
      this.characters = [];
      this.cursor = 0;
      this.anchor = null;
      this.modifiers = new Set();
      this.notice = '';
      this.preferredColumn = null;
      this.inputMode = this.initialMode;
      this.composition = null;
    }

    range() {
      const anchor = this.anchor === null ? this.cursor : this.anchor;
      return [Math.min(anchor, this.cursor), Math.max(anchor, this.cursor)];
    }

    view() {
      const [start, end] = this.range();
      return {
        text: this.characters.join(''),
        before: this.characters.slice(0, start).join(''),
        selected: this.characters.slice(start, end).join(''),
        after: this.characters.slice(end).join(''),
        caretAtStart: this.cursor < (this.anchor === null ? this.cursor : this.anchor),
        notice: this.notice,
        inputMode: this.inputMode,
        composing: this.composition !== null,
      };
    }

    replaceSelection(value) {
      const [start, end] = this.range();
      const before = this.characters.slice(0, start).join('');
      const after = this.characters.slice(end).join('');
      const offset = before.length + value.length;
      this.characters = graphemes(before + value + after);
      // Re-segment at the insertion boundary: a combining mark or a ZWJ emoji
      // can arrive in a later database snapshot than its leading character.
      let consumed = 0;
      this.cursor = 0;
      while (this.cursor < this.characters.length && consumed < offset) {
        consumed += this.characters[this.cursor].length;
        this.cursor += 1;
      }
      this.anchor = null;
      this.preferredColumn = null;
    }

    commitComposition() {
      this.composition = null;
    }

    beginComposition(jamo) {
      const composition = firstJamo(jamo);
      this.replaceSelection(composeCharacter(composition));
      this.composition = { ...composition, start: this.cursor - 1 };
    }

    updateComposition(composition) {
      this.characters.splice(composition.start, 1, composeCharacter(composition));
      this.cursor = composition.start + 1;
      this.anchor = null;
      this.preferredColumn = null;
      this.composition = composition;
    }

    composeInput(jamo) {
      const current = this.composition;
      if (!current) {
        this.beginComposition(jamo);
        return;
      }
      const next = extendComposition(current, jamo);
      if (next) {
        this.updateComposition(next);
        return;
      }
      if (current.final && isVowel(jamo)) {
        const [retained, moved] = splitFinals[current.final] || ['', current.final];
        // The preceding syllable is now committed. Only the carried consonant
        // and new vowel belong to the next preedit/backspace history.
        this.updateComposition({ ...current, final: retained });
        this.commitComposition();
        this.beginComposition(moved);
        this.updateComposition(extendComposition(this.composition, jamo));
      } else {
        this.commitComposition();
        this.beginComposition(jamo);
      }
    }

    undoComposition() {
      const { start, keys } = this.composition;
      const remaining = keys.slice(0, -1);
      if (remaining.length === 0) {
        this.characters.splice(start, 1);
        this.cursor = start;
        this.anchor = null;
        this.commitComposition();
      } else this.updateComposition({ ...compositionFromKeys(remaining), start });
    }

    toggleInputMode() {
      this.commitComposition();
      this.inputMode = this.inputMode === 'en' ? 'ko' : 'en';
      this.notice = `한/영 전환 · ${this.inputMode === 'ko' ? 'KO 한글' : 'EN 영문'}`;
    }

    move(position, extend = false) {
      if (extend) {
        if (this.anchor === null) this.anchor = this.cursor;
      } else this.anchor = null;
      this.cursor = Math.max(0, Math.min(this.characters.length, position));
      if (this.cursor === this.anchor) this.anchor = null;
    }

    lineStart(position = this.cursor) {
      while (position > 0 && this.characters[position - 1] !== '\n') position -= 1;
      return position;
    }

    lineEnd(position = this.cursor) {
      while (position < this.characters.length && this.characters[position] !== '\n') position += 1;
      return position;
    }

    previousWord() {
      let position = this.cursor;
      while (position > 0 && white(this.characters[position - 1])) position -= 1;
      while (position > 0 && !white(this.characters[position - 1])) position -= 1;
      return position;
    }

    nextWord() {
      let position = this.cursor;
      while (position < this.characters.length && !white(this.characters[position])) position += 1;
      while (position < this.characters.length && white(this.characters[position])) position += 1;
      return position;
    }

    chord(modifiers, key) {
      return [...['ctrl', 'shift', 'alt', 'meta'].filter((item) => modifiers.has(item)).map((item) => modifierNames[item]), key].join('+');
    }

    shortcut(value, modifiers) {
      const character = value.toLowerCase();
      const label = this.chord(modifiers, value.toUpperCase());
      const simpleControl = (modifiers.has('ctrl') || modifiers.has('meta')) && !modifiers.has('alt');
      if (simpleControl && character === 'a' && !modifiers.has('shift')) {
        this.anchor = 0;
        this.cursor = this.characters.length;
        this.notice = `${label} · 전체 선택`;
      } else if (simpleControl && character === 'c') {
        this.notice = `${label} · 복사 동작`;
      } else if (simpleControl && character === 'x') {
        if (this.range()[0] !== this.range()[1]) this.replaceSelection('');
        this.notice = `${label} · 선택 영역 잘라내기`;
      } else if (simpleControl && character === 'v') {
        this.notice = `${label} · 붙여넣기 내용 미기록`;
      } else this.notice = `${label} · 단축키 동작 미재현`;
    }

    apply(token) {
      if (!token || !['text', 'key'].includes(token.type)) throw new TypeError('Invalid replay token.');
      if (token.type === 'key' && Object.hasOwn(modifierNames, token.key)) {
        this.modifiers.add(token.key);
        this.notice = `${this.chord(this.modifiers, '').replace(/\+$/, '')} · 조합키`;
        return;
      }
      const modifiers = this.modifiers;
      this.modifiers = new Set();
      this.notice = '';
      const blockingModifier = modifiers.has('ctrl') || modifiers.has('alt') || modifiers.has('meta');
      const space = (token.type === 'key' && token.key === 'space') || (token.type === 'text' && token.value === ' ');
      if (!blockingModifier && ((token.type === 'key' && token.key === 'hangul_toggle') || (space && modifiers.has('shift')))) {
        this.toggleInputMode();
        return;
      }
      if (token.type === 'text') {
        if (typeof token.value !== 'string') throw new TypeError('Text token must contain a string.');
        if (blockingModifier) {
          this.commitComposition();
          this.shortcut(token.value, modifiers);
        } else if (this.inputMode === 'ko' && /^[A-Za-z]$/.test(token.value)) {
          const letter = modifiers.has('shift') ? token.value.toUpperCase() : token.value;
          this.composeInput(hangulKeys[letter] || hangulKeys[letter.toLowerCase()]);
          this.notice = 'KO · 한글 조합';
        } else {
          this.commitComposition();
          this.replaceSelection(token.value);
        }
        return;
      }
      const key = token.key;
      const label = this.chord(modifiers, keyNames[key] || String(key).toUpperCase());
      const extend = modifiers.has('shift');
      const control = modifiers.has('ctrl') || modifiers.has('meta');
      // Enter commits preceding lines to the visible history. Backspace may
      // edit only the final input line, even after navigation or selection.
      const backspaceBoundary = key === 'backspace' ? this.characters.lastIndexOf('\n') + 1 : 0;
      if (key === 'backspace' && this.composition && !blockingModifier) {
        if (this.composition.start >= backspaceBoundary) {
          this.undoComposition();
          this.notice = `${label} · 한글 조합 되돌리기`;
        } else this.notice = `${label} · 엔터 이전 기록 보존`;
        return;
      }
      this.commitComposition();
      if (modifiers.has('alt')) {
        this.notice = `${label} · 단축키 동작 미재현`;
        return;
      }
      const [start, end] = this.range();
      if (key === 'backspace') {
        const deletionStart = Math.max(backspaceBoundary,
          start !== end ? start : control ? this.previousWord() : this.cursor - 1);
        const deletionEnd = start !== end ? end : this.cursor;
        if (deletionStart < deletionEnd) {
          this.anchor = deletionStart;
          this.cursor = deletionEnd;
          this.replaceSelection('');
          this.notice = `${label} · 앞 글자 삭제`;
        } else this.notice = `${label} · ${backspaceBoundary > 0 ? '엔터 이전 기록 보존' : '삭제할 글자 없음'}`;
      } else if (key === 'delete') {
        if (start !== end) this.replaceSelection('');
        else if (this.cursor < this.characters.length) {
          this.anchor = control ? this.nextWord() : this.cursor + 1;
          this.replaceSelection('');
        }
        this.notice = `${label} · 뒤 글자 삭제`;
      } else if (key === 'enter' || key === 'tab' || key === 'space') {
        if (control) this.notice = `${label} · 단축키 동작 미재현`;
        else {
          this.replaceSelection(key === 'enter' ? '\n' : key === 'tab' ? '\t' : ' ');
          this.notice = `${label} · ${key === 'enter' ? '줄바꿈' : key === 'tab' ? '탭 입력' : '공백 입력'}`;
        }
      } else if (key === 'left' || key === 'right') {
        let target;
        if (!extend && start !== end) target = key === 'left' ? start : end;
        else if (control) target = key === 'left' ? this.previousWord() : this.nextWord();
        else target = this.cursor + (key === 'left' ? -1 : 1);
        this.move(target, extend);
        this.preferredColumn = null;
        this.notice = `${label} · 입력 위치 이동`;
      } else if (key === 'home' || key === 'end') {
        this.move(control ? (key === 'home' ? 0 : this.characters.length)
          : (key === 'home' ? this.lineStart() : this.lineEnd()), extend);
        this.preferredColumn = null;
        this.notice = `${label} · 입력 위치 이동`;
      } else if (key === 'up' || key === 'down') {
        const currentStart = this.lineStart();
        const currentEnd = this.lineEnd();
        if (this.preferredColumn === null) this.preferredColumn = this.cursor - currentStart;
        if (key === 'up' && currentStart > 0) {
          const previousStart = this.lineStart(currentStart - 1);
          this.move(Math.min(currentStart - 1, previousStart + this.preferredColumn), extend);
        } else if (key === 'down' && currentEnd < this.characters.length) {
          const nextStart = currentEnd + 1;
          this.move(Math.min(this.lineEnd(nextStart), nextStart + this.preferredColumn), extend);
        }
        this.notice = `${label} · 입력 위치 이동`;
      } else {
        this.preferredColumn = null;
        if (key === 'escape') this.anchor = null;
        this.notice = `${label} · 키 동작 표시`;
      }
    }
  }

  return { Decoder, Editor, graphemes };
});
