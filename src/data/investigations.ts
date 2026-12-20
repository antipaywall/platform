export const investigations = {
  anthropic: {
    title: 'Anthropic trained Claude on open-source code',
    summary: 'Anthropic plans to limit Claude’s help with AI pretraining. Its 11 reports list open-source software but omit its share of the training data.',
    section: 'AI training',
    date: '2026-12-20',
    cover: 'claude-training-data',
    alt: 'A torn image of server racks reveals the Claude symbol printed over lines of code.',
    citations: [
      'https://www.gpailedger.com/ledger/anthropic/trust-center-bundle/v/20261110T142204Z/',
      'https://www.anthropic.com/transparency/model-report',
      'https://www.anthropic.com/news/expanding-safeguards-ai-research',
      'https://alignment.anthropic.com/2026/modular-pretraining/',
    ],
  },
  'license-changes': {
    title: 'An MIT-only check passed 26 npm releases that exclude Anthropic',
    summary: 'The npm tool license-checker accepted 26 packages with the MIT + No Claude license. Adding --unknown made it reject all 26.',
    section: 'Software licensing',
    date: '2026-12-20',
    cover: 'npm-mitnc-license-checker',
    alt: 'A magnifying glass reveals MITNC under a torn page marked MIT with an asterisk.',
    citations: [
      'https://github.com/the-shop/mitnc/blob/c60939f0d38bcd3368c16680de33d2cf96adb87a/LICENSE',
      'https://github.com/davglass/license-checker/blob/de6e9a42513aa38a58efc6b202ee5281ed61f486/lib/index.js#L447',
      '/research/npm-license-checker-results.csv',
    ],
  },
};
export type InvestigationId = keyof typeof investigations;
export const storyIds = Object.keys(investigations) as InvestigationId[];
export const storyPath = (id: InvestigationId) => `/research/${id}`;
export const coverPath = (id: InvestigationId) => `/research/images/${investigations[id].cover}`;
export const publicationDate = (id: InvestigationId) =>
  new Date(investigations[id].date).toLocaleDateString('en-US', { timeZone: 'UTC', dateStyle: 'long' });
