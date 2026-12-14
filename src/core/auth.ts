import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { promisify } from 'node:util';
import type { ForgeFlowDB } from './db.js';

const scryptAsync = promisify(crypto.scrypt);

export type UserRole = 'admin' | 'developer' | 'viewer';

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: string;
}

export interface AuthenticatedActor {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  authMode: 'team' | 'local';
}

export interface ApiTokenSummary {
  id: string;
  name: string;
  tokenPrefix: string;
  lastUsedAt: string | null;
  createdAt: string;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export async function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function generateSessionToken(): string {
  return `ff_tok_${crypto.randomBytes(24).toString('hex')}`;
}

export function generatePersonalApiToken(): string {
  return `ff_pat_${crypto.randomBytes(24).toString('hex')}`;
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function parseCookie(req: IncomingMessage, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      const rawVal = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function extractRequestToken(req: IncomingMessage): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return parseCookie(req, 'ff_session');
}

export function canWriteProjects(role: UserRole): boolean {
  return role === 'admin' || role === 'developer';
}

export function canManageUsers(role: UserRole): boolean {
  return role === 'admin';
}

export class TeamAuthService {
  constructor(
    private readonly db: ForgeFlowDB,
    private readonly enforceTeamAuth: boolean
  ) {}

  isTeamAuthActive(): boolean {
    return this.enforceTeamAuth || this.db.countUsers() > 0;
  }

  registerUser(params: {
    username: string;
    displayName: string;
    password: string;
    role: UserRole;
  }): UserRecord {
    const username = params.username.trim().toLowerCase();
    const displayName = params.displayName.trim() || username;
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
      throw new Error('用户名须为 3–32 位小写字母、数字或 ._-');
    }
    if (params.password.length < 8) {
      throw new Error('密码长度至少 8 位');
    }
    const existing = this.db.getUserByUsername(username);
    if (existing) {
      throw new Error(`用户名 "${username}" 已存在`);
    }

    const user: UserRecord = {
      id: crypto.randomUUID(),
      username,
      displayName,
      role: params.role,
      createdAt: new Date().toISOString(),
    };
    this.db.insertUser(user, hashPassword(params.password));
    return user;
  }

  async registerUserAsync(params: {
    username: string;
    displayName: string;
    password: string;
    role: UserRole;
  }): Promise<UserRecord> {
    const username = params.username.trim().toLowerCase();
    const displayName = params.displayName.trim() || username;
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
      throw new Error('用户名须为 3–32 位小写字母、数字或 ._-');
    }
    if (params.password.length < 8) {
      throw new Error('密码长度至少 8 位');
    }
    const existing = this.db.getUserByUsername(username);
    if (existing) {
      throw new Error(`用户名 "${username}" 已存在`);
    }

    const passwordHash = await hashPasswordAsync(params.password);
    const user: UserRecord = {
      id: crypto.randomUUID(),
      username,
      displayName,
      role: params.role,
      createdAt: new Date().toISOString(),
    };
    this.db.insertUser(user, passwordHash);
    return user;
  }

  updateUser(
    targetUserId: string,
    patch: { role?: UserRole; password?: string }
  ): UserRecord {
    const target = this.db.getUserById(targetUserId);
    if (!target) {
      throw new Error('成员不存在');
    }

    if (patch.role !== undefined) {
      if (!['admin', 'developer', 'viewer'].includes(patch.role)) {
        throw new Error('角色必须是 admin、developer 或 viewer');
      }
      if (target.role === 'admin' && patch.role !== 'admin' && this.db.countAdmins() <= 1) {
        throw new Error('无法降级最后一位管理员，请先指定其他管理员');
      }
      this.db.updateUserRole(targetUserId, patch.role);
    }

    if (patch.password !== undefined && patch.password !== '') {
      if (patch.password.length < 8) {
        throw new Error('新密码长度至少 8 位');
      }
      this.db.updateUserPassword(targetUserId, hashPassword(patch.password));
      this.db.deleteSessionsByUserId(targetUserId);
    }

    return this.db.getUserById(targetUserId)!;
  }

