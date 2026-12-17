import { commonmarkLanguage, markdown } from '@codemirror/lang-markdown';

export const planLanguage = [
  markdown({ base: commonmarkLanguage, completeHTMLTags: false, pasteURLAsLink: false }),
  commonmarkLanguage.data.of({ closeBrackets: { brackets: [] } }),
];
