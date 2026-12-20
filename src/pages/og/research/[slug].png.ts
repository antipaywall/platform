import type { APIRoute } from 'astro';
import { site } from '../../../config/site';
import { investigations, type InvestigationId } from '../../../data/investigations';
import { cardResponse } from '../../../lib/ogCard';

export const GET: APIRoute = async ({ params }) => {
  if (!params.slug || !Object.hasOwn(investigations, params.slug)) return new Response(null, { status: 404 });
  const { title, summary, bricks } = investigations[params.slug as InvestigationId];
  return cardResponse({ headline: title, sub: summary, bricks: bricks.map(label => ({ label })) }, site.origin);
};
