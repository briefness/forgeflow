import type { TargetType } from '../types.js';

export interface ProfileCommandContract {
  init: string;
  migrate: string;
  typecheck: string;
  test: string;
  e2e: string;
  build: string;
  deploy: string;
  healthcheck: string;
}

export interface ProfileMeta {
  id: string;
  name: string;
  targetType: TargetType;
  tagline: string;
  stack: string[];
  database: string;
  e2eTool: string;
  deployTarget: string;
  matchKeywords: string[];
  commands: ProfileCommandContract;
}

export interface ScaffoldContext {
  projectName: string;
  slug: string;
  requirement: string;
}

export interface StackProfile extends ProfileMeta {
  scaffold(workspacePath: string, ctx: ScaffoldContext): string[];
}