  async updateUserAsync(
    targetUserId: string,
    patch: { role?: UserRole; password?: string }
  ): Promise<UserRecord> {
    const target = this.db.getUserById(targetUserId);
    if (!target) {
      throw new Error('成员不存在');
    }

    if (patch.role !== undefined) {
      if (!['admin', 'developer', 'viewer'].includes(patch.role)) {
        throw new Error('角色必须是 admin、developer 或 viewer');
      }
      if (target.role === 'admin' && patch.role !== 'admin' && this.db.countAdmins() <= 1) {
        throw new Error('无法降级最后一位管理员，请先指定其他管理员');
      }
      this.db.updateUserRole(targetUserId, patch.role);
    }

    if (patch.password !== undefined && patch.password !== '') {
      if (patch.password.length < 8) {
        throw new Error('新密码长度至少 8 位');
      }
      const passwordHash = await hashPasswordAsync(patch.password);
      this.db.updateUserPassword(targetUserId, passwordHash);
      this.db.deleteSessionsByUserId(targetUserId);
    }

    return this.db.getUserById(targetUserId)!;
  }

  deleteUser(targetUserId: string, actingUserId: string): boolean {
    if (targetUserId === actingUserId) {
      throw new Error('不能删除当前正在登录的管理员账号');
    }
    const target = this.db.getUserById(targetUserId);
    if (!target) return false;
    if (target.role === 'admin' && this.db.countAdmins() <= 1) {
      throw new Error('无法删除最后一位管理员账号');
    }
    return this.db.deleteUser(targetUserId);
  }

  createApiToken(userId: string, name: string): { token: string; summary: ApiTokenSummary } {
    const cleanName = name.trim();
    if (cleanName.length < 2 || cleanName.length > 48) {
      throw new Error('Token 名称须为 2–48 个字符');
    }
    const user = this.db.getUserById(userId);
    if (!user) {
      throw new Error('请先启用团队模式并使用真实账号登录后再生成 API Token');
    }
    const token = generatePersonalApiToken();
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const tokenPrefix = `${token.slice(0, 13)}…`;
    this.db.insertApiToken({
      id,
      userId,
      name: cleanName,
      tokenPrefix,
      tokenHash: hashToken(token),
      createdAt,
    });
    return {
      token,
      summary: { id, name: cleanName, tokenPrefix, lastUsedAt: null, createdAt },
    };
  }

  listApiTokens(userId: string): ApiTokenSummary[] {
    return this.db.listApiTokensByUser(userId);
  }

  revokeApiToken(tokenId: string, userId: string): boolean {
    return this.db.deleteApiToken(tokenId, userId);
  }

  login(username: string, password: string): { user: UserRecord; token: string } {
    const found = this.db.getUserAuthByUsername(username.trim().toLowerCase());
    if (!found || !verifyPassword(password, found.passwordHash)) {
      throw new Error('用户名或密码错误');
    }
    const token = generateSessionToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    this.db.pruneExpiredSessions();
    this.db.insertSession(crypto.randomUUID(), found.user.id, hashToken(token), expiresAt);
    return { user: found.user, token };
  }

  async loginAsync(username: string, password: string): Promise<{ user: UserRecord; token: string }> {
    const found = this.db.getUserAuthByUsername(username.trim().toLowerCase());
    if (!found || !(await verifyPasswordAsync(password, found.passwordHash))) {
      throw new Error('用户名或密码错误');
    }
    const token = generateSessionToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    this.db.pruneExpiredSessions();
    this.db.insertSession(crypto.randomUUID(), found.user.id, hashToken(token), expiresAt);
    return { user: found.user, token };
  }

  logout(token: string | null): void {
    if (!token) return;
    this.db.deleteSessionByTokenHash(hashToken(token));
  }

  authenticate(req: IncomingMessage): AuthenticatedActor | null {
    const token = extractRequestToken(req);
    if (token) {
      const hashed = hashToken(token);
      const user =
        this.db.getUserBySessionTokenHash(hashed) ?? this.db.getUserByApiTokenHash(hashed);
      if (user) {
        return { ...user, authMode: 'team' };
      }
    }

    if (!this.isTeamAuthActive()) {
      return {
        id: 'local-operator',
        username: 'local',
        displayName: '本地管理员',
        role: 'admin',
        authMode: 'local',
      };
    }

    return null;
  }
}
