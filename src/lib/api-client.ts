'use client';

import { authFetch } from './firebase';
import type { ApiResponse } from '../types/api';

export async function publicApi<T>(path: string, init: RequestInit = {}): Promise<ApiResponse<T>> {
  const response = await fetch(path, { ...init, cache: 'no-store' });
  return response.json() as Promise<ApiResponse<T>>;
}

export async function authenticatedApi<T>(path: string, init: RequestInit = {}): Promise<ApiResponse<T>> {
  const response = await authFetch(path, init);
  return response.json() as Promise<ApiResponse<T>>;
}

export { authFetch };
