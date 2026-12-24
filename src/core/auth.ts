import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { promisify } from 'node:util';
import type { ForgeFlowDB } from './db.js';

const scryptAsync = promisify(crypto.scrypt);
const VALID_ROLES = new Set<UserRole>(['admin', 'developer', 'viewer']);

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

const parseScrypt = (stored: string): [string, Buffer] | null => {
  const [alg, salt, hex] = stored.split('$');
  return alg === 'scrypt' && salt && hex ? [salt, Buffer.from(hex, 'hex')] : null;
};

const safeEq = (a: Buffer, b: Buffer) => a.length === b.length && crypto.timingSafeEqual(a, b);

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parsed = parseScrypt(stored);
  return parsed ? safeEq(crypto.scryptSync(password, parsed[0], 64), parsed[1]) : false;
}

export async function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  const parsed = parseScrypt(stored);
  if (!parsed) return false;
  return safeEq((await scryptAsync(password, parsed[0], 64)) as Buffer, parsed[1]);
}

export const generateSessionToken = () => `ff_tok_${crypto.randomBytes(24).toString('hex')}`;
export const generatePersonalApiToken = () => `ff_pat_${crypto.randomBytes(24).toString('hex')}`;
export const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

export function parseCookie(req: IncomingMessage, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function extractRequestToken(req: IncomingMessage): string | null {
  const auth = req.headers.authorization;
  return auth?.startsWith('Bearer ') ? auth.slice(7).trim() : parseCookie(req, 'ff_session');
}

export const canWriteProjects = (role: UserRole) => role === 'admin' || role === 'developer';
export const canManageUsers = (role: UserRole) => role === 'admin';

export class TeamAuthService {
  constructor(
    private readonly db: ForgeFlowDB,
    private readonly enforceTeamAuth: boolean
  ) {}

  isTeamAuthActive(): boolean {
    return this.enforceTeamAuth || this.db.countUsers() > 0;
  }

  private prepareNewUser(params: {
    username: string;
    displayName: string;
    password: string;
    role: UserRole;
  }): UserRecord {
    const username = params.username.trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
      throw new Error('用户名须为 3–32 位小写字母、数字或 ._-');
    }
    if (params.password.length < 8) throw new Error('密码长度至少 8 位');
    if (this.db.getUserByUsername(username)) throw new Error(`用户名 "${username}" 已存在`);
    return {
      id: crypto.randomUUID(),
      username,
      displayName: params.displayName.trim() || username,
      role: params.role,
      createdAt: new Date().toISOString(),
    };
  }

  registerUser(params: { username: string; displayName: string; password: string; role: UserRole }): UserRecord {
    const user = this.prepareNewUser(params);
    this.db.insertUser(user, hashPassword(params.password));
    return user;
  }

  async registerUserAsync(params: {
    username: string;
    displayName: string;
    password: string;
    role: UserRole;
  }): Promise<UserRecord> {
    const user = this.prepareNewUser(params);
    this.db.insertUser(user, await hashPasswordAsync(params.password));
    return user;
  }

  private applyRoleUpdate(targetUserId: string, role?: UserRole): void {
    const target = this.db.getUserById(targetUserId);
    if (!target) throw new Error('成员不存在');
    if (role === undefined) return;
    if (!VALID_ROLES.has(role)) throw new Error('角色必须是 admin、developer 或 viewer');
    if (target.role === 'admin' && role !== 'admin' && this.db.countAdmins() <= 1) {
      throw new Error('无法降级最后一位管理员，请先指定其他管理员');
    }
    this.db.updateUserRole(targetUserId, role);
  }

  updateUser(targetUserId: string, patch: { role?: UserRole; password?: string }): UserRecord {
    this.applyRoleUpdate(targetUserId, patch.role);
    if (patch.password) {
      if (patch.password.length < 8) throw new Error('新密码长度至少 8 位');
      this.db.updateUserPassword(targetUserId, hashPassword(patch.password));
      this.db.deleteSessionsByUserId(targetUserId);
    }
    return this.db.getUserById(targetUserId)!;
  }

  async updateUserAsync(
    targetUserId: string,
    patch: { role?: UserRole; password?: string }
  ): Promise<UserRecord> {
    this.applyRoleUpdate(targetUserId, patch.role);
    if (patch.password) {
      if (patch.password.length < 8) throw new Error('新密码长度至少 8 位');
      this.db.updateUserPassword(targetUserId, await hashPasswordAsync(patch.password));
      this.db.deleteSessionsByUserId(targetUserId);
    }
    return this.db.getUserById(targetUserId)!;
  }

  deleteUser(targetUserId: string, actingUserId: string): boolean {
    if (targetUserId === actingUserId) throw new Error('不能删除当前正在登录的管理员账号');
    const target = this.db.getUserById(targetUserId);
    if (!target) return false;
    if (target.role === 'admin' && this.db.countAdmins() <= 1) {
      throw new Error('无法删除最后一位管理员账号');
    }
    return this.db.deleteUser(targetUserId);
  }

  createApiToken(userId: string, name: string): { token: string; summary: ApiTokenSummary } {
    const cleanName = name.trim();
    if (cleanName.length < 2 || cleanName.length > 48) throw new Error('Token 名称须为 2–48 个字符');
    if (!this.db.getUserById(userId)) {
      throw new Error('请先启用团队模式并使用真实账号登录后再生成 API Token');
    }
    const token = generatePersonalApiToken();
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const tokenPrefix = `${token.slice(0, 13)}…`;
    this.db.insertApiToken({ id, userId, name: cleanName, tokenPrefix, tokenHash: hashToken(token), createdAt });
    return { token, summary: { id, name: cleanName, tokenPrefix, lastUsedAt: null, createdAt } };
  }

  listApiTokens = (userId: string): ApiTokenSummary[] => this.db.listApiTokensByUser(userId);
  revokeApiToken = (tokenId: string, userId: string): boolean => this.db.deleteApiToken(tokenId, userId);

  private issueSession(user: UserRecord): { user: UserRecord; token: string } {
    const token = generateSessionToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    this.db.pruneExpiredSessions();
    this.db.insertSession(crypto.randomUUID(), user.id, hashToken(token), expiresAt);
    return { user, token };
  }

  login(username: string, password: string): { user: UserRecord; token: string } {
    const found = this.db.getUserAuthByUsername(username.trim().toLowerCase());
    if (!found || !verifyPassword(password, found.passwordHash)) throw new Error('用户名或密码错误');
    return this.issueSession(found.user);
  }

  async loginAsync(username: string, password: string): Promise<{ user: UserRecord; token: string }> {
    const found = this.db.getUserAuthByUsername(username.trim().toLowerCase());
    if (!found || !(await verifyPasswordAsync(password, found.passwordHash))) {
      throw new Error('用户名或密码错误');
    }
    return this.issueSession(found.user);
  }

  logout(token: string | null): void {
    if (token) this.db.deleteSessionByTokenHash(hashToken(token));
  }

  authenticate(req: IncomingMessage): AuthenticatedActor | null {
    const token = extractRequestToken(req);
    if (token) {
      const hashed = hashToken(token);
      const user = this.db.getUserBySessionTokenHash(hashed) ?? this.db.getUserByApiTokenHash(hashed);
      if (user) return { ...user, authMode: 'team' };
    }
    if (!this.isTeamAuthActive()) {
      return { id: 'local-operator', username: 'local', displayName: '本地管理员', role: 'admin', authMode: 'local' };
    }
    return null;
  }
}
