import type { APIRoute } from 'astro';
import { coverPath, investigations, type InvestigationId } from '../../../data/investigations';

// Preserve image URLs embedded by links to the first edition.
export const GET: APIRoute = ({ params, redirect }) =>
  params.slug && Object.hasOwn(investigations, params.slug)
    ? redirect(coverPath(params.slug as InvestigationId) + '.jpg', 301)
    : new Response(null, { status: 404 });
