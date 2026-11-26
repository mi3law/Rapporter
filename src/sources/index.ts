import { bluesky } from './bluesky';
import { github } from './github';
import { gravatar } from './gravatar';
import { companySite, personalSite } from './website';
import { wikidata } from './wikidata';
import type { Source } from './types';

/**
 * Lookups run in waves: later waves use handles that earlier ones found
 * (a personal site from GitHub, a Bluesky handle from Gravatar). Adding a
 * source means writing one module and listing it here.
 */
export const SOURCE_WAVES: Source[][] = [[gravatar, github, wikidata, companySite], [personalSite], [bluesky]];

export const ALL_SOURCES: Source[] = SOURCE_WAVES.flat();
