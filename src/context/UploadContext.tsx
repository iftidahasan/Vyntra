import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { apiFetch, getAuthToken } from '../lib/api';
import type { QuotaSummary } from '../types/vyntra';
import { useAuth } from './AuthContext';

export interface UploadTask {
  localId: string;
  uploadId?: string;
  filename: string;
  totalBytes: number;
  uploadedBytes: number;
  progressPct: number;
  status: 'queued' | 'uploading' | 'completing' | 'completed' | 'failed' | 'cancelled';
  error?: string;
}

interface UploadContextValue {
  tasks: UploadTask[];
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  uploadFiles: (files: FileList | File[], folderId?: string | null) => Promise<void>;
  cancelUpload: (localId: string) => Promise<void>;
  clearFinished: () => void;
  revision: number;
}

const UploadContext = createContext<UploadContextValue | null>(null);

export function UploadProvider({ children }: { children: React.ReactNode }) {
  const { setQuota } = useAuth();
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const cancelledRef = useRef<Set<string>>(new Set());

  const updateTask = useCallback((localId: string, patch: Partial<UploadTask>) => {
    setTasks((prev) => prev.map((t) => (t.localId === localId ? { ...t, ...patch } : t)));
  }, []);

  const uploadSingleFile = useCallback(
    async (file: File, folderId: string | null) => {
      const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const task: UploadTask = {
        localId,
        filename: file.name,
        totalBytes: file.size,
        uploadedBytes: 0,
        progressPct: 0,
        status: 'queued',
      };
      setTasks((prev) => [task, ...prev]);
      setDrawerOpen(true);

      let uploadId = '';
      try {
        const initRes = await apiFetch<{
          uploadId: string;
          chunkSizeBytes: number;
          totalChunks: number;
          quota: QuotaSummary;
        }>('/api/uploads/init', {
          method: 'POST',
          body: JSON.stringify({
            filename: file.name,
            totalSizeBytes: file.size,
            mimeType: file.type || 'application/octet-stream',
            folderId,
          }),
        });
        uploadId = initRes.uploadId;
        setQuota(initRes.quota);
        updateTask(localId, { uploadId, status: 'uploading' });

        const chunkSize = initRes.chunkSizeBytes;
        const totalChunks = initRes.totalChunks;

        for (let i = 0; i < totalChunks; i++) {
          if (cancelledRef.current.has(localId)) {
            await apiFetch(`/api/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' });
            updateTask(localId, { status: 'cancelled' });
            return;
          }
          const start = i * chunkSize;
          const end = Math.min(file.size, start + chunkSize);
          const blob = file.slice(start, end);
          const token = getAuthToken();

          const res = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/chunk/${i}`, {
            method: 'PUT',
            headers: {
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
              'Content-Type': 'application/octet-stream',
            },
            body: blob,
          });
          if (!res.ok) {
            const errBody = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(errBody.error || `Chunk ${i + 1} failed (${res.status})`);
          }
          const uploadedBytes = end;
          const pct = file.size > 0 ? Math.round((uploadedBytes / file.size) * 100) : 100;
          updateTask(localId, { uploadedBytes, progressPct: pct });
        }

        updateTask(localId, { status: 'completing', progressPct: 100 });
        const completeRes = await apiFetch<{ quota: QuotaSummary }>(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
          method: 'POST',
        });
        setQuota(completeRes.quota);
        updateTask(localId, { status: 'completed', uploadedBytes: file.size, progressPct: 100 });
        setRevision((r) => r + 1);
      } catch (err) {
        if (uploadId && !cancelledRef.current.has(localId)) {
          try {
            const cancelRes = await apiFetch<{ quota?: QuotaSummary }>(`/api/uploads/${encodeURIComponent(uploadId)}`, {
              method: 'DELETE',
            });
            if (cancelRes.quota) setQuota(cancelRes.quota);
          } catch {
            // ignore cleanup failure
          }
        }
        updateTask(localId, {
          status: 'failed',
          error: err instanceof Error ? err.message : 'Upload failed',
        });
      } finally {
        cancelledRef.current.delete(localId);
      }
    },
    [setQuota, updateTask]
  );

  const uploadFiles = useCallback(
    async (files: FileList | File[], folderId: string | null = null) => {
      const list = Array.from(files);
      for (const file of list) {
        await uploadSingleFile(file, folderId);
      }
    },
    [uploadSingleFile]
  );

  const cancelUpload = useCallback(
    async (localId: string) => {
      cancelledRef.current.add(localId);
      const t = tasks.find((x) => x.localId === localId);
      if (t?.uploadId && t.status === 'uploading') {
        try {
          const res = await apiFetch<{ quota?: QuotaSummary }>(`/api/uploads/${encodeURIComponent(t.uploadId)}`, {
            method: 'DELETE',
          });
          if (res.quota) setQuota(res.quota);
        } catch {
          // ignore
        }
      }
      updateTask(localId, { status: 'cancelled' });
    },
    [tasks, setQuota, updateTask]
  );

  const clearFinished = useCallback(() => {
    setTasks((prev) => prev.filter((t) => t.status === 'uploading' || t.status === 'queued' || t.status === 'completing'));
  }, []);

  return (
    <UploadContext.Provider value={{ tasks, drawerOpen, setDrawerOpen, uploadFiles, cancelUpload, clearFinished, revision }}>
      {children}
    </UploadContext.Provider>
  );
}

export function useUploads(): UploadContextValue {
  const ctx = useContext(UploadContext);
  if (!ctx) throw new Error('useUploads must be used inside UploadProvider');
  return ctx;
}
