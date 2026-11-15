import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  setupTestEnvironment,
  teardownTestEnvironment,
  seedTestSchoolData,
  apiRequest,
} from './testHelper.js';
import { getSentEmails } from '../src/services/emailService.js';

describe('Authentication & Password Management Tests', () => {
  let seedData;

  before(async () => {
    await setupTestEnvironment();
  });

  after(async () => {
    await teardownTestEnvironment();
  });

  beforeEach(async () => {
    seedData = await seedTestSchoolData();
  });

  test('POST /auth/login - Admin login succeeds and returns JWT and profile', async () => {
    const res = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: seedData.adminA.profile.email,
        password: seedData.defaultPassword,
      },
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.ok(res.body.token, 'Should return JWT token');
    assert.equal(res.body.user.email, seedData.adminA.profile.email);
    assert.equal(res.body.user.role, 'admin');
  });

  test('POST /auth/login - Teacher login succeeds', async () => {
    const res = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: seedData.teacherA.profile.email,
        password: seedData.defaultPassword,
      },
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.user.role, 'teacher');
  });

  test('Student PAN and teacher national ID persist through create, read, and PATCH', async () => {
    const student = await apiRequest('/students', {
      method: 'POST',
      token: seedData.adminA.token,
      body: {
        full_name: 'Identifier Student',
        email: 'identifier.student@schoolalpha.edu',
        admission_no: 'ADM-ID-001',
        pan_number: 'ABCDE1234F',
        parent_id: seedData.parentA1Doc._id.toString(),
      },
    });
    assert.equal(student.status, 201, JSON.stringify(student.body));
    assert.equal(student.body.student.pan_number, 'ABCDE1234F');

    const updatedStudent = await apiRequest(`/students/${student.body.student.id}`, {
      method: 'PATCH',
      token: seedData.adminA.token,
      body: { pan_number: 'PQRSX6789L' },
    });
    assert.equal(updatedStudent.status, 200, JSON.stringify(updatedStudent.body));

    const adminStudentRead = await apiRequest(`/students/${student.body.student.id}`, {
      token: seedData.adminA.token,
    });
    assert.equal(adminStudentRead.body.pan_number, 'PQRSX6789L');

    const parentStudentRead = await apiRequest(`/students/${student.body.student.id}`, {
      token: seedData.parentA1.token,
    });
    assert.equal(parentStudentRead.status, 200);
    assert.equal(parentStudentRead.body.pan_number, undefined);

    const teacher = await apiRequest('/teachers', {
      method: 'POST',
      token: seedData.adminA.token,
      body: {
        full_name: 'Identifier Teacher',
        email: 'identifier.teacher@schoolalpha.edu',
        employee_id: 'EMP-ID-001',
        national_id: '000123456789',
        password: 'TeacherIdentifier@123',
      },
    });
    assert.equal(teacher.status, 201, JSON.stringify(teacher.body));
    assert.equal(teacher.body.national_id, '000123456789');

    const updatedTeacher = await apiRequest(`/teachers/${teacher.body.id}`, {
      method: 'PATCH',
      token: seedData.adminA.token,
      body: { national_id: '000987654321' },
    });
    assert.equal(updatedTeacher.status, 200, JSON.stringify(updatedTeacher.body));

    const adminTeacherRead = await apiRequest(`/teachers/${teacher.body.id}`, {
      token: seedData.adminA.token,
    });
    assert.equal(adminTeacherRead.body.national_id, '000987654321');

    const teacherRead = await apiRequest('/teachers', {
      token: seedData.teacherA.token,
    });
    const restrictedTeacher = teacherRead.body.find((row) => row.id === teacher.body.id);
    assert.equal(restrictedTeacher.national_id, undefined);
  });

  test('PUT /teachers/:id - Updating teacher email keeps login credentials valid', async () => {
    const created = await apiRequest('/teachers', {
      method: 'POST',
      token: seedData.adminA.token,
      body: {
        full_name: 'Updated Teacher',
        email: 'updated.teacher@schoolalpha.edu',
        employee_id: 'EMP-UPDATE-001',
        password: 'TeacherLogin@123',
        organization_id: seedData.schoolA._id.toString(),
      },
    });

    assert.equal(created.status, 201, `Teacher creation should succeed: ${JSON.stringify(created.body)}`);

    const updated = await apiRequest(`/teachers/${created.body.id}`, {
      method: 'PUT',
      token: seedData.adminA.token,
      body: {
        full_name: 'Updated Teacher',
        email: 'updated.teacher.new@schoolalpha.edu',
        employee_id: 'EMP-UPDATE-001',
        organization_id: seedData.schoolA._id.toString(),
      },
    });

    assert.equal(updated.status, 200, `Teacher update should succeed: ${JSON.stringify(updated.body)}`);

    const login = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: 'updated.teacher.new@schoolalpha.edu',
        password: 'TeacherLogin@123',
      },
    });

    assert.equal(login.status, 200);
    assert.equal(login.body.user.role, 'teacher');
  });

  test('PUT /parents/:id and PUT /students/:id - Updating login email keeps auth valid', async () => {
    const updatedParent = await apiRequest(`/parents/${seedData.parentA1Doc._id}`, {
      method: 'PUT',
      token: seedData.adminA.token,
      body: {
        full_name: 'Parent One',
        email: 'parent.one.updated@schoolalpha.edu',
        organization_id: seedData.schoolA._id.toString(),
      },
    });

    assert.equal(updatedParent.status, 200, `Parent update should succeed: ${JSON.stringify(updatedParent.body)}`);

    const parentLogin = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: 'parent.one.updated@schoolalpha.edu',
        password: seedData.defaultPassword,
      },
    });

    assert.equal(parentLogin.status, 200);
    assert.equal(parentLogin.body.user.role, 'parent');

    const updatedStudent = await apiRequest(`/students/${seedData.studentA1Doc._id}`, {
      method: 'PUT',
      token: seedData.adminA.token,
      body: {
        full_name: 'Student One',
        email: 'student.one.updated@schoolalpha.edu',
        organization_id: seedData.schoolA._id.toString(),
      },
    });

    assert.equal(updatedStudent.status, 200, `Student update should succeed: ${JSON.stringify(updatedStudent.body)}`);

    const studentLogin = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: 'student.one.updated@schoolalpha.edu',
        password: seedData.defaultPassword,
      },
    });

    assert.equal(studentLogin.status, 200);
    assert.equal(studentLogin.body.user.role, 'student');
  });

  test('POST /auth/login - Student login succeeds', async () => {
    const res = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: seedData.studentA1.profile.email,
        password: seedData.defaultPassword,
      },
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.user.role, 'student');
  });

  test('POST /auth/login - Parent login succeeds', async () => {
    const res = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: seedData.parentA1.profile.email,
        password: seedData.defaultPassword,
      },
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.user.role, 'parent');
  });

  test('POST /auth/login - Invalid credentials returns 401', async () => {
    const res = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: seedData.adminA.profile.email,
        password: 'wrong-password-999',
      },
    });

    assert.equal(res.status, 401);
    assert.equal(res.body.success, false);
    assert.ok(res.body.error);
  });

  test('GET /auth/me - Rejects request with invalid or expired token', async () => {
    const res = await apiRequest('/auth/me', {
      token: 'invalid.jwt.token.string',
    });

    assert.equal(res.status, 401);
  });

  test('POST /auth/change-password - Validates current password and updates password', async () => {
    const token = seedData.studentA1.token;

    // 1. Wrong current password fails
    const badAttempt = await apiRequest('/auth/change-password', {
      method: 'POST',
      token,
      body: {
        currentPassword: 'wrong-current-pass',
        newPassword: 'BrandNewSecurePass@2026',
      },
    });
    assert.equal(badAttempt.status, 400);
    assert.match(badAttempt.body.error, /Current password is incorrect/i);

    // 2. Short new password fails
    const shortAttempt = await apiRequest('/auth/change-password', {
      method: 'POST',
      token,
      body: {
        currentPassword: seedData.defaultPassword,
        newPassword: '123',
      },
    });
    assert.equal(shortAttempt.status, 400);

    // 3. Successful password change
    const goodAttempt = await apiRequest('/auth/change-password', {
      method: 'POST',
      token,
      body: {
        currentPassword: seedData.defaultPassword,
        newPassword: 'BrandNewSecurePass@2026',
      },
    });
    assert.equal(goodAttempt.status, 200);
    assert.equal(goodAttempt.body.success, true);

    // 4. Verify login with old password now fails
    const oldLogin = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: seedData.studentA1.profile.email,
        password: seedData.defaultPassword,
      },
    });
    assert.equal(oldLogin.status, 401);

    // 5. Verify login with new password succeeds
    const newLogin = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: seedData.studentA1.profile.email,
        password: 'BrandNewSecurePass@2026',
      },
    });
    assert.equal(newLogin.status, 200);
    assert.ok(newLogin.body.token);
  });

  test('POST /auth/forgot-password & /auth/reset-password flow', async () => {
    // 1. Request reset
    const forgotRes = await apiRequest('/auth/forgot-password', {
      method: 'POST',
      body: { email: seedData.teacherA.profile.email },
    });

    assert.equal(forgotRes.status, 200);
    assert.ok(forgotRes.body.ok);

    // Check sent emails log
    const emails = getSentEmails();
    const resetEmail = emails.find((e) => e.to === seedData.teacherA.profile.email);
    assert.ok(resetEmail, 'Password reset email should be sent to the email in the request');
    assert.match(resetEmail.subject, /reset/i);

    // In non-prod, resetToken is returned in payload or can be extracted from resetEmail
    const token = forgotRes.body.resetToken;
    assert.ok(token, 'Reset token should be present in non-production environment');

    // 2. Reset password with token
    const resetRes = await apiRequest('/auth/reset-password', {
      method: 'POST',
      body: {
        token,
        password: 'ResetTeacherPass@2026',
      },
    });

    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.body.success, true);

    // 3. Verify login with new password
    const loginRes = await apiRequest('/auth/login', {
      method: 'POST',
      body: {
        email: seedData.teacherA.profile.email,
        password: 'ResetTeacherPass@2026',
      },
    });

    assert.equal(loginRes.status, 200);
    assert.ok(loginRes.body.token);
  });
});
