import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const projectId = process.env['FIREBASE_PROJECT_ID']?.trim();
if (!projectId) throw new Error('FIREBASE_PROJECT_ID must be configured for Firebase Admin.');

const adminApp = getApps().length
  ? getApp()
  : initializeApp({
      projectId,
    });

export const adminAuth = getAuth(adminApp);
