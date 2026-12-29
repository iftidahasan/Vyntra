import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createVyntraApp } from '../server.ts';
import { resolveConfig } from '../server/config.ts';
import { parseYouTubeSource } from '../server/externalVideos.ts';
import { decryptSecret, encryptSecret } from '../server/security.ts';
import { ServerPathError, assertSafeStorageRoot } from '../server/serverFilesSecurity.ts';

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

  it('serves active-only non-private avatar profiles and enforces secure PIN auth flow', async () => {
    // 1. Public profiles list excludes disabled users ('dave') and exposes NO private fields
    const profRes = await api('/api/auth/profiles');
    assert.equal(profRes.status, 200);
    const profiles = profRes.json.profiles as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(profiles));
    assert.equal(profiles.length, 4); // owner, alice, bob, carol (dave is disabled)
    for (const p of profiles) {
      const keys = Object.keys(p).sort();
      assert.deepEqual(keys, ['avatarColor', 'displayName', 'hasPin', 'id']);
      assert.equal('username' in p, false);
      assert.equal('email' in p, false);
      assert.equal('role' in p, false);
      assert.equal('password_hash' in p, false);
      assert.equal('pin_hash' in p, false);
    }

    // 2. Legacy admin account has no PIN yet -> one-time setup with wrong password fails
    const badSetup = await api('/api/auth/setup-profile-pin', {
      method: 'POST',
      body: JSON.stringify({ profileId: adminUserId, password: 'wrong-password', pin: '2468' }),
    });
    assert.equal(badSetup.status, 401);

    // One-time setup with correct password succeeds and returns admin session
    const okSetup = await api('/api/auth/setup-profile-pin', {
      method: 'POST',
      body: JSON.stringify({ profileId: adminUserId, password: 'StrongPassword123!', pin: '2468' }),
    });
    assert.equal(okSetup.status, 200);
    assert.equal((okSetup.json.user as { role: string }).role, 'admin');
    assert.equal((okSetup.json.user as { has_pin: number }).has_pin, 1);

    // Verify PIN is stored hashed with scrypt, NEVER plaintext
    const row = appCtx.vdb.db.prepare('SELECT pin_hash FROM users WHERE id = ?').get(adminUserId) as { pin_hash: string };
    assert.ok(row.pin_hash.startsWith('scrypt$'));
    assert.equal(row.pin_hash.includes('2468'), false);

    // Once configured, setup-profile-pin locks permanently for that profile
    const repeatSetup = await api('/api/auth/setup-profile-pin', {
      method: 'POST',
      body: JSON.stringify({ profileId: adminUserId, password: 'StrongPassword123!', pin: '9999' }),
    });
    assert.equal(repeatSetup.status, 409);

    // 3. PIN login succeeds with correct PIN and preserves admin privileges
    const adminPinLogin = await api('/api/auth/pin-login', {
      method: 'POST',
      body: JSON.stringify({ profileId: adminUserId, pin: '2468' }),
    });
    assert.equal(adminPinLogin.status, 200);
    const adminPinToken = String(adminPinLogin.json.token);
    const adminCheck = await api('/api/users', {}, adminPinToken);
    assert.equal(adminCheck.status, 200);

    // 4. Rejects wrong PIN and invalid PIN format
    const badPin = await api('/api/auth/pin-login', {
      method: 'POST',
      body: JSON.stringify({ profileId: adminUserId, pin: '1111' }),
    });
    assert.equal(badPin.status, 401);

    const malformedPin = await api('/api/auth/pin-login', {
      method: 'POST',
      body: JSON.stringify({ profileId: adminUserId, pin: '12ab' }),
    });
    assert.equal(malformedPin.status, 400);

    // 5. Disabled user cannot sign in by PIN
    const usersList = await api('/api/users', {}, adminPinToken);
    const dave = (usersList.json.users as Array<{ id: string; username: string }>).find((u) => u.username === 'dave')!;
    const setDavePin = await api(`/api/users/${dave.id}/reset-pin`, {
      method: 'POST',
      body: JSON.stringify({ newPin: '5555' }),
    }, adminPinToken);
    assert.equal(setDavePin.status, 200);
    const davePinLogin = await api('/api/auth/pin-login', {
      method: 'POST',
      body: JSON.stringify({ profileId: dave.id, pin: '5555' }),
    });
    assert.equal(davePinLogin.status, 403);

    // 6. Admin reset-pin updates Alice's PIN and revokes Alice's existing active session
    const resetAlice = await api(`/api/users/${aliceUserId}/reset-pin`, {
      method: 'POST',
      body: JSON.stringify({ newPin: '13579' }),
    }, adminPinToken);
    assert.equal(resetAlice.status, 200);
    assert.equal(resetAlice.json.sessionsRevoked, true);

    const oldAliceSession = await api('/api/auth/me', {}, aliceToken);
    assert.equal(oldAliceSession.status, 401);

    // Alice signs in with new PIN
    const alicePinLogin = await api('/api/auth/pin-login', {
      method: 'POST',
      body: JSON.stringify({ profileId: aliceUserId, pin: '13579' }),
    });
    assert.equal(alicePinLogin.status, 200);
    const aliceNewToken = String(alicePinLogin.json.token);

    // Standard user cannot reset another user's PIN
    const aliceAdminReset = await api(`/api/users/${bobUserId}/reset-pin`, {
      method: 'POST',
      body: JSON.stringify({ newPin: '9999' }),
    }, aliceNewToken);
    assert.equal(aliceAdminReset.status, 403);

    // 7. Self-service PIN change requires valid current PIN
    const badChangePin = await api('/api/auth/pin', {
      method: 'POST',
      body: JSON.stringify({ currentPin: '0000', newPin: '24680' }),
    }, aliceNewToken);
    assert.equal(badChangePin.status, 400);

    const okChangePin = await api('/api/auth/pin', {
      method: 'POST',
      body: JSON.stringify({ currentPin: '13579', newPin: '24680' }),
    }, aliceNewToken);
    assert.equal(okChangePin.status, 200);

    const oldPinFail = await api('/api/auth/pin-login', {
      method: 'POST',
      body: JSON.stringify({ profileId: aliceUserId, pin: '13579' }),
    });
    assert.equal(oldPinFail.status, 401);

    const newPinOk = await api('/api/auth/pin-login', {
      method: 'POST',
      body: JSON.stringify({ profileId: aliceUserId, pin: '24680' }),
    });
    assert.equal(newPinOk.status, 200);

    // 8. Per-account rate limiting blocks brute force (429 after 5 failed attempts on bob)
    const setBobPin = await api(`/api/users/${bobUserId}/reset-pin`, {
      method: 'POST',
      body: JSON.stringify({ newPin: '7890' }),
    }, adminPinToken);
    assert.equal(setBobPin.status, 200);

    for (let i = 0; i < 5; i++) {
      const attempt = await api('/api/auth/pin-login', {
        method: 'POST',
        body: JSON.stringify({ profileId: bobUserId, pin: `000${i}` }),
      });
      assert.equal(attempt.status, 401);
    }
    const throttled = await api('/api/auth/pin-login', {
      method: 'POST',
      body: JSON.stringify({ profileId: bobUserId, pin: '7890' }),
    });
    assert.equal(throttled.status, 429);
  });

  it('restricts Google Drive strictly to admins and keeps OAuth tokens encrypted server-side', async () => {
    // 1. Encryption helper round-trips and blocks tampering
    const secret = 'test-server-encryption-key';
    const rawToken = 'ya29.fake-test-token-value-1234567890';
    const enc = encryptSecret(rawToken, secret);
    assert.ok(enc.startsWith('v1:'));
    assert.equal(enc.includes(rawToken), false);
    assert.equal(decryptSecret(enc, secret), rawToken);
    assert.equal(decryptSecret(enc, 'wrong-key'), null);
    assert.equal(decryptSecret(`${enc}x`, secret), null);

    // 2. Unauthenticated callers get 401
    const noAuth = await api('/api/admin/gdrive/accounts');
    assert.equal(noAuth.status, 401);

    // 3. Regular users get 403 on every Google Drive route (fresh login as standard user carol)
    const carolLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'carol', password: 'UserPassword123!' }),
    });
    assert.equal(carolLogin.status, 200);
    const carolToken = String(carolLogin.json.token);

    const userList = await api('/api/admin/gdrive/accounts', {}, carolToken);
    assert.equal(userList.status, 403);
    const userConnect = await api('/api/admin/gdrive/accounts', {
      method: 'POST',
      body: JSON.stringify({ accessToken: rawToken }),
    }, carolToken);
    assert.equal(userConnect.status, 403);
    const userFiles = await api('/api/admin/gdrive/accounts/fake-id-1234/files', {}, carolToken);
    assert.equal(userFiles.status, 403);
    const userDisconnect = await api('/api/admin/gdrive/accounts/fake-id-1234', {
      method: 'DELETE',
    }, carolToken);
    assert.equal(userDisconnect.status, 403);

    // 4. Insert two separate encrypted Google Drive accounts directly (unit verification without hitting live Google)
    const now = new Date().toISOString();
    const acc1 = 'gdrive_acc_test_1';
    const acc2 = 'gdrive_acc_test_2';
    const encToken = encryptSecret(rawToken, secret);
    // Verify DB stores distinct rows and API never leaks encrypted_access_token
    appCtx.vdb.db
      .prepare(
        `INSERT INTO google_drive_accounts (
          id, google_user_id, email, display_name, avatar_url, label,
          encrypted_access_token, token_expires_at, quota_limit_bytes, quota_used_bytes,
          quota_trash_bytes, status, connected_by, last_synced_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, 0, 'connected', ?, ?, ?, ?)`
      )
      .run(acc1, 'gid-1', 'first@gmail.com', 'First Drive', 'Archive', encToken, now, 15000000000, 1200000000, adminUserId, now, now, now);
    appCtx.vdb.db
      .prepare(
        `INSERT INTO google_drive_accounts (
          id, google_user_id, email, display_name, avatar_url, label,
          encrypted_access_token, token_expires_at, quota_limit_bytes, quota_used_bytes,
          quota_trash_bytes, status, connected_by, last_synced_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, 0, 'connected', ?, ?, ?, ?)`
      )
      .run(acc2, 'gid-2', 'second@gmail.com', 'Second Drive', 'Media', encToken, now, 100000000000, 5000000000, adminUserId, now, now, now);

    const adminList = await api('/api/admin/gdrive/accounts', {}, adminToken);
    assert.equal(adminList.status, 200);
    const list = adminList.json.accounts as Array<Record<string, unknown>>;
    assert.equal(list.length, 2);
    for (const acc of list) {
      assert.equal('encrypted_access_token' in acc, false);
      assert.equal('accessToken' in acc, false);
      assert.equal('access_token' in acc, false);
    }

    // 5. Admin can update friendly label separately per account
    const patchRes = await api(`/api/admin/gdrive/accounts/${acc1}`, {
      method: 'PATCH',
      body: JSON.stringify({ label: 'Personal Backup' }),
    }, adminToken);
    assert.equal(patchRes.status, 200);
    assert.equal((patchRes.json.account as { label: string }).label, 'Personal Backup');

    // 6. Invalid folderId is rejected (prevents query/path injection)
    const badFolder = await api(`/api/admin/gdrive/accounts/${acc1}/files?folderId=${encodeURIComponent("root' or '1'='1")}`, {}, adminToken);
    assert.ok(badFolder.status === 400 || badFolder.status === 409);

    // 7. Admin disconnect removes account cleanly
    const delRes = await api(`/api/admin/gdrive/accounts/${acc1}`, { method: 'DELETE' }, adminToken);
    assert.equal(delRes.status, 200);
    const afterList = await api('/api/admin/gdrive/accounts', {}, adminToken);
    assert.equal((afterList.json.accounts as Array<Record<string, unknown>>).length, 1);

    // Cleanup second test row
    await api(`/api/admin/gdrive/accounts/${acc2}`, { method: 'DELETE' }, adminToken);
  });

  it('searches across user files with include/exclude category filters and strict isolation', async () => {
    const carolLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'carol', password: 'UserPassword123!' }),
    });
    assert.equal(carolLogin.status, 200);
    const carolToken = String(carolLogin.json.token);

    // Search requires authentication
    const unauth = await api('/api/files/search?q=clip');
    assert.equal(unauth.status, 401);

    // Carol cannot see Alice's 'clip.mp4'
    const carolSearch = await api('/api/files/search?q=clip', {}, carolToken);
    assert.equal(carolSearch.status, 200);
    assert.equal((carolSearch.json.files as unknown[]).length, 0);

    // Alice finds her own clip.mp4 with accurate group counts
    const aliceLogin = await api('/api/auth/pin-login', {
      method: 'POST',
      body: JSON.stringify({ profileId: aliceUserId, pin: '24680' }),
    });
    assert.equal(aliceLogin.status, 200);
    const aliceFreshToken = String(aliceLogin.json.token);

    const hit = await api('/api/files/search?q=clip', {}, aliceFreshToken);
    assert.equal(hit.status, 200);
    const counts = hit.json.counts as Record<string, number>;
    assert.ok(counts.all >= 1);
    assert.ok(counts.video >= 1);

    // Include filter: documents returns 0 for 'clip'
    const docsOnly = await api('/api/files/search?q=clip&category=document', {}, aliceFreshToken);
    assert.equal(docsOnly.status, 200);
    assert.equal((docsOnly.json.files as unknown[]).length, 0);

    // Exclude filter: filtering out 'video' hides Alice's video matches
    const excludeVideo = await api('/api/files/search?q=clip&exclude=video', {}, aliceFreshToken);
    assert.equal(excludeVideo.status, 200);
    assert.equal((excludeVideo.json.files as unknown[]).length, 0);
  });

  it('enforces Server File Manager permissions, CRUD, quotas, path confinement, and symlink blocking', async () => {
    const carolLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'carol', password: 'UserPassword123!' }),
    });
    assert.equal(carolLogin.status, 200);
    const carolToken = String(carolLogin.json.token);
    const carolId = String((carolLogin.json.user as { id: string }).id);

    // 1. Unauthenticated requests rejected
    assert.equal((await api('/api/server-files/overview')).status, 401);
    assert.equal((await api('/api/server-files/browse?scope=server')).status, 401);

    // 2. Standard user cannot access admin designated server storage or see admin metadata
    assert.equal((await api('/api/server-files/browse?scope=server', {}, carolToken)).status, 403);
    const carolOverview = await api('/api/server-files/overview', {}, carolToken);
    assert.equal(carolOverview.status, 200);
    assert.equal(carolOverview.json.isAdmin, false);
    assert.equal('storage' in carolOverview.json, false);
    assert.equal('users' in carolOverview.json, false);
    assert.ok(carolOverview.json.myQuota);

    // 3. Admin overview exposes designated storage, user quotas, and protection rules
    const adminOverview = await api('/api/server-files/overview', {}, adminToken);
    assert.equal(adminOverview.status, 200);
    assert.equal(adminOverview.json.isAdmin, true);
    assert.ok(adminOverview.json.storage);
    assert.ok(Array.isArray(adminOverview.json.users));
    assert.ok((adminOverview.json.users as unknown[]).length >= 2);

    // 4. Protected Linux system / app / credential paths cannot be designated as storage root
    const badCfg = resolveConfig({
      dataDir: tempRoot,
      storageDir: path.join(tempRoot, 'storage'),
      backupsDir: path.join(tempRoot, 'backups'),
      dbPath: path.join(tempRoot, 'vyntra.db'),
    });
    for (const forbidden of ['/etc', '/proc', '/sys', '/var/log', process.cwd(), badCfg.backupsDir, badCfg.usersDir]) {
      assert.throws(() => assertSafeStorageRoot(forbidden, badCfg), ServerPathError);
    }

    // 5. Admin creates folder, uploads file, downloads via ticket, renames, moves, and deletes
    const mk = await api('/api/server-files/folder', {
      method: 'POST',
      body: JSON.stringify({ scope: 'server', parentPath: '', name: 'Projects' }),
    }, adminToken);
    assert.equal(mk.status, 201);

    const payload = Buffer.from('Vyntra Server File Manager OK');
    const upRes = await fetch(`${baseUrl}/api/server-files/upload?scope=server&path=Projects&filename=readme.txt`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/octet-stream' },
      body: payload,
    });
    assert.equal(upRes.status, 201);

    const ticketRes = await api('/api/server-files/download-ticket', {
      method: 'POST',
      body: JSON.stringify({ scope: 'server', path: 'Projects/readme.txt' }),
    }, adminToken);
    assert.equal(ticketRes.status, 200);
    const dlRes = await fetch(
      `${baseUrl}/api/server-files/download?scope=server&path=${encodeURIComponent('Projects/readme.txt')}&ticket=${encodeURIComponent(String(ticketRes.json.ticket))}`
    );
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await dlRes.text(), 'Vyntra Server File Manager OK');

    const ren = await api('/api/server-files/rename', {
      method: 'PATCH',
      body: JSON.stringify({ scope: 'server', path: 'Projects/readme.txt', newName: 'notes.txt' }),
    }, adminToken);
    assert.equal(ren.status, 200);

    const mv = await api('/api/server-files/move', {
      method: 'POST',
      body: JSON.stringify({ scope: 'server', path: 'Projects/notes.txt', destinationDir: '' }),
    }, adminToken);
    assert.equal(mv.status, 200);

    const del = await api('/api/server-files/item?scope=server&path=notes.txt', { method: 'DELETE' }, adminToken);
    assert.equal(del.status, 200);

    // 6. Path traversal & protected filenames strictly blocked
    const traversalSamples = [
      '../../etc/passwd',
      '../users',
      '..\\secret.txt',
      '%2e%2e%2f.env',
      '.env',
      '.env.production',
      'vyntra.db',
      'id_rsa',
      'server.key',
    ];
    for (const badPath of traversalSamples) {
      const r = await api(`/api/server-files/browse?scope=server&path=${encodeURIComponent(badPath)}`, {}, adminToken);
      assert.equal(r.status, 403, `Expected 403 for traversal/protected path: ${badPath}, got ${r.status}`);
    }

    // 7. Symlinks inside sharedStorageDir are hidden and blocked from access
    const sharedRoot = path.join(tempRoot, 'storage', 'shared');
    const outsideSecret = path.join(tempRoot, 'outside-secret.txt');
    fs.writeFileSync(outsideSecret, 'TOP SECRET');
    const symlinkPath = path.join(sharedRoot, 'escape-link.txt');
    fs.symlinkSync(outsideSecret, symlinkPath);

    const listAfterLink = await api('/api/server-files/browse?scope=server', {}, adminToken);
    assert.equal(listAfterLink.status, 200);
    const listedNames = (listAfterLink.json.files as Array<{ name: string }>).map((f) => f.name);
    assert.equal(listedNames.includes('escape-link.txt'), false);

    const linkDl = await api('/api/server-files/download?scope=server&path=escape-link.txt', {}, adminToken);
    assert.equal(linkDl.status, 403);
    fs.unlinkSync(symlinkPath);
    fs.unlinkSync(outsideSecret);

    // 8. Shared folders enforce per-user read / read_write permissions & block escapes
    const shareRes = await api('/api/server-files/shared-folders', {
      method: 'POST',
      body: JSON.stringify({ name: 'Team Docs', description: 'Shared workspace' }),
    }, adminToken);
    assert.equal(shareRes.status, 201);
    const shareId = String((shareRes.json.sharedFolder as { id: string }).id);

    const adminShareUp = await fetch(
      `${baseUrl}/api/server-files/upload?scope=shared&sharedFolderId=${encodeURIComponent(shareId)}&filename=handbook.txt`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/octet-stream' },
        body: Buffer.from('Team Handbook'),
      }
    );
    assert.equal(adminShareUp.status, 201);

    // Carol cannot access before grant
    assert.equal(
      (await api(`/api/server-files/browse?scope=shared&sharedFolderId=${shareId}`, {}, carolToken)).status,
      403
    );

    // Grant Carol read-only access
    const grantRead = await api(`/api/server-files/shared-folders/${shareId}/permissions`, {
      method: 'PUT',
      body: JSON.stringify({ userId: carolId, permission: 'read' }),
    }, adminToken);
    assert.equal(grantRead.status, 200);

    const carolBrowseRead = await api(`/api/server-files/browse?scope=shared&sharedFolderId=${shareId}`, {}, carolToken);
    assert.equal(carolBrowseRead.status, 200);
    assert.equal(carolBrowseRead.json.permission, 'read');
    assert.equal((carolBrowseRead.json.files as Array<{ name: string }>).length, 1);

    // Read-only denies write mutations
    assert.equal(
      (
        await api('/api/server-files/folder', {
          method: 'POST',
          body: JSON.stringify({ scope: 'shared', sharedFolderId: shareId, name: 'BlockedDir' }),
        }, carolToken)
      ).status,
      403
    );
    assert.equal(
      (
        await api(`/api/server-files/item?scope=shared&sharedFolderId=${shareId}&path=handbook.txt`, {
          method: 'DELETE',
        }, carolToken)
      ).status,
      403
    );

    // Traversal out of shared folder into sibling server storage is blocked
    assert.equal(
      (await api(`/api/server-files/browse?scope=shared&sharedFolderId=${shareId}&path=${encodeURIComponent('../Projects')}`, {}, carolToken)).status,
      403
    );

    // Upgrade Carol to read_write -> can create, upload, rename, move, delete inside shared folder
    const grantWrite = await api(`/api/server-files/shared-folders/${shareId}/permissions`, {
      method: 'PUT',
      body: JSON.stringify({ userId: carolId, permission: 'read_write' }),
    }, adminToken);
    assert.equal(grantWrite.status, 200);

    assert.equal(
      (
        await api('/api/server-files/folder', {
          method: 'POST',
          body: JSON.stringify({ scope: 'shared', sharedFolderId: shareId, name: 'CarolNotes' }),
        }, carolToken)
      ).status,
      201
    );
    const carolUp = await fetch(
      `${baseUrl}/api/server-files/upload?scope=shared&sharedFolderId=${shareId}&filename=note.txt`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${carolToken}`, 'Content-Type': 'application/octet-stream' },
        body: Buffer.from('Hello team'),
      }
    );
    assert.equal(carolUp.status, 201);
    assert.equal(
      (
        await api('/api/server-files/rename', {
          method: 'PATCH',
          body: JSON.stringify({ scope: 'shared', sharedFolderId: shareId, path: 'note.txt', newName: 'note2.txt' }),
        }, carolToken)
      ).status,
      200
    );
    assert.equal(
      (
        await api('/api/server-files/move', {
          method: 'POST',
          body: JSON.stringify({ scope: 'shared', sharedFolderId: shareId, path: 'note2.txt', destinationDir: 'CarolNotes' }),
        }, carolToken)
      ).status,
      200
    );
    assert.equal(
      (
        await api(`/api/server-files/item?scope=shared&sharedFolderId=${shareId}&path=CarolNotes/note2.txt`, {
          method: 'DELETE',
        }, carolToken)
      ).status,
      200
    );

    // Deleting a directory that is registered as a shared folder is blocked until unshared
    assert.equal(
      (await api('/api/server-files/item?scope=server&path=Team%20Docs', { method: 'DELETE' }, adminToken)).status,
      409
    );

    // Revoke Carol -> immediate 403
    assert.equal(
      (await api(`/api/server-files/shared-folders/${shareId}/permissions/${carolId}`, { method: 'DELETE' }, adminToken)).status,
      200
    );
    assert.equal(
      (await api(`/api/server-files/browse?scope=shared&sharedFolderId=${shareId}`, {}, carolToken)).status,
      403
    );

    // Unshare preserves underlying files on disk
    assert.equal(
      (await api(`/api/server-files/shared-folders/${shareId}`, { method: 'DELETE' }, adminToken)).status,
      200
    );
    assert.equal(fs.existsSync(path.join(sharedRoot, 'Team Docs', 'handbook.txt')), true);
  });

  it('15. external videos strictly validate YouTube URLs/iframes and enforce auth & ownership', async () => {
    const validInputs = [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://youtu.be/dQw4w9WgXcQ?t=1m30s',
      'https://www.youtube.com/shorts/dQw4w9WgXcQ',
      'https://www.youtube.com/live/dQw4w9WgXcQ',
      'https://www.youtube.com/embed/dQw4w9WgXcQ?start=90',
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90',
      '<iframe width="560" height="315" src="https://www.youtube.com/embed/dQw4w9WgXcQ?start=90&amp;si=abc" frameborder="0" allowfullscreen></iframe>',
    ];
    for (const input of validInputs) {
      const parsed = parseYouTubeSource(input);
      assert.ok(parsed, `Expected valid YouTube input: ${input}`);
      assert.equal(parsed.videoId, 'dQw4w9WgXcQ');
      assert.equal(parsed.thumbnailUrl, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
      assert.ok(parsed.embedUrl.startsWith('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'));
    }

    const parsedWithStart = parseYouTubeSource('https://youtu.be/dQw4w9WgXcQ?t=1m30s');
    assert.equal(parsedWithStart?.startSeconds, 90);

    const invalidInputs = [
      '',
      'javascript:alert(1)',
      'https://evil.example/embed/dQw4w9WgXcQ',
      '<iframe src="https://evil.example/embed/dQw4w9WgXcQ"></iframe>',
      '<script>alert(1)</script>',
      'https://www.youtube.com/watch?v=short',
      'https://www.youtube-nocookie.com/watch?v=dQw4w9WgXcQ',
    ];
    for (const bad of invalidInputs) {
      assert.equal(parseYouTubeSource(bad), null, `Expected rejected input: ${bad}`);
    }

    const carolLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'carol', password: 'UserPassword123!' }),
    });
    assert.equal(carolLogin.status, 200);
    const carolToken = String(carolLogin.json.token);

    // Requires authentication
    assert.equal((await api('/api/external-videos')).status, 401);

    // Rejects invalid embed URL/HTML
    assert.equal(
      (
        await api(
          '/api/external-videos',
          { method: 'POST', body: JSON.stringify({ url: '<iframe src="https://evil.example/x"></iframe>' }) },
          carolToken
        )
      ).status,
      400
    );

    // Valid iframe snippet creates sanitized record; non-admin cannot force isShared
    const created = await api(
      '/api/external-videos',
      {
        method: 'POST',
        body: JSON.stringify({
          url: '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ?start=42"></iframe>',
          title: 'Demo Talk',
          category: 'tutorial',
          notes: 'Useful walkthrough',
          isShared: true,
        }),
      },
      carolToken
    );
    assert.equal(created.status, 201);
    const createdItem = created.json.item as Record<string, unknown>;
    const carolExtId = String(createdItem.id);
    assert.equal(createdItem.embed_url, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=42');
    assert.equal(createdItem.start_seconds, 42);
    assert.equal(createdItem.is_shared, 0);

    // Duplicate for same user is rejected
    assert.equal(
      (
        await api(
          '/api/external-videos',
          { method: 'POST', body: JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ' }) },
          carolToken
        )
      ).status,
      409
    );

    // Admin adds a shared video visible to Carol, but Carol cannot edit/delete it
    const adminCreated = await api(
      '/api/external-videos',
      {
        method: 'POST',
        body: JSON.stringify({
          url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
          title: 'Shared API Demo',
          category: 'documentary',
          isShared: true,
        }),
      },
      adminToken
    );
    assert.equal(adminCreated.status, 201);
    const sharedExtId = String((adminCreated.json.item as Record<string, unknown>).id);
    assert.equal((adminCreated.json.item as Record<string, unknown>).is_shared, 1);

    const carolList = await api('/api/external-videos?q=Shared', {}, carolToken);
    assert.equal(carolList.status, 200);
    assert.equal((carolList.json.items as Array<Record<string, unknown>>).length, 1);

    assert.equal(
      (
        await api(
          `/api/external-videos/${sharedExtId}`,
          { method: 'PATCH', body: JSON.stringify({ title: 'Tampered' }) },
          carolToken
        )
      ).status,
      403
    );
    assert.equal(
      (await api(`/api/external-videos/${sharedExtId}`, { method: 'DELETE' }, carolToken)).status,
      403
    );

    // Owner can update favorite, category, and delete their own entry
    const updated = await api(
      `/api/external-videos/${carolExtId}`,
      { method: 'PATCH', body: JSON.stringify({ title: 'Updated Talk', isFavorite: true, category: 'music' }) },
      carolToken
    );
    assert.equal(updated.status, 200);
    assert.equal((updated.json.item as Record<string, unknown>).is_favorite, 1);
    assert.equal((updated.json.item as Record<string, unknown>).category, 'music');

    const favList = await api('/api/external-videos?favorites=1&category=music', {}, carolToken);
    assert.equal(favList.status, 200);
    assert.equal((favList.json.items as Array<Record<string, unknown>>).length, 1);

    assert.equal(
      (await api(`/api/external-videos/${carolExtId}`, { method: 'DELETE' }, carolToken)).status,
      200
    );
    assert.equal(
      (await api(`/api/external-videos/${sharedExtId}`, { method: 'DELETE' }, adminToken)).status,
      200
    );
  });
});
