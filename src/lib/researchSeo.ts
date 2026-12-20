import { site } from '../config/site';
import { coverPath, investigations, storyIds, storyPath, type InvestigationId } from '../data/investigations';
import { breadcrumbs } from './seo';

export const deskTitle = 'Open-source AI and software licensing research';
export const deskSummary = 'Antipaywall investigates Claude’s training data, MITNC adoption and npm license checks. Read the reports and download the data behind each finding.';
const abs = (path: string) => new URL(path, site.origin).href;
const publisher = { '@type': 'Organization', '@id': abs('/#org'), name: site.name, url: abs('/') };
const collection = abs('/research');

export function researchIndex() {
  return {
    '@type': 'CollectionPage', '@id': collection, url: collection,
    name: deskTitle, description: deskSummary, publisher,
    isPartOf: { '@id': abs('/#site') },
    mainEntity: {
      '@type': 'ItemList',
      itemListElement: storyIds.map((id,i) => ({
        '@type': 'ListItem', position: i + 1, url: abs(storyPath(id)),
        name: investigations[id].title, image: abs(coverPath(id)+'.jpg'),
      })),
    },
  };
}

export function articleGraph(id: InvestigationId) {
  const { title, summary, section, date, citations } = investigations[id];
  const url = abs(storyPath(id));
  return [{
    '@type': 'NewsArticle', '@id': url + '#article', url, mainEntityOfPage: url,
    isPartOf: { '@id': collection }, headline: title, description: summary, inLanguage: 'en',
    articleSection: section, datePublished: date, author: publisher, publisher,
    isAccessibleForFree: true, image: [abs(coverPath(id) + '.jpg')], citation: citations.map(abs),
  }, breadcrumbs([['Research', '/research'], [title, storyPath(id)]])];
}
