#!/usr/bin/env node
// CLI utility to manage Senjuku Nihongo users and roles (MariaDB)
import crypto from 'node:crypto';
import { getDb, getAdminStudentsList } from '../server/db.js';
import { hashPassword } from '../server/http-utils.js';

const [, , cmd, arg1, arg2, arg3] = process.argv;

function printUsage() {
  console.log(`
Senjuku Nihongo User Management CLI (MariaDB)
Usage:
  node tools/manage-user.mjs list                                  - List all registered users
  node tools/manage-user.mjs set-admin <email/nickname>            - Promote user to Admin
  node tools/manage-user.mjs set-teacher <email/nickname>          - Set user role to Teacher (Sensei)
  node tools/manage-user.mjs set-student <email/nickname>          - Set user role to Student
  node tools/manage-user.mjs verify <email/nickname>               - Manually verify and activate user
  node tools/manage-user.mjs toggle <email/nickname>               - Toggle user active status
  node tools/manage-user.mjs set-password <email/nick> <password>  - Update password and verify user
  node tools/manage-user.mjs create-admin <email> <nick> <pass>    - Create active admin directly
  `);
}

if (!cmd) {
  printUsage();
  process.exit(0);
}

const db = await getDb();

async function findUser(identifier) {
  const clean = String(identifier || '').trim();
  return await db.queryOne(
    'SELECT id, email, nickname, role, is_verified, is_active FROM users WHERE LOWER(email) = LOWER(?) OR LOWER(nickname) = LOWER(?)',
    [clean, clean]
  );
}

try {
  switch (cmd) {
    case 'list': {
      const users = await getAdminStudentsList(db, { limit: 100 });
      console.table(users.map((u) => ({
        ID: u.id.slice(0, 8) + '...',
        Email: u.email,
        Nickname: u.nickname,
        Role: u.role,
        Verified: u.is_verified ? 'YES' : 'NO',
        Active: u.is_active ? 'YES' : 'NO',
        Level: u.level || 1,
        XP: u.xp || 0,
        Streak: u.streak_days || 0
      })));
      break;
    }

    case 'set-admin':
    case 'set-teacher':
    case 'set-student': {
      if (!arg1) { console.error('Please specify email or nickname'); process.exit(1); }
      const u = await findUser(arg1);
      if (!u) { console.error('User not found:', arg1); process.exit(1); }
      const role = cmd === 'set-admin' ? 'admin' : cmd === 'set-teacher' ? 'teacher' : 'student';
      await db.execute('UPDATE users SET role = ?, updated_at = NOW() WHERE id = ?', [role, u.id]);
      console.log(`Updated ${u.nickname} (${u.email}) role to ${role.toUpperCase()}.`);
      break;
    }

    case 'verify': {
      if (!arg1) { console.error('Please specify email or nickname'); process.exit(1); }
      const u = await findUser(arg1);
      if (!u) { console.error('User not found:', arg1); process.exit(1); }
      await db.execute('UPDATE users SET is_verified = 1, updated_at = NOW() WHERE id = ?', [u.id]);
      await db.execute('DELETE FROM verification_tokens WHERE user_id = ?', [u.id]);
      console.log(`User ${u.nickname} (${u.email}) is now VERIFIED.`);
      break;
    }

    case 'toggle': {
      if (!arg1) { console.error('Please specify email or nickname'); process.exit(1); }
      const u = await findUser(arg1);
      if (!u) { console.error('User not found:', arg1); process.exit(1); }
      const nextActive = u.is_active ? 0 : 1;
      await db.execute('UPDATE users SET is_active = ?, updated_at = NOW() WHERE id = ?', [nextActive, u.id]);
      if (nextActive === 0) {
        await db.execute('DELETE FROM sessions WHERE user_id = ?', [u.id]);
      }
      console.log(`User ${u.nickname} (${u.email}) is now ${nextActive ? 'ACTIVE' : 'DISABLED'}.`);
      break;
    }

    case 'set-password': {
      if (!arg1 || !arg2) { console.error('Usage: node tools/manage-user.mjs set-password <email/nickname> <newPassword>'); process.exit(1); }
      const u = await findUser(arg1);
      if (!u) { console.error('User not found:', arg1); process.exit(1); }
      await db.execute(
        'UPDATE users SET password_hash = ?, is_verified = 1, must_change_password = 0, updated_at = NOW() WHERE id = ?',
        [hashPassword(arg2), u.id]
      );
      console.log(`Password updated successfully for ${u.nickname} (${u.email})!`);
      break;
    }

    case 'create-admin': {
      if (!arg1 || !arg2 || !arg3) {
        console.error('Usage: node tools/manage-user.mjs create-admin <email> <nickname> <password>');
        process.exit(1);
      }
      const cleanEmail = arg1.trim().toLowerCase();
      const cleanNick = arg2.trim();
      if (await findUser(cleanEmail) || await findUser(cleanNick)) {
        console.error('User already exists with that email or nickname.');
        process.exit(1);
      }
      const id = crypto.randomUUID();
      await db.transaction(async (tx) => {
        await tx.execute(`
          INSERT INTO users (id, email, nickname, password_hash, role, membership_tier, is_verified, is_active)
          VALUES (?, ?, ?, ?, 'admin', 'pro', 1, 1)
        `, [id, cleanEmail, cleanNick, hashPassword(arg3)]);
        await tx.execute(`
          INSERT IGNORE INTO user_progress (user_id, xp, level, streak_days, badges_json, history_json, weekly_minutes)
          VALUES (?, 0, 1, 0, '[]', '{}', 0)
        `, [id]);
      });
      console.log(`Admin account created successfully for ${cleanNick} (${cleanEmail})!`);
      break;
    }

    default:
      printUsage();
  }
} finally {
  await db.close();
}
