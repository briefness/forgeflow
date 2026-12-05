import { webFullstackProfile } from './web-fullstack.js';
import { mobileExpoProfile } from './mobile-expo.js';
import { apiServiceProfile } from './api-service.js';
import type { ProfileMeta, StackProfile } from './types.js';

const PROFILES: StackProfile[] = [webFullstackProfile, mobileExpoProfile, apiServiceProfile];

export function listProfiles(): ProfileMeta[] {
  return PROFILES.map(({ scaffold: _scaffold, ...meta }) => meta);
}

export function getProfileById(id: string): StackProfile | undefined {
  return PROFILES.find((p) => p.id === id);
}

export function recommendProfile(requirement: string, requestedProfileId: string): {
  profile: StackProfile;
  reason: string;
} {
  if (requestedProfileId && requestedProfileId !== 'auto') {
    const explicit = getProfileById(requestedProfileId);
    if (explicit) {
      return {
        profile: explicit,
        reason: `用户显式指定技术栈 Profile：${explicit.name} (${explicit.id})`,
      };
    }
  }

  const lower = requirement.toLowerCase();
  let best = webFullstackProfile;
  let bestScore = -1;
  let matchedKeywords: string[] = [];

  for (const profile of PROFILES) {
    const hits = profile.matchKeywords.filter((kw) => lower.includes(kw.toLowerCase()));
    if (hits.length > bestScore) {
      best = profile;
      bestScore = hits.length;
      matchedKeywords = hits;
    }
  }

  const reason =
    matchedKeywords.length > 0
      ? `根据需求关键词 [${matchedKeywords.join(', ')}] 自动匹配 ${best.name} (${best.id})`
      : `需求未指定特定端形态，默认匹配通用全栈架构 ${best.name} (${best.id})`;

  return { profile: best, reason };
}
