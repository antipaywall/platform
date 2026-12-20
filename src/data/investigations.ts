export const investigations = {
  anthropic: {
    title: 'Anthropic trained Claude on open-source code',
    summary: 'All 11 reports we reviewed list open-source software. None discloses its share of the training data.',
    bricks: ['11 reports', '14 Claude models', '100 training logs'],
  },
  'license-changes': {
    title: 'A license checker mislabeled 26 npm releases',
    summary: 'Each license excludes Anthropic. The tool reported MIT* for all 26. The asterisk marks a guess.',
    bricks: ['26 npm releases', '4 repositories', '2 owners'],
  },
};
export type InvestigationId = keyof typeof investigations;
