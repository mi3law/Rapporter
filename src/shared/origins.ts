/**
 * Host access each optional feature needs. Rapporter only asks Chrome for these
 * when you switch the matching setting on, and gives them back when you switch
 * it off (see src/shared/permissions.ts).
 */
export const FEATURE_ORIGINS = {
  gravatar: ['https://api.gravatar.com/*'],
  github: ['https://api.github.com/*'],
  bluesky: ['https://public.api.bsky.app/*'],
  wikidata: ['https://www.wikidata.org/*'],
  // Company and personal homepages can live anywhere.
  website: ['https://*/*', 'http://*/*'],
  // X's official embed is an iframe of X's own page: it needs no host access,
  // and your X login reaches it the way it reaches any embed.
  x: [],
  linkedin: ['https://www.linkedin.com/*', 'https://media.licdn.com/*'],
  ollama: ['http://localhost/*', 'http://127.0.0.1/*'],
} as const;

export type Feature = keyof typeof FEATURE_ORIGINS;

export const OPTIONAL_ORIGINS: string[] = Array.from(
  new Set(Object.values(FEATURE_ORIGINS).flat()),
);
