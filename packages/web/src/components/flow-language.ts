import { StreamLanguage } from '@codemirror/language';

const keywords = /^(?:flow|entry|workflow|yield|let|task|call|sequence|parallel|branch|if|else|for|in|limit|while|try|catch|retry|backoff|timeout)\b/;

export const flowLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match('//')) { stream.skipToEnd(); return 'comment'; }
    if (stream.match(/^"(?:[^"\\]|\\.)*(?:"|$)/)) return 'string';
    if (stream.match(keywords)) return 'keyword';
    if (stream.match(/^(?:true|false|null)\b/)) return 'atom';
    if (stream.match(/^(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/)) return 'number';
    if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*/)) return 'variableName';
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: '//' }, closeBrackets: { brackets: ['(', '[', '{', '"'] } },
});
