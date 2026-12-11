import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestEnvironment, teardownTestEnvironment, apiRequest } from './testHelper.js';

describe('Swagger Documentation Endpoints', () => {
  before(async () => {
    await setupTestEnvironment();
  });

  after(async () => {
    await teardownTestEnvironment();
  });

  test('GET /api/docs.json - Returns valid OpenAPI 3.0 specification', async () => {
    const res = await apiRequest('/docs.json');
    assert.equal(res.status, 200);
    assert.equal(res.body.openapi, '3.0.3');
    assert.ok(res.body.paths['/auth/login']);
    assert.ok(res.body.paths['/admissions']);
    assert.match(res.body.paths['/admissions'].post.description, /reuses the existing parent/i);
    assert.equal(
      res.body.paths['/admissions'].post.responses['201'].content['application/json'].schema.$ref,
      '#/components/schemas/AdmissionResponse'
    );
    assert.ok(res.body.components.schemas.AdmissionResponse.properties.parent);
    assert.ok(res.body.paths['/auth/change-password']);
    assert.ok(res.body.paths['/students']);
    assert.ok(res.body.paths['/teachers']);
    assert.ok(res.body.paths['/parents']);
    assert.ok(res.body.paths['/classes']);
    assert.ok(res.body.paths['/organizations']);
    assert.ok(res.body.paths['/organizations/{id}/default-password'].get);
    assert.ok(res.body.paths['/organizations/{id}/default-password'].put.requestBody);
    assert.ok(res.body.paths['/notices']);
    const ledgerBase = '/organizations/{organizationId}/ledger';
    for (const suffix of ['', '/charges', '/payments', '/entries']) assert.ok(res.body.paths[ledgerBase + suffix].get);
    for (const suffix of ['/charges', '/payments', '/payments/{paymentId}/allocations', '/entries/{entryId}/reverse']) assert.ok(res.body.paths[ledgerBase + suffix].post.requestBody);
    assert.ok(res.body.components.schemas.LedgerChargeRequest);
  });

  test('GET /api/docs - Serves Swagger UI HTML page', async () => {
    const res = await apiRequest('/docs/');
    assert.equal(res.status, 200);
    assert.match(String(res.body), /swagger-ui/i);
  });
});
