// Automated verification suite for Multi-User Tenancy, RBAC (Admin / Teacher / Student), Privacy & Active-User Enforcement
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { getDb, syncUserProgress } from '../server/db.js';
import { handleApiRequest, hashPassword } from '../server/auth.js';

process.env.SKIP_SMTP = '1';

function createMockReq(method, urlStr, bodyObj = null, cookie = '', ip = '10.0.0.1') {
  const req = new EventEmitter();
  req.method = method;
  req.url = urlStr;
  req.headers = { host: 'localhost:3000', cookie, 'x-forwarded-for': ip };
  req.socket = { remoteAddress: ip };
  process.nextTick(() => {
    if (bodyObj !== null) req.emit('data', Buffer.from(JSON.stringify(bodyObj)));
    req.emit('end');
  });
  return req;
}

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    writeHead(status, headers) { this.statusCode = status; this.headers = headers || {}; },
    end(data) { this.body = data || ''; }
  };
}

async function apiCall(db, method, urlPath, bodyObj = null, cookie = '', ip = '10.0.0.1') {
  const req = createMockReq(method, urlPath, bodyObj, cookie, ip);
  const res = createMockRes();
  const parsedUrl = new URL(urlPath, 'http://localhost:3000');
  await handleApiRequest(req, res, parsedUrl, db);
  let json = null;
  try { json = JSON.parse(res.body); } catch {}
  return { status: res.statusCode, headers: res.headers, json };
}

async function seedUser(db, { id, email, nickname, password, role }) {
  await db.execute(`
    INSERT INTO users (id, email, nickname, password_hash, role, membership_tier, is_verified, is_active)
    VALUES (?, ?, ?, ?, ?, 'free', 1, 1)
  `, [id, email, nickname, hashPassword(password), role]);
  await db.execute(`
    INSERT INTO user_progress (user_id, xp, level, streak_days, badges_json, history_json, weekly_minutes)
    VALUES (?, 100, 2, 3, '[]', '{}', 20)
  `, [id]);
}

async function loginCookie(db, identifier, password, ip) {
  const r = await apiCall(db, 'POST', '/api/auth/login', { identifier, password }, '', ip);
  assert.equal(r.status, 200, `Login failed for ${identifier}: ${JSON.stringify(r.json)}`);
  return String(r.headers['Set-Cookie']).split(';')[0];
}

