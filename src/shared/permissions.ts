import { FEATURE_ORIGINS, type Feature } from './origins';
import type { Settings } from './settings';

/** Features switched on in these settings that need host access. */
export function enabledFeatures(s: Settings): Feature[] {
  const out: Feature[] = [];
  for (const [id, on] of Object.entries(s.sources)) if (on) out.push(id as Feature);
  if (s.linkedinCapture) out.push('linkedin');
  if (s.ai.enabled) out.push('ollama');
  return out;
}

export function originsFor(features: Feature[]): string[] {
  return Array.from(new Set(features.flatMap((f) => [...FEATURE_ORIGINS[f]])));
}

/** Ollama may run on another host or port; ask for exactly that origin. */
export function ollamaOrigin(baseUrl: string): string {
  try {
    const u = new URL(baseUrl);
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return 'http://localhost/*';
  }
}

function featureOrigins(feature: Feature, s: Settings): string[] {
  if (feature === 'ollama') return [ollamaOrigin(s.ai.baseUrl)];
  return [...FEATURE_ORIGINS[feature]];
}

export async function hasFeatureAccess(feature: Feature, s: Settings): Promise<boolean> {
  return chrome.permissions.contains({ origins: featureOrigins(feature, s) });
}

/** Must run inside a user gesture (a click in the settings page or side panel). */
export async function requestFeatureAccess(features: Feature[], s: Settings): Promise<boolean> {
  const origins = Array.from(new Set(features.flatMap((f) => featureOrigins(f, s))));
  if (!origins.length) return true;
  return chrome.permissions.request({ origins });
}

/**
 * Give back the access a feature had, keeping any origin another switched-on
 * feature still needs.
 */
export async function releaseFeatureAccess(feature: Feature, next: Settings): Promise<void> {
  const stillNeeded = new Set(enabledFeatures(next).flatMap((f) => featureOrigins(f, next)));
  const drop = featureOrigins(feature, next).filter((o) => !stillNeeded.has(o));
  if (!drop.length) return;
  try {
    await chrome.permissions.remove({ origins: drop });
  } catch (err) {
    console.warn('[rapporter] could not remove permission', drop, err);
  }
}

/** Switched-on features that Chrome hasn't granted access for yet. */
export async function missingAccess(s: Settings): Promise<Feature[]> {
  const out: Feature[] = [];
  for (const f of enabledFeatures(s)) {
    if (!(await hasFeatureAccess(f, s))) out.push(f);
  }
  return out;
}
