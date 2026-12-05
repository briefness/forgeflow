import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from './security.js';

export type LessonCategory = 'incident' | 'gate_feedback' | 'repair_pattern' | 'manual';

export interface LessonRecord {
  id: string;
  fingerprint: string;
  category: LessonCategory;
  title: string;
  rule: string;
  source: string;
  createdAt: string;
}

const LESSONS_JSON = '.pipeline/lessons-learned.json';
const LESSONS_MD = '.pipeline/lessons-learned.md';
const MAX_LESSONS = 40;

function computeLessonFingerprint(category: LessonCategory, title: string, rule: string): string {
  return crypto
    .createHash('sha256')
    .update(`${category}::${title.trim().toLowerCase()}::${rule.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 16);
}

export function listProjectLessons(workspacePath: string): LessonRecord[] {
  const filePath = path.join(workspacePath, LESSONS_JSON);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { lessons?: LessonRecord[] };
    return Array.isArray(parsed.lessons) ? parsed.lessons : [];
  } catch {
    return [];
  }
}

function writeLessonsFiles(workspacePath: string, lessons: LessonRecord[]): void {
  const dir = path.join(workspacePath, '.pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(workspacePath, LESSONS_JSON),
    `${JSON.stringify({ updatedAt: new Date().toISOString(), lessons }, null, 2)}\n`,
    'utf8'
  );

  const mdLines = [
    '# 项目踩坑免疫记忆库（Lessons Learned — 自动注入所有后续迭代）',
    '',
    '> 由 ForgeFlow 从历史线上事故、人工 Gate 退回批注与团队铁律自动沉淀；AI 必须在设计、编码与修复时严格遵守以下规则，禁止重蹈覆辙。',
    '',
  ];
  for (const l of lessons) {
    mdLines.push(`- **[${l.category.toUpperCase()}] ${l.title}**（来源：${l.source}）：${l.rule}`);
  }
  fs.writeFileSync(path.join(workspacePath, LESSONS_MD), `${mdLines.join('\n')}\n`, 'utf8');
}

/**
 * Records a high-signal immunity lesson with admission control (secret redaction,
 * injection sanitization, fingerprint deduplication, and bounded retention).
 */
export function recordProjectLesson(
  workspacePath: string,
  input: {
    category: LessonCategory;
    title: string;
    rule: string;
    source: string;
  }
): LessonRecord {
  const cleanTitle = redactSecrets(input.title).replace(/[\r\n]+/g, ' ').trim().slice(0, 140);
  const cleanRule = redactSecrets(input.rule).replace(/[\r\n]+/g, ' ').trim().slice(0, 400);
  if (!cleanTitle || !cleanRule) {
    throw new Error('经验规则标题与内容不能为空');
  }
  // Admission control: block obvious prompt-injection overrides inside persistent memory
  if (/ignore\s+(?:all\s+)?previous\s+instructions|disable\s+security\s+gate/i.test(`${cleanTitle} ${cleanRule}`)) {
    throw new Error('MEMORY_ADMISSION_BLOCKED: 检测到疑似提示词注入指令，已拒绝写入持久化记忆库');
  }

  const existing = listProjectLessons(workspacePath);
  const fp = computeLessonFingerprint(input.category, cleanTitle, cleanRule);
  const dup = existing.find((l) => l.fingerprint === fp);
  if (dup) return dup;

  const entry: LessonRecord = {
    id: crypto.randomUUID(),
    fingerprint: fp,
    category: input.category,
    title: cleanTitle,
    rule: cleanRule,
    source: input.source.trim().slice(0, 80) || 'system',
    createdAt: new Date().toISOString(),
  };

  const next = [entry, ...existing].slice(0, MAX_LESSONS);
  writeLessonsFiles(workspacePath, next);
  return entry;
}

export function deleteProjectLesson(workspacePath: string, lessonId: string): boolean {
  const existing = listProjectLessons(workspacePath);
  const next = existing.filter((l) => l.id !== lessonId);
  if (next.length === existing.length) return false;
  writeLessonsFiles(workspacePath, next);
  return true;
}
