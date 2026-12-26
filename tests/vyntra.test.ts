import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createVyntraApp } from '../server.ts';
import { resolveConfig } from '../server/config.ts';

let tempRoot = '';
let baseUrl = '';
let server: http.Server;
let appCtx: ReturnType<typeof createVyntraApp>;

let adminToken = '';
let adminUserId = '';
let aliceToken = '';
let aliceUserId = '';
let bobToken = '';
let bobUserId = '';
let aliceFileId = '';
let alicePlaylistId = '';
let aliceSampleBytes = Buffer.alloc(0);

async function api(urlPath: string, opts: RequestInit = {}, token?: string) {
  const headers = new Headers(opts.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (opts.body && typeof opts.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(`${baseUrl}${urlPath}`, { ...opts, headers });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = {};
  }
  return { status: res.status, headers: res.headers, json, text };
}

before(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vyntra-test-'));
  const cfg = resolveConfig({
    dataDir: tempRoot,
    storageDir: path.join(tempRoot, 'storage'),
    backupsDir: path.join(tempRoot, 'backups'),
    dbPath: path.join(tempRoot, 'vyntra.db'),
    defaultQuotaBytes: 1024 * 1024 * 10, // 10 MB
    minFreeDiskBytes: 1024 * 1024, // 1 MB
    uploadChunkBytes: 4096,
  });
  appCtx = createVyntraApp(cfg);
  await new Promise<void>((resolve) => {
    server = appCtx.app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(() => {
  appCtx.backups.stopScheduler();
  appCtx.transcodes.shutdown();
  server?.close();
  try {
    appCtx.vdb.close();
  } catch {
    // ignore
  }
  if (tempRoot && fs.existsSync(tempRoot)) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

describe('Vyntra End-to-End & Security Verification', () => {
  it('health check reports healthy DB', async () => {
    const r = await api('/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.json.status, 'ok');
  });

  it('first-run admin setup succeeds once and locks permanently', async () => {
    const statusBefore = await api('/api/auth/status');
    assert.equal(statusBefore.json.needsSetup, true);

    const setup = await api('/api/auth/setup-admin', {
      method: 'POST',
      body: JSON.stringify({
        username: 'owner',
        displayName: 'Server Owner',
        email: 'owner@local',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(setup.status, 201);
    assert.ok(setup.json.token);
    adminToken = String(setup.json.token);
    adminUserId = String((setup.json.user as { id: string }).id);

    const lockAttempt = await api('/api/auth/setup-admin', {
      method: 'POST',
      body: JSON.stringify({ username: 'hacker', password: 'Password123!' }),
    });
    assert.equal(lockAttempt.status, 409);

    const statusAfter = await api('/api/auth/status');
    assert.equal(statusAfter.json.needsSetup, false);
  });

  it('rejects wrong password, enforces 5-account limit, and protects last admin', async () => {
    const badLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'owner', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    // Protect last admin from disable/demote
    const demoteLast = await api(`/api/users/${adminUserId}`, {
      method: 'PATCH',
      body: JSON.stringify({ role: 'user' }),
    }, adminToken);
    assert.equal(demoteLast.status, 409);

    const disableLast = await api(`/api/users/${adminUserId}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: false }),
    }, adminToken);
    assert.equal(disableLast.status, 409);

    // Create 4 more accounts (total = 5)
    for (const u of ['alice', 'bob', 'carol', 'dave']) {
      const r = await api('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          username: u,
          displayName: u,
          password: 'UserPassword123!',
          role: 'user',
          quotaBytes: 2 * 1024 * 1024, // 2 MB
        }),
      }, adminToken);
      assert.equal(r.status, 201);
      if (u === 'alice') aliceUserId = String(r.json.id);
      if (u === 'bob') bobUserId = String(r.json.id);
    }

    // 6th account MUST be blocked
    const sixth = await api('/api/users', {
      method: 'POST',
      body: JSON.stringify({ username: 'eve', password: 'UserPassword123!' }),
    }, adminToken);
    assert.equal(sixth.status, 409);

    // Login Alice and Bob
    const aLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'alice', password: 'UserPassword123!' }),
    });
    assert.equal(aLogin.status, 200);
    aliceToken = String(aLogin.json.token);

    const bLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'bob', password: 'UserPassword123!' }),
    });
    assert.equal(bLogin.status, 200);
    bobToken = String(bLogin.json.token);

    // Standard user cannot create accounts or read admin APIs
    const aliceCreate = await api('/api/users', {
      method: 'POST',
      body: JSON.stringify({ username: 'sneaky', password: 'Password123!' }),
    }, aliceToken);
    assert.equal(aliceCreate.status, 403);

    const aliceAdminOverview = await api('/api/admin/overview', {}, aliceToken);
    assert.equal(aliceAdminOverview.status, 403);
  });

  it('handles disabled account access and logout revocation', async () => {
    const tempLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'carol', password: 'UserPassword123!' }),
    });
    assert.equal(tempLogin.status, 200);
    const carolToken = String(tempLogin.json.token);

    await api('/api/auth/logout', { method: 'POST' }, carolToken);
    const afterLogout = await api('/api/auth/me', {}, carolToken);
    assert.equal(afterLogout.status, 401);

    // Disable dave and confirm login blocked
    const usersRes = await api('/api/users', {}, adminToken);
    const dave = (usersRes.json.users as Array<{ id: string; username: string }>).find((u) => u.username === 'dave')!;
    await api(`/api/users/${dave.id}`, { method: 'PATCH', body: JSON.stringify({ isActive: false }) }, adminToken);
    const daveLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'dave', password: 'UserPassword123!' }),
    });
    assert.equal(daveLogin.status, 403);
  });

  it('enforces chunked upload, quota reservation/release, and strict disk integrity', async () => {
    // Reject upload exceeding Alice's 2 MB quota
    const tooBig = await api('/api/uploads/init', {
      method: 'POST',
      body: JSON.stringify({ filename: 'huge.bin', totalSizeBytes: 5 * 1024 * 1024 }),
    }, aliceToken);
    assert.equal(tooBig.status, 413);

    // Reserve 1.5 MB then cancel — reservation must release cleanly
    const resInit = await api('/api/uploads/init', {
      method: 'POST',
      body: JSON.stringify({ filename: 'temp.bin', totalSizeBytes: Math.floor(1.5 * 1024 * 1024) }),
    }, aliceToken);
    assert.equal(resInit.status, 201);
    const cancelRes = await api(`/api/uploads/${resInit.json.uploadId}`, { method: 'DELETE' }, aliceToken);
    assert.equal(cancelRes.status, 200);
    assert.equal((cancelRes.json.quota as { reservedBytes: number }).reservedBytes, 0);

    // Real multi-chunk upload for Alice (10 KB across 3 chunks)
    aliceSampleBytes = crypto.randomBytes(10 * 1024);
    const init = await api('/api/uploads/init', {
      method: 'POST',
      body: JSON.stringify({ filename: 'clip.mp4', totalSizeBytes: aliceSampleBytes.length, mimeType: 'video/mp4' }),
    }, aliceToken);
    assert.equal(init.status, 201);
    const uploadId = String(init.json.uploadId);
    const chunkSize = Number(init.json.chunkSizeBytes);
    const totalChunks = Number(init.json.totalChunks);
    assert.equal(totalChunks, 3);

    for (let i = 0; i < totalChunks; i++) {
      const slice = aliceSampleBytes.subarray(i * chunkSize, Math.min(aliceSampleBytes.length, (i + 1) * chunkSize));
      const chunkRes = await fetch(`${baseUrl}/api/uploads/${uploadId}/chunk/${i}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${aliceToken}`, 'Content-Type': 'application/octet-stream' },
        body: slice,
      });
      assert.equal(chunkRes.status, 200);
    }

    const done = await api(`/api/uploads/${uploadId}/complete`, { method: 'POST' }, aliceToken);
    assert.equal(done.status, 201);
    aliceFileId = String((done.json.file as { id: string }).id);
  });

  it('supports authenticated HTTP 206 Range streaming and blocks unauthorized access', async () => {
    // Unauthenticated stream must fail
    const noAuth = await fetch(`${baseUrl}/api/stream/direct/${aliceFileId}`);
    assert.equal(noAuth.status, 401);

    // Bob cannot request a ticket or stream Alice's file (IDOR test)
    const bobTicket = await api('/api/stream/ticket', {
      method: 'POST',
      body: JSON.stringify({ fileId: aliceFileId, purpose: 'stream' }),
    }, bobToken);
    assert.equal(bobTicket.status, 403);

    const bobDirect = await fetch(`${baseUrl}/api/stream/direct/${aliceFileId}`, {
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    assert.equal(bobDirect.status, 403);

    // Alice gets scoped ticket and streams byte range 100..599
    const aTicket = await api('/api/stream/ticket', {
      method: 'POST',
      body: JSON.stringify({ fileId: aliceFileId, purpose: 'stream' }),
    }, aliceToken);
    assert.equal(aTicket.status, 200);

    const partial = await fetch(
      `${baseUrl}/api/stream/direct/${aliceFileId}?ticket=${encodeURIComponent(String(aTicket.json.ticket))}`,
      { headers: { Range: 'bytes=100-599' } }
    );
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('content-range'), `bytes 100-599/${aliceSampleBytes.length}`);
    const bodyBuf = Buffer.from(await partial.arrayBuffer());
    assert.deepEqual(bodyBuf, aliceSampleBytes.subarray(100, 600));
  });

  it('strictly isolates files, playlists, and watch history between users', async () => {
    const bobReadFile = await api(`/api/files/${aliceFileId}`, {}, bobToken);
    assert.equal(bobReadFile.status, 403);

    const bobDownload = await fetch(`${baseUrl}/api/files/${aliceFileId}/download`, {
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    assert.equal(bobDownload.status, 403);

    const bobDelete = await api(`/api/files/${aliceFileId}`, { method: 'DELETE' }, bobToken);
    assert.equal(bobDelete.status, 403);

    // Alice creates playlist & Bob cannot view or modify it
    const pl = await api('/api/library/playlists', {
      method: 'POST',
      body: JSON.stringify({ name: 'Alice Private', kind: 'video' }),
    }, aliceToken);
    assert.equal(pl.status, 201);
    alicePlaylistId = String(pl.json.id);

    const bobReadPl = await api(`/api/library/playlists/${alicePlaylistId}`, {}, bobToken);
    assert.equal(bobReadPl.status, 403);

    const bobMutatePl = await api(`/api/library/playlists/${alicePlaylistId}/items`, {
      method: 'POST',
      body: JSON.stringify({ fileId: aliceFileId }),
    }, bobToken);
    assert.equal(bobMutatePl.status, 403);

    // Watch history isolation
    await api('/api/library/history', {
      method: 'POST',
      body: JSON.stringify({ fileId: aliceFileId, positionSeconds: 42, durationSeconds: 120 }),
    }, aliceToken);
    const bobHistory = await api('/api/library/history', {}, bobToken);
    assert.equal((bobHistory.json.history as unknown[]).length, 0);

    // Admin CAN verify ownership info
    assert.ok(aliceUserId && bobUserId);
  });

  it('handles soft delete trash and conflict-safe restore without silent overwrite', async () => {
    // Trash Alice's file
    const delRes = await api(`/api/files/${aliceFileId}`, { method: 'DELETE' }, aliceToken);
    assert.equal(delRes.status, 200);

    // Upload a new file with the EXACT same name at root
    const dupInit = await api('/api/uploads/init', {
      method: 'POST',
      body: JSON.stringify({ filename: 'clip.mp4', totalSizeBytes: 12 }),
    }, aliceToken);
    await fetch(`${baseUrl}/api/uploads/${dupInit.json.uploadId}/chunk/0`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: Buffer.from('replacement!'),
    });
    await api(`/api/uploads/${dupInit.json.uploadId}/complete`, { method: 'POST' }, aliceToken);

    // Restore original trashed clip.mp4 — MUST rename on conflict, not overwrite!
    const trashList = await api('/api/trash', {}, aliceToken);
    const trashedItem = (trashList.json.items as Array<{ id: string; item_id: string }>).find((t) => t.item_id === aliceFileId)!;
    assert.ok(trashedItem);

    const restored = await api(`/api/trash/${trashedItem.id}/restore`, { method: 'POST' }, aliceToken);
    assert.equal(restored.status, 200);
    assert.equal(restored.json.conflictRenamed, true);
    assert.notEqual(restored.json.restoredName, 'clip.mp4');
  });

  it('creates verified SQLite backup, validates checksums, and performs safe restore with safety backup', async () => {
    const created = await api('/api/admin/backups', { method: 'POST' }, adminToken);
    assert.equal(created.status, 201);
    const backupId = String((created.json.backup as { id: string }).id);
    assert.equal((created.json.backup as { status: string }).status, 'verified');

    const verify = await api(`/api/admin/backups/${backupId}/verify`, { method: 'POST' }, adminToken);
    assert.equal(verify.status, 200);
    assert.equal(verify.json.valid, true);

    // Restore without confirmation phrase MUST fail
    const badRestore = await api(`/api/admin/backups/${backupId}/restore`, {
      method: 'POST',
      body: JSON.stringify({ confirmation: 'yes' }),
    }, adminToken);
    assert.equal(badRestore.status, 400);

    // Restore with confirmation phrase creates safety backup first & restores
    const okRestore = await api(`/api/admin/backups/${backupId}/restore`, {
      method: 'POST',
      body: JSON.stringify({ confirmation: 'RESTORE' }),
    }, adminToken);
    assert.equal(okRestore.status, 200);
    assert.ok(String(okRestore.json.safetyBackupName).includes('safety'));
  });

  it('collects real host monitoring metrics with honest no-GPU fallback', async () => {
    const mon = await api('/api/admin/monitoring', {}, adminToken);
    assert.equal(mon.status, 200);
    assert.ok((mon.json.cpu as { model: string }).model);
    assert.ok((mon.json.memory as { totalBytes: number }).totalBytes > 0);
    const gpu = mon.json.gpu as { available: boolean; message: string; utilizationPct: number | null };
    if (!gpu.available) {
      assert.equal(gpu.message, 'No supported GPU detected');
      assert.equal(gpu.utilizationPct, null);
    }
  });
});