async function run() {
  const db = await getDb(':memory:');

  await seedUser(db, { id: 'adm1', email: 'admin@school.jp', nickname: 'SuperAdmin', password: 'Password123!', role: 'admin' });
  await seedUser(db, { id: 'tch1', email: 'teacher@school.jp', nickname: 'SenseiTanaka', password: 'Password123!', role: 'teacher' });
  await seedUser(db, { id: 'stu1', email: 'alice.secret@student.jp', nickname: 'Alice', password: 'Password123!', role: 'student' });
  await seedUser(db, { id: 'stu2', email: 'bob.secret@student.jp', nickname: 'Bob', password: 'Password123!', role: 'student' });

  await syncUserProgress(db, 'stu1', { xp: 250, cards: { v1: { stage: 3, correct: 4, wrong: 0 } } }, 'replace');
  await syncUserProgress(db, 'stu2', { xp: 120, cards: { v2: { stage: 1, correct: 1, wrong: 2 } } }, 'replace');

  const adminCookie = await loginCookie(db, 'admin@school.jp', 'Password123!', '10.0.0.10');
  const teacherCookie = await loginCookie(db, 'teacher@school.jp', 'Password123!', '10.0.0.11');
  const stu1Cookie = await loginCookie(db, 'alice.secret@student.jp', 'Password123!', '10.0.0.12');

  // 1. Student Isolation
  const s1Prog = await apiCall(db, 'GET', '/api/progress/me', null, stu1Cookie);
  assert.equal(s1Prog.status, 200);
  assert.ok(s1Prog.json.progress.cards.v1, 'Student 1 sees own card');
  assert.equal(s1Prog.json.progress.cards.v2, undefined, 'Student 1 never sees Student 2 cards');

  for (const path of ['/api/admin/overview', '/api/admin/students', '/api/admin/students/stu2/detail']) {
    const blocked = await apiCall(db, 'GET', path, null, stu1Cookie);
    assert.equal(blocked.status, 403, `Student must be 403 on ${path}`);
  }
  const stuAction = await apiCall(db, 'POST', '/api/admin/students/stu2/action', { action: 'change_role', role: 'admin' }, stu1Cookie);
  assert.equal(stuAction.status, 403, 'Student cannot call admin action');
  console.log('✅ Test 1 Passed: Student tenant isolation enforced.');

  // 2. Teacher RBAC & Student Privacy
  const tOverview = await apiCall(db, 'GET', '/api/admin/overview', null, teacherCookie);
  assert.equal(tOverview.status, 200);

  const tList = await apiCall(db, 'GET', '/api/admin/students', null, teacherCookie);
  assert.equal(tList.status, 200);
  const tIds = tList.json.students.map((s) => s.id).sort();
  assert.deepEqual(tIds, ['stu1', 'stu2'], 'Teacher sees ONLY students (never admin or teachers)');
  assert.ok(tList.json.students.every((s) => s.email === null), 'Teacher cannot see private student emails');

  const tEmailProbe = await apiCall(db, 'GET', '/api/admin/students?search=alice.secret', null, teacherCookie);
  assert.equal(tEmailProbe.json.students.length, 0, 'Teacher cannot probe private student emails via search');

  const tNickSearch = await apiCall(db, 'GET', '/api/admin/students?search=Alice', null, teacherCookie);
  assert.equal(tNickSearch.json.students.length, 1, 'Teacher can search students by nickname');

  const tStuDetail = await apiCall(db, 'GET', '/api/admin/students/stu1/detail', null, teacherCookie);
  assert.equal(tStuDetail.status, 200);
  assert.equal(tStuDetail.json.student.email, null, 'Teacher student detail hides private email');

  const tAdminDetail = await apiCall(db, 'GET', '/api/admin/students/adm1/detail', null, teacherCookie);
  assert.equal(tAdminDetail.status, 403, 'Teacher cannot inspect admin detail');

  const tRoleAttempt = await apiCall(db, 'POST', '/api/admin/students/stu1/action', { action: 'change_role', role: 'admin' }, teacherCookie);
  assert.equal(tRoleAttempt.status, 403, 'Teacher cannot change roles');

  const tDisableAttempt = await apiCall(db, 'POST', '/api/admin/students/stu1/action', { action: 'toggle_active' }, teacherCookie);
  assert.equal(tDisableAttempt.status, 403, 'Teacher cannot toggle active status');
  console.log('✅ Test 2 Passed: Teacher sees all students only, student emails private, privilege escalation blocked.');

  // 3. Admin Sees All & Cannot Self-Demote/Self-Disable
  const aList = await apiCall(db, 'GET', '/api/admin/students', null, adminCookie);
  assert.equal(aList.status, 200);
  assert.equal(aList.json.students.length, 4, 'Admin sees all 4 users (admin, teacher, 2 students)');
  assert.ok(aList.json.students.every((s) => typeof s.email === 'string' && s.email.includes('@')), 'Admin sees full emails');

  const selfDemote = await apiCall(db, 'POST', '/api/admin/students/adm1/action', { action: 'change_role', role: 'student' }, adminCookie);
  assert.equal(selfDemote.status, 400, 'Admin cannot self-demote');

  const selfDisable = await apiCall(db, 'POST', '/api/admin/students/adm1/action', { action: 'toggle_active' }, adminCookie);
  assert.equal(selfDisable.status, 400, 'Admin cannot self-disable');

  // 4. Deactivating a user immediately revokes session and blocks login
  const disableStu = await apiCall(db, 'POST', '/api/admin/students/stu1/action', { action: 'toggle_active' }, adminCookie);
  assert.equal(disableStu.status, 200);
  assert.equal(disableStu.json.isActive, 0);

  const revokedMe = await apiCall(db, 'GET', '/api/auth/me', null, stu1Cookie);
  assert.equal(revokedMe.json.authenticated, false, 'Deactivated user session immediately revoked');

  const blockedLogin = await apiCall(db, 'POST', '/api/auth/login', { identifier: 'alice.secret@student.jp', password: 'Password123!' }, '', '10.0.0.99');
  assert.equal(blockedLogin.status, 401, 'Deactivated user cannot log in');
  console.log('✅ Test 3 Passed: Admin sees all, self-protection enforced, deactivated users locked out immediately.');

  // 5. Leaderboard Privacy Preserved
  const lb = await apiCall(db, 'GET', '/api/leaderboard?period=all', null, adminCookie);
  assert.equal(lb.status, 200);
  for (const e of lb.json.entries) {
    assert.equal(e.email, undefined, 'Leaderboard never leaks email');
    assert.equal(e.cards, undefined, 'Leaderboard never leaks SRS cards');
    assert.equal(e.bio, undefined, 'Leaderboard never leaks bio');
  }
  console.log('✅ Test 4 Passed: Leaderboard privacy strictly preserved.');

  await db.close();
  console.log('\n🎉 ALL MULTI-USER TENANCY, RBAC & PRIVACY TESTS PASSED 100%!');
}

run().catch((err) => {
  console.error('❌ Tenancy/RBAC test failed:', err);
  process.exit(1);
});
